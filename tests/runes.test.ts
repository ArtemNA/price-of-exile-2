import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS, RUNES_OPACITY_DEFAULT } from '../src/app/constants';
import { defaultSettings, upgradeSettings } from '../src/app/core/settings';
import { RUNE_NOTES, RUNE_SKIP, RUNE_TIERS } from '../src/app/runes/rune-tiers';

describe('rune overlay', () => {
  it('ranks six runes in the order to take them, Oath among those to skip', () => {
    expect(RUNE_TIERS.map((rune) => rune.name.en)).toEqual(['Opulent', 'Power', 'Death', 'Bond', 'Rebirth', 'Time']);
    // Russian names: the game's (poe2db /ru/ page titles without «Руна»).
    expect(RUNE_TIERS.map((rune) => rune.name.ru)).toEqual(['Богатства', 'Силы', 'Смерти', 'Связи', 'Перерождения', 'Времени']);
    expect(RUNE_SKIP.name).toEqual({ en: 'Oath', ru: 'Клятвы' });
  });

  it('takes Opulent early or last, Power early, Time at the end', () => {
    const when = Object.fromEntries(RUNE_TIERS.map((rune) => [rune.id, rune.when]));
    // Opulent's last place is the fallback (it did not carry over): hatched, not a second best place.
    expect(when['opulent']).toEqual(['yes', 'no', 'fallback']);
    expect(when['power']).toEqual(['yes', 'no', 'no']);
    expect(when['time']).toEqual(['no', 'no', 'yes']);
    expect(RUNE_TIERS.filter((rune) => rune.when.includes('fallback')).map((rune) => rune.id)).toEqual(['opulent']);
    expect(RUNE_NOTES[0]).toContain('{0}');
    expect(RUNE_SKIP.label).toBe('{0} and any other rune');
  });

  it('has a toggle hotkey and default settings', () => {
    expect(DEFAULT_HOTKEYS.runes).toBe('Alt+KeyR');
    expect(defaultSettings().runes).toEqual({ position: null, opacity: RUNES_OPACITY_DEFAULT });
  });

  it('keeps a usable stored place and opacity, drops anything else', () => {
    expect(upgradeSettings({ runes: { position: [0.25, 0.5], opacity: 0.9 } }).runes).toEqual({ position: [0.25, 0.5], opacity: 0.9 });
    for (const runes of [{ position: [2, 0.5], opacity: 0.1 }, { position: 'x', opacity: '1' }, null, 7]) {
      expect(upgradeSettings({ runes }).runes).toEqual({ position: null, opacity: RUNES_OPACITY_DEFAULT });
    }
    // Settings from before the overlay get its hotkey and defaults.
    const old = upgradeSettings({ configVersion: 5, hotkeys: { 'price-check': 'Ctrl+KeyD' } });
    expect(old.hotkeys.runes).toBe('Alt+KeyR');
    expect(old.runes.position).toBeNull();
  });
});
