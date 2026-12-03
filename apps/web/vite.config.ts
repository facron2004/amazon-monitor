import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import vue from "@vitejs/plugin-vue";
import ElementPlus from "unplugin-element-plus/vite";
import { resolveApiProxyTarget } from "./src/utils/viteProxyTarget.js";

const repoEnvDir = fileURLToPath(new URL("../..", import.meta.url));

/**
 * `unplugin-element-plus` injects `element-plus/es/components/<name>/style/css`
 * imports while transforming a file, so Vite's dependency scanner never sees
 * them. Every view that first uses a new Element Plus component therefore
 * discovers a new dependency at runtime, which makes Vite re-optimise and
 * reload the whole page — mid tab-switch that reload is what looks like "the
 * page did not render". Keep this list in sync with the `El*` imports under
 * `src/` (a missing entry only brings back one re-optimisation, nothing worse).
 */
const elementPlusComponents = [
  "alert",
  "button",
  "button-group",
  "card",
  "checkbox",
  "col",
  "date-picker",
  "descriptions",
  "descriptions-item",
  "dialog",
  "drawer",
  "dropdown",
  "dropdown-item",
  "dropdown-menu",
  "empty",
  "form",
  "form-item",
  "input",
  "input-number",
  "message",
  "message-box",
  "option",
  "pagination",
  "popover",
  "progress",
  "row",
  "scrollbar",
  "segmented",
  "select",
  "skeleton",
  "statistic",
  "step",
  "steps",
  "switch",
  "table",
  "table-column",
  "tab-pane",
  "tabs",
  "tag",
  "timeline",
  "timeline-item",
  "tooltip",
] as const;

function createApiProxy(target: string): ProxyOptions {
  return {
    target,
    changeOrigin: true,
    secure: false,
    ws: true,
    configure(proxy) {
      proxy.on("error", (error) => {
        console.warn(`[vite proxy] /api -> ${target} failed: ${error.message}`);
      });
    }
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoEnvDir, ["VITE_"]);
  const apiProxyTarget = resolveApiProxyTarget(env);

  return {
    plugins: [vue(), ElementPlus()],
    optimizeDeps: {
      include: elementPlusComponents.map((name) => `element-plus/es/components/${name}/style/css`),
    },
    build: {
      chunkSizeWarningLimit: 700
    },
    server: {
      host: "127.0.0.1",
      port: 5188,
      strictPort: true,
      proxy: {
        "/api": createApiProxy(apiProxyTarget)
      }
    },
    preview: {
      host: "127.0.0.1",
      port: 4173,
      proxy: {
        "/api": createApiProxy(apiProxyTarget)
      }
    }
  };
});
