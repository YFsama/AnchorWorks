// Paper trays as the driver names them, and the tray a job prints from —
// the Windows side of the Print dialog's tray picker and the status tool's
// tray card.
//
// Windows decides which cassette a job feeds from through the DEVMODE's
// `dmDefaultSource` (a DMBIN_* value, or a driver-specific number from
// `DeviceCapabilities(DC_BINS)`). The webview's print dialog is pre-filled
// from the queue's PER-USER DEVMODE (what "Printing preferences" edits), so
// the only lever a web-rendered print has is that preference: `set_source`
// writes the chosen tray there, the OS dialog opens on it, and `restore`
// puts the operator's own preference back once the sheet is sent. Both
// halves run only on an explicit pick — "Printer default" touches nothing.
//
// Non-Windows builds compile the same commands; they return a clear error.

use serde::Serialize;

/// One tray as the driver lists it. `source` is the value `dmDefaultSource`
/// takes to select it.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriverTray {
    pub source: i16,
    pub name: String,
}

/// The driver's tray list plus what the queue currently defaults to.
#[derive(Serialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrayList {
    pub trays: Vec<DriverTray>,
    /// `dmDefaultSource` of the per-user DEVMODE when it sets one.
    pub default_source: Option<i16>,
    /// Name of the tray `default_source` names, when the driver lists it.
    pub default_name: Option<String>,
    /// Paper size the queue defaults to (dmPaperSize translated by the
    /// driver through DC_PAPERNAMES is not read here; raw id kept).
    pub default_paper: Option<i16>,
}

/// The standard `DMBIN_*` sources every driver understands; a driver may
/// list them under its own names, in which case its name wins.
#[cfg_attr(windows, allow(dead_code))]
pub fn standard_bin_name(source: i16) -> Option<&'static str> {
    Some(match source {
        1 => "Tray 1 (upper)",
        2 => "Tray 2 (lower)",
        3 => "Tray 3 (middle)",
        4 => "Manual feed",
        5 => "Envelope",
        6 => "Envelope manual",
        7 => "Auto",
        8 => "Tractor feed",
        9 => "Small format",
        10 => "Large format",
        11 => "Large capacity",
        14 => "Cassette",
        15 => "Form source",
        _ => return None,
    })
}

/// Outcome of `set_source`: the tray that was in effect before, as hex
/// bytes of the per-user DEVMODE (None when the queue had none — the
/// global default applied). `restore` takes exactly this back.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TraySet {
    pub previous: Option<String>,
    pub source: i16,
    pub name: Option<String>,
}

