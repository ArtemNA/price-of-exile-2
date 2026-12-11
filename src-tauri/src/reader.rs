//! The Expedition price reader: on a hotkey, one picture of the game's "Runeshape Combinations"
//! panel goes through the Windows OCR (Windows.Media.Ocr, part of Windows: nothing to install for
//! English; a Russian game needs the Russian OCR language). No scanning in the background: one
//! picture per press. The popup page (which has the game data and poe.ninja prices) turns the lines
//! into prices and sends them back; a click-through window shows them beside the panel's rows.
//! Ideas from PoeAncientsPriceHelper (the panel's place, upscaling before OCR, "1x" read as "Ix");
//! no code of it: it has no licence.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Globalization::Language;
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapBounds, BitmapDecoder, BitmapInterpolationMode, BitmapPixelFormat,
    BitmapTransform, ColorManagementMode, ExifOrientationMode,
};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::{DataWriter, IRandomAccessStream, InMemoryRandomAccessStream};
use windows::Storage::{FileAccessMode, StorageFile};
use windows::core::HSTRING;

use crate::constants::{
    POPUP_WINDOW, READER_LABEL_WIDTH_LOGICAL, READER_REGION, READER_SCALE, READER_WINDOW as LABEL,
};
use crate::log_to_ui;
use crate::platform::{self, Rect};
use crate::state::AppState;

/// Event to the popup page: the lines read, to price.
pub const READER_LINES_EVENT: &str = "reader-lines";
/// Event to the reader window: the labels to show.
pub const READER_LABELS_EVENT: &str = "reader-labels";

/// One line of text the OCR found, in screen pixels.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Line {
    pub text: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LinesPayload {
    lines: Vec<Line>,
    /// The part of the screen that was read.
    area: Rect,
    elapsed_ms: u128,
}

/// A price to show beside a row, as the popup page computed it.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Label {
    /// Top and height of the row, screen pixels.
    pub y: i32,
    pub height: i32,
    pub text: String,
    /// "price", "unknown" (no price), "pending" (prices still loading).
    pub kind: String,
    /// The price as amounts with their currency icons, for the page (passed through as it is).
    #[serde(default)]
    pub parts: serde_json::Value,
}

struct Inner {
    /// The game language: "en" or "ru".
    lang: String,
    /// The panel's place: left, top, right, bottom; the left and right as shares of the game's
    /// height from its left edge (the panel keeps its size with the height, whatever the width),
    /// top and bottom as shares of its height.
    region: [f64; 4],
    /// The area last read, for the labels.
    area: Option<Rect>,
    shown: bool,
    /// A read is on screen or coming: the page's labels (sent again as prices load) are shown only
    /// then, never after a hide.
    active: bool,
    /// The last labels sent, for a window whose page loads after them.
    last: Option<serde_json::Value>,
    /// Test instance: the picture the next read takes instead of the screen (it stands for the
    /// game window's client area).
    test_image: Option<PathBuf>,
}

static INNER: Mutex<Inner> = Mutex::new(Inner {
    lang: String::new(),
    region: READER_REGION,
    area: None,
    shown: false,
    active: false,
    last: None,
    test_image: None,
});

/// The game language and the panel's place from the settings (None: the default place).
pub fn set_config(lang: String, region: Option<[f64; 4]>) {
    let mut inner = INNER.lock().unwrap();
    inner.lang = lang;
    inner.region = region.unwrap_or(READER_REGION);
}

pub fn set_test_image(path: PathBuf) {
    INNER.lock().unwrap().test_image = Some(path);
}

/// Where the panel stands in `game` (client area, screen pixels).
pub fn region_rect(game: Rect, region: [f64; 4]) -> Rect {
    let h = game.height as f64;
    let x0 = game.x + (region[0] * h).round() as i32;
    let x1 = (game.x + (region[2] * h).round() as i32).min(game.x + game.width);
    let y0 = game.y + (region[1] * h).round() as i32;
    let y1 = game.y + (region[3] * h).round() as i32;
    Rect {
        x: x0,
        y: y0,
        width: (x1 - x0).max(0),
        height: (y1 - y0).max(0),
    }
}

/// The hotkey: read the panel and show the prices, or hide them if they are shown.
pub fn toggle(app: &AppHandle) {
    if INNER.lock().unwrap().shown {
        hide(app);
        return;
    }
    if let Err(e) = read(app) {
        log_to_ui(app, format!("Price reader: {e}"));
    }
}

