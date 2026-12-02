// Map rolling regex (owner, 27.11.2026): our own generator of short unique tokens per waystone mod.
// Every token is compiled as the game would use it and run over every line a waystone can show, with
// numbers filled in: it must match its own mod and nothing else. What the stash search reads is the
// owner's probe (FINDINGS F-47); the extracted text is checked in map-search-lines.test.ts.
import * as fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STATS_ITERATOR } from '@/assets/data';
import { parseClipboard } from '@/parser';
import { allAreaMods, type Decision, mapCheckView } from '../src/app/map-check/map-check';
import { mapLines, mapModToken, mapRollingRegex, normalise } from '../src/app/map-check/map-regex';
import { MAP_ROLLING_GROUP, mapRollingEntryName, withMapRollingEntry } from '../src/app/map-check/map-rolling-entry';
import { MAP_SEARCH_LINES } from '../src/app/map-check/map-search-lines';
import { DEFAULT_MAP_CHECK, DEFAULT_STASH_SEARCH, STASH_SEARCH_MAX_LENGTH } from '../src/app/constants';
import { loadGameDataInLanguage } from './game-data';
import { affixHeaders, INSTILLED, withFirstHeader, withInstilled } from './waystone-texts';

const FIXTURES = 'tests/fixtures/waystones';
const DESCRIPTION: Record<string, string> = {
  en: 'Can be used in a Map Device, allowing you to enter a Map. Waystones can only be used once.',
  ru: 'Можно использовать в Машине картоходца, чтобы войти на карту. Путевые камни одноразовые.',
};

/**
 * How the game may show a number: plain, signed, a fraction, with the roll's range ("36(40-36)" for a
 * "less" roll). The test's own list, apart from the generator's.
 */
const SHOWN = ['1', '17', '100', '+17', '-17', '0.5', '17(15-20)', '36(40-36)', '+17(15-20)', '-17(-20--15)'];
/** A line as the game may show it: numbers filled in, with or without " — Unscalable Value" after it. */
const variants = (line: string, lang: string) => SHOWN.map((number) => line.replaceAll('#', number)).flatMap((text) => [text, text + MAP_SEARCH_LINES[lang].unscalable]);

const config = (stats: Array<[string, string]>, profile = 1) => ({
  profile,
  showNewStats: false,
  selectedStats: stats.map(([matcher, decision]) => ({ matcher, decision })),
});
/** The alternatives of a `"!a|b"` stash search, as one regex. */
const alternatives = (text: string) => new RegExp(text.slice(2, -1), 'i');
const tokenRegex = (matcher: string, lang: string) => new RegExp(mapModToken(matcher, lang)!, 'i');

/** A seeded pick, the same draws on every run. */
function picker(seed: number) {
  return <T>(list: T[]) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return list[seed % list.length];
  };
}

function checkAllTokens(lang: string): { mods: number; without: string[]; shared: string[] } {
  const { lines, own, siblings } = mapLines(lang);
  const without: string[] = [];
  const shared: string[] = [];
  let mods = 0;
  for (const mod of allAreaMods()) {
    mods += 1;
    const token = mapModToken(mod.matchStr, lang);
    if (!token) {
      without.push(mod.matchStr);
      continue;
    }
    const regex = new RegExp(token, 'i');
    const mine = own.get(mod.matchStr)!;
    // Signed, a fraction, with the roll's range, with " — Unscalable Value" after it: every way must match.
    const ways = variants('#', lang).length;
    for (let at = 0; at < ways; at++) {
      expect(mine.some((line) => regex.test(variants(line, lang)[at])), `${token} ⇢ own ${mod.matchStr} (${variants('#', lang)[at]})`).toBe(true);
    }
    // Other wordings of the same stat only when this one has no token of its own: listed.
    const sibling = siblings.get(mod.matchStr)!.filter((line) => !mine.includes(line));
    if (sibling.some((line) => variants(line, lang).some((text) => regex.test(text)))) shared.push(mod.matchStr);
    for (const line of lines) {
      if (mine.includes(line) || sibling.includes(line)) continue;
      expect(variants(line, lang).some((text) => regex.test(text)), `${token} (${mod.matchStr}) also matches "${line}"`).toBe(false);
    }
  }
  return { mods, without, shared };
}

