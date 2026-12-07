import { nextTick, onUnmounted, watch, type Ref } from "vue";

/**
 * Shared keyboard / focus behaviour for the hand-rolled drawers.
 *
 * `AuthModal.vue` got this right (role=dialog + aria-modal + Escape + focus
 * trap + focus return); the four side drawers did not — they were plain
 * `<aside>` elements, so Escape did nothing and screen readers never announced a
 * dialog. This module adds the parts that are safe to apply everywhere:
 *
 * - `role="dialog"` / `aria-modal="true"` / `aria-label` on the panel (template),
 * - Escape closes the drawer from anywhere on the page,
 * - focus moves into the drawer on open and returns to whatever opened it on
 *   close (falling back to `<body>` when the trigger was re-rendered away).
 *
 * No focus trap: these drawers are scrollable long forms and a trap without a
 * complete focusable inventory silently breaks Element Plus poppers that render
 * into `document.body`. Escape + focus return covers the reported gap (keyboard
 * users could not dismiss the panel at all).
 */
export interface FocusableLike {
  focus(options?: { preventScroll?: boolean }): void;
  /** `Element.isConnected`; `undefined` is treated as still attached. */
  isConnected?: boolean;
}

export interface FocusScopeDeps {
  /** Current `document.activeElement`, adapted to `FocusableLike`. */
  activeElement(): FocusableLike | null;
  /** `document.body`, used when the original trigger is gone. */
  body(): FocusableLike | null;
}

export interface FocusScope {
  /** Remember who has focus right now, so `release()` can hand it back. */
  capture(): void;
  /** Move focus into the dialog without scrolling the page behind it. */
  enter(container: FocusableLike | null): void;
  /** Return focus to the trigger (or `<body>`); clears the captured trigger. */
  release(): void;
  /** Where `release()` would focus — exposed for tests/diagnostics. */
  restoreTarget(): FocusableLike | null;
}

export function createFocusScope(deps: FocusScopeDeps): FocusScope {
  let trigger: FocusableLike | null = null;

  function restoreTarget(): FocusableLike | null {
    // The trigger may have been re-rendered away while the drawer was open
    // (filter change, page of a table swapped out). Focusing a detached node
    // silently does nothing and leaves focus nowhere — fall back to <body>.
    if (trigger && trigger.isConnected !== false) return trigger;
    return deps.body();
  }

  return {
    capture() {
      trigger = deps.activeElement();
    },
    enter(container) {
      container?.focus({ preventScroll: true });
    },
    release() {
      const target = restoreTarget();
      target?.focus({ preventScroll: true });
      trigger = null;
    },
    restoreTarget
  };
}

export interface DialogKeyEventLike {
  key: string;
  defaultPrevented?: boolean;
}

export function isEscapeKey(key: string): boolean {
  // "Esc" is the legacy name some browsers still report.
  return key === "Escape" || key === "Esc";
}

/**
 * Escape closes the dialog. Returns true when the key was consumed, so the
 * caller can `preventDefault()` / stop other handlers.
 */
export function handleDialogEscape(event: DialogKeyEventLike, close: () => void): boolean {
  if (event.defaultPrevented) return false;
  if (!isEscapeKey(event.key)) return false;
  close();
  return true;
}

function toFocusable(element: Element | null): FocusableLike | null {
  if (!element) return null;
  const candidate = element as Element & Partial<FocusableLike>;
  return typeof candidate.focus === "function" ? (candidate as FocusableLike) : null;
}

export interface UseDialogA11yOptions {
  /** Reactive open state, e.g. `() => props.event !== null`. */
  open: () => boolean;
  /** Close callback — same event the close button / backdrop already emit. */
  onClose: () => void;
  /** The dialog panel (needs `tabindex="-1"` in the template). */
  containerRef: Ref<HTMLElement | null>;
  /**
   * Opt-in focus trap for modal confirmations and small management dialogs.
   *
   * The long side drawers deliberately keep this off: absent a complete
   * focusable inventory, trapping focus silently breaks Element Plus poppers
   * that render into `document.body`. Simple modal dialogs have no such
   * poppers, so Tab must not escape behind the scrim.
   */
  trapFocus?: boolean;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

/** Pure helper: next index inside a focus loop (exposed for tests). */
export function nextTrappedFocusIndex(index: number, count: number, backwards: boolean): number {
  if (count <= 0) return -1;
  const current = index < 0 ? (backwards ? 0 : -1) : index;
  const next = backwards ? current - 1 : current + 1;
  return (next + count) % count;
}

function focusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container || typeof document === "undefined") return [];
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => {
    if (element.getAttribute("aria-hidden") === "true") return false;
    if (element.tabIndex < 0) return false;
    return element.offsetParent !== null || element === document.activeElement;
  });
}

function trapTabKey(event: KeyboardEvent, container: HTMLElement | null): void {
  if (event.key !== "Tab") return;
  const items = focusableElements(container);
  if (items.length === 0) {
    event.preventDefault();
    container?.focus({ preventScroll: true });
    return;
  }
  const active = document.activeElement;
  const index = active instanceof HTMLElement ? items.indexOf(active) : -1;
  const atEdge = event.shiftKey ? index <= 0 : index === -1 || index === items.length - 1;
  if (!atEdge) return;
  event.preventDefault();
  items[nextTrappedFocusIndex(index, items.length, event.shiftKey)]?.focus({ preventScroll: true });
}

export function useDialogA11y(options: UseDialogA11yOptions): void {
  const scope = createFocusScope({
    activeElement: () => (typeof document === "undefined" ? null : toFocusable(document.activeElement)),
    body: () => (typeof document === "undefined" ? null : toFocusable(document.body))
  });

  // Only a real open→close transition hands focus back; closing focus on the
  // initial `false` state would steal focus from the page on mount.
  let wasOpen = false;

  function onKeydown(event: KeyboardEvent): void {
    if (handleDialogEscape(event, options.onClose)) {
      event.preventDefault();
      return;
    }
    if (options.trapFocus) trapTabKey(event, options.containerRef.value);
  }

  watch(
    options.open,
    (open) => {
      if (typeof document === "undefined") return;
      if (open) {
        wasOpen = true;
        scope.capture();
        document.addEventListener("keydown", onKeydown);
        void nextTick(() => {
          // The drawer may have closed before the DOM update landed.
          if (options.open()) scope.enter(options.containerRef.value);
        });
        return;
      }
      document.removeEventListener("keydown", onKeydown);
      if (wasOpen) {
        wasOpen = false;
        scope.release();
      }
    },
    { immediate: true }
  );

  onUnmounted(() => {
    if (typeof document === "undefined") return;
    document.removeEventListener("keydown", onKeydown);
  });
}
