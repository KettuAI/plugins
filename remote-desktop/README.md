# Remote Desktop (`sh.kettu.remote-desktop`)

Official Tier 3 native remote desktop engine plugin for [Kettu](https://github.com/KettuAI/Kettu) on macOS and Windows.

Streams multi-display desktop video over Kettu's local `0600` binary Stream Bus (`KS` v1) using hardware H.264 encoding (with OpenH264 software and baseline JPEG fallbacks), adaptive 4-tier bitrate/resolution scaling (`smooth`, `auto`, `crisp`, `native`), zero-frame static-screen idle suspension, strict `inFlight <= 2` congestion drop + IDR recovery, and native pointer, wheel, keyboard, and Unicode IME input injection.

## Architecture

- **`crates/rd-protocol`**: 24-byte Big-Endian `rd/video` frame framing, ISO/IEC 14496-15 `avcC` + 4-byte BE length-prefixed AVCC conversion, 4-byte BE length-prefixed UTF-8 JSON `rd/control` messages, and stdio JSON-line control messages (`protocolVersion = 4`).
- **`crates/rd-ipc`**: Line-delimited stdio transport and async local Stream Bus client (Unix Domain Socket on macOS, Named Pipe on Windows) with 32-byte raw token handshake, 256 KiB chunking, and per-stream `CREDIT` flow control.
- **`crates/rd-abr`**: 4-tier quality profiles, fast stride-aware pixel dirty detection, and `inFlight <= 2` frame-skipping / AIMD bitrate controller.
- **macOS Backend (`native/macos/KettuRDBridge.swift`)**: Embedded native Swift bridge using `ScreenCaptureKit`, `VideoToolbox` (real-time, zero B-frames), `ImageIO`, `CoreGraphics` (`CGEvent` + `CGEventKeyboardSetUnicodeString`), and TCC permission probing/requesting. Packaged inside an isolated `Kettu Remote Desktop.app` helper bundle (`CFBundleIdentifier = sh.kettu.remote-desktop.helper`, `LSUIElement = true`).
- **Windows Backend (`src/platform/windows.rs`)**: Official `windows` bindings using `IDXGIOutputDuplication` multi-monitor capture, OpenH264 software H.264 + JPEG encoding, `SendInput` (absolute virtual desktop, relative trackpad, wheel, W3C keycodes, and atomic UTF-16 `KEYEVENTF_UNICODE`), and foreground UIPI integrity checking.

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

[AGPL-3.0](../LICENSE) (native binary crate `kettu-remote-desktop` and its workspace crates are licensed under `AGPL-3.0-only`).
