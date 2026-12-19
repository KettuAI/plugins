//! Caller authentication, FIPS 180-4 SHA-256 binary integrity verification, and OS CSPRNG
//! token generation for the opt-in Windows Secure Desktop bridge.

use super::pipe_io::OwnedHandle;
use std::ffi::c_void;
use std::fs::File;
use std::io::Read;
use std::mem::size_of;
use std::path::Path;
use windows::core::PWSTR;
use windows::Win32::Foundation::{
    LocalFree, ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, HANDLE, HLOCAL,
};
use windows::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
use windows::Win32::Security::Cryptography::{
    BCryptGenRandom, BCRYPT_ALG_HANDLE, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
};
use windows::Win32::Security::{
    EqualSid, GetTokenInformation, IsWellKnownSid, TokenUser, WinLocalSystemSid,
    OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, TOKEN_QUERY, TOKEN_USER,
};
use windows::Win32::System::Pipes::GetNamedPipeClientProcessId;
use windows::Win32::System::RemoteDesktop::{
    ProcessIdToSessionId, WTSFreeMemory, WTSGetActiveConsoleSessionId, WTSQuerySessionInformationW,
    WTSQueryUserToken, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SERVER_HANDLE,
    WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNLOCK,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, OpenProcess, OpenProcessToken,
    QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

const INVALID_SESSION_ID: u32 = 0xFFFF_FFFF;

const SHA256_H0: [u32; 8] = [
    0x6a09_e667,
    0xbb67_ae85,
    0x3c6e_f372,
    0xa54f_f53a,
    0x510e_527f,
    0x9b05_688c,
    0x1f83_d9ab,
    0x5be0_cd19,
];

const SHA256_K: [u32; 64] = [
    0x428a_2f98,
    0x7137_4491,
    0xb5c0_fbcf,
    0xe9b5_dba5,
    0x3956_c25b,
    0x59f1_11f1,
    0x923f_82a4,
    0xab1c_5ed5,
    0xd807_aa98,
    0x1283_5b01,
    0x2431_85be,
    0x550c_7dc3,
    0x72be_5d74,
    0x80de_b1fe,
    0x9bdc_06a7,
    0xc19b_f174,
    0xe49b_69c1,
    0xefbe_4786,
    0x0fc1_9dc6,
    0x240c_a1cc,
    0x2de9_2c6f,
    0x4a74_84aa,
    0x5cb0_a9dc,
    0x76f9_88da,
    0x983e_5152,
    0xa831_c66d,
    0xb003_27c8,
    0xbf59_7fc7,
    0xc6e0_0bf3,
    0xd5a7_9147,
    0x06ca_6351,
    0x1429_2967,
    0x27b7_0a85,
    0x2e1b_2138,
    0x4d2c_6dfc,
    0x5338_0d13,
    0x650a_7354,
    0x766a_0abb,
    0x81c2_c92e,
    0x9272_2c85,
    0xa2bf_e8a1,
    0xa81a_664b,
    0xc24b_8b70,
    0xc76c_51a3,
    0xd192_e819,
    0xd699_0624,
    0xf40e_3585,
    0x106a_a070,
    0x19a4_c116,
    0x1e37_6c08,
    0x2748_774c,
    0x34b0_bcb5,
    0x391c_0cb3,
    0x4ed8_aa4a,
    0x5b9c_ca4f,
    0x682e_6ff3,
    0x748f_82ee,
    0x78a5_636f,
    0x84c8_7814,
    0x8cc7_0208,
    0x90be_fffa,
    0xa450_6ceb,
    0xbef9_a3f7,
    0xc671_78f2,
];

/// Pure Rust streaming FIPS 180-4 SHA-256 hasher (zero external dependencies).
struct Sha256Hasher {
    state: [u32; 8],
    block: [u8; 64],
    block_len: usize,
    total_bytes: u64,
}

impl Sha256Hasher {
    fn new() -> Self {
        Self {
            state: SHA256_H0,
            block: [0u8; 64],
            block_len: 0,
            total_bytes: 0,
        }
    }

    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            let off = i * 4;
            w[i] = u32::from_be_bytes([block[off], block[off + 1], block[off + 2], block[off + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.wrapping_add(data.len() as u64);

        if self.block_len > 0 {
            let need = 64 - self.block_len;
            let take = need.min(data.len());
            self.block[self.block_len..self.block_len + take].copy_from_slice(&data[..take]);
            self.block_len += take;
            data = &data[take..];
            if self.block_len == 64 {
                Self::compress(&mut self.state, &self.block);
                self.block_len = 0;
            }
        }

        while data.len() >= 64 {
            let chunk: &[u8; 64] = data[..64].try_into().unwrap();
            Self::compress(&mut self.state, chunk);
            data = &data[64..];
        }

        if !data.is_empty() {
            self.block[..data.len()].copy_from_slice(data);
            self.block_len = data.len();
        }
    }

    fn finalize(mut self) -> [u8; 32] {
        let total_bits = self.total_bytes.wrapping_mul(8);

        self.block[self.block_len] = 0x80;
        self.block_len += 1;

        if self.block_len > 56 {
            self.block[self.block_len..64].fill(0);
            Self::compress(&mut self.state, &self.block);
            self.block_len = 0;
        }

        self.block[self.block_len..56].fill(0);
        self.block[56..64].copy_from_slice(&total_bits.to_be_bytes());
        Self::compress(&mut self.state, &self.block);

        let mut out = [0u8; 32];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }
}

/// Computes the FIPS 180-4 SHA-256 digest of an in-memory byte slice.
pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256Hasher::new();
    hasher.update(data);
    hasher.finalize()
}

/// Computes the FIPS 180-4 SHA-256 digest of a file on disk, streaming in 64 KiB chunks.
pub fn sha256_file(path: &Path) -> Result<[u8; 32], String> {
    let mut file = File::open(path)
        .map_err(|e| format!("failed to open {} for SHA-256: {e}", path.display()))?;
    let mut hasher = Sha256Hasher::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("failed to read {} for SHA-256: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize())
}

/// Constant-time comparison of two 32-byte digests.
pub fn constant_time_eq_32(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for i in 0..32 {
        diff |= a[i] ^ b[i];
    }
    std::hint::black_box(diff) == 0
}

/// Generates a 256-bit cryptographically secure random token as 64 lowercase hex characters via
/// Windows CNG `BCryptGenRandom` (`BCRYPT_USE_SYSTEM_PREFERRED_RNG`).
pub fn random_hex_token_256bit() -> Result<String, String> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut bytes = [0u8; 32];
    let status = unsafe {
        BCryptGenRandom(
            BCRYPT_ALG_HANDLE::default(),
            &mut bytes,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status.0 < 0 {
        return Err(format!(
            "BCryptGenRandom failed with NTSTATUS 0x{:08x}",
            status.0 as u32
        ));
    }
    let mut out = String::with_capacity(64);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    Ok(out)
}

/// Metadata for a Named Pipe client that passed all service caller verification checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedClient {
    pub pid: u32,
    pub session_id: u32,
    pub exe_path: String,
}

/// Pure policy decision helper for Named Pipe caller verification.
///
/// Rejects Session 0, invalid session sentinel (`0xFFFF_FFFF`), mismatched client vs. active
/// console session, mismatched user SID, and mismatched executable SHA-256 digest.
pub fn evaluate_caller_policy(
    client_session: u32,
    active_console_session: u32,
    sid_matches: bool,
    hash_matches: bool,
) -> Result<(), &'static str> {
    if client_session == 0 {
        return Err("client process is in session 0");
    }
    if client_session == INVALID_SESSION_ID {
        return Err("client session id is invalid (0xFFFFFFFF)");
    }
    if active_console_session == 0 {
        return Err("active console session is session 0");
    }
    if active_console_session == INVALID_SESSION_ID {
        return Err("no active console session (0xFFFFFFFF)");
    }
    if client_session != active_console_session {
        return Err("client session does not match active console session");
    }
    if !sid_matches {
        return Err("client TokenUser SID does not match active console user SID");
    }
    if !hash_matches {
        return Err("client binary SHA-256 does not match protected service binary");
    }
    Ok(())
}

/// Aligned storage for a Win32 `TOKEN_USER` buffer returned by `GetTokenInformation`.
struct TokenUserBuffer {
    words: Vec<u64>,
}

impl TokenUserBuffer {
    fn sid(&self) -> PSID {
        // Safety: `GetTokenInformation(TokenUser)` populated a valid `TOKEN_USER` at the start of
        // this 8-byte-aligned buffer, and the returned `PSID` borrows memory inside `self.words`.
        let user = unsafe { &*(self.words.as_ptr().cast::<TOKEN_USER>()) };
        user.User.Sid
    }
}

fn query_token_user(token: HANDLE) -> Result<TokenUserBuffer, String> {
    let mut needed = 0u32;
    let probe = unsafe { GetTokenInformation(token, TokenUser, None, 0, &mut needed) };
    if let Err(err) = probe {
        if err.code() != ERROR_INSUFFICIENT_BUFFER.to_hresult() || needed == 0 {
            return Err(format!("GetTokenInformation(TokenUser size) failed: {err}"));
        }
    }
    if needed < std::mem::size_of::<TOKEN_USER>() as u32 {
        return Err(format!(
            "GetTokenInformation(TokenUser) returned invalid buffer size: {needed}"
        ));
    }

    let word_count = (needed as usize).div_ceil(std::mem::size_of::<u64>());
    let mut words = vec![0u64; word_count];
    let byte_len = (word_count * std::mem::size_of::<u64>()) as u32;
    unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            Some(words.as_mut_ptr().cast()),
            byte_len,
            &mut needed,
        )
    }
    .map_err(|e| format!("GetTokenInformation(TokenUser) failed: {e}"))?;

    Ok(TokenUserBuffer { words })
}

