import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

/** Extensions the file panel claims. Lowercase, no dot. */
export const AUDIO_EXTENSIONS = [
  "aac",
  "aif",
  "aiff",
  "caf",
  "flac",
  "m4a",
  "mp3",
  "oga",
  "ogg",
  "opus",
  "wav",
  "weba",
] as const;

/** The client platform decides which containers the OS decoder can play. */
export const AudioPlatformSchema = z.enum(["ios", "android", "web"]);
export type AudioPlatform = z.infer<typeof AudioPlatformSchema>;

/**
 * Identity of the file version the client is looking at. The daemon re-stats the path, so a stale
 * `modifiedAt` never serves a plan for content that changed underneath.
 */
export const AudioFileInputSchema = z.object({
  path: z.string().min(1),
  modifiedAt: z.string(),
});

export const AudioInfoSchema = z.object({
  durationMs: z.number().nonnegative(),
  sampleRate: z.number().int().positive().nullable(),
  channels: z.number().int().positive().nullable(),
  codec: z.string().nullable(),
  bitRate: z.number().nonnegative().nullable(),
  /** ffprobe's `format_name`; may list several containers, e.g. `matroska,webm`. */
  format: z.string().nullable(),
  /** MIME type the host player must be handed with the bytes. */
  playbackMimeType: z.string().min(1),
  /** Size of the file on disk, even when playback uses a transcoded preview. */
  sourceByteLength: z.number().int().nonnegative(),
  /** Size of the bytes the player will actually receive: the file, or the preview. */
  byteLength: z.number().int().nonnegative(),
  /** True when the bytes are an ffmpeg-produced preview rather than the file itself. */
  transcoded: z.boolean(),
  /** Why the file was transcoded, for the panel's subtitle. */
  transcodeReason: z.enum(["unsupported", "too_large", "multi_stream"]).nullable(),
  /**
   * Daemon-side playback granularity. The panel never plays more than this in one clip, so it is
   * both the longest gap between clips and the worst-case delay before "stop" is heard. Tuned with
   * `PASEO_AUDIO_SEGMENT_MS`.
   */
  segmentMs: z.number().int().positive(),
});

export type AudioInfo = z.infer<typeof AudioInfoSchema>;

export const audioInfo = defineRpc({
  name: "audio.info",
  input: AudioFileInputSchema.extend({ platform: AudioPlatformSchema }),
  output: AudioInfoSchema,
});

/**
 * One playable clip, base64 encoded because `client.playAudio` takes base64 and the plugin client
 * has no Buffer or btoa on Hermes. `startMs: 0` with a length covering the file returns the file
 * itself, untranscoded.
 */
export const AudioClipSchema = z.object({
  base64: z.string().min(1),
  mimeType: z.string().min(1),
  startMs: z.number().nonnegative(),
  /** Length of this clip, not of the file. */
  durationMs: z.number().nonnegative(),
});

export type AudioClip = z.infer<typeof AudioClipSchema>;

export const audioClip = defineRpc({
  name: "audio.clip",
  input: AudioFileInputSchema.extend({
    platform: AudioPlatformSchema,
    startMs: z.number().nonnegative(),
    /** 0 means "to the end of the file". */
    lengthMs: z.number().nonnegative(),
  }),
  output: AudioClipSchema,
});

export const audioPeaks = defineRpc({
  name: "audio.peaks",
  input: AudioFileInputSchema.extend({
    platform: AudioPlatformSchema,
    buckets: z.number().int().min(16).max(4000),
  }),
  output: z.instanceof(Uint8Array),
});
