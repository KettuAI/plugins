//! Opt-in Windows Secure Desktop (`WinSta0\Winlogon` / `Screen-saver`) bridge.
//!
//! Architecture (minimal TCB):
//! - Default user-mode `kettu-remote-desktop.exe` stays completely unprivileged and owns the
//!   Stream Bus, ABR, H.264/JPEG encoders, and pairing/control authorization.
//! - Only when the user explicitly opts in via `--install-secure-desktop-service` (admin UAC),
//!   a lightweight `LocalSystem` Windows service (`KettuRemoteDesktopBridge`) is installed under
//!   `%ProgramFiles%\Kettu\RemoteDesktopService\` (admin-only write ACLs, preventing user-dir LPE).
//! - The service has zero network sockets, zero video codecs, and zero stored credentials. It
//!   accepts local Named Pipe connections with `PIPE_REJECT_REMOTE_CLIENTS`, verifies caller PID,
//!   active console SessionId, console TokenUser SID, and binary SHA-256 against its own protected
//!   executable, and spawns an ephemeral Session-N `SYSTEM` worker ONLY while the active console
//!   input desktop is not `Default`.
//! - The Session-N worker attaches to the active input desktop (`OpenInputDesktop` +
//!   `SetThreadDesktop`), streams raw BGRA frames (DXGI with GDI fallback) + cursor updates, and
//!   forwards authorized live input (`SendInput` + optional `SendSAS`). The moment Windows returns
//!   to `Default` desktop, the worker exits and user-mode DXGI seamlessly resumes in the same
//!   Kettu Remote Desktop session.

pub mod auth;
pub mod client;
pub mod pipe_io;
pub mod protocol;
pub mod service;
pub mod worker;

pub const SERVICE_NAME: &str = "KettuRemoteDesktopBridge";
pub const SERVICE_DISPLAY_NAME: &str = "Kettu Remote Desktop Secure Desktop Bridge";
pub const SERVICE_DESCRIPTION: &str =
    "Optional local-only bridge enabling Kettu Remote Desktop to view and unlock the Windows lock screen and UAC prompts.";
pub const BRIDGE_PIPE_NAME: &str = r"\\.\pipe\KettuRemoteDesktopSecureBridge";
pub const PROTECTED_INSTALL_SUBDIR: &str = r"Kettu\RemoteDesktopService";
pub const PROTECTED_BINARY_NAME: &str = "kettu-remote-desktop.exe";

/// Handles opt-in secure-desktop CLI flags before normal stdio plugin startup.
/// Returns `Some(exit_code)` if a secure-desktop subcommand was invoked, or `None` to continue
/// running as the standard Tier 3 Kettu plugin.
pub fn maybe_run_cli_from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    maybe_run_cli(&args)
}

pub fn maybe_run_cli(args: &[String]) -> Option<i32> {
    let first = args.first()?.as_str();
    match first {
        "--install-secure-desktop-service" => match service::install_service() {
            Ok(msg) => {
                println!("{msg}");
                Some(0)
            }
            Err(err) => {
                eprintln!("[kettu-remote-desktop] install service failed: {err}");
                Some(1)
            }
        },
        "--uninstall-secure-desktop-service" => match service::uninstall_service() {
            Ok(msg) => {
                println!("{msg}");
                Some(0)
            }
            Err(err) => {
                eprintln!("[kettu-remote-desktop] uninstall service failed: {err}");
                Some(1)
            }
        },
        "--secure-desktop-service-status" => {
            let status = service::query_service_status();
            match serde_json::to_string_pretty(&status) {
                Ok(json) => println!("{json}"),
                Err(err) => {
                    eprintln!("[kettu-remote-desktop] serialize status failed: {err}");
                    return Some(1);
                }
            }
            Some(0)
        }
        "--secure-desktop-service" => match service::run_service_dispatcher() {
            Ok(()) => Some(0),
            Err(err) => {
                eprintln!("[kettu-remote-desktop] service failed: {err}");
                Some(1)
            }
        },
        "--secure-desktop-worker" => {
            let pipe = args
                .windows(2)
                .find(|w| w[0] == "--pipe")
                .map(|w| w[1].as_str());
            let Some(pipe_name) = pipe else {
                eprintln!("[kettu-remote-desktop] --secure-desktop-worker requires --pipe <name>");
                return Some(2);
            };
            match worker::run_worker(pipe_name) {
                Ok(()) => Some(0),
                Err(err) => {
                    eprintln!("[kettu-remote-desktop] worker failed: {err}");
                    Some(1)
                }
            }
        }
        _ => None,
    }
}