fn query_process_image_path(process: HANDLE) -> Result<String, String> {
    let mut capacity = 512usize;
    loop {
        let mut buf = vec![0u16; capacity];
        let mut len = buf.len() as u32;
        match unsafe {
            QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
        } {
            Ok(()) => {
                let n = (len as usize).min(buf.len());
                return Ok(String::from_utf16_lossy(&buf[..n]));
            }
            Err(err)
                if err.code() == ERROR_INSUFFICIENT_BUFFER.to_hresult() && capacity < 32_768 =>
            {
                capacity *= 2;
            }
            Err(err) => {
                return Err(format!("QueryFullProcessImageNameW failed: {err}"));
            }
        }
    }
}

/// Verifies a connected Named Pipe client's PID, active console session, user SID, and on-disk
/// executable SHA-256 against `expected_binary_sha256`.
pub fn verify_pipe_client(
    pipe_handle: HANDLE,
    expected_binary_sha256: &[u8; 32],
) -> Result<VerifiedClient, String> {
    let mut pid = 0u32;
    unsafe { GetNamedPipeClientProcessId(pipe_handle, &mut pid) }
        .map_err(|e| format!("GetNamedPipeClientProcessId failed: {e}"))?;

    let mut session_id = 0u32;
    unsafe { ProcessIdToSessionId(pid, &mut session_id) }
        .map_err(|e| format!("ProcessIdToSessionId(pid={pid}) failed: {e}"))?;

    let active_console = unsafe { WTSGetActiveConsoleSessionId() };

    // Fail fast through the policy gate if session IDs are already invalid or mismatched
    // before attempting `WTSQueryUserToken(active_console)`.
    if session_id == 0
        || session_id == INVALID_SESSION_ID
        || active_console == 0
        || active_console == INVALID_SESSION_ID
        || session_id != active_console
    {
        if let Err(reason) = evaluate_caller_policy(session_id, active_console, false, false) {
            return Err(format!(
                "pipe client verification rejected (pid={pid}, session={session_id}, active_console={active_console}): {reason}"
            ));
        }
    }

    let proc_handle = OwnedHandle(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
            .map_err(|e| format!("OpenProcess(pid={pid}) failed: {e}"))?,
    );

    let mut client_token_raw = HANDLE::default();
    unsafe { OpenProcessToken(proc_handle.raw(), TOKEN_QUERY, &mut client_token_raw) }
        .map_err(|e| format!("OpenProcessToken(pid={pid}) failed: {e}"))?;
    let client_token = OwnedHandle(client_token_raw);

    let mut console_token_raw = HANDLE::default();
    unsafe { WTSQueryUserToken(active_console, &mut console_token_raw) }
        .map_err(|e| format!("WTSQueryUserToken(session={active_console}) failed: {e}"))?;
    let console_token = OwnedHandle(console_token_raw);

    let client_user = query_token_user(client_token.raw())?;
    let console_user = query_token_user(console_token.raw())?;
    let sid_matches = unsafe { EqualSid(client_user.sid(), console_user.sid()).is_ok() };

    let exe_path = query_process_image_path(proc_handle.raw())?;
    let actual_hash = sha256_file(Path::new(&exe_path))?;
    let hash_matches = constant_time_eq_32(&actual_hash, expected_binary_sha256);

    evaluate_caller_policy(session_id, active_console, sid_matches, hash_matches).map_err(
        |reason| {
            format!(
                "pipe client verification rejected (pid={pid}, session={session_id}, active_console={active_console}, exe={exe_path}): {reason}"
            )
        },
    )?;

    Ok(VerifiedClient {
        pid,
        session_id,
        exe_path,
    })
}