#[cfg(windows)]
mod imp {
    use super::{DriverTray, TrayList, TraySet};
    use std::ffi::OsStr;
    use std::iter::once;
    use std::os::windows::ffi::OsStrExt;
    use winapi::shared::minwindef::{DWORD, WORD};
    use winapi::um::winnt::HANDLE;
    use winapi::um::wingdi::{
        DeviceCapabilitiesW, DEVMODEW, DC_BINS, DC_BINNAMES, DM_DEFAULTSOURCE, DM_IN_BUFFER, DM_OUT_BUFFER,
    };
    use winapi::um::winspool::{
        ClosePrinter, DocumentPropertiesW, GetPrinterW, OpenPrinterW, SetPrinterW, PRINTER_ACCESS_ADMINISTER, PRINTER_ACCESS_USE, PRINTER_DEFAULTSW,
        PRINTER_INFO_2W, PRINTER_INFO_9W,
    };

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(once(0)).collect()
    }

    fn from_wide(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    fn spooler_error(what: &str, err: std::io::Error) -> String {
        let code = err.raw_os_error().unwrap_or(0);
        let hint = match code {
            5 => "access denied — the queue is restricted; try running Anchorworks as administrator",
            1722 => "the Print Spooler service is not running — start it from services.msc (Spooler)",
            1801 => "the printer name is invalid — the queue was removed or renamed since it was listed",
            _ => "",
        };
        if hint.is_empty() {
            format!("{what} failed (Windows error {code}: {err})")
        } else {
            format!("{what} failed — {hint} (Windows error {code})")
        }
    }

    /// An open queue handle that closes itself.
    struct Queue(HANDLE);

    impl Queue {
        /// Open for the user's own settings; a queue that refuses the
        /// elevated right still gets the default open.
        fn open(printer: &str) -> Result<Self, String> {
            let name = wide(printer);
            let mut handle: HANDLE = std::ptr::null_mut();
            // SAFETY: plain WinSpool calls with a live wide string and a
            // stack PRINTER_DEFAULTS; the handle is checked before use.
            let ok = unsafe {
                let mut defaults = PRINTER_DEFAULTSW {
                    pDataType: std::ptr::null_mut(),
                    pDevMode: std::ptr::null_mut(),
                    DesiredAccess: PRINTER_ACCESS_ADMINISTER | PRINTER_ACCESS_USE,
                };
                OpenPrinterW(name.as_ptr() as *mut u16, &mut handle, &mut defaults) != 0
                    || {
                        defaults.DesiredAccess = PRINTER_ACCESS_USE;
                        (OpenPrinterW(name.as_ptr() as *mut u16, &mut handle, &mut defaults)) != 0
                    }
                    || OpenPrinterW(name.as_ptr() as *mut u16, &mut handle, std::ptr::null_mut()) != 0
            };
            if !ok {
                return Err(spooler_error(&format!("OpenPrinter(\"{printer}\")"), std::io::Error::last_os_error()));
            }
            Ok(Queue(handle))
        }
    }

    impl Drop for Queue {
        fn drop(&mut self) {
            // SAFETY: the handle came from a successful OpenPrinterW.
            unsafe { ClosePrinter(self.0) };
        }
    }

    /// `GetPrinter` level 2 as a u64-aligned buffer (pointer alignment for
    /// the struct read back out of it).
    fn printer_info2(handle: HANDLE) -> Result<Vec<u64>, String> {
        let mut needed: DWORD = 0;
        // SAFETY: sizing call then fill; the documented two-call pattern.
        unsafe {
            GetPrinterW(handle, 2, std::ptr::null_mut(), 0, &mut needed);
            if needed == 0 {
                return Err("GetPrinter returned no data".into());
            }
            let mut buf: Vec<u64> = vec![0; needed as usize / 8 + 2];
            if GetPrinterW(handle, 2, buf.as_mut_ptr() as *mut _, (buf.len() * 8) as DWORD, &mut needed) == 0 {
                return Err(spooler_error("GetPrinter", std::io::Error::last_os_error()));
            }
            Ok(buf)
        }
    }

    fn port_of(handle: HANDLE) -> Result<String, String> {
        let buf = printer_info2(handle)?;
        // SAFETY: the buffer holds a PRINTER_INFO_2W whose strings live as
        // long as it does; the port is copied out.
        unsafe {
            let info = &*(buf.as_ptr() as *const PRINTER_INFO_2W);
            if info.pPortName.is_null() {
                Ok(String::new())
            } else {
                let mut len = 0usize;
                while *info.pPortName.add(len) != 0 {
                    len += 1;
                }
                Ok(from_wide(std::slice::from_raw_parts(info.pPortName, len)))
            }
        }
    }

    /// Bytes of a DEVMODE living in spooler memory: the public struct
    /// (`dmSize`) plus the driver's private part (`dmDriverExtra`).
    ///
    /// # Safety
    /// `dm` must point at a readable DEVMODEW of at least dmSize bytes.
    unsafe fn copy_devmode(dm: *const DEVMODEW) -> Vec<u8> {
        let total = dm_size_of(&*dm);
        std::slice::from_raw_parts(dm as *const u8, total).to_vec()
    }

    fn dm_size_of(dm: &DEVMODEW) -> usize {
        dm.dmSize as usize + dm.dmDriverExtra as usize
    }

    /// The queue's per-user DEVMODE, when it has one (GetPrinter level 9).
    fn per_user_devmode(handle: HANDLE) -> Result<Option<Vec<u8>>, String> {
        let mut needed: DWORD = 0;
        // SAFETY: sizing then fill of a level-9 record.
        unsafe {
            GetPrinterW(handle, 9, std::ptr::null_mut(), 0, &mut needed);
            if needed == 0 {
                return Ok(None);
            }
            let mut buf: Vec<u64> = vec![0; needed as usize / 8 + 2];
            if GetPrinterW(handle, 9, buf.as_mut_ptr() as *mut _, (buf.len() * 8) as DWORD, &mut needed) == 0 {
                return Ok(None);
            }
            let info = &*(buf.as_ptr() as *const PRINTER_INFO_9W);
            if info.pDevMode.is_null() {
                return Ok(None);
            }
            Ok(Some(copy_devmode(info.pDevMode)))
        }
    }

    /// The driver's default DEVMODE (`DocumentProperties`, DM_OUT_BUFFER)
    /// — the base to patch when the queue has no per-user one, and what
    /// `restore` falls back to.
    fn driver_devmode(handle: HANDLE, printer: &str) -> Result<Vec<u8>, String> {
        let name = wide(printer);
        // SAFETY: documented sizing call, then the fill into a buffer of
        // the size it asked for.
        unsafe {
            let size = DocumentPropertiesW(std::ptr::null_mut(), handle, name.as_ptr() as *mut _, std::ptr::null_mut(), std::ptr::null_mut(), 0);
            if size < 0 {
                return Err(spooler_error("DocumentProperties", std::io::Error::last_os_error()));
            }
            let mut buf: Vec<u64> = vec![0; size as usize / 8 + 2];
            if DocumentPropertiesW(std::ptr::null_mut(), handle, name.as_ptr() as *mut _, buf.as_mut_ptr() as *mut DEVMODEW, std::ptr::null_mut(), DM_OUT_BUFFER) < 0 {
                return Err(spooler_error("DocumentProperties", std::io::Error::last_os_error()));
            }
            Ok(copy_devmode(buf.as_ptr() as *const DEVMODEW))
        }
    }

    /// Read `dmDefaultSource` / `dmPaperSize` out of a DEVMODE blob.
    pub(super) fn sources_of(bytes: &[u8]) -> (Option<i16>, Option<i16>) {
        if bytes.len() < std::mem::size_of::<DEVMODEW>() {
            return (None, None);
        }
        // SAFETY: the blob is a copied DEVMODEW of at least struct size.
        let dm = unsafe { &*(bytes.as_ptr() as *const DEVMODEW) };
        (
            if dm.dmFields & DM_DEFAULTSOURCE != 0 { Some(unsafe { dm.u1.s1().dmDefaultSource }) } else { None },
            Some(unsafe { dm.u1.s1().dmPaperSize }),
        )
    }

    /// Patch a DEVMODE blob in place: set the paper source and flag it.
    pub(super) fn with_source(mut bytes: Vec<u8>, source: i16) -> Result<Vec<u8>, String> {
        if bytes.len() < std::mem::size_of::<DEVMODEW>() {
            return Err("the driver returned no DEVMODE".into());
        }
        // SAFETY: the blob is a writable copy of a DEVMODEW of at least
        // struct size; two scalar fields are written.
        unsafe {
            let dm = &mut *(bytes.as_mut_ptr() as *mut DEVMODEW);
            dm.u1.s1_mut().dmDefaultSource = source;
            dm.dmFields |= DM_DEFAULTSOURCE;
        }
        Ok(bytes)
    }

    /// Let the driver validate a patched DEVMODE (DM_IN_BUFFER → fresh
    /// DM_OUT_BUFFER), so its private fields agree with the public one.
    fn validated(handle: HANDLE, printer: &str, patched: &[u8]) -> Result<Vec<u8>, String> {
        let name = wide(printer);
        let mut input: Vec<u64> = vec![0; patched.len() / 8 + 2];
        // SAFETY: the input buffer is a byte copy of a DEVMODEW with its
        // private part; DocumentProperties reads it and writes the output.
        unsafe {
            std::ptr::copy_nonoverlapping(patched.as_ptr(), input.as_mut_ptr() as *mut u8, patched.len());
            let size = DocumentPropertiesW(std::ptr::null_mut(), handle, name.as_ptr() as *mut _, std::ptr::null_mut(), std::ptr::null_mut(), 0);
            if size < 0 {
                return Err(spooler_error("DocumentProperties", std::io::Error::last_os_error()));
            }
            let mut out: Vec<u64> = vec![0; size as usize / 8 + 2];
            if DocumentPropertiesW(std::ptr::null_mut(), handle, name.as_ptr() as *mut _, out.as_mut_ptr() as *mut DEVMODEW, input.as_ptr() as *mut DEVMODEW, DM_IN_BUFFER | DM_OUT_BUFFER) < 0 {
                return Err(spooler_error("DocumentProperties", std::io::Error::last_os_error()));
            }
            Ok(copy_devmode(out.as_ptr() as *const DEVMODEW))
        }
    }

    fn write_per_user(handle: HANDLE, bytes: &[u8]) -> Result<(), String> {
        let mut buf: Vec<u64> = vec![0; bytes.len() / 8 + 2];
        // SAFETY: the buffer receives a byte copy of a DEVMODEW (aligned by
        // the u64 slots) and is passed to SetPrinter level 9 unchanged.
        unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), buf.as_mut_ptr() as *mut u8, bytes.len());
            let info = PRINTER_INFO_9W { pDevMode: buf.as_ptr() as *mut DEVMODEW };
            if SetPrinterW(handle, 9, &info as *const _ as *mut u8, 0) == 0 {
                return Err(spooler_error("SetPrinter(per-user settings)", std::io::Error::last_os_error()));
            }
        }
        Ok(())
    }

    pub fn list(printer: &str) -> Result<TrayList, String> {
        let queue = Queue::open(printer)?;
        let port = port_of(queue.0)?;
        let name = wide(printer);
        let portw = wide(&port);
        // SAFETY: DeviceCapabilities with live wide strings; the counts it
        // returns size the two buffers filled right after.
        unsafe {
            let count = DeviceCapabilitiesW(name.as_ptr(), portw.as_ptr(), DC_BINS, std::ptr::null_mut(), std::ptr::null());
            if count <= 0 {
                return Ok(TrayList::default());
            }
            let count = count as usize;
            let mut bins: Vec<WORD> = vec![0; count];
            if DeviceCapabilitiesW(name.as_ptr(), portw.as_ptr(), DC_BINS, bins.as_mut_ptr() as *mut _, std::ptr::null_mut()) <= 0 {
                return Ok(TrayList::default());
            }
            // Each name is a fixed 24-WCHAR slot, NUL-padded.
            let mut names: Vec<u16> = vec![0; 24 * count];
            if DeviceCapabilitiesW(name.as_ptr(), portw.as_ptr(), DC_BINNAMES, names.as_mut_ptr(), std::ptr::null_mut()) <= 0 {
                return Ok(TrayList::default());
            }
            let trays = bins
                .iter()
                .enumerate()
                .map(|(i, b)| DriverTray { source: *b as i16, name: from_wide(&names[i * 24..i * 24 + 24]) })
                .collect::<Vec<_>>();
            let devmode = per_user_devmode(queue.0)?.or(Some(driver_devmode(queue.0, printer)?));
            let (default_source, default_paper) = devmode.as_deref().map(sources_of).unwrap_or((None, None));
            let default_name = default_source.and_then(|s| trays.iter().find(|t| t.source == s)).map(|t| t.name.clone());
            Ok(TrayList { trays, default_source, default_name, default_paper })
        }
    }

    pub fn set_source(printer: &str, source: i16) -> Result<TraySet, String> {
        let queue = Queue::open(printer)?;
        let previous = per_user_devmode(queue.0)?;
        let base = match &previous {
            Some(bytes) => bytes.clone(),
            None => driver_devmode(queue.0, printer)?,
        };
        let patched = with_source(base, source)?;
        let validated = validated(queue.0, printer, &patched)?;
        write_per_user(queue.0, &validated)?;
        let name = list(printer)?.trays.iter().find(|t| t.source == source).map(|t| t.name.clone());
        Ok(TraySet { previous: previous.map(|b| crate::epsonprint::to_hex(&b)), source, name })
    }

    pub fn restore(printer: &str, previous: Option<&str>) -> Result<(), String> {
        let queue = Queue::open(printer)?;
        let bytes = match previous {
            Some(hex) => crate::epsonprint::from_hex(hex)?,
            // There was no per-user setting: the driver's default is what
            // applied, so write that back as the per-user one.
            None => driver_devmode(queue.0, printer)?,
        };
        write_per_user(queue.0, &bytes)
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{TrayList, TraySet};

    const NEEDS_WINDOWS: &str = "Paper trays need the Windows desktop build (WinSpool).";

    pub fn list(_printer: &str) -> Result<TrayList, String> {
        Err(NEEDS_WINDOWS.into())
    }
    pub fn set_source(_printer: &str, _source: i16) -> Result<TraySet, String> {
        Err(NEEDS_WINDOWS.into())
    }
    pub fn restore(_printer: &str, _previous: Option<&str>) -> Result<(), String> {
        Err(NEEDS_WINDOWS.into())
    }
}

