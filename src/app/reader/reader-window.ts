import { Component, signal } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { READER_LABELS_EVENT } from '../constants';
import type { ReaderLabel } from '../host';

interface LabelsEvent {
  labels: ReaderLabel[];
  /** The window's top, screen pixels: labels stand at their row's top below it. */
  top: number;
  /** Screen pixels per CSS pixel. */
  scale: number;
}

/**
 * The price reader's column right of the Expedition panel: each row's price at its height.
 * Click-through; shown by the host after a read, hidden by the hotkey or when the game goes away.
 */
@Component({
  selector: 'app-reader-window',
  template: `
    <div class="relative h-full w-full font-sans" data-test="reader">
      @for (label of placed(); track $index) {
        <span class="absolute left-1 flex items-center whitespace-nowrap rounded-[3px] border px-1.5 text-[12px] font-semibold tabular-nums [text-shadow:0_1px_2px_#000]"
          data-test="reader-label"
          [class]="label.kind === 'price' ? 'border-frame bg-panel/85 text-gold-soft' : 'border-line bg-panel/70 text-muted'"
          [style.top.px]="label.top" [style.height.px]="label.height">{{ label.text }}</span>
      }
    </div>
  `,
  host: { class: 'block h-full' },
})
export class ReaderWindow {
  protected readonly placed = signal<Array<ReaderLabel & { top: number }>>([]);

  constructor() {
    void getCurrentWindow().listen<LabelsEvent>(READER_LABELS_EVENT, ({ payload }) => this.show(payload));
    // The labels may have been sent before this page loaded.
    void invoke<LabelsEvent | null>('reader_labels').then((payload) => payload && this.show(payload), () => undefined);
  }

  private show(payload: LabelsEvent): void {
    const scale = payload.scale || 1;
    this.placed.set(
      payload.labels.map((label) => ({
        ...label,
        top: (label.y - payload.top) / scale - 2,
        height: Math.max(18, label.height / scale + 4),
      })),
    );
  }
}
