//! Opt-in `LocalSystem` Windows Service, protected binary installer, and Session-0 <-> Session-N
//! worker relay for the Windows Secure Desktop bridge.
//!
//! Security model:
//! - The service executable is copied to `%ProgramFiles%\Kettu\RemoteDesktopService\` with a
//!   protected DACL (`SYSTEM` + `Administrators` full control; `Authenticated Users` read/execute
//!   only) so unprivileged users cannot tamper with the `LocalSystem` binary.
//! - The client-facing Named Pipe (`BRIDGE_PIPE_NAME`) enforces `PIPE_REJECT_REMOTE_CLIENTS` and
//!   authenticates every connecting process via `auth::verify_pipe_client` (PID -> active console
//!   SessionId -> console TokenUser SID -> on-disk binary SHA-256 matching the service binary).
//! - Each verified client gets an ephemeral, per-connection random 256-bit `SYSTEM`-only Named
//!   Pipe (`\\.\pipe\KettuSecureWorker-<token>`) and a Session-N `SYSTEM` worker spawned via
//!   `DuplicateTokenEx` + `SetTokenInformation(TokenSessionId)` + `CreateProcessAsUserW`.

use super::auth::{self, SessionLockState};
use super::pipe_io::{self, to_wide_null, OwnedHandle};
use super::protocol::{self, PacketTag, WorkerControlMsg, HEADER_LEN};
use super::{
    BRIDGE_PIPE_NAME, PROTECTED_BINARY_NAME, PROTECTED_INSTALL_SUBDIR, SERVICE_DESCRIPTION,
    SERVICE_DISPLAY_NAME, SERVICE_NAME,
};
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::mem::size_of;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    LocalFree, BOOL, ERROR_CALL_NOT_IMPLEMENTED, ERROR_SERVICE_ALREADY_RUNNING,
    ERROR_SERVICE_DOES_NOT_EXIST, ERROR_SERVICE_MARKED_FOR_DELETE, ERROR_SERVICE_NOT_ACTIVE,
    ERROR_SUCCESS, HANDLE, HLOCAL, NO_ERROR, WAIT_OBJECT_0,
};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows::Win32::Security::{
    DuplicateTokenEx, GetSecurityDescriptorDacl, SecurityImpersonation, SetTokenInformation,
    TokenPrimary, TokenSessionId, ACL, DACL_SECURITY_INFORMATION,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, TOKEN_ACCESS_MASK,
    TOKEN_ADJUST_DEFAULT, TOKEN_ADJUST_SESSIONID, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE,
    TOKEN_QUERY,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Pipes::DisconnectNamedPipe;
use windows::Win32::System::Services::{
    ChangeServiceConfig2W, ChangeServiceConfigW, CloseServiceHandle, ControlService,
    CreateServiceW, DeleteService, OpenSCManagerW, OpenServiceW, QueryServiceStatus,
    RegisterServiceCtrlHandlerExW, SetServiceStatus, StartServiceCtrlDispatcherW, StartServiceW,
    SC_HANDLE, SC_MANAGER_ALL_ACCESS, SC_MANAGER_CONNECT, SERVICE_ACCEPT_SHUTDOWN,
    SERVICE_ACCEPT_STOP, SERVICE_ALL_ACCESS, SERVICE_AUTO_START, SERVICE_CONFIG_DESCRIPTION,
    SERVICE_CONTINUE_PENDING, SERVICE_CONTROL_INTERROGATE, SERVICE_CONTROL_SHUTDOWN,
    SERVICE_CONTROL_STOP, SERVICE_DESCRIPTIONW, SERVICE_ERROR_NORMAL, SERVICE_PAUSED,
    SERVICE_PAUSE_PENDING, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_START_PENDING,
    SERVICE_STATUS, SERVICE_STATUS_CURRENT_STATE, SERVICE_STATUS_HANDLE, SERVICE_STOP,
    SERVICE_STOPPED, SERVICE_STOP_PENDING, SERVICE_TABLE_ENTRYW, SERVICE_WIN32_OWN_PROCESS,
};
use windows::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcess, OpenProcessToken, TerminateProcess,
    WaitForSingleObject, CREATE_NO_WINDOW, PROCESS_INFORMATION, STARTUPINFOW,
};
use windows::Win32::UI::Shell::{FOLDERID_ProgramFiles, SHGetKnownFolderPath, KF_FLAG_DEFAULT};

/// Protected directory & binary DACL:
/// - Protected (`P`) to block inherited permissions
/// - `SY` (SYSTEM): Generic All (inherited by files & subdirs)
/// - `BA` (Built-in Administrators): Generic All (inherited by files & subdirs)
/// - `AU` (Authenticated Users): Generic Read + Generic Execute ONLY (no write!)
const PROTECTED_PATH_SDDL: &str = "D:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)(A;OICI;GRGX;;;AU)";

/// Client-facing Named Pipe DACL:
/// - `SY` (SYSTEM): Generic All
/// - `IU` (Interactive console users): Generic Read + Generic Write
/// - `BA` (Built-in Administrators): Generic Read + Generic Write
const CLIENT_PIPE_SDDL: &str = "D:(A;;GA;;;SY)(A;;GRGW;;;IU)(A;;GRGW;;;BA)";

/// Ephemeral worker Named Pipe DACL: `LocalSystem` ONLY.
const WORKER_PIPE_SDDL: &str = "D:(A;;GA;;;SY)";

/// Win32 `DELETE` standard access right (`0x0001_0000`) for `DeleteService`.
const SERVICE_DELETE_ACCESS: u32 = 0x0001_0000;