/// The driver's tray list of one queue and its current default.
#[tauri::command]
pub async fn printer_trays_list(printer: String) -> Result<TrayList, String> {
    tauri::async_runtime::spawn_blocking(move || imp::list(&printer)).await.map_err(|e| e.to_string())?
}

/// Preselect a tray for the next print (per-user DEVMODE). Returns the
/// setting that was in effect, for `printer_trays_restore`.
#[tauri::command]
pub async fn printer_trays_set(printer: String, source: i16) -> Result<TraySet, String> {
    tauri::async_runtime::spawn_blocking(move || imp::set_source(&printer, source)).await.map_err(|e| e.to_string())?
}

/// Put the operator's own paper-source preference back.
#[tauri::command]
pub async fn printer_trays_restore(printer: String, previous: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::restore(&printer, previous.as_deref())).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_bins_have_names() {
        assert_eq!(standard_bin_name(1), Some("Tray 1 (upper)"));
        assert_eq!(standard_bin_name(7), Some("Auto"));
        assert_eq!(standard_bin_name(15), Some("Form source"));
        assert_eq!(standard_bin_name(256), None, "driver-specific sources are named by the driver");
        assert_eq!(standard_bin_name(12), None);
    }

    /// Live smoke test of the tray path: whatever queues this machine has
    /// come back with a well-formed list (unique sources, non-empty names)
    /// and a default that is one of them or none. Read-only.
    #[cfg(windows)]
    #[test]
    fn lists_trays_of_the_installed_queues() {
        let queues = crate::printers::enumerate().expect("EnumPrinters succeeded");
        let mut listed = 0;
        for q in &queues {
            match imp::list(&q.name) {
                Ok(list) => {
                    if !list.trays.is_empty() {
                        listed += 1;
                        eprintln!("{}: {} trays, default {:?}", q.name, list.trays.len(), list.default_name);
                        for t in &list.trays {
                            eprintln!("   {} = {}", t.source, t.name);
                        }
                        let mut sources: Vec<i16> = list.trays.iter().map(|t| t.source).collect();
                        sources.sort_unstable();
                        sources.dedup();
                        assert_eq!(sources.len(), list.trays.len(), "duplicate tray sources");
                        assert!(list.trays.iter().all(|t| !t.name.trim().is_empty()));
                        if let Some(d) = list.default_source {
                            assert!(list.trays.iter().any(|t| t.source == d), "default {d} is not a listed tray");
                        }
                    }
                }
                Err(e) => eprintln!("{}: {e}", q.name),
            }
        }
        assert!(listed > 0, "no queue reported its trays");
    }
}
