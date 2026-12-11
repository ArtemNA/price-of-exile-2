import { Component, effect } from '@angular/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { SettingsWindow } from './settings/settings-window';
import { PopupWindow } from './popup-window/popup-window';
import { ToastWindow } from './toast-window/toast-window';
import { RunesWindow } from './runes/runes-window';
import { interfaceLanguage, loadUiLanguage, tr } from './core/i18n';
import { host } from './host';
import { poeWebApi } from '@/web/Config';
import { settings } from './core/settings';
import { themeById } from './themes';
import { installTestHooks } from './test-hooks';

/** Every Tauri window but the built-in browser loads the same app; the window label picks the view. */
@Component({
  selector: 'app-root',
  imports: [SettingsWindow, PopupWindow, ToastWindow, RunesWindow],
  template: `
    @if (label === 'popup') {
      <app-popup-window />
    } @else if (label === 'toast') {
      <app-toast-window />
    } @else if (label === 'runes') {
      <!-- Its own chunk: only the rune overlay window loads it. -->
      @defer (on immediate) {
        <app-runes-window />
      }
    } @else {
      <app-settings-window />
    }
  `,
})
export class App {
  protected readonly label = getCurrentWindow().label;

  constructor() {
    void installTestHooks();
    const overlay = this.label === 'popup' || this.label === 'toast' || this.label === 'runes';
    if (overlay) {
      document.documentElement.classList.add('popup');
    }
    // The theme's tokens apply under html[data-theme], in every window; each follows the setting.
    effect(() => {
      document.documentElement.dataset['theme'] = themeById(settings().theme).id;
    });
    // Every window follows the setting when it changes in the settings window.
    effect(() => {
      const lang = settings().uiLanguage;
      loadUiLanguage(lang).catch((err) => console.error('Loading the interface language failed', err));
    });
    // The tray belongs to the host: the settings window gives it the labels.
    if (!overlay) {
      effect(() => {
        interfaceLanguage();
        void host.setTrayLabels({ settings: tr('Settings'), browser: tr('Built-in browser'), quit: tr('Quit') });
      });
      effect(() => {
        settings();
        void host.setTradeHost(poeWebApi());
      });
      // The host keeps no settings: it gets the rune overlay's place from here.
      effect(() => {
        void host.runesSetPosition(settings().runes.position);
      });
    }
  }
}
