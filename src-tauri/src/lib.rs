// Anchorworks — Tauri shell.
//
// Wraps the existing Vite-built SPA in a native window so the app can be
// distributed as a real desktop binary. The web/PWA build path remains the
// shipping target; this shell adds native file dialogs, native print spool,
// native serial-port plotter access, and OS-level file associations.
//
// The frontend detects "running under Tauri" via the injected `__TAURI__`
// global and prefers native commands over their web-API equivalents — the same
// codebase boots in both shells.

use serde::Serialize;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};
#[cfg(target_os = "macos")]
use tauri::AppHandle;
use tauri::{Emitter, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

mod serial;
mod epsonprint;
mod printers;
mod printer_status;
mod printer_trays;
mod snmp;
mod ipp;

/// Authoritative platform info — what runtime.ts's `getOS()` heuristic
/// approximates from the User-Agent string when the app boots in a browser.
/// Returned as JSON so the frontend can `(await invoke('platform_info'))
/// .os` and pattern-match against `"linux"` / `"macos"` / `"windows"`.
#[derive(Serialize)]
struct PlatformInfo {
    /// `std::env::consts::OS` — `"macos"` / `"linux"` / `"windows"` / etc.
    os: &'static str,
    /// `std::env::consts::ARCH` — `"x86_64"` / `"aarch64"` / etc.
    arch: &'static str,
    /// Bundled app version from Cargo.toml — should equal package.json's
    /// version but the Rust side is authoritative for the Tauri binary.
    version: &'static str,
}

#[tauri::command]
fn platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        version: env!("CARGO_PKG_VERSION"),
    }
}

