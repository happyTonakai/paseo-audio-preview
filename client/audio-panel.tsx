import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRpc, type PluginFilePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { audioClip, audioInfo, audioPeaks, type AudioInfo } from "../shared/media";
import { playClip } from "./host-audio";
import { useClipPlayback, type PlaybackStatus } from "./playback";
import { Waveform } from "./waveform";

/** Fixed bucket count so a resize never refetches the envelope. */
const PEAK_BUCKETS = 600;
/** Self-terminating previews: one clip, so they need no stop button to be quiet again. */
const PREVIEW_SPANS = [5_000, 10_000] as const;

type Theme = PluginFilePanelProps["theme"];
type Layout = PluginFilePanelProps["layout"];

function formatClock(milliseconds: number): string {
  const total = Math.max(0, Math.round(milliseconds / 100) / 10);
  const minutes = Math.floor(total / 60);
  const seconds = total - minutes * 60;
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds.toFixed(1)}`;
}

function describeTrack(info: AudioInfo): string {
  const parts: string[] = [];
  if (info.codec) parts.push(info.codec.toUpperCase());
  if (info.sampleRate) {
    const kilohertz = info.sampleRate / 1000;
    parts.push(`${Number.isInteger(kilohertz) ? kilohertz : kilohertz.toFixed(1)} kHz`);
  }
  if (info.channels) parts.push(info.channels === 1 ? "mono" : `${info.channels} ch`);
  if (info.bitRate) parts.push(`${Math.round(info.bitRate / 1000)} kbps`);
  if (info.transcoded) parts.push("preview");
  return parts.join(" · ");
}

function statusHint(status: PlaybackStatus, chunked: boolean): string {
  if (status === "stopping") return "stopping after this clip…";
  if (status === "loading") return "loading…";
  if (status === "playing" && chunked) return "stops at the end of the current clip";
  return "";
}

interface TransportProps {
  theme: Theme;
  info: AudioInfo;
  peaks: Uint8Array | null;
  waveformHeight: number;
  status: PlaybackStatus;
  error: string | null;
  positionMs: number;
  chunked: boolean;
  onToggle(): void;
  onSeek(positionMs: number): void;
  onPreview(lengthMs: number): void;
}

function Transport({
  theme,
  info,
  peaks,
  waveformHeight,
  status,
  error,
  positionMs,
  chunked,
  onToggle,
  onSeek,
  onPreview,
}: TransportProps) {
  const busy = status === "loading" || status === "stopping";
  const playing = status === "playing" || status === "stopping";

  return (
    <>
      <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: 16, gap: 10 }}>
        <Waveform
          peaks={peaks}
          durationMs={info.durationMs}
          positionMs={positionMs}
          height={waveformHeight}
          barColor={theme.colors.foregroundMuted}
          playedBarColor={theme.colors.accent}
          onSeek={onSeek}
        />
        {error ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{error}</Text>
        ) : null}
      </View>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 16,
          paddingBottom: 16,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={playing ? "Stop" : "Play"}
          onPress={onToggle}
          style={{
            width: 40,
            height: 40,
            borderRadius: 20,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: theme.colors.accent,
          }}
        >
          {busy ? (
            <ActivityIndicator color={theme.colors.accentForeground} />
          ) : (
            <Icon
              name={playing ? "Square" : "Play"}
              size={18}
              color={theme.colors.accentForeground}
            />
          )}
        </Pressable>

        <Text
          style={{ color: theme.colors.foreground, fontSize: 12, fontVariant: ["tabular-nums"] }}
        >
          {formatClock(positionMs)} / {formatClock(info.durationMs)}
        </Text>

        <View style={{ flex: 1 }} />

        {PREVIEW_SPANS.map((lengthMs) => (
          <Pressable
            key={lengthMs}
            accessibilityRole="button"
            accessibilityLabel={`Play the first ${lengthMs / 1000} seconds`}
            onPress={() => onPreview(lengthMs)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {lengthMs / 1000}s
            </Text>
          </Pressable>
        ))}

        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {statusHint(status, chunked)}
        </Text>
      </View>
    </>
  );
}

/**
 * Audio file panel. The daemon's FFmpeg supplies the envelope and the playable bytes; the host
 * supplies playback through `client.playAudio`, one clip at a time (see client/playback.ts).
 */
export function AudioPanel({ file, theme, layout }: PluginFilePanelProps) {
  const callInfo = useRpc(audioInfo);
  const callPeaks = useRpc(audioPeaks);
  const callClip = useRpc(audioClip);
  const [nonce, setNonce] = useState(0);
  const identity = `${file.modifiedAt}#${nonce}`;

  useEffect(
    () =>
      file.watch((event) => {
        if (event.type === "changed") setNonce((value) => value + 1);
      }),
    [file],
  );

  const request = useMemo(
    () => ({ path: file.path, modifiedAt: identity, platform: layout.platform }),
    [file.path, identity, layout.platform],
  );

  const infoQuery = useQuery({
    queryKey: ["audio-preview", "info", request],
    queryFn: () => callInfo(request),
    staleTime: Infinity,
    retry: false,
  });
  const ready = infoQuery.data != null;
  const peaksQuery = useQuery({
    queryKey: ["audio-preview", "peaks", request, PEAK_BUCKETS],
    queryFn: () => callPeaks({ ...request, buckets: PEAK_BUCKETS }),
    enabled: ready,
    staleTime: Infinity,
    retry: false,
  });

  const requestClip = useCallback(
    (startMs: number, lengthMs: number) => callClip({ ...request, startMs, lengthMs }),
    [callClip, request],
  );
  const playback = useClipPlayback({
    durationMs: infoQuery.data?.durationMs ?? 0,
    segmentMs: infoQuery.data?.segmentMs,
    requestClip,
    playClip,
  });

  const failure = infoQuery.error ?? peaksQuery.error;
  const info = infoQuery.data;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ paddingHorizontal: 16, paddingTop: 16, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}
        >
          {file.name}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {info ? describeTrack(info) : ""}
        </Text>
      </View>

      {failure ? (
        <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: 16 }}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            {failure instanceof Error ? failure.message : String(failure)}
          </Text>
        </View>
      ) : info == null ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={theme.colors.foregroundMuted} />
        </View>
      ) : (
        <Transport
          theme={theme}
          info={info}
          peaks={peaksQuery.data ?? null}
          waveformHeight={layout.compact ? 88 : 128}
          status={playback.status}
          error={playback.error}
          positionMs={playback.positionMs}
          chunked={info.durationMs > info.segmentMs}
          onToggle={playback.toggle}
          onSeek={playback.seek}
          onPreview={playback.playSpan}
        />
      )}
    </View>
  );
}
