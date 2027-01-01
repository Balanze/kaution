//! Kaution beside the clock, or in a Mac's menu bar. An icon says whether your coding agents need you, a small panel says what and where, and one click opens it
//! in the dashboard, in a window of its own. All it shows comes from the dashboard's own program (program.rs): nothing is decided here.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod mac;
mod mark;
mod program;

use mark::Look;
use program::{Answer, Port, Program};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::utils::config::WindowConfig;
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Url, WebviewUrl, WebviewWindow, WindowEvent};

const MAC: bool = cfg!(target_os = "macos");
const PANEL_WIDTH: f64 = if MAC { 360.0 } else { 340.0 };
/// A Mac shows it at half this size on a sharp screen.
const ICON: u32 = if MAC { 44 } else { 32 };
const LATER: Duration = Duration::from_secs(3);
const SOON: Duration = Duration::from_millis(400);

#[derive(Clone, Copy, PartialEq, Debug)]
enum Phase {
    Starting,
    Up,
    Older,
    Lost,
    Failed,
}

struct Now {
    phase: Phase,
    tray: Value,
    why: String,
    /// The place in the dashboard to open once it answers.
    waiting: Option<String>,
}

struct Kaution {
    port: Port,
    records: PathBuf,
    files: PathBuf,
    program: Mutex<Option<Program>>,
    now: Mutex<Now>,
    look_again: Mutex<Sender<()>>,
    /// Where the icon was clicked, and when the panel last went away.
    clicked: Mutex<PhysicalPosition<f64>>,
    closed: Mutex<Option<Instant>>,
    drawn: Mutex<Option<(Look, bool)>>,
    opening: Mutex<()>,
}

fn kaution(app: &AppHandle) -> tauri::State<'_, Kaution> {
    app.state::<Kaution>()
}

// ---------- What is going on ----------

fn told(now: &Now) -> Value {
    let phase = match now.phase {
        Phase::Starting => "starting",
        Phase::Up => "up",
        Phase::Older => "older",
        Phase::Lost => "lost",
        Phase::Failed => "failed",
    };
    json!({ "phase": phase, "tray": now.tray, "why": now.why })
}

fn look_of(phase: Phase, tray: &Value) -> Look {
    match phase {
        Phase::Up if tray["total"].as_u64() > Some(0) => Look::NeedsYou,
        Phase::Up if tray["paused"].is_null() => Look::Calm,
        _ => Look::Faded,
    }
}

fn tip(phase: Phase, tray: &Value) -> String {
    match (phase, tray["total"].as_u64().unwrap_or(0)) {
        (Phase::Up, 0) if tray["reading"] == true => "Kaution: reading your agents' logs".into(),
        (Phase::Up, 0) => "Kaution: nothing needs you".into(),
        (Phase::Up, 1) => "Kaution: 1 thing needs you".into(),
        (Phase::Up, n) => format!("Kaution: {n} things need you"),
        (Phase::Starting, _) => "Kaution is starting".into(),
        (Phase::Older, _) => "Kaution: an older version is running".into(),
        _ => "Kaution isn't watching".into(),
    }
}

/// Says what is going on to the icon and the pages.
fn publish(app: &AppHandle) {
    let k = kaution(app);
    let (told, look, tip, total) = {
        let now = k.now.lock().unwrap();
        (told(&now), look_of(now.phase, &now.tray), tip(now.phase, &now.tray), now.tray["total"].as_u64().unwrap_or(0))
    };
    if let Some(icon) = app.tray_by_id("kaution") {
        let as_drawn = (look, dark_bar(Some(&icon)));
        let mut drawn = k.drawn.lock().unwrap();
        if *drawn != Some(as_drawn) {
            let picture = tauri::image::Image::new_owned(mark::draw(as_drawn.0, as_drawn.1, ICON), ICON, ICON);
            // In one colour, a Mac colours it itself, as it does its own
            let set = if MAC && look != Look::NeedsYou { icon.set_icon_templated(Some(picture)) } else { icon.set_icon(Some(picture)) };
            if set.is_ok() {
                *drawn = Some(as_drawn);
            }
        }
        if MAC {
            let _ = icon.set_title(Some(if total > 0 { total.to_string() } else { String::new() }));
        }
        let _ = icon.set_tooltip(Some(tip));
    }
    let _ = app.emit("now", told);
}

