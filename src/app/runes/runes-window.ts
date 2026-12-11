import { Component, computed, signal } from '@angular/core';
import { listen } from '@tauri-apps/api/event';
import { RUNES_STATE_EVENT } from '../constants';
import { TrPipe } from '../core/i18n';
import { settings, updateSettings } from '../core/settings';
import { host, type RunesState } from '../host';
import { RUNE_NOTES, RUNE_SKIP, RUNE_TIERS, type RuneSlot } from './rune-tiers';

/**
 * The Expedition rune overlay: the order to take the remnant runes in, with a "start → end" scale.
 * Click-through over the game; in move mode (from the settings) it takes the pointer: a drag moves
 * it, "Default place" puts it back at the game's right edge, "Done" leaves move mode.
 */
@Component({
  selector: 'app-runes-window',
  imports: [TrPipe],
  template: `
    <section data-test="runes" class="flex h-full flex-col overflow-hidden font-sans text-text"
      [class]="moving() ? 'border border-dashed border-gold' : 'border border-frame'"
      [style.background]="background()"
      (pointerdown)="dragStart($event)" (pointermove)="dragMove($event)" (pointerup)="dragEnd($event)" (pointercancel)="dragEnd($event)">
      <header class="flex h-[22px] flex-none items-center gap-1.5 border-b border-line px-2"
        [class.cursor-move]="moving()" [style.background]="headerBackground()">
        @if (moving()) {
          <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true" class="flex-none fill-gold">
            <circle cx="2" cy="2" r="1.2" /><circle cx="8" cy="2" r="1.2" /><circle cx="2" cy="6" r="1.2" />
            <circle cx="8" cy="6" r="1.2" /><circle cx="2" cy="10" r="1.2" /><circle cx="8" cy="10" r="1.2" />
          </svg>
        }
        <span class="font-display text-[12px] tracking-[0.08em] text-bright">{{ 'Runes' | tr }}</span>
        <span class="ml-auto flex gap-1.5 text-[9px] tracking-[0.06em] text-muted">
          @if (moving()) {
            <span class="text-gold">{{ 'drag me' | tr }}</span>
          } @else {
            <span>{{ 'START' | tr }}</span><span>{{ 'END' | tr }}</span>
          }
        </span>
      </header>
      <ol class="m-0 flex-none list-none p-0">
        @for (rune of rows(); track rune.id; let i = $index) {
          <li class="flex h-[22px] items-center gap-1.5 border-b border-row-line px-2" [attr.data-test]="'rune-' + rune.id">
            <span class="w-4 flex-none font-display text-[13px] font-bold" [style.color]="rune.colour">{{ i + 1 }}</span>
            <span class="min-w-0 flex-1 truncate text-[12px] font-semibold [text-shadow:0_1px_2px_#000]" data-test="rune-name">{{ rune.label }}</span>
            <span class="flex flex-none gap-0.5" aria-hidden="true">
              @for (slot of rune.when; track $index) {
                <span class="h-1.5 w-2 rounded-[1px]" [attr.data-slot]="slot" [style.background]="slotFill(slot, rune.colour)"></span>
              }
            </span>
          </li>
        }
        <li class="flex h-[22px] items-center gap-1.5 border-b border-row-line px-2" data-test="rune-skip">
          <span class="w-4 flex-none font-display text-[13px] font-bold" [style.color]="skip.colour">✕</span>
          <span class="min-w-0 flex-1 truncate text-[12px] font-semibold text-muted line-through [text-shadow:0_1px_2px_#000]">{{ skip.label | tr: skipName() }}</span>
          <span class="flex-none text-[10px] tracking-[0.06em]" [style.color]="skip.colour">{{ skip.hint | tr }}</span>
        </li>
      </ol>
      <div class="flex flex-col gap-0.5 px-2 py-1 text-[10.5px] leading-[1.3] text-muted [text-shadow:0_1px_2px_#000]" data-test="rune-notes">
        @for (note of notes; track note) {
          <span>{{ note | tr: noteArgs()[0] : noteArgs()[1] }}</span>
        }
      </div>
      @if (moving()) {
        <div class="mt-auto flex gap-1.5 px-2 pb-1.5">
          <button type="button" data-test="runes-reset" class="h-6 flex-1 rounded-[3px] border border-line bg-chrome text-[11px] text-text hover:border-gold"
            (pointerdown)="$event.stopPropagation()" (click)="reset()">{{ 'Default place' | tr }}</button>
          <button type="button" data-test="runes-done" class="h-6 flex-1 rounded-[3px] bg-gold text-[11px] font-semibold text-primary-text"
            (pointerdown)="$event.stopPropagation()" (click)="done()">{{ 'Done' | tr }}</button>
        </div>
      }
    </section>
  `,
  host: { class: 'block h-full' },
})
export class RunesWindow {
  protected readonly state = signal<RunesState>({ enabled: true, moving: false });
  protected readonly moving = computed(() => this.state().moving);
  protected readonly notes = RUNE_NOTES;
  protected readonly skip = RUNE_SKIP;
  protected readonly rows = computed(() => {
    const lang = settings().language;
    return RUNE_TIERS.map((rune) => ({ ...rune, label: rune.name[lang] ?? rune.name.en }));
  });
  protected readonly skipName = computed(() => RUNE_SKIP.name[settings().language] ?? RUNE_SKIP.name.en);
  /** Opulent and Power in the game language, for the notes. */
  protected readonly noteArgs = computed(() => {
    const name = (id: string) => this.rows().find((rune) => rune.id === id)?.label ?? id;
    return [name('opulent'), name('power')] as const;
  });
  /** Only the panel is see-through; the text stays opaque. */
  protected readonly background = computed(() => this.mix('--color-panel', settings().runes.opacity));
  protected readonly headerBackground = computed(() => this.mix('--color-chrome', Math.min(1, settings().runes.opacity + 0.1)));

