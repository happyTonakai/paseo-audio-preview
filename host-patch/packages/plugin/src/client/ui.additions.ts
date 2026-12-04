// Append to packages/plugin/src/client/ui.ts

export interface PluginAudioSource {
  /** Playable bytes: the file itself, or an ffmpeg-produced preview. */
  bytes: Uint8Array;
  /** Audio MIME type of those bytes. It picks the decoder, and the temp file's extension on iOS. */
  mimeType: string;
  /** Lets a panel draw a duration and a seekbar before the decoder reports one. */
  durationHintMs?: number;
}

export interface PluginAudioPlayer {
  status: "idle" | "loading" | "ready" | "error";
  /** Present when status is "error". */
  error: string | null;
  playing: boolean;
  /** Advances while playing. */
  positionMs: number;
  /** 0 until the decoder has parsed the bytes; prefer a duration hint until then. */
  durationMs: number;
  play(): void;
  pause(): void;
  /** Clamped to the duration. Ignored before the bytes are ready. */
  seek(positionMs: number): void;
  /** 1 is normal speed. */
  setRate(rate: number): void;
}

/**
 * Plays audio bytes for a plugin surface. Paseo owns the platform player: an `HTMLAudioElement` on
 * web, `expo-audio` on native, where the bytes are first written to a cache file.
 */
export declare function useAudioPlayer(source: PluginAudioSource | null): PluginAudioPlayer;