/** Pairs of mods of different stats where the marked one's token dims the other (exact list below). */
function unavoidablePairs(lang: string): string[] {
  const { own, statOf } = mapLines(lang);
  const mods = [...own.keys()];
  const out: string[] = [];
  for (const marked of mods) {
    const regex = tokenRegex(marked, lang);
    for (const other of mods) {
      if (statOf.get(other) === statOf.get(marked)) continue;
      if (!own.get(other)!.some((line) => variants(line, lang).some((text) => regex.test(text)))) continue;
      // Allowed only when the marked mod has no line of its own: each of its lines is another stat's.
      const noOwnLine = own.get(marked)!.every((line) => mods.some((m) => statOf.get(m) !== statOf.get(marked) && own.get(m)!.includes(line)));
      expect(noOwnLine, `${mapModToken(marked, lang)} (${marked}) dims a waystone with "${other}"`).toBe(true);
      out.push(`${marked.replaceAll('\n', ' / ')} → ${other.replaceAll('\n', ' / ')}`);
    }
  }
  return out.sort();
}

/** Texts built straight from the extracted data: every header kind with every name, properties, bases. */
function dataTexts(lang: string): string[] {
  const extra = MAP_SEARCH_LINES[lang];
  return [
    ...extra.headers.flatMap((header) => extra.names.map((name) => header.replace('{0}', name).replaceAll('#', '1'))),
    ...extra.properties.flatMap((line) => [line.replaceAll('#', '16'), line.replaceAll('#', '+16')]),
    ...extra.bases.map((base) => base.replaceAll('#', '15')),
  ];
}

/** Names of waystones: rare (a prefix word and a suffix word) and magic (affix name, base, affix name, both orders). */
function names(lang: string, count: number, seed: number): string[] {
  const extra = MAP_SEARCH_LINES[lang];
  const pick = picker(seed);
  const bases = extra.bases.map((base) => base.replace('#', '15'));
  return Array.from({ length: count }, (_, at) => {
    if (at % 2) return `${pick(extra.rarePrefixes)} ${pick(extra.rareSuffixes)}`;
    const [base, first, second] = [pick(bases), pick(extra.names), pick(extra.names)];
    return at % 4 ? `${first} ${base} ${second}` : `${base} ${first} ${second}`;
  });
}

function tokenHits(lang: string, texts: string[]): string[] {
  return allAreaMods().flatMap((mod) => {
    const token = mapModToken(mod.matchStr, lang)!;
    const regex = new RegExp(token, 'i');
    const hit = texts.find((text) => regex.test(text));
    return hit ? [`${token} (${mod.matchStr}) → ${hit}`] : [];
  });
}

/** The lines of a copied waystone the stash search reads: no "(augmented)", no description (F-47). */
function searchedLines(lang: string, text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/ \(augmented\)$/, ''))
    .filter((line) => line.trim() && line !== '--------' && line !== DESCRIPTION[lang]);
}

/** The mods a copied waystone has: every line of the matcher is one of its lines, roll ranges left out. */
function modsOf(lang: string, text: string): Set<string> {
  const shown = new Set(searchedLines(lang, text).map((line) => normalise(line.replace(/\([-\d.]+-[-\d.]+\)/g, ''))));
  const { own } = mapLines(lang);
  return new Set([...own].filter(([, lines]) => lines.every((line) => shown.has(line))).map(([matcher]) => matcher));
}

