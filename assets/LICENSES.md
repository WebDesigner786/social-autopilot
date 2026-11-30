# Bundled Asset Licenses

All bundled media assets in `assets/` use permissive, commercially safe open licenses so they can be used commercially and non-commercially across Instagram Reels, YouTube Shorts, LinkedIn, Facebook, and X without Content ID claims or licensing fees:
- **Background music (`assets/music/`):** strictly **CC0 1.0 Universal (Public Domain Dedication)**.
- **Caption fonts (`assets/fonts/`):** **SIL Open Font License 1.1 (OFL-1.1)** with full license text bundled alongside the font.

## Background Music (`assets/music/`)

| File | Title | Duration / Format | License | Provenance |
| --- | --- | --- | --- | --- |
| `assets/music/soft-horizon.wav` | Soft Horizon | 16s seamless loop, 22.05 kHz 16-bit PCM WAV | **CC0 1.0 Universal (Public Domain)** | Original procedural ambient chord bed synthesized in-repo by `scripts/generate-cc0-music.ts` with zero third-party samples. Dedicated to the public domain under CC0 1.0. |
| `assets/music/pulse-minimal.wav` | Pulse Minimal | 12s seamless loop, 22.05 kHz 16-bit PCM WAV | **CC0 1.0 Universal (Public Domain)** | Original procedural minimal tech-pluck & warm bass bed synthesized in-repo by `scripts/generate-cc0-music.ts` with zero third-party samples. Dedicated to the public domain under CC0 1.0. |

## Bundled Fonts (`assets/fonts/`)

| File | Font Family | Coverage / Format | License | Provenance |
| --- | --- | --- | --- | --- |
| `assets/fonts/NotoNaskhArabic.ttf` | Noto Naskh Arabic | Variable weight TrueType font (307,592 bytes) with full Arabic & Urdu glyphs (`پ چ ژ ڈ ڑ ں ہ ے ٹ گ ھ ۂ ۃ ۔ ؟`) | **SIL Open Font License 1.1 (OFL-1.1)** (full text in `assets/fonts/OFL.txt`) | Copyright 2022 The Noto Project Authors (`https://github.com/notofonts/arabic`), downloaded from Google Fonts (`https://github.com/google/fonts/blob/main/ofl/notonaskharabic/NotoNaskhArabic%5Bwght%5D.ttf`). Used by `ffmpeg` `libass` (`fontsdir=assets/fonts`) for right-to-left Urdu burned-in captions. |

## Adding Additional Tracks

If you add external royalty-free tracks to `assets/music/`:
1. Verify the track is explicitly licensed **CC0 1.0 Universal** or **Public Domain** (for example, verified CC0 releases on FreePD or Musopen Public Domain — avoid CC-BY-NC, YouTube-only licenses, or Content ID-registered tracks).
2. Add a row to the table above recording the filename, author/source URL, exact license, and verification date before committing.
3. Select a specific track at render time via `VIDEO_MUSIC_TRACK` or `--music <filename-or-path>`.
