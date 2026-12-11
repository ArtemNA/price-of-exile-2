/**
 * The Expedition price reader's rows: the OCR lines of the "Runeshape Combinations" panel ("3x
 * Gemcutter's Prism", ru "Руна агонии Фенумы (1)") become an item and a quantity, matched to the game's
 * item names (OCR slips such as "Cemcutter's" or "IX" for "1x" allowed), then a price label.
 * Ideas from PoeAncientsPriceHelper (stack markers, fuzzy names); no code of it: it has no licence.
 */

export interface ReaderLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReaderRow {
  /** The line it came from. */
  line: ReaderLine;
  quantity: number;
  /** The name as read (cleaned). */
  read: string;
}

/** An item the game has, as the matcher knows it. */
export interface NameEntry {
  ns: string;
  /** Name in the game language, as the panel shows it. */
  name: string;
  /** English name, for prices. */
  refName: string;
}

/** Characters OCR reads instead of the digit 1 before the "x" ("IX", "lx", "|x"). */
const ONE_LOOKALIKES = /[Il|!i]/g;

/** "3x Name", "IX Name" (1x), "13x Name" (a stray mark read as 1: "13x" stays 13, it is rare). */
const EN_ROW = /^\s*([0-9Il|!i]{1,3})\s*[xXхХ×]\s+(.+?)\s*$/;
/** ru: "Name (1)". */
const RU_ROW = /^\s*(.+?)\s*\((\d{1,3})\)\s*$/;

/** A line as a row: its quantity and name, or null when it holds no letters to match. */
export function parseLine(line: ReaderLine): ReaderRow | null {
  let text = line.text.replace(/[’`´]/g, "'");
  // Trailing scraps: "Lesser Stone Rune ( ," (a picture edge read as marks).
  text = text.replace(/[\s([{,.;:-]+$/, '');
  let quantity = 1;
  let read = text;
  const ru = RU_ROW.exec(text);
  const en = !ru && EN_ROW.exec(text);
  if (ru) {
    read = ru[1];
    quantity = Number(ru[2]);
  } else if (en) {
    const digits = en[1].replace(ONE_LOOKALIKES, '1');
    if (/^\d+$/.test(digits)) {
      quantity = Number(digits);
      read = en[2];
    }
  }
  read = read.trim();
  if (!/\p{L}{3}/u.test(read) || quantity < 1) return null;
  return { line, quantity, read };
}

/** Lower case, letters and digits only, one space between words: what OCR keeps reliably. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function levenshtein(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > limit) return limit + 1;
    prev = row;
  }
  return prev[b.length];
}

/** Finds names fast: exact first, then the closest within a few slips (one per 8 letters, at least one). */
export class NameMatcher {
  private readonly exact = new Map<string, NameEntry>();
  private readonly byLength = new Map<number, Array<[string, NameEntry]>>();

  constructor(entries: Iterable<NameEntry>) {
    for (const entry of entries) {
      const key = normalizeName(entry.name);
      if (!key || this.exact.has(key)) continue;
      this.exact.set(key, entry);
      const list = this.byLength.get(key.length) ?? [];
      list.push([key, entry]);
      this.byLength.set(key.length, list);
    }
  }

  match(read: string): NameEntry | null {
    const key = normalizeName(read);
    if (!key) return null;
    const exact = this.exact.get(key);
    if (exact) return exact;
    const limit = Math.max(1, Math.floor(key.length / 8));
    let best: NameEntry | null = null;
    let bestDistance = limit + 1;
    let tie = false;
    for (let length = key.length - limit; length <= key.length + limit; length++) {
      for (const [name, entry] of this.byLength.get(length) ?? []) {
        const distance = levenshtein(key, name, bestDistance);
        if (distance < bestDistance) [best, bestDistance, tie] = [entry, distance, false];
        else if (distance === bestDistance && best && best.refName !== entry.refName) tie = true;
      }
    }
    // Two names equally close: a guess would be a wrong price.
    return tie ? null : best;
  }
}

export interface PricedRow extends ReaderRow {
  item: NameEntry;
}

/** The rows of the lines that name an item the game has. */
export function matchRows(lines: ReaderLine[], matcher: NameMatcher): PricedRow[] {
  return lines.flatMap((line) => {
    const row = parseLine(line);
    const item = row && matcher.match(row.read);
    return row && item ? [{ ...row, item }] : [];
  });
}
