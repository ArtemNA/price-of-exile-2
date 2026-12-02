// Waystone texts for the header tests: the owner's waystones with other headers or an instilled
// Delirium section (tests/waystone-headers.test.ts, tests/map-regex.test.ts).
import * as fs from 'node:fs';
import { MAP_SEARCH_LINES } from '../src/app/map-check/map-search-lines';

export const FIXTURE: Record<string, string> = { en: 'en-steel-course', ru: 'ru-istyazaemyi-kamen' };
export const NAME: Record<string, string> = { en: 'Impacting', ru: 'Адский' };
const ITEM_LEVEL: Record<string, string> = { en: 'Item Level: ', ru: 'Уровень предмета: ' };

export const fixtureText = (lang: string) => fs.readFileSync(`tests/fixtures/waystones/${FIXTURE[lang]}.txt`, 'utf8');

/** The owner's waystone with its first mod header replaced. */
export function withFirstHeader(lang: string, header: string): string {
  const lines = fixtureText(lang).split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith('{ '));
  lines[at] = header;
  return lines.join('\n');
}

/**
 * Header templates of a waystone's affixes, as the game writes them (`MAP_SEARCH_LINES.headers`, from
 * ClientStrings): plain, Fractured and Desecrated, each with every tier / rank / level suffix. Crafted
 * ones are left out: no waystone mod is crafted (game data).
 */
export function affixHeaders(lang: string): string[] {
  const crafted = lang === 'en' ? 'Crafted' : 'Ремесленное';
  return MAP_SEARCH_LINES[lang].headers
    .filter((header) => header.includes('"{0}"') && !header.includes(crafted))
    .map((header) => header.replace('{0}', NAME[lang]).replace('#', '3').replace('#', '75'));
}

/** Instilled Delirium on a waystone (game: InstilledMapDelirium2): its own "Enhancement" section. */
export const INSTILLED: Record<string, { header: string; lines: string[] }> = {
  en: { header: '{ Enhancement }', lines: ['Players in Area are 9% Delirious', '8% increased Pack Size'] },
  ru: { header: '{ Улучшение }', lines: ['Игроки в области на 9% безумны', '8% увеличение размера групп монстров'] },
};

export function withInstilled(lang: string, lines = INSTILLED[lang].lines): string {
  const text = fixtureText(lang).split(/\r?\n/);
  const at = text.findIndex((line) => line.startsWith(ITEM_LEVEL[lang])) + 2;
  return [...text.slice(0, at), INSTILLED[lang].header, ...lines, '--------', ...text.slice(at)].join('\n');
}
