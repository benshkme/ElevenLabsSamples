# ElevenLabs Voice Samples

Generates an MP3 file for each ElevenLabs voice available through the Kaltura Avatar SDK. Each file contains the voice saying:

> "Hello! It's great to meet you—I'm here to make your experience smooth and enjoyable."

## How it works

For each voice ID you provide the app:
1. Creates a hidden Kaltura Avatar WebRTC session using that voice
2. Calls `sayText()` and records the audio track via `MediaRecorder`
3. Converts the recording to MP3 (via `@breezystack/lamejs`)
4. Downloads the file as `{voiceId}.mp3`

Sessions run one at a time with a short gap between them to avoid rate limits.

## Usage

```bash
npm install
npm run dev
```

Open http://localhost:5173, then fill in:

| Field | Description |
|---|---|
| **Kaltura Session (KS)** | Your KS token |
| **Avatar ID** | Any valid avatar ID (needed to start the session — the video is hidden) |
| **Voice IDs** | One voice ID per line. `eself-` IDs are automatically skipped (not supported). |

Click **Generate Samples** — files download to your browser's Downloads folder as each one completes.

## Notes

- Requires a browser with WebRTC support (Chrome, Edge, Firefox, Safari 14+)
- `eself-` (voice clone) IDs are not supported by the current SDK version
- If a voice fails, it shows an error in the list and the remaining voices continue processing
