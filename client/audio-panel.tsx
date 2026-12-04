import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRpc, type PluginFilePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, Text, View, type View as ViewInstance } from "react-native";
import { audioClip, audioInfo, audioPeaks, type AudioInfo } from "../shared/media";
import { playClip } from "./host-audio";
import { useSpaceToggle } from "./keyboard";
import { useClipPlayback, type PlaybackStatus } from "./playback";
import { Waveform } from "./waveform";

/** Fixed bucket count so a resize never refetches the envelope. */
const PEAK_BUCKETS = 600;

type Theme = PluginFilePanelProps["theme"];
type Layout = PluginFilePanelProps["layout"];

/** `m:ss.s`, gaining an hour field only when there is one. */
function formatClock(milliseconds: number): string {
  const total = Math.max(0, Math.round(milliseconds / 100) / 10);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total - hours * 3600) / 60);
  const seconds = total - hours * 3600 - minutes * 60;
  const ss = `${seconds < 10 ? "0" : ""}${seconds.toFixed(1)}`;
  if (hours === 0) return `${minutes}:${ss}`;
  return `${hours}:${minutes < 10 ? "0" : ""}${minutes}:${ss}`;
}

const SIZE_UNITS = ["KB", "MB", "GB", "TB"];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${SIZE_UNITS[unit]}`;
}

function formatSampleRate(hertz: number): string {
  const kilohertz = hertz / 1000;
  return `${Number.isInteger(kilohertz) ? kilohertz : kilohertz.toFixed(1)} kHz`;
}

function formatChannels(channels: number): string {
  if (channels === 1) return "Mono";
  if (channels === 2) return "Stereo";
  return `${channels} ch`;
}

/** Why the player is not getting the file itself, in the user's terms. */
function transcodeNote(info: AudioInfo): string | null {
  if (!info.transcoded) return null;
  const codec = info.playbackMimeType.endsWith("mp4") ? "AAC in MP4" : "a preview";
  switch (info.transcodeReason) {
    case "unsupported":
      return `Playing ${codec}: this ${info.format?.split(",")[0]?.toUpperCase() ?? "format"} does not play on this device.`;
    case "too_large":
      return `Playing ${codec}: the file is too large to hand to the player whole.`;
    case "multi_stream":
      return `Playing ${codec}: the file carries more than one audio stream.`;
    default:
      return null;
  }
}

interface Fact {
  label: string;
  value: string;
}

/**
 * Everything ffprobe told us, in the order a person checks it. Values the probe could not read are
 * left out rather than shown as a dash: an audio stream is not required to declare them.
 */
function facts(info: AudioInfo): Fact[] {
  const format = info.format?.split(",")[0]?.toUpperCase();
  const list: Fact[] = [];
  if (format) list.push({ label: "Format", value: format });
  if (info.codec) list.push({ label: "Codec", value: info.codec.toUpperCase() });
  if (info.sampleRate) list.push({ label: "Rate", value: formatSampleRate(info.sampleRate) });
  if (info.channels) list.push({ label: "Channels", value: formatChannels(info.channels) });
  if (info.bitRate) list.push({ label: "Bitrate", value: `${Math.round(info.bitRate / 1000)} kbps` });
  list.push({ label: "Size", value: formatBytes(info.sourceByteLength) });
  list.push({ label: "Length", value: formatClock(info.durationMs) });
  return list;
}

/** Label over value, wrapping into as many columns as the panel allows. */
function Facts({ info, theme }: { info: AudioInfo; theme: Theme }) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        columnGap: 20,
        rowGap: 10,
        paddingHorizontal: 16,
        paddingTop: 14,
      }}
    >
      {facts(info).map((fact) => (
        <View key={fact.label} style={{ minWidth: 64 }}>
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 10,
              letterSpacing: 0.6,
              textTransform: "uppercase",
            }}
          >
            {fact.label}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.foreground,
              fontSize: 12,
              fontVariant: ["tabular-nums"],
            }}
          >
            {fact.value}
          </Text>
        </View>
      ))}
    </View>
  );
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

  // Space is the whole keyboard story: the plugin API has no shortcut registration (see keyboard.ts).
  // The ref is what tells a retained, hidden tab apart from the panel on screen.
  const rootRef = useRef<ViewInstance | null>(null);
  useSpaceToggle(rootRef, () => {
    if (info != null) playback.toggle();
  });

  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
        <Text
          numberOfLines={1}
          style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}
        >
          {file.name}
        </Text>
      </View>

      {info ? <Facts info={info} theme={theme} /> : null}

      {info && transcodeNote(info) ? (
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 11,
            paddingHorizontal: 16,
            paddingTop: 10,
          }}
        >
          {transcodeNote(info)}
        </Text>
      ) : null}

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
        />
      )}
    </View>
  );
}
