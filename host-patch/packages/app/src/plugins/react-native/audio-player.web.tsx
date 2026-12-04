import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PluginAudioPlayer, PluginAudioSource } from "@getpaseo/plugin/client/ui";

interface Snapshot {
  status: PluginAudioPlayer["status"];
  error: string | null;
  playing: boolean;
  positionMs: number;
  durationMs: number;
}

const IDLE: Snapshot = { status: "idle", error: null, playing: false, positionMs: 0, durationMs: 0 };

/**
 * Browser audio for plugin surfaces. The bytes become an object URL with the caller's MIME type,
 * which is what makes containers the file explorer does not know (wav, flac, ogg) actually decode.
 */
export function useAudioPlayer(source: PluginAudioSource | null): PluginAudioPlayer {
  const element = useMemo(() => {
    if (typeof Audio === "undefined") return null;
    const audio = new Audio();
    audio.preload = "auto";
    audio.preservesPitch = true;
    return audio;
  }, []);
  const [snapshot, setSnapshot] = useState<Snapshot>(IDLE);
  const rateRef = useRef(1);

  useEffect(() => {
    if (!element) return;
    const read = () => {
      setSnapshot({
        status: element.error
          ? "error"
          : element.readyState >= 1
            ? "ready"
            : element.src
              ? "loading"
              : "idle",
        error: element.error ? "This audio could not be decoded on this platform." : null,
        playing: !element.paused && !element.ended,
        positionMs: element.currentTime * 1000,
        durationMs: Number.isFinite(element.duration) ? element.duration * 1000 : 0,
      });
    };
    const events = ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "ended", "error"];
    for (const event of events) element.addEventListener(event, read);
    read();
    return () => {
      for (const event of events) element.removeEventListener(event, read);
    };
  }, [element]);

  useEffect(() => {
    if (!element) return;
    if (!source) {
      element.pause();
      element.removeAttribute("src");
      element.load();
      setSnapshot(IDLE);
      return;
    }
    // Copy first: a view of a larger buffer (Buffer, SharedArrayBuffer) is not a valid BlobPart.
    const copy = new Uint8Array(source.bytes.byteLength);
    copy.set(source.bytes);
    const url = URL.createObjectURL(new Blob([copy], { type: source.mimeType }));
    setSnapshot((current) => ({ ...current, status: "loading", error: null }));
    element.src = url;
    element.playbackRate = rateRef.current;
    return () => {
      element.pause();
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url);
    };
  }, [element, source]);

  const play = useCallback(() => {
    const started = element?.play();
    // A rejected play() is almost always an autoplay policy refusal; the status stays paused.
    void started?.catch(() => undefined);
  }, [element]);
  const pause = useCallback(() => element?.pause(), [element]);
  const seek = useCallback(
    (positionMs: number) => {
      if (!element) return;
      const limit = Number.isFinite(element.duration) ? element.duration : positionMs / 1000;
      element.currentTime = Math.min(Math.max(0, positionMs / 1000), limit);
    },
    [element],
  );
  const setRate = useCallback(
    (rate: number) => {
      rateRef.current = rate;
      if (element) element.playbackRate = rate;
    },
    [element],
  );

  return useMemo(
    () => ({ ...snapshot, play, pause, seek, setRate }),
    [snapshot, play, pause, seek, setRate],
  );
}