/// Save the supplied JSON bytes to a user-chosen path. Mirrors the web
/// `saveProjectToFile()` flow: prompt for a path, write atomically, return
/// the chosen path so the frontend can echo it in the "Saved …" toast and
/// remember it for the next quick-save.
///
/// `suggested_name` seeds the save dialog (`design.vstudio.json` etc.).
/// `path` short-circuits the dialog — quick-save passes the previously
/// returned path so the user doesn't see a picker on every Ctrl+S.
///
/// Returns the absolute path on success, or `None` if the user cancelled
/// the dialog. Any I/O failure is surfaced as a `Result::Err` string the
/// frontend wraps into a toast.
#[tauri::command]
async fn fs_save_project<R: Runtime>(
    app: tauri::AppHandle<R>,
    bytes: String,
    suggested_name: Option<String>,
    path: Option<String>,
) -> Result<Option<String>, String> {
    let target: PathBuf = if let Some(p) = path {
        // Quick-save path — caller already knows the file.
        PathBuf::from(p)
    } else {
        // Cold save — pop the OS file picker. The dialog plugin's blocking
        // API is sync from our caller's POV thanks to the Tokio bridge
        // (the `async fn` makes this a `Future` Tauri schedules on its
        // runtime, not the webview event loop).
        let chosen = app
            .dialog()
            .file()
            .set_file_name(suggested_name.unwrap_or_else(|| "design.vstudio.json".into()))
            .add_filter("Anchorworks Project", &["vstudio.json", "json"])
            .blocking_save_file();
        match chosen {
            Some(p) => p.into_path().map_err(|e| e.to_string())?,
            None => return Ok(None),
        }
    };

    std::fs::write(&target, bytes.as_bytes()).map_err(|e| e.to_string())?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

/// Save-dialog filter for an export filename, keyed off its extension.
/// Returns `(label, extensions)` for `add_filter`; `None` means "show all
/// files" so unknown extensions never hide the suggested name behind a
/// mismatched filter (e.g. macOS save panels grey out non-matching names).
fn export_filter_for(name: &str) -> Option<(&'static str, Vec<&'static str>)> {
    // rsplit gives the LAST dotted segment, so "design.vstudio.json" → "json".
    let ext = name.rsplit('.').next()?.to_ascii_lowercase();
    if ext.is_empty() || ext == name {
        return None; // no extension at all — don't constrain the dialog
    }
    match ext.as_str() {
        "svg" => Some(("Scalable Vector Graphics", vec!["svg"])),
        "png" => Some(("PNG Image", vec!["png"])),
        "jpg" | "jpeg" => Some(("JPEG Image", vec!["jpg", "jpeg"])),
        "pdf" => Some(("PDF Document", vec!["pdf"])),
        "dxf" => Some(("AutoCAD DXF", vec!["dxf"])),
        "plt" => Some(("HP-GL Plot File", vec!["plt"])),
        "json" => Some(("JSON", vec!["json", "vstudio.json"])),
        _ => None,
    }
}

/// Save arbitrary EXPORT bytes (PNG / JPG / PDF / SVG / DXF / PLT / JSON) to
/// a user-chosen path. Same contract as `fs_save_project` but for the io.ts
/// export funnel: wry registers no `download_handler`, so the web build's
/// `<a download>` click is a silent no-op on WKWebView / WebKitGTK (it only
/// works on Windows' WebView2). Every format goes through this one channel —
/// text is pre-encoded to UTF-8 on the JS side so Rust stays byte-agnostic
/// and `fs_save_project` keeps its project-only dialog filter untouched.
///
/// Bytes travel as a JSON number array (plain `invoke` args) — for typical
/// design exports (a few MB at 2×) that's a one-shot cost on explicit user
/// action; switching to `tauri::ipc::Request` raw bodies would buy IPC
/// efficiency at the price of a bespoke invoke path, not worth it here.
///
/// Returns the absolute path on success, `None` when the user cancelled the
/// dialog (NOT an error — the frontend treats cancellation as a silent
/// no-op, mirroring `fs_save_project`).
#[tauri::command]
async fn fs_save_bytes<R: Runtime>(
    app: tauri::AppHandle<R>,
    bytes: Vec<u8>,
    suggested_name: Option<String>,
    path: Option<String>,
) -> Result<Option<String>, String> {
    let name = suggested_name.unwrap_or_else(|| "export.bin".into());
    let target: PathBuf = if let Some(p) = path {
        PathBuf::from(p)
    } else {
        let builder = app.dialog().file().set_file_name(&name);
        let builder = match export_filter_for(&name) {
            Some((label, exts)) => builder.add_filter(label, &exts),
            None => builder,
        };
        match builder.blocking_save_file() {
            Some(p) => p.into_path().map_err(|e| e.to_string())?,
            None => return Ok(None),
        }
    };

    std::fs::write(&target, &bytes).map_err(|e| e.to_string())?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

/// Open a `.vstudio.json` (or `.json`) from disk. Returns the file body and
/// the absolute path the frontend should remember for subsequent quick-saves.
/// `None` indicates the user cancelled the dialog.
#[derive(Serialize)]
struct OpenedProject {
    path: String,
    name: String,
    bytes: String,
}

/// Read a file as UTF-8. Used by the single-instance / file-association
/// path (`tauriMenu.ts#openFileNative`) so the frontend can route
/// argv-forwarded paths through the existing project-apply pipeline
/// without depending on the heavier `@tauri-apps/plugin-fs` package.
#[tauri::command]
fn fs_read_path(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Stale web-shell recovery for the Windows WebView2 profile.
///
/// The frontend is also a PWA and, up to 0.21.0, registered its service
/// worker inside the desktop shell too. A service worker outlives an app
/// upgrade: WebView2 keeps it under `<app data>/EBWebView/Default/Service
/// Worker`, where it goes on serving the previous version's precached shell —
/// the new executable starts and the user still sees the old UI. The web side
/// no longer registers the worker under Tauri (`src/main.tsx`); this removes
/// what earlier builds left behind so the first launch of a fixed build loads
/// its own assets. `Service Worker` goes unconditionally (the shell has no
/// legitimate use for one); the HTTP / code caches are dropped only when the
/// app version changed, since they are harmless within a version.
/// `Local Storage` / `IndexedDB` are never touched.
///
/// Runs as a plugin `setup` hook registered right after the single-instance
/// plugin: plugin hooks execute in `Builder::build` — after a secondary
/// instance has already exited, and before any webview (so before any WebView2
/// process) exists, which leaves the profile to us alone with nothing locked.
#[cfg(windows)]
fn purge_stale_webview_caches(app: &tauri::AppHandle) {
    let Ok(data) = app.path().app_local_data_dir() else {
        return;
    };
    let profile = data.join("EBWebView").join("Default");
    let marker = data.join("webview-cache-version");
    let version = env!("CARGO_PKG_VERSION");
    let same_version = std::fs::read_to_string(&marker).is_ok_and(|v| v.trim() == version);

    let mut dirs = vec!["Service Worker"];
    if !same_version {
        dirs.extend(["Cache", "Code Cache"]);
    }
    let clean = dirs
        .iter()
        .all(|dir| match std::fs::remove_dir_all(profile.join(dir)) {
            Ok(()) => true,
            Err(e) => e.kind() == ErrorKind::NotFound,
        });
    // Only remember the version once nothing was left behind: a file still
    // held by a WebView2 process shutting down after an update makes the
    // next launch retry instead of keeping the stale cache for good.
    if clean && !same_version {
        let _ = std::fs::create_dir_all(&data);
        let _ = std::fs::write(&marker, version);
    }
}

#[tauri::command]
async fn fs_open_project<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<OpenedProject>, String> {
    let chosen = app
        .dialog()
        .file()
        .add_filter("Anchorworks Project", &["vstudio.json", "json"])
        .add_filter("Any JSON", &["json"])
        .blocking_pick_file();
    let path = match chosen {
        Some(p) => p.into_path().map_err(|e| e.to_string())?,
        None => return Ok(None),
    };
    let bytes = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project.vstudio.json")
        .to_string();
    Ok(Some(OpenedProject {
        path: path.to_string_lossy().into_owned(),
        name,
        bytes,
    }))
}

/// One serial port descriptor — see `serial.rs` for the registry-based
/// link commands (`serial_open` / `serial_write` / `serial_read` /
/// `serial_close`) and the legacy one-shot `serial_send`.

// TCP Data-Link to a networked Graphtec cutter (src/lib/dataLink.ts).
//
// The cutter is the listener on TCP 9100 and answers the ESC.d1–d6
// Data-Link protocol (docs/research-sticker-printcut-2026-10.md §2,
// open-graphtec-server `protocol.py`). One persistent connection: the
// machine refuses a second concurrent socket, so a single
// `Option<TcpStream>` behind a mutex matches the single-cutter reality —
// same OnceLock-global hold pattern as `serial.rs`'s port registry, just
// without the id indirection because there is exactly one slot.
//
// Like the serial link commands, everything blocking runs on
// `spawn_blocking`; the stream's own read timeout stays SHORT (the mutex
// is held per read syscall) and `tcp_read` loops on its own deadline.

fn tcp_link() -> &'static Mutex<Option<TcpStream>> {
    static LINK: OnceLock<Mutex<Option<TcpStream>>> = OnceLock::new();
    LINK.get_or_init(|| Mutex::new(None))
}

/// Per-syscall read timeout — see `serial.rs`'s `PORT_READ_TIMEOUT_MS`
/// for why this must stay small (`tcp_read` loops on its own deadline).
const TCP_READ_SLICE_MS: u64 = 10;
/// Write stall budget — matches the legacy `serial_send` port timeout.
const TCP_WRITE_TIMEOUT_MS: u64 = 5000;

/// Connect to `host:port`, replacing any existing connection. `host` may
/// be an IP or a hostname (resolved here, then `connect_timeout` per
/// address until one answers).
#[tauri::command]
async fn tcp_connect(host: String, port: u16, timeout_ms: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Drop any previous link first — the cutter accepts one connection.
        if let Some(old) = tcp_link().lock().map_err(|e| e.to_string())?.take() {
            drop(old);
        }
        let addrs: Vec<SocketAddr> = (host.as_str(), port)
            .to_socket_addrs()
            .map_err(|e| e.to_string())?
            .collect();
        if addrs.is_empty() {
            return Err(format!("host {host} did not resolve"));
        }
        let budget = Duration::from_millis(timeout_ms.max(1));
        let deadline = Instant::now() + budget;
        let mut last_err = String::new();
        let mut stream = None;
        for addr in &addrs {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            match TcpStream::connect_timeout(addr, deadline - now) {
                Ok(s) => {
                    stream = Some(s);
                    break;
                }
                Err(e) => last_err = e.to_string(),
            }
        }
        let stream = stream.ok_or_else(|| format!("connect {host}:{port} failed: {last_err}"))?;
        stream
            .set_read_timeout(Some(Duration::from_millis(TCP_READ_SLICE_MS)))
            .map_err(|e| e.to_string())?;
        stream
            .set_write_timeout(Some(Duration::from_millis(TCP_WRITE_TIMEOUT_MS)))
            .map_err(|e| e.to_string())?;
        *tcp_link().lock().map_err(|e| e.to_string())? = Some(stream);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Write the whole payload and flush. Bytes arrive as a JSON number array
/// (same IPC shape as `fs_save_bytes`) — HP-GL/GP-GL jobs are ASCII, so
/// the one-shot encode cost on an explicit user action is fine.
#[tauri::command]
async fn tcp_write(data: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut link = tcp_link().lock().map_err(|e| e.to_string())?;
        let stream = link.as_mut().ok_or("tcp link is not open")?;
        stream.write_all(&data).map_err(|e| e.to_string())?;
        stream.flush().map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Read whatever the cutter sent. Waits up to `timeout_ms` overall, then
/// returns what arrived. An EMPTY vec on silence is not an error — the JS
/// poll loop treats it as a no-op, mirroring `serial_read`.
#[tauri::command]
async fn tcp_read(timeout_ms: u64, max_bytes: usize) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1));
        let mut out: Vec<u8> = Vec::with_capacity(256);
        let mut buf = [0u8; 512];
        loop {
            if out.len() >= max_bytes || Instant::now() >= deadline {
                break;
            }
            let n = {
                let mut link = tcp_link().lock().map_err(|e| e.to_string())?;
                let stream = link.as_mut().ok_or("tcp link is not open")?;
                match stream.read(&mut buf) {
                    Ok(0) => return Err("tcp link closed by the cutter".into()),
                    Ok(n) => n,
                    Err(e) if e.kind() == ErrorKind::TimedOut || e.kind() == ErrorKind::WouldBlock => 0,
                    Err(e) => return Err(e.to_string()),
                }
            };
            if n == 0 {
                // Data-Link replies end with ETX — stop as soon as we see one.
                if out.last() == Some(&0x03) {
                    break;
                }
                if !out.is_empty() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(TCP_READ_SLICE_MS));
                continue;
            }
            out.extend_from_slice(&buf[..n]);
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Close the link (drop = shutdown + close). Idempotent.
#[tauri::command]
async fn tcp_close() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let closed = tcp_link().lock().map_err(|e| e.to_string())?.take();
        drop(closed);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Trigger the OS print dialog for the current webview. The webview itself
/// rasterises its DOM to a print surface — same code path used by
/// `window.print()` in the web build, but routed through Tauri's native
/// menu so file-association launches (which start with no user gesture)
/// can still kick off a print.
#[tauri::command]
async fn print_native<R: Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not available".to_string())?;
    window.print().map_err(|e| e.to_string())?;
    Ok(())
}

/// Build the desktop menu. Each menu item carries a stable string id that
/// the frontend dispatches against — see `src/lib/tauriMenu.ts` for the
/// corresponding handler table. The two have to be kept in lock-step;
/// renaming an id here without updating the TS side silently breaks the
/// menu item (the action will fire but no handler will recognise it).
// Only attached from the macOS block in setup(); cfg-gated so the Windows
// build doesn't warn dead_code.
#[cfg(target_os = "macos")]
fn build_app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // File menu — actions mirror the File dropdown in MenuBar.tsx.
    let file = SubmenuBuilder::new(app, "File")
        .item(&MenuItem::with_id(app, "file.save", "Save", true, Some("CmdOrCtrl+Shift+S"))?)
        .item(&MenuItem::with_id(app, "file.saveAs", "Save As…", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "file.open", "Open Project…", true, Some("CmdOrCtrl+O"))?)
        .separator()
        .item(&MenuItem::with_id(app, "file.new", "New", true, Some("CmdOrCtrl+N"))?)
        .item(&MenuItem::with_id(app, "file.newFromTemplate", "New from Template…", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "file.importImage", "Import Image…", true, None::<&str>)?)
        .separator()
        .item(&MenuItem::with_id(app, "file.exportSvg", "Export SVG", true, Some("CmdOrCtrl+S"))?)
        .item(&MenuItem::with_id(app, "file.exportPng", "Export PNG (2×)", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "file.exportPdf", "Export PDF", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "file.exportPdfVector", "Export PDF (Vector)", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "file.exportDxf", "Export DXF", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "file.exportJson", "Export JSON", true, None::<&str>)?)
        .separator()
        .item(&MenuItem::with_id(app, "file.print", "Print…", true, Some("CmdOrCtrl+P"))?)
        .item(&MenuItem::with_id(app, "doc.settings", "Document Settings…", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "file.plotter", "Send to Plotter…", true, None::<&str>)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some("Quit"))?)
        .build()?;

    // Edit menu — Undo/Redo + Cut/Copy/Paste predefined items.
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&MenuItem::with_id(app, "edit.undo", "Undo", true, Some("CmdOrCtrl+Z"))?)
        .item(&MenuItem::with_id(app, "edit.redo", "Redo", true, Some("CmdOrCtrl+Y"))?)
        .separator()
        .item(&MenuItem::with_id(app, "edit.duplicate", "Duplicate", true, Some("CmdOrCtrl+D"))?)
        .item(&MenuItem::with_id(app, "edit.selectAll", "Select All", true, Some("CmdOrCtrl+A"))?)
        .build()?;

    // View menu — zoom + outline.
    let view = SubmenuBuilder::new(app, "View")
        .item(&MenuItem::with_id(app, "view.zoomIn", "Zoom In", true, Some("CmdOrCtrl+="))?)
        .item(&MenuItem::with_id(app, "view.zoomOut", "Zoom Out", true, Some("CmdOrCtrl+-"))?)
        .item(&MenuItem::with_id(app, "view.zoomFit", "Fit to Page", true, Some("CmdOrCtrl+0"))?)
        .separator()
        .item(&MenuItem::with_id(app, "view.outline", "Outline View", true, Some("CmdOrCtrl+Alt+Y"))?)
        .item(&MenuItem::with_id(app, "view.toggleTheme", "Toggle Theme", true, Some("CmdOrCtrl+Shift+L"))?)
        .build()?;

    // Object menu — grouping lives here in the DOM MenuBar's 9-menu layout
    // (2026-11 reorg); Repeat is a transform dialog, so it follows Group.
    let object = SubmenuBuilder::new(app, "Object")
        .item(&MenuItem::with_id(app, "edit.group", "Group", true, Some("CmdOrCtrl+G"))?)
        .item(&MenuItem::with_id(app, "edit.ungroup", "Ungroup", true, Some("CmdOrCtrl+Shift+G"))?)
        .separator()
        .item(&MenuItem::with_id(app, "doc.repeat", "Repeat (Grid / Radial / Mirror)…", true, None::<&str>)?)
        .build()?;

    // Help menu — Help center + shortcuts + about.
    let help = SubmenuBuilder::new(app, "Help")
        .item(&MenuItem::with_id(app, "help.helpCenter", "Help Center…", true, Some("F1"))?)
        .item(&MenuItem::with_id(app, "help.commandPalette", "Command Palette…", true, Some("CmdOrCtrl+K"))?)
        .item(&MenuItem::with_id(app, "help.preferences", "Preferences…", true, Some("CmdOrCtrl+,"))?)
        .item(&MenuItem::with_id(app, "help.shortcuts", "Keyboard Shortcuts", true, Some("?"))?)
        .separator()
        .item(&MenuItem::with_id(app, "help.about", "About Anchorworks", true, None::<&str>)?)
        .build()?;

    MenuBuilder::new(app)
        .item(&file)
        .item(&edit)
        .item(&object)
        .item(&view)
        .item(&help)
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Single-instance plugin: when the user double-clicks a `.vstudio.json`
    // while the app is already running, the second-launch process exits
    // immediately and forwards its argv + cwd to the existing window. The
    // primary instance receives them in the callback below and re-emits a
    // `file-open` event the frontend listens for in `tauriMenu.ts`.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // First argv is the binary; any subsequent positional arg that
            // resolves to a file gets handed to the running window for
            // open-on-launch behaviour.
            let files: Vec<String> = argv.iter().skip(1).filter(|p| std::path::Path::new(p).exists()).cloned().collect();
            if !files.is_empty() {
                let _ = app.emit("file-open", files);
            }
            // Bring the existing window forward — without this the new
            // launch silently no-ops on Windows / Linux.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }

    // Stale web-shell recovery — see `purge_stale_webview_caches`. Must stay
    // right after the single-instance plugin (which is what keeps it from
    // running in a secondary launch) and before the windows are built.
    #[cfg(windows)]
    {
        builder = builder.plugin(
            tauri::plugin::Builder::new("webview-cache-purge")
                .setup(|app: &tauri::AppHandle, _: tauri::plugin::PluginApi<tauri::Wry, ()>| {
                    purge_stale_webview_caches(app);
                    Ok(())
                })
                .build(),
        );
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // process plugin gives the JS side `relaunch()` after a successful
        // updater install. Pairs with the in-app updater UX in src/lib/updater.ts.
        .plugin(tauri_plugin_process::init())
        // Window-state plugin: restores each window's size / position /
        // maximised state on launch (persisted per window label under the
        // app-data dir) and re-saves on close. The 1440×900 in
        // tauri.conf.json then only seeds the very first launch.
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .setup(|app| {
            // Menu surface policy — avoid a double menu bar.
            //
            // The in-window HTML top bar (MenuBar.tsx) is the app's primary
            // menu on Windows/Linux. A native menu there renders as a second
            // strip right under the title bar, duplicating every File/Edit/…
            // entry. So we only attach the native menu on macOS, where it
            // lives in the system menu bar at the TOP OF THE SCREEN (not in
            // the window) — no duplication, and it preserves the expected
            // macOS app menu (Quit/Services) + global accelerators.
            #[cfg(target_os = "macos")]
            {
                // Built after the app handle exists (it owns the items' lifetime).
                let menu = build_app_menu(app.handle())?;
                app.set_menu(menu)?;
                // Broadcast each activation's item id; tauriMenu.ts maps id → action.
                app.on_menu_event(|app, event| {
                    let _ = app.emit("menu-action", event.id().as_ref().to_string());
                });
            }
            // On Windows/Linux the block above is compiled out; consume `app`
            // so it doesn't read as an unused closure parameter.
            #[cfg(not(target_os = "macos"))]
            let _ = &app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            platform_info,
            fs_save_project,
            fs_save_bytes,
            fs_open_project,
            fs_read_path,
            serial::serial_list_ports,
            serial::serial_send,
            serial::serial_open,
            serial::serial_write,
            serial::serial_read,
            serial::serial_set_control,
            serial::serial_close,
            tcp_connect,
            tcp_write,
            tcp_read,
            tcp_close,
            epsonprint::epson_list_printers,
            epsonprint::epson_raw_transact,
            epsonprint::epson_raw_script,
            epsonprint::epson_snmp_ctrl,
            printers::printers_list,
            printer_status::printer_spooler_status,
            printer_status::printer_spooler_jobs,
            printer_status::printer_spooler_cancel_job,
            printer_status::printer_spooler_clear_jobs,
            printer_status::printer_spooler_configure,
            printer_trays::printer_trays_list,
            printer_trays::printer_trays_set,
            printer_trays::printer_trays_restore,
            snmp::snmp_get,
            ipp::ipp_get_printer_attributes,
            print_native,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Anchorworks");
}

