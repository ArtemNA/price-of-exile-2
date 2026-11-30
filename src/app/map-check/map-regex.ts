// Stash search regex that skips waystones with marked mods (owner, 27.11.2026): "!tok1|tok2|…", where
// each token is the shortest piece of a mod's line found in no other line a waystone can show. The
// method is our PoE1 generator's; the facts are PoE2's, from the owner's probe of 29.11.2026
// (FINDINGS F-47): the search reads the advanced text (affix headers with names and tiers, roll
// ranges, " — Unscalable Value") without "(augmented)" and without the description; `^` and `$` are
// line bounds; `!a|b` means neither a nor b. The corpus is every waystone domain mod's stat lines,
// affix names and headers, base names, property lines and rare-name words (map-search-lines.ts,
// FINDINGS F-48). Our own generator over our game data; the idea is the one poe.re uses, none of
// its (AGPL) code or data.

import { STATS_ITERATOR } from '@/assets/data';
import type { MapCheckConfig } from '@/web/map-check/common';
import { STASH_SEARCH_MAX_LENGTH } from '../constants';
import { classDecision, type Decision, markLanguage, sameClass, wordingClass } from './map-check';
import { MAP_SEARCH_LINES } from './map-search-lines';

/**
 * Characters a token must not contain: regex syntax, the search's quotes and digits (a literal "10"
 * could be any rolled number elsewhere); `+` and `#` are rewritten. A quote or a brace never sits in
 * a token, so no token reaches across the quotes of an affix header.
 */