/// Win32 `MAXIMUM_ALLOWED` access mask (`0x0200_0000`) for `DuplicateTokenEx`.
const TOKEN_MAXIMUM_ALLOWED: TOKEN_ACCESS_MASK = TOKEN_ACCESS_MASK(0x0200_0000);

const SERVICE_STOP_TIMEOUT: Duration = Duration::from_secs(5);
const SERVICE_START_TIMEOUT: Duration = Duration::from_secs(5);
const WORKER_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const WORKER_GRACE_EXIT_MS: u32 = 500;
const SMALL_RELAY_PACKET_THRESHOLD: usize = 64 * 1024;

static SERVICE_STOP_FLAG: OnceLock<Arc<AtomicBool>> = OnceLock::new();
static SERVICE_STATUS_HANDLE_RAW: AtomicUsize = AtomicUsize::new(0);

fn global_stop_flag() -> Arc<AtomicBool> {
    Arc::clone(SERVICE_STOP_FLAG.get_or_init(|| Arc::new(AtomicBool::new(false))))
}

/// Snapshot of the opt-in Windows Secure Desktop service installation and runtime status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServiceStatusReport {
    pub service_name: String,
    pub installed: bool,
    pub running: bool,
    pub state: String,
    pub protected_binary_path: String,
    pub protected_binary_exists: bool,
    pub current_binary_matches: bool,
}

/// RAII wrapper for a Win32 `SC_HANDLE` (`CloseServiceHandle` on drop).
struct OwnedScHandle(SC_HANDLE);

impl OwnedScHandle {
    #[inline]
    fn raw(&self) -> SC_HANDLE {
        self.0
    }
}

impl Drop for OwnedScHandle {
    fn drop(&mut self) {
        if !self.0 .0.is_null() {
            unsafe {
                let _ = CloseServiceHandle(self.0);
            }
            self.0 = SC_HANDLE::default();
        }
    }
}

/// RAII guard for a `PSECURITY_DESCRIPTOR` allocated by
/// `ConvertStringSecurityDescriptorToSecurityDescriptorW` (`LocalFree` on drop).
struct OwnedSecurityDescriptor(PSECURITY_DESCRIPTOR);

impl Drop for OwnedSecurityDescriptor {
    fn drop(&mut self) {
        if !self.0 .0.is_null() {
            unsafe {
                let _ = LocalFree(HLOCAL(self.0 .0));
            }
            self.0 = PSECURITY_DESCRIPTOR::default();
        }
    }
}

/// Non-owning `Send + Sync` wrapper for passing a live kernel `HANDLE` into scoped worker threads
/// that are always joined before the owning `OwnedHandle` is dropped.
#[derive(Clone, Copy)]
struct BorrowedHandle(HANDLE);

impl BorrowedHandle {
    fn raw(self) -> HANDLE {
        self.0
    }
}

unsafe impl Send for BorrowedHandle {}
unsafe impl Sync for BorrowedHandle {}

fn protected_binary_path_from_base(program_files: &Path) -> PathBuf {
    program_files
        .join(PROTECTED_INSTALL_SUBDIR)
        .join(PROTECTED_BINARY_NAME)
}

/// Resolves `<ProgramFiles>\Kettu\RemoteDesktopService\kettu-remote-desktop.exe` using
/// `SHGetKnownFolderPath(FOLDERID_ProgramFiles)` so the trusted installation path does not depend
/// on mutable process environment variables.
pub fn protected_binary_path() -> Result<PathBuf, String> {
    struct CoTaskMemGuard(*mut c_void);
    impl Drop for CoTaskMemGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CoTaskMemFree(Some(self.0));
                }
            }
        }
    }

    let raw = unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramFiles, KF_FLAG_DEFAULT, None) }
        .map_err(|e| format!("SHGetKnownFolderPath(FOLDERID_ProgramFiles) failed: {e}"))?;
    let _guard = CoTaskMemGuard(raw.0.cast::<c_void>());
    let base = unsafe { raw.to_string() }
        .map_err(|e| format!("FOLDERID_ProgramFiles returned invalid UTF-16: {e}"))?;
    if base.is_empty() {
        return Err("FOLDERID_ProgramFiles returned an empty path".into());
    }
    Ok(protected_binary_path_from_base(Path::new(&base)))
}

/// Enforces the service-side lock-screen security boundary: the privileged bridge may ONLY be
/// established while WTS positively confirms the console session is locked, preventing silent
/// UAC bypass on unlocked `Winlogon` prompts.
fn check_bridge_lock_gate(lock_state: SessionLockState) -> Result<(), &'static str> {
    match lock_state {
        SessionLockState::Locked => Ok(()),
        SessionLockState::Unlocked => {
            Err("secure-desktop bridge is only permitted while the console session is locked")
        }
        SessionLockState::Unknown => Err(
            "secure-desktop bridge denied because console session lock state could not be verified",
        ),
    }
}

/// Formats the quoted SCM service binary command line (`"<path>" --secure-desktop-service`).
pub(crate) fn format_service_command_line(binary_path: &Path) -> String {
    format!("\"{}\" --secure-desktop-service", binary_path.display())
}

/// Formats the quoted Session-N worker command line
/// (`"<path>" --secure-desktop-worker --pipe <pipe_name>`).
pub(crate) fn format_worker_command_line(binary_path: &Path, worker_pipe_name: &str) -> String {
    format!(
        "\"{}\" --secure-desktop-worker --pipe {}",
        binary_path.display(),
        worker_pipe_name
    )
}

fn service_state_name(state: SERVICE_STATUS_CURRENT_STATE) -> String {
    match state {
        SERVICE_STOPPED => "stopped".into(),
        SERVICE_START_PENDING => "start_pending".into(),
        SERVICE_STOP_PENDING => "stop_pending".into(),
        SERVICE_RUNNING => "running".into(),
        SERVICE_CONTINUE_PENDING => "continue_pending".into(),
        SERVICE_PAUSE_PENDING => "pause_pending".into(),
        SERVICE_PAUSED => "paused".into(),
        other => format!("unknown({})", other.0),
    }
}

