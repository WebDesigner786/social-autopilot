# Avatar Lane — Honest Limits & Manual Clip Hook

## What Is NOT Possible for Free on GitHub Actions

Realistic **AI talking-head avatars** (lip-synced photorealistic presenter videos generated from a still photo + audio track) are **not** achievable for free inside a zero-infrastructure GitHub Actions pipeline:

1. **Hosted AI Avatar APIs (HeyGen, D-ID, Synthesia, Hedra, Tavus):**
   - Free tiers either restrict API access entirely, apply prominent watermarks, cap output to a few trial seconds/month, or require paid credit plans.
   - None offer an unrestricted, unwatermarked, free automated API suitable for recurring CI runs.
2. **Open-Source Lip-Sync / Talking-Head Models (SadTalker, MuseTalk, Wav2Lip, LivePortrait, Hallo2):**
   - Require **8–24 GB NVIDIA CUDA GPU VRAM** and **3–15 GB** of model weights.
   - Standard free GitHub Actions `ubuntu-latest` runners are **CPU-only** (4 vCPUs, 16 GB RAM, 14 GB free disk). Running diffusion/neural talking-head inference on CPU takes **30–90+ minutes per 30-second clip** (exceeding practical workflow limits) or fails out-of-memory, and lightweight CPU-only models produce visibly uncanny mouth artifacts that hurt credibility more than a clean screen-walkthrough + real voiceover.

Because `social-autopilot` strictly follows a **zero-infrastructure, zero-paid-APIs** rule, automated videos intentionally focus on what *does* look sharp for free: live Playwright walkthroughs inside studio device frames, smooth zooms, large word-by-word captions, `-16 LUFS` neural voiceover, ducked CC0 music, and branded intro/outro plates with your static avatar (`m-abdullah.me`).

---

## How to Add a Manual Talking-Head / Webcam Clip Later (Built-In Hook)

`src/video.ts` already includes a built-in **picture-in-picture (PiP) avatar clip hook** so you can record a quick 15–40s talking-head clip on your phone/webcam (or generate one externally whenever you want) and drop it directly into the compositor with zero code changes.

### Option A — Per-Repository Auto-Discovery
Place your clip at:
```text
media/<repo-name>/avatar.mp4
```
`npm run video -- <repo-name>` automatically detects `media/<repo-name>/avatar.mp4` and composites it cleanly.

### Option B — Reusable Brand Intro/Overlay Clip
Place a reusable clip at `brand/avatar-clip.mp4`, or pass it explicitly via CLI or environment variable:
```bash
npm run video -- wasooli --avatar-clip path/to/my-talking-head.mp4
```
```env
VIDEO_AVATAR_CLIP=path/to/my-talking-head.mp4
```

### Recommended Clip Specs
| Property | Recommendation |
| --- | --- |
| Format / Codec | MP4 (`H.264`, `yuv420p`, 30 fps) |
| Framing | Centered face/shoulders in a 1:1 square or portrait crop (the compositor crops to square and applies a clean circular mask automatically) |
| Resolution | `480x480` to `720x720` (automatically scaled to `240x240` PiP on vertical `1080x1920` and `220x220` on landscape `1920x1080`) |
| Placement | Bottom-left safe zone above Reels UI chrome and captions (`x=56, y=1296` vertical; `x=64, y=740` landscape) |
| Audio | Muted during PiP composition by default (voiceover audio from `media/<repo>/voice.mp3` drives the narration and captions). If you record your own live voice in the clip instead of TTS, extract its audio to `media/<repo>/voice.mp3` normalized to `-16 LUFS` (`ffmpeg -i avatar.mp4 -af loudnorm=I=-16:TP=-1.5:LRA=11 media/<repo>/voice.mp3`) and re-run `npm run video -- <repo>`. |

### Future Extension Ideas (If You Later Want Full-Screen Bookends)
If you want your manual clip to play **full-screen** for the opening 3s hook or closing 3s CTA instead of circular PiP:
- Swap `introImagePath` or `outroImagePath` in `buildMainCompositionArgs` (`src/video.ts`) with a trimmed `-i <clip>` segment before the `xfade` concat stage.
- Keep `ass=filename='...'` at the final stage so captions stay synced across both the presenter clip and the live screen walkthrough.