/// Asks the dashboard again and again. It is the only one that changes the phase to Up, Older, Lost or Failed.
fn watch(app: AppHandle, hidden: bool, again: std::sync::mpsc::Receiver<()>) {
    let k = kaution(&app);
    // At sign-in, the system starts the background one too. It gets the time to come up, as it is the one that goes on without this app
    let mut wait_until = hidden.then(|| Instant::now() + Duration::from_secs(20));
    let mut missed = 0;
    loop {
        let answer = k.port.ask();
        let mut open = None;
        {
            let mut now = k.now.lock().unwrap();
            match answer {
                Answer::Nobody => {
                    missed += 1;
                    let mut program = k.program.lock().unwrap();
                    let ended = program.as_mut().and_then(|p| p.ended());
                    if now.phase == Phase::Starting {
                        match (program.as_ref(), ended, wait_until) {
                            (None, _, Some(until)) if Instant::now() < until => {}
                            (None, ..) => {
                                drop(program);
                                wait_until = None;
                                start(&k, &mut now);
                            }
                            (Some(p), Some(false), _) => {
                                now.phase = Phase::Failed;
                                now.why = p.said();
                            }
                            (Some(_), Some(true), _) if missed > 20 => now.phase = Phase::Lost,
                            _ => {}
                        }
                    } else if now.phase != Phase::Failed && missed >= 3 {
                        now.phase = Phase::Lost;
                        now.tray = Value::Null;
                    }
                }
                found => {
                    missed = 0;
                    (now.phase, now.tray) = match found {
                        Answer::Tray(tray) => (Phase::Up, tray),
                        _ => (Phase::Older, Value::Null),
                    };
                    now.why.clear();
                    open = now.waiting.take();
                }
            }
        }
        publish(&app);
        if let Some(place) = open {
            open_dashboard(&app, place);
        }
        // Asked as soon as alerts are on, wherever they were turned on, so the first alert is not the one that waits for your answer
        #[cfg(target_os = "macos")]
        if k.now.lock().unwrap().tray["on"] == true {
            static ONCE: std::sync::Once = std::sync::Once::new();
            ONCE.call_once(|| mac::may_notify(|_| {}));
        }
        let quick = kaution(&app).now.lock().unwrap().phase == Phase::Starting;
        let _ = again.recv_timeout(if quick { SOON } else { LATER });
        while again.try_recv().is_ok() {}
    }
}

fn start(k: &Kaution, now: &mut Now) {
    now.phase = Phase::Starting;
    now.why.clear();
    let mut program = k.program.lock().unwrap();
    *program = None; // the one before ends first
    #[cfg(target_os = "macos")]
    if std::env::current_exe().is_ok_and(|exe| mac::must_move(&exe)) {
        now.phase = Phase::Failed;
        now.why = "Move Kaution to your Applications folder, then open it from there.".into();
        return;
    }
    match Program::start(&k.files) {
        Ok(p) => *program = Some(p),
        Err(why) => {
            now.phase = Phase::Failed;
            now.why = why;
        }
    }
}

fn look_again(app: &AppHandle) {
    let _ = kaution(app).look_again.lock().unwrap().send(());
}

// ---------- The dashboard's window ----------

/// Made apart from the thread that runs the windows, which would wait for itself.
fn open_dashboard(app: &AppHandle, place: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        let k = kaution(&app);
        let _one_at_a_time = k.opening.lock().unwrap();
        let ready = {
            let mut now = k.now.lock().unwrap();
            let ready = matches!(now.phase, Phase::Up | Phase::Older);
            if !ready {
                now.waiting = Some(place.clone());
                if matches!(now.phase, Phase::Lost | Phase::Failed) {
                    start(&k, &mut now);
                }
            }
            ready
        };
        let window = match app.get_webview_window("main") {
            Some(window) => window,
            None => match make_window(&app) {
                Ok(window) => window,
                Err(e) => return eprintln!("the window could not be made: {e}"),
            },
        };
        if ready {
            if let Ok(url) = Url::parse(&k.port.page(&place)) {
                let _ = window.navigate(url);
            }
        }
        bring_up(&app, &window);
        hide_panel(&app);
        look_again(&app);
    });
}