/// Returns `true` if the current process token's user SID is `NT AUTHORITY\SYSTEM`
/// (`WinLocalSystemSid`).
pub fn is_current_process_system() -> bool {
    let mut token_raw = HANDLE::default();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token_raw) }.is_err() {
        return false;
    }
    let token = OwnedHandle(token_raw);
    let Ok(user) = query_token_user(token.raw()) else {
        return false;
    };
    unsafe { IsWellKnownSid(user.sid(), WinLocalSystemSid).as_bool() }
}

/// Returns the Windows Terminal Services session ID of the current process.
pub fn current_process_session_id() -> Result<u32, String> {
    let pid = unsafe { GetCurrentProcessId() };
    let mut session_id = 0u32;
    unsafe { ProcessIdToSessionId(pid, &mut session_id) }
        .map_err(|e| format!("ProcessIdToSessionId(current_pid={pid}) failed: {e}"))?;
    Ok(session_id)
}

/// Verifies that the kernel object backing `pipe_handle` is owned strictly by
/// `NT AUTHORITY\SYSTEM` (`WinLocalSystemSid`), defeating Named Pipe squatting attacks.
pub fn verify_pipe_server_is_system(pipe_handle: HANDLE) -> Result<(), String> {
    struct OwnedSd(PSECURITY_DESCRIPTOR);
    impl Drop for OwnedSd {
        fn drop(&mut self) {
            if !self.0 .0.is_null() {
                unsafe {
                    let _ = LocalFree(HLOCAL(self.0 .0));
                }
                self.0 = PSECURITY_DESCRIPTOR::default();
            }
        }
    }

    let mut owner_sid = PSID::default();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    let err = unsafe {
        GetSecurityInfo(
            pipe_handle,
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner_sid),
            None,
            None,
            None,
            Some(&mut sd),
        )
    };
    let _sd_guard = OwnedSd(sd);
    if err != ERROR_SUCCESS {
        return Err(format!(
            "GetSecurityInfo(OWNER_SECURITY_INFORMATION) failed: error {}",
            err.0
        ));
    }
    if owner_sid.is_invalid() || owner_sid.0.is_null() {
        return Err("pipe server security descriptor returned null owner SID".into());
    }
    if !unsafe { IsWellKnownSid(owner_sid, WinLocalSystemSid).as_bool() } {
        return Err("pipe server owner SID is not NT AUTHORITY\\SYSTEM".into());
    }
    Ok(())
}