fn read(app: &AppHandle) -> Result<(), String> {
    // WinRT on this (hotkey) thread; an already set mode is fine.
    unsafe {
        let _ = windows::Win32::System::WinRT::RoInitialize(
            windows::Win32::System::WinRT::RO_INIT_MULTITHREADED,
        );
    }
    let state = app.state::<AppState>();
    let game_hwnd = state.game_hwnd().ok_or("the game is not in front")?;
    let game = platform::client_rect(game_hwnd).ok_or("no game window")?;
    let (lang, region, test_image) = {
        let inner = INNER.lock().unwrap();
        (inner.lang.clone(), inner.region, inner.test_image.clone())
    };
    let started = std::time::Instant::now();
    let area = region_rect(game, region);
    if area.width < 16 || area.height < 16 {
        return Err("the game window is too small".into());
    }
    let lines = match test_image {
        // The picture stands for the client area: read the same share of it, then put the lines
        // where that share is on the game window.
        Some(path) => ocr_file(&path, &lang, region, area)?,
        None => {
            let pixels = platform::capture(area).ok_or("could not take a picture of the screen")?;
            ocr_pixels(&pixels, area, &lang)?
        }
    };
    let elapsed_ms = started.elapsed().as_millis();
    log_to_ui(
        app,
        format!(
            "Price reader: {} lines read in {elapsed_ms} ms",
            lines.len()
        ),
    );
    {
        let mut inner = INNER.lock().unwrap();
        inner.area = Some(area);
        inner.active = true;
    }
    app.emit_to(
        POPUP_WINDOW,
        READER_LINES_EVENT,
        LinesPayload {
            lines,
            area,
            elapsed_ms,
        },
    )
    .map_err(|e| e.to_string())
}

fn engine(lang: &str) -> Result<OcrEngine, String> {
    let tag = if lang == "ru" { "ru" } else { "en-US" };
    let language = Language::CreateLanguage(&HSTRING::from(tag)).map_err(|e| e.to_string())?;
    if !OcrEngine::IsLanguageSupported(&language).unwrap_or(false) {
        return Err(format!(
            "Windows has no OCR language {tag}: add it in Settings → Time & language → Language (the language's \"Optical character recognition\")"
        ));
    }
    OcrEngine::TryCreateFromLanguage(&language).map_err(|e| e.to_string())
}

/// A line the OCR found: its text, left, top, width, height in the picture's pixels.
type Found = (String, f64, f64, f64, f64);

/// OCR of a decoded picture's part `bounds` (in the picture's pixels), upscaled first: the panel's
/// small font reads far better three times larger (17 of 17 rows against 14 at its own size on the
/// sample pictures). Lines come back in the picture's pixels.
fn recognize(
    decoder: &BitmapDecoder,
    bounds: BitmapBounds,
    lang: &str,
) -> Result<Vec<Found>, String> {
    let err = |e: windows::core::Error| e.to_string();
    let transform = BitmapTransform::new().map_err(err)?;
    let (w, h) = (
        decoder.PixelWidth().map_err(err)?,
        decoder.PixelHeight().map_err(err)?,
    );
    transform.SetScaledWidth(w * READER_SCALE).map_err(err)?;
    transform.SetScaledHeight(h * READER_SCALE).map_err(err)?;
    transform
        .SetInterpolationMode(BitmapInterpolationMode::Fant)
        .map_err(err)?;
    transform
        .SetBounds(BitmapBounds {
            X: bounds.X * READER_SCALE,
            Y: bounds.Y * READER_SCALE,
            Width: bounds.Width * READER_SCALE,
            Height: bounds.Height * READER_SCALE,
        })
        .map_err(err)?;
    let bitmap = decoder
        .GetSoftwareBitmapTransformedAsync(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Premultiplied,
            &transform,
            ExifOrientationMode::IgnoreExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )
        .map_err(err)?
        .join()
        .map_err(err)?;
    let result = engine(lang)?
        .RecognizeAsync(&bitmap)
        .map_err(err)?
        .join()
        .map_err(err)?;
    let scale = READER_SCALE as f64;
    let mut lines = Vec::new();
    for line in result.Lines().map_err(err)? {
        let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
        for word in line.Words().map_err(err)? {
            let r = word.BoundingRect().map_err(err)?;
            x0 = x0.min(r.X as f64);
            y0 = y0.min(r.Y as f64);
            x1 = x1.max((r.X + r.Width) as f64);
            y1 = y1.max((r.Y + r.Height) as f64);
        }
        if x0 > x1 {
            continue;
        }
        let text = line.Text().map_err(err)?.to_string();
        lines.push((
            text,
            bounds.X as f64 + x0 / scale,
            bounds.Y as f64 + y0 / scale,
            (x1 - x0) / scale,
            (y1 - y0) / scale,
        ));
    }
    Ok(lines)
}

