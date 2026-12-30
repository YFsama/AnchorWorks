// System printer enumeration — the data behind Printer Manager and the
// Print dialog's printer picker.
//
// Windows: WinSpool `EnumPrinters` (level 2) — the same spooler call the
// Epson maintenance channel rides, minus its vendor framing. The level-2
// record carries the attributes (default / network / work-offline) and the
// spooler's status bits, which map onto the coarse states the UI shows.
//
// macOS / Linux: CUPS' own `lpstat -p -d` for the queue list plus the
// default destination, and one `lpoptions -p <queue>` per printer for the
// device URI, make-and-model and state reasons. Plain process calls, no
// CUPS FFI — both tools ship with every macOS and every desktop Linux.
//
// The status mapping and the lpstat/lpoptions parsers are pure functions
// unit-tested on every platform; only the enumeration itself is gated.

use serde::Serialize;

/// One queue as the OS spooler sees it. `status` is one of the coarse
/// states `status_from_flags` / `cups_status` return.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemPrinter {
    pub name: String,
    /// Spooler port (Windows) or CUPS device URI (macOS / Linux).
    pub port: String,
    /// Driver name (Windows) or CUPS printer-make-and-model.
    pub driver: String,
    pub is_default: bool,
    pub is_network: bool,
    pub status: String,
    /// Name heuristic only — the UI still lists everything, so a
    /// driver-renamed Epson can be picked by hand for maintenance.
    pub is_epson: bool,
}

/// WinSpool status / attribute bits (winspool.h), spelled as literals so the
/// status mapping is testable on every host. `_WINAPI_BITS_MATCH` pins the
/// winapi crate's named constants to these values under cfg(windows).
#[allow(dead_code)]
mod bits {
    pub const PRINTER_STATUS_PAUSED: u32 = 0x0000_0001;
    pub const PRINTER_STATUS_ERROR: u32 = 0x0000_0002;
    pub const PRINTER_STATUS_PAPER_JAM: u32 = 0x0000_0008;
    pub const PRINTER_STATUS_PAPER_OUT: u32 = 0x0000_0010;
    pub const PRINTER_STATUS_PAPER_PROBLEM: u32 = 0x0000_0040;
    pub const PRINTER_STATUS_OFFLINE: u32 = 0x0000_0080;
    pub const PRINTER_STATUS_IO_ACTIVE: u32 = 0x0000_0100;
    pub const PRINTER_STATUS_BUSY: u32 = 0x0000_0200;
    pub const PRINTER_STATUS_PRINTING: u32 = 0x0000_0400;
    pub const PRINTER_STATUS_NOT_AVAILABLE: u32 = 0x0000_1000;
    pub const PRINTER_STATUS_PROCESSING: u32 = 0x0000_4000;
    pub const PRINTER_STATUS_USER_INTERVENTION: u32 = 0x0010_0000;
    pub const PRINTER_STATUS_OUT_OF_MEMORY: u32 = 0x0020_0000;
    pub const PRINTER_STATUS_DOOR_OPEN: u32 = 0x0040_0000;
    pub const PRINTER_ATTRIBUTE_WORK_OFFLINE: u32 = 0x0000_0400;
}