/// Applies the protected `LocalSystem`/`Administrators`-writable, `Authenticated Users`-read/exec
/// DACL to `path` (file or directory) with inheritance blocked.
fn harden_path_acl(path: &Path) -> Result<(), String> {
    let sddl_w = to_wide_null(PROTECTED_PATH_SDDL);
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            PCWSTR(sddl_w.as_ptr()),
            SDDL_REVISION_1,
            &mut sd,
            None,
        )
    }
    .map_err(|e| format!("ConvertStringSecurityDescriptorToSecurityDescriptorW failed: {e}"))?;
    let sd_guard = OwnedSecurityDescriptor(sd);

    let mut dacl_present = BOOL(0);
    let mut dacl_ptr: *mut ACL = std::ptr::null_mut();
    let mut dacl_defaulted = BOOL(0);
    unsafe {
        GetSecurityDescriptorDacl(
            sd_guard.0,
            &mut dacl_present,
            &mut dacl_ptr,
            &mut dacl_defaulted,
        )
    }
    .map_err(|e| format!("GetSecurityDescriptorDacl failed: {e}"))?;

    if !dacl_present.as_bool() || dacl_ptr.is_null() {
        return Err("parsed SDDL did not contain a valid DACL".into());
    }

    let path_str = path.to_string_lossy();
    let path_w = to_wide_null(&path_str);
    let err = unsafe {
        SetNamedSecurityInfoW(
            PCWSTR(path_w.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            PSID::default(),
            PSID::default(),
            Some(dacl_ptr as *const ACL),
            None,
        )
    };
    drop(sd_guard);

    if err != ERROR_SUCCESS {
        let win_err = windows::core::Error::from_hresult(err.to_hresult());
        return Err(format!(
            "SetNamedSecurityInfoW({}) failed: {win_err}",
            path.display()
        ));
    }
    Ok(())
}

fn paths_refer_to_same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca
            .to_string_lossy()
            .eq_ignore_ascii_case(&cb.to_string_lossy()),
        _ => a
            .to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy()),
    }
}