/// A picture of the screen (BGRA, top-down rows) as an in-memory BMP the bitmap decoder takes.
pub fn bmp(pixels: &[u8], width: u32, height: u32) -> Vec<u8> {
    let data = (width * height * 4) as usize;
    let mut out = Vec::with_capacity(54 + data);
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&((54 + data) as u32).to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&54u32.to_le_bytes());
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    // Negative height: rows from the top.
    out.extend_from_slice(&(-(height as i32)).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&[0; 4]); // BI_RGB
    out.extend_from_slice(&(data as u32).to_le_bytes());
    out.extend_from_slice(&[0; 16]);
    out.extend_from_slice(&pixels[..data.min(pixels.len())]);
    out
}

fn ocr_pixels(pixels: &[u8], area: Rect, lang: &str) -> Result<Vec<Line>, String> {
    let err = |e: windows::core::Error| e.to_string();
    let (w, h) = (area.width as u32, area.height as u32);
    let stream = InMemoryRandomAccessStream::new().map_err(err)?;
    let writer = DataWriter::CreateDataWriter(&stream).map_err(err)?;
    writer.WriteBytes(&bmp(pixels, w, h)).map_err(err)?;
    writer.StoreAsync().map_err(err)?.join().map_err(err)?;
    writer.DetachStream().map_err(err)?;
    stream.Seek(0).map_err(err)?;
    let stream: IRandomAccessStream = stream.into();
    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(err)?
        .join()
        .map_err(err)?;
    let lines = recognize(
        &decoder,
        BitmapBounds {
            X: 0,
            Y: 0,
            Width: w,
            Height: h,
        },
        lang,
    )?;
    Ok(lines
        .into_iter()
        .map(|(text, x, y, width, height)| Line {
            text,
            x: area.x + x.round() as i32,
            y: area.y + y.round() as i32,
            width: width.round() as i32,
            height: height.round() as i32,
        })
        .collect())
}

/// Test instance: the file stands for the game's client area.
fn ocr_file(path: &Path, lang: &str, region: [f64; 4], area: Rect) -> Result<Vec<Line>, String> {
    let err = |e: windows::core::Error| e.to_string();
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))
        .map_err(err)?
        .join()
        .map_err(err)?;
    let stream = file
        .OpenAsync(FileAccessMode::Read)
        .map_err(err)?
        .join()
        .map_err(err)?;
    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(err)?
        .join()
        .map_err(err)?;
    let (w, h) = (
        decoder.PixelWidth().map_err(err)?,
        decoder.PixelHeight().map_err(err)?,
    );
    let image = region_rect(
        Rect {
            x: 0,
            y: 0,
            width: w as i32,
            height: h as i32,
        },
        region,
    );
    let lines = recognize(
        &decoder,
        BitmapBounds {
            X: image.x as u32,
            Y: image.y as u32,
            Width: image.width as u32,
            Height: image.height as u32,
        },
        lang,
    )?;
    // Picture pixels to the game window: the same share of the read area.
    let sx = area.width as f64 / image.width.max(1) as f64;
    let sy = area.height as f64 / image.height.max(1) as f64;
    Ok(lines
        .into_iter()
        .map(|(text, x, y, width, height)| Line {
            text,
            x: area.x + ((x - image.x as f64) * sx).round() as i32,
            y: area.y + ((y - image.y as f64) * sy).round() as i32,
            width: (width * sx).round() as i32,
            height: (height * sy).round() as i32,
        })
        .collect())
}

