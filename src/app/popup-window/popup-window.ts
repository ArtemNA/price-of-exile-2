import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { listen } from '@tauri-apps/api/event';
import { parseClipboard, type ParsedItem } from '@/parser';
import { Currency } from '../shared/currency';
import { currencyRates, trackCurrencyRates } from '../core/currency-rates';
import { divineFractions, formatAmount, type NinjaRates } from '../core/ninja-prices';
import { loadI18n, t, TranslatePipe, tr, TrErrorPipe, TrPipe } from '../core/i18n';
import { Leagues } from '../core/leagues';
import { settings } from '../core/settings';
import { loadGameData } from '../game-data';
import { openUrl } from '@tauri-apps/plugin-opener';
import { CheckTarget, host, ItemActionEvent, ItemTextEvent } from '../host';
import { itemAction } from '../core/item-links';
import { GAME_LANGS, ITEM_CHECK_WIDTH, type Lang, MAP_CHECK_WIDTH, STASH_PANEL_WIDTH } from '../constants';
import { ItemCheckPanel } from '../item-check/item-check-panel';
import { isMapLike } from '../map-check/map-check';
import { MapCheckPanel } from '../map-check/map-check-panel';
import { StashPanel } from '../stash-search/stash-panel';
import { NgComponentOutlet } from '@angular/common';
import { PriceCheckPanel } from '../price-check/price-check-panel';
import { themeById } from '../themes';
import { identifiedVariants, identifyAs, needsIdentification } from '../price-check/unidentified';
import { UnidentifiedPicker } from '../price-check/unidentified-picker';
import type { BaseType } from '@/assets/data';
import { ItemView, lacksModDetails, toItemView } from './item-view';
import { installPriceReader } from '../reader/reader-pricing';

/** The popup: price check (title bar with league and divine rates, filters, listings), item check or map check. */
@Component({
  selector: 'app-popup-window',
  imports: [NgComponentOutlet, ItemCheckPanel, MapCheckPanel, StashPanel, UnidentifiedPicker, Currency, TranslatePipe, TrPipe, TrErrorPipe],
  templateUrl: './popup-window.html',
  // Esc normally reaches the host's keyboard hook; while the popup has the keyboard
  // (typing into a field) it arrives here instead.
  host: { '(document:keydown.escape)': 'close()' },
})
export class PopupWindow {
  protected readonly target = signal<CheckTarget>('price-check');
  /**
   * The window is still at the host's default size until the first fit: no scrollbar then, or it
   * flashes for a frame while the content does not fit yet.
   */
  protected readonly fitting = signal(false);
  protected readonly parsed = signal<ParsedItem | null>(null);
  protected readonly item = signal<ItemView | null>(null);
  protected readonly error = signal<string | null>(null);
  /** The item is in another game language than the settings: their labels. */
  protected readonly languageMismatch = signal<{ copied: string; chosen: string } | null>(null);
  /** Uniques an unidentified unique can be, while the user has not picked one (price check only). */
  protected readonly variants = signal<BaseType[]>([]);
  /** The price check of the theme (an addon may bring its own view over the same logic). */
  protected readonly priceCheckView = computed(() => themeById(settings().theme).priceCheck ?? PriceCheckPanel);
  /** The theme's own unidentified unique picker, if it has one; `pick` is its callback. */
  protected readonly themePicker = computed(() => themeById(settings().theme).unidentifiedPicker ?? null);
  protected readonly pick = (unique: BaseType) => this.identify(unique);
  /** The theme's own price check shows the "copied without mod details" note inside its layout. */
  protected readonly themeShowsWarning = computed(() => this.target() === 'price-check' && !!themeById(settings().theme).priceCheck);
  /** A price check with nothing to show, in the theme's own view (if it has one). */
  protected readonly themeMessageView = computed(() =>
    this.target() === 'price-check' ? (themeById(settings().theme).priceCheckMessage ?? null) : null,
  );
  /** What a price check without an item says: the same texts as our own layout. */
  protected readonly priceCheckMessage = computed<{ text: string; tone: 'error' | 'warning' | 'info' }>(() => {
    const lang = this.languageMismatch();
    if (lang) {
      return {
        text: tr('The game copied this item in {0}, but the game language in the settings is {1}. Change it in Settings → General → Game language.', lang.copied, lang.chosen),
        tone: 'warning',
      };
    }
    const message = this.error();
    if (message) return { text: tr('Cannot read this item: {0}', t(message)), tone: 'error' };
    return { text: tr('Hover an item in the game and press the price check or item check hotkey.'), tone: 'info' };
  });
  protected readonly menu = signal<'league' | 'divine' | null>(null);
  protected readonly settings = settings;
  protected readonly leagues = inject(Leagues);
  protected readonly rates = currencyRates.rates;
  protected readonly ratesUpdated = currencyRates.updatedAt;
  /** Copied without advanced descriptions: its mods are missing, the copy keys need a look. */
  protected readonly noModDetails = computed(() => {
    const item = this.parsed();
    return item !== null && lacksModDetails(item);
  });
  protected readonly mapCheck = computed(() => {
    const item = this.parsed();
    return this.target() === 'item-check' && item !== null && isMapLike(item);
  });
  protected readonly title = computed(() =>
    tr(
      this.target() === 'price-check'
        ? 'Price check'
        : this.target() === 'stash-search'
          ? 'Stash search'
          : this.mapCheck()
            ? 'Map check'
            : 'Item check',
    ),
  );
  /** Item and map check content; the window takes its height (see `fit`). */
  private readonly fitContent = viewChild<ElementRef<HTMLElement>>('fitContent');
  private readonly injector = inject(Injector);