#[cfg(windows)]
const _WINAPI_BITS_MATCH: () = {
    use crate::printers::bits as b;
    use winapi::um::winspool as w;
    assert!(w::PRINTER_STATUS_PAUSED == b::PRINTER_STATUS_PAUSED);
    assert!(w::PRINTER_STATUS_ERROR == b::PRINTER_STATUS_ERROR);
    assert!(w::PRINTER_STATUS_PAPER_JAM == b::PRINTER_STATUS_PAPER_JAM);
    assert!(w::PRINTER_STATUS_PAPER_OUT == b::PRINTER_STATUS_PAPER_OUT);
    assert!(w::PRINTER_STATUS_PAPER_PROBLEM == b::PRINTER_STATUS_PAPER_PROBLEM);
    assert!(w::PRINTER_STATUS_OFFLINE == b::PRINTER_STATUS_OFFLINE);
    assert!(w::PRINTER_STATUS_IO_ACTIVE == b::PRINTER_STATUS_IO_ACTIVE);
    assert!(w::PRINTER_STATUS_BUSY == b::PRINTER_STATUS_BUSY);
    assert!(w::PRINTER_STATUS_PRINTING == b::PRINTER_STATUS_PRINTING);
    assert!(w::PRINTER_STATUS_NOT_AVAILABLE == b::PRINTER_STATUS_NOT_AVAILABLE);
    assert!(w::PRINTER_STATUS_PROCESSING == b::PRINTER_STATUS_PROCESSING);
    assert!(w::PRINTER_STATUS_USER_INTERVENTION == b::PRINTER_STATUS_USER_INTERVENTION);
    assert!(w::PRINTER_STATUS_OUT_OF_MEMORY == b::PRINTER_STATUS_OUT_OF_MEMORY);
    assert!(w::PRINTER_STATUS_DOOR_OPEN == b::PRINTER_STATUS_DOOR_OPEN);
    assert!(w::PRINTER_ATTRIBUTE_WORK_OFFLINE == b::PRINTER_ATTRIBUTE_WORK_OFFLINE);
};

/// Coarse spooler status for a Windows queue, most specific condition
/// first. A jammed or empty printer is told apart from an offline one
/// because the fix differs (load paper vs. wake the printer); everything
/// else collapses into the states an operator acts on.
pub fn status_from_flags(status: u32, attributes: u32) -> &'static str {
    use bits::*;
    if status & PRINTER_STATUS_PAPER_JAM != 0 {
        "paper-jam"
    } else if status & (PRINTER_STATUS_PAPER_OUT | PRINTER_STATUS_PAPER_PROBLEM) != 0 {
        "paper-out"
    } else if status
        & (PRINTER_STATUS_ERROR
            | PRINTER_STATUS_NOT_AVAILABLE
            | PRINTER_STATUS_USER_INTERVENTION
            | PRINTER_STATUS_OUT_OF_MEMORY
            | PRINTER_STATUS_DOOR_OPEN)
        != 0
    {
        "error"
    } else if status & PRINTER_STATUS_OFFLINE != 0 || attributes & PRINTER_ATTRIBUTE_WORK_OFFLINE != 0
    {
        "offline"
    } else if status & PRINTER_STATUS_PAUSED != 0 {
        "paused"
    } else if status
        & (PRINTER_STATUS_PRINTING | PRINTER_STATUS_PROCESSING | PRINTER_STATUS_IO_ACTIVE | PRINTER_STATUS_BUSY)
        != 0
    {
        "printing"
    } else {
        "idle"
    }
}