/// The popup page's prices: the window stands right of the read area, as tall as it.
pub fn show_labels(app: &AppHandle, labels: Vec<Label>) -> Result<(), String> {
    let area = {
        let inner = INNER.lock().unwrap();
        inner.area.filter(|_| inner.active)
    };
    let Some(area) = area else {
        return Ok(());
    };
    if app.state::<AppState>().game_hwnd().is_none() {
        return Ok(());
    }
    let window = window(app)?;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as platform::RawHwnd;
    let scale = app
        .state::<AppState>()
        .game_hwnd()
        .map_or(1.0, platform::monitor_scale);
    let rect = Rect {
        x: area.x + area.width,
        y: area.y,
        width: (READER_LABEL_WIDTH_LOGICAL * scale).round() as i32,
        height: area.height,
    };
    // The page places the labels by their screen top: give it the window's top too.
    let payload = serde_json::json!({ "labels": labels, "top": rect.y, "scale": scale });
    INNER.lock().unwrap().last = Some(payload.clone());
    window
        .emit_to(LABEL, READER_LABELS_EVENT, payload)
        .map_err(|e| e.to_string())?;
    platform::show_no_activate(hwnd, rect);
    INNER.lock().unwrap().shown = true;
    Ok(())
}

pub fn hide(app: &AppHandle) {
    let was = {
        let mut inner = INNER.lock().unwrap();
        inner.active = false;
        std::mem::replace(&mut inner.shown, false)
    };
    if let Some(window) = app.get_webview_window(LABEL)
        && let Ok(hwnd) = window.hwnd()
    {
        platform::hide(hwnd.0 as platform::RawHwnd);
    }
    if was {
        log_to_ui(app, "Price reader: hidden".into());
    }
}

/// What the reader window shows now (its page may load after the labels were sent).
pub fn last_labels() -> Option<serde_json::Value> {
    INNER.lock().unwrap().last.clone()
}

pub fn shown() -> bool {
    INNER.lock().unwrap().shown
}

/// Built on the first prices, kept (hidden) after that: transparent, no frame, never takes the
/// focus, click-through.
fn window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Price of Exile 2 — price reader")
        .inner_size(READER_LABEL_WIDTH_LOGICAL, 400.0)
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
    let _ = window.set_ignore_cursor_events(true);
    platform::low_memory_target(&window);
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_panel_scales_with_the_game_height_from_its_left_edge() {
        let game = Rect {
            x: 100,
            y: 50,
            width: 1920,
            height: 1080,
        };
        let r = region_rect(game, READER_REGION);
        assert_eq!(r.x, 100 + (READER_REGION[0] * 1080.0).round() as i32);
        assert_eq!(r.y, 50 + (READER_REGION[1] * 1080.0).round() as i32);
        // A 21:9 game: the same panel, the same distance from the left.
        let wide = region_rect(
            Rect {
                width: 2520,
                ..game
            },
            READER_REGION,
        );
        assert_eq!((wide.x, wide.width), (r.x, r.width));
        // Narrower than the region: cut at the window's edge.
        let narrow = region_rect(Rect { width: 300, ..game }, READER_REGION);
        assert_eq!(narrow.x + narrow.width, 100 + 300);
    }

    /// Local only: `READER_SAMPLES=<folder of pictures> cargo test reader_samples -- --ignored --nocapture`
    /// reads each picture as the reader would (it stands for the game window) and prints the lines.
    #[test]
    #[ignore]
    fn reader_samples() {
        let Ok(dir) = std::env::var("READER_SAMPLES") else {
            return;
        };
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            for lang in ["en", "ru"] {
                let area = Rect { x: 0, y: 0, width: 1000, height: 1000 };
                let lines = ocr_file(&path, lang, READER_REGION, area).unwrap();
                println!("== {} {lang}", path.display());
                for line in lines {
                    println!("  {}", line.text);
                }
            }
        }
    }

    #[test]
    fn bmp_header_is_top_down_32_bit() {
        let bytes = bmp(&[1, 2, 3, 4, 5, 6, 7, 8], 2, 1);
        assert_eq!(&bytes[0..2], b"BM");
        assert_eq!(bytes.len(), 54 + 8);
        assert_eq!(i32::from_le_bytes(bytes[22..26].try_into().unwrap()), -1);
        assert_eq!(u16::from_le_bytes(bytes[28..30].try_into().unwrap()), 32);
        assert_eq!(&bytes[54..], &[1, 2, 3, 4, 5, 6, 7, 8]);
    }
}