describe.each(['en', 'ru'])('map rolling regex, %s', (lang) => {
  const fixtures = () => fs.readdirSync(FIXTURES).filter((file) => file.startsWith(`${lang}-`));

  it('gives every waystone mod a token that matches only that mod', async () => {
    await loadGameDataInLanguage(lang);
    const { mods, without, shared } = checkAllTokens(lang);
    expect(mods).toBeGreaterThan(170);
    expect(without).toEqual([]);
    expect(shared).toEqual([]); // increased and reduced never share a token
  }, 120_000);

  it('every token matches its own line in the case the game shows it, also with a case-sensitive search (round 2)', async () => {
    await loadGameDataInLanguage(lang);
    const misses = allAreaMods().flatMap((mod) => {
      const token = mapModToken(mod.matchStr, lang)!;
      const regex = new RegExp(token); // no `i`: the ru client's folding of Cyrillic is not verified
      const lines = mod.matchStr.split('\n').flatMap((line) => variants(line, lang));
      return lines.some((line) => regex.test(line)) ? [] : [`${token} (${mod.matchStr})`];
    });
    expect(misses).toEqual([]);
  });

  it("a token never dims a waystone with only another stat's mod, unless that mod holds all its lines", async () => {
    await loadGameDataInLanguage(lang);
    expect(unavoidablePairs(lang)).toEqual([]);
  }, 120_000);

  it('wordings of one stat share a token only where the game cannot tell them apart', async () => {
    await loadGameDataInLanguage(lang);
    const byToken = new Map<string, string[]>();
    for (const mod of allAreaMods()) {
      const token = mapModToken(mod.matchStr, lang)!;
      byToken.set(token, [...(byToken.get(token) ?? []), mod.matchStr.replaceAll('\n', ' / ')]);
    }
    // "1 second" and "# seconds" of one stat: the token sits in the second line both have.
    expect([...byToken.values()].filter((mods) => mods.length > 1)).toEqual(
      lang === 'en'
        ? [['Players are Marked for Death for # second / after killing a Rare or Unique monster', 'Players are Marked for Death for # seconds / after killing a Rare or Unique monster']]
        : [['Игроки обрекаются на смерть на # секунд(-ы) / после убийства редкого или уникального монстра', 'Игроки обрекаются на смерть на # секунду / после убийства редкого или уникального монстра']],
    );
  }, 120_000);

  it("no token matches another stat's line of any waystone mod, taken straight from the data", async () => {
    await loadGameDataInLanguage(lang);
    const { siblings } = mapLines(lang);
    const hits = allAreaMods().flatMap((mod) => {
      const regex = tokenRegex(mod.matchStr, lang);
      const mine = new Set(siblings.get(mod.matchStr));
      const line = MAP_SEARCH_LINES[lang].modLines.find(
        (text) => !mine.has(normalise(text)) && variants(text.replace(/[-+]#/g, '#'), lang).some((shown) => regex.test(shown)),
      );
      return line ? [`${mapModToken(mod.matchStr, lang)} (${mod.matchStr}) → ${line}`] : [];
    });
    expect(hits).toEqual([]);
  }, 120_000);

  it('no token matches affix headers, properties or bases, taken straight from the data', async () => {
    await loadGameDataInLanguage(lang);
    expect(tokenHits(lang, dataTexts(lang))).toEqual([]);
  }, 120_000);

  it('no token matches a rare or a magic waystone name', async () => {
    await loadGameDataInLanguage(lang);
    expect(tokenHits(lang, names(lang, 40_000, lang === 'en' ? 84 : 85))).toEqual([]);
  }, 120_000);

  it('no token matches any rare name, nor two affix names beside a base in any order (every pair, round 1)', async () => {
    await loadGameDataInLanguage(lang);
    const extra = MAP_SEARCH_LINES[lang];
    const base = extra.bases[0].replace('#', '15');
    const tokens = allAreaMods().map((mod) => mapModToken(mod.matchStr, lang)!);
    const all = new RegExp(tokens.join('|'), 'i');
    const hits: string[] = [];
    const check = (text: string) => {
      if (all.test(text)) hits.push(`${tokens.filter((token) => new RegExp(token, 'i').test(text)).join(', ')} → ${text}`);
    };
    for (const prefix of extra.rarePrefixes) for (const suffix of extra.rareSuffixes) check(`${prefix} ${suffix}`);
    // A token may span a whole one-word name between two others: "ны бездны п" in «Бездны Бездны Путевой камень».
    for (const first of extra.names) {
      for (const second of extra.names) {
        check(`${first} ${second} ${base}`);
        check(`${base} ${first} ${second}`);
        check(`${first} ${base} ${second}`);
      }
    }
    expect(hits).toEqual([]);
  }, 300_000);

  it('a mark dims a waystone exactly when the map check shows that mark, in every wording of its stat (round 2)', async () => {
    await loadGameDataInLanguage(lang);
    // The judge is the app's own parser and map check, not the generator: a waystone of the owner's
    // with one mod line replaced by each wording of the marked mod's stat, and by a few other mods.
    // The map check shows a stat in one wording per value (EE2 `translateStatWithRoll`) and gives it
    // the mark of its class (classDecision): the stash must dim exactly what it shows as marked.
    // One mod only: the map check adds up two mods of one stat, so the owner's other mods are left out.
    const template = fs.readFileSync(`${FIXTURES}/${lang === 'en' ? 'en-ghost-carving' : 'ru-istyazaemyi-kamen'}.txt`, 'utf8').split(/\r?\n/);
    const header = template.findIndex((line) => line.startsWith('{ '));
    const after = template.indexOf('--------', header);
    // A wording with a fixed value ("# Grasping Vine": 1) shows that value; the others a roll.
    const values = new Map<string, number>();
    for (const stat of STATS_ITERATOR('AreaMods')) for (const matcher of stat.matchers) if (matcher.value) values.set(matcher.string, matcher.value);
    const waystone = (wording: string) =>
      [...template.slice(0, header + 1), ...wording.replaceAll('#', String(values.get(wording) ?? '17(15-19)')).split('\n'), ...template.slice(after)].join('\n');
    const marks = (matcher: string) => ({ profile: 1, showNewStats: false, selectedStats: [{ matcher, decision: 'd--' }] });
    const statWordings = new Map<string, string[]>();
    for (const stat of STATS_ITERATOR('AreaMods')) for (const matcher of stat.matchers) statWordings.set(matcher.string, stat.matchers.map((m) => m.string));
    const mods = allAreaMods().map((mod) => mod.matchStr);
    const pick = picker(lang === 'en' ? 21 : 22);
    const wrong: string[] = [];
    const unseen: string[] = [];
    let checked = 0;
    for (const marked of mods) {
      const own = parseClipboard(waystone(marked));
      const wordings = statWordings.get(marked) ?? [marked];
      const shownAs = own.isOk() ? mapCheckView(own.value, marks('')).stats.find((stat) => wordings.includes(stat.matcher))?.matcher : undefined;
      // A line the map check does not read (e.g. "… in your Maps"): no judge for it.
      if (!shownAs) {
        unseen.push(marked);
        continue;
      }
      const regex = alternatives(mapRollingRegex(marks(marked), ['d'], lang).text);
      for (const wording of [...wordings, ...Array.from({ length: 4 }, () => pick(mods))]) {
        const text = waystone(wording);
        const parsed = parseClipboard(text);
        if (parsed.isErr()) continue;
        // The real config: the map check itself says what a mark on this wording means (round 4).
        const shown = mapCheckView(parsed.value, marks(marked)).stats.some((stat) => stat.decision === 'd');
        const dimmed = searchedLines(lang, text).some((line) => regex.test(line));
        checked++;
        if (shown !== dimmed) wrong.push(`marked "${marked}" (shown as "${shownAs}"), line "${wording}": map check ${shown ? 'marked' : 'clean'}, stash ${dimmed ? 'dimmed' : 'lit'}`);
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(unseen.length).toBeLessThan(mods.length / 10);
    // Accepted: the two Marked for Death wordings share their second line, so a token cannot tell them apart.
    const shared = /^marked "(Players are Marked for Death|Игроки обрекаются на смерть)/;
    expect(wrong.filter((line) => shared.test(line)).length).toBe(2);
    expect(wrong.filter((line) => !shared.test(line))).toEqual([]);
  }, 300_000);

  it("the owner's waystones: marking one mod dims a waystone exactly when it has that mod", async () => {
    await loadGameDataInLanguage(lang);
    expect(fixtures().length).toBeGreaterThan(0);
    for (const file of fixtures()) {
      const text = fs.readFileSync(`${FIXTURES}/${file}`, 'utf8');
      const lines = searchedLines(lang, text);
      const has = modsOf(lang, text);
      expect(has.size, file).toBeGreaterThanOrEqual(4);
      const wrong = allAreaMods().flatMap((mod) => {
        const regex = mapRollingRegex(config([[mod.matchStr, 'd--']]), ['d'], lang);
        const dimmed = lines.some((line) => alternatives(regex.text).test(line));
        // Also with a case-sensitive search, on the owner's own text (round 3: the ru client's folding is not verified).
        const strict = !!regex.text && lines.some((line) => new RegExp(regex.text.slice(2, -1)).test(line));
        if (strict !== dimmed) return [`case matters: ${regex.text} (${mod.matchStr})`];
        return dimmed === has.has(mod.matchStr) ? [] : [`${dimmed ? 'dims' : 'misses'}: ${regex.text} (${mod.matchStr})`];
      });
      expect(wrong, file).toEqual([]);
      // All its own mods marked at once dim it; every other mod marked leaves it lit.
      const others = allAreaMods().filter((mod) => !has.has(mod.matchStr));
      for (const chunk of [0, 1, 2, 3]) {
        const some = others.filter((_, at) => at % 4 === chunk).map((mod) => [mod.matchStr, 'w--'] as [string, string]);
        const regex = mapRollingRegex(config(some), ['w'], lang);
        expect(lines.filter((line) => alternatives(regex.text).test(line)), file).toEqual([]);
      }
    }
  }, 120_000);

  it('the map check and the regex agree on waystones under every header the game writes on them, and with instilled Delirium', async () => {
    await loadGameDataInLanguage(lang);
    // Headers: tests/waystone-headers.test.ts (Fractured, Desecrated, a level beside the tier or
    // rank). Instilled Delirium: game mods InstilledMapDelirium1-9 add "Players in Area are #%
    // Delirious" and one of these stats, in an "Enhancement" section; each wording of the stat.
    const instilledIds = new Set([
      'map_number_of_magic_packs_+%', 'map_pack_size_+%', 'map_item_drop_rarity_+%', 'map_number_of_rare_packs_+%',
      'map_map_item_drop_chance_+%', 'map_tower_augment_quantity_+%', 'map_delirium_splinter_stack_size_+%',
      'map_rare_monster_additional_modifier_chance_%_with_rollover', 'map_unique_monster_num_additional_modifiers',
      // en: EE2 merges map_item_drop_rarity_+% into the item rarity stat (same lines).
      'base_item_found_rarity_+%',
    ]);
    const stats = fs.readFileSync(`public/data/${lang}/stats.ndjson`, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const instilled = stats.filter((stat) => instilledIds.has(stat.id));
    expect(instilled.length).toBeGreaterThanOrEqual(instilledIds.size - 1);
    const [delirious] = INSTILLED[lang].lines;
    const waystones = [
      ...affixHeaders(lang).map((header) => withFirstHeader(lang, header)),
      ...instilled.flatMap((stat) =>
        stat.matchers.map((m: { string: string; value?: number }) => withInstilled(lang, [delirious, ...m.string.replaceAll('#', String(m.value ?? 8)).split('\n')])),
      ),
    ];
    const marks = (matcher: string) => ({ profile: 1, showNewStats: false, selectedStats: [{ matcher, decision: 'd--' }] });
    const mods = [...new Set(allAreaMods().map((mod) => mod.matchStr))];
    const regexes = new Map(mods.map((mod) => [mod, alternatives(mapRollingRegex(marks(mod), ['d'], lang).text)]));
    const wrong: string[] = [];
    let unread = 0;
    for (const text of waystones) {
      const parsed = parseClipboard(text);
      expect(parsed.isOk(), text).toBe(true);
      // A wording the map check does not read ("… in your Maps"): no judge for it.
      if (mapCheckView(parsed._unsafeUnwrap(), marks('')).unknown.length) {
        unread++;
        continue;
      }
      const lines = searchedLines(lang, text);
      for (const mod of mods) {
        const shown = mapCheckView(parsed._unsafeUnwrap(), marks(mod)).stats.some((stat) => stat.decision === 'd');
        const dimmed = lines.some((line) => regexes.get(mod)!.test(line));
        if (shown !== dimmed) wrong.push(`marked "${mod}": map check ${shown ? 'marked' : 'clean'}, stash ${dimmed ? 'dimmed' : 'lit'}, on ${lines.find((l) => l.startsWith('{ '))} … ${lines.filter((l) => !l.startsWith('{ ')).slice(-8).join(' / ')}`);
      }
    }
    expect(waystones.length - unread).toBeGreaterThan(affixHeaders(lang).length + 10);
    expect(wrong).toEqual([]);
  }, 300_000);
});

describe('map rolling regex, marks to text', () => {
  it('excludes waystones with mods marked deadly, or deadly and warning, in the current profile', async () => {
    await loadGameDataInLanguage('en');
    const marks = config([
      ['Players have #% less Recovery Rate of Life and Energy Shield', 'dw-'],
      ['#% maximum Player Resistances', 'w--'],
      ['Monsters reflect #% of Elemental Damage', 'd--'],
      ['Monsters are Armoured', 'g--'],
    ]);
    const deadly = mapRollingRegex(marks, ['d'], 'en');
    expect(deadly.text).toMatch(/^"![^|]+"$/);
    expect(deadly.missing).toEqual(['Monsters reflect #% of Elemental Damage']); // no such waystone mod
    const both = mapRollingRegex(marks, ['d', 'w'], 'en');
    expect(both.text.split('|').length).toBe(2);
    expect(mapRollingRegex({ ...marks, profile: 2 }, ['d'], 'en').text).toBe(''); // profile 2 marks warning only
    expect(mapRollingRegex({ ...marks, profile: 2 }, ['d', 'w'], 'en').text).toBe(deadly.text);
    expect(mapRollingRegex(config([]), ['d'], 'en').text).toBe('');
    expect(mapRollingRegex(config([]), ['d'], 'en').tooLong).toBe(false);
  });

  it.each(['en', 'ru'])('the default marks hold both languages: only those of the game language (%s) count', async (lang) => {
    await loadGameDataInLanguage(lang);
    const own = DEFAULT_MAP_CHECK.selectedStats.filter((mark) => (lang === 'ru') === /[а-яё]/i.test(mark.matcher));
    for (const decisions of [['d'], ['d', 'w']] as Decision[][]) {
      const regex = mapRollingRegex(DEFAULT_MAP_CHECK, decisions, lang);
      expect(regex.missing).toEqual([]);
      const tokens = own.filter((mark) => decisions.includes(mark.decision[0] as Decision)).map((mark) => mapModToken(mark.matcher, lang)!);
      expect(regex.text).toBe(`"!${[...new Set(tokens)].sort().join('|')}"`);
    }
  });

  it('a mark of one wording takes one token every wording holds, where one exists (round 2)', async () => {
    await loadGameDataInLanguage('en');
    // Four wordings of one stat and value: the map check shows them all as "Map contains an additional Strongbox".
    const lines = [
      'Area contains an additional Strongbox',
      'Map contains an additional Strongbox',
      'Your Maps contain an additional Strongbox',
      'Areas with Powerful Map Bosses contain an additional Strongbox',
    ];
    const { text } = mapRollingRegex(config([['Map contains an additional Strongbox', 'd--']]), ['d'], 'en');
    expect(text).not.toContain('|');
    expect(lines.every((line) => alternatives(text).test(line))).toBe(true);
    expect(['Map contains 3 additional Strongboxes', 'Area contains an additional Shrine'].some((line) => alternatives(text).test(line))).toBe(false);
  });

  it('inside one class the mark of the wording the map check shows wins (round 3)', async () => {
    await loadGameDataInLanguage('en');
    const shown = 'Map contains an additional Strongbox';
    const hidden = 'Area contains an additional Strongbox';
    // Good on the shown wording, deadly on a hidden one: the map check shows good, so nothing is dimmed.
    expect(mapRollingRegex(config([[shown, 'g--'], [hidden, 'd--']]), ['d'], 'en').text).toBe('');
    // Whatever order the entries come in (round 4).
    expect(mapRollingRegex(config([[hidden, 'd--'], [shown, 'g--']]), ['d'], 'en').text).toBe('');
    // Seen ("s", the eye) on the shown wording: the map check shows no mark, so nothing is dimmed either.
    expect(mapRollingRegex(config([[shown, 's--'], [hidden, 'd--']]), ['d'], 'en').text).toBe('');
    // Only the hidden wording marked: it stands for the class.
    const alone = mapRollingRegex(config([[hidden, 'd--']]), ['d'], 'en').text;
    expect(alone).toBe(mapRollingRegex(config([[shown, 'd--']]), ['d'], 'en').text);
    expect(alone).not.toBe('');
  });

  it('a value of 0 is no fixed value, as in the map check: "Players fire" with a roll is shown as "Monsters fire" (round 3)', async () => {
    await loadGameDataInLanguage('en');
    const { text } = mapRollingRegex(config([['Monsters fire # additional Projectiles', 'd--']]), ['d'], 'en');
    expect(alternatives(text).test('Players fire 2 additional Projectiles')).toBe(true);
  });

  it('a matcher listed twice counts by its first entry, as the editor shows it (round 1)', async () => {
    await loadGameDataInLanguage('en');
    const matcher = 'Players have #% less Recovery Rate of Life and Energy Shield';
    expect(mapRollingRegex(config([[matcher, '-'], [matcher, 'd']]), ['d'], 'en').text).toBe('');
    expect(mapRollingRegex(config([[matcher, 'd'], [matcher, '-']]), ['d'], 'en').text).toBe(`"!${mapModToken(matcher, 'en')}"`);
    // A mark with no text (hand-edited settings) is no mod: not listed as one without a token.
    expect(mapRollingRegex(config([['', 'd'], [matcher, 'd']]), ['d'], 'en').missing).toEqual([]);
  });

  it('a mod the game shows signed and with its range is still excluded', async () => {
    await loadGameDataInLanguage('en');
    const regex = alternatives(mapRollingRegex(config([['#% Monster Elemental Resistances', 'd--'], ['Monsters have #% Critical Damage Bonus', 'd--']]), ['d'], 'en').text);
    expect(regex.test('+31(30-34)% Monster Elemental Resistances')).toBe(true);
    expect(regex.test('Monsters have +22(21-25)% Critical Damage Bonus')).toBe(true);
    expect(regex.test('Monsters have 225(200-240)% increased Critical Hit Chance')).toBe(false);
  });

  it('says when the regex is longer than the game takes', async () => {
    await loadGameDataInLanguage('en');
    const many = allAreaMods().slice(0, 60).map((mod) => [mod.matchStr, 'd--'] as [string, string]);
    const regex = mapRollingRegex(config(many), ['d'], 'en');
    expect(regex.text.length).toBeGreaterThan(STASH_SEARCH_MAX_LENGTH);
    expect(regex.tooLong).toBe(true);
  });
});

describe('the "Map rolling" stash search group', () => {
  const groups = () => structuredClone(DEFAULT_STASH_SEARCH);
  const rolling = (out: ReturnType<typeof groups>) => out.find((g) => g.title === MAP_ROLLING_GROUP)!;

  it('adds the entry, then replaces its text on the next click', () => {
    const once = withMapRollingEntry(groups(), 'Non-deadly 1', '"!a|b"');
    expect(rolling(once).entries.at(-1)).toEqual({ id: 5, name: 'Non-deadly 1', text: '"!a|b"', hotkey: null });
    const twice = withMapRollingEntry(once, 'Non-deadly 1', '"!c"');
    expect(rolling(twice).entries.length).toBe(rolling(once).entries.length);
    expect(rolling(twice).entries.at(-1)?.text).toBe('"!c"');
    // The presets around it are untouched.
    expect(rolling(twice).entries.slice(0, -1)).toEqual(rolling(groups()).entries);
    expect(twice.find((g) => g.title === 'Dump sorting')).toEqual(groups()[1]);
  });

  it('keeps three pairs, named once in the interface language, however often the buttons are clicked', () => {
    let out = groups();
    const defaults = rolling(out).entries.length;
    // First round in English, then the interface language changes: the same six entries get updated.
    (['en', 'uk', 'ru'] as const).forEach((language, round) => {
      for (const profile of [1, 2, 3]) {
        for (const withWarnings of [false, true]) {
          const { name, known } = mapRollingEntryName(withWarnings, profile, language);
          out = withMapRollingEntry(out, name, `"!r${round}"`, known);
        }
      }
    });
    const entries = rolling(out).entries.slice(defaults);
    expect(entries.map((e) => e.name)).toEqual(['Non-deadly 1', 'Non warn-deadly 1', 'Non-deadly 2', 'Non warn-deadly 2', 'Non-deadly 3', 'Non warn-deadly 3']);
    expect(entries.every((e) => e.text === '"!r2"')).toBe(true);
    expect(new Set(entries.map((e) => e.id)).size).toBe(6);
  });

  it('names a new entry in the interface language', () => {
    const { name, known } = mapRollingEntryName(true, 2, 'uk');
    const out = withMapRollingEntry(groups(), name, '"!a"', known);
    expect(rolling(out).entries.at(-1)?.name).toBe('Без warn-deadly 2');
    // A later click in English finds it by its Ukrainian name.
    const en = mapRollingEntryName(true, 2, 'en');
    const again = withMapRollingEntry(out, en.name, '"!b"', en.known);
    expect(rolling(again).entries.at(-1)).toMatchObject({ name: 'Без warn-deadly 2', text: '"!b"' });
    expect(rolling(again).entries.length).toBe(rolling(out).entries.length);
  });

  it('makes the group when the user removed it', () => {
    const out = withMapRollingEntry(groups().slice(1), 'Non-deadly 2', '"!a"');
    expect(out.at(-1)).toEqual({ id: 3, title: 'Map rolling', enableHotkeys: true, entries: [{ id: 1, name: 'Non-deadly 2', text: '"!a"', hotkey: null }] });
  });
});
