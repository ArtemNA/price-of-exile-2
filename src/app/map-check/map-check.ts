// Map check: the item's map mods with the user's marks per profile.
// Port of EE2 `map-check/MapCheck.vue`, `MapStatButton.vue`, `settings-maps.vue` and the `isMapLike`
// check of `item-check/WidgetItemCheck.vue`. Decision strings and their helpers come unchanged
// from EE2 `web/map-check/common.ts`; EE2 mutates the config in place, here every change
// returns a new config for the settings signal.
// PoE2 waystones have no fixed area (no screenshot in the item data) and there is no Maven; the
// header shows the waystone's own numbers instead. Tablets open the item check.

import { CLIENT_STRINGS, STAT_BY_MATCH_STR, STATS_ITERATOR } from '@/assets/data';
import type { StatMatcher as DataMatcher } from '@/assets/data/interfaces';
import { ItemCategory, ItemRarity, type ParsedItem } from '@/parser';
import { DEFAULT_LANG, GAME_LANGS, type Lang, MAP_CHECK_NUMBERS } from '../constants';
import {
  type MapCheckConfig,
  type StatMatcher,
  StatTag,
  decisionCreate,
  decisionHasColor,
  isOutdated,
  type MapCheckStat,
  nextDecision,
} from '@/web/map-check/common';
import { prepareMapStats } from '@/web/map-check/prepare-map-stats';

/** One character of the decision string: d(eadly), w(arning), g(ood), s(een) or - (none). */
export type Decision = 'd' | 'w' | 'g' | 's' | '-';

export interface MapStat {
  matcher: string;
  roll?: number;
  /** Modifier type (`explicit`, `enchant`…), as EE2 `prepareMapStats` gives it. */
  type?: string;
  decision: Decision;
}

/** One of the waystone's own numbers; `label` is English, the panel translates it. */
export interface MapNumber {
  label: string;
  value: number;
  percent: boolean;
}

export interface MapCheckView {
  name: string;
  tier?: number;
  corrupted: boolean;
  unidentified: boolean;
  /** Revives, pack size, rarity… the item shows; 0 revives is shown too. */
  numbers: MapNumber[];
  stats: MapStat[];
  /**
   * Mod lines the stat data does not know (EE2 shows them all), roll ranges removed. Such a line can
   * be the second line of a hybrid mod whose first line is known (FINDINGS F-09).
   */
  unknown: string[];
  /** Marked mods whose wording the stat data no longer has. */
  hasOutdated: boolean;
}

/** Waystones and logbooks open the map check instead of the item check. */
export function isMapLike(item: ParsedItem): boolean {
  const { category, rarity, info } = item;
  return (
    ((category === ItemCategory.Waystone || category === ItemCategory.Map) && rarity !== ItemRarity.Unique) ||
    info.refName === 'Expedition Logbook'
  );
}

/**
 * Marks are mod texts of one game language; with the two we have, the Russian ones are those in
 * Cyrillic. Marks of the other language than the game data's are kept for when it comes back.
 */
export function markLanguage(matcher: string): Lang {
  return /[а-яё]/i.test(matcher) ? 'ru' : 'en';
}

/** The language of the loaded game data, by the first line of its items ("Item Class: "). */
function dataLanguage(): Lang {
  return GAME_LANGS.find((lang) => lang.itemClass === CLIENT_STRINGS?.ITEM_CLASS)?.id ?? DEFAULT_LANG;
}

/** A mark whose mod the game data no longer has (EE2 `isOutdated`), among those of its language. */
function isOutdatedMark(profile: number, entry: MapCheckStat): boolean {
  return markLanguage(entry.matcher) === dataLanguage() && isOutdated(profile, entry);
}

export function decisionOf(config: MapCheckConfig, matcher: string, profile = config.profile): Decision {
  const entry = config.selectedStats.find((stat) => stat.matcher === matcher);
  return (entry?.decision[profile - 1] ?? '-') as Decision;
}

/**
 * Wordings of one stat the map check shows as one (EE2 `translateStatWithRoll` takes the first of
 * them): the same fixed value, or no fixed value (0 counts as none, `roll.option` is falsy) and the
 * same sign. "Area / Map / Your Maps contain an additional Strongbox" are one class.
 */
export function sameClass(a: DataMatcher, b: DataMatcher): boolean {
  const kind = (m: DataMatcher) => (m.value ? `=${m.value}` : m.negate ? '-' : '+');
  return kind(a) === kind(b);
}

/** The wordings of `matcher`'s class, the one the map check shows first; just `matcher` when unknown. */
export function wordingClass(matcher: string): string[] {
  const found = STAT_BY_MATCH_STR(matcher);
  if (!found) return [matcher];
  return found.stat.matchers.filter((other) => sameClass(other, found.matcher)).map((other) => other.string);
}

/**
 * The mark the map check and the stash regex give a mod (review round 4, 30.11.2026: one rule for
 * both): its own mark, or when it has none (`-`), the first mark on another wording of its class.
 * The editor lists every wording, the map check shows one per class.
 */
export function classDecision(config: MapCheckConfig, matcher: string, profile = config.profile): Decision {
  const own = decisionOf(config, matcher, profile);
  if (own !== '-') return own;
  for (const wording of wordingClass(matcher)) {
    const decision = decisionOf(config, wording, profile);
    if (decision !== '-') return decision;
  }
  return '-';
}

/**
 * Marks `matcher` in the current profile. A mark covers its class (classDecision), so the other
 * wordings of the class lose theirs in this profile: the editor, the map check and the regex then
 * show one mark per class, and the map check can clear it (review round 5).
 */
