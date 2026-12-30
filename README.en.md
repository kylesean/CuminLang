# CuminLang

An immersive media player and AI-native desktop language learning workspace.

English | [简体中文](./README.md) · [Documentation Site (GitHub Pages)](https://kylesean.github.io/CuminLang/) · [Changelog](./CHANGELOG.md)

![CuminLang Main Player](./docs/screenshots/player.png)

## Features

### Immersive Playback and Active Listening Training
- Local video/audio playback powered by bundled `FFmpeg` / `FFprobe`, browsable folder directories, a zero-wait built-in Demo Clip, and a YouTube import queue (`yt-dlp`) featuring audio-first lightweight imports, resume/retry, deterministic failure memory, and one-click proxy self-checks.
- Four-state subtitle mode (`Blind / EN / ZH / Bilingual`) and an active listening trio (hold `\` for progressive peek, `Q` slow replay with rate pill, blind listening), plus cinema playback dimming, zero-click implicit friction capture, a 10-second end-of-video light recap, floating desktop lyrics, and a global `?` shortcut cheat sheet.
- Dockable side transcript (left or right) with single-sentence loop, A-B repeat, playback speed controls, inline sentence editing/splitting/merging, and full-text search.

![Podcast Mode](./docs/screenshots/podcast.png)

### Smart Subtitle Engine and Offline Speech Recognition
- Powered by `whisper.cpp` (Vulkan GPU acceleration on Linux/Windows `x64` with single-process batch inference for long videos) and `sherpa-onnx` (cross-platform including Windows `arm64`), supporting progressive ASR preview tracks, audio-fingerprint caching, and upgraded English VoxCeleb speaker diarization.
- Non-destructive 3-layer track architecture (`L3 edited (.edited.srt) > L2 local ASR (.local.srt) > L1 original sidecar`) with content-level subtitle diagnostics and atomic SQLite migration of bookmarks, notes, and practice scores across track upgrades.
- Local semantic vector indexing (`EmbeddingGemma`) for fast context search across long transcripts.

### Practice Dock, Script Reader, and Context Studio
- Three-in-one Practice Dock (shadowing/dictation, A/B voice recording comparison, rhythm/beat mode) with a local ONNX GOP articulatory phoneme coach and connected-speech/weak-form hints, all operable eyes-free via keyboard shortcuts (`R`, `S`, `Space`, `V`, `P`, etc.).
- Book-style Script Reader featuring vocabulary difficulty highlighting, local high-frequency lexical chunk highlighting and `Shift` chunk selection, built-in ECDICT + **OEWN 2025+** English definitions, pure-local **MDict (`.mdx`)** / StarDict / CSV / SQLite dictionary import, bilingual Markdown study note export, and a streaming AI Study Copilot.
- Home page daily study session with upfront `i+1` readiness badges; Context Studio with original video-clip flashcards, FSRS spaced review persistence, and Anki export.
- On-demand `llama.cpp` local runtime paired with cloud AI providers (DeepSeek, OpenAI, Anthropic, Google, and custom OpenAI-compatible endpoints) routed per task.

![Practice Workbench](./docs/screenshots/practice.png)

![Script Reader and Dictionary](./docs/screenshots/reader.png)

### Theme System, Settings, and LAN Companion
- Seven curated Astryx `0.7.36` theme families (`Neutral`, `Stone`, `Gothic`, `Matcha`, `Y2K`, `Butter`, `Chocolate`) with unified scale tokens and light/dark/system modes.
- Reorganized 3×3 Settings navigation including a dedicated Learning & Playback page, proxy connectivity self-check, and storage breakdown.
- Built-in LAN server lets mobile browsers on the same network browse recent media and play subtitled content.

![Appearance Settings](./docs/screenshots/settings.png)

## Downloads and Supported Platforms

Download the latest release (currently `v1.1.0`) from [GitHub Releases](https://github.com/kylesean/CuminLang/releases):

| Platform | Architecture | Package Format | Notes |
| --- | --- | --- | --- |
| Windows | `x64` | `.msi` / `-Setup.exe` | Supports Vulkan-accelerated `whisper.cpp` and `sherpa-onnx` |
| Windows | `arm64` | `-Setup.exe` | Native ARM64 build; offline speech recognition uses `sherpa-onnx` |
| Linux | `x64` | `.deb` / `.rpm` / `.AppImage` | Supports Debian/Ubuntu, Fedora/RHEL, and universal AppImage with Vulkan acceleration |
| Arch Linux / Omarchy | `x86_64` | `.pkg.tar.zst` | Install directly via `sudo pacman -U cuminlang-*.pkg.tar.zst` |

> - **Linux Desktop Integration**: Desktop entries declare `StartupWMClass=cuminlang`.
> - **About macOS**: Because the maintainer has no Mac hardware for hands-on verification and no Apple Developer signing/notarization setup, official GitHub Releases no longer publish unsigned `.dmg` builds starting with `v1.1.0`. macOS (Apple Silicon) users can still build locally from source with `pnpm run make`.

## Development and Building from Source

Requirements:
- Node.js `22.22+` or `24.15+` (`.nvmrc` pins `22.23.4`; see `engines` in `package.json`)
- `pnpm` (`packageManager` pins `10.5.2`)

> **Windows Development Notes**:
> - Daily development, unit tests, E2E, and Squirrel (`-Setup.exe`) packaging do **not** require Visual Studio C++ Build Tools (native dependencies ship N-API prebuilds); only building `.msi` locally requires WiX Toolset v3.x.
> - If you use a local proxy, explicitly set `HTTP_PROXY` / `HTTPS_PROXY` (and `ELECTRON_GET_USE_PROXY=1` for Electron download) in your shell before running `pnpm run download` or first test run, as CLI downloaders do not read Windows registry proxy settings automatically.

```bash
# Install dependencies
pnpm install

# Download prebuilt media and offline ASR binaries for the current OS (FFmpeg, FFprobe, sherpa-onnx, whisper.cpp; llama.cpp installs on demand in-app)
pnpm run download

# Start the Electron development environment
pnpm start
```

Verification and packaging commands:

```bash
# Lint and typecheck
pnpm run lint
pnpm run typecheck

# Unit tests and smoke E2E suite
pnpm run test:run
pnpm run test:e2e:smoke

# Package installers for the current platform
pnpm run make
```

## Acknowledgments

- [solidSpoon/DashPlayer](https://github.com/solidSpoon/DashPlayer): CuminLang forked from upstream DashPlayer at commit [`2cf57c69`](https://github.com/solidSpoon/DashPlayer/commit/2cf57c694b0015b51730c0c03abdfbc141feaf8b) (2026-11-07) and has evolved independently starting from commit [`0bd93e61`](https://github.com/kylesean/CuminLang/commit/0bd93e61bcf70fbe94b2ae1a9ce28d25f3224e5e) (2026-11-07). Thanks to the original author for the foundational work.
- Additional third-party notices are listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## License

Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE).
