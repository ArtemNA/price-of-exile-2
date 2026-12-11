import type { Lang } from '../constants';

/**
 * The Expedition remnant runes the overlay ranks, in the order to take them (the owner's list,
 * 2026-12-11): Opulent first when it carries over to the next remnants, else last; Power first when
 * there is no Opulent at the start; then Death, Bond, Rebirth; Time at the very end. Oath is not
 * taken (`RUNE_SKIP`). Repeats do not stack. Names are the game's own (poe2db.tw page titles, without the word "Rune").
 */
export type RuneSlot = 'no' | 'yes' | 'fallback';

export interface RuneTier {
  id: string;
  /** Name in each game language, as the game shows it on the remnant. */
  name: Record<Lang, string>;
  /**
   * When in the chain to take it: start, middle, end. `fallback`: only when the main place does not
   * work out (Opulent goes last when it does not carry over); drawn hatched.
   */
  when: readonly [RuneSlot, RuneSlot, RuneSlot];
  /** Colour of the rank: gold for the best, then orange, blue, violet. */
  colour: string;
}

const GOLD = '#f0d48a';
const ORANGE = '#e39b48';
const BLUE = '#7cc4ff';
const VIOLET = '#b7a6e8';

export const RUNE_TIERS: readonly RuneTier[] = [
  { id: 'opulent', name: { en: 'Opulent', ru: 'Богатства' }, when: ['yes', 'no', 'fallback'], colour: GOLD },
  { id: 'power', name: { en: 'Power', ru: 'Силы' }, when: ['yes', 'no', 'no'], colour: ORANGE },
  { id: 'death', name: { en: 'Death', ru: 'Смерти' }, when: ['no', 'yes', 'no'], colour: BLUE },
  { id: 'bond', name: { en: 'Bond', ru: 'Связи' }, when: ['no', 'yes', 'no'], colour: BLUE },
  { id: 'rebirth', name: { en: 'Rebirth', ru: 'Перерождения' }, when: ['no', 'yes', 'no'], colour: BLUE },
  { id: 'time', name: { en: 'Time', ru: 'Времени' }, when: ['no', 'no', 'yes'], colour: VIOLET },
];

/**
 * Runes not to take: Oath (it can brick the run) and every other remnant rune, low-value fillers
 * (the owner's choice, 2026-12-11). `label` is for `tr`, `{0}` = Oath in the game language.
 */
export const RUNE_SKIP = {
  name: { en: 'Oath', ru: 'Клятвы' } as Record<Lang, string>,
  label: '{0} and any other rune',
  hint: 'skip',
  colour: '#f08f7a',
} as const;

/**
 * The two rules the order alone does not tell, in English for `tr`; `{0}` and `{1}` are the names
 * of Opulent and Power in the game language.
 */
export const RUNE_NOTES = [
  '{0} first if it carries over, else last; no {0}: {1} first.',
  'Repeats do not stack.',
] as const;
