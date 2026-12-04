import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Playback granularity, in one place because it is the panel's only lever on stopping.
 *
 * `client.playAudio` plays a whole file and cannot be cancelled, so the panel chains clips and stops
 * by not asking for the next one. That makes this number the worst-case delay before "stop" is heard
 * — and every clip boundary is a player re-prepare, which is audible silence. Small is responsive and
 * choppy, large is smooth and slow to stop.
 *
 * 5s is where the two costs cross, measured by ear on a phone: 1s breaks the audio into audible
 * stutters at every player re-prepare, 30s leaves "stop" feeling dead. Two overrides, both read per
 * request so retuning needs no daemon restart:
 *
 * - `PASEO_AUDIO_SEGMENT_MS` in the daemon's environment.
 * - `{"segmentMs": 1000}` in `$PASEO_HOME/audio-preview.json`, for when the daemon is not yours to
 *   restart.
 */
const DEFAULT_SEGMENT_MS = 5_000;
/** Below a second a clip is mostly player setup, above five minutes nothing is worth waiting for. */
const MIN_SEGMENT_MS = 1_000;
const MAX_SEGMENT_MS = 300_000;

function configPath(): string {
  return path.join(process.env.PASEO_HOME ?? path.join(os.homedir(), ".paseo"), "audio-preview.json");
}

function clamp(value: number): number {
  return Math.round(Math.min(MAX_SEGMENT_MS, Math.max(MIN_SEGMENT_MS, value)));
}

async function fromConfigFile(): Promise<number | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(configPath(), "utf8"));
    const value = (parsed as { segmentMs?: unknown } | null)?.segmentMs;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    // Missing or unreadable config is the normal case.
    return null;
  }
}

export async function segmentMs(): Promise<number> {
  const fromEnv = Number(process.env.PASEO_AUDIO_SEGMENT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return clamp(fromEnv);
  return clamp((await fromConfigFile()) ?? DEFAULT_SEGMENT_MS);
}