fn bring_up(_app: &AppHandle, window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    let _ = _app.set_activation_policy(tauri::ActivationPolicy::Regular); // in the Dock while the window is open
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn make_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let k = kaution(app);
    let (ours, kept) = (Url::parse(&k.port.page("")).unwrap(), k.records.join("window.txt"));
    let on_new = app.clone();
    let config = WindowConfig { label: "main".into(), ..Default::default() };
    let window = WebviewWindowBuilder::from_config(app, &config)?
        .title("Kaution")
        .visible(false)
        .inner_size(1360.0, 860.0)
        .min_inner_size(480.0, 400.0)
        .center()
        .data_directory(k.records.join("window"))
        // This window shows the dashboard and nothing else: any other address goes to your own browser
        .on_navigation({
            let ours = ours.clone();
            move |url| {
                let stays = is_ours(url, &ours);
                if !stays {
                    outside(url);
                }
                stays
            }
        })
        .on_new_window(move |url, _| {
            if url.origin() == ours.origin() {
                if let Some(window) = on_new.get_webview_window("main") {
                    let _ = window.navigate(url);
                }
            } else {
                outside(&url);
            }
            NewWindowResponse::Deny
        })
        .build()?;
    put_back(&window, &kept);
    let closing = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { .. } => keep_place(&closing, &kept),
        #[cfg(target_os = "macos")]
        WindowEvent::Destroyed => drop(closing.app_handle().set_activation_policy(tauri::ActivationPolicy::Accessory)),
        _ => {}
    });
    Ok(window)
}

/// The dashboard itself, or the page shown while it starts.
fn is_ours(url: &Url, dashboard: &Url) -> bool {
    url.origin() == dashboard.origin() || url.as_str() == "about:blank" || url.host_str() == Some("tauri.localhost") || url.scheme() == "tauri"
}

/// Only a web address: anything else could start a program.
fn outside(url: &Url) {
    if matches!(url.scheme(), "https" | "http") {
        let _ = open::that_detached(url.as_str());
    }
}

fn keep_place(window: &WebviewWindow, file: &std::path::Path) {
    let whole = window.is_maximized().unwrap_or(false);
    if whole || window.is_minimized().unwrap_or(false) {
        // the place it had before is still there to keep
        if let Ok(before) = std::fs::read_to_string(file) {
            let numbers: Vec<&str> = before.split_whitespace().take(4).collect();
            let _ = std::fs::write(file, format!("{} {}", numbers.join(" "), whole as u8));
        }
        return;
    }
    if let (Ok(at), Ok(size)) = (window.outer_position(), window.inner_size()) {
        let _ = std::fs::write(file, format!("{} {} {} {} 0", at.x, at.y, size.width, size.height));
    }
}

/// Where the window was last time, if that is still on a screen.
fn put_back(window: &WebviewWindow, file: &std::path::Path) {
    let Ok(text) = std::fs::read_to_string(file) else { return };
    let n: Vec<i32> = text.split_whitespace().filter_map(|w| w.parse().ok()).collect();
    let [x, y, wide, high, whole] = n[..] else { return };
    let seen = window.available_monitors().unwrap_or_default().iter().any(|m| {
        let (at, size) = (m.position(), m.size());
        x + wide - 40 > at.x && x + 40 < at.x + size.width as i32 && y >= at.y - 10 && y + 30 < at.y + size.height as i32
    });
    if seen && wide > 200 && high > 200 {
        let _ = window.set_position(PhysicalPosition::new(x, y));
        let _ = window.set_size(PhysicalSize::new(wide as u32, high as u32));
    }
    if whole == 1 {
        let _ = window.maximize();
    }
}

