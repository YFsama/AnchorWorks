// Windows spooler queue inspection — the data behind the Printer status
// tool's "what does Windows think" card and its queue view.
//
// `printers.rs` enumerates queues and folds their state into one coarse word
// per printer (idle / offline / paper-jam …). A coarse word is enough to pick
// a printer, but not to debug one: "offline" may mean the printer is asleep,
// the USB cable is out, or somebody ticked "Use Printer Offline" in the queue
// menu — three different fixes. This module therefore returns the RAW
// `PRINTER_STATUS_*` / `PRINTER_ATTRIBUTE_*` bitmasks of one queue, plus the
// jobs sitting in it (`EnumJobs`), and lets the frontend's knowledge base
// (src/lib/printerErrors.ts) name every flag with its recommended handling.
//
// Everything here is read-only except the two explicit job-deletion
// commands, which the UI only reaches through a confirmation dialog.
//
// Non-Windows builds compile the same commands; they return a clear error so
// the UI can explain instead of failing silently.

use serde::Serialize;

/// Live spooler view of one queue — `GetPrinter` level 2. Bitmasks travel
/// raw; the frontend owns the flag tables and the recommended handling.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpoolerPrinterStatus {
    pub name: String,
    pub port: String,
    pub driver: String,
    /// Raw `PRINTER_STATUS_*` bitmask (paused, paper jam, offline, user
    /// intervention…), exactly as the spooler reports it.
    pub status: u32,
    /// Raw `PRINTER_ATTRIBUTE_*` bitmask (default, network, work-offline,
    /// bidirectional support enabled…).
    pub attributes: u32,
    /// Jobs currently sitting in this queue.
    pub job_count: u32,
    /// Pages per minute the spooler measured for recent jobs.
    pub average_ppm: u32,
}

/// One queued job — `EnumJobs` level 1.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpoolerJob {
    pub id: u32,
    pub document: String,
    pub user: String,
    pub machine: String,
    pub data_type: String,
    /// Raw `JOB_STATUS_*` bitmask.
    pub status: u32,
    /// Driver/spooler free-text status; empty on most drivers.
    pub status_text: String,
    /// 1-based position in the queue.
    pub position: u32,
    pub total_pages: u32,
    pub pages_printed: u32,
    /// Unix epoch milliseconds (JOB_INFO_1.Submitted is documented as UTC);
    /// 0 when the spooler handed back an unusable timestamp.
    pub submitted_ms: i64,
}

/// Outcome of clearing a queue: jobs deleted and deletion attempts the
/// spooler refused.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearJobsResult {
    pub cancelled: usize,
    pub failed: usize,
}

/// Unix epoch milliseconds for the wall-clock fields of a SYSTEMTIME. Pure
/// date arithmetic (Howard Hinnant's days-from-civil algorithm) so it is
/// unit-testable on every host; invalid fields yield 0.
pub fn systemtime_to_unix_ms(
    year: u16,
    month: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
    millis: u16,
) -> i64 {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return 0;
    }
    let y = i64::from(year);
    let m = i64::from(month);
    // March-based year so February (possibly a leap day) is the last month.
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400; // [0, 399]
    let mp = (m + 9) % 12; // March = 0
    let doy = (153 * mp + 2) / 5 + i64::from(day) - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    let days = era * 146_097 + doe - 719_468; // days since 1970-01-01
    let secs = days * 86_400
        + i64::from(hour) * 3600
        + i64::from(minute) * 60
        + i64::from(second);
    secs * 1000 + i64::from(millis)
}

#[cfg(windows)]
mod imp {
    use super::{ClearJobsResult, SpoolerJob, SpoolerPrinterStatus};
    use std::ffi::CStr;
    use std::ffi::CString;
    use std::os::raw::c_char;
    use winapi::shared::minwindef::DWORD;
    use winapi::um::minwinbase::SYSTEMTIME;
    use winapi::um::winnt::HANDLE;
    use winapi::um::winspool::{
        ClosePrinter, EnumJobsA, GetPrinterA, OpenPrinterA, SetJobA, JOB_CONTROL_DELETE, JOB_INFO_1A,
        PRINTER_INFO_2A,
    };

