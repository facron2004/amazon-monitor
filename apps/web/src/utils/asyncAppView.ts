import { defineAsyncComponent, defineComponent, h, ref, type Component } from "vue";
import AppAsyncViewError from "../components/AppAsyncViewError.vue";
import AppViewSkeleton from "../components/AppViewSkeleton.vue";
import {
  createAsyncViewRetryPolicy,
  createReloadGate,
  isDynamicImportError,
  type AsyncViewRetryPolicy,
} from "./asyncViewRetry";

export interface AsyncAppViewOptions<T extends Component> {
  /** Tab label shown by the error panel, e.g. "类目情报". */
  label: string;
  /** Dynamic import of the `.vue` view module. */
  loader: () => Promise<{ default: T }>;
  /** Show the error panel when the chunk has not arrived after this long. */
  timeoutMs?: number;
  /** Injectable for tests — must rebuild the module graph (full page reload). */
  reloadPage?: () => void;
}

export interface AsyncViewFailurePlan {
  /** Offer an in-place retry (re-mount and import again). */
  retryable: boolean;
  /** The module URL is stale — only reloading the page can recover. */
  reload: boolean;
}

/**
 * Decides what the error panel should offer after a view chunk failed.
 *
 * `retryable` comes from the per-view policy (first failure yes, second no), and
 * `reload` is true only for import failures, once per view per gate window.
 */
export function planAsyncViewFailure(options: {
  error: unknown;
  retryPolicy: AsyncViewRetryPolicy;
  tryAutoReload: (label: string) => boolean;
  label: string;
}): AsyncViewFailurePlan {
  const retryable = options.retryPolicy.onFailure(noop) !== null;
  const reload = isDynamicImportError(options.error) && options.tryAutoReload(options.label);
  return { retryable, reload };
}

function noop(): void {
  // The plan only needs the policy's "may I retry?" answer.
}

function reloadApplication(): void {
  if (typeof window !== "undefined") window.location.reload();
}

/**
 * Wraps a view chunk for `<script setup>` usage.
 *
 * Three behaviours matter for "the tab switched but nothing rendered":
 *
 * 1. `loadingComponent` — a bare `defineAsyncComponent` renders nothing while
 *    the chunk downloads/compiles (Vite compiles each view on demand in dev,
 *    100-900ms per panel). The tab skeleton is driven by API loading only, so
 *    it disappears before the chunk is ready and leaves an empty panel. The
 *    skeleton component fills exactly that window.
 * 2. Per-view retry — the previous implementation kept one shared retry
 *    handler, so a failure in view A followed by one in view B retried the
 *    wrong chunk. Each view now owns its policy.
 * 3. Real recovery — Vue's own `retry()` cannot repaint an instance that
 *    already called `fail()`, so the panel re-mounts the chunk instead (a new
 *    instance issues a new import). A stale module URL cannot be re-imported
 *    at all, so import failures additionally trigger one automatic page
 *    reload per view per minute.
 */
export function defineAppView<T extends Component>(options: AsyncAppViewOptions<T>): T {
  const { label, loader, timeoutMs = 15_000, reloadPage = reloadApplication } = options;
  const retryPolicy = createAsyncViewRetryPolicy();
  const tryAutoReload = createReloadGate();
  /** Bumped by the error panel: a new key forces a fresh chunk import. */
  const attempt = ref(0);
  const retryable = ref(false);

  const errorComponent = defineComponent({
    name: "AppAsyncViewErrorBoundary",
    inheritAttrs: false,
    setup(_props, { attrs }) {
      return () =>
        h(AppAsyncViewError, {
          error: attrs.error instanceof Error ? attrs.error : undefined,
          viewLabel: label,
          retryable: retryable.value,
          onRetry: () => {
            if (!retryable.value) {
              reloadPage();
              return;
            }
            retryable.value = false;
            attempt.value += 1;
          },
        });
    },
  });

  const innerView = defineAsyncComponent<T>({
    loader: async () => {
      const component = await loader();
      retryPolicy.onSuccess();
      retryable.value = false;
      return component;
    },
    loadingComponent: AppViewSkeleton,
    // No delay: the loading component is only painted when the chunk needs a
    // frame or more, and an immediate skeleton beats an empty panel.
    delay: 0,
    errorComponent,
    timeout: timeoutMs,
    onError(error, _retry, fail) {
      const plan = planAsyncViewFailure({ error, retryPolicy, tryAutoReload, label });
      retryable.value = plan.retryable;
      fail();
      if (plan.reload) reloadPage();
    },
  });

  const wrapper = defineComponent({
    name: `AppView(${label})`,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(innerView, { ...attrs, key: attempt.value }, slots);
    },
  });

  // The wrapper forwards every prop/event/slot, so callers keep seeing the
  // view's own prop types.
  return wrapper as unknown as T;
}
