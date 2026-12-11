//! The Expedition rune tier overlay: a small always-on-top, click-through window over the game,
//! turned on and off with a hotkey. It is built when turned on and destroyed when turned off, so it
//! costs nothing while off. It shows only while the game is in front, and hides while the price
//! check (or any popup) covers it, so it never stands over the popup. In move mode (from the
//! settings) it takes clicks: the page drags it, and its place is kept as a share of the game window.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::constants::{
    MAIN_WINDOW, RUNES_HEIGHT_LOGICAL, RUNES_MARGIN_LOGICAL, RUNES_MOVE_EXTRA_LOGICAL,
    RUNES_TOP_RATIO, RUNES_WIDTH_LOGICAL, RUNES_WINDOW as LABEL,
};
use crate::platform::{self, Rect};
use crate::state::AppState;
use crate::log_to_ui;

/// Event to the pages (settings and overlay): the overlay was turned on or off, or entered or left
/// move mode.
pub const RUNES_STATE_EVENT: &str = "runes-state";

#[derive(Clone, Copy, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunesState {
    pub enabled: bool,
    pub moving: bool,
}

struct Inner {
    state: RunesState,
    /// The place the user dragged it to, as a share of the game window (left, top); None: default.
    position: Option<(f64, f64)>,
    /// The game window when it was last in front: move mode works from the settings window too.
    last_game: Option<Rect>,
    /// Last shown rect, to skip SetWindowPos when nothing changed.
    shown: Option<Rect>,
}

static INNER: Mutex<Inner> = Mutex::new(Inner {
    state: RunesState {
        enabled: false,
        moving: false,
    },
    position: None,
    last_game: None,
    shown: None,
});

/// Where the overlay stands over `game`: at `position` (a share of the game window), else at the
/// right edge; always inside the game window.
pub fn geometry(game: Rect, scale: f64, position: Option<(f64, f64)>, moving: bool) -> Rect {
    let px = |logical: f64| (logical * scale).round() as i32;
    let width = px(RUNES_WIDTH_LOGICAL).min(game.width).max(0);
    let logical_height = RUNES_HEIGHT_LOGICAL + if moving { RUNES_MOVE_EXTRA_LOGICAL } else { 0.0 };
    let height = px(logical_height).min(game.height).max(0);
    let (x, y) = match position {
        Some((fx, fy)) => (
            game.x + (fx * game.width as f64).round() as i32,
            game.y + (fy * game.height as f64).round() as i32,
        ),
        None => (
            game.x + game.width - px(RUNES_MARGIN_LOGICAL) - width,
            game.y + (game.height as f64 * RUNES_TOP_RATIO).round() as i32,
        ),
    };
    Rect {
        x: x.clamp(game.x, game.x + game.width - width),
        y: y.clamp(game.y, game.y + game.height - height),
        width,
        height,
    }
}

/// The place of `rect` as a share of the game window, as `geometry` takes it.
pub fn share(game: Rect, rect: Rect) -> (f64, f64) {
    let part = |offset: i32, size: i32| {
        if size > 0 {
            (offset as f64 / size as f64).clamp(0.0, 1.0)
        } else {
            0.0
        }
    };
    (part(rect.x - game.x, game.width), part(rect.y - game.y, game.height))
}

