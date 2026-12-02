// Advanced-text headers on waystones (stage 18.5 follow-up). Which headers the game can write on a
// waystone, from the game files (`..\poe-data-generator\poe2`, tables Mods / ClientStrings, read
// 01.12.2026): prefixes and suffixes of the waystone domains (6, 28, 35), Fractured and Desecrated
// (the trade site has fractured / desecrated ids for waystone stats), and "Enhancement" for the
// instilled Delirium mods (domain 6, generation 33: every map stat with an enchant id on the trade site
// comes from them). No waystone mod is crafted or a corruption enhancement. The game also has a level
// in the header: " (Tier: {0}, Lvl: {1})", " (Rank: {0}, Lvl: {1})", " (Lvl: {0})" (ru " (Ранг: {0},
// Ур.: {1})", " (Ур.: {0})"), which EE2's MODIFIER_LINE does not know: parseClipboard threw on it.
import { describe, expect, it } from 'vitest';
import { parseClipboard } from '@/parser';
import { mapCheckView } from '../src/app/map-check/map-check';
import { loadGameDataInLanguage } from './game-data';
import { affixHeaders, fixtureText, NAME, withFirstHeader, withInstilled } from './waystone-texts';

const NO_MARKS = { profile: 1, showNewStats: false, selectedStats: [] };

describe.each(['en', 'ru'])('waystone mod headers, %s', (lang) => {
  it('every affix header the game writes on a waystone keeps the mod under it in the map check', async () => {
    await loadGameDataInLanguage(lang);
    const plain = parseClipboard(fixtureText(lang))._unsafeUnwrap();
    const expected = mapCheckView(plain, NO_MARKS).stats.map(({ matcher, roll }) => ({ matcher, roll }));
    const headers = affixHeaders(lang);
    // Prefix and Suffix, each plain, Fractured and Desecrated, each with 6 suffixes (en; ru has 5).
    expect(headers.length).toBe(lang === 'en' ? 36 : 30);
    const wrong = headers.flatMap((header) => {
      const parsed = parseClipboard(withFirstHeader(lang, header));
      if (parsed.isErr()) return [`${header}: ${parsed.error}`];
      const shown = mapCheckView(parsed.value, NO_MARKS).stats.map(({ matcher, roll }) => ({ matcher, roll }));
      return JSON.stringify(shown) === JSON.stringify(expected) ? [] : [`${header}: ${JSON.stringify(shown)}`];
    });
    expect(wrong).toEqual([]);
  });

  it('reads the tier or the rank beside the level, and no tier from the level alone', async () => {
    await loadGameDataInLanguage(lang);
    const info = (header: string) => parseClipboard(withFirstHeader(lang, header))._unsafeUnwrap().newMods[0].info;
    const prefix = lang === 'en' ? 'Prefix Modifier' : 'Префикс';
    const [tier, rank, level] = lang === 'en' ? ['Tier', 'Rank', 'Lvl'] : ['Уровень', 'Ранг', 'Ур.'];
    expect(info(`{ ${prefix} "${NAME[lang]}" (${tier}: 3) }`)).toMatchObject({ name: NAME[lang], tier: 3, rank: undefined });
    // The ru client writes the tier with a level as "Ранг" (ClientStrings ModDescriptionLineTierLevel).
    if (lang === 'en') expect(info(`{ ${prefix} "${NAME[lang]}" (${tier}: 3, ${level}: 75) }`)).toMatchObject({ tier: 3, rank: undefined });
    expect(info(`{ ${prefix} "${NAME[lang]}" (${rank}: 2, ${level}: 75) }`)).toMatchObject({ name: NAME[lang], tier: undefined, rank: 2 });
    expect(info(`{ ${prefix} "${NAME[lang]}" (${level}: 75) }`)).toMatchObject({ name: NAME[lang], tier: undefined, rank: undefined });
    const fractured = lang === 'en' ? 'Fractured Prefix Modifier' : 'Расколотое Префикс';
    expect(info(`{ ${fractured} "${NAME[lang]}" (${rank}: 2, ${level}: 75) }`)).toMatchObject({ type: 'fractured', rank: 2 });
  });

  it('a header the game does not write still fails the parse', async () => {
    await loadGameDataInLanguage(lang);
    expect(parseClipboard(withFirstHeader(lang, `{ Prefix "${NAME[lang]}" (Tier 3) }`)).isErr()).toBe(true);
    expect(parseClipboard(withFirstHeader(lang, `{ "${NAME[lang]}" (Tier: 3, Lvl: 75) }`)).isErr()).toBe(true);
  });

  it('shows the instilled Delirium mods under "Enhancement"', async () => {
    await loadGameDataInLanguage(lang);
    const view = mapCheckView(parseClipboard(withInstilled(lang))._unsafeUnwrap(), NO_MARKS);
    expect(view.stats.filter((stat) => stat.type === 'enchant').map(({ roll }) => roll)).toEqual([9, 8]);
    expect(view.unknown).toEqual([]);
  });
});