/// Platform enumerator behind the `printers_list` command (and the Epson
/// maintenance dialog's queue picker, which maps the same rows).
#[cfg(windows)]
pub(crate) fn enumerate() -> Result<Vec<SystemPrinter>, String> {
    use std::ffi::CStr;
    use std::os::raw::c_char;
    use winapi::um::winspool::{
        EnumPrintersA, PRINTER_ATTRIBUTE_DEFAULT, PRINTER_ATTRIBUTE_NETWORK,
        PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL, PRINTER_INFO_2A,
    };

    unsafe {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed: u32 = 0;
        let mut returned: u32 = 0;
        // First call sizes the buffer; ERROR_INSUFFICIENT_BUFFER is the
        // expected "success" path here.
        EnumPrintersA(flags, std::ptr::null_mut(), 2, std::ptr::null_mut(), 0, &mut needed, &mut returned);
        if needed == 0 {
            return Ok(Vec::new());
        }
        // u64 slots keep the buffer pointer-aligned for the PRINTER_INFO_2A
        // array read back out of it (a Vec<u8> only promises byte alignment).
        let mut buf: Vec<u64> = Vec::new();
        let mut attempts = 0;
        loop {
            buf.resize(needed as usize / 8 + 256, 0);
            let ok = EnumPrintersA(
                flags,
                std::ptr::null_mut(),
                2,
                buf.as_mut_ptr() as *mut _,
                (buf.len() * 8) as u32,
                &mut needed,
                &mut returned,
            );
            if ok != 0 {
                break;
            }
            // A queue added between the sizing and the fill makes the buffer
            // too small — grow and retry rather than fail the whole list.
            attempts += 1;
            if attempts > 2 {
                return Err("EnumPrinters failed — the spooler may be busy.".into());
            }
            if needed == 0 {
                return Ok(Vec::new());
            }
        }
        let infos = buf.as_ptr() as *const PRINTER_INFO_2A;
        let mut out = Vec::with_capacity(returned as usize);
        // Borrow the spooler-owned C strings — never free them.
        let cstr = |p: *mut c_char| -> String {
            if p.is_null() {
                String::new()
            } else {
                CStr::from_ptr(p).to_string_lossy().into_owned()
            }
        };
        for i in 0..returned as usize {
            let info = &*infos.add(i);
            let name = cstr(info.pPrinterName);
            if name.is_empty() {
                continue;
            }
            let driver = cstr(info.pDriverName);
            out.push(SystemPrinter {
                is_epson: name.to_ascii_lowercase().contains("epson")
                    || driver.to_ascii_lowercase().contains("epson"),
                name,
                port: cstr(info.pPortName),
                driver,
                is_default: info.Attributes & PRINTER_ATTRIBUTE_DEFAULT != 0,
                is_network: info.Attributes & PRINTER_ATTRIBUTE_NETWORK != 0,
                status: status_from_flags(info.Status, info.Attributes).to_string(),
            });
        }
        Ok(out)
    }
}

/// CUPS queues via `lpstat -p -d`, enriched per queue with one
/// `lpoptions -p <queue>` (device URI, make-and-model, state reasons). A
/// queue whose lpoptions call fails is still listed — just without its
/// driver/port detail.
#[cfg(not(windows))]
pub(crate) fn enumerate() -> Result<Vec<SystemPrinter>, String> {
    let listing = cups_text(&["lpstat", "-p", "-d"])
        .map_err(|e| format!("lpstat failed: {e} — is CUPS running?"))?;
    let mut out = parse_lpstat(&listing);
    for printer in &mut out {
        if let Ok(opts) = cups_text(&["lpoptions", "-p", &printer.name]) {
            let parsed = parse_lpoptions(&opts);
            printer.port = parsed.device_uri.clone();
            printer.driver = parsed.make_and_model;
            printer.is_network = cups_is_network(&parsed.device_uri);
            if !parsed.state_reasons.is_empty() || parsed.state.is_some() {
                printer.status = cups_status(parsed.state.as_deref(), &parsed.state_reasons).to_string();
            }
        }
    }
    Ok(out)
}