/// A place in the dashboard, from a notification's "kaution:" address. Anyone can make such an address, so it can only name a page.
fn place_of(link: &str) -> Option<String> {
    let (_, place) = link.strip_prefix("kaution:")?.split_once('#')?;
    let plain = place.chars().all(|c| c.is_ascii_alphanumeric() || "/?=&%-_.~".contains(c));
    (place.starts_with('/') && place.len() < 300 && plain).then(|| format!("#{place}"))
}

// ---------- The panel ----------

fn make_panel(app: &AppHandle) -> tauri::Result<()> {
    let panel = WebviewWindowBuilder::new(app, "panel", WebviewUrl::App("panel.html".into()))
        .title("Kaution: what needs you")
        .visible(false)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .inner_size(PANEL_WIDTH, 300.0)
        .data_directory(kaution(app).records.join("window"));
    // See-through: of the system's blurs, this one lets about half of what is behind it through (measured over bright stripes: 46%). style.css
    // lays a tint over it, to let a quarter through
    #[cfg(target_os = "macos")]
    let panel = {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        let blur = EffectsBuilder::new().effect(Effect::HudWindow).state(EffectState::Active).radius(12.0).build();
        panel.transparent(true).effects(blur).visible_on_all_workspaces(true).accept_first_mouse(true)
    };
    let panel = panel.build()?;
    let app = app.clone();
    panel.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => hide_panel(&app),
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide_panel(&app);
        }
        _ => {}
    });
    Ok(())
}

fn hide_panel(app: &AppHandle) {
    if let Some(panel) = app.get_webview_window("panel") {
        if panel.is_visible().unwrap_or(false) {
            let _ = panel.hide();
            *kaution(app).closed.lock().unwrap() = Some(Instant::now());
        }
    }
}

fn icon_clicked(app: &AppHandle, at: PhysicalPosition<f64>) {
    let k = kaution(app);
    *k.clicked.lock().unwrap() = at;
    // The click that closes it also lands here, just after the panel went away
    if k.closed.lock().unwrap().is_some_and(|then| then.elapsed() < Duration::from_millis(250)) {
        return;
    }
    // On a Mac a click in the menu bar leaves the panel as it is
    if app.get_webview_window("panel").is_some_and(|panel| panel.is_visible().unwrap_or(false)) {
        return hide_panel(app);
    }
    show_panel(app);
}

fn show_panel(app: &AppHandle) {
    let Some(panel) = app.get_webview_window("panel") else { return };
    look_again(app);
    place_panel(app, &panel);
    let _ = panel.show();
    let _ = panel.set_focus();
}

fn place_panel(app: &AppHandle, panel: &WebviewWindow) {
    let at = *kaution(app).clicked.lock().unwrap();
    let Ok(size) = panel.outer_size() else { return };
    let Some(screen) = app.monitor_from_point(at.x, at.y).ok().flatten().or(app.primary_monitor().ok().flatten()) else { return };
    let (room, gap) = (screen.work_area(), (8.0 * screen.scale_factor()) as i32);
    let (x, y) = beside((at.x as i32, at.y as i32), (size.width as i32, size.height as i32), (room.position.x, room.position.y, room.size.width as i32, room.size.height as i32), gap);
    let _ = panel.set_position(PhysicalPosition::new(x, y));
}

/// Above or below where the icon is, and wholly in the part of the screen the taskbar leaves free: left, top, width, height.
fn beside(at: (i32, i32), size: (i32, i32), room: (i32, i32, i32, i32), gap: i32) -> (i32, i32) {
    let (right, bottom) = (room.0 + room.2, room.1 + room.3);
    let x = (at.0 - size.0 / 2).min(right - size.0 - gap).max(room.0 + gap);
    let wanted = if at.1 > room.1 + room.3 / 2 { at.1 - size.1 - gap } else { at.1 + gap };
    (x, wanted.min(bottom - size.1 - gap).max(room.1 + gap))
}

