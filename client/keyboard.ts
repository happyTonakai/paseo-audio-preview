import { useEffect, useRef } from "react";
import { Platform } from "react-native";

/**
 * Space toggles playback — web and Electron only.
 *
 * Nothing in the plugin API can register a shortcut: `@getpaseo/plugin` exposes no keyboard surface,
 * and the app's own pipeline (`@/keyboard`) is not importable from a plugin. So this is a plain DOM
 * listener, which also means there is nothing to bind on a phone.
 *
 * It listens on `window` because the panel gets no focus handle either. That makes it fire while the
 * panel is mounted even when the keyboard is busy elsewhere in the app, so the text-field guard and
 * the modifier check are load-bearing, not politeness. Two panels open at once both react; there is
 * no way to tell which one the user means.
 *
 * The DOM types are declared here rather than pulling `lib.dom` into the plugin's tsconfig, which
 * would also let the daemon half compile browser code.
 */
interface KeyDownEvent {
  key: string;
  code?: string;
  repeat?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
  preventDefault(): void;
}

type KeyEventTarget = {
  addEventListener(type: "keydown", listener: (event: KeyDownEvent) => void): void;
  removeEventListener(type: "keydown", listener: (event: KeyDownEvent) => void): void;
};

function browserWindow(): KeyEventTarget | null {
  const candidate = (globalThis as { window?: KeyEventTarget }).window;
  return Platform.OS === "web" ? (candidate ?? null) : null;
}

function isTextEntry(target: KeyDownEvent["target"]): boolean {
  const tag = target?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable === true;
}

export function useSpaceToggle(onToggle: () => void): void {
  const latest = useRef(onToggle);

  useEffect(() => {
    latest.current = onToggle;
  });

  useEffect(() => {
    const target = browserWindow();
    if (target === null) return;
    const onKeyDown = (event: KeyDownEvent) => {
      if (event.key !== " " && event.code !== "Space") return;
      if (event.defaultPrevented || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTextEntry(event.target)) return;
      // Space scrolls the view by default; the app's shortcut table also binds it to voice mute.
      event.preventDefault();
      latest.current();
    };
    target.addEventListener("keydown", onKeyDown);
    return () => target.removeEventListener("keydown", onKeyDown);
  }, []);
}
