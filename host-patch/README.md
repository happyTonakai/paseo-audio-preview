# Host patch: a plugin-facing audio player

**Not applied, and the plugin does not need it.** `client.playAudio({ base64, mimeType })` exists in
the shipped SDK, so the plugin plays clips without any host change (see the README's "one clip at a
time"). This patch is what would remove that workaround: `playAudio` is whole-file and
fire-and-forget, with no seek, no pause, no position and no rate, and plugin bundles cannot import
`expo-audio` themselves.

Read it when the host grows a real player. Applying it means reverting `client/playback.ts` to a
handful of lines, which is the whole point of keeping the file separate.

Three edits, one new module per platform:

| File | Change |
| --- | --- |
| `packages/plugin/src/client/ui.ts` | export the `PluginAudioSource` / `PluginAudioPlayer` types and declare `useAudioPlayer` |
| `packages/app/src/plugins/react-native/ui.ts` | `export { useAudioPlayer } from "./audio-player";` |
| `packages/app/src/plugins/react-native/audio-player.web.tsx` | new, `<audio>` implementation |
| `packages/app/src/plugins/react-native/audio-player.native.tsx` | new, `expo-audio` implementation |

Copy the `.tsx` files from this directory to the same relative paths in the Paseo checkout, append
the declarations to `ui.ts`, then:

```bash
npm run build:client   # protocol + client declarations
npm run typecheck
npm run lint
```

Then delete `client/playback.ts`, drop `client/host-audio.ts`, and call the hook from
`client/audio-panel.tsx`.

## Why this shape

- **Bytes, not a URL.** Web blob URLs do not exist on native, and the daemon has no HTTP route for
  plugins, so the player takes bytes plus an explicit MIME type. The MIME type is what picks the
  decoder and the temp file's extension; the plugin's server RPC decides it per platform.
- **A hook, not a component.** The plugin draws the waveform itself and needs the playhead position
  to paint progress and to seek on tap. A host-drawn transport would make the waveform read-only.
- **Same contract on both platforms.** `positionMs`, `durationMs`, `status`, `play`, `pause`,
  `seek`, `setRate`. Web drives an `HTMLAudioElement`, native drives `expo-audio`.

## Verified and not verified

The repo's own `packages/app/src/audio/audio-engine.native.ts` and `file-playback.ts` prove
`createAudioPlayer`, `setAudioModeAsync`, `File`/`Paths.cache`, `file.write(bytes)` and
`player.addListener("playbackStatusUpdate", ...)` (`playbackState`, `isLoaded`, `didJustFinish`,
`duration`). `seekTo` and `setPlaybackRate` are used nowhere in this repo, so those two lines are the
part to check first if the patch misbehaves.