export function withDecision(config: MapCheckConfig, matcher: string, value: string): MapCheckConfig {
  const set = (stats: MapCheckStat[], wording: string, mark: string): MapCheckStat[] => {
    const entry = stats.find((stat) => stat.matcher === wording);
    if (!entry && mark === '-') return stats;
    // An entry without marks in any profile is dropped; APT keeps it. Every entry of the matcher
    // goes, so a second one (hand-edited settings) does not take its place.
    const decision = decisionCreate(mark, config.profile, entry?.decision);
    const rest = stats.filter((stat) => stat.matcher !== wording);
    return decision.replaceAll('-', '') ? [...rest, { matcher: wording, decision }] : rest;
  };
  const others = wordingClass(matcher).filter((wording) => wording !== matcher);
  const cleared = others.reduce((stats, wording) => set(stats, wording, '-'), config.selectedStats);
  return { ...config, selectedStats: set(cleared, matcher, value) };
}

/** Click on a mod: none → deadly → warning → good → seen → deadly; the eye button (toggleSeen) clears it. */
export function cycleDecision(config: MapCheckConfig, matcher: string): MapCheckConfig {
  // From the mark the map check shows (the class mark), so a click always changes what it shows.
  return withDecision(config, matcher, nextDecision(classDecision(config, matcher)));
}

/** The eye button with "show icon for new mods" on: mark as seen, or back to new. */
export function toggleSeen(config: MapCheckConfig, matcher: string): MapCheckConfig {
  if (!config.showNewStats) return config;
  return withDecision(config, matcher, classDecision(config, matcher) === '-' ? 's' : '-');
}

export function mapCheckView(item: ParsedItem, config: MapCheckConfig): MapCheckView {
  const numbers: MapNumber[] = [];
  for (const { field, label, percent } of MAP_CHECK_NUMBERS) {
    const value = item[field];
    if (value != null && !Number.isNaN(value)) numbers.push({ label, value, percent });
  }
  return {
    name: item.info.name,
    tier: item.mapTier,
    corrupted: item.isCorrupted,
    unidentified: item.isUnidentified,
    numbers,
    stats: prepareMapStats(item).map(({ matcher, roll, type }) => ({ matcher, roll, type, decision: classDecision(config, matcher) })),
    unknown: item.unknownModifiers.map((mod) => withoutRollRange(mod.text)),
    hasOutdated: config.selectedStats.some((entry) => isOutdatedMark(config.profile, entry)),
  };
}

/** "+26(26-30)% to…" → "+26% to…": the game's advanced mod text puts the tier range after the roll. */
export function withoutRollRange(text: string): string {
  return text.replace(/(\d)\(-?[\d.]+--?[\d.]+\)/g, '$1');
}

/** Matcher text split around `#`, with the roll in its place (APT `ItemModifierText.vue`). */
export function modTextParts(text: string, roll?: number): Array<{ text: string; value?: boolean }> {
  const parts: Array<{ text: string; value?: boolean }> = [];
  const pieces = text.split(/(?<![#])[+-]?[#]/gm);
  pieces.forEach((piece, idx) => {
    if (piece !== '') parts.push({ text: piece });
    if (idx !== pieces.length - 1) parts.push(roll == null ? { text: '#' } : { text: String(roll), value: true });
  });
  return parts;
}

function tagToShowOrder(tag?: StatTag): number {
  switch (tag) {
    case StatTag.UberMapExclusive:
      return 1;
    case StatTag.HeistExclusive:
      return 2;
  }
  return 0;
}

/** Every map mod the editor can mark: ordinary first, then uber map and heist exclusive. */
export function allAreaMods(): StatMatcher[] {
  const out: StatMatcher[] = [];
  for (const stat of STATS_ITERATOR('AreaMods')) {
    // EE2 `settings-maps.vue findAllAreaMods`.
    if (!stat.fromAreaMods && !stat.fromUberAreaMods && !stat.fromHeistAreaMods) continue;
    const tag =
      stat.fromHeistAreaMods && !stat.fromAreaMods
        ? StatTag.HeistExclusive
        : stat.fromUberAreaMods && !stat.fromAreaMods
          ? StatTag.UberMapExclusive
          : undefined;
    for (const matcher of stat.matchers) out.push({ matchStr: matcher.string, tag });
  }
  out.sort((a, b) => tagToShowOrder(a.tag) - tagToShowOrder(b.tag) || a.matchStr.localeCompare(b.matchStr));
  return out;
}

/** Settings list (APT `settings-maps.vue filteredStats`): outdated marks first, then the search result. */
export function filterAreaMods(
  all: StatMatcher[],
  config: MapCheckConfig,
  search: string,
  onlySelected: boolean,
): StatMatcher[] {
  const words = search.toLowerCase().split(' ');
  const selected = new Set(
    config.selectedStats.filter((entry) => decisionHasColor(entry.decision, config.profile)).map((entry) => entry.matcher),
  );
  const outdated = config.selectedStats
    .filter((entry) => isOutdatedMark(config.profile, entry))
    .map((entry) => ({ matchStr: entry.matcher, tag: StatTag.Outdated }));
  const found = all.filter((stat) => {
    const text = stat.matchStr.toLowerCase();
    if (!words.every((word) => text.includes(word))) return false;
    return !onlySelected || selected.has(stat.matchStr);
  });
  return [...outdated, ...found];
}

export { decisionHasColor, StatTag };
