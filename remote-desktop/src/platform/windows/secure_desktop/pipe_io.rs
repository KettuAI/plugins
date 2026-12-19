//! Overlapped Win32 Named Pipe transport with per-call stack `OVERLAPPED` + manual-reset event
//! handles so concurrent reader and writer threads on the same `HANDLE` never deadlock.

use super::protocol::{self, PacketTag, HEADER_LEN};
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, BOOL, ERROR_IO_PENDING, ERROR_OPERATION_ABORTED, ERROR_PIPE_BUSY,
    ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED,
    FILE_SHARE_NONE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX, SECURITY_ANONYMOUS, SECURITY_SQOS_PRESENT,
};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, WaitNamedPipeW, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

const PIPE_BUFFER_SIZE: u32 = 256 * 1024;

/// RAII wrapper around a Win32 `HANDLE` that closes it on drop.
pub struct OwnedHandle(pub HANDLE);

// Safety: Win32 kernel handles (pipes, events, tokens, processes) are process-wide kernel object
// references and may be transferred across threads or used concurrently with overlapped I/O.
unsafe impl Send for OwnedHandle {}
unsafe impl Sync for OwnedHandle {}

impl OwnedHandle {
    #[inline]
    pub fn raw(&self) -> HANDLE {
        self.0
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
            self.0 = HANDLE::default();
        }
    }
}

/// RAII guard for a `PSECURITY_DESCRIPTOR` allocated by
/// `ConvertStringSecurityDescriptorToSecurityDescriptorW` (freed via `LocalFree`).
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

/// Encodes a Rust `&str` as a NUL-terminated UTF-16 buffer for Win32 `*W` APIs.
pub fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Creates a duplex, overlapped, local-only Named Pipe server instance protected by `sddl`.
pub fn create_overlapped_pipe_server(
    pipe_name: &str,
    sddl: &str,
    max_instances: u32,
    first_instance: bool,
) -> Result<OwnedHandle, String> {
    let sddl_w = to_wide_null(sddl);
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

    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd_guard.0 .0,
        bInheritHandle: BOOL(0),
    };

    let mut open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
    if first_instance {
        open_mode = open_mode | FILE_FLAG_FIRST_PIPE_INSTANCE;
    }
    let pipe_mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;

    let name_w = to_wide_null(pipe_name);
    let handle = unsafe {
        CreateNamedPipeW(
            PCWSTR(name_w.as_ptr()),
            open_mode,
            pipe_mode,
            max_instances,
            PIPE_BUFFER_SIZE,
            PIPE_BUFFER_SIZE,
            0,
            Some(&sa),
        )
    };
    drop(sd_guard);

    if handle.is_invalid() {
        return Err(format!(
            "CreateNamedPipeW({pipe_name}) failed: {}",
            windows::core::Error::from_win32()
        ));
    }
    Ok(OwnedHandle(handle))
}

/// Waits for a client to connect to an overlapped Named Pipe server instance.
///
/// Returns `Ok(true)` if a client connected, or `Ok(false)` if `stop` was signaled (or the
/// pending connect was cancelled via `CancelIoEx`).
pub fn connect_pipe_server(handle: HANDLE, stop: &AtomicBool) -> Result<bool, String> {
    let event = OwnedHandle(
        unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
            .map_err(|e| format!("CreateEventW(connect_pipe_server) failed: {e}"))?,
    );
    let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
    ov.hEvent = event.raw();

    match unsafe { ConnectNamedPipe(handle, Some(&mut ov)) } {
        Ok(()) => return Ok(true),
        Err(err) if err.code() == ERROR_PIPE_CONNECTED.to_hresult() => return Ok(true),
        Err(err) if err.code() == ERROR_IO_PENDING.to_hresult() => {}
        Err(err) => return Err(format!("ConnectNamedPipe failed: {err}")),
    }

    loop {
        if stop.load(Ordering::Acquire) {
            unsafe {
                let _ = CancelIoEx(handle, Some(&ov));
                let mut transferred = 0u32;
                let _ = GetOverlappedResult(handle, &ov, &mut transferred, true);
            }
            return Ok(false);
        }

        let wait = unsafe { WaitForSingleObject(event.raw(), 100) };
        if wait == WAIT_OBJECT_0 {
            let mut transferred = 0u32;
            return match unsafe { GetOverlappedResult(handle, &ov, &mut transferred, true) } {
                Ok(()) => Ok(true),
                Err(err) if err.code() == ERROR_OPERATION_ABORTED.to_hresult() => Ok(false),
                Err(err) => Err(format!(
                    "ConnectNamedPipe GetOverlappedResult failed: {err}"
                )),
            };
        } else if wait == WAIT_TIMEOUT {
            continue;
        } else {
            unsafe {
                let _ = CancelIoEx(handle, Some(&ov));
                let mut transferred = 0u32;
                let _ = GetOverlappedResult(handle, &ov, &mut transferred, true);
            }
            return Err(format!(
                "WaitForSingleObject during ConnectNamedPipe failed: 0x{:08x}",
                wait.0
            ));
        }
    }
}

