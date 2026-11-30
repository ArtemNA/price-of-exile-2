import * as fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAP_SEARCH_LINES } from '../src/app/map-check/map-search-lines';

// The text scripts/map-search-lines.mjs extracts from the game: everything the stash search reads on
// a waystone (FINDINGS F-47). Checked against real waystones copied in the game (Ctrl+Alt+C).
const FIXTURES = 'tests/fixtures/waystones';
const lines = (lang: string) =>
  fs.readFileSync(`public/data/${lang}/stats.ndjson`, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
// Numbers as the corpus writes them: "17", "+17", "-6", "17(15-19)", "36(40-36)" -> "#".
const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[-+]?\d+(\.\d+)?(\([-\d.]+-[-\d.]+\))?/g, '#')
    .replace(/[-+]#/g, '#')
    .trim();

/** The lines of a copied waystone the extracted text does not hold (blank lines and separators left out). */
function unexplained(lang: string, text: string): string[] {
  const data = MAP_SEARCH_LINES[lang];
  const known = new Set([...data.modLines, ...data.properties, ...data.bases].map(normal));
  const headers = data.headers.flatMap((header) => data.names.map((name) => normal(header.replace('{0}', name))));
  const rareNames = new Set(data.rarePrefixes.flatMap((prefix) => data.rareSuffixes.map((suffix) => normal(`${prefix} ${suffix}`))));
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/ \(augmented\)$/, '').trim())
    .filter((line) => line && line !== '--------')
    .filter((line) => {
      const n = normal(line);
      return !known.has(n) && !headers.includes(n) && !rareNames.has(n);
    });
}

describe('map search lines', () => {
  it('hold every line of a real waystone but its description', () => {
    const description = {
      en: 'Can be used in a Map Device, allowing you to enter a Map. Waystones can only be used once.',
      ru: 'Можно использовать в Машине картоходца, чтобы войти на карту. Путевые камни одноразовые.',
    };
    const files = fs.readdirSync(FIXTURES).sort();
    expect(files).toHaveLength(4);
    for (const file of files) {
      const lang = file.startsWith('ru-') ? 'ru' : 'en';
      expect(unexplained(lang, fs.readFileSync(`${FIXTURES}/${file}`, 'utf8')), file).toEqual([description[lang]]);
    }
  });

  it('hold every line of every mod the map check can mark, in its language', () => {
    for (const lang of ['en', 'ru']) {
      const known = new Set(MAP_SEARCH_LINES[lang].modLines.map(normal));
      const area = lines(lang).filter((stat) => stat.fromAreaMods || stat.fromUberAreaMods || stat.fromHeistAreaMods);
      expect(area.length, lang).toBeGreaterThan(80);
      const missing = area.flatMap((stat) =>
        stat.matchers.flatMap((matcher: { string: string }) => matcher.string.split('\n')).filter((part: string) => !known.has(normal(part))),
      );
      expect(missing, lang).toEqual([]);
    }
  });

  it('show the sign the trade data leaves out', () => {
    // The game's line for a markable mod line, where the game writes a sign before the number.
    const signed = (lang: string) => {
      const game = MAP_SEARCH_LINES[lang].modLines.filter((line) => /[-+]#/.test(line));
      const marked = lines(lang)
        .filter((stat) => stat.fromAreaMods)
        .flatMap((stat) => stat.matchers.map((matcher: { string: string }) => matcher.string));
      return [...new Set(game.filter((line) => marked.some((m: string) => !/[-+]#/.test(m) && m === line.replace(/[-+]#/g, '#'))))].sort();
    };
    expect(signed('en')).toEqual(['+#% Monster Elemental Resistances', 'Monsters have +#% Critical Damage Bonus']);
    expect(signed('ru')).toEqual(['+#% к бонусу критического урона монстров', '+#% к сопротивлению монстров стихиям']);
  });

  it('write headers, properties and the unscalable mark as the game does', () => {
    const { en, ru } = MAP_SEARCH_LINES;
    expect(en.headers).toContain('{ Prefix Modifier "{0}" (Tier: #) }');
    expect(en.headers).toContain('{ Desecrated Suffix Modifier "{0}" (Tier: #) }');
    expect(ru.headers).toContain('{ Префикс "{0}" (Уровень: #) }');
    expect(en.properties).toEqual(expect.arrayContaining(['Pack Size: #%', 'Revives Available: #', 'Item Class: Waystones', 'Rarity: Rare', 'Corrupted']));
    expect(ru.properties).toEqual(expect.arrayContaining(['Размер групп монстров: #%', 'Доступно возрождений: #', 'Класс предмета: Путевые камни']));
    expect(en.bases).toEqual(['Waystone (Tier #)']);
    expect(ru.bases).toEqual(['Путевой камень (Ур. #)']);
    expect(en.unscalable).toBe(' — Unscalable Value');
    expect(ru.unscalable).toBe(' — Неизменяемое значение');
    // Russian affix names in every gender form, no markup left.
    expect(ru.names).toEqual(expect.arrayContaining(['Адский', 'Разрушительный', 'выносливости']));
    for (const data of [en, ru]) for (const list of Object.values(data)) for (const value of [list].flat()) expect(value).not.toMatch(/<if:|<[a-z]|\[[^\]]*\||\{\d+:|\{[1-9]|\{\}/);
  });
});
