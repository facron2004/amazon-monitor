import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  session,
  shell,
} from "electron";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createSecureWebPreferences,
  isAllowedRendererUrl,
  isTrustedRendererUrl,
  resolveExternalUrl,
} from "./browser-security.js";
import {
  createDesktopPaths,
  findLegacyDatabase,
  findProjectDataDatabase,
  migrateLegacyDatabase,
} from "./desktop-paths.js";
import { DesktopProcessSupervisor } from "./process-supervisor.js";
import { SecureApiKeyStore } from "./secure-key-store.js";
import { SecureModelConnectionStore } from "./secure-model-connection-store.js";
import { findDesktopEnvFile } from "./runtime-env.js";
import { assertOAuthUrl, parseExportRequest, parseModelConnectionInput } from "./ipc-payloads.js";
import { retryAgentConnectionSync } from "./agent-connection-retry.js";
import type { AgentModelConnectionState, AgentOAuthStatus } from "@amazon-monitor/shared";

let rendererOrigin = "http://127.0.0.1:43210";
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let supervisor: DesktopProcessSupervisor | null = null;
let quitting = false;
/** Set on `before-quit`; long-lived retry loops check it so they do not keep the process alive. */
let shuttingDown = false;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.enableSandbox();

app.whenReady().then(async () => {
  const paths = createDesktopPaths(app.getPath("userData"));
  const envFilePath = findDesktopEnvFile({
    appPath: app.getAppPath(),
    configuredPath: process.env.AMAZON_MONITOR_ENV_FILE,
    cwd: process.cwd(),
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    userDataPath: app.getPath("userData"),
  });
  const customDbPath = process.env.DB_PATH ? resolve(process.env.DB_PATH) : undefined;
  const activeDbPath = customDbPath ?? paths.database;
  if (!customDbPath) {
    const legacyDatabase = findLegacyDatabase([
      process.env.LEGACY_DB_PATH,
      findProjectDataDatabase(process.cwd()),
      findProjectDataDatabase(moduleDirectory),
      resolve(process.cwd(), "data/amazon-monitor.sqlite"),
      resolve(process.cwd(), "../../data/amazon-monitor.sqlite"),
      resolve(process.resourcesPath, "../../../../data/amazon-monitor.sqlite"),
      resolve(app.getAppPath(), "../../data/amazon-monitor.sqlite"),
    ], activeDbPath);
    if (legacyDatabase) await migrateLegacyDatabase(legacyDatabase, activeDbPath);
  }

  const apiEntry = app.isPackaged
    ? pathToFileURL(join(
        process.resourcesPath,
        "app.asar",
        "node_modules",
        "@amazon-monitor",
        "api",
        "dist",
        "index.js",
      )).href
    : pathToFileURL(resolve(app.getAppPath(), "../api/dist/index.js")).href;
  const apiBridgeEntry = app.isPackaged
    ? pathToFileURL(join(
        process.resourcesPath,
        "app.asar",
        "node_modules",
        "@amazon-monitor",
        "api",
        "dist",
        "services",
        "desktop-agent-transport.js",
      )).href
    : pathToFileURL(resolve(
        app.getAppPath(),
        "../api/dist/services/desktop-agent-transport.js",
      )).href;
  const apiStoreEntry = app.isPackaged
    ? pathToFileURL(join(
        process.resourcesPath,
        "app.asar",
        "node_modules",
        "@amazon-monitor",
        "api",
        "dist",
        "store.js",
      )).href
    : pathToFileURL(resolve(app.getAppPath(), "../api/dist/store.js")).href;
  const crawlerEntry = app.isPackaged
    ? pathToFileURL(join(
        process.resourcesPath,
        "app.asar",
        "node_modules",
        "@amazon-monitor",
        "api",
        "dist",
        "worker.js",
      )).href
    : pathToFileURL(resolve(app.getAppPath(), "../api/dist/worker.js")).href;
  const setupToken = randomBytes(32).toString("base64url");
  supervisor = new DesktopProcessSupervisor({
    entryPoint: join(moduleDirectory, "utility-entry.js"),
    environment: {
      AGENT_SDK_ENABLED: process.env.AGENT_SDK_ENABLED ?? "false",
      ...(envFilePath ? { AMAZON_MONITOR_ENV_FILE: envFilePath } : {}),
      AMAZON_MONITOR_AGENT_SANDBOX: join(paths.secrets, "..", "agent-sandbox"),
      AMAZON_MONITOR_CODEX_HOME: join(paths.secrets, "codex"),
      DB_PATH: activeDbPath,
      HOST: "127.0.0.1",
      NODE_ENV: app.isPackaged ? "production" : "development",
      DESKTOP_API_ENTRY: apiEntry,
      DESKTOP_API_BRIDGE_ENTRY: apiBridgeEntry,
      DESKTOP_API_STORE_ENTRY: apiStoreEntry,
      DESKTOP_CRAWLER_ENTRY: crawlerEntry,
      ENABLE_CRON: "false",
      PLAYWRIGHT_BROWSERS_PATH: app.isPackaged
        ? join(process.resourcesPath, "playwright-browsers")
        : paths.browser,
      PORT: "0",
      WEB_DIST_PATH: app.isPackaged
        ? join(process.resourcesPath, "web")
        : resolve(app.getAppPath(), "../web/dist"),
    },
    logsPath: paths.logs,
  });
  const readiness = await supervisor.startAll({ setupToken });
  const apiPort = readiness.api.port;
  if (!apiPort) throw new Error("Desktop API did not report a listening port");
  rendererOrigin = `http://127.0.0.1:${apiPort}`;
  await session.defaultSession.cookies.set({
    url: rendererOrigin,
    name: "amazon_monitor_setup",
    value: setupToken,
    httpOnly: true,
    sameSite: "strict",
    expirationDate: Math.floor(Date.now() / 1000) + 600,
  });

  const legacyKeyStore = new SecureApiKeyStore(
    safeStorage,
    join(paths.secrets, "openai-api-key.bin"),
  );
  const connectionStore = new SecureModelConnectionStore(
    safeStorage,
    join(paths.secrets, "model-connections.bin"),
  );
  await connectionStore.migrateOpenAIKey(await legacyKeyStore.get());
  await syncAgentConnection(connectionStore);
  void pushAgentConnectionWhenReady(connectionStore);
  registerIpc(connectionStore, paths.exports);

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  mainWindow = new BrowserWindow({
    height: 900,
    minHeight: 720,
    minWidth: 1100,
    show: false,
    webPreferences: createSecureWebPreferences(join(moduleDirectory, "preload.cjs")),
    width: 1440,
  });
  const handleUrlOpening = (url: string) => {
    void resolveExternalUrl(url, rendererOrigin).then((targetUrl) => {
      if (targetUrl) void shell.openExternal(targetUrl);
    }).catch((error: unknown) => {
      console.warn(`[Shell] Failed to open external URL ${url}:`, error);
    });
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    handleUrlOpening(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedRendererUrl(url, rendererOrigin)) {
      event.preventDefault();
      handleUrlOpening(url);
    }
  });
  mainWindow.webContents.on("did-fail-load", (
    _event,
    _code,
    _description,
    url,
    isMainFrame,
  ) => {
    if (isMainFrame && isAllowedRendererUrl(url, rendererOrigin)) {
      setTimeout(() => void mainWindow?.loadURL(rendererOrigin), 1_000);
    }
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  void mainWindow.loadURL(rendererOrigin);
}).catch((error: unknown) => {
  console.error(
    "[Desktop] startup failed:",
    error instanceof Error ? error.stack ?? error.message : String(error),
  );
  dialog.showErrorBox(
    "Amazon Monitor 启动失败",
    "桌面服务未能启动，请检查日志后重试。",
  );
  app.quit();
});
}

