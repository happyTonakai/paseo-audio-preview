import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Playback built on `client.playAudio`, which plays bytes to the end and cannot be cancelled. So the
 * panel chains clips and stops by not asking for the next one:
 *
 * - A file at or under one segment goes out whole, because a stop latency nobody notices beats a
 *   seam nobody asked for.
 * - Longer files are cut into segments. The segment length bounds how long "stop" takes to be heard
 *   and lets a tap on the waveform jump somewhere else after the current clip finishes.
 * - The next clip's bytes are requested while the current one plays, so a seam costs a decode rather
 *   than a round trip.
 *
 * The catch, and it cannot be avoided without a player in the host SDK: whatever is already playing
 * keeps playing to the end of its clip, and anything queued behind it waits. There is no pause
 * mid-clip, only "stop after this clip".
 */

/** Only used when the daemon does not say; the real value rides on `audio.info`. */
const FALLBACK_SEGMENT_MS = 5_000;
/** Tail shorter than this is not worth a clip of its own. */
const MIN_TAIL_MS = 300;
const TICK_MS = 100;

export type PlaybackStatus = "idle" | "loading" | "playing" | "stopping" | "error";

export interface PlaybackClip {
  base64: string;
  mimeType: string;
  startMs: number;
  durationMs: number;
}

export interface ClipPlaybackInput {
  /** File duration from the daemon; 0 disables playback. */
  durationMs: number;
  /** Longest single clip the daemon will hand over. A file that fits plays whole. */
  segmentMs?: number;
  requestClip(startMs: number, lengthMs: number): Promise<PlaybackClip>;
  playClip(clip: { base64: string; mimeType: string }): Promise<void>;
}

export interface ClipPlayback {
  status: PlaybackStatus;
  error: string | null;
  /** Estimated from wall clock while a clip plays; exact at clip boundaries. */
  positionMs: number;
  toggle(): void;
  seek(positionMs: number): void;
  /** Stops playback as soon as the current clip ends. */
  stop(): void;
}

export function useClipPlayback(input: ClipPlaybackInput): ClipPlayback {
  const [status, setStatus] = useState<PlaybackStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [positionMs, setPositionMs] = useState(0);

  const inputRef = useRef(input);
  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  /** Bumped by every play and by unmount: a loop whose generation is stale stops touching state. */
  const generation = useRef(0);
  const position = useRef(0);
  const stopRequested = useRef(false);
  const seekRequest = useRef<number | null>(null);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTicker = useCallback(() => {
    if (ticker.current !== null) {
      clearInterval(ticker.current);
      ticker.current = null;
    }
  }, []);

  const setPosition = useCallback((value: number) => {
    position.current = value;
    setPositionMs(value);
  }, []);

  const startTicker = useCallback(
    (generationAtStart: number, startMs: number, endMs: number) => {
      stopTicker();
      const startedAt = Date.now();
      ticker.current = setInterval(() => {
        if (generationAtStart !== generation.current) {
          stopTicker();
          return;
        }
        setPosition(Math.min(endMs, startMs + (Date.now() - startedAt)));
      }, TICK_MS);
    },
    [setPosition, stopTicker],
  );

  /** Shared by both modes: a stale generation never touches state. */
  const fail = useCallback(
    (generationAtStart: number, cause: unknown) => {
      if (generationAtStart !== generation.current) return;
      stopTicker();
      stopRequested.current = false;
      seekRequest.current = null;
      setStatus("error");
      setError(cause instanceof Error ? cause.message : String(cause));
    },
    [stopTicker],
  );

  const run = useCallback(
    async (generationAtStart: number, fromMs: number) => {
      const { durationMs, requestClip, playClip } = inputRef.current;
      const segmentMs = inputRef.current.segmentMs ?? FALLBACK_SEGMENT_MS;
      // One rule covers both cases: never ask for more than a segment, so nothing ever plays longer
      // than the daemon's granularity. A file shorter than a segment goes out whole.
      const clipLength = (startMs: number) =>
        durationMs <= segmentMs
          ? durationMs
          : Math.min(segmentMs, Math.max(0, durationMs - startMs));

      let next: { startMs: number; clip: Promise<PlaybackClip> } | null =
        fromMs < durationMs - MIN_TAIL_MS
          ? { startMs: fromMs, clip: requestClip(fromMs, clipLength(fromMs)) }
          : null;

      try {
        while (next !== null) {
          const clip = await next.clip;
          if (generationAtStart !== generation.current) return;

          const endMs = Math.min(durationMs, clip.startMs + clip.durationMs);
          const following =
            endMs < durationMs - MIN_TAIL_MS
              ? { startMs: endMs, clip: requestClip(endMs, clipLength(endMs)) }
              : null;

          setStatus((current) => (current === "stopping" ? current : "playing"));
          startTicker(generationAtStart, clip.startMs, endMs);
          await playClip({ base64: clip.base64, mimeType: clip.mimeType });
          if (generationAtStart !== generation.current) return;

          stopTicker();
          setPosition(endMs);

          const jump = seekRequest.current;
          seekRequest.current = null;
          if (jump !== null) {
            next =
              jump < durationMs - MIN_TAIL_MS
                ? { startMs: jump, clip: requestClip(jump, clipLength(jump)) }
                : null;
            continue;
          }
          if (stopRequested.current || following === null) {
            next = null;
            break;
          }
          next = following;
        }
        stopRequested.current = false;
        setStatus("idle");
      } catch (cause) {
        fail(generationAtStart, cause);
      }
    },
    [fail, setPosition, startTicker, stopTicker],
  );

  const play = useCallback(
    (fromMs?: number) => {
      const { durationMs } = inputRef.current;
      generation.current += 1;
      const generationAtStart = generation.current;
      stopRequested.current = false;
      seekRequest.current = null;
      stopTicker();
      setError(null);
      const resumeAt = position.current >= durationMs - MIN_TAIL_MS ? 0 : position.current;
      const startMs = fromMs ?? resumeAt;
      setStatus("loading");
      setPosition(startMs);
      void run(generationAtStart, startMs);
    },
    [run, setPosition, stopTicker],
  );

  const stop = useCallback(() => {
    if (status === "idle" || status === "error") return;
    stopRequested.current = true;
    seekRequest.current = null;
    setStatus("stopping");
  }, [status]);

  const seek = useCallback(
    (targetMs: number) => {
      const clamped = Math.max(0, Math.min(targetMs, inputRef.current.durationMs));
      setPosition(clamped);
      if (status === "playing" || status === "loading" || status === "stopping") {
        // Heard only once the clip in flight ends: the host cannot drop queued audio.
        seekRequest.current = clamped;
        stopTicker();
        return;
      }
      stopRequested.current = false;
      seekRequest.current = null;
    },
    [setPosition, status, stopTicker],
  );

  const toggle = useCallback(() => {
    if (status === "idle" || status === "error") play();
    else stop();
  }, [play, status, stop]);

  useEffect(
    () => () => {
      generation.current += 1;
      stopTicker();
    },
    [stopTicker],
  );

  return { status, error, positionMs, toggle, seek, stop };
}
