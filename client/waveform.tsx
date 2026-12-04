import { useState } from "react";
import type { ViewStyle } from "react-native";
import { Pressable, View } from "react-native";

const MIN_BAR_PX = 2;

export interface WaveformProps {
  /** One envelope byte per bucket, 0-255. Null while the daemon is still decoding. */
  peaks: Uint8Array | null;
  durationMs: number;
  positionMs: number;
  height: number;
  barColor: string;
  playedBarColor: string;
  onSeek(positionMs: number): void;
  style?: ViewStyle;
}

function sampleSlice(peaks: Uint8Array, index: number, slices: number): number {
  const start = Math.floor((index * peaks.length) / slices);
  const end = Math.max(start + 1, Math.floor(((index + 1) * peaks.length) / slices));
  let value = 0;
  for (let cursor = start; cursor < end && cursor < peaks.length; cursor += 1) {
    if (peaks[cursor] > value) value = peaks[cursor];
  }
  return value;
}

/** Draws the envelope as bars and turns a tap anywhere on it into a seek. */
export function Waveform({
  peaks,
  durationMs,
  positionMs,
  height,
  barColor,
  playedBarColor,
  onSeek,
  style,
}: WaveformProps) {
  const [width, setWidth] = useState(0);
  const bars = Math.max(8, Math.min(240, Math.floor(width / 3)));
  const progress = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;

  return (
    <Pressable
      accessibilityRole="adjustable"
      accessibilityLabel="Waveform"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onPress={(event) => {
        if (durationMs <= 0 || width <= 0) return;
        const ratio = Math.min(1, Math.max(0, event.nativeEvent.locationX / width));
        onSeek(ratio * durationMs);
      }}
      style={[{ height, flexDirection: "row", alignItems: "center" }, style]}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          height,
          flex: 1,
        }}
      >
        {Array.from({ length: bars }, (_unused, index) => {
          const value = peaks ? sampleSlice(peaks, index, bars) : 0;
          const barHeight = peaks ? Math.max(MIN_BAR_PX, (value / 255) * height) : MIN_BAR_PX;
          const played = (index + 0.5) / bars <= progress;
          return (
            <View
              key={index}
              style={{
                flex: 1,
                height: barHeight,
                marginRight: 1,
                borderRadius: 1,
                backgroundColor: played ? playedBarColor : barColor,
              }}
            />
          );
        })}
      </View>
    </Pressable>
  );
}
