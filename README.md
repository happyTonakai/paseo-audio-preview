# Audio Preview for Paseo

A Paseo plugin that opens audio files in a waveform panel and plays them: bounded previews, one-tap
listening, tap-to-seek, continuous play. It lives in the file explorer like any other file panel,
works on iOS, Android, web and Electron, and keeps the audio work local to the daemon.

Rendered by: one file panel and three RPCs. No host changes.

## What it does

- **Panel for** `wav mp3 m4a aac flac ogg opus oga caf aiff aif weba`.
- **Waveform** computed by `ffmpeg` on the daemon host: decode to mono 8 kHz PCM, keep the peak of
  each slice, send one byte per bucket over RPC. A two hour file costs 600 bytes on the wire.
- **Facts** from `ffprobe`: container, codec, sample rate, channels, bitrate, file size, length.
  `Size` is the file on disk, which is not the same as `byteLength` — that one is what the player
  receives, so it shrinks when the daemon transcodes. Missing fields are omitted, not shown as dashes:
  an audio stream does not have to declare them.
- **Format rescue.** The daemon decides per platform whether the bytes go to the player as they are,
  or as an ffmpeg-made AAC preview. `.ogg` plays directly on Android and web; on iOS it becomes
  `m4a`, because AVPlayer will not open Ogg. Files above 32 MB are always previewed, so a long
  stereo WAV does not have to cross the WebSocket whole. The extension of the preview file is chosen
  to match the codec: iOS reads the decoder from the extension, not from a MIME header.
- **Playback** through `client.playAudio`, which the plugin SDK already exposes: one play/stop button,
  the whole file in 5 s clips, and space as the keyboard toggle on web and Electron.

## Playback is one clip at a time, and that is on purpose

`client.playAudio` plays its bytes to the end and cannot be cancelled: it feeds the queue that voice
playback uses, and the plugin API has no handle to stop it. So the panel plays clips and stops asking
for more (see `client/playback.ts`).

Play (`▶`) chains clips, and the clip length *is* the stop latency:

- A file no longer than one segment goes out whole, so short takes have no seams.
- Longer files are cut into segments, requested from the daemon with `ffmpeg -ss`. The next clip's
  bytes are fetched while the current one plays, so the seam costs a decode, not a round trip.
- **Stop takes effect at the end of the current clip**, i.e. up to one segment.
- A tap on the waveform jumps there once the current clip finishes.
- There is no pause mid-clip, and no volume or speed control: the host owns none of those yet.
- Space toggles play/stop on web and Electron. Nothing in the plugin API can register a shortcut, so
  `client/keyboard.ts` listens on `window` directly; it ignores text fields, modifiers and repeats,
  and on a phone there is no keyboard to bind. File tabs are *retained* — opening another file keeps
  this panel mounted with `display: none` — so a panel only answers when its own container is still
  displayed, which is what stops space from playing a file you closed. Two visible panels (split
  view): the last one the pointer touched wins.
- Leaving the panel does not stop the audio; the current clip plays out.

The segment length is the only lever on stop latency, and it doubles as the seam budget: every
boundary is a fresh player, which is audible silence between two clips that are otherwise
contiguous. 5 s is where those costs cross, decided by ear — at 1 s you hear a break at every
boundary, at 30 s "stop" feels dead.

To retune without restarting the daemon, write `$PASEO_HOME/audio-preview.json`:

```json
{ "segmentMs": 2000 }
```

Default 5000, clamped to 1000–300000, read on every `audio.info`, so the next panel open picks it up.
`PASEO_AUDIO_SEGMENT_MS` in the daemon's environment overrides the file.

All of this disappears if the host exposes cancellation, and it is closer than it looks. The app's
audio queue already has `stop()` and `clearQueue()`, and every queued clip carries its own
`AbortController` (`packages/app/src/audio/playback.ts`; `AudioEngine` declares both methods). What is
missing is only the SDK surface: plugins are handed `Pick<AudioEngine, "play">`
(`packages/app/src/plugins/client-runtime.ts`), so no handle and no signal reach them. Exposing
`stop` there would reduce this panel's sequencing to a few lines.

## Requirements

- `ffmpeg` and `ffprobe` on the machine running the daemon:
  `brew install ffmpeg`, `apt install ffmpeg`, or `winget install ffmpeg`. Missing binaries surface
  as a panel error naming the binary; nothing else in Paseo is affected.
- A Paseo host new enough to have `client.playAudio`. Nothing else.

## Install

From the local checkout, which is what you want while developing:

```bash
paseo plugin install /path/to/paseo-audio-preview
paseo plugin reload audio-preview   # after editing daemon or client code
paseo plugin logs audio-preview
```

From the Git repository, which is what you want on every other host:

```bash
paseo plugin install git:happyTonakai/paseo-audio-preview
paseo plugin update audio-preview
```

`git:` installs run the manifest's `build` step (`npm ci --omit=dev`, only `zod` at runtime). They
clone **on the daemon host** and the daemon reads runtime files from that clone, so the host needs
`git`, `node` and network access; a private fork would also need credentials there. Directory
installs are not uploaded: the daemon stats the path, so it must exist on the daemon host too. Add `--host <endpoint>` only when you are not already on
that machine — `ssh://user@host?daemonPort=6767` tunnels to its daemon.

Then open an audio file from the file explorer and pick the Audio tab.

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
server/settings.ts         segment length: the panel's only lever on stop latency
server/audio.ts            RPC handlers: info, clip, peaks; caches
client/audio-panel.tsx     panel: queries, header, waveform, transport
client/playback.ts         clip sequencing on top of playAudio: stop, seek, position
client/keyboard.ts         space to play/stop, a DOM listener because there is no shortcut API
client/host-audio.ts       module-scope binding of the context's playAudio
client/waveform.tsx        bars + tap-to-seek
test/smoke.ts              drives the real ffmpeg binaries end to end
```

## Verify

```bash
npm run typecheck
npm run smoke   # generates fixtures with ffmpeg and exercises probe, peaks, previews, clips
```

`npm run smoke` needs `ffmpeg` locally. It checks a 2 s 48 kHz stereo tone for duration, sample rate
and channels; that 600 peak buckets actually contain signal; that WAV plays directly on web and Ogg
is transcoded to `audio/mp4` on iOS but not on Android; that a whole-file clip arrives as the
untouched `RIFF` bytes; that a 500 ms slice comes back as `audio/mpeg`; that a clip past the end of
the file fails with a readable error; and that the segment setting reads the default, the clamp and
both overrides. It points `PASEO_HOME` at a temp directory so it never reads your real config.

## Not doing yet

Images and video. The daemon half is the generic part (probe, envelope, transcode, clip); the panel
and a `useMediaPlayer` with video surfaces would be the extension. Audio first, because the host
player is audio-only anyway.

## License

MIT. `paseo-audio-preview` is a plugin: it depends on the Paseo plugin SDK and host APIs, which stay
under their own license. No Paseo source lives in this repository.
