# Remote Desktop (`sh.kettu.remote-desktop`)

Official Tier 3 native remote desktop engine plugin for [Kettu](https://github.com/KettuAI/Kettu) on macOS and Windows.

Streams multi-display desktop video over Kettu's local `0600` binary Stream Bus (`KS` v1) using hardware H.264 encoding (macOS async VideoToolbox and Windows Media Foundation, with live-bitrate OpenH264 software and baseline JPEG fallbacks), adaptive 4-tier bitrate/resolution scaling (`smooth`, `auto`, `crisp`, `native`) with queueing-delay BWE pacing, deadline frame scheduling with tail-frame flush and 300 ms static-frame quality refinement, zero-frame static-screen idle suspension, local cursor separation, and decoupled native pointer, wheel, keyboard, and Unicode IME input injection.

## Architecture

- **`crates/rd-protocol`**: 24-byte Big-Endian `rd/video` frame framing, ISO/IEC 14496-15 `avcC` + 4-byte BE length-prefixed AVCC conversion, 4-byte BE length-prefixed UTF-8 JSON `rd/control` messages (including extended `video.ack` timing/byte fields and `session.stats` telemetry), and stdio JSON-line control messages (`protocolVersion = 4`).
- **`crates/rd-ipc`**: Line-delimited stdio transport and async local Stream Bus client (Unix Domain Socket on macOS, Named Pipe on Windows) with 32-byte raw token handshake, zero-copy `Bytes` 256 KiB chunking, race-free credit wakeups, and per-stream `CREDIT` flow control.
- **`crates/rd-abr`**: 4-tier quality profiles, fast stride-aware pixel dirty detection, rolling 10 s `min_rtt` queueing-delay congestion control, byte-level BWE pacing (`inFlight <= 4`), decoupled resolution-only decode scaling, and post-encode-only IDR recovery.
- **macOS Backend (`native/macos/KettuRDBridge.swift`)**: Embedded native Swift bridge using zero-copy `ScreenCaptureKit` (`CVPixelBuffer` handoff, `SCStreamFrameInfo.dirtyRects`, local cursor mode), truly asynchronous low-latency `VideoToolbox` (zero B-frames, `EnableLowLatencyRateControl`), `ImageIO`, `CoreGraphics` (`CGEvent` + `CGEventKeyboardSetUnicodeString`), and TCC permission probing/requesting. Packaged inside an isolated `Kettu Remote Desktop.app` helper bundle (`CFBundleIdentifier = sh.kettu.remote-desktop.helper`, `LSUIElement = true`).
- **Windows Backend (`src/platform/windows.rs`)**: Official `windows` bindings using `IDXGIOutputDuplication` multi-monitor capture with `next_due` pixel gating, `GetFrameDirtyRects`, and `GetFramePointerShape` cursor state, Windows Media Foundation hardware H.264 MFT (`CODECAPI_AVLowLatencyMode`, automatic NVENC / Quick Sync / AMF selection) with SIMD scaling/CSC (`fast_image_resize` + `yuvutils-rs`) and OpenH264 fallback, `SendInput` (absolute virtual desktop, relative trackpad, wheel, W3C keycodes, and atomic UTF-16 `KEYEVENTF_UNICODE`), and foreground UIPI integrity checking.

## Windows desktop interruptions & lock-screen bridge

When Windows switches away from the interactive `Default` desktop, the plugin handles the transition in two layers while keeping the existing Stream Bus connection alive:

1. **Unprivileged waiting-screen fallback (default without service / non-lock interruptions)**:
   - When the optional bridge service is not installed, or when an **unlocked** session switches to a secure desktop (such as a UAC elevation prompt), the plugin suspends remote input, discards stale queued input and cached desktop frames, and streams a locally drawn status screen (in Chinese or English matching the host UI language).
   - Once ordinary DXGI capture resumes on `Default`, the plugin forces a fresh keyframe before an unpaused controller can resume sending input.

2. **Optional Windows lock-screen bridge (`KettuRemoteDesktopBridge`)**:
   - Supports viewing the Windows lock screen (`WinSta0\Winlogon`) and unlocking directly inside the active remote desktop stream on both Windows 11 Home and Pro, with no RDP dependency and no credential storage.
   - Installed via a single UAC elevation into `<ProgramFiles>\Kettu\RemoteDesktopService\kettu-remote-desktop.exe` (resolved via `SHGetKnownFolderPath(FOLDERID_ProgramFiles)` with a protected DACL granting write access only to `SYSTEM` and `Administrators`):
     - `kettu-remote-desktop --install-secure-desktop-service`
     - `kettu-remote-desktop --uninstall-secure-desktop-service`
     - `kettu-remote-desktop --secure-desktop-service-status`
   - **Security boundaries**:
     - Mutual authentication over local-only Named Pipes (`PIPE_REJECT_REMOTE_CLIENTS`): clients open the pipe with `SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS` and verify the pipe server's owner SID is strictly `NT AUTHORITY\SYSTEM`; the service verifies the client's PID, active console session ID, interactive user SID, and on-disk executable SHA-256 against the protected service binary.
     - **Lock-screen-only scope**: the service, Session-N worker, and user-mode client all enforce that capture and input forwarding (including `sas.dll!SendSAS` loaded from `System32`) run **only** while WTS positively confirms the console session is locked (`WTS_SESSIONSTATE_LOCK`). Unlocked UAC prompts on `Winlogon` are never bridged and always fall back to the unprivileged waiting screen, preventing silent UAC bypass.
     - Multiple concurrent viewers share a single authenticated bridge connection in user mode and automatically hand back to user-mode DXGI once the session unlocks.

## Build & Test

### Prerequisites

- Rust stable toolchain (`rustc` / `cargo`)
- Node.js 22+
- macOS: Xcode Command Line Tools (`xcode-select --install`); for `--universal`, install both `aarch64-apple-darwin` and `x86_64-apple-darwin` targets via `rustup`.
- Windows: MSVC C++ Build Tools.

### Commands

```sh
# Run Rust workspace unit tests (protocol, Stream Bus, ABR, OpenH264, JPEG, and macOS VideoToolbox smoke test)
cd remote-desktop && cargo test --workspace

# Build host release binary (+ isolated macOS Kettu Remote Desktop.app helper bundle on macOS)
node remote-desktop/build.mjs remote-desktop/out --app-bundle

# Build universal macOS release binary (arm64 + x86_64)
node remote-desktop/build.mjs remote-desktop/out --universal --name kettu-remote-desktop-darwin-universal --app-bundle

# Run end-to-end integration tests against the compiled binary
KETTU_RD_BIN=remote-desktop/out/kettu-remote-desktop node --test test/remote-desktop.test.mjs
```

## License

[AGPL-3.0](./LICENSE) (native binary crate `kettu-remote-desktop` and its workspace crates are licensed under `AGPL-3.0-only`).