    /// Wrap a failed spooler call with the OS error and, for the handful of
    /// codes an operator can actually act on, the fix. The raw code is kept
    /// because the frontend knowledge base maps it too.
    fn spooler_error(what: &str, printer: &str, err: std::io::Error) -> String {
        let code = err.raw_os_error().unwrap_or(0);
        let hint = match code {
            5 => "access denied — the queue is restricted; try running Anchorworks as administrator",
            1722 => "the Print Spooler service is not running — start it from services.msc (Spooler)",
            1801 => "the printer name is invalid — the queue was removed or renamed since it was listed",
            3012 => "the printer was not found — refresh the printer list",
            _ => "",
        };
        if hint.is_empty() {
            format!("{what} failed for \"{printer}\" (Windows error {code}: {err})")
        } else {
            format!("{what} failed for \"{printer}\" — {hint} (Windows error {code})")
        }
    }

    /// Open a queue with default access. Every caller closes it — a small
    /// guard keeps that true on early returns.
    struct Queue(HANDLE);

    impl Queue {
        fn open(printer: &str) -> Result<Self, String> {
            Self::open_with(printer, 0)
        }

        /// Open a queue, optionally asking for specific access rights
        /// (`DesiredAccess`; 0 = the spooler's default).
        fn open_with(printer: &str, desired_access: DWORD) -> Result<Self, String> {
            use winapi::um::winspool::PRINTER_DEFAULTSA;
            let name = CString::new(printer).map_err(|_| "printer name contains a NUL byte")?;
            let mut handle: HANDLE = std::ptr::null_mut();
            // SAFETY: plain WinSpool calls with a live C string and a stack
            // PRINTER_DEFAULTS; the handle is checked before use.
            let ok = unsafe {
                if desired_access == 0 {
                    OpenPrinterA(name.as_ptr() as *mut _, &mut handle, std::ptr::null_mut())
                } else {
                    let mut defaults = PRINTER_DEFAULTSA {
                        pDataType: std::ptr::null_mut(),
                        pDevMode: std::ptr::null_mut(),
                        DesiredAccess: desired_access,
                    };
                    OpenPrinterA(name.as_ptr() as *mut _, &mut handle, &mut defaults)
                }
            };
            if ok == 0 {
                return Err(spooler_error("OpenPrinter", printer, std::io::Error::last_os_error()));
            }
            Ok(Queue(handle))
        }
    }

    impl Drop for Queue {
        fn drop(&mut self) {
            // SAFETY: the handle came from a successful OpenPrinterA.
            unsafe { ClosePrinter(self.0) };
        }
    }

    /// Borrow a spooler-owned C string out of a buffer that is still alive.
    unsafe fn cstr(p: *mut c_char) -> String {
        if p.is_null() {
            String::new()
        } else {
            CStr::from_ptr(p).to_string_lossy().into_owned()
        }
    }

    fn systemtime_ms(st: &SYSTEMTIME) -> i64 {
        super::systemtime_to_unix_ms(
            st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds,
        )
    }

    /// `GetPrinter` level 2 for one queue. The first call sizes the buffer
    /// (ERROR_INSUFFICIENT_BUFFER is the expected "success" path); the
    /// u64 slots keep it pointer-aligned for the struct read back out of it.
    pub fn printer_status(printer: &str) -> Result<SpoolerPrinterStatus, String> {
        let queue = Queue::open(printer)?;
        let handle = queue.0;
        let mut needed: DWORD = 0;
        // SAFETY: sizing call — the null buffer with cbBuf 0 is the documented
        // way to learn the size.
        unsafe {
            GetPrinterA(handle, 2, std::ptr::null_mut(), 0, &mut needed);
            if needed == 0 {
                return Err(format!("GetPrinter(\"{printer}\") returned no data"));
            }
            let mut buf: Vec<u64> = vec![0; needed as usize / 8 + 2];
            let cb = (buf.len() * 8) as DWORD;
            if GetPrinterA(handle, 2, buf.as_mut_ptr() as *mut _, cb, &mut needed) == 0 {
                return Err(spooler_error("GetPrinter", printer, std::io::Error::last_os_error()));
            }
            let info = &*(buf.as_ptr() as *const PRINTER_INFO_2A);
            Ok(SpoolerPrinterStatus {
                name: cstr(info.pPrinterName),
                port: cstr(info.pPortName),
                driver: cstr(info.pDriverName),
                status: info.Status,
                attributes: info.Attributes,
                job_count: info.cJobs,
                average_ppm: info.AveragePPM,
            })
        }
    }