pub fn intersects(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/// Whether the overlay shows: on, and in move mode, or the game in front with no popup over it.
pub fn visible(state: RunesState, game_in_front: bool, popup: Option<Rect>, rect: Rect) -> bool {
    state.enabled && (state.moving || (game_in_front && !popup.is_some_and(|p| intersects(p, rect))))
}

pub fn state() -> RunesState {
    INNER.lock().unwrap().state
}

fn emit_state(app: &AppHandle) {
    let state = state();
    let _ = app.emit(RUNES_STATE_EVENT, state);
}

/// The place the settings keep (None: the default place).
pub fn set_position(app: &AppHandle, position: Option<(f64, f64)>) {
    INNER.lock().unwrap().position = position.map(|(x, y)| (x.clamp(0.0, 1.0), y.clamp(0.0, 1.0)));
    sync(app);
}

/// The hotkey: on or off. Turning it off also leaves move mode.
pub fn toggle(app: &AppHandle) {
    let enabled = !state().enabled;
    set_enabled(app, enabled);
}

pub fn set_enabled(app: &AppHandle, enabled: bool) {
    {
        let mut inner = INNER.lock().unwrap();
        inner.state.enabled = enabled;
        if !enabled {
            inner.state.moving = false;
        }
        inner.shown = None;
    }
    log_to_ui(app, format!("Rune overlay {}", if enabled { "on" } else { "off" }));
    if enabled {
        if let Err(e) = window(app) {
            log_to_ui(app, format!("Rune overlay: {e}"));
        }
    } else if let Some(window) = app.get_webview_window(LABEL) {
        // Destroyed, not hidden: its renderer goes too.
        let _ = window.destroy();
    }
    sync(app);
    emit_state(app);
}

/// Move mode: the overlay shows (also with the settings window in front) and takes clicks.
pub fn set_moving(app: &AppHandle, moving: bool) {
    if moving && !state().enabled {
        set_enabled(app, true);
    }
    {
        let mut inner = INNER.lock().unwrap();
        inner.state.moving = moving && inner.state.enabled;
        inner.shown = None;
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.set_ignore_cursor_events(!moving);
    }
    sync(app);
    emit_state(app);
}

/// Back to the default place.
pub fn reset_position(app: &AppHandle) {
    {
        let mut inner = INNER.lock().unwrap();
        inner.position = None;
        inner.shown = None;
    }
    sync(app);
}

/// The page drags the overlay by (dx, dy) logical pixels; it stays inside the game window.
/// Returns the new place as a share of the game window, for the settings.
pub fn drag(app: &AppHandle, dx: f64, dy: f64) -> Option<(f64, f64)> {
    let window = app.get_webview_window(LABEL)?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let game = game_rect(app)?;
    let mut inner = INNER.lock().unwrap();
    let current = inner
        .shown
        .unwrap_or_else(|| geometry(game, scale, inner.position, inner.state.moving));
    let moved = Rect {
        x: current.x + (dx * scale).round() as i32,
        y: current.y + (dy * scale).round() as i32,
        ..current
    };
    let position = share(game, moved);
    inner.position = Some(position);
    let rect = geometry(game, scale, Some(position), inner.state.moving);
    inner.shown = Some(rect);
    drop(inner);
    if let Ok(hwnd) = window.hwnd() {
        platform::show_no_activate(hwnd.0 as platform::RawHwnd, rect);
    }
    Some(position)
}

/// The game window: the one in front now, else the last one seen (move mode from the settings),
/// else the primary monitor.
fn game_rect(app: &AppHandle) -> Option<Rect> {
    let state = app.state::<AppState>();
    if let Some(rect) = state.game_hwnd().and_then(platform::client_rect) {
        INNER.lock().unwrap().last_game = Some(rect);
        return Some(rect);
    }
    if let Some(rect) = INNER.lock().unwrap().last_game {
        return Some(rect);
    }
    let monitor = app.primary_monitor().ok().flatten()?;
    let area = monitor.work_area();
    Some(Rect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width as i32,
        height: area.size.height as i32,
    })
}

/// Shows, places or hides the overlay as `visible` says. Called on every change that matters:
/// the window in front, the popup shown, moved or hidden, the overlay turned on, moved or reset.
pub fn sync(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as platform::RawHwnd;
    let app_state = app.state::<AppState>();
    let game_in_front = app_state.game_hwnd().is_some();
    let Some(game) = game_rect(app) else {
        return;
    };
    let scale = app_state
        .game_hwnd()
        .map_or_else(|| window.scale_factor().unwrap_or(1.0), platform::monitor_scale);
    let popup = app_state
        .popup_visible()
        .then(|| platform::window_rect(app_state.popup_hwnd()))
        .flatten();
    let mut inner = INNER.lock().unwrap();
    let rect = geometry(game, scale, inner.position, inner.state.moving);
    if visible(inner.state, game_in_front, popup, rect) {
        if inner.shown != Some(rect) {
            inner.shown = Some(rect);
            drop(inner);
            platform::show_no_activate(hwnd, rect);
        }
    } else if inner.shown.take().is_some() || window.is_visible().unwrap_or(false) {
        drop(inner);
        platform::hide(hwnd);
    }
}

