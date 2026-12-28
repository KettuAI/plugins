# Dynamic Island (`sh.kettu.dynamic-island`)

Official Tier 3 native macOS plugin for Kettu. Renders a native Swift HUD anchored to the macOS
notch, the floating MacBook Pro pill cutout, or the top center of an external monitor's menu bar,
and talks to Kettu's main process over stdio JSON Lines (`ISLAND_PROTOCOL = 4`).

With several displays, the island follows the focused display by default (including same-app
window drags and clicks across displays). Users can also switch it to follow the mouse cursor or
pin it to a specific connected monitor in Dynamic Island's plugin settings; if a pinned monitor
disconnects, the island temporarily falls back to following window focus and returns once it
reconnects.

Because Dynamic Island lives in `KettuAI/plugins`, it is versioned, signed, notarized, and released
independently from Kettu's main desktop releases (`tag: dynamic-island-v<version>`). Kettu checks
for compatible updates via the signed channel manifest (`minProtocolVersion <= hostProtocol <= maxProtocolVersion`).

## Requests and long commands

The helper's `ready` lists what it can do beyond the protocol in `features`. With `wholeText`, Kettu
sends a request's whole text with a `whole` token. The card grows to show it, or opens it to scroll
through, and an option that allows the request works, and sends the token back as `seen`, only once
all of the text was on screen. Without it on either side, a request is drawn from the few lines
Kettu sends, and Kettu offers to allow only what fits them.

## Build & Test (Standalone, macOS)

No Electron, React, or Kettu main-repo checkout is required — only Node.js and Xcode / Command Line Tools:

```sh
# Run Swift unit tests (cutout detection, layout, animations, protocol)
node dynamic-island/test.mjs

# Build for this Mac's architecture (local development)
node dynamic-island/build.mjs dynamic-island/out

# Build universal (arm64 + x86_64) release binary
node dynamic-island/build.mjs dynamic-island/out --universal --name kettu-island-darwin-universal
```

## Local Development with Kettu

When developing Kettu locally in the `KettuAI` workspace, Kettu automatically picks up
`../plugins/dynamic-island/out/kettu-island` (or an explicit `KETTU_ISLAND_BIN` path).

Development debug flags via `KETTU_ISLAND_DEBUG` (comma-separated):

- `log`: log every row and request after each message
- `pill`: preview the floating pill cutout on any display (including `.rest` hover/click wake-up)
- `notch`: pin the island to a display with a physical cutout
- `floating`: draw as on a screen without a cutout
- `expand`: emit `expanded` after the first view
- `answer=<style>`: auto-answer each new request with the first option matching `<style>`
- `drive`: accept `debug` messages on stdin (`expand`, `click`, `collapse`, `answer`, `whole`, `scroll`)

Example:

```sh
KETTU_ISLAND_DEBUG=pill,log pnpm dev
```

## Syncing Agent Icons & Theme Tokens from Kettu

Static dark-theme tokens and pre-rendered agent marks live under `dynamic-island/assets/`. When Kettu
adds new agent marks or updates dark theme colors, refresh the snapshot from the `kettu/` repo:

```sh
cd ../kettu
node tools/build/export-island-assets.mjs ../plugins/dynamic-island/assets
```

## License

[AGPL-3.0](./LICENSE) (native macOS Swift helper `kettu-island` is licensed under `AGPL-3.0`).
