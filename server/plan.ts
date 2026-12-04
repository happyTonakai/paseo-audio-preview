import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AudioInfo, AudioPlatform } from "../shared/media.js";
import { probeAudio, transcodePreview } from "./ffmpeg.js";

/** Above this the bytes never go to the player whole, even when the container is supported. */
const DIRECT_BYTES_LIMIT = 32 * 1024 * 1024;

/** Containers each platform's own decoder plays, keyed by lowercase extension.
 *
 * Only extensions whose MIME type `packages/app/src/audio/audio-engine.native.ts` maps to a file
 * extension belong here: on iOS and Android the temp file's suffix is what picks the decoder, so a
 * container the host cannot name must be transcoded even if the platform could play it. That is why
 * `caf`, `aiff` and `ogg` are missing on iOS.
 */
const DIRECT_PLAYABLE: Record<AudioPlatform, ReadonlySet<string>> = {
  web: new Set(["aac", "flac", "m4a", "mp3", "mp4", "oga", "ogg", "opus", "wav", "weba", "webm"]),
  ios: new Set(["aac", "flac", "m4a", "mp3", "mp4", "wav"]),
  android: new Set(["aac", "flac", "m4a", "mp3", "mp4", "oga", "ogg", "opus", "wav"]),
};

const MIME_BY_EXTENSION: Record<string, string> = {
  "3gp": "audio/3gpp",
  aac: "audio/aac",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  amr: "audio/amr",
  caf: "audio/x-caf",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  mp4: "audio/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  weba: "audio/webm",
  webm: "audio/webm",
};

const MIME_BY_ENCODED_EXTENSION: Record<string, string> = {
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
};

export interface PlaybackPlan {
  /** Path the daemon reads the bytes from: the file itself, or an ffmpeg preview. */
  readonly sourcePath: string;
  /** `segmentMs` is a daemon setting, not a file fact: `server/audio.ts` adds it. */
  readonly info: Omit<AudioInfo, "segmentMs">;
}

export interface PlanRequest {
  readonly path: string;
  readonly modifiedAt: string;
  readonly platform: AudioPlatform;
}

const plans = new Map<string, Promise<PlaybackPlan>>();
const PLANS_LIMIT = 64;

function previewDirectory(): string {
  return path.join(os.tmpdir(), "paseo-audio-preview");
}

function cacheKey(request: PlanRequest): string {
  return `${request.path}\u0000${request.modifiedAt}\u0000${request.platform}`;
}

function remember(key: string, plan: Promise<PlaybackPlan>): Promise<PlaybackPlan> {
  if (plans.size >= PLANS_LIMIT) {
    const oldest = plans.keys().next();
    if (!oldest.done) plans.delete(oldest.value);
  }
  plans.set(key, plan);
  plan.catch(() => plans.delete(key));
  return plan;
}

async function buildPlan(request: PlanRequest): Promise<PlaybackPlan> {
  const extension = path.extname(request.path).replace(/^\./, "").toLowerCase();
  const info = await stat(request.path);
  const probe = await probeAudio(request.path);
  const playableDirectly = DIRECT_PLAYABLE[request.platform].has(extension);
  const transcodeReason: AudioInfo["transcodeReason"] = !playableDirectly
    ? "unsupported"
    : probe.audioStreams > 1
      ? "multi_stream"
      : info.size > DIRECT_BYTES_LIMIT
        ? "too_large"
        : null;

  const shared = {
    durationMs: probe.durationMs,
    sampleRate: probe.sampleRate,
    channels: probe.channels,
    codec: probe.codec,
    bitRate: probe.bitRate,
    format: probe.format,
    sourceByteLength: info.size,
  };

  if (transcodeReason === null) {
    return {
      sourcePath: request.path,
      info: {
        ...shared,
        playbackMimeType: MIME_BY_EXTENSION[extension] ?? "application/octet-stream",
        byteLength: info.size,
        transcoded: false,
        transcodeReason: null,
      },
    };
  }

  const key = createHash("sha1")
    .update(`${request.path}\u0000${request.modifiedAt}\u0000${request.platform}`)
    .digest("hex")
    .slice(0, 20);
  const encoded = await transcodePreview(request.path, previewDirectory(), key);
  const encodedExtension = path.extname(encoded).replace(/^\./, "").toLowerCase();
  const encodedInfo = await stat(encoded);
  return {
    sourcePath: encoded,
    info: {
      ...shared,
      playbackMimeType:
        MIME_BY_ENCODED_EXTENSION[encodedExtension] ??
        MIME_BY_EXTENSION[encodedExtension] ??
        "application/octet-stream",
      byteLength: encodedInfo.size,
      transcoded: true,
      transcodeReason,
    },
  };
}

export function planPlayback(request: PlanRequest): Promise<PlaybackPlan> {
  const key = cacheKey(request);
  const existing = plans.get(key);
  if (existing) return existing;
  return remember(key, buildPlan(request));
}