// ---------- What the pages may ask for (capabilities/) ----------

#[tauri::command]
fn now(app: AppHandle) -> Value {
    let k = kaution(&app);
    let now = k.now.lock().unwrap();
    told(&now)
}

/// The panel is as high as what it holds.
#[tauri::command]
async fn fit(app: AppHandle, height: f64) {
    if let Some(panel) = app.get_webview_window("panel") {
        let _ = panel.set_size(tauri::LogicalSize::new(PANEL_WIDTH, height.clamp(80.0, 720.0)));
        place_panel(&app, &panel);
    }
}

#[tauri::command]
async fn act(app: AppHandle, what: String, place: Option<String>) -> Result<(), String> {
    let k = kaution(&app);
    match what.as_str() {
        "open" => {
            let place = place.and_then(|p| place_of(&format!("kaution:{p}"))).unwrap_or_else(|| "#/".into());
            open_dashboard(&app, place);
        }
        "pause" => k.port.post("/api/pause", json!({ "minutes": 60 }))?,
        "resume" => k.port.post("/api/pause", json!({ "minutes": 0 }))?,
        "alerts" => k.port.post("/api/live", json!({ "part": "background", "on": true }))?,
        "start" => start(&k, &mut k.now.lock().unwrap()),
        "hide" => hide_panel(&app),
        _ => return Err("unknown".into()),
    }
    look_again(&app);
    Ok(())
}

// ---------- Start ----------

/// Whether the bar the icon is on is dark, so the rest of the mark shows on it.
#[cfg(windows)]
fn dark_bar(_: Option<&TrayIcon>) -> bool {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (key, name) = (wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"), wide("SystemUsesLightTheme"));
    let (mut light, mut size) = (0u32, 4u32);
    let read = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), &mut light as *mut u32 as *mut _, &mut size) };
    read != 0 || light == 0
}
#[cfg(target_os = "macos")]
fn dark_bar(icon: Option<&TrayIcon>) -> bool {
    icon.is_some_and(mac::dark_menu_bar)
}