app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  shuttingDown = true;
  const shutdown = supervisor?.stopAll() ?? Promise.resolve();
  void shutdown.finally(() => app.quit());
});
app.on("window-all-closed", () => app.quit());

function registerIpc(
  connectionStore: SecureModelConnectionStore,
  exportsPath: string,
): void {
  ipcMain.handle("desktop:model:list", async (event) => {
    assertTrustedSender(event.senderFrame?.url);
    return withOAuthStatus(await connectionStore.list());
  });
  ipcMain.handle("desktop:model:save", async (event, value: unknown) => {
    assertTrustedSender(event.senderFrame?.url);
    const state = await connectionStore.save(parseModelConnectionInput(value));
    await syncAgentConnection(connectionStore);
    return withOAuthStatus(state);
  });
  ipcMain.handle("desktop:model:activate", async (event, connectionId: unknown) => {
    assertTrustedSender(event.senderFrame?.url);
    if (typeof connectionId !== "string") throw new Error("Invalid connection ID");
    const state = await connectionStore.activate(connectionId);
    await syncAgentConnection(connectionStore);
    return withOAuthStatus(state);
  });
  ipcMain.handle("desktop:model:remove", async (event, connectionId: unknown) => {
    assertTrustedSender(event.senderFrame?.url);
    if (typeof connectionId !== "string") throw new Error("Invalid connection ID");
    const state = await connectionStore.remove(connectionId);
    await syncAgentConnection(connectionStore);
    return withOAuthStatus(state);
  });
  ipcMain.handle("desktop:oauth:start", async (event) => {
    assertTrustedSender(event.senderFrame?.url);
    const result = await supervisor?.requestOAuth("start");
    if (!result || !("authUrl" in result)) throw new Error("OAuth login did not start");
    assertOAuthUrl(result.authUrl);
    await shell.openExternal(result.authUrl);
    return result;
  });
  ipcMain.handle("desktop:oauth:status", async (event) => {
    assertTrustedSender(event.senderFrame?.url);
    const status = await readOAuthStatus();
    await syncAgentConnection(connectionStore, status);
    return status;
  });
  ipcMain.handle("desktop:oauth:logout", async (event) => {
    assertTrustedSender(event.senderFrame?.url);
    await supervisor?.requestOAuth("logout");
    await syncAgentConnection(connectionStore, {
      connected: false,
      authMode: null,
      planType: null,
    });
  });
  ipcMain.handle("desktop:process-status", (event) => {
    assertTrustedSender(event.senderFrame?.url);
    return supervisor?.getStatuses() ?? {};
  });
  ipcMain.handle("desktop:update-status", (event) => {
    assertTrustedSender(event.senderFrame?.url);
    return { enabled: false, state: "disabled" };
  });
  ipcMain.handle("desktop:export", async (event, request: unknown) => {
    assertTrustedSender(event.senderFrame?.url);
    const validated = parseExportRequest(request);
    if (!mainWindow) throw new Error("Application window is not available");
    mkdirSync(exportsPath, { recursive: true });
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: join(exportsPath, validated.suggestedName),
    });
    if (result.canceled || !result.filePath) return { cancelled: true };
    writeFileSync(result.filePath, validated.content, "utf8");
    return { cancelled: false };
  });
}

