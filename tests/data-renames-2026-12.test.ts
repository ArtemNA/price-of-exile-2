// Stat wordings the game changed on 2026-12-11 for the same stat id (so the same trade id), copied
// from the PoE2 data generator (poe-data-generator/poe2, tools/apply_to_app.py --refresh-text) on top
// of EE2's data. Each test fails on the data before the copy: the line is unknown or, for the bleeding
// pair, matched to the other stat. See docs/FINDINGS.md (F-54).
import { beforeAll, describe, expect, it } from 'vitest';
import { parseClipboard, type ParsedItem } from '@/parser';
import { ItemCategory } from '@/parser/meta';
import { createTradeRequest } from '../src/lib/ee2/web/price-check/trade/pathofexile-trade';
import { requestFilters } from '../src/app/price-check/filter-view';
import { activePreset, createItemPresets } from '../src/app/price-check/price-check';
import { setHttpFetch } from '../src/app/core/http';
import { loadGameDataInLanguage } from './game-data';

// No requests: the trade site is not needed to read the items.
beforeAll(() => setHttpFetch(() => Promise.reject(new Error('offline test'))));

const crossbow = (implicit: string, explicits: string, runes = '') => `Item Class: Crossbows
Rarity: Rare
Storm Core
Gemini Crossbow
--------
Quality: +20% (augmented)
Physical Damage: 74-231 (augmented)
Critical Hit Chance: 5.00%
Attacks per Second: 1.89 (augmented)
Reload Time: 0.93 (augmented)
--------
Requires: Level 78, 89 Str, 89 Dex
--------
Sockets: S S
--------
Item Level: 80
--------
${runes ? `${runes}\n--------\n` : ''}{ Implicit Modifier }
${implicit}
--------
${explicits}`;

const parse = (text: string): ParsedItem => parseClipboard(text)._unsafeUnwrap();

/** The trade ids of the stat filters the price check would send for the item. */
function tradeIds(item: ParsedItem): string[] {
  const preset = activePreset(createItemPresets(item, 'Standard'));
  const query = createTradeRequest(requestFilters(preset.filters), preset.stats, item).query as {
    stats: { filters: { id: string }[] }[];
  };
  return [...preset.stats.flatMap((filter) => filter.tradeId), ...query.stats.flatMap((group) => group.filters.map((f) => f.id))];
}

describe('stat wordings changed by the game (en)', () => {
  beforeAll(async () => {
    await loadGameDataInLanguage('en');
  });

  it.each([
    // explicit: "Attacks with this Weapon" became "Hits with this Weapon"
    ['explicit', '{ Prefix Modifier "Searing" (Tier: 1) — Elemental, Fire }\nHits with this Weapon Penetrate 15% Fire Resistance', 'explicit.stat_3398283493'],
    // explicit: case only ("Reload Speed" → "Reload speed")
    ['explicit', '{ Suffix Modifier "of Reloading" (Tier: 1) — Attack, Speed }\n25% increased Reload speed', 'explicit.stat_710476746'],
    // explicit: shield raise became Blocking
    ['explicit', '{ Suffix Modifier "of the Wall" (Tier: 1) }\nYou take 20% of damage from Blocked Hits while Blocking', 'explicit.stat_3694078435'],
    // explicit: the bleeding chance without "on Hit" (its old wording is now the other stat's)
    ['explicit', '{ Suffix Modifier "of Bleeding" (Tier: 1) — Physical, Attack, Ailment }\n20% chance to inflict Bleeding', 'explicit.stat_2174054121'],
  ])('%s: %s', (_type, mod, tradeId) => {
    const item = parse(crossbow('Loads an additional bolt', mod));
    expect(item.category).toBe(ItemCategory.Crossbow);
    expect(item.unknownModifiers).toEqual([]);
    expect(tradeIds(item)).toContain(tradeId);
  });

  it('implicit: "chance to cause Bleeding on Hit" became "inflict", not the explicit stat of that old wording', () => {
    const item = parse(crossbow('15% chance to inflict Bleeding on Hit', '{ Suffix Modifier "of Acclaim" (Tier: 1) — Attack, Speed }\n18(17-19)% increased Attack Speed'));
    expect(item.unknownModifiers).toEqual([]);
    const ids = tradeIds(item);
    expect(ids).toContain('implicit.stat_1519615863');
    expect(ids).not.toContain('explicit.stat_2174054121');
  });

  it('rune: "Pin duration" → "Pin Duration"', () => {
    const item = parse(crossbow('Loads an additional bolt', '{ Suffix Modifier "of Acclaim" (Tier: 1) — Attack, Speed }\n18(17-19)% increased Attack Speed', '20% increased Pin Duration (rune)'));
    expect(item.unknownModifiers).toEqual([]);
    const rune = item.newMods.flatMap((mod) => mod.stats).find((stat) => stat.stat.ref.includes('Pin'));
    expect(rune?.stat.trade.ids.rune).toEqual(['rune.stat_3985867204']);
  });
});

describe('stat wordings changed by the game (ru)', () => {
  beforeAll(async () => {
    await loadGameDataInLanguage('ru');
  });

  const ring = (suffix: string) => `Класс предмета: Кольца
Редкость: Редкий
Зловещая спираль
Радужное кольцо
--------
Требуется: Уровень 43
--------
Уровень предмета: 75
--------
{ Собственное свойство }
+7(7-10)% к сопротивлению всем стихиям
--------
{ Префикс "Юркий" (Уровень: 5) }
+104(80-107) к уклонению
${suffix}`;

  it.each([
    // en and ru both changed: "Атаки этим оружием" → "Удары этим оружием"
    ['{ Суффикс "огня" (Уровень: 1) }\nУдары этим оружием пробивают 15% сопротивления огню', 'explicit.stat_3398283493'],
    // ru only: "журналов экспедиции" → "журналов Экспедиции"
    ['{ Суффикс "экспедиции" (Уровень: 1) }\n20% увеличение количества журналов Экспедиции, выпадающих из рунических монстров', 'explicit.stat_1083387327'],
  ])('%s', (suffix, tradeId) => {
    const item = parse(ring(suffix));
    expect(item.category).toBe(ItemCategory.Ring);
    expect(item.unknownModifiers).toEqual([]);
    expect(tradeIds(item)).toContain(tradeId);
  });
});