fn stop_service_and_wait(service: SC_HANDLE, timeout: Duration) -> Result<(), String> {
    let mut status = SERVICE_STATUS::default();
    if unsafe { QueryServiceStatus(service, &mut status) }.is_ok()
        && status.dwCurrentState == SERVICE_STOPPED
    {
        return Ok(());
    }

    match unsafe { ControlService(service, SERVICE_CONTROL_STOP, &mut status) } {
        Ok(()) => {}
        Err(err) if err.code() == ERROR_SERVICE_NOT_ACTIVE.to_hresult() => return Ok(()),
        Err(err) => return Err(format!("ControlService(STOP) failed: {err}")),
    }

    let deadline = Instant::now() + timeout;
    loop {
        if status.dwCurrentState == SERVICE_STOPPED {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "timed out after {}s waiting for service {SERVICE_NAME} to stop (last state: {})",
                timeout.as_secs(),
                service_state_name(status.dwCurrentState)
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
        unsafe { QueryServiceStatus(service, &mut status) }
            .map_err(|e| format!("QueryServiceStatus while stopping failed: {e}"))?;
    }
}

fn wait_for_service_running(service: SC_HANDLE, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    let mut status = SERVICE_STATUS::default();
    loop {
        unsafe { QueryServiceStatus(service, &mut status) }
            .map_err(|e| format!("QueryServiceStatus while starting failed: {e}"))?;
        if status.dwCurrentState == SERVICE_RUNNING {
            return Ok(());
        }
        if status.dwCurrentState == SERVICE_STOPPED {
            return Err(format!(
                "service {SERVICE_NAME} stopped during startup (win32_exit_code={})",
                status.dwWin32ExitCode
            ));
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "timed out after {}s waiting for service {SERVICE_NAME} to reach running state (last state: {})",
                timeout.as_secs(),
                service_state_name(status.dwCurrentState)
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Copies the current binary into the ACL-hardened `%ProgramFiles%` install directory, registers
/// (or updates) the `LocalSystem` Windows service `KettuRemoteDesktopBridge`, and starts it.
pub fn install_service() -> Result<String, String> {
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("failed to resolve current executable path: {e}"))?;
    let target_path = protected_binary_path()?;
    let target_dir = target_path.parent().ok_or_else(|| {
        format!(
            "protected binary path has no parent: {}",
            target_path.display()
        )
    })?;

    // Open SCM upfront so non-elevated invocations fail fast with a clear access error.
    let scm = OwnedScHandle(
        unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_ALL_ACCESS) }.map_err(
            |e| {
                format!(
                    "OpenSCManagerW failed (administrator elevation is required to install): {e}"
                )
            },
        )?,
    );

    let service_name_w = to_wide_null(SERVICE_NAME);
    let existing_service = match unsafe {
        OpenServiceW(
            scm.raw(),
            PCWSTR(service_name_w.as_ptr()),
            SERVICE_ALL_ACCESS,
        )
    } {
        Ok(h) => Some(OwnedScHandle(h)),
        Err(err) if err.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult() => None,
        Err(err) => return Err(format!("OpenServiceW({SERVICE_NAME}) failed: {err}")),
    };

    // Stop any running instance before overwriting the protected executable on disk.
    if let Some(ref svc) = existing_service {
        stop_service_and_wait(svc.raw(), SERVICE_STOP_TIMEOUT)?;
    }

    std::fs::create_dir_all(target_dir).map_err(|e| {
        format!(
            "failed to create protected service directory {}: {e}",
            target_dir.display()
        )
    })?;
    harden_path_acl(target_dir)?;

    if !paths_refer_to_same_file(&current_exe, &target_path) {
        // Brief retry loop in case SCM just stopped the old process and the image handle is
        // still being released by the kernel.
        let copy_deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match std::fs::copy(&current_exe, &target_path) {
                Ok(_) => break,
                Err(err) if Instant::now() < copy_deadline => {
                    let _ = err;
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(err) => {
                    return Err(format!(
                        "failed to copy {} to {}: {err}",
                        current_exe.display(),
                        target_path.display()
                    ));
                }
            }
        }
    }
    harden_path_acl(&target_path)?;

    let display_name_w = to_wide_null(SERVICE_DISPLAY_NAME);
    let cmd_line = format_service_command_line(&target_path);
    let cmd_line_w = to_wide_null(&cmd_line);
    let local_system_w = to_wide_null("LocalSystem");

    let service = if let Some(svc) = existing_service {
        unsafe {
            ChangeServiceConfigW(
                svc.raw(),
                SERVICE_WIN32_OWN_PROCESS,
                SERVICE_AUTO_START,
                SERVICE_ERROR_NORMAL,
                PCWSTR(cmd_line_w.as_ptr()),
                PCWSTR::null(),
                None,
                PCWSTR::null(),
                PCWSTR(local_system_w.as_ptr()),
                PCWSTR::null(),
                PCWSTR(display_name_w.as_ptr()),
            )
        }
        .map_err(|e| format!("ChangeServiceConfigW({SERVICE_NAME}) failed: {e}"))?;
        svc
    } else {
        OwnedScHandle(
            unsafe {
                CreateServiceW(
                    scm.raw(),
                    PCWSTR(service_name_w.as_ptr()),
                    PCWSTR(display_name_w.as_ptr()),
                    SERVICE_ALL_ACCESS,
                    SERVICE_WIN32_OWN_PROCESS,
                    SERVICE_AUTO_START,
                    SERVICE_ERROR_NORMAL,
                    PCWSTR(cmd_line_w.as_ptr()),
                    PCWSTR::null(),
                    None,
                    PCWSTR::null(),
                    PCWSTR::null(), // LocalSystem
                    PCWSTR::null(),
                )
            }
            .map_err(|e| format!("CreateServiceW({SERVICE_NAME}) failed: {e}"))?,
        )
    };

    let mut desc_w = to_wide_null(SERVICE_DESCRIPTION);
    let desc = SERVICE_DESCRIPTIONW {
        lpDescription: PWSTR(desc_w.as_mut_ptr()),
    };
    unsafe {
        ChangeServiceConfig2W(
            service.raw(),
            SERVICE_CONFIG_DESCRIPTION,
            Some((&desc as *const SERVICE_DESCRIPTIONW).cast()),
        )
    }
    .map_err(|e| format!("ChangeServiceConfig2W(DESCRIPTION) failed: {e}"))?;

    match unsafe { StartServiceW(service.raw(), None) } {
        Ok(()) => {}
        Err(err) if err.code() == ERROR_SERVICE_ALREADY_RUNNING.to_hresult() => {}
        Err(err) => return Err(format!("StartServiceW({SERVICE_NAME}) failed: {err}")),
    }

    wait_for_service_running(service.raw(), SERVICE_START_TIMEOUT)?;

    Ok(format!(
        "Installed and started Windows service {SERVICE_NAME} at {}",
        target_path.display()
    ))
}

/// Stops and removes `KettuRemoteDesktopBridge`, then deletes the protected executable and its
/// parent directory if empty.
pub fn uninstall_service() -> Result<String, String> {
    let scm = OwnedScHandle(
        unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) }.map_err(
            |e| {
                format!(
                    "OpenSCManagerW failed (administrator elevation is required to uninstall): {e}"
                )
            },
        )?,
    );

    let service_name_w = to_wide_null(SERVICE_NAME);
    let existed = match unsafe {
        OpenServiceW(
            scm.raw(),
            PCWSTR(service_name_w.as_ptr()),
            SERVICE_STOP | SERVICE_QUERY_STATUS | SERVICE_DELETE_ACCESS,
        )
    } {
        Ok(h) => {
            let service = OwnedScHandle(h);
            stop_service_and_wait(service.raw(), SERVICE_STOP_TIMEOUT)?;
            match unsafe { DeleteService(service.raw()) } {
                Ok(()) => {}
                Err(err) if err.code() == ERROR_SERVICE_MARKED_FOR_DELETE.to_hresult() => {}
                Err(err) => return Err(format!("DeleteService({SERVICE_NAME}) failed: {err}")),
            }
            true
        }
        Err(err) if err.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult() => false,
        Err(err) => return Err(format!("OpenServiceW({SERVICE_NAME}) failed: {err}")),
    };
    drop(scm);

    let target_path = protected_binary_path()?;
    if target_path.exists() {
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match std::fs::remove_file(&target_path) {
                Ok(()) => break,
                Err(err) if Instant::now() < deadline => {
                    let _ = err;
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(err) => {
                    return Err(format!(
                        "failed to remove protected binary {}: {err}",
                        target_path.display()
                    ));
                }
            }
        }
    }

    if let Some(parent) = target_path.parent() {
        // Only succeeds if the directory is now empty; ignore non-empty / not-found errors.
        let _ = std::fs::remove_dir(parent);
    }

    if existed {
        Ok(format!(
            "Stopped and removed Windows service {SERVICE_NAME} and cleaned up {}",
            target_path.display()
        ))
    } else {
        Ok(format!(
            "Windows service {SERVICE_NAME} was not installed; cleaned up {}",
            target_path.display()
        ))
    }
}

