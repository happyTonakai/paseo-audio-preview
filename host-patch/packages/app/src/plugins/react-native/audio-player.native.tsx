import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";
import type { PluginAudioPlayer, PluginAudioSource } from "@getpaseo/plugin/client/ui";

interface Snapshot {
  status: PluginAudioPlayer["status"];
  error: string | null;
  playing: boolean;
  positionMs: number;
  durationMs: number;
}

/** The subset of expo-audio's playback status this hook reads. */
interface StatusEvent {
  playbackState?: string;
  isLoaded?: boolean;
  duration?: number;
  currentTime?: number;
  playing?: boolean;
}

const IDLE: Snapshot = { status: "idle", error: null, playing: false, positionMs: 0, durationMs: 0 };

// AVPlayer picks its decoder from the file extension, so the temp file's name must match the MIME
// type the plugin sent. Keep this table in step with `packages/app/src/audio/audio-engine.native.ts`.
const FILE_EXTENSIONS: Record<string, string> = {
  "audio/aac": "aac",
  "audio/aiff": "aiff",
  "audio/flac": "flac",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-caf": "caf",
  "audio/x-wav": "wav",
};

let nextFileId = 0;

/**
 * Native audio for plugin surfaces. expo-audio plays URIs, so the bytes are written to a cache file
 * first and removed when the source changes or the surface unmounts.
 */
export function useAudioPlayer(source: PluginAudioSource | null): PluginAudioPlayer {
  const bytes = source?.bytes ?? null;
  const mimeType = source?.mimeType ?? null;
  const durationHintMs = source?.durationHintMs ?? 0;

  const [snapshot, setSnapshot] = useState<Snapshot>(IDLE);
  const playerRef = useRef<AudioPlayer | null>(null);
  const rateRef = useRef(1);

  useEffect(() => {
    if (!bytes || !mimeType) {
      setSnapshot(IDLE);
      return;
    }
    let disposed = false;
    let subscription: { remove(): void } | null = null;
    let player: AudioPlayer | null = null;
    let file: File | null = null;

    setSnapshot({ status: "loading", error: null, playing: false, positionMs: 0, durationMs: durationHintMs });

    const start = async () => {
      // A capture session owns the audio session while it is active; file playback alone must not
      // initialize the microphone.
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: false,
        interruptionMode: "duckOthers",
        interruptionModeAndroid: "duckOthers",
      });
      if (disposed) return;
      const bare = mimeType.split(";")[0]?.trim() ?? "";
      const extension = FILE_EXTENSIONS[bare] ?? "audio";
      file = new File(Paths.cache, `paseo-plugin-audio-${Date.now()}-${nextFileId++}.${extension}`);
      file.write(bytes);
      player = createAudioPlayer(file.uri, { updateInterval: 100 });
      playerRef.current = player;
      subscription = player.addListener("playbackStatusUpdate", (status: StatusEvent) => {
        if (status.playbackState === "error" || status.playbackState === "failed") {
          setSnapshot({
            status: "error",
            error: "This audio could not be decoded on this platform.",
            playing: false,
            positionMs: 0,
            durationMs: 0,
          });
          return;
        }
        setSnapshot({
          status: status.isLoaded ? "ready" : "loading",
          error: null,
          playing: status.playing ?? false,
          positionMs: (status.currentTime ?? 0) * 1000,
          durationMs: (status.duration ?? 0) * 1000 || durationHintMs,
        });
      });
    };

    void start().catch((error: unknown) => {
      if (disposed) return;
      setSnapshot({
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        playing: false,
        positionMs: 0,
        durationMs: 0,
      });
    });

    return () => {
      disposed = true;
      subscription?.remove();
      player?.remove();
      playerRef.current = null;
      if (file?.exists) file.delete();
    };
  }, [bytes, mimeType, durationHintMs]);

  const play = useCallback(() => {
    playerRef.current?.play();
  }, []);
  const pause = useCallback(() => {
    playerRef.current?.pause();
  }, []);
  const seek = useCallback((positionMs: number) => {
    const player = playerRef.current;
    if (!player?.isLoaded) return;
    player.seekTo(Math.max(0, positionMs) / 1000);
  }, []);
  const setRate = useCallback((rate: number) => {
    rateRef.current = rate;
    playerRef.current?.setPlaybackRate(rate);
  }, []);

  return useMemo(
    () => ({ ...snapshot, play, pause, seek, setRate }),
    [snapshot, play, pause, seek, setRate],
  );
}
