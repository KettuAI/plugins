# Remote Desktop (`sh.kettu.remote-desktop`)

Official Tier 3 native remote desktop engine plugin for [Kettu](https://github.com/KettuAI/Kettu) on macOS and Windows.

Streams multi-display desktop video over Kettu's local `0600` binary Stream Bus (`KS` v1) using hardware H.264 encoding (macOS async VideoToolbox and Windows Media Foundation, with live-bitrate OpenH264 software and baseline JPEG fallbacks), adaptive 4-tier bitrate/resolution scaling (`smooth`, `auto`, `crisp`, `native`) with queueing-delay BWE pacing, deadline frame scheduling with tail-frame flush and 300 ms static-frame quality refinement, zero-frame static-screen idle suspension, local cursor separation, and decoupled native pointer, wheel, keyboard, and Unicode IME input injection.

## Architecture

- **`crates/rd-protocol`**: 24-byte Big-Endian `rd/video` frame framing, ISO/IEC 14496-15 `avcC` + 4-byte BE length-prefixed AVCC conversion, 4-byte BE length-prefixed UTF-8 JSON `rd/control` messages (including extended `video.ack` timing/byte fields and `session.stats` telemetry), and stdio JSON-line control messages (`protocolVersion = 4`).
- **`crates/rd-ipc`**: Line-delimited stdio transport and async local Stream Bus client (Unix Domain Socket on macOS, Named Pipe on Windows) with 32-byte raw token handshake, zero-copy `Bytes` 256 KiB chunking, race-free credit wakeups, and per-stream `CREDIT` flow control.
- **`crates/rd-abr`**: 4-tier quality profiles, fast stride-aware pixel dirty detection, rolling 10 s `min_rtt` queueing-delay congestion control, byte-level BWE pacing (`inFlight <= 4`), decoupled resolution-only decode scaling, and post-encode-only IDR recovery.
- **macOS Backend (`native/macos/KettuRDBridge.swift`)**: Embedded native Swift bridge using zero-copy `ScreenCaptureKit` (`CVPixelBuffer` handoff, `SCStreamFrameInfo.dirtyRects`, local cursor mode), truly asynchronous low-latency `VideoToolbox` (zero B-frames, `EnableLowLatencyRateControl`), `ImageIO`, `CoreGraphics` (`CGEvent` + `CGEventKeyboardSetUnicodeString`), and TCC permission probing/requesting. Packaged inside an isolated `Kettu Remote Desktop.app` helper bundle (`CFBundleIdentifier = sh.kettu.remote-desktop.helper`, `LSUIElement = true`).
- **Windows Backend (`src/platform/windows.rs`)**: Official `windows` bindings using `IDXGIOutputDuplication` multi-monitor capture with `next_due` pixel gating, `GetFrameDirtyRects`, and `GetFramePointerShape` cursor state, Windows Media Foundation hardware H.264 MFT (`CODECAPI_AVLowLatencyMode`, automatic NVENC / Quick Sync / AMF selection) with SIMD scaling/CSC (`fast_image_resize` + `yuvutils-rs`) and OpenH264 fallback, `SendInput` (absolute virtual desktop, relative trackpad, wheel, W3C keycodes, and atomic UTF-16 `KEYEVENTF_UNICODE`), foreground UIPI integrity checking with a notice when the restriction ends, and closing an unprotected screen saver that hides the desktop from a controlling viewer (`src/platform/windows_saver.rs`).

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

The packages by others in the program are listed with their licenses in [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt). After a change to `Cargo.lock`, write it again with `node scripts/third-party-notices.mjs`.