/// Connects to an existing local Named Pipe with `FILE_FLAG_OVERLAPPED`, retrying on
/// `ERROR_PIPE_BUSY` via `WaitNamedPipeW` until `timeout_ms` elapses.
pub fn connect_pipe_client(pipe_name: &str, timeout_ms: u32) -> Result<OwnedHandle, String> {
    let name_w = to_wide_null(pipe_name);
    let deadline = Instant::now() + Duration::from_millis(timeout_ms as u64);

    loop {
        let res = unsafe {
            CreateFileW(
                PCWSTR(name_w.as_ptr()),
                GENERIC_READ.0 | GENERIC_WRITE.0,
                FILE_SHARE_NONE,
                None,
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS,
                HANDLE::default(),
            )
        };
        match res {
            Ok(handle) => return Ok(OwnedHandle(handle)),
            Err(err) if err.code() == ERROR_PIPE_BUSY.to_hresult() => {
                let now = Instant::now();
                if now >= deadline {
                    return Err(format!(
                        "connect_pipe_client({pipe_name}) timed out after {timeout_ms} ms (pipe busy)"
                    ));
                }
                let rem_ms = deadline
                    .saturating_duration_since(now)
                    .as_millis()
                    .clamp(1, u32::MAX as u128) as u32;
                let waited = unsafe { WaitNamedPipeW(PCWSTR(name_w.as_ptr()), rem_ms) };
                if !waited.as_bool() {
                    if Instant::now() >= deadline {
                        return Err(format!(
                            "WaitNamedPipeW({pipe_name}) failed after {timeout_ms} ms: {}",
                            windows::core::Error::from_win32()
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            Err(err) => {
                return Err(format!("CreateFileW({pipe_name}) failed: {err}"));
            }
        }
    }
}

/// Reads exactly `buf.len()` bytes from an overlapped `HANDLE` using a per-call stack `OVERLAPPED`
/// and manual-reset event handle so concurrent reads and writes on the same `HANDLE` never
/// deadlock.
pub fn read_exact_overlapped(handle: HANDLE, buf: &mut [u8]) -> Result<(), String> {
    if buf.is_empty() {
        return Ok(());
    }
    let event = OwnedHandle(
        unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
            .map_err(|e| format!("CreateEventW(read_exact_overlapped) failed: {e}"))?,
    );

    let mut offset = 0usize;
    while offset < buf.len() {
        let end = offset + (buf.len() - offset).min(u32::MAX as usize);
        let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
        ov.hEvent = event.raw();

        let res = unsafe { ReadFile(handle, Some(&mut buf[offset..end]), None, Some(&mut ov)) };
        match res {
            Ok(()) => {}
            Err(err) if err.code() == ERROR_IO_PENDING.to_hresult() => {}
            Err(err) => return Err(format!("ReadFile failed: {err}")),
        }

        let mut transferred = 0u32;
        unsafe { GetOverlappedResult(handle, &ov, &mut transferred, true) }
            .map_err(|e| format!("ReadFile GetOverlappedResult failed: {e}"))?;
        if transferred == 0 {
            return Err("named pipe closed before reading expected bytes".into());
        }
        offset += transferred as usize;
    }

    Ok(())
}

/// Writes all bytes in `buf` to an overlapped `HANDLE` using a per-call stack `OVERLAPPED` and
/// manual-reset event handle so concurrent reads and writes on the same `HANDLE` never deadlock.
pub fn write_all_overlapped(handle: HANDLE, buf: &[u8]) -> Result<(), String> {
    if buf.is_empty() {
        return Ok(());
    }
    let event = OwnedHandle(
        unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
            .map_err(|e| format!("CreateEventW(write_all_overlapped) failed: {e}"))?,
    );

    let mut offset = 0usize;
    while offset < buf.len() {
        let end = offset + (buf.len() - offset).min(u32::MAX as usize);
        let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
        ov.hEvent = event.raw();

        let res = unsafe { WriteFile(handle, Some(&buf[offset..end]), None, Some(&mut ov)) };
        match res {
            Ok(()) => {}
            Err(err) if err.code() == ERROR_IO_PENDING.to_hresult() => {}
            Err(err) => return Err(format!("WriteFile failed: {err}")),
        }

        let mut transferred = 0u32;
        unsafe { GetOverlappedResult(handle, &ov, &mut transferred, true) }
            .map_err(|e| format!("WriteFile GetOverlappedResult failed: {e}"))?;
        if transferred == 0 {
            return Err("WriteFile transferred 0 bytes to named pipe".into());
        }
        offset += transferred as usize;
    }

    Ok(())
}

/// Reads one length-prefixed secure-desktop wire packet from `handle`.
pub fn read_packet(handle: HANDLE) -> Result<(PacketTag, Vec<u8>), String> {
    let mut header = [0u8; HEADER_LEN];
    read_exact_overlapped(handle, &mut header)?;
    let (tag, payload_len) = protocol::decode_header(&header)?;
    let mut payload = vec![0u8; payload_len];
    if payload_len > 0 {
        read_exact_overlapped(handle, &mut payload)?;
    }
    Ok((tag, payload))
}

/// Writes an already-encoded wire packet to `handle`.
pub fn write_packet(handle: HANDLE, bytes: &[u8]) -> Result<(), String> {
    write_all_overlapped(handle, bytes)
}

/// Cancels all pending overlapped I/O operations on `handle` across all threads.
pub fn cancel_handle_io(handle: HANDLE) {
    if !handle.is_invalid() {
        unsafe {
            let _ = CancelIoEx(handle, None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::auth;
    use super::super::protocol::{
        decode_client_payload, decode_worker_payload, encode_client_msg, encode_worker_control,
        encode_worker_frame, ClientMsg, WorkerControlMsg, WorkerFrameMsg, WorkerMsg,
    };
    use super::*;
    use std::sync::Arc;

    #[test]
    fn to_wide_null_encodes_utf16_and_terminates() {
        assert_eq!(to_wide_null(""), vec![0u16]);
        assert_eq!(
            to_wide_null("KSD1"),
            vec!['K' as u16, 'S' as u16, 'D' as u16, '1' as u16, 0]
        );
        // Non-BMP emoji splits into a UTF-16 surrogate pair plus trailing NUL.
        let wide = to_wide_null("A\u{1F600}");
        assert_eq!(wide.len(), 4);
        assert_eq!(wide[0], 'A' as u16);
        assert_eq!(*wide.last().unwrap(), 0);
        assert_eq!(String::from_utf16(&wide[..3]).unwrap(), "A\u{1F600}");
    }

    #[test]
    fn overlapped_pipe_concurrent_round_trip() {
        let suffix = &auth::random_hex_token_256bit().unwrap()[..16];
        let pipe_name = format!(r"\\.\pipe\KettuRdPipeTest-{}-{suffix}", std::process::id());
        // Authenticated Users full access so non-elevated test processes can connect locally.
        let sddl = "D:(A;;GA;;;AU)";
        let server = Arc::new(
            create_overlapped_pipe_server(&pipe_name, sddl, 1, true)
                .expect("create_overlapped_pipe_server"),
        );
        let stop = Arc::new(AtomicBool::new(false));

        let server_accept = Arc::clone(&server);
        let stop_accept = Arc::clone(&stop);
        let server_thread = std::thread::spawn(move || {
            let connected =
                connect_pipe_server(server_accept.raw(), &stop_accept).expect("connect server");
            assert!(connected);

            // Spawn a concurrent server writer while reading client packets on this thread.
            let server_writer = Arc::clone(&server_accept);
            let writer_thread = std::thread::spawn(move || {
                let hello = encode_worker_control(&WorkerControlMsg::Hello {
                    desktop_name: "Winlogon".into(),
                    session_id: 1,
                })
                .unwrap();
                write_packet(server_writer.raw(), &hello).expect("server write hello");

                let bgra = vec![0x5Au8; 32 * 16 * 4];
                let frame = encode_worker_frame(32, 16, 128, 999_001, &bgra).unwrap();
                write_packet(server_writer.raw(), &frame).expect("server write frame");
            });

            let (tag1, payload1) = read_packet(server_accept.raw()).expect("server read 1");
            assert_eq!(
                decode_client_payload(tag1, &payload1).unwrap(),
                ClientMsg::StartCapture {
                    display_id: 0,
                    width: 1280,
                    height: 720,
                    fps: 30,
                }
            );
            let (tag2, payload2) = read_packet(server_accept.raw()).expect("server read 2");
            assert_eq!(
                decode_client_payload(tag2, &payload2).unwrap(),
                ClientMsg::Stop
            );

            writer_thread.join().unwrap();
        });

        let client = Arc::new(connect_pipe_client(&pipe_name, 5_000).expect("connect_pipe_client"));

        // Exercise simultaneous overlapped reads and writes on the SAME client HANDLE from two
        // separate threads.
        let client_reader = Arc::clone(&client);
        let reader_thread = std::thread::spawn(move || {
            let (tag1, payload1) = read_packet(client_reader.raw()).expect("client read hello");
            assert_eq!(
                decode_worker_payload(tag1, payload1).unwrap(),
                WorkerMsg::Control(WorkerControlMsg::Hello {
                    desktop_name: "Winlogon".into(),
                    session_id: 1,
                })
            );
            let (tag2, payload2) = read_packet(client_reader.raw()).expect("client read frame");
            assert_eq!(
                decode_worker_payload(tag2, payload2).unwrap(),
                WorkerMsg::Frame(WorkerFrameMsg {
                    width: 32,
                    height: 16,
                    stride: 128,
                    timestamp_us: 999_001,
                    bgra: vec![0x5Au8; 32 * 16 * 4],
                })
            );
        });

        let start_msg = encode_client_msg(&ClientMsg::StartCapture {
            display_id: 0,
            width: 1280,
            height: 720,
            fps: 30,
        })
        .unwrap();
        write_packet(client.raw(), &start_msg).expect("client write start");

        let stop_msg = encode_client_msg(&ClientMsg::Stop).unwrap();
        write_packet(client.raw(), &stop_msg).expect("client write stop");

        reader_thread.join().unwrap();
        server_thread.join().unwrap();
    }

    #[test]
    fn connect_pipe_server_stops_cleanly_when_stop_flag_set() {
        let suffix = &auth::random_hex_token_256bit().unwrap()[..16];
        let pipe_name = format!(
            r"\\.\pipe\KettuRdPipeCancelTest-{}-{suffix}",
            std::process::id()
        );
        let server = create_overlapped_pipe_server(&pipe_name, "D:(A;;GA;;;AU)", 1, true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);

        let handle = std::thread::spawn(move || connect_pipe_server(server.raw(), &stop_bg));
        std::thread::sleep(Duration::from_millis(150));
        stop.store(true, Ordering::Release);

        let result = handle.join().unwrap().expect("connect_pipe_server cancel");
        assert!(!result);
    }
}