const UNSAFE = /[.*?^${}()|[\]\\"\d]/;

/**
 * A line as the corpus keeps it: lowercased, every number (rolled or literal) as `#`, without the
 * sign before it. The game data writes some signs ("+#% Monster Elemental Resistances") the trade
 * data leaves out, and a token's number takes any sign anyway.
 */
export const normalise = (text: string) => withNumbers(text.toLowerCase());

/** Numbers as `#`, without the sign before them; the letters keep their case. */
const withNumbers = (text: string) => text.replace(/\d+(?:\.\d+)?/g, '#').replace(/[-+]#/g, '#');

/** A number in a token: the sign, the roll's range "15(15-19)" and fractions. */
const NUMBER = '[-+\\d.()]+';

/** A piece of a mod line as a regex: numbers (`#`) as {@link NUMBER}, a literal `+` escaped. */
function toToken(piece: string): string {
  return piece.replaceAll('+', '\\+').replaceAll('#', NUMBER);
}

/** How the game may show a line's numbers: plain, signed, a fraction, with the roll's range. */
const SHOWN_NUMBERS = ['17', '+17', '-17', '0.5', '17(15-20)', '+17(15-20)', '-17(-20--15)'];
/** Substrings indexed up to this length; longer candidates are checked line by line. */
const INDEXED = 16;

type Where = 'start' | 'end' | 'exact' | 'inside';

/**
 * A line's end in a token, used only when a mod has no other token: the end of the line, or the
 * " — Unscalable Value" the game may add after it (F-47: `$` is the mod line's end, the dash is in
 * the searched text).
 */
const LINE_END = '( —|$)';

/**
 * Words that stand side by side in a waystone's name: a rare name is two words ("Steel Course",
 * "Истязаемый камень"), a magic one is an affix name, the base and another affix name. Each word
 * alone is a corpus line; this covers a piece that starts in the first word and ends in the second,
 * for every pair, without listing the pairs.
 */
interface WordGap {
  /** Every ending of a first word (whole words too), and the whole first words. */
  firstEnds: Set<string>;
  firstWords: Set<string>;
  /** Every beginning of a second word (whole words too), and the whole second words. */
  secondStarts: Set<string>;
  secondWords: Set<string>;
}

interface Corpus {
  /** Every line a waystone can show, lowercased, numbers as `#`. */
  lines: string[];
  /** Line texts per area mod matcher (its own lines never block its token). */
  own: Map<string, string[]>;
  /** Line texts of every wording of the matcher's stat ("increased" and "reduced"). */
  siblings: Map<string, string[]>;
  /** Stats (by ref) whose mods hold the line; "" for a line that is no markable mod's. */
  owners: Map<string, Set<string>>;
  /** The stat (ref) of each area mod matcher. */
  statOf: Map<string, string>;
  wordings: Map<string, string[]>;
  inside: Map<string, Set<string>>;
  starts: Map<string, Set<string>>;
  ends: Map<string, Set<string>>;
  names: WordGap[];
}

function add(index: Map<string, Set<string>>, key: string, line: string): void {
  const set = index.get(key);
  if (set) set.add(line);
  else index.set(key, new Set([line]));
}

export interface MapLines {
  lines: string[];
  /** Waystone base names as shown ("waystone (tier #)"), for magic names. */
  baseNames: string[];
  own: Map<string, string[]>;
  siblings: Map<string, string[]>;
  owners: Map<string, Set<string>>;
  statOf: Map<string, string>;
  /**
   * Wordings the map check shows as this matcher: those of its stat with the same value, or with no
   * fixed value and the same sign (EE2 `translateStatWithRoll` takes the first of them).
   */
  wordings: Map<string, string[]>;
}

/** Every line of a waystone's searched text, from the loaded game data in `language`; exported for tests. */
export function mapLines(language: string): MapLines {
  const own = new Map<string, string[]>();
  const siblings = new Map<string, string[]>();
  const statOf = new Map<string, string>();
  const wordings = new Map<string, string[]>();
  const owners = new Map<string, Set<string>>();
  const addLine = (line: string, owner = '') => {
    const set = owners.get(line);
    if (set) set.add(owner);
    else owners.set(line, new Set([owner]));
  };
  for (const stat of STATS_ITERATOR('AreaMods')) {
    // The mods allAreaMods() offers for marking.
    if (!stat.fromAreaMods && !stat.fromUberAreaMods && !stat.fromHeistAreaMods) continue;
    const all = stat.matchers.flatMap((matcher) => matcher.string.split('\n').map(normalise));
    for (const matcher of stat.matchers) {
      const parts = matcher.string.split('\n').map(normalise);
      own.set(matcher.string, parts);
      siblings.set(matcher.string, all);
      statOf.set(matcher.string, stat.ref);
      wordings.set(
        matcher.string,
        stat.matchers.filter((other) => sameClass(other, matcher)).map((other) => other.string),
      );
      parts.forEach((line) => addLine(line, stat.ref));
    }
  }
  const extra = MAP_SEARCH_LINES[language];
  const baseNames: string[] = [];
  if (extra) {
    // Every line any stat of a waystone domain mod can show, hidden mods' and other wordings' too; a
    // line equal to a markable mod's line is that mod's (added above), the rest belong to no one.
    for (const line of extra.modLines.map(normalise)) if (!owners.has(line)) addLine(line);
    // Affix headers: `{ Prefix Modifier "Impacting" (Tier: 1) }`. A token holds no quote, so the
    // header's parts around the name and each name are lines of their own.
    for (const header of extra.headers) header.split('"').filter((part) => part !== '{0}').forEach((part) => addLine(normalise(part.trim())));
    extra.names.forEach((name) => addLine(normalise(name)));
    [...extra.properties, extra.unscalable.trim()].forEach((line) => addLine(normalise(line)));
    // Rare names are two of these words; each word is a line, tokens across the gap are checked apart.
    [...extra.rarePrefixes, ...extra.rareSuffixes].forEach((word) => addLine(normalise(word)));
    for (const base of extra.bases) {
      baseNames.push(normalise(base));
      addLine(normalise(base));
    }
  }
  owners.delete('');
  return { lines: [...owners.keys()], baseNames, own, siblings, owners, statOf, wordings };
}

function wordGap(first: string[], second: string[]): WordGap {
  const firstWords = new Set(first.map(normalise));
  const secondWords = new Set(second.map(normalise));
  const firstEnds = new Set([...firstWords].flatMap((word) => [...word].map((_, at) => word.slice(at))));
  const secondStarts = new Set([...secondWords].flatMap((word) => [...word].map((_, at) => word.slice(0, at + 1))));
  return { firstEnds, firstWords, secondStarts, secondWords };
}

/**
 * The gaps in waystone names: rare names, and affix names next to the base on either side or next
 * to each other (the magic name's order is not known for Russian, F-48: "Base Prefix Suffix" puts
 * two affix names side by side).
 */
function nameGaps(language: string, baseNames: string[]): WordGap[] {
  const extra = MAP_SEARCH_LINES[language];
  if (!extra) return [];
  return [
    wordGap(extra.rarePrefixes, extra.rareSuffixes),
    wordGap(extra.names, baseNames),
    wordGap(baseNames, extra.names),
    wordGap(extra.names, extra.names),
  ];
}

/** True when `piece`, placed as `where` says, can be read across a gap of a waystone's name. */
function crossesNameGap(gaps: WordGap[], piece: string, where: Where): boolean {
  for (let at = piece.indexOf(' '); at > 0; at = piece.indexOf(' ', at + 1)) {
    const first = piece.slice(0, at);
    const second = piece.slice(at + 1);
    if (!second) continue;
    for (const gap of gaps) {
      const firstOk = where === 'start' || where === 'exact' ? gap.firstWords.has(first) : gap.firstEnds.has(first);
      const secondOk = where === 'end' || where === 'exact' ? gap.secondWords.has(second) : gap.secondStarts.has(second);
      if (firstOk && secondOk) return true;
    }
  }
  return crossesNameChain(gaps, piece, where);
}

/**
 * Three or more words of a name: the end of one word, whole words, the start of another. The token
 * "ны бездны п" read «Бездны Бездны Путевой камень» (round 1 of the review, 30.11.2026). Any
 * name word may stand at any place here: stricter than the two-word gaps, which keep their order.
 */
function crossesNameChain(gaps: WordGap[], piece: string, where: Where): boolean {
  const spaces = [...piece.matchAll(/ /g)].map((match) => match.index);
  if (spaces.length < 2) return false;
  const some = (pick: (gap: WordGap) => Set<string>, text: string) => gaps.some((gap) => pick(gap).has(text));
  const whole = (text: string) => some((gap) => gap.firstWords, text) || some((gap) => gap.secondWords, text);
  const tailOk = (tail: string) => !!tail && (where === 'end' || where === 'exact' ? some((gap) => gap.secondWords, tail) : some((gap) => gap.secondStarts, tail));
  // From `from`: one or more whole words, then the start of the last one.
  const rest = (from: number): boolean =>
    spaces.some((space) => space > from && whole(piece.slice(from, space)) && (tailOk(piece.slice(space + 1)) || rest(space + 1)));
  return spaces.some((space) => {
    const head = piece.slice(0, space);
    const headOk = where === 'start' || where === 'exact' ? some((gap) => gap.firstWords, head) : some((gap) => gap.firstEnds, head);
    return headOk && rest(space + 1);
  });
}

function buildCorpus(language: string): Corpus {
  const { lines, baseNames, own, siblings, owners, statOf, wordings } = mapLines(language);
  const names = nameGaps(language, baseNames);
  const inside = new Map<string, Set<string>>();
  const starts = new Map<string, Set<string>>();
  const ends = new Map<string, Set<string>>();
  for (const line of lines) {
    for (let length = 1; length <= INDEXED; length++) {
      if (length <= line.length) {
        add(starts, line.slice(0, length), line);
        add(ends, line.slice(-length), line);
      }
      for (let at = 0; at + length <= line.length; at++) add(inside, line.slice(at, at + length), line);
    }
  }
  return { lines, own, siblings, owners, statOf, wordings, inside, starts, ends, names };
}

/** Lines holding `piece` (at the start, the end, as the whole line, or anywhere); short pieces from the index. */
function holders(corpus: Corpus, piece: string, where: Where): Iterable<string> {
  if (where === 'exact') return corpus.lines.filter((line) => line === piece);
  if (piece.length <= INDEXED) {
    const index = where === 'start' ? corpus.starts : where === 'end' ? corpus.ends : corpus.inside;
    return index.get(piece) ?? [];
  }
  return corpus.lines.filter((line) => (where === 'start' ? line.startsWith(piece) : where === 'end' ? line.endsWith(piece) : line.includes(piece)));
}

/**
 * The shortest token only this wording matches; failing that, one shared with the other wordings of
 * the same stat. Null when there is none.
 *
 * A line another stat's mod also has first counts as someone else's, so the token sits in a line
 * only this stat has. Only a mod made of such shared lines alone takes a token from them: the stash
 * cannot tell those waystones apart.
 */
function shortestToken(corpus: Corpus, matcher: string): string | null {
  const ownLines = corpus.own.get(matcher);
  if (!ownLines) return null;
  // The token is written in the case of the game's line («ы Бездны п»), so it matches whether or not
  // the search folds case; the ru client's folding of Cyrillic is not verified (review round 2: 28 ru
  // tokens would miss otherwise). Uniqueness is checked without case, as before.
  const casedLines = matcher.split('\n').map(withNumbers);
  const stat = corpus.statOf.get(matcher);
  const siblingLines = corpus.siblings.get(matcher) ?? ownLines;
  const onlyThisStat = (lines: string[]) =>
    new Set(lines.filter((line) => [...(corpus.owners.get(line) ?? [])].every((owner) => owner === stat)));
  for (const [alone, withSiblings] of [
    [onlyThisStat(ownLines), onlyThisStat(siblingLines)],
    [new Set(ownLines), new Set(siblingLines)],
  ]) {
    const token =
      tokenWithin(corpus, ownLines, casedLines, alone, false) ??
      tokenWithin(corpus, ownLines, casedLines, alone, true) ??
      tokenWithin(corpus, ownLines, casedLines, withSiblings, false) ??
      tokenWithin(corpus, ownLines, casedLines, withSiblings, true);
    if (token) return token;
  }
  return null;
}

/** A line with its numbers as the game may show them. */
export function shownLines(line: string): string[] {
  return SHOWN_NUMBERS.map((number) => line.replaceAll('#', number));
}

/** True when `token` matches no line outside `mine`, with numbers filled in as the game shows them. */
function matchesNoOther(corpus: Corpus, token: string, mine: Set<string>): boolean {
  const regex = new RegExp(token, 'i');
  return corpus.lines.every((line) => mine.has(line) || !shownLines(line).some((shown) => regex.test(shown)));
}

/** The shortest token found in ownLines that no line outside mine holds; `withEnd` allows {@link LINE_END}. */
function tokenWithin(
  corpus: Corpus,
  ownLines: string[],
  casedLines: string[],
  mine: Set<string>,
  withEnd: boolean,
  covers: string[][] = [],
): string | null {
  // The index compares text; a number's pattern also takes signs and brackets, so such a token is
  // run as the game runs it over every other line too.
  // Every wording in `covers` holds the token, in the case the game shows it: text compared as
  // text, a number's pattern run as the game runs it (review round 3: a RegExp per line made 181 ru
  // marks take 13 s).
  const coverShown = covers.map((lines) => lines.flatMap(shownLines));
  const holds = (line: string, cased: string, where: Where) =>
    where === 'start' ? line.startsWith(cased) : where === 'end' ? line.endsWith(cased) : where === 'exact' ? line === cased : line.includes(cased);
  const covered = (cased: string, where: Where, token: string) => {
    if (!covers.length) return true;
    if (!cased.includes('#')) return covers.every((lines) => lines.some((line) => holds(line, cased, where)));
    const regex = new RegExp(token);
    return coverShown.every((shown) => shown.some((text) => regex.test(text)));
  };
  const unique = (piece: string, where: Where, token: string, cased: string) =>
    [...holders(corpus, piece, where)].every((line) => mine.has(line)) &&
    !crossesNameGap(corpus.names, piece, where) &&
    covered(cased, where, token) &&
    (!piece.includes('#') || matchesNoOther(corpus, token, mine));
  let best: string | null = null;
  for (const [index, line] of ownLines.entries()) {
    const cased = casedLines[index]?.length === line.length ? casedLines[index] : line;
    for (let length = 1; length <= line.length; length++) {
      if (best && length >= best.length) break;
      for (let at = 0; at + length <= line.length; at++) {
        const piece = line.slice(at, at + length);
        if (UNSAFE.test(piece) || /^\s|\s$/.test(piece)) continue;
        // A number at an edge only with an anchor there ("^\d+% chance"): unanchored it would match any number.
        const numberFirst = /^[#+-]/.test(piece);
        const numberLast = /[#+-]$/.test(piece);
        const casedPiece = cased.slice(at, at + length);
        const token = toToken(casedPiece);
        const options: Array<[string, Where]> = [];
        if (!numberFirst && !numberLast) options.push([token, 'inside']);
        if (at === 0 && !numberLast) options.push([`^${token}`, 'start']);
        // Not a bare `$`: the game may add " — Unscalable Value" after a mod.
        if (withEnd && at + length === line.length && !numberFirst) options.push([`${token}${LINE_END}`, 'end']);
        if (withEnd && at === 0 && at + length === line.length) options.push([`^${token}${LINE_END}`, 'exact']);
        for (const [candidate, where] of options) {
          if ((!best || candidate.length < best.length) && unique(piece, where, candidate, casedPiece)) best = candidate;
        }
      }
    }
  }
  return best;
}

let cached: { language: string; corpus: Corpus; tokens: Map<string, string | null> } | undefined;

/**
 * Token of a map mod matcher; null when it has none or is unknown. `language` must be the language
 * of the loaded game data. A corpus built before the data is in (no map mods) is not kept.
 */
export function mapModToken(matcher: string, language: string): string | null {
  if (cached?.language !== language) {
    const corpus = buildCorpus(language);
    if (!corpus.own.size) return null;
    cached = { language, corpus, tokens: new Map() };
  }
  if (!cached.tokens.has(matcher)) cached.tokens.set(matcher, shortestToken(cached.corpus, matcher));
  return cached.tokens.get(matcher)!;
}

let markCache: { corpus: Corpus; tokens: Map<string, MarkTokens> } | undefined;

export interface MarkTokens {
  tokens: string[];
  /** Wordings of the mark's class no token covers (none has a token of its own): not excluded. */
  uncovered: string[];
}

/**
 * Tokens that dim every waystone the map check shows with this mark: one piece every wording holds
 * where there is one ("Area / Map contains an additional Strongbox"), else each wording's own token
 * (review round 2, 30.11.2026: a mark set in the map check on "Map contains…" left a waystone with
 * "Area contains…" lit). One result per class, whichever wording is marked.
 */
export function mapMarkTokens(matcher: string, language: string): MarkTokens {
  // Builds the corpus of `language`; a matcher it does not know has no tokens.
  mapModToken(matcher, language);
  if (!cached || cached.language !== language || !cached.corpus.own.has(matcher)) return { tokens: [], uncovered: [] };
  if (markCache?.corpus !== cached.corpus) markCache = { corpus: cached.corpus, tokens: new Map() };
  const corpus = cached.corpus;
  const members = (corpus.wordings.get(matcher) ?? [matcher]).filter((wording) => corpus.own.has(wording));
  const key = members.join('\u0000');
  const known = markCache.tokens.get(key);
  if (known) return known;
  // The search starts from the wording the map check shows (the first of the class).
  const shown = members[0] ?? matcher;
  let result: MarkTokens;
  if (members.length <= 1) {
    const own = mapModToken(shown, language);
    result = own ? { tokens: [own], uncovered: [] } : { tokens: [], uncovered: [] };
  } else {
    const ownLines = corpus.own.get(shown)!;
    const casedLines = shown.split('\n').map(withNumbers);
    const covers = members.map((wording) => wording.split('\n').map(withNumbers));
    const lines = members.flatMap((wording) => corpus.own.get(wording) ?? []);
    const stat = corpus.statOf.get(shown);
    const alone = new Set(lines.filter((line) => [...(corpus.owners.get(line) ?? [])].every((owner) => owner === stat)));
    const shared =
      tokenWithin(corpus, ownLines, casedLines, alone, false, covers) ??
      tokenWithin(corpus, ownLines, casedLines, alone, true, covers) ??
      tokenWithin(corpus, ownLines, casedLines, new Set(lines), false, covers) ??
      tokenWithin(corpus, ownLines, casedLines, new Set(lines), true, covers);
    if (shared) result = { tokens: [shared], uncovered: [] };
    else {
      const each = members.map((wording) => [wording, mapModToken(wording, language)] as const);
      result = {
        tokens: [...new Set(each.flatMap(([, token]) => (token ? [token] : [])))],
        uncovered: each.flatMap(([wording, token]) => (token ? [] : [wording])),
      };
    }
  }
  markCache.tokens.set(key, result);
  return result;
}

export interface MapRegex {
  /** The stash search text, `"!a|b"`; empty when nothing is marked. */
  text: string;
  /**
   * Marked mods without a token (wording no longer in the data, or no unique piece), and wordings of
   * a marked class no token covers: not excluded.
   */
  missing: string[];
  tooLong: boolean;
}

/**
 * Excludes waystones with any mod marked one of `decisions` in the current profile, in each wording
 * the map check shows as that mod ({@link mapMarkTokens}). Marks of the
 * other game language are left out (the default marks hold both, as the map check's own outdated
 * check does): the game shows a waystone in one language.
 */
export function mapRollingRegex(config: MapCheckConfig, decisions: Decision[], language: string): MapRegex {
  const tokens = new Set<string>();
  const missing: string[] = [];
  const seen = new Set<string>();
  const classes = new Set<string>();
  for (const entry of config.selectedStats) {
    // The first entry of a matcher is its mark, as the editor and the map check read it (decisionOf).
    if (!entry.matcher || seen.has(entry.matcher)) continue;
    seen.add(entry.matcher);
    if (markLanguage(entry.matcher) !== language) continue;
    // One mark per class, the one the map check shows (classDecision): its shown wording's own mark,
    // or else the first mark on another wording of the class (review rounds 2-4).
    const shown = wordingClass(entry.matcher)[0] ?? entry.matcher;
    if (classes.has(shown)) continue;
    classes.add(shown);
    if (!decisions.includes(classDecision(config, shown))) continue;
    const marked = mapMarkTokens(entry.matcher, language);
    if (marked.tokens.length) marked.tokens.forEach((token) => tokens.add(token));
    else missing.push(entry.matcher);
    missing.push(...marked.uncovered.filter((wording) => !missing.includes(wording)));
  }
  const text = tokens.size ? `"!${[...tokens].sort().join('|')}"` : '';
  return { text, missing, tooLong: text.length > STASH_SEARCH_MAX_LENGTH };
}