/// Three-state Windows Terminal Services session lock classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionLockState {
    Locked,
    Unlocked,
    Unknown,
}

/// Pure helper classifying `WTSINFOEXW` into `SessionLockState`.
pub fn classify_session_lock_state(info: &WTSINFOEXW) -> SessionLockState {
    if info.Level != 1 {
        return SessionLockState::Unknown;
    }
    // Safety: Level == 1 selects the WTSInfoExLevel1 union member.
    let level1 = unsafe { &info.Data.WTSInfoExLevel1 };
    if level1.SessionId == 0 || level1.SessionId == WTS_CURRENT_SESSION {
        return SessionLockState::Unknown;
    }
    match level1.SessionFlags as u32 {
        WTS_SESSIONSTATE_LOCK => SessionLockState::Locked,
        WTS_SESSIONSTATE_UNLOCK => SessionLockState::Unlocked,
        _ => SessionLockState::Unknown,
    }
}

/// Queries the WTS lock state of `session_id` (pass `WTS_CURRENT_SESSION` for the calling
/// process's own session, or an explicit active console session ID from Session 0).
pub fn query_session_lock_state(session_id: u32) -> SessionLockState {
    struct WtsMemoryGuard(*mut c_void);
    impl Drop for WtsMemoryGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    WTSFreeMemory(self.0);
                }
            }
        }
    }

    let mut buffer = PWSTR::null();
    let mut len = 0u32;
    let res = unsafe {
        WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            session_id,
            WTSSessionInfoEx,
            &mut buffer,
            &mut len,
        )
    };
    if res.is_err() || buffer.is_null() {
        return SessionLockState::Unknown;
    }
    let _guard = WtsMemoryGuard(buffer.0.cast::<c_void>());
    if (len as usize) < size_of::<WTSINFOEXW>() {
        return SessionLockState::Unknown;
    }
    // Safety: WTS allocates an aligned WTSINFOEXW buffer valid until WTSFreeMemory.
    let info = unsafe { &*buffer.0.cast::<WTSINFOEXW>() };
    classify_session_lock_state(info)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_hex(bytes: &[u8; 32]) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(64);
        for &b in bytes {
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
        out
    }

    #[test]
    fn sha256_matches_nist_fips_180_4_vectors() {
        // Empty message
        assert_eq!(
            to_hex(&sha256_bytes(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        // Single-block short message ("abc")
        assert_eq!(
            to_hex(&sha256_bytes(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // Exact 448-bit (56-byte) two-block padding boundary
        assert_eq!(
            to_hex(&sha256_bytes(
                b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
            )),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        // 896-bit (112-byte) multi-block vector
        assert_eq!(
            to_hex(&sha256_bytes(
                b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"
            )),
            "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1"
        );
    }

    #[test]
    fn sha256_file_streams_across_multiple_64kib_chunks() {
        let tok = random_hex_token_256bit().unwrap();
        let path = std::env::temp_dir().join(format!("kettu-rd-sha256-{}.bin", &tok[..16]));
        // > 2 chunks of 64 KiB + non-block-aligned tail
        let payload: Vec<u8> = (0..(140 * 1024 + 37)).map(|i| (i % 251) as u8).collect();
        std::fs::write(&path, &payload).expect("write temp file");
        let file_digest = sha256_file(&path).expect("sha256_file");
        let _ = std::fs::remove_file(&path);
        assert_eq!(file_digest, sha256_bytes(&payload));
    }

    #[test]
    fn constant_time_eq_32_checks_all_bytes() {
        let a = sha256_bytes(b"kettu-secure-desktop");
        let b = a;
        assert!(constant_time_eq_32(&a, &b));

        for idx in [0usize, 15, 31] {
            let mut mutated = a;
            mutated[idx] ^= 0x01;
            assert!(!constant_time_eq_32(&a, &mutated));
        }
    }

    #[test]
    fn random_hex_token_256bit_is_64_lowercase_hex_and_unique() {
        let t1 = random_hex_token_256bit().expect("token 1");
        let t2 = random_hex_token_256bit().expect("token 2");
        assert_eq!(t1.len(), 64);
        assert_eq!(t2.len(), 64);
        assert!(t1.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert!(t2.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_ne!(t1, t2);
    }

    #[test]
    fn evaluate_caller_policy_covers_all_branches() {
        // Happy path
        assert_eq!(evaluate_caller_policy(1, 1, true, true), Ok(()));
        assert_eq!(evaluate_caller_policy(2, 2, true, true), Ok(()));

        // Session 0 rejected
        assert!(evaluate_caller_policy(0, 1, true, true).is_err());
        assert!(evaluate_caller_policy(1, 0, true, true).is_err());
        assert!(evaluate_caller_policy(0, 0, true, true).is_err());

        // Invalid session sentinel (0xFFFF_FFFF) rejected
        assert!(evaluate_caller_policy(0xFFFF_FFFF, 1, true, true).is_err());
        assert!(evaluate_caller_policy(1, 0xFFFF_FFFF, true, true).is_err());
        assert!(evaluate_caller_policy(0xFFFF_FFFF, 0xFFFF_FFFF, true, true).is_err());

        // Mismatching client vs active console session rejected
        assert!(evaluate_caller_policy(2, 1, true, true).is_err());
        assert!(evaluate_caller_policy(1, 3, true, true).is_err());

        // Mismatching SID rejected
        assert!(evaluate_caller_policy(1, 1, false, true).is_err());

        // Mismatching binary SHA-256 rejected
        assert!(evaluate_caller_policy(1, 1, true, false).is_err());
    }

    #[test]
    fn current_process_session_and_system_check_work() {
        let session = current_process_session_id().expect("current_process_session_id");
        assert_ne!(session, INVALID_SESSION_ID);
        let _is_sys = is_current_process_system();
    }
}