/// The overlay window, built on the first call: transparent, no frame, never takes the focus,
/// click-through until move mode.
fn window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Price of Exile 2 — runes")
        .inner_size(RUNES_WIDTH_LOGICAL, RUNES_HEIGHT_LOGICAL)
        .visible(false)
        .focused(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .build()
        .map_err(|e| e.to_string())?;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as platform::RawHwnd;
    platform::make_no_activate(hwnd);
    let _ = window.set_ignore_cursor_events(!state().moving);
    platform::low_memory_target(&window);
    // The settings page shows whether it is on.
    let _ = app.emit_to(MAIN_WINDOW, RUNES_STATE_EVENT, state());
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GAME: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };

    fn on() -> RunesState {
        RunesState {
            enabled: true,
            moving: false,
        }
    }

    #[test]
    fn default_place_is_the_right_edge() {
        let rect = geometry(GAME, 1.0, None, false);
        assert_eq!(
            rect,
            Rect {
                x: 1920 - 24 - 236,
                y: 540,
                width: 236,
                height: 240
            }
        );
        let scaled = geometry(GAME, 1.5, None, false);
        assert_eq!((scaled.width, scaled.height), (354, 360));
        assert_eq!(scaled.x + scaled.width, 1920 - 36);
    }

    #[test]
    fn move_mode_is_taller_by_the_buttons() {
        assert_eq!(geometry(GAME, 1.0, None, true).height, 240 + 34);
    }

    #[test]
    fn a_dragged_place_survives_another_resolution() {
        let rect = geometry(GAME, 1.0, Some((0.25, 0.5)), false);
        assert_eq!((rect.x, rect.y), (480, 540));
        let big = Rect {
            x: 100,
            y: 50,
            width: 2560,
            height: 1440,
        };
        let rect = geometry(big, 1.0, Some(share(GAME, rect)), false);
        assert_eq!((rect.x, rect.y), (100 + 640, 50 + 720));
    }

    #[test]
    fn stays_inside_the_game() {
        let rect = geometry(GAME, 1.0, Some((1.0, 1.0)), false);
        assert_eq!((rect.x, rect.y), (1920 - 236, 1080 - 240));
        let tiny = Rect {
            x: 10,
            y: 10,
            width: 200,
            height: 100,
        };
        let rect = geometry(tiny, 1.0, None, false);
        assert_eq!(rect, tiny);
    }

    #[test]
    fn share_of_a_rect_outside_is_clamped() {
        let rect = Rect {
            x: -50,
            y: 5000,
            width: 10,
            height: 10,
        };
        assert_eq!(share(GAME, rect), (0.0, 1.0));
    }

    #[test]
    fn hides_under_a_popup_but_not_beside_it() {
        let runes = geometry(GAME, 1.0, None, false);
        // Our price check opposite the cursor at scale 1: x 665..1625, never at the right edge.
        let beside = Rect {
            x: 665,
            y: 108,
            width: 960,
            height: 590,
        };
        assert!(visible(on(), true, Some(beside), runes));
        // At 150 % the same price check reaches the right edge.
        let over = Rect {
            x: 665,
            y: 108,
            width: 1440,
            height: 885,
        };
        assert!(!visible(on(), true, Some(over), runes));
        assert!(visible(on(), true, None, runes));
    }

    #[test]
    fn shows_only_with_the_game_in_front_except_in_move_mode() {
        let runes = geometry(GAME, 1.0, None, false);
        assert!(!visible(on(), false, None, runes));
        let moving = RunesState {
            enabled: true,
            moving: true,
        };
        assert!(visible(moving, false, Some(runes), runes));
        assert!(!visible(RunesState::default(), true, None, runes));
    }

    #[test]
    fn no_price_check_place_covers_the_default_place_at_scale_1() {
        use crate::hotkeys::CheckTarget;
        use crate::platform::Point;
        let runes = geometry(GAME, 1.0, None, false);
        for target in [CheckTarget::PriceCheck, CheckTarget::ItemCheck, CheckTarget::StashSearch] {
            for cursor_x in [100, 1800] {
                for centred in [true, false] {
                    // Our theme's price check (960 wide) and EE2's (460 wide, the whole height).
                    for size in [crate::popup::default_size(target), (460.0, 100_000.0)] {
                        let popup = crate::popup::geometry(
                            GAME,
                            Point { x: cursor_x, y: 500 },
                            1.0,
                            target,
                            size,
                            centred,
                            crate::constants::POE_PANEL_WIDTH_RATIO,
                        );
                        assert!(
                            !intersects(popup, runes),
                            "{target:?} cursor {cursor_x} centred {centred} size {size:?}: {popup:?}"
                        );
                    }
                }
            }
        }
    }
}
