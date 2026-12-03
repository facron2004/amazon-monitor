import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import { useToast } from "./composables/useToast";
import { createSessionStoreResetPlugin } from "./stores/session-store-reset";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/components.css";
import "./styles/responsive.css";
import "./styles/theme-overrides.css";
import "./styles/auth.css";
import "./styles/dashboard.css";
import "./styles/topbar-health.css";
import "./styles/operations-workspace-v2.css";
import "./styles/operations-workspace-v3.css";
import "./styles/overview-workspace.css";
import "./styles/overview-action-queue.css";
import "./styles/operations-polish.css";
import "./styles/operations-apple.css";
import "./styles/apple-theme.css";

const app = createApp(App);
const pinia = createPinia();
pinia.use(createSessionStoreResetPlugin());

// A render/setup error unmounts the affected subtree and leaves an empty panel
// with nothing but a console trace — easily mistaken for "the tab did not
// render". Keep the trace and tell the user what to do about it.
app.config.errorHandler = (error, _instance, info) => {
  console.error(`[view:${info}]`, error);
  useToast().showToast("页面渲染出错，请刷新页面重试。", "danger");
};

app.use(pinia);
app.mount("#app");