async function syncAgentConnection(
  connectionStore: SecureModelConnectionStore,
  oauthStatus?: AgentOAuthStatus,
): Promise<void> {
  const active = await connectionStore.getActive();
  if (active?.provider !== "chatgpt-oauth") {
    await supervisor?.setAgentConnection(active);
    return;
  }
  const status = oauthStatus ?? await readOAuthStatus();
  await supervisor?.setAgentConnection({
    ...active,
    configured: status.connected,
  });
}

/**
 * Push the saved connection into the agent child process, which starts a few
 * seconds after the window. The loop stops on quit (`shuttingDown`) instead of
 * keeping the main process alive for the whole 10 s budget.
 */
async function pushAgentConnectionWhenReady(
  connectionStore: SecureModelConnectionStore,
): Promise<void> {
  const outcome = await retryAgentConnectionSync({
    attempts: 20,
    delayMs: 500,
    shouldCancel: () => shuttingDown,
    attempt: async (attemptIndex) => {
      if (supervisor?.getStatuses().agent !== "running") return false;
      try {
        const active = await connectionStore.getActive();
        if (!active) return true;
        if (active.provider !== "chatgpt-oauth") {
          await syncAgentConnection(connectionStore);
          return true;
        }
        const status = await readOAuthStatus();
        await syncAgentConnection(connectionStore, status);
        return status.connected;
      } catch (error) {
        console.warn(`[Agent] Connection sync attempt ${attemptIndex + 1} failed:`, error);
        return false;
      }
    },
  });
  if (outcome === "exhausted") {
    console.warn("[Agent] Connection sync did not settle before the retry budget ran out.");
  }
}

async function withOAuthStatus(
  state: AgentModelConnectionState,
): Promise<AgentModelConnectionState> {
  if (!state.connections.some((connection) => connection.provider === "chatgpt-oauth")) {
    return state;
  }
  const status = await readOAuthStatus();
  return {
    ...state,
    connections: state.connections.map((connection) => (
      connection.provider === "chatgpt-oauth"
        ? { ...connection, configured: status.connected }
        : connection
    )),
  };
}

async function readOAuthStatus(): Promise<AgentOAuthStatus> {
  try {
    const result = await supervisor?.requestOAuth("status");
    if (result && "connected" in result) return result;
  } catch (error) {
    console.warn("[Agent] OAuth status read failed:", error);
  }
  return { connected: false, authMode: null, planType: null };
}

function assertTrustedSender(url: string | undefined): void {
  if (!url || !isTrustedRendererUrl(url, rendererOrigin)) {
    throw new Error("Untrusted IPC sender");
  }
}
