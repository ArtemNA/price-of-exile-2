// The stash search entries the map rolling regex goes to (owner, 27.11.2026). Apart from the
// generator (map-regex.ts), which the settings window loads only when the buttons are used: its
// game text (map-search-lines.ts) would not fit the window's initial bundle.

import { MAP_ROLLING_ENTRY_NAMES, type UiLang } from '../constants';
import type { StashSearchGroup } from '../core/settings';

/** The stash search group the regexes go to (the default group's title). */
export const MAP_ROLLING_GROUP = 'Map rolling';

/**
 * Entry of a profile and kind: three pairs, "Non-deadly 1" / "Non warn-deadly 1" … (owner,
 * 27.11.2026). `name` is in the interface language, used only when the entry is made; `known` is
 * the name in every interface language, so a later click updates that entry instead of adding one.
 */
export function mapRollingEntryName(withWarnings: boolean, profile: number, language: UiLang): { name: string; known: string[] } {
  const of = (names: { deadly: string; warnDeadly: string }) => `${withWarnings ? names.warnDeadly : names.deadly} ${profile}`;
  return { name: of(MAP_ROLLING_ENTRY_NAMES[language]), known: Object.values(MAP_ROLLING_ENTRY_NAMES).map(of) };
}

/**
 * Puts `text` into the "Map rolling" group: updates the text of the entry named any of `known`
 * (keeping its name), else adds one named `name`; makes the group when there is none.
 */
export function withMapRollingEntry(groups: StashSearchGroup[], name: string, text: string, known: string[] = [name]): StashSearchGroup[] {
  const group = groups.find((g) => g.title === MAP_ROLLING_GROUP);
  if (!group) {
    const id = Math.max(0, ...groups.map((g) => g.id)) + 1;
    return [...groups, { id, title: MAP_ROLLING_GROUP, enableHotkeys: true, entries: [{ id: 1, name, text, hotkey: null }] }];
  }
  const existing = group.entries.find((entry) => known.includes(entry.name));
  const entries = existing
    ? group.entries.map((entry) => (entry === existing ? { ...entry, text } : entry))
    : [...group.entries, { id: Math.max(0, ...group.entries.map((entry) => entry.id)) + 1, name, text, hotkey: null }];
  return groups.map((g) => (g === group ? { ...g, entries } : g));
}