/// What it was started with: a notification's address, or nothing, which is you opening it. "--panel" shows the panel, for a shortcut
/// key of your own.
fn asked(app: &AppHandle, args: &[String]) {
    if args.iter().any(|a| a == "--hidden") {
        return;
    }
    if args.iter().any(|a| a == "--panel") {
        if let Some(at) = app.tray_by_id("kaution").and_then(|icon| icon.rect().ok().flatten()) {
            let (at, size) = (at.position.to_physical::<f64>(1.0), at.size.to_physical::<f64>(1.0));
            *kaution(app).clicked.lock().unwrap() = PhysicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
        }
        return show_panel(app);
    }
    open_dashboard(app, args.iter().find_map(|a| place_of(a)).unwrap_or_else(|| "#/".into()));
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    #[cfg(target_os = "macos")]
    if args.iter().any(|a| a == "--tell") {
        std::process::exit(mac::tell());
    }
    let hidden = args.iter().any(|a| a == "--hidden");
    let (records, by_hand) = program::records();
    let _ = std::fs::create_dir_all(&records);

    let mut context = tauri::generate_context!();
    if by_hand {
        // One is open for each set of records, so a made-up one never answers for yours
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hash = DefaultHasher::new();
        records.to_string_lossy().to_lowercase().hash(&mut hash);
        context.config_mut().identifier += &format!(".r{:x}", hash.finish());
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| asked(app, &args[1.min(args.len())..])))
        .invoke_handler(tauri::generate_handler![now, act, fit])
        .setup(move |app| {
            let (sender, receiver) = channel();
            app.manage(Kaution {
                port: Port::new(program::port_number()),
                files: app.path().resource_dir()?.join("app"),
                records,
                program: Mutex::new(None),
                now: Mutex::new(Now { phase: Phase::Starting, tray: Value::Null, why: String::new(), waiting: None }),
                look_again: Mutex::new(sender),
                clicked: Mutex::new(PhysicalPosition::new(f64::MAX, f64::MAX)),
                closed: Mutex::new(None),
                drawn: Mutex::new(None),
                opening: Mutex::new(()),
            });
            let handle = app.handle().clone();
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                mac::hear_clicks(&handle);
            }
            let menu = Menu::with_items(app, &[&MenuItem::with_id(app, "open", "Open dashboard", true, None::<&str>)?, &MenuItem::with_id(app, "quit", "Quit Kaution", true, None::<&str>)?])?;
            let first = tauri::image::Image::new_owned(mark::draw(Look::Faded, dark_bar(None), ICON), ICON, ICON);
            let icon = TrayIconBuilder::with_id("kaution");
            let icon = if MAC { icon.icon_templated(first) } else { icon.icon(first) };
            icon
                .tooltip("Kaution is starting")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => open_dashboard(app, "#/".into()),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|icon, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, position, .. } = event {
                        icon_clicked(icon.app_handle(), position);
                    }
                })
                .build(app)?;
            make_panel(&handle)?;
            asked(&handle, &args);
            std::thread::spawn(move || watch(handle, hidden, receiver));
            Ok(())
        })
        .build(context);

    match app {
        Ok(app) => app.run(|app, event| match event {
            // Closing the window leaves the icon: only Quit ends it
            tauri::RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => asked(app, &urls.iter().map(|u| u.to_string()).collect::<Vec<_>>()),
            // opened again, or its icon in the Dock clicked: the window comes back as it was
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => match app.get_webview_window("main") {
                Some(window) => bring_up(app, &window),
                None => open_dashboard(app, "#/".into()),
            },
            tauri::RunEvent::Exit => drop(kaution(app).program.lock().unwrap().take()),
            _ => {}
        }),
        Err(e) => {
            eprintln!("Kaution could not start: {e}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notification_can_only_name_a_page() {
        assert_eq!(place_of("kaution://open/#/triage?id=0a1b"), Some("#/triage?id=0a1b".into()));
        for bad in ["kaution://open/", "https://example.com/#/triage", "kaution://x#javascript:alert(1)", "kaution://open/#/a\"b", "kaution://open/#//evil.example:80/<"] {
            assert_eq!(place_of(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_panel_stays_on_the_free_part_of_the_screen() {
        let size = (340, 400);
        assert_eq!(beside((1800, 1060), size, (0, 0, 1920, 1032), 8), (1572, 624)); // taskbar below
        assert_eq!(beside((1800, 10), size, (0, 48, 1920, 1032), 8), (1572, 56)); // above
        assert_eq!(beside((20, 1000), size, (60, 0, 1860, 1080), 8), (68, 592)); // at the left
        assert_eq!(beside((-100, 1060), size, (-1920, 0, 1920, 1032), 8), (-348, 624)); // a second screen
    }

    #[test]
    fn only_what_needs_you_turns_it_red() {
        let tray = |total: u32, on: bool, paused: Value| json!({ "total": total, "on": on, "paused": paused });
        assert_eq!(look_of(Phase::Up, &tray(2, true, Value::Null)), Look::NeedsYou);
        assert_eq!(look_of(Phase::Up, &tray(2, true, json!(9))), Look::NeedsYou, "a pause holds back notifications, not the icon");
        assert_eq!(look_of(Phase::Up, &tray(0, true, Value::Null)), Look::Calm);
        assert_eq!(look_of(Phase::Up, &tray(0, false, Value::Null)), Look::Calm);
        assert_eq!(look_of(Phase::Up, &tray(0, true, json!(9))), Look::Faded);
        assert_eq!(look_of(Phase::Lost, &Value::Null), Look::Faded);
    }

    #[test]
    fn the_window_shows_nothing_but_the_dashboard() {
        let dashboard = Url::parse("http://localhost:4747/").unwrap();
        let ours = |u: &str| is_ours(&Url::parse(u).unwrap(), &dashboard);
        assert!(ours("http://localhost:4747/#/triage"));
        assert!(!ours("http://localhost:4748/") && !ours("file:///C:/Windows/win.ini") && !ours("https://example.com/"));
    }
}
