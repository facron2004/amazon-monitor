import { getCurrentScope, onScopeDispose, ref } from "vue";

export type ToastType = "success" | "danger";

export interface Toast {
  id: number;
  message: string;
  type: ToastType;
  fadingOut?: boolean;
}

const toasts = ref<Toast[]>([]);
let toastIdCounter = 0;
/**
 * Pending fade (4 s) / remove (300 ms) timers per toast id.
 *
 * Toasts are a module-level singleton so the timers intentionally outlive any
 * single component — but nothing dropped them when the shell went away, leaving
 * scheduled callbacks that wrote to `toasts` after unmount. Tracking the handles
 * makes cancellation possible (scope dispose + `clearToasts()`).
 */
const toastTimers = new Map<number, Array<ReturnType<typeof setTimeout>>>();

function clearToastTimers(id: number): void {
  const timers = toastTimers.get(id);
  if (!timers) return;
  for (const timer of timers) clearTimeout(timer);
  toastTimers.delete(id);
}

/** Drop every toast and every pending timer. Also used on scope dispose. */
export function clearToasts(): void {
  for (const id of [...toastTimers.keys()]) clearToastTimers(id);
  toasts.value = [];
}

export function useToast() {
  // `useToast()` is called from the app shell (and from `Toast.vue`), so tying
  // the cleanup to the scope that requested it is safe: both scopes live for the
  // whole session, and `main.ts`'s render-error path runs outside any scope.
  if (getCurrentScope()) {
    onScopeDispose(clearToasts);
  }

  function showToast(message: string, type: ToastType = "success") {
    const id = ++toastIdCounter;
    toasts.value.push({ id, message, type });

    const timers: Array<ReturnType<typeof setTimeout>> = [];
    toastTimers.set(id, timers);
    timers.push(setTimeout(() => {
      const t = toasts.value.find((item) => item.id === id);
      if (t) t.fadingOut = true;
      timers.push(setTimeout(() => {
        toasts.value = toasts.value.filter((item) => item.id !== id);
        clearToastTimers(id);
      }, 300));
    }, 4000));
  }

  return {
    toasts,
    showToast
  };
}