/// Performs a read-only SCM status query and checks whether the protected binary exists and
/// matches the currently running executable's SHA-256 digest.
pub fn query_service_status() -> ServiceStatusReport {
    let protected_path = protected_binary_path().ok();
    let protected_binary_path_str = protected_path
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let protected_binary_exists = protected_path.as_ref().is_some_and(|p| p.is_file());

    let current_binary_matches = if let Some(ref protected) = protected_path {
        if protected_binary_exists {
            match (
                std::env::current_exe()
                    .ok()
                    .and_then(|p| auth::sha256_file(&p).ok()),
                auth::sha256_file(protected).ok(),
            ) {
                (Some(cur), Some(prot)) => auth::constant_time_eq_32(&cur, &prot),
                _ => false,
            }
        } else {
            false
        }
    } else {
        false
    };

    let mut installed = false;
    let mut running = false;
    let state = match unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) }
    {
        Ok(scm_raw) => {
            let scm = OwnedScHandle(scm_raw);
            let service_name_w = to_wide_null(SERVICE_NAME);
            match unsafe {
                OpenServiceW(
                    scm.raw(),
                    PCWSTR(service_name_w.as_ptr()),
                    SERVICE_QUERY_STATUS,
                )
            } {
                Ok(svc_raw) => {
                    let svc = OwnedScHandle(svc_raw);
                    installed = true;
                    let mut status = SERVICE_STATUS::default();
                    match unsafe { QueryServiceStatus(svc.raw(), &mut status) } {
                        Ok(()) => {
                            running = status.dwCurrentState == SERVICE_RUNNING;
                            service_state_name(status.dwCurrentState)
                        }
                        Err(err) => format!("error: {err}"),
                    }
                }
                Err(err) if err.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult() => {
                    "not_installed".into()
                }
                Err(err) => format!("error: {err}"),
            }
        }
        Err(err) => format!("error: {err}"),
    };

    ServiceStatusReport {
        service_name: SERVICE_NAME.into(),
        installed,
        running,
        state,
        protected_binary_path: protected_binary_path_str,
        protected_binary_exists,
        current_binary_matches,
    }
}

/// Entrypoint for `--secure-desktop-service`. Verifies the process is running as `LocalSystem`
/// and hands control to the Windows Service Control Manager dispatcher.
pub fn run_service_dispatcher() -> Result<(), String> {
    if !auth::is_current_process_system() {
        return Err(
            "secure-desktop service must run under NT AUTHORITY\\SYSTEM (LocalSystem); \
             install and start it via --install-secure-desktop-service"
                .into(),
        );
    }

    global_stop_flag().store(false, Ordering::Release);

    let mut name_w = to_wide_null(SERVICE_NAME);
    let table = [
        SERVICE_TABLE_ENTRYW {
            lpServiceName: PWSTR(name_w.as_mut_ptr()),
            lpServiceProc: Some(service_main),
        },
        SERVICE_TABLE_ENTRYW::default(),
    ];

    unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) }
        .map_err(|e| format!("StartServiceCtrlDispatcherW failed: {e}"))
}

fn report_service_status(
    status_handle: SERVICE_STATUS_HANDLE,
    state: SERVICE_STATUS_CURRENT_STATE,
    controls_accepted: u32,
    win32_exit_code: u32,
    check_point: u32,
    wait_hint: u32,
) {
    if status_handle.0.is_null() {
        return;
    }
    let status = SERVICE_STATUS {
        dwServiceType: SERVICE_WIN32_OWN_PROCESS,
        dwCurrentState: state,
        dwControlsAccepted: controls_accepted,
        dwWin32ExitCode: win32_exit_code,
        dwServiceSpecificExitCode: 0,
        dwCheckPoint: check_point,
        dwWaitHint: wait_hint,
    };
    unsafe {
        let _ = SetServiceStatus(status_handle, &status);
    }
}

unsafe extern "system" fn service_ctrl_handler(
    control: u32,
    _event_type: u32,
    _event_data: *mut c_void,
    _context: *mut c_void,
) -> u32 {
    match control {
        SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => {
            global_stop_flag().store(true, Ordering::Release);
            let raw = SERVICE_STATUS_HANDLE_RAW.load(Ordering::Acquire);
            if raw != 0 {
                report_service_status(
                    SERVICE_STATUS_HANDLE(raw as *mut c_void),
                    SERVICE_STOP_PENDING,
                    0,
                    0,
                    1,
                    5_000,
                );
            }
            NO_ERROR.0
        }
        SERVICE_CONTROL_INTERROGATE => NO_ERROR.0,
        _ => ERROR_CALL_NOT_IMPLEMENTED.0,
    }
}

unsafe extern "system" fn service_main(_argc: u32, _argv: *mut PWSTR) {
    let name_w = to_wide_null(SERVICE_NAME);
    let status_handle = match RegisterServiceCtrlHandlerExW(
        PCWSTR(name_w.as_ptr()),
        Some(service_ctrl_handler),
        None,
    ) {
        Ok(h) => h,
        Err(err) => {
            eprintln!("[kettu-remote-desktop-service] RegisterServiceCtrlHandlerExW failed: {err}");
            return;
        }
    };

    SERVICE_STATUS_HANDLE_RAW.store(status_handle.0 as usize, Ordering::Release);
    report_service_status(status_handle, SERVICE_START_PENDING, 0, 0, 1, 3_000);

    let stop = global_stop_flag();
    let result = service_run_loop(status_handle, stop);

    SERVICE_STATUS_HANDLE_RAW.store(0, Ordering::Release);
    let exit_code = match result {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("[kettu-remote-desktop-service] fatal error: {err}");
            1
        }
    };
    report_service_status(status_handle, SERVICE_STOPPED, 0, exit_code, 0, 0);
}

