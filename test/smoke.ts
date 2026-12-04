/**
 * Smoke test against the real binaries: generates fixtures with ffmpeg, then drives the same code
 * the daemon plugin runs. Run with `npm run smoke`.
 */
import { execFile } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { probeAudio, readPeaks } from "../server/ffmpeg";
import { planPlayback } from "../server/plan";
import { clip, info } from "../server/audio";

const run = promisify(execFile);
const root = path.join(os.tmpdir(), "paseo-audio-preview-smoke");
// The segment config resolves under PASEO_HOME; never read the developer's real one.
process.env.PASEO_HOME = root;
delete process.env.PASEO_AUDIO_SEGMENT_MS;

function check(label: string, condition: boolean, detail = ""): void {
  if (!condition) throw new Error(`FAIL ${label} ${detail}`);
  console.log(`ok   ${label} ${detail}`);
}

async function fixture(name: string, args: string[]): Promise<string> {
  const target = path.join(root, name);
  await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", ...args, target]);
  return target;
}

await mkdir(root, { recursive: true });
const wav = await fixture("tone.wav", ["-i", "sine=frequency=440:duration=2", "-ac", "2", "-ar", "48000", "-af", "volume=10"]);
const ogg = await fixture("tone.ogg", ["-i", "sine=frequency=440:duration=2", "-af", "volume=10", "-c:a", "libopus"]);
const modifiedAt = String((await stat(wav)).mtimeMs);

const probe = await probeAudio(wav);
check("probe duration", Math.abs(probe.durationMs - 2000) < 60, `${probe.durationMs}ms`);
check("probe sample rate", probe.sampleRate === 48000, String(probe.sampleRate));
check("probe channels", probe.channels === 2, String(probe.channels));

const peaks = await readPeaks(wav, probe.durationMs, 600);
check("peaks length", peaks.length === 600, String(peaks.length));
const loudest = Math.max(...peaks);
check("peaks have signal", loudest > 150, `max=${loudest}`);
check("peaks start audible", peaks[10] > 100, `${peaks[10]}`);

const webWav = await planPlayback({ path: wav, modifiedAt, platform: "web" });
check("wav plays directly on web", webWav.info.transcoded === false);
// The file's own size, not the number of bytes the player receives: they differ after transcoding.
const wavBytes = (await stat(wav)).size;
check("source size is the file", webWav.info.sourceByteLength === wavBytes, String(webWav.info.sourceByteLength));
check("source size matches web bytes", webWav.info.byteLength === wavBytes);
check("wav mime", webWav.info.playbackMimeType === "audio/wav", webWav.info.playbackMimeType);

// The panel's only lever on stopping: it must ride along with every plan, clamped to something sane.
const wavInfo = await info({ path: wav, modifiedAt, platform: "web" });
check("default segment", wavInfo.segmentMs === 5_000, String(wavInfo.segmentMs));
// Read at RPC time, not baked into the cached plan, so one daemon can be retuned without a restart.
process.env.PASEO_AUDIO_SEGMENT_MS = "250";
const tiny = await info({ path: ogg, modifiedAt, platform: "ios" });
check("segment clamped up", tiny.segmentMs === 1_000, String(tiny.segmentMs));
process.env.PASEO_AUDIO_SEGMENT_MS = "1000";
const second = await info({ path: ogg, modifiedAt, platform: "ios" });
check("segment override honoured", second.segmentMs === 1_000, String(second.segmentMs));
delete process.env.PASEO_AUDIO_SEGMENT_MS;
// The file is the override for a daemon you do not restart; env still wins over it.
await writeFile(path.join(root, "audio-preview.json"), '{"segmentMs": 3000}');
const fromFile = await info({ path: ogg, modifiedAt, platform: "ios" });
check("segment from config file", fromFile.segmentMs === 3_000, String(fromFile.segmentMs));
process.env.PASEO_AUDIO_SEGMENT_MS = "2000";
const envWins = await info({ path: ogg, modifiedAt, platform: "ios" });
check("env beats config file", envWins.segmentMs === 2_000, String(envWins.segmentMs));
delete process.env.PASEO_AUDIO_SEGMENT_MS;
await rm(path.join(root, "audio-preview.json"), { force: true });

const iosOgg = await planPlayback({ path: ogg, modifiedAt, platform: "ios" });
check("ogg transcoded on ios", iosOgg.info.transcoded === true);
check("preview mime", iosOgg.info.playbackMimeType === "audio/mp4", iosOgg.info.playbackMimeType);
check("preview kind", iosOgg.info.transcodeReason === "unsupported", String(iosOgg.info.transcodeReason));
check("preview replaced path", iosOgg.sourcePath !== ogg, path.basename(iosOgg.sourcePath));
check("preview has bytes", iosOgg.info.byteLength > 1000, String(iosOgg.info.byteLength));
check(
  "source size survives transcoding",
  iosOgg.info.sourceByteLength === (await stat(ogg)).size,
  String(iosOgg.info.sourceByteLength),
);

const androidOgg = await planPlayback({ path: ogg, modifiedAt, platform: "android" });
check("ogg plays directly on android", androidOgg.info.transcoded === false);

const wholeClip = await clip({ path: wav, modifiedAt, platform: "web", startMs: 0, lengthMs: 0 });
const wholeBytes = Buffer.from(wholeClip.base64, "base64");
check("whole clip is the file", wholeClip.mimeType === "audio/wav", wholeClip.mimeType);
check("whole clip length", Math.abs(wholeClip.durationMs - 2000) < 60, `${wholeClip.durationMs}ms`);
check(
  "whole clip is not re-encoded",
  wholeBytes.subarray(0, 4).toString("ascii") === "RIFF",
  wholeBytes.subarray(0, 4).toString("ascii"),
);
check("whole clip size", wholeBytes.byteLength === webWav.info.byteLength, String(wholeBytes.byteLength));

const sliceClip = await clip({ path: wav, modifiedAt, platform: "ios", startMs: 1000, lengthMs: 500 });
const sliceBytes = Buffer.from(sliceClip.base64, "base64");
check("slice mime", sliceClip.mimeType === "audio/mpeg", sliceClip.mimeType);
check("slice start", sliceClip.startMs === 1000, String(sliceClip.startMs));
check("slice length", Math.abs(sliceClip.durationMs - 500) < 10, `${sliceClip.durationMs}ms`);
check("slice has bytes", sliceBytes.byteLength > 500, String(sliceBytes.byteLength));

const previewSlice = await clip({ path: ogg, modifiedAt, platform: "ios", startMs: 0, lengthMs: 500 });
check("slice of preview encodes", previewSlice.mimeType === "audio/mpeg", previewSlice.mimeType);

let outOfRange = "";
try {
  await clip({ path: wav, modifiedAt, platform: "web", startMs: 5000, lengthMs: 1000 });
} catch (error) {
  outOfRange = error instanceof Error ? error.message : String(error);
}
check("clip past the end fails", outOfRange.includes("outside the file"), outOfRange);

console.log("\nall smoke checks passed");
