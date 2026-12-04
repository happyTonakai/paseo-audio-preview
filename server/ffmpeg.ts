import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const MAX_STDERR_CHARS = 8000;

export class FfmpegMissingError extends Error {
  constructor(binary: string) {
    super(`${binary} is not installed on this host. Install FFmpeg to preview audio.`);
    this.name = "FfmpegMissingError";
  }
}

function run(
  binary: string,
  args: readonly string[],
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "ENOENT" ? new FfmpegMissingError(binary) : error);
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve({ stdout: Buffer.concat(chunks), stderr });
        return;
      }
      const tail = stderr.trim().split("\n").slice(-3).join(" | ");
      reject(new Error(`${binary} exited ${signal ?? code}: ${tail || "no output"}`));
    });
  });
}

export interface AudioProbe {
  durationMs: number;
  sampleRate: number | null;
  channels: number | null;
  codec: string | null;
  bitRate: number | null;
  format: string | null;
  audioStreams: number;
}

interface FfprobeStream {
  codec_name?: string;
  sample_rate?: string;
  channels?: number;
  bit_rate?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string; bit_rate?: string; format_name?: string };
}

function positiveNumber(value: string | number | undefined): number | null {
  const parsed = typeof value === "number" ? value : Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export async function probeAudio(file: string): Promise<AudioProbe> {
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "a",
    "-show_entries",
    "stream=codec_name,sample_rate,channels,bit_rate:format=duration,bit_rate,format_name",
    "-of",
    "json",
    file,
  ]);
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(stdout.toString("utf8")) as FfprobeOutput;
  } catch {
    throw new Error("ffprobe returned unreadable output for this file.");
  }
  const streams = parsed.streams ?? [];
  const stream = streams[0];
  const audioStreams = streams.length;
  if (!stream) throw new Error("This file has no audio stream.");
  const durationSeconds = positiveNumber(parsed.format?.duration);
  if (durationSeconds === null) throw new Error("ffprobe could not determine the audio duration.");
  return {
    durationMs: Math.round(durationSeconds * 1000),
    sampleRate: positiveNumber(stream.sample_rate),
    channels: stream.channels ?? null,
    codec: stream.codec_name ?? null,
    bitRate: positiveNumber(stream.bit_rate) ?? positiveNumber(parsed.format?.bit_rate),
    format: parsed.format?.format_name ?? null,
    audioStreams,
  };
}

/**
 * Peak envelope as one byte per bucket, 0-255. Decodes to mono PCM at `sampleRate` and streams it,
 * so a long file never sits in memory.
 */
export async function readPeaks(
  file: string,
  durationMs: number,
  buckets: number,
  sampleRate = 8000,
): Promise<Uint8Array> {
  const totalSamples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const perBucket = Math.max(1, Math.ceil(totalSamples / buckets));
  const peaks = new Uint8Array(buckets);
  const child = spawn(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      "-f",
      "s16le",
      "-",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString("utf8");
  });

  let index = 0;
  let carry: Buffer | null = null;
  child.stdout.on("data", (chunk: Buffer) => {
    const buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
    const usable = buffer.length - (buffer.length % 2);
    for (let offset = 0; offset < usable; offset += 2) {
      const sample = Math.abs(buffer.readInt16LE(offset));
      const bucket = Math.min(buckets - 1, Math.floor(index / perBucket));
      index += 1;
      if (sample > peaks[bucket]) peaks[bucket] = Math.min(255, sample >> 7);
    }
    carry = buffer.subarray(usable);
  });

  await new Promise<void>((resolve, reject) => {
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "ENOENT" ? new FfmpegMissingError("ffmpeg") : error);
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      const tail = stderr.trim().split("\n").slice(-3).join(" | ");
      reject(new Error(`ffmpeg exited ${signal ?? code}: ${tail || "no output"}`));
    });
  });

  return peaks;
}

/** MP3 covers every clip the panel asks for: no container index to seek, decodable on all platforms. */
export const CLIP_MIME_TYPE = "audio/mpeg";

const CLIP_SECONDS = (milliseconds: number) => (milliseconds / 1000).toFixed(3);

/**
 * One slice of a file as MP3 bytes on stdout. `-ss` sits before `-i` so ffmpeg seeks by index
 * instead of decoding from the top: hopping to the middle of an hour-long file costs milliseconds.
 *
 * Slicing exists because the host's `playAudio` cannot be cancelled once it starts, so playback is
 * driven one short clip at a time (see client/playback.ts).
 */
export async function encodeClip(
  file: string,
  startMs: number,
  lengthMs: number,
): Promise<Buffer> {
  const { stdout } = await run("ffmpeg", [
    "-v",
    "error",
    "-nostdin",
    "-ss",
    CLIP_SECONDS(startMs),
    "-t",
    CLIP_SECONDS(lengthMs),
    "-i",
    file,
    "-map",
    "0:a:0",
    "-vn",
    "-c:a",
    "libmp3lame",
    "-q:a",
    "5",
    "-f",
    "mp3",
    "-",
  ]);
  if (stdout.length === 0) throw new Error("ffmpeg produced an empty audio clip.");
  return stdout;
}

/**
 * Encodes a playable AAC (or MP3) copy for containers the client platform cannot decode, and for
 * files too large to hand to the player whole. The extension must match the codec: iOS picks the
 * AVPlayer decoder from the URL's path extension.
 */
export async function transcodePreview(file: string, outputDir: string, key: string): Promise<string> {
  await mkdir(outputDir, { recursive: true });
  const attempts = [
    { extension: "m4a", args: ["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"] },
    { extension: "mp3", args: ["-c:a", "libmp3lame", "-q:a", "4"] },
  ] as const;
  const errors: string[] = [];
  for (const attempt of attempts) {
    const output = path.join(outputDir, `${key}.${attempt.extension}`);
    try {
      await run("ffmpeg", [
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-i",
        file,
        "-map",
        "0:a:0",
        "-vn",
        ...attempt.args,
        output,
      ]);
      return output;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(`ffmpeg could not build an audio preview: ${errors.join(" | ")}`);
}
