import type { PluginClientContext } from "@getpaseo/plugin/client";

/**
 * `playAudio` lives on the plugin context, not in a hook, so the panel needs it handed down through
 * module scope. One plugin installation means one context; re-binding is harmless.
 */
let playAudio: PluginClientContext["playAudio"] | null = null;

export function bindHostAudio(context: PluginClientContext): void {
  playAudio = context.playAudio;
}

/**
 * Resolves when the clip finished playing. Rejects when the host interrupts it: the queue is shared
 * with voice playback, and an agent speaking cancels whatever this plugin queued.
 */
export async function playClip(clip: { base64: string; mimeType: string }): Promise<void> {
  if (!playAudio) throw new Error("The host did not expose audio playback to this plugin.");
  await playAudio({ base64: clip.base64, mimeType: clip.mimeType });
}