    /// `EnumJobs` level 1 for the whole queue. No jobs is `Ok(vec![])`, not
    /// an error — the sizing call reports zero bytes then.
    pub fn list_jobs(printer: &str) -> Result<Vec<SpoolerJob>, String> {
        let queue = Queue::open(printer)?;
        let handle = queue.0;
        let mut needed: DWORD = 0;
        let mut returned: DWORD = 0;
        let mut buf: Vec<u64> = Vec::new();
        // SAFETY: two-call enumeration; the retry grows the buffer when a job
        // lands between the sizing and the fill.
        let filled = unsafe {
            EnumJobsA(handle, 0, u32::MAX, 1, std::ptr::null_mut(), 0, &mut needed, &mut returned);
            if needed == 0 {
                return Ok(Vec::new());
            }
            let mut attempts = 0;
            loop {
                buf.resize(needed as usize / 8 + 16, 0);
                if EnumJobsA(
                    handle,
                    0,
                    u32::MAX,
                    1,
                    buf.as_mut_ptr() as *mut _,
                    (buf.len() * 8) as DWORD,
                    &mut needed,
                    &mut returned,
                ) != 0
                {
                    break true;
                }
                attempts += 1;
                if attempts > 2 {
                    break false;
                }
            }
        };
        if !filled {
            return Err(spooler_error("EnumJobs", printer, std::io::Error::last_os_error()));
        }
        // SAFETY: the buffer holds `returned` JOB_INFO_1A records and every
        // string they point at; all of it is copied out before `buf` drops.
        Ok(unsafe {
            let jobs = buf.as_ptr() as *const JOB_INFO_1A;
            (0..returned as usize)
                .map(|i| {
                    let j = &*jobs.add(i);
                    SpoolerJob {
                        id: j.JobId,
                        document: cstr(j.pDocument),
                        user: cstr(j.pUserName),
                        machine: cstr(j.pMachineName),
                        data_type: cstr(j.pDatatype),
                        status: j.Status,
                        status_text: cstr(j.pStatus),
                        position: j.Position,
                        total_pages: j.TotalPages,
                        pages_printed: j.PagesPrinted,
                        submitted_ms: systemtime_ms(&j.Submitted),
                    }
                })
                .collect::<Vec<SpoolerJob>>()
        })
    }

    /// Delete one job (`SetJob` + `JOB_CONTROL_DELETE`).
    pub fn cancel_job(printer: &str, job_id: u32) -> Result<(), String> {
        let queue = Queue::open(printer)?;
        // SAFETY: level 0 + command is the documented "control" form of SetJob.
        let ok = unsafe { SetJobA(queue.0, job_id, 0, std::ptr::null_mut(), JOB_CONTROL_DELETE) };
        if ok == 0 {
            return Err(spooler_error(
                &format!("SetJob(delete job {job_id})"),
                printer,
                std::io::Error::last_os_error(),
            ));
        }
        Ok(())
    }

    /// Delete every job in the queue; counts what the spooler refused.
    pub fn clear_jobs(printer: &str) -> Result<ClearJobsResult, String> {
        let jobs = list_jobs(printer)?;
        let mut result = ClearJobsResult { cancelled: 0, failed: 0 };
        for job in jobs {
            match cancel_job(printer, job.id) {
                Ok(()) => result.cancelled += 1,
                Err(_) => result.failed += 1,
            }
        }
        Ok(result)
    }

