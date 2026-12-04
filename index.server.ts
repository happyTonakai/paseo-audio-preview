import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { audioClip, audioInfo, audioPeaks } from "./shared/media";
import { clip, info, peaksFor } from "./server/audio";

/**
 * Daemon half: ffprobe/ffmpeg live here because the daemon is where the files and FFmpeg are.
 * A missing FFmpeg surfaces as that RPC's error, with the install hint attached.
 */
export default function contribute(server: PluginServerContext): PluginCleanup {
  server.handle(audioInfo, info);
  server.handle(audioClip, clip);
  server.handle(audioPeaks, peaksFor);
  return () => undefined;
}