#[cfg(not(windows))]
fn cups_text(argv: &[&str]) -> Result<String, String> {
    use std::process::Command;
    let output = Command::new(argv[0])
        .args(&argv[1..])
        .output()
        .map_err(|e| format!("{} could not be run: {e}", argv[0]))?;
    if !output.status.success() && output.stdout.is_empty() {
        return Err(format!("{} exited with {}", argv[0], output.status));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// True when a CUPS device URI points at a queue reached over the network
/// (socket / ipp / http / lpd …) rather than a locally attached one.
#[cfg_attr(windows, allow(dead_code))]
pub fn cups_is_network(device_uri: &str) -> bool {
    let scheme = device_uri.split("://").next().unwrap_or("");
    matches!(scheme, "socket" | "ipp" | "ipps" | "http" | "https" | "lpd" | "smb" | "dnssd")
}

/// One parsed `lpoptions -p <queue>` line.
#[derive(Default, Debug, PartialEq, Eq)]
#[cfg_attr(windows, allow(dead_code))]
pub struct CupsOptions {
    pub device_uri: String,
    pub make_and_model: String,
    /// CUPS `printer-state`: 3 idle, 4 printing, 5 stopped.
    pub state: Option<String>,
    /// Comma-split `printer-state-reasons`, `none` removed.
    pub state_reasons: Vec<String>,
}

/// Parse an `lpoptions -p` line: space-separated `key=value` pairs whose
/// values may run to the next key (and are wrapped in single quotes when
/// they contain spaces — `printer-make-and-model='EPSON XP-8600'`).
#[cfg_attr(windows, allow(dead_code))]
pub fn parse_lpoptions(line: &str) -> CupsOptions {
    let mut out = CupsOptions::default();
    let mut rest = line.trim();
    while let Some(eq) = rest.find('=') {
        // `rest` always starts on a key, so the text before the first `=`
        // is the key itself.
        let key = rest[..eq].trim();
        let after = &rest[eq + 1..];
        let value_end = next_key_offset(after).unwrap_or(after.len());
        let value = unquote(after[..value_end].trim());
        match key {
            "device-uri" => out.device_uri = value,
            "printer-make-and-model" => out.make_and_model = value,
            "printer-state" => out.state = Some(value),
            "printer-state-reasons" => {
                out.state_reasons = value
                    .split(',')
                    .map(str::trim)
                    .filter(|r| !r.is_empty() && *r != "none")
                    .map(str::to_string)
                    .collect();
            }
            _ => {}
        }
        rest = after[value_end..].trim_start();
    }
    out
}

/// Offset of the next ` key=` start inside a value, if any.
#[cfg_attr(windows, allow(dead_code))]
fn next_key_offset(s: &str) -> Option<usize> {
    s.char_indices().find_map(|(i, c)| {
        if c != ' ' {
            return None;
        }
        let after = &s[i + 1..];
        let ident_end = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
            .unwrap_or(0);
        (ident_end > 0 && after[ident_end..].starts_with('=')).then_some(i)
    })
}

#[cfg_attr(windows, allow(dead_code))]
fn unquote(s: &str) -> String {
    if s.len() >= 2 && s.starts_with('\'') && s.ends_with('\'') {
        s[1..s.len() - 1].to_string()
    } else {
        s.to_string()
    }
}

/// Parse `lpstat -p -d` output into queues. Continuation lines (indented
/// reason text) and non-printer records are skipped; the
/// `system default destination:` line marks the default.
#[cfg_attr(windows, allow(dead_code))]
pub fn parse_lpstat(text: &str) -> Vec<SystemPrinter> {
    let mut out: Vec<SystemPrinter> = Vec::new();
    let mut default_name: Option<String> = None;
    for raw in text.lines() {
        let line = raw.trim_end();
        if line.is_empty() || line.starts_with(char::is_whitespace) {
            continue;
        }
        let mut parts = line.splitn(3, ' ');
        match parts.next() {
            Some("printer") => {
                let Some(name) = parts.next() else { continue };
                if name.is_empty() {
                    continue;
                }
                out.push(SystemPrinter {
                    is_epson: name.to_ascii_lowercase().contains("epson"),
                    name: name.to_string(),
                    port: String::new(),
                    driver: String::new(),
                    is_default: false,
                    is_network: false,
                    status: lpstat_status(parts.next().unwrap_or("")).to_string(),
                });
            }
            Some("system") => {
                if let Some(rest) = line.strip_prefix("system default destination:") {
                    default_name = Some(rest.trim().to_string());
                }
            }
            _ => {}
        }
    }
    for printer in &mut out {
        printer.is_default = default_name.as_deref() == Some(printer.name.as_str());
    }
    out
}

/// State read from the free text after `printer <name>` on an lpstat line
/// (`is idle.`, `now printing <job>.`, `disabled since …`). Padded so the
/// leading phrase matches the same way as an interior one.
#[cfg_attr(windows, allow(dead_code))]
fn lpstat_status(state_text: &str) -> &'static str {
    let padded = format!(" {state_text} ");
    if padded.contains(" is idle") {
        "idle"
    } else if padded.contains(" now printing ") || padded.contains(" is processing") {
        "printing"
    } else if padded.contains(" disabled since ") {
        "paused"
    } else {
        "unknown"
    }
}

/// Coarse status for a CUPS queue from `printer-state` (3 idle, 4 printing,
/// 5 stopped) and its `printer-state-reasons` (IPP state-reason keywords).
/// Reasons win — they say WHY a queue sits in a state.
#[cfg_attr(windows, allow(dead_code))]
pub fn cups_status(state: Option<&str>, reasons: &[String]) -> &'static str {
    let has = |prefix: &str| reasons.iter().any(|r| r.starts_with(prefix));
    if reasons.iter().any(|r| r.contains("jam")) {
        "paper-jam"
    } else if has("media-empty") || has("media-needed") || has("media-low") {
        "paper-out"
    } else if has("offline-report") {
        "offline"
    } else if has("cover-open") || has("input-tray-missing") {
        "error"
    } else {
        match state {
            Some("3") => "idle",
            Some("4") => "printing",
            Some("5") => "paused",
            _ => "unknown",
        }
    }
}

