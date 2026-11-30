// Extracts the text the game's stash search reads on a waystone besides the mod lines the map check
// marks, and writes src/app/map-check/map-search-lines.ts (the map rolling regex must not match any
// of it outside the marked mod). What the search reads is the owner's in-game probe of 29.11.2026
// (FINDINGS F-47): the advanced text (affix headers with names and tiers, roll ranges,
// " — Unscalable Value"), without "(augmented)" and without the item's description.
//
// Reads, read-only, the tables and stat descriptions our data generator fork already exported from
// the installed game (`..\poe-data-generator\poe2\dataParser\data\vendor`), English and Russian:
//
//   node scripts/map-search-lines.mjs
import * as fs from 'node:fs';

const VENDOR = new URL('../../poe-data-generator/poe2/dataParser/data/vendor/', import.meta.url);
const LANGS = { en: 'English', ru: 'Russian' };
// Mod domains a waystone's prefixes and suffixes come from: 6 area (the ordinary waystone mods),
// 28 abyss ("Abyssal", "of Siphoning"…), 35 the trial-map mods that share area stats ("of Exposure").
// No spawn-weight filter: a mod with no weight can still reach an item another way.
const WAYSTONE_DOMAINS = new Set([6, 28, 35]);
const PREFIX = 1;
const SUFFIX = 2;
const WAYSTONE_CLASS = 'Map';
// Header kinds the game writes before a mod's lines: "{ Prefix Modifier "Name" (Tier: 1) }".
const NAMED_HEADERS = ['ModDescriptionLinePrefix', 'ModDescriptionLineSuffix'];
const HEADER_WRAPPERS = ['ModDescriptionLineCrafted', 'ModDescriptionLineFractured', 'ModDescriptionLineDesecrated'];
const PLAIN_HEADERS = [
  'ModDescriptionLineImplicit',
  'ModDescriptionLineEnchantmentImplicit',
  'ModDescriptionLineCorruptedImplicit',
  'ModDescriptionLineUnique',
  'ModDescriptionLineVaalUnique',
];
const HEADER_TIERS = ['ModDescriptionLineTier', 'ModDescriptionLineRank', 'ModDescriptionLineLevel', 'ModDescriptionLineTierLevel', 'ModDescriptionLineRankLevel'];
// Property lines a waystone shows ("Revives Available: 0", "Pack Size: +16%"); the value is "#".
const NUMBER_PROPERTIES = ['ItemDisplayMapTier', 'NumberOfPortalsPerWaystone', 'ItemDisplayStringItemLevel'];
const PERCENT_PROPERTIES = [
  'ItemDisplayMapItemRarity',
  'ItemDisplayMapPack',
  'ItemDisplayMapMonsterRarity',
  'ItemDisplayMapMonsterEffectiveness',
  'ItemDisplayMapWaystoneDropChance',
  'ItemDisplayMapMagicMonsterQuantityBonus',
  'ItemDisplayMapRareMonsterQuantityBonus',
  'ItemDisplayMapExperienceGained',
];
const RARITIES = ['ItemDisplayStringNormal', 'ItemDisplayStringMagic', 'ItemDisplayStringRare', 'ItemDisplayStringUnique'];
const FLAGS = ['ItemPopupCorrupted', 'ItemPopupDoubleCorrupted', 'ItemPopupMirrored', 'ItemPopupUnidentified'];
const UNSCALABLE = 'DescriptionLabelFixedValueStat';

const table = (lang, name) => JSON.parse(fs.readFileSync(new URL(`tables/${lang}/${name}.json`, VENDOR), 'utf8'));
// The game's markup: "[Pack|Pack Size]" -> "Pack Size", "[Corrupted]" -> "Corrupted",
// "<italic>{<rgb(170,170,170)>{ — Unscalable Value}}" -> " — Unscalable Value".
const plain = (text) =>
  text
    .replace(/\[([^\]|]*)\|([^\]]*)\]/g, '$2')
    .replace(/\[([^\]]*)\]/g, '$1')
    .replace(/<[^>{}]*>\{/g, '{')
    .replace(/\{([^{}]*)\}/g, (all, inner) => (/^\d*(:[^}]*)?$/.test(inner) ? all : inner))
    .replace(/\{([^{}]*)\}/g, (all, inner) => (/^\d*(:[^}]*)?$/.test(inner) ? all : inner));
// Russian names carry every gender form: "<if:MS>{Быстрый}<elif:FS>{Быстрая}…" -> each form.
const forms = (name) => (name.includes('<if:') ? [...name.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]) : [name]);
const sorted = (values) => [...new Set(values.map((v) => v.trim()).filter(Boolean))].sort();
// "{0}", "{0:+d}", "{}" -> "#" (a "+d" format shows the sign: "+#").
const numbers = (text) => text.replace(/\{\d*(?::([^}]*))?\}/g, (_, format) => (format?.includes('+') ? '+#' : '#'));

