import { readFile } from "node:fs/promises";
import { CLIP_MIME_TYPE, encodeClip, readPeaks } from "./ffmpeg.js";
import { segmentMs } from "./settings.js";
import { planPlayback, type PlanRequest } from "./plan.js";

const PEAKS_CACHE_LIMIT = 128;
/** Below this there is no clip to encode: the request sits at or past the end of the file. */
const MIN_CLIP_MS = 40;
const peaks = new Map<string, Promise<Uint8Array>>();

export async function info(input: PlanRequest) {
  const plan = await planPlayback(input);
  return { ...plan.info, segmentMs: await segmentMs() };
}

/**
 * Bytes for one clip, base64 encoded: `client.playAudio` takes base64 and the plugin client has no
 * Buffer. A request covering the whole file hands the file over untouched, so a supported container
 * is never re-encoded just to be heard.
 */
export async function clip(input: PlanRequest & { startMs: number; lengthMs: number }) {
  const plan = await planPlayback(input);
  const totalMs = plan.info.durationMs;
  const startMs = Math.max(0, Math.min(input.startMs, totalMs));
  const lengthMs =
    input.lengthMs > 0 ? Math.min(input.lengthMs, totalMs - startMs) : totalMs - startMs;
  if (lengthMs < MIN_CLIP_MS) throw new Error("That position is outside the file.");

  if (startMs === 0 && lengthMs >= totalMs) {
    const bytes = await readFile(plan.sourcePath);
    return {
      base64: bytes.toString("base64"),
      mimeType: plan.info.playbackMimeType,
      startMs: 0,
      durationMs: totalMs,
    };
  }

  const bytes = await encodeClip(plan.sourcePath, startMs, lengthMs);
  return { base64: bytes.toString("base64"), mimeType: CLIP_MIME_TYPE, startMs, durationMs: lengthMs };
}

/** Peak envelope for the waveform. Decoding is the expensive part, so results are kept per version. */
export async function peaksFor(input: PlanRequest & { buckets: number }): Promise<Uint8Array> {
  const key = `${input.path}\u0000${input.modifiedAt}\u0000${input.buckets}`;
  const cached = peaks.get(key);
  if (cached) return cached;
  if (peaks.size >= PEAKS_CACHE_LIMIT) {
    const oldest = peaks.keys().next();
    if (!oldest.done) peaks.delete(oldest.value);
  }
  const pending = (async () => {
    const plan = await planPlayback(input);
    return readPeaks(input.path, plan.info.durationMs, input.buckets);
  })();
  peaks.set(key, pending);
  pending.catch(() => peaks.delete(key));
  return pending;
}