/// Installed print queues as the OS spooler sees them — Windows via
/// WinSpool, macOS / Linux via CUPS. The PWA has no bridge to this command.
#[tauri::command]
pub async fn printers_list() -> Result<Vec<SystemPrinter>, String> {
    tauri::async_runtime::spawn_blocking(enumerate)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::bits as b;
    use super::*;

    #[test]
    fn windows_status_maps_each_condition() {
        assert_eq!(status_from_flags(0, 0), "idle");
        assert_eq!(status_from_flags(0x2000, 0), "idle", "WAITING alone is idle");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_PRINTING, 0), "printing");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_PROCESSING, 0), "printing");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_IO_ACTIVE, 0), "printing");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_PAUSED, 0), "paused");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_OFFLINE, 0), "offline");
        assert_eq!(status_from_flags(0, b::PRINTER_ATTRIBUTE_WORK_OFFLINE), "offline");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_PAPER_JAM, 0), "paper-jam");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_PAPER_OUT, 0), "paper-out");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_PAPER_PROBLEM, 0), "paper-out");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_ERROR, 0), "error");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_DOOR_OPEN, 0), "error");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_USER_INTERVENTION, 0), "error");
    }

    #[test]
    fn windows_status_puts_specific_faults_first() {
        // A jammed printer is also "in error" and "busy" — the jam is the
        // actionable fact, and an empty tray outranks a generic error.
        assert_eq!(
            status_from_flags(b::PRINTER_STATUS_PAPER_JAM | b::PRINTER_STATUS_ERROR | b::PRINTER_STATUS_BUSY, 0),
            "paper-jam"
        );
        assert_eq!(
            status_from_flags(b::PRINTER_STATUS_PAPER_OUT | b::PRINTER_STATUS_ERROR | b::PRINTER_STATUS_PRINTING, 0),
            "paper-out"
        );
        assert_eq!(status_from_flags(b::PRINTER_STATUS_ERROR | b::PRINTER_STATUS_PRINTING, 0), "error");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_OFFLINE | b::PRINTER_STATUS_PRINTING, 0), "offline");
        assert_eq!(status_from_flags(b::PRINTER_STATUS_PAUSED | b::PRINTER_STATUS_PRINTING, 0), "paused");
    }

    #[test]
    fn lpstat_lists_queues_marks_default_and_reads_state_text() {
        let text = "printer EPSON_SCF5006 is idle.  enabled since Tue 01 Dec 2026 09:00:00 AM UTC\n\
                    printer Front_Desk now printing Front_Desk-42.  enabled since Mon 30 Nov 2026\n\
                    printer Broken disabled since Sun 29 Nov 2026 -\n\
                    \treason: cups-waiting-for-job-completed\n\
                    system default destination: EPSON_SCF5006\n";
        let q = parse_lpstat(text);
        assert_eq!(q.len(), 3, "continuation lines are skipped");
        assert_eq!(q[0].name, "EPSON_SCF5006");
        assert_eq!(q[0].status, "idle");
        assert!(q[0].is_default && q[0].is_epson);
        assert_eq!(q[1].name, "Front_Desk");
        assert_eq!(q[1].status, "printing");
        assert!(!q[1].is_default);
        assert_eq!(q[2].name, "Broken");
        assert_eq!(q[2].status, "paused");
    }

    #[test]
    fn lpstat_without_a_default_marks_nothing() {
        let q = parse_lpstat("printer A is idle.  enabled since x\nno system default destination\n");
        assert_eq!(q.len(), 1);
        assert!(!q[0].is_default);
        assert_eq!(parse_lpstat(""), Vec::<SystemPrinter>::new());
        assert_eq!(lpstat_status(""), "unknown");
        assert_eq!(lpstat_status("is processing since x"), "printing");
    }

    #[test]
    fn lpoptions_parses_quoted_values_state_and_reasons() {
        let o = parse_lpoptions(
            "device-uri=socket://192.168.1.50:9100 printer-info='Front desk' \
             printer-make-and-model='EPSON SC-F5006 Series' printer-state=4 \
             printer-state-reasons=none printer-is-shared=true",
        );
        assert_eq!(o.device_uri, "socket://192.168.1.50:9100");
        assert_eq!(o.make_and_model, "EPSON SC-F5006 Series");
        assert_eq!(o.state.as_deref(), Some("4"));
        assert!(o.state_reasons.is_empty(), "none is dropped");
        assert_eq!(parse_lpoptions(""), CupsOptions::default());
    }

    #[test]
    fn lpoptions_keeps_unquoted_and_query_values_together() {
        // An unquoted value with spaces runs to the next key; a query
        // string's own `=` is not a key boundary.
        let o = parse_lpoptions("printer-make-and-model=Generic PostScript Printer printer-state=3");
        assert_eq!(o.make_and_model, "Generic PostScript Printer");
        assert_eq!(o.state.as_deref(), Some("3"));
        assert_eq!(
            parse_lpoptions("device-uri=usb://EPSON/XP-8600?serial=X1&wait=30 printer-state-reasons=media-empty-report,offline-report"),
            CupsOptions {
                device_uri: "usb://EPSON/XP-8600?serial=X1&wait=30".into(),
                make_and_model: String::new(),
                state: None,
                state_reasons: vec!["media-empty-report".into(), "offline-report".into()],
            }
        );
    }

    #[test]
    fn cups_status_prefers_reasons_over_the_state_number() {
        assert_eq!(cups_status(Some("3"), &[]), "idle");
        assert_eq!(cups_status(Some("4"), &[]), "printing");
        assert_eq!(cups_status(Some("5"), &[]), "paused");
        assert_eq!(cups_status(None, &[]), "unknown");
        let reasons = |r: &[&str]| r.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(cups_status(Some("5"), &reasons(&["media-empty-report"])), "paper-out");
        assert_eq!(cups_status(Some("5"), &reasons(&["media-low-warning"])), "paper-out");
        assert_eq!(cups_status(Some("4"), &reasons(&["offline-report"])), "offline");
        assert_eq!(cups_status(Some("5"), &reasons(&["media-jam"])), "paper-jam");
        assert_eq!(cups_status(Some("3"), &reasons(&["toner-low"])), "idle");
        assert_eq!(cups_status(Some("5"), &reasons(&["cover-open"])), "error");
    }

    #[test]
    fn cups_network_uris_are_told_from_local_ones() {
        assert!(cups_is_network("socket://192.168.1.50:9100"));
        assert!(cups_is_network("ipp://printer.lan/ipp/print"));
        assert!(!cups_is_network("usb://EPSON/XP-8600?serial=X1"));
        assert!(!cups_is_network(""));
    }

    /// Live smoke test of the WinSpool path: whatever this machine has
    /// installed comes back well-formed (non-empty names, a known status,
    /// at most one default queue). The rows are printed so a local run
    /// shows what the spooler really reports.
    #[cfg(windows)]
    #[test]
    fn enumerate_returns_well_formed_queues() {
        let queues = enumerate().expect("EnumPrinters succeeded");
        for q in &queues {
            eprintln!("{} | port {} | driver {} | default {} | network {} | {}", q.name, q.port, q.driver, q.is_default, q.is_network, q.status);
            assert!(!q.name.is_empty());
            assert!(matches!(q.status.as_str(), "idle" | "printing" | "offline" | "paper-out" | "paper-jam" | "error" | "paused"));
        }
        assert!(queues.iter().filter(|q| q.is_default).count() <= 1);
    }
}