  private drag: { x: number; y: number; dx: number; dy: number; sending: boolean } | null = null;

  constructor() {
    void host.runesState().then((state) => this.state.set(state), () => undefined);
    void listen<RunesState>(RUNES_STATE_EVENT, ({ payload }) => this.state.set(payload));
  }

  /** A place to take the rune: filled; a fallback place: hatched in its colour; no: the line colour. */
  protected slotFill(slot: RuneSlot, colour: string): string {
    if (slot === 'yes') return colour;
    if (slot === 'fallback') return `repeating-linear-gradient(135deg, ${colour} 0 1.5px, var(--color-line) 1.5px 3px)`;
    return 'var(--color-line)';
  }

  private mix(token: string, opacity: number): string {
    return `color-mix(in srgb, var(${token}) ${Math.round(opacity * 100)}%, transparent)`;
  }

  protected dragStart(event: PointerEvent): void {
    if (!this.moving() || event.button !== 0) return;
    // Keeps the pointer events while it leaves the small window during a fast drag.
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // No such pointer (a synthetic event): the drag still works inside the window.
    }
    this.drag = { x: event.screenX, y: event.screenY, dx: 0, dy: 0, sending: false };
  }

  protected dragMove(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag) return;
    drag.dx += event.screenX - drag.x;
    drag.dy += event.screenY - drag.y;
    drag.x = event.screenX;
    drag.y = event.screenY;
    void this.sendDrag();
  }

  /** One move at a time: the deltas that come in meanwhile go with the next one. */
  private async sendDrag(): Promise<[number, number] | null> {
    const drag = this.drag;
    if (!drag || drag.sending || (!drag.dx && !drag.dy)) return null;
    const { dx, dy } = drag;
    drag.dx = drag.dy = 0;
    drag.sending = true;
    try {
      return await host.runesDrag(dx, dy);
    } finally {
      drag.sending = false;
      if (drag.dx || drag.dy) void this.sendDrag();
    }
  }

  protected async dragEnd(event: PointerEvent): Promise<void> {
    if (!this.drag) return;
    try {
      (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
    } catch {
      // Not captured.
    }
    this.drag.sending = false;
    const position = (await this.sendDrag()) ?? (await host.runesDrag(0, 0));
    this.drag = null;
    if (position) updateSettings({ runes: { ...settings().runes, position } });
  }

  protected reset(): void {
    updateSettings({ runes: { ...settings().runes, position: null } });
    void host.runesResetPosition();
  }

  protected done(): void {
    void host.runesSetMoving(false);
  }
}
