import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { setTestUpdate } from './core/updates';
import { trackCurrencyRates } from './core/currency-rates';
import { setTestLog, setTestTrade } from './test-fixtures';

/**
 * Test instance only (debug builds, POE_TEST_INSTANCE=1, FINDINGS F-37): a test on a hidden desktop
 * cannot click into the page, so the host's command file (`src-tauri/src/test_trigger.rs`) asks the
 * page itself to click an element or to write an element's text into the log. A crutch for tests;
 * a release never listens.
 */
export async function installTestHooks(): Promise<void> {
  if (!(await invoke<boolean>('is_test_instance'))) return;
  const log = (text: string) => invoke<void>('test_log', { text });
  setTestLog((text) => void log(text));
  // This window's events only: a plain `listen` hears the events sent to every window.
  const current = getCurrentWindow();
  await current.listen<string>('test-click', ({ payload }) => {
    const element = document.querySelector<HTMLElement>(payload);
    if (element) element.click();
    else void log(`[test] click ${payload}: no such element`);
  });
  await current.listen<string>('test-text', ({ payload }) => {
    const elements = [...document.querySelectorAll<HTMLElement>(payload)];
    const texts = elements.map((element) => element.innerText.replace(/\s+/g, ' ').trim());
    void log(`[test] text ${payload}: ${elements.length ? texts.join(' | ') : 'no such element'}`);
  });
  // Where an element stands in the window (CSS px): "[test] rect <selector>: left top right bottom".
  await current.listen<string>('test-rect', ({ payload }) => {
    const element = document.querySelector<HTMLElement>(payload);
    if (!element) return void log(`[test] rect ${payload}: no such element`);
    const { left, top, right, bottom } = element.getBoundingClientRect();
    void log(`[test] rect ${payload}: ${[left, top, right, bottom].map(Math.round).join(' ')}`);
  });
  // A field's own text ("[test] value <selector>: <text>"), focus on it, and an erase as Backspace
  // makes it (`execCommand('delete')` edits the field and fires `input` as a key would): real keys
  // reach a window on a hidden desktop only through PostMessage, which the test tries first.
  const field = (selector: string) => document.querySelector<HTMLInputElement>(selector);
  await current.listen<string>('test-value', ({ payload }) => {
    const element = field(payload);
    void log(`[test] value ${payload}: ${element ? JSON.stringify(element.value) : 'no such element'}`);
  });
  await current.listen<string>('test-focus', ({ payload }) => {
    const element = field(payload);
    if (!element) return void log(`[test] focus ${payload}: no such element`);
    // A window on a hidden desktop never has the system focus, and then Chromium moves the focus
    // without a `focus` event: send the one a click would give, as `hover` sends the mouse's.
    let heard = false;
    element.addEventListener('focus', () => (heard = true), { once: true });
    element.focus();
    if (!heard) element.dispatchEvent(new FocusEvent('focus'));
    element.setSelectionRange(element.value.length, element.value.length);
    void log(`[test] focus ${payload}: ${heard ? 'focus event from the page' : 'no focus event (window not focused), sent one'}`);
  });
  // The field loses the focus; as with `focus`, the page sends the event itself when Chromium does not.
  await current.listen<string>('test-blur', ({ payload }) => {
    const element = field(payload);
    if (!element) return void log(`[test] blur ${payload}: no such element`);
    let heard = false;
    element.addEventListener('blur', () => (heard = true), { once: true });
    element.blur();
    if (!heard) element.dispatchEvent(new FocusEvent('blur'));
  });
  await current.listen<string>('test-erase', ({ payload }) => {
    const element = field(payload);
    if (!element) return void log(`[test] erase ${payload}: no such element`);
    document.execCommand('delete');
  });
  // What is selected in a field: "[test] selection <selector>: <start> <end> <text>".
  await current.listen<string>('test-selection', ({ payload }) => {
    const element = field(payload);
    if (!element) return void log(`[test] selection ${payload}: no such element`);
    void log(`[test] selection ${payload}: ${element.selectionStart} ${element.selectionEnd} ${JSON.stringify(element.value)}`);
  });
  // Typing into the focused element as a key would (replaces the selection, fires `input`).
  await current.listen<string>('test-type', ({ payload }) => {
    document.execCommand('insertText', false, payload);
  });
  // A key press on the focused element, without its default action: "ctrl+KeyA" (modifiers, then
  // the key's `code`). Only the page's own handlers see it.
  await current.listen<string>('test-key', ({ payload }) => {
    const parts = payload.split('+');
    const code = parts.pop() ?? '';
    const key = code.startsWith('Key') ? code.slice(3).toLowerCase() : code;
    const init = { bubbles: true, cancelable: true, code, key, ctrlKey: parts.includes('ctrl'), shiftKey: parts.includes('shift') };
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', init));
  });
  // A mouse press at a point (CSS px, "x y"): the events go to whatever a real click there would hit
  // (`elementFromPoint` skips `pointer-events: none`), and the log names it:
  // "[test] press x y: <tag>.<classes> [data-test]".
  await current.listen<string>('test-press', ({ payload }) => {
    const [x, y] = payload.split(' ').map(Number);
    const element = document.elementFromPoint(x, y);
    if (!element) return void log(`[test] press ${payload}: nothing there`);
    const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 4) : [];
    const tag = [element.tagName.toLowerCase(), ...classes].join('.');
    const testId = element.closest('[data-test]')?.getAttribute('data-test');
    void log(`[test] press ${payload}: ${tag}${testId ? ` [${testId}]` : ''}`);
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };
    for (const type of ['mousedown', 'mouseup', 'click']) element.dispatchEvent(new MouseEvent(type, init));
  });
  // The pointer over an element: what a real one sends, with Shift held or not (the mouse events
  // carry the modifier state, as Windows' own do).
  const pointer = (types: string[], shiftKey: boolean) => (selector: string) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) return void log(`[test] hover ${selector}: no such element`);
    const rect = element.getBoundingClientRect();
    const init = { bubbles: true, shiftKey, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    for (const type of types) element.dispatchEvent(new MouseEvent(type, { ...init, bubbles: type !== 'mouseenter' && type !== 'mouseleave' }));
  };
  const hover = pointer(['mouseenter', 'mousemove'], false);
  const hoverShift = pointer(['mouseenter', 'mousemove'], true);
  const unhover = pointer(['mouseleave'], false);
  await current.listen<string>('test-hover', ({ payload }) => hover(payload));
  await current.listen<string>('test-hover-shift', ({ payload }) => hoverShift(payload));
  await current.listen<string>('test-unhover', ({ payload }) => unhover(payload));
  // The game's picture under the page, for screenshots of a theme with transparent parts.
  // poe.ninja prices of another league than the settings' (screenshots while a new league has none).
  await current.listen<string>('test-ninja-league', ({ payload }) => {
    trackCurrencyRates(payload);
    void log(`[test] ninja league ${payload}`);
  });
  await current.listen<string>('test-backdrop', ({ payload }) => {
    document.documentElement.style.background = payload ? `url("${payload}") 0 0 / 100% 100% no-repeat` : '';
    void log(payload ? '[test] backdrop drawn' : '[test] backdrop removed');
  });
  // Whether the elements fit (layout checks in other UI languages): each one's text inside its own
  // box, its right edge inside the window and every clipping ancestor, and no ancestor scrolling
  // sideways. "[test] fits <selector>: ok <count>" or the ones that do not, with their numbers.
  // "oneline <selector>" also wants each one's text on one line (a label broken in two).
  await current.listen<string>('test-fits', ({ payload }) => {
    const oneLine = payload.startsWith('oneline ');
    const selector = oneLine ? payload.slice('oneline '.length) : payload;
    const elements = [...document.querySelectorAll<HTMLElement>(selector)];
    if (!elements.length) return void log(`[test] fits ${payload}: no such element`);
    const bad = elements.flatMap((element) => {
      const problems: string[] = [];
      if (oneLine) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.bottom))).size;
        if (lines > 1) problems.push(`${lines} lines`);
      }
      if (element.scrollWidth > element.clientWidth + 1) problems.push(`text ${element.scrollWidth}>${element.clientWidth} wide`);
      if (element.scrollHeight > element.clientHeight + 1) problems.push(`text ${element.scrollHeight}>${element.clientHeight} high`);
      const right = element.getBoundingClientRect().right;
      if (right > window.innerWidth + 1) problems.push(`right ${Math.round(right)}>window ${window.innerWidth}`);
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const { overflowX } = getComputedStyle(parent);
        if (overflowX === 'visible') continue;
        const edge = parent.getBoundingClientRect().right;
        if (right > edge + 1) problems.push(`right ${Math.round(right)}>clip ${Math.round(edge)}`);
        if ((overflowX === 'auto' || overflowX === 'scroll') && parent.scrollWidth > parent.clientWidth + 1)
          problems.push(`ancestor scrolls ${parent.scrollWidth}>${parent.clientWidth}`);
      }
      const name = element.innerText.replace(/\s+/g, ' ').trim().slice(0, 40);
      return problems.length ? [`"${name}" ${[...new Set(problems)].join(', ')}`] : [];
    });
    void log(`[test] fits ${payload}: ${bad.length ? bad.join(' | ') : `ok ${elements.length}`}`);
  });
  // The update banner for a version (layout checks), with no request to GitHub: "<version>" or
  // "<version> installed" (the installed build's button).
  await current.listen<string>('test-update', ({ payload }) => {
    const [found, kind] = payload.split(' ');
    setTestUpdate(found, kind === 'installed');
    void log(`[test] update banner for ${payload}`);
  });
  // What the page draws, frame by frame, for a while (the window flashing as something opens):
  // "<ms> <selector>[;<selector>…]". Each frame: the time (epoch ms, the host's `[test] place` lines
  // use the same clock), the window's client size (physical px) and each element's box in physical
  // px from the client's top left, "-" when absent, "s" after it when it scrolls with a visible
  // scrollbar (a transparent thumb hides it). One line at the end: "[test] track: <frames>" with
  // the frames separated by " | ".
  await current.listen<string>('test-track', ({ payload }) => {
    const space = payload.indexOf(' ');
    const ms = Number(payload.slice(0, space));
    const selectors = payload.slice(space + 1).split(';');
    const frames: string[] = [];
    const end = performance.now() + ms;
    const frame = () => {
      const scale = window.devicePixelRatio;
      const px = (value: number) => Math.round(value * scale);
      const boxes = selectors.map((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) return '-';
        const { left, top, right, bottom } = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const thumb = style.scrollbarColor.match(/^(rgba?\([^)]*\)|\S+)/)?.[1] ?? '';
        const hidden = thumb === 'transparent' || /^rgba\(.*,\s*0\)$/.test(thumb);
        const scrolls = element.scrollHeight > element.clientHeight + 1 && style.overflowY !== 'visible' && !hidden;
        return [left, top, right, bottom].map(px).join(',') + (scrolls ? 's' : '');
      });
      frames.push(`${Date.now()} ${px(window.innerWidth)}x${px(window.innerHeight)} ${boxes.join(' ')}`);
      if (performance.now() < end) requestAnimationFrame(frame);
      else void log(`[test] track: ${frames.join(' | ')}`);
    };
    requestAnimationFrame(frame);
  });
  await current.listen<{ search: string; fetch: string }>('test-trade', ({ payload }) => {
    setTestTrade(payload);
    void log('[test] trade answers from files');
  });
}