    /// Resume / pause the queue (`SetPrinter` level 0 command) and/or tick
    /// or clear "Use Printer Offline" (the `WORK_OFFLINE` attribute, level
    /// 2 round-trip). The two fixes the knowledge base recommends most.
    pub fn configure(printer: &str, paused: Option<bool>, work_offline: Option<bool>) -> Result<(), String> {
        use winapi::um::winspool::{
            PRINTER_ACCESS_ADMINISTER, PRINTER_ACCESS_USE, PRINTER_ATTRIBUTE_WORK_OFFLINE,
            PRINTER_CONTROL_PAUSE, PRINTER_CONTROL_RESUME, SetPrinterA,
        };
        if paused.is_none() && work_offline.is_none() {
            return Ok(());
        }
        // Queue settings want administer rights; fall back to the default
        // open when the spooler refuses the elevated one (per-user queues
        // often allow the toggle regardless).
        let queue = Queue::open_with(printer, PRINTER_ACCESS_ADMINISTER | PRINTER_ACCESS_USE)
            .or_else(|_| Queue::open(printer))?;
        let handle = queue.0;
        // SAFETY: documented SetPrinter forms; the level-2 buffer is a
        // GetPrinter result that stays alive across the call.
        unsafe {
            if let Some(p) = paused {
                let command = if p { PRINTER_CONTROL_PAUSE } else { PRINTER_CONTROL_RESUME };
                if SetPrinterA(handle, 0, std::ptr::null_mut(), command) == 0 {
                    return Err(spooler_error(
                        if p { "SetPrinter(pause)" } else { "SetPrinter(resume)" },
                        printer,
                        std::io::Error::last_os_error(),
                    ));
                }
            }
            if let Some(offline) = work_offline {
                let mut needed: DWORD = 0;
                GetPrinterA(handle, 2, std::ptr::null_mut(), 0, &mut needed);
                if needed == 0 {
                    return Err(format!("GetPrinter(\"{printer}\") returned no data"));
                }
                let mut buf: Vec<u64> = vec![0; needed as usize / 8 + 2];
                let cb = (buf.len() * 8) as DWORD;
                if GetPrinterA(handle, 2, buf.as_mut_ptr() as *mut _, cb, &mut needed) == 0 {
                    return Err(spooler_error("GetPrinter", printer, std::io::Error::last_os_error()));
                }
                let info = &mut *(buf.as_mut_ptr() as *mut PRINTER_INFO_2A);
                if offline {
                    info.Attributes |= PRINTER_ATTRIBUTE_WORK_OFFLINE;
                } else {
                    info.Attributes &= !PRINTER_ATTRIBUTE_WORK_OFFLINE;
                }
                if SetPrinterA(handle, 2, buf.as_mut_ptr() as *mut _, 0) == 0 {
                    return Err(spooler_error("SetPrinter(attributes)", printer, std::io::Error::last_os_error()));
                }
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{ClearJobsResult, SpoolerJob, SpoolerPrinterStatus};

    const NEEDS_WINDOWS: &str =
        "Spooler queue inspection needs the Windows desktop build (WinSpool).";

    pub fn printer_status(_printer: &str) -> Result<SpoolerPrinterStatus, String> {
        Err(NEEDS_WINDOWS.into())
    }
    pub fn list_jobs(_printer: &str) -> Result<Vec<SpoolerJob>, String> {
        Err(NEEDS_WINDOWS.into())
    }
    pub fn cancel_job(_printer: &str, _job_id: u32) -> Result<(), String> {
        Err(NEEDS_WINDOWS.into())
    }
    pub fn clear_jobs(_printer: &str) -> Result<ClearJobsResult, String> {
        Err(NEEDS_WINDOWS.into())
    }
    pub fn configure(_printer: &str, _paused: Option<bool>, _work_offline: Option<bool>) -> Result<(), String> {
        Err(NEEDS_WINDOWS.into())
    }
}

/// Raw spooler status + attribute bitmaps of one queue.
#[tauri::command]
pub async fn printer_spooler_status(printer: String) -> Result<SpoolerPrinterStatus, String> {
    tauri::async_runtime::spawn_blocking(move || imp::printer_status(&printer))
        .await
        .map_err(|e| e.to_string())?
}

/// Resume / pause the queue and/or toggle "Use Printer Offline".
#[tauri::command]
pub async fn printer_spooler_configure(
    printer: String,
    paused: Option<bool>,
    work_offline: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::configure(&printer, paused, work_offline))
        .await
        .map_err(|e| e.to_string())?
}

/// Every job waiting in the queue, front of the queue first.
#[tauri::command]
pub async fn printer_spooler_jobs(printer: String) -> Result<Vec<SpoolerJob>, String> {
    tauri::async_runtime::spawn_blocking(move || imp::list_jobs(&printer))
        .await
        .map_err(|e| e.to_string())?
}

/// Delete one queued job.
#[tauri::command]
pub async fn printer_spooler_cancel_job(printer: String, job_id: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::cancel_job(&printer, job_id))
        .await
        .map_err(|e| e.to_string())?
}

/// Delete every queued job.
#[tauri::command]
pub async fn printer_spooler_clear_jobs(printer: String) -> Result<ClearJobsResult, String> {
    tauri::async_runtime::spawn_blocking(move || imp::clear_jobs(&printer))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::systemtime_to_unix_ms;

    /// The documented epoch itself, and the two civil boundaries the
    /// algorithm is built around (a leap day, and New Year crossing the
    /// March-based year back into the "previous" era).
    #[test]
    fn epoch_and_boundaries() {
        assert_eq!(systemtime_to_unix_ms(1970, 1, 1, 0, 0, 0, 0), 0);
        assert_eq!(systemtime_to_unix_ms(1970, 1, 1, 0, 0, 1, 500), 1500);
        assert_eq!(systemtime_to_unix_ms(1969, 12, 31, 23, 59, 59, 999), -1);
        assert_eq!(systemtime_to_unix_ms(2000, 2, 29, 12, 0, 0, 0), 951_825_600_000);
        assert_eq!(systemtime_to_unix_ms(2000, 3, 1, 0, 0, 0, 0), 951_868_800_000);
        assert_eq!(systemtime_to_unix_ms(2026, 11, 27, 0, 0, 0, 0), 1_795_737_600_000);
    }

    /// 1900 is NOT a leap year (divisible by 100, not by 400) while 2000 is —
    /// the classic Gregorian rule the era arithmetic must reproduce.
    #[test]
    fn gregorian_leap_rules() {
        assert_eq!(
            systemtime_to_unix_ms(1900, 2, 28, 0, 0, 0, 0),
            systemtime_to_unix_ms(1900, 3, 1, 0, 0, 0, 0) - 86_400_000,
        );
        assert_eq!(
            systemtime_to_unix_ms(2000, 2, 28, 0, 0, 0, 0),
            systemtime_to_unix_ms(2000, 3, 1, 0, 0, 0, 0) - 2 * 86_400_000,
        );
    }

    /// An unusable SYSTEMTIME (the spooler hands back zeros for jobs it
    /// never stamped) maps to 0, never to a wildly wrong date.
    #[test]
    fn invalid_fields_map_to_zero() {
        assert_eq!(systemtime_to_unix_ms(0, 0, 0, 0, 0, 0, 0), 0);
        assert_eq!(systemtime_to_unix_ms(2026, 13, 1, 0, 0, 0, 0), 0);
        assert_eq!(systemtime_to_unix_ms(2026, 2, 32, 0, 0, 0, 0), 0);
        assert_eq!(systemtime_to_unix_ms(2026, 1, 1, 24, 0, 0, 0), 0);
    }

    /// Monotonic across month ends so "elapsed since submitted" can never go
    /// backwards when a job was queued at a boundary.
    #[test]
    fn monotonic_across_month_ends() {
        let a = systemtime_to_unix_ms(2026, 12, 31, 23, 59, 59, 999);
        let b = systemtime_to_unix_ms(2027, 1, 1, 0, 0, 0, 0);
        assert_eq!(b - a, 1);
        let c = systemtime_to_unix_ms(2028, 2, 29, 0, 0, 0, 0);
        let d = systemtime_to_unix_ms(2028, 3, 1, 0, 0, 0, 0);
        assert_eq!(d - c, 86_400_000);
    }
}