  constructor() {
    // Load game data and UI strings while the popup is still hidden, so the first hotkey is fast.
    // The game language's data: loaded again when it changes in the settings (another language).
    const i18nReady = loadI18n();
    const load = (lang: Lang) => {
      const ready = Promise.all([loadGameData(lang), i18nReady]).catch((e) => {
        this.error.set(String(e));
        throw e;
      });
      ready.catch(() => {});
      return ready;
    };
    let dataLang = settings().language;
    let dataReady = load(dataLang);
    effect(() => {
      const lang = settings().language;
      if (lang !== dataLang) [dataLang, dataReady] = [lang, load(lang)];
    });
    void this.leagues.load();
    effect(() => trackCurrencyRates(settings().leagueId));
    installPriceReader(this.injector, () => dataReady.then(() => undefined));

    const unlisten = listen<ItemTextEvent>('item-text', async ({ payload }) => {
      host.popupLostKeyboard(); // a new check: the popup was hidden or never had it
      this.menu.set(null);
      this.error.set(null);
      this.languageMismatch.set(null);
      this.target.set(payload.target);
      this.fitting.set(payload.target !== 'price-check');
      void this.leagues.refreshIfOld();
      if (payload.target === 'stash-search') {
        afterNextRender(() => this.fit(), { injector: this.injector });
        return;
      }
      try {
        await dataReady;
      } catch {
        this.fitting.set(false);
        return;
      }
      const result = parseClipboard(payload.text);
      this.variants.set([]);
      if (result.isOk()) {
        let item = result.value;
        if (payload.target === 'price-check' && needsIdentification(item)) {
          const variants = identifiedVariants(item);
          // One possible unique: no need to ask (EE2 does the same).
          if (variants.length === 1) item = identifyAs(item, variants[0]);
          else this.variants.set(variants);
        }
        this.parsed.set(item);
        this.item.set(toItemView(item));
      } else {
        this.parsed.set(null);
        this.item.set(null);
        this.error.set(result.error);
        // Copied in another language than the settings say: tell which one to pick.
        const copiedIn = GAME_LANGS.find((lang) => payload.text.startsWith(lang.itemClass) || payload.text.startsWith(lang.rarity));
        const chosen = GAME_LANGS.find((lang) => lang.id === settings().language);
        this.languageMismatch.set(copiedIn && chosen && copiedIn.id !== chosen.id ? { copied: copiedIn.label, chosen: chosen.label } : null);
      }
      // Fit even when the height did not change: the host has just shown the window at the default size.
      afterNextRender(() => this.fit(), { injector: this.injector });
    });
    // Link and stash search hotkeys: act on the item, the popup stays as it is.
    const unlistenAction = listen<ItemActionEvent>('item-action', async ({ payload }) => {
      try {
        await dataReady;
      } catch {
        return;
      }
      const result = parseClipboard(payload.text);
      if (result.isErr()) return;
      const effect = itemAction(payload.action, result.value, settings().language);
      if (effect && 'open' in effect) return openUrl(effect.open);
      if (effect) return host.stashSearch(effect.stashSearch).catch(() => undefined);
    });
    // Later changes of the content (marks, the stash error) resize the window too.
    const resizes = new ResizeObserver(() => this.fit());
    effect(() => {
      resizes.disconnect();
      const content = this.fitContent()?.nativeElement;
      if (content) resizes.observe(content);
    });
    inject(DestroyRef).onDestroy(() => {
      resizes.disconnect();
      void unlisten.then((fn) => fn());
      void unlistenAction.then((fn) => fn());
    });
  }

  /** Item, map check and the stash panel: the window is as tall as the content; the price check keeps its size. */
  private fit(): void {
    const content = this.fitContent()?.nativeElement;
    const section = content?.closest('section');
    if (!content || !section || this.target() === 'price-check') return this.fitting.set(false);
    const chrome = section.offsetHeight - (content.parentElement?.clientHeight ?? 0);
    const width = this.target() === 'stash-search' ? STASH_PANEL_WIDTH : this.mapCheck() ? MAP_CHECK_WIDTH : ITEM_CHECK_WIDTH;
    // Scrolling comes back once the window has its new size (two frames: resize, then layout).
    void host
      .fitPopup(this.target(), width, Math.ceil(content.offsetHeight + chrome))
      .catch(() => undefined)
      .finally(() => requestAnimationFrame(() => requestAnimationFrame(() => this.fitting.set(false))));
  }

  /** A click outside the number fields ends typing: keyboard back to the game (no-op otherwise). */
  protected pointerDown(event: Event): void {
    if (!(event.target as HTMLElement).closest('app-num-input')) void host.popupReleaseFocus();
  }

  protected toggleMenu(menu: 'league' | 'divine'): void {
    this.menu.update((open) => (open === menu ? null : menu));
  }

  protected selectLeague(id: string): void {
    this.leagues.select(id);
    this.menu.set(null);
  }

  protected fractions(rates: NinjaRates) {
    return divineFractions(rates);
  }

  protected amount(value: number): string {
    return formatAmount(value);
  }

  protected minutesAgo(date: Date | null): string {
    if (!date) return '';
    const minutes = Math.round((Date.now() - date.getTime()) / 60000);
    return minutes < 1 ? tr('just now') : tr('{0} min ago', minutes);
  }

  protected identify(unique: BaseType): void {
    const item = identifyAs(this.parsed()!, unique);
    this.variants.set([]);
    this.parsed.set(item);
    this.item.set(toItemView(item));
  }

  protected close(): void {
    this.menu.set(null);
    host.hidePopup();
  }
}