// Stat description blocks: the English and Russian lines of every stat id, from all .csd files.
function readDescriptions() {
  const lines = new Map(); // stat id -> { English: Set, Russian: Set }
  const files = fs.readdirSync(new URL('files/', VENDOR)).filter((f) => f.endsWith('.csd'));
  for (const file of files) {
    const bytes = fs.readFileSync(new URL(`files/${file}`, VENDOR));
    const text = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le').slice(1) : bytes.toString('utf8');
    let ids = null;
    let lang = 'English';
    let expectIds = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (/^description\b/.test(line)) {
        expectIds = true;
        ids = null;
        lang = 'English';
        continue;
      }
      if (/^(no_description|include)\b/.test(line)) {
        ids = null;
        continue;
      }
      if (expectIds) {
        ids = line.split(/\s+/).slice(1);
        expectIds = false;
        continue;
      }
      if (!ids) continue;
      const langMatch = line.match(/^lang\s+"([^"]+)"/);
      if (langMatch) {
        lang = langMatch[1];
        continue;
      }
      const variant = line.match(/"((?:[^"\\]|\\.)*)"/);
      if (!variant || !(lang in { English: 1, Russian: 1 })) continue;
      for (const id of ids) {
        const entry = lines.get(id) ?? { English: new Set(), Russian: new Set() };
        for (const part of numbers(plain(variant[1])).split('\\n')) entry[lang].add(part.trim());
        lines.set(id, entry);
      }
    }
  }
  return lines;
}

const mods = table('English', 'Mods');
const stats = table('English', 'Stats');
const statIds = (mod) => [1, 2, 3, 4, 5, 6].map((i) => mod[`Stat${i}`]).filter((k) => k != null).map((k) => stats[k].Id);
const waystoneMods = mods.filter((m) => WAYSTONE_DOMAINS.has(m.Domain));
const affixes = waystoneMods.filter((m) => m.GenerationType === PREFIX || m.GenerationType === SUFFIX);
const modStatIds = new Set(waystoneMods.flatMap(statIds));
const waystoneClass = table('English', 'ItemClasses').find((c) => c.Id === WAYSTONE_CLASS)._index;
const baseRows = table('English', 'BaseItemTypes').filter((b) => b.ItemClass === waystoneClass).map((b) => b._index);
const wordRows = table('English', 'Words');
const descriptions = readDescriptions();

const out = {};
for (const [id, lang] of Object.entries(LANGS)) {
  const client = new Map(table(lang, 'ClientStrings').map((c) => [c.Id, c.Text ?? '']));
  const label = (cid) => {
    if (!client.has(cid)) throw new Error(`${lang}: no client string ${cid}`);
    return plain(client.get(cid));
  };
  const names = table(lang, 'Mods');
  const bases = table(lang, 'BaseItemTypes');
  const words = table(lang, 'Words');
  const classes = table(lang, 'ItemClasses');
  const wordList = (n) =>
    sorted(wordRows.filter((w) => w.Wordlist === n).flatMap((w) => forms(lang === 'English' ? words[w._index].Text ?? '' : words[w._index].Text2 || words[w._index].Text || '')));
  const tiers = HEADER_TIERS.map((cid) => numbers(label(cid)));
  const named = [
    ...NAMED_HEADERS.map(label),
    ...HEADER_WRAPPERS.flatMap((w) => NAMED_HEADERS.map((h) => label(w).replace('{0}', label(h)))),
  ];
  out[id] = {
    // Every waystone prefix and suffix name ("Impacting", "of the Prism").
    names: sorted(affixes.flatMap((m) => forms(names[m._index].Name ?? ''))),
    // Header lines: "{ Prefix Modifier "{0}" (Tier: #) }", the name left as {0}.
    headers: sorted([
      ...named.flatMap((h) => [`{ ${h} }`, ...tiers.map((t) => `{ ${h}${t} }`)]),
      ...PLAIN_HEADERS.map((cid) => `{ ${label(cid)} }`),
    ]),
    // Every line a stat of a waystone-domain mod can show, in this language ("+#% Monster
    // Elemental Resistances"): other mods' lines, hidden stats, and the sign the trade data leaves out.
    modLines: sorted([...modStatIds].flatMap((s) => [...(descriptions.get(s)?.[lang] ?? [])])),
    bases: sorted(baseRows.map((i) => numbers(bases[i].Name.replace(/\d+/g, '{0}')))),
    properties: sorted([
      ...NUMBER_PROPERTIES.map((cid) => `${label(cid)}: #`),
      ...PERCENT_PROPERTIES.map((cid) => `${label(cid)}: #%`),
      `${label('ItemDisplayStringClass')}: ${classes[waystoneClass].Name}`,
      ...RARITIES.map((cid) => `${label('ItemDisplayStringRarity')}: ${label(cid)}`),
      ...FLAGS.map(label),
    ]),
    unscalable: label(UNSCALABLE),
    rarePrefixes: wordList(1),
    rareSuffixes: wordList(2),
  };
  console.log(id, Object.entries(out[id]).map(([k, v]) => `${k} ${Array.isArray(v) ? v.length : JSON.stringify(v)}`).join(', '));
}

const missing = [...modStatIds].filter((s) => !descriptions.has(s));
console.log(`stats of waystone mods: ${modStatIds.size}, without a description (hidden): ${missing.length}`);

const header = `// Generated by scripts/map-search-lines.mjs from the game files: do not edit by hand.
// Text the stash search reads on a waystone besides the mod lines the map check marks (owner's probe,
// 29.11.2026, FINDINGS F-47): affix names and headers, every line of the waystone mods' stats, base
// names, property lines, " — Unscalable Value", and the words of rare names (a prefix word, then a
// suffix word: "Steel Course"). Numbers are "#"; the item's description is not searched.
`;
fs.writeFileSync(
  new URL('../src/app/map-check/map-search-lines.ts', import.meta.url),
  `${header}export interface MapSearchLines {
  names: string[];
  headers: string[];
  modLines: string[];
  bases: string[];
  properties: string[];
  unscalable: string;
  rarePrefixes: string[];
  rareSuffixes: string[];
}

export const MAP_SEARCH_LINES: Record<string, MapSearchLines> = ${JSON.stringify(out, null, 2)};\n`,
);
