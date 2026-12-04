import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AUDIO_EXTENSIONS } from "./shared/media";
import { AudioPanel } from "./client/audio-panel";
import { bindHostAudio } from "./client/host-audio";

export default function contribute(client: PluginClientContext): PluginCleanup {
  bindHostAudio(client);
  return client.addFilePanel({
    id: "audio",
    title: "Audio",
    icon: "AudioLines",
    files: { extensions: [...AUDIO_EXTENSIONS] },
    Component: AudioPanel,
  });
}
