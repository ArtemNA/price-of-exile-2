import { Component, computed, effect, signal, untracked } from '@angular/core';
import type { StatMatcher } from '@/web/map-check/common';
import { MAP_CHECK_PROFILES, STASH_SEARCH_MAX_LENGTH } from '../constants';
import { interfaceLanguage, TrPipe } from '../core/i18n';
import { settings, updateSettings } from '../core/settings';
import { gameDataLanguage, loadGameData } from '../game-data';
import { allAreaMods, decisionHasColor, decisionOf, filterAreaMods, StatTag, withDecision } from './map-check';
import type { MapRegex } from './map-regex';
import { MAP_ROLLING_GROUP, mapRollingEntryName, withMapRollingEntry } from './map-rolling-entry';

/** Marks the user can set per mod in the editor; the order of APT's columns. `label` is English, the template translates it. */
const COLUMNS = [
  { decision: 'w', label: 'Warning', class: 'accent-warn' },
  { decision: 'd', label: 'Deadly', class: 'accent-deadly' },
  { decision: 'g', label: 'Good', class: 'accent-good' },
] as const;

/** Settings page of the map check (APT `settings-maps.vue` + `SettingsMatcherEntry.vue`). */
@Component({
  selector: 'app-map-mods-editor',
  imports: [TrPipe],
  templateUrl: './map-mods-editor.html',
  host: { class: 'flex min-h-0 flex-1 flex-col gap-2' },
})
export class MapModsEditor {
  protected readonly columns = COLUMNS;
  protected readonly profiles = MAP_CHECK_PROFILES;
  protected readonly tags = StatTag;
  protected readonly config = computed(() => settings().mapCheck);
  protected readonly search = signal('');
  protected readonly onlySelected = signal(false);
  private readonly all = signal<StatMatcher[]>([]);
  /** Apart from the rest of the settings, so a new mark does not list the mods again. */
  private readonly language = computed(() => settings().language);
  /** Language of the game data the list and the regex come from; null while it loads. */
  private readonly dataLanguage = signal<string | null>(null);
  /** The regex generator, its own chunk (see map-rolling-entry.ts): only the buttons wait for it, not the list. */
  private readonly generator = signal<typeof import('./map-regex') | null>(null);
  /** A failed load of the generator: apart from `error`, which a language change clears (review round 2). */
  protected readonly generatorError = signal<string | null>(null);
  protected readonly ready = computed(() => this.dataLanguage() !== null && this.all().length > 0 && this.generator() !== null);
  protected readonly error = signal<string | null>(null);
  protected readonly list = computed(() => filterAreaMods(this.all(), this.config(), this.search(), this.onlySelected()));

  constructor() {
    import('./map-regex').then(
      (generator) => this.generator.set(generator),
      (e) => this.generatorError.set(String(e)),
    );
    // The result under the buttons stops matching the marks once they change, here or in the map
    // check popup (review round 6).
    // By content: a settings broadcast from the popup brings a new object with the same marks.
    const marks = computed(() => JSON.stringify([this.config().profile, this.config().selectedStats]));
    effect(() => {
      marks();
      untracked(() => this.regexResult.set(null));
    });
    // Marks are kept by the mod text of the game language, and the stash search reads the item in
    // that language: list the mods and build the regex in it, again when it changes in the settings.
    effect(() => {
      const lang = this.language();
      this.all.set([]);
      this.dataLanguage.set(null);
      this.error.set(null);
      this.regexResult.set(null);
      loadGameData(lang)
        .then(() => {
          // An older load of this language may finish while a newer one (after a switch back) waits.
          if (this.language() !== lang || gameDataLanguage() !== lang) return;
          this.all.set(allAreaMods());
          this.dataLanguage.set(lang);
        })
        .catch((e) => this.language() === lang && this.error.set(String(e)));
    });
  }

  protected decision(matcher: string): string {
    return decisionOf(this.config(), matcher);
  }

  protected marked(matcher: string): boolean {
    return decisionHasColor(this.config().selectedStats.find((s) => s.matcher === matcher)?.decision ?? '---', this.config().profile);
  }

  protected set(matcher: string, decision: string): void {
    // The regex shown under the buttons no longer matches the marks.
    this.regexResult.set(null);
    updateSettings({ mapCheck: withDecision(this.config(), matcher, decision) });
  }

  protected selectProfile(profile: number): void {
    this.regexResult.set(null);
    updateSettings({ mapCheck: { ...this.config(), profile } });
  }

  protected setShowNewStats(showNewStats: boolean): void {
    updateSettings({ mapCheck: { ...this.config(), showNewStats } });
  }

  /** What the last regex button did, shown under the buttons. */
  protected readonly regexResult = signal<RegexResult | null>(null);
  protected readonly maxLength = STASH_SEARCH_MAX_LENGTH;
  protected readonly groupName = MAP_ROLLING_GROUP;

  /**
   * Stash search regex skipping waystones with the current profile's deadly (and warning) mods, put
   * into the "Map rolling" group (owner, 27.11.2026): added the first time, its text updated after
   * that. The entry's name carries the profile, so each profile keeps its own pair.
   */
  protected generateRegex(withWarnings: boolean): void {
    const language = this.dataLanguage();
    const generator = this.generator();
    if (!language || !generator) return;
    const config = this.config();
    const regex = generator.mapRollingRegex(config, withWarnings ? ['d', 'w'] : ['d'], language);
    // Nothing marked, or longer than the game takes (cut off, it could end inside a token): the
    // entry keeps its text.
    if (!regex.text || regex.tooLong) {
      this.regexResult.set({ name: '', updated: false, ...regex });
      return;
    }
    const { name, known } = mapRollingEntryName(withWarnings, config.profile, interfaceLanguage());
    const before = settings().stashSearch.find((g) => g.title === MAP_ROLLING_GROUP)?.entries.some((e) => known.includes(e.name)) ?? false;
    const stashSearch = withMapRollingEntry(settings().stashSearch, name, regex.text, known);
    updateSettings({ stashSearch });
    // The entry keeps the name it was made with (maybe in another interface language): show that one.
    const shown = stashSearch.find((g) => g.title === MAP_ROLLING_GROUP)?.entries.find((e) => known.includes(e.name))?.name ?? name;
    this.regexResult.set({ name: shown, updated: before, ...regex });
  }
}

interface RegexResult extends MapRegex {
  /** The stash search entry written; empty when nothing was written. */
  name: string;
  /** The entry was there before and only its text changed. */
  updated: boolean;
}
