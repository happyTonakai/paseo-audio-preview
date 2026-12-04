import { useEffect, useRef } from "react";
import { Platform } from "react-native";

/**
 * Space toggles playback — web and Electron only.
 *
 * Nothing in the plugin API can register a shortcut: `@getpaseo/plugin` exposes no keyboard surface,
 * and the app's own pipeline (`@/keyboard`) is not importable from a plugin. So this is a plain DOM
 * listener, which also means there is nothing to bind on a phone.
 *
 * Two things make a naive `window` listener wrong here:
 *
 * - File tabs are *retained*: opening another file keeps this panel mounted and hides its container
 *   with `display: none`. Every mounted panel would hear the same keypress and every one of them
 *   would queue its clip, so the file you hear is whichever panel registered first.
 * - The panel gets no focus handle, so there is nothing to ask "are you the focused one".
 *
 * Hence one shared listener and a visibility gate: a panel answers only when its own container is
 * still displayed. `checkVisibility()` covers an ancestor's `display: none`, which is exactly how the
 * retained panel hides itself. When several panels really are on screen, the one the pointer last
 * touched wins, then the most recently mounted.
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

interface ElementLike {
  checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
  offsetParent?: unknown;
  addEventListener?: (type: "pointerdown", listener: () => void) => void;
  removeEventListener?: (type: "pointerdown", listener: () => void) => void;
}

type KeyEventTarget = {
  addEventListener(type: "keydown", listener: (event: KeyDownEvent) => void): void;
  removeEventListener(type: "keydown", listener: (event: KeyDownEvent) => void): void;
};

interface Entry {
  readonly order: number;
  toggle: () => void;
  /** `null` until the panel's container exists; treated as invisible. */
  element: ElementLike | null;
  touchedAt: number;
}

const entries: Entry[] = [];
const listeners = new WeakSet<KeyEventTarget>();
let order = 0;
let touched = 0;

function browserWindow(): KeyEventTarget | null {
  const candidate = (globalThis as { window?: KeyEventTarget }).window;
  return Platform.OS === "web" ? (candidate ?? null) : null;
}

function isDisplayed(element: ElementLike | null): boolean {
  if (element === null) return false;
  if (typeof element.checkVisibility === "function") {
    return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }
  if ("offsetParent" in element) return element.offsetParent != null;
  // Unknown host implementation: assuming visible is worse than silent, but a dead shortcut with no
  // way to know why is worse still.
  return true;
}

function isTextEntry(target: KeyDownEvent["target"]): boolean {
  const tag = target?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable === true;
}

function target(): Entry | null {
  let best: Entry | null = null;
  for (const entry of entries) {
    if (!isDisplayed(entry.element)) continue;
    if (
      best === null ||
      entry.touchedAt > best.touchedAt ||
      (entry.touchedAt === best.touchedAt && entry.order > best.order)
    ) {
      best = entry;
    }
  }
  return best;
}

function onKeyDown(event: KeyDownEvent): void {
  if (event.key !== " " && event.code !== "Space") return;
  if (event.defaultPrevented || event.repeat) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (isTextEntry(event.target)) return;
  const winner = target();
  if (winner === null) return;
  // Space scrolls the view by default; the app's shortcut table also binds it to voice mute.
  event.preventDefault();
  winner.toggle();
}

function attach(container: KeyEventTarget): void {
  if (listeners.has(container)) return;
  listeners.add(container);
  container.addEventListener("keydown", onKeyDown);
}

function detach(container: KeyEventTarget): void {
  container.removeEventListener("keydown", onKeyDown);
  listeners.delete(container);
}

/**
 * Binds space to `onToggle` while the panel whose container is `ref` is on screen.
 */
export function useSpaceToggle(
  ref: { readonly current: unknown },
  onToggle: () => void,
): void {
  const latest = useRef(onToggle);

  useEffect(() => {
    latest.current = onToggle;
  });

  useEffect(() => {
    const container = browserWindow();
    if (container === null) return;

    const node = (ref.current ?? null) as ElementLike | null;
    const entry: Entry = {
      order: (order += 1),
      toggle: () => latest.current(),
      element: node,
      touchedAt: 0,
    };
    const touch = () => {
      entry.touchedAt = (touched += 1);
    };

    entries.push(entry);
    attach(container);
    node?.addEventListener?.("pointerdown", touch);

    return () => {
      node?.removeEventListener?.("pointerdown", touch);
      const index = entries.indexOf(entry);
      if (index !== -1) entries.splice(index, 1);
      if (entries.length === 0) detach(container);
    };
  }, [ref]);
}