fn service_run_loop(
    status_handle: SERVICE_STATUS_HANDLE,
    stop: Arc<AtomicBool>,
) -> Result<(), String> {
    let service_exe_path = std::env::current_exe()
        .map_err(|e| format!("failed to resolve service executable path: {e}"))?;
    let service_sha256 = auth::sha256_file(&service_exe_path)?;

    let client_pipe =
        pipe_io::create_overlapped_pipe_server(BRIDGE_PIPE_NAME, CLIENT_PIPE_SDDL, 1, true)?;

    report_service_status(
        status_handle,
        SERVICE_RUNNING,
        SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN,
        0,
        0,
        0,
    );

    while !stop.load(Ordering::Acquire) {
        let connected = match pipe_io::connect_pipe_server(client_pipe.raw(), &stop) {
            Ok(true) => true,
            Ok(false) => break,
            Err(err) => {
                eprintln!("[kettu-remote-desktop-service] connect_pipe_server error: {err}");
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
        };

        if !connected || stop.load(Ordering::Acquire) {
            break;
        }

        handle_client_connection(client_pipe.raw(), &service_exe_path, &service_sha256, &stop);

        unsafe {
            let _ = DisconnectNamedPipe(client_pipe.raw());
        }
    }

    Ok(())
}

fn send_client_error(client_pipe: HANDLE, message: String) {
    if let Ok(bytes) = protocol::encode_worker_control(&WorkerControlMsg::Error { message }) {
        if pipe_io::write_packet(client_pipe, &bytes).is_ok() {
            // Brief bounded pause so a cooperative client can read the error packet before
            // DisconnectNamedPipe flushes the pipe instance, without risking a DoS hang from
            // a non-reading client (unlike unbounded FlushFileBuffers).
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

fn handle_client_connection(
    client_pipe: HANDLE,
    service_exe_path: &Path,
    service_sha256: &[u8; 32],
    stop: &Arc<AtomicBool>,
) {
    let client = match auth::verify_pipe_client(client_pipe, service_sha256) {
        Ok(verified) => verified,
        Err(reason) => {
            eprintln!("[kettu-remote-desktop-service] rejected pipe client: {reason}");
            send_client_error(client_pipe, format!("client verification failed: {reason}"));
            return;
        }
    };

    let lock_state = auth::query_session_lock_state(client.session_id);
    if let Err(reason) = check_bridge_lock_gate(lock_state) {
        eprintln!(
            "[kettu-remote-desktop-service] rejected bridge for session {} ({lock_state:?}): {reason}",
            client.session_id
        );
        send_client_error(client_pipe, reason.into());
        return;
    }

    let token = match auth::random_hex_token_256bit() {
        Ok(t) => t,
        Err(err) => {
            eprintln!("[kettu-remote-desktop-service] failed to generate worker token: {err}");
            send_client_error(
                client_pipe,
                format!("failed to generate worker pipe token: {err}"),
            );
            return;
        }
    };
    let worker_pipe_name = format!(r"\\.\pipe\KettuSecureWorker-{token}");

    let worker_pipe = match pipe_io::create_overlapped_pipe_server(
        &worker_pipe_name,
        WORKER_PIPE_SDDL,
        1,
        true,
    ) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("[kettu-remote-desktop-service] create worker pipe failed: {err}");
            send_client_error(client_pipe, format!("failed to create worker pipe: {err}"));
            return;
        }
    };

    let worker_process =
        match spawn_session_worker(service_exe_path, client.session_id, &worker_pipe_name) {
            Ok(proc_handle) => proc_handle,
            Err(err) => {
                eprintln!(
                    "[kettu-remote-desktop-service] spawn_session_worker(session={}) failed: {err}",
                    client.session_id
                );
                send_client_error(
                    client_pipe,
                    format!("failed to launch session worker: {err}"),
                );
                return;
            }
        };

    // Wait up to 5s for the Session-N worker to connect to its private SYSTEM-only pipe.
    let connect_done = Arc::new(AtomicBool::new(false));
    let connect_stop = Arc::new(AtomicBool::new(false));
    let watchdog = {
        let connect_done = Arc::clone(&connect_done);
        let connect_stop = Arc::clone(&connect_stop);
        let service_stop = Arc::clone(stop);
        let worker_pipe_h = BorrowedHandle(worker_pipe.raw());
        let worker_proc_h = BorrowedHandle(worker_process.raw());
        std::thread::spawn(move || {
            let deadline = Instant::now() + WORKER_CONNECT_TIMEOUT;
            while !connect_done.load(Ordering::Acquire) {
                let proc_exited =
                    unsafe { WaitForSingleObject(worker_proc_h.raw(), 0) } == WAIT_OBJECT_0;
                if service_stop.load(Ordering::Acquire) || proc_exited || Instant::now() >= deadline
                {
                    connect_stop.store(true, Ordering::Release);
                    pipe_io::cancel_handle_io(worker_pipe_h.raw());
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        })
    };

    let connect_res = pipe_io::connect_pipe_server(worker_pipe.raw(), &connect_stop);
    connect_done.store(true, Ordering::Release);
    let _ = watchdog.join();

    match connect_res {
        Ok(true) => {}
        Ok(false) => {
            eprintln!(
                "[kettu-remote-desktop-service] worker for session {} failed to connect within {}s",
                client.session_id,
                WORKER_CONNECT_TIMEOUT.as_secs()
            );
            drop(worker_pipe);
            terminate_worker_after_grace(&worker_process);
            if !stop.load(Ordering::Acquire) {
                send_client_error(
                    client_pipe,
                    "secure-desktop worker timed out or exited before connecting".into(),
                );
            }
            return;
        }
        Err(err) => {
            eprintln!("[kettu-remote-desktop-service] worker connect_pipe_server error: {err}");
            drop(worker_pipe);
            terminate_worker_after_grace(&worker_process);
            send_client_error(client_pipe, format!("worker pipe accept failed: {err}"));
            return;
        }
    }

    relay_bidirectional(client_pipe, worker_pipe.raw(), stop);

    // Close the worker pipe before waiting so the worker immediately observes EOF and exits
    // cleanly if it is still running.
    unsafe {
        let _ = DisconnectNamedPipe(worker_pipe.raw());
    }
    drop(worker_pipe);

    terminate_worker_after_grace(&worker_process);
}

fn spawn_session_worker(
    service_exe_path: &Path,
    session_id: u32,
    worker_pipe_name: &str,
) -> Result<OwnedHandle, String> {
    let mut proc_token_raw = HANDLE::default();
    let desired = TOKEN_DUPLICATE
        | TOKEN_QUERY
        | TOKEN_ASSIGN_PRIMARY
        | TOKEN_ADJUST_SESSIONID
        | TOKEN_ADJUST_DEFAULT;
    unsafe { OpenProcessToken(GetCurrentProcess(), desired, &mut proc_token_raw) }
        .map_err(|e| format!("OpenProcessToken(current) failed: {e}"))?;
    let proc_token = OwnedHandle(proc_token_raw);

    let mut dup_token_raw = HANDLE::default();
    unsafe {
        DuplicateTokenEx(
            proc_token.raw(),
            TOKEN_MAXIMUM_ALLOWED,
            None,
            SecurityImpersonation,
            TokenPrimary,
            &mut dup_token_raw,
        )
    }
    .map_err(|e| format!("DuplicateTokenEx failed: {e}"))?;
    let dup_token = OwnedHandle(dup_token_raw);

    unsafe {
        SetTokenInformation(
            dup_token.raw(),
            TokenSessionId,
            (&session_id as *const u32).cast(),
            size_of::<u32>() as u32,
        )
    }
    .map_err(|e| format!("SetTokenInformation(TokenSessionId={session_id}) failed: {e}"))?;

    let exe_str = service_exe_path.to_string_lossy();
    let exe_w = to_wide_null(&exe_str);
    let mut cmd_w = to_wide_null(&format_worker_command_line(
        service_exe_path,
        worker_pipe_name,
    ));
    let mut desktop_w = to_wide_null(r"winsta0\default");

    let mut startup_info = STARTUPINFOW::default();
    startup_info.cb = size_of::<STARTUPINFOW>() as u32;
    startup_info.lpDesktop = PWSTR(desktop_w.as_mut_ptr());

    let mut proc_info = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessAsUserW(
            dup_token.raw(),
            PCWSTR(exe_w.as_ptr()),
            PWSTR(cmd_w.as_mut_ptr()),
            None,
            None,
            false,
            CREATE_NO_WINDOW,
            None,
            PCWSTR::null(),
            &startup_info,
            &mut proc_info,
        )
    }
    .map_err(|e| format!("CreateProcessAsUserW(session={session_id}) failed: {e}"))?;

    let _worker_thread = OwnedHandle(proc_info.hThread);
    Ok(OwnedHandle(proc_info.hProcess))
}

fn forward_packet(dst: HANDLE, tag: PacketTag, payload: &[u8]) -> Result<(), String> {
    let header = protocol::encode_header(tag, payload.len())?;
    if payload.len() <= SMALL_RELAY_PACKET_THRESHOLD {
        let mut framed = Vec::with_capacity(HEADER_LEN + payload.len());
        framed.extend_from_slice(&header);
        framed.extend_from_slice(payload);
        pipe_io::write_packet(dst, &framed)
    } else {
        pipe_io::write_packet(dst, &header)?;
        pipe_io::write_packet(dst, payload)
    }
}

fn relay_bidirectional(client_pipe: HANDLE, worker_pipe: HANDLE, service_stop: &Arc<AtomicBool>) {
    let relay_done = Arc::new(AtomicBool::new(false));
    let c2w_exited = Arc::new(AtomicBool::new(false));
    let w2c_exited = Arc::new(AtomicBool::new(false));

    let client_h = BorrowedHandle(client_pipe);
    let worker_h = BorrowedHandle(worker_pipe);

    let c2w = {
        let relay_done = Arc::clone(&relay_done);
        let service_stop = Arc::clone(service_stop);
        let c2w_exited = Arc::clone(&c2w_exited);
        std::thread::spawn(move || {
            while !relay_done.load(Ordering::Acquire) && !service_stop.load(Ordering::Acquire) {
                let (tag, payload) = match pipe_io::read_packet(client_h.raw()) {
                    Ok(pkt) => pkt,
                    Err(_) => break,
                };
                if forward_packet(worker_h.raw(), tag, &payload).is_err() {
                    break;
                }
            }
            relay_done.store(true, Ordering::Release);
            pipe_io::cancel_handle_io(client_h.raw());
            pipe_io::cancel_handle_io(worker_h.raw());
            c2w_exited.store(true, Ordering::Release);
        })
    };

    let w2c = {
        let relay_done = Arc::clone(&relay_done);
        let service_stop = Arc::clone(service_stop);
        let w2c_exited = Arc::clone(&w2c_exited);
        std::thread::spawn(move || {
            while !relay_done.load(Ordering::Acquire) && !service_stop.load(Ordering::Acquire) {
                let (tag, payload) = match pipe_io::read_packet(worker_h.raw()) {
                    Ok(pkt) => pkt,
                    Err(_) => break,
                };
                if forward_packet(client_h.raw(), tag, &payload).is_err() {
                    break;
                }
            }
            relay_done.store(true, Ordering::Release);
            pipe_io::cancel_handle_io(client_h.raw());
            pipe_io::cancel_handle_io(worker_h.raw());
            w2c_exited.store(true, Ordering::Release);
        })
    };

    // Watch for service stop or peer exit, re-issuing CancelIoEx until both relay threads leave
    // any blocking overlapped I/O so there is never a CancelIoEx-before-ReadFile race.
    while !(c2w_exited.load(Ordering::Acquire) && w2c_exited.load(Ordering::Acquire)) {
        if relay_done.load(Ordering::Acquire) || service_stop.load(Ordering::Acquire) {
            relay_done.store(true, Ordering::Release);
            pipe_io::cancel_handle_io(client_pipe);
            pipe_io::cancel_handle_io(worker_pipe);
        }
        std::thread::sleep(Duration::from_millis(25));
    }

    let _ = c2w.join();
    let _ = w2c.join();
}

fn terminate_worker_after_grace(worker_process: &OwnedHandle) {
    let wait = unsafe { WaitForSingleObject(worker_process.raw(), WORKER_GRACE_EXIT_MS) };
    if wait != WAIT_OBJECT_0 {
        unsafe {
            let _ = TerminateProcess(worker_process.raw(), 1);
            let _ = WaitForSingleObject(worker_process.raw(), 1_000);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protected_binary_path_resolves_via_known_folder() {
        let custom = protected_binary_path_from_base(Path::new(r"D:\Program Files"));
        assert_eq!(
            custom,
            PathBuf::from(r"D:\Program Files\Kettu\RemoteDesktopService\kettu-remote-desktop.exe")
        );

        let live = protected_binary_path().expect("protected_binary_path");
        assert!(live.is_absolute());
        assert!(live.ends_with(Path::new(PROTECTED_INSTALL_SUBDIR).join(PROTECTED_BINARY_NAME)));
    }

    #[test]
    fn bridge_lock_gate_permits_only_confirmed_locked_session() {
        assert!(check_bridge_lock_gate(SessionLockState::Locked).is_ok());
        assert!(check_bridge_lock_gate(SessionLockState::Unlocked).is_err());
        assert!(check_bridge_lock_gate(SessionLockState::Unknown).is_err());
    }

    #[test]
    fn format_service_command_line_quotes_paths_with_spaces() {
        let spaced =
            Path::new(r"C:\Program Files\Kettu\RemoteDesktopService\kettu-remote-desktop.exe");
        assert_eq!(
            format_service_command_line(spaced),
            r#""C:\Program Files\Kettu\RemoteDesktopService\kettu-remote-desktop.exe" --secure-desktop-service"#
        );

        let compact = Path::new(r"C:\Tools\kettu-remote-desktop.exe");
        assert_eq!(
            format_service_command_line(compact),
            r#""C:\Tools\kettu-remote-desktop.exe" --secure-desktop-service"#
        );
    }

    #[test]
    fn format_worker_command_line_quotes_path_and_passes_pipe() {
        let spaced =
            Path::new(r"C:\Program Files\Kettu\RemoteDesktopService\kettu-remote-desktop.exe");
        let pipe = r"\\.\pipe\KettuSecureWorker-0123456789abcdef";
        assert_eq!(
            format_worker_command_line(spaced, pipe),
            r#""C:\Program Files\Kettu\RemoteDesktopService\kettu-remote-desktop.exe" --secure-desktop-worker --pipe \\.\pipe\KettuSecureWorker-0123456789abcdef"#
        );
    }

    #[test]
    fn service_status_report_json_serialization_round_trip() {
        let report = ServiceStatusReport {
            service_name: SERVICE_NAME.into(),
            installed: true,
            running: true,
            state: "running".into(),
            protected_binary_path:
                r"C:\Program Files\Kettu\RemoteDesktopService\kettu-remote-desktop.exe".into(),
            protected_binary_exists: true,
            current_binary_matches: false,
        };

        let json = serde_json::to_string(&report).expect("serialize ServiceStatusReport");
        let value: serde_json::Value = serde_json::from_str(&json).expect("parse JSON value");
        assert_eq!(value["service_name"], SERVICE_NAME);
        assert_eq!(value["installed"], true);
        assert_eq!(value["running"], true);
        assert_eq!(value["state"], "running");
        assert_eq!(
            value["protected_binary_path"],
            r"C:\Program Files\Kettu\RemoteDesktopService\kettu-remote-desktop.exe"
        );
        assert_eq!(value["protected_binary_exists"], true);
        assert_eq!(value["current_binary_matches"], false);

        let decoded: ServiceStatusReport =
            serde_json::from_str(&json).expect("deserialize ServiceStatusReport");
        assert_eq!(decoded, report);
    }

    #[test]
    fn service_state_name_covers_known_and_unknown_states() {
        assert_eq!(service_state_name(SERVICE_STOPPED), "stopped");
        assert_eq!(service_state_name(SERVICE_START_PENDING), "start_pending");
        assert_eq!(service_state_name(SERVICE_STOP_PENDING), "stop_pending");
        assert_eq!(service_state_name(SERVICE_RUNNING), "running");
        assert_eq!(
            service_state_name(SERVICE_CONTINUE_PENDING),
            "continue_pending"
        );
        assert_eq!(service_state_name(SERVICE_PAUSE_PENDING), "pause_pending");
        assert_eq!(service_state_name(SERVICE_PAUSED), "paused");
        assert_eq!(
            service_state_name(SERVICE_STATUS_CURRENT_STATE(99)),
            "unknown(99)"
        );
    }
}
