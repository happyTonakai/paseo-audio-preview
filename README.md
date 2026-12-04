# Audio Preview for Paseo

A Paseo plugin that opens audio files in a waveform panel and plays them: play, stop, tap-to-seek.
It lives in the file explorer like any other file panel, works on iOS, Android, web and Electron, and
keeps the audio work local to the daemon.

Rendered by: one file panel and three RPCs. No host changes.

## What it does

- **Panel for** `wav mp3 m4a aac flac ogg opus oga caf aiff aif weba`.
- **Waveform** computed by `ffmpeg` on the daemon host: decode to mono 8 kHz PCM, keep the peak of
  each slice, send one byte per bucket over RPC. A two hour file costs 600 bytes on the wire.
- **Format rescue.** The daemon decides per platform whether the bytes go to the player as they are,
  or as an ffmpeg-made AAC preview. `.ogg` plays directly on Android and web; on iOS it becomes
  `m4a`, because AVPlayer will not open Ogg. Files above 32 MB are always previewed, so a long
  stereo WAV does not have to cross the WebSocket whole. The extension of the preview file is chosen
  to match the codec: iOS reads the decoder from the extension, not from a MIME header.
- **Playback** through `client.playAudio`, which the plugin SDK already exposes.

## Playback is one clip at a time, and that is on purpose

`client.playAudio` plays its bytes to the end and cannot be cancelled: it feeds the queue that voice
playback uses, and the plugin API has no handle to stop it. So the panel plays clips and stops asking
for more (see `client/playback.ts`):

- Files up to 60 s go out as one clip, so short TTS takes have no seams.
- Longer files are cut into 15 s clips, requested from the daemon with `ffmpeg -ss`. The next clip's
  bytes are fetched while the current one plays, so the seam costs a decode, not a round trip.
- **Stop takes effect at the end of the current clip**, up to 15 s. There is no pause mid-clip, and
  no volume or speed control: the host owns none of those yet.
- A tap on the waveform jumps there once the current clip finishes.
- Leaving the panel does not stop the audio; the current clip plays out.

All of this disappears if the host ever ships a real `useAudioPlayer` hook. `host-patch/` holds the
patch that would do it — an SDK declaration, one re-export, and `web` / `native` implementations —
and is deliberately not applied.

## Requirements

- `ffmpeg` and `ffprobe` on the machine running the daemon:
  `brew install ffmpeg`, `apt install ffmpeg`, or `winget install ffmpeg`. Missing binaries surface
  as a panel error naming the binary; nothing else in Paseo is affected.
- A Paseo host new enough to have `client.playAudio`. Nothing else.

## Install

```bash
cd /Users/hanzerui/joyspace/github/paseo    # or any Paseo checkout
npm run cli -- plugin install /Users/hanzerui/joyspace/github/paseo-audio-preview
```

Then open an audio file from the file explorer and pick the Audio tab. After editing the plugin:

```bash
npm run cli -- plugin reload audio-preview
npm run cli -- plugin logs audio-preview
```

Directory plugins are compiled by the daemon on load; there is no build step and no bundler config.
The client bundle may import only `react`, `react-native`, `zod`, `@tanstack/react-query` and
`@getpaseo/plugin*`.

## Layout

```
paseo-plugin.json          manifest: id, name, requirements.paseo
index.server.ts            daemon half: registers the three RPCs
index.client.tsx           client half: registers the file panel, binds playAudio
shared/media.ts            zod contracts and the extension list
server/ffmpeg.ts           ffprobe, peak decoding, AAC/MP3 preview and clip encoding
server/plan.ts             per-platform playback plan: pass through or transcode, cached
server/audio.ts            RPC handlers: info, clip, peaks; caches
client/audio-panel.tsx     panel: queries, header, waveform, transport
client/playback.ts         clip sequencing on top of playAudio: stop, seek, position
client/host-audio.ts       module-scope binding of the context's playAudio
client/waveform.tsx        bars + tap-to-seek
test/smoke.ts              drives the real ffmpeg binaries end to end
host-patch/                NOT applied: the host SDK player this plugin would rather use
```

## Verify

```bash
npm run typecheck
npm run smoke   # generates fixtures with ffmpeg and exercises probe, peaks, previews, clips
```

`npm run smoke` needs `ffmpeg` locally. It checks a 2 s 48 kHz stereo tone for duration, sample rate
and channels; that 600 peak buckets actually contain signal; that WAV plays directly on web and Ogg
is transcoded to `audio/mp4` on iOS but not on Android; that a whole-file clip arrives as the
untouched `RIFF` bytes; that a 500 ms slice comes back as `audio/mpeg`; and that a clip past the end
of the file fails with a readable error.

## Not doing yet

Images and video. The daemon half is the generic part (probe, envelope, transcode, clip); the panel
and a `useMediaPlayer` with video surfaces would be the extension. Audio first, because the host
player is audio-only anyway.
