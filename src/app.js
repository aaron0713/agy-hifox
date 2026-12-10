import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { BOARD_CONTEXT_CHANNEL } from "./board-context.js";
import { matchesRequestedStatuses } from "./task-status.js";

const BASE_APP_URL = "https://app.hifox.com/";
const injectedDefaults = globalThis.__HIFOX_DEFAULTS__ || {};

let currentWorkspace = injectedDefaults.workspace || "";
let needsWorkspace = Boolean(injectedDefaults.needsWorkspace);
let defaultUrl = injectedDefaults.defaultUrl || BASE_APP_URL;
let defaultEmbedUrl = injectedDefaults.defaultEmbedUrl || defaultUrl;
let allowedProxyOrigin = injectedDefaults.proxyOrigin || "";
const pluginVersion = injectedDefaults.version || "0.0.0";

if (!allowedProxyOrigin) {
  try {
    const parsedEmbed = new URL(defaultEmbedUrl);
    if (parsedEmbed.hostname === "127.0.0.1") {
      allowedProxyOrigin = parsedEmbed.origin;
    }
  } catch {
    // Ignore invalid injected URL.
  }
}

const frameEl = document.getElementById("hifox-frame");
const urlLabelEl = document.getElementById("url-label");
const loadingEl = document.getElementById("loading-overlay");
const btnWorkspace = document.getElementById("btn-workspace");
const btnHome = document.getElementById("btn-home");
const btnReload = document.getElementById("btn-reload");
const btnOpen = document.getElementById("btn-open");
const versionEl = document.getElementById("plugin-version");
const btnCheckUpdate = document.getElementById("btn-check-update");
const updateToastEl = document.getElementById("update-toast");
const workspaceOverlayEl = document.getElementById("workspace-overlay");
const workspaceFormEl = document.getElementById("workspace-form");
const workspaceInputEl = document.getElementById("workspace-input");
const workspaceErrorEl = document.getElementById("workspace-error");
const btnWorkspaceCancel = document.getElementById("btn-workspace-cancel");
const btnWorkspaceLogin = document.getElementById("btn-workspace-login");
const btnWorkspaceSubmit = document.getElementById("btn-workspace-submit");

let currentUrl = "";
let currentEmbedUrl = "";
let loadTimeoutId = null;
let updateToastTimerId = null;
let isCheckingUpdate = false;
let boardPort;
let contextUpdates = Promise.resolve();
const taskContexts = new Map();

function updateWorkspaceUi() {
  btnWorkspace.textContent = currentWorkspace
    ? `空间: ${currentWorkspace}`
    : "设置工作空间";
  btnWorkspaceCancel.hidden = !currentWorkspace;
}

function openWorkspacePrompt(prefill = "") {
  workspaceErrorEl.hidden = true;
  workspaceErrorEl.textContent = "";
  workspaceInputEl.value = prefill || currentWorkspace || "";
  btnWorkspaceCancel.hidden = !currentWorkspace;
  workspaceOverlayEl.hidden = false;
  workspaceInputEl.focus();
}

function normalizeHifoxUrl(rawUrl) {
  if (!rawUrl) {
    return defaultUrl;
  }
  try {
    const parsed = new URL(rawUrl);
    const isAllowedHost =
      parsed.hostname === "hifox.com" || parsed.hostname.endsWith(".hifox.com");
    if (parsed.protocol === "https:" && isAllowedHost) {
      return parsed.toString();
    }
  } catch {
    // Fall back to default URL when input is malformed.
  }
  return defaultUrl;
}

function normalizeEmbedUrl(rawEmbedUrl, canonicalUrl) {
  if (rawEmbedUrl) {
    try {
      const parsed = new URL(rawEmbedUrl);
      if (allowedProxyOrigin && parsed.origin === allowedProxyOrigin) {
        return parsed.toString();
      }
      const isAllowedHost =
        parsed.hostname === "hifox.com" || parsed.hostname.endsWith(".hifox.com");
      if (parsed.protocol === "https:" && isAllowedHost) {
        return parsed.toString();
      }
    } catch {
      // Fall back below.
    }
  }
  try {
    const parsedCanonical = new URL(canonicalUrl);
    if (allowedProxyOrigin && parsedCanonical.hostname === "app.hifox.com") {
      return `${allowedProxyOrigin}${parsedCanonical.pathname}${parsedCanonical.search}${parsedCanonical.hash}`;
    }
  } catch {
    // Fall back to default embed URL.
  }
  return defaultEmbedUrl;
}

function hideLoading() {
  if (loadTimeoutId !== null) {
    clearTimeout(loadTimeoutId);
    loadTimeoutId = null;
  }
  loadingEl.classList.add("hidden");
}

function showLoading() {
  if (loadTimeoutId !== null) {
    clearTimeout(loadTimeoutId);
  }
  loadingEl.classList.remove("hidden");
  loadTimeoutId = setTimeout(hideLoading, 6000);
}

function loadView({ url, embedUrl }, forceReload = false) {
  const nextUrl = normalizeHifoxUrl(url);
  const nextEmbedUrl = normalizeEmbedUrl(embedUrl, nextUrl);
  if (!forceReload && currentEmbedUrl === nextEmbedUrl) {
    return;
  }
  currentUrl = nextUrl;
  currentEmbedUrl = nextEmbedUrl;

  try {
    const parsed = new URL(nextUrl);
    urlLabelEl.textContent = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    urlLabelEl.textContent = nextUrl;
  }
  urlLabelEl.title = nextUrl;
  btnHome.hidden = !currentWorkspace || nextUrl === defaultUrl;

  boardPort?.close();
  boardPort = undefined;
  showLoading();
  if (forceReload) {
    frameEl.src = "about:blank";
    requestAnimationFrame(() => {
      frameEl.src = currentEmbedUrl;
    });
  } else {
    frameEl.src = nextEmbedUrl;
  }
}

function applyContext(ctx) {
  if (!ctx) {
    return;
  }
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.containerDimensions?.maxHeight) {
    document.body.style.minHeight = `${Math.min(680, ctx.containerDimensions.maxHeight)}px`;
  }
}

frameEl.addEventListener("load", () => {
  boardPort?.close();
  boardPort = undefined;
  if (frameEl.src && frameEl.src !== "about:blank") {
    hideLoading();
    if (new URL(frameEl.src).origin === allowedProxyOrigin) {
      const { port1, port2 } = new MessageChannel();
      boardPort = port1;
      port1.onmessage = ({ data }) => {
        contextUpdates = contextUpdates.then(() => addTaskContext(port1, data));
      };
      frameEl.contentWindow.postMessage(BOARD_CONTEXT_CHANNEL, allowedProxyOrigin, [port2]);
    }
  }
});

btnWorkspace.addEventListener("click", () => {
  openWorkspacePrompt();
});

btnWorkspaceCancel.addEventListener("click", () => {
  workspaceOverlayEl.hidden = true;
});

btnWorkspaceLogin.addEventListener("click", () => {
  workspaceOverlayEl.hidden = true;
  loadView({
    url: BASE_APP_URL,
    embedUrl: allowedProxyOrigin ? `${allowedProxyOrigin}/` : BASE_APP_URL,
  });
});

btnReload.addEventListener("click", () => {
  loadView(
    {
      url: currentUrl || defaultUrl,
      embedUrl: currentEmbedUrl || defaultEmbedUrl,
    },
    true,
  );
});

btnHome.addEventListener("click", () => {
  loadView({ url: defaultUrl, embedUrl: defaultEmbedUrl });
});

const app = new App({ name: "HiFox Tasks", version: pluginVersion }, {});

function hideUpdateToast() {
  if (updateToastTimerId !== null) {
    clearTimeout(updateToastTimerId);
    updateToastTimerId = null;
  }
  updateToastEl.hidden = true;
}

function showUpdateToast(message, variant = "info", durationMs = 4000) {
  if (!message) {
    return;
  }
  if (updateToastTimerId !== null) {
    clearTimeout(updateToastTimerId);
    updateToastTimerId = null;
  }
  updateToastEl.textContent = message;
  updateToastEl.classList.toggle("is-success", variant === "success");
  updateToastEl.classList.toggle("is-error", variant === "error");
  updateToastEl.hidden = false;
  if (durationMs > 0) {
    updateToastTimerId = setTimeout(hideUpdateToast, durationMs);
  }
}

function setUpdateButtonLoading(loading) {
  btnCheckUpdate.disabled = loading;
  btnCheckUpdate.setAttribute("aria-busy", loading ? "true" : "false");
  btnCheckUpdate.classList.toggle("is-loading", loading);
  btnCheckUpdate.title = loading ? "正在检查更新…" : "检查更新";
}

function renderUpdateState(state, { silent = true } = {}) {
  const effectiveVersion =
    state?.installedVersion || state?.effectiveVersion || pluginVersion;
  const isInstalled = Boolean(state?.installedVersion);
  const status = state?.status || "idle";

  versionEl.textContent = `v${effectiveVersion}`;
  versionEl.classList.toggle("is-updated", isInstalled);

  if (isInstalled) {
    versionEl.title = state?.message || `已自动更新到 v${effectiveVersion}，重启或刷新插件生效`;
  } else if (status === "error" && state?.message) {
    versionEl.title = `当前版本 v${effectiveVersion}（${state.message}）`;
  } else if (status === "up-to-date" && state?.message) {
    versionEl.title = state.message;
  } else {
    versionEl.title = `当前版本 v${effectiveVersion}`;
  }

  setUpdateButtonLoading(status === "checking");

  if (status === "installed") {
    showUpdateToast(
      state?.message || `已自动更新到 v${effectiveVersion}，重启或刷新插件生效`,
      "success",
      8000,
    );
  } else if (!silent && status === "up-to-date") {
    showUpdateToast(state?.message || `已是最新正式版 (v${effectiveVersion})`, "info", 3000);
  } else if (!silent && status === "error") {
    showUpdateToast(state?.message || "检查更新失败", "error", 6000);
  }
}

async function runUpdateCheck({ force = false, silent = true } = {}) {
  if (isCheckingUpdate) {
    return;
  }
  isCheckingUpdate = true;
  setUpdateButtonLoading(true);
  if (!silent) {
    showUpdateToast("正在检查正式版更新…", "info", 0);
  }
  try {
    const result = await app.callServerTool({
      name: "check_hifox_update",
      arguments: { force },
    });
    const state = result?.structuredContent;
    if (state && typeof state === "object") {
      renderUpdateState(state, { silent });
      return;
    }
    if (!silent) {
      const msg = result?.content?.find((item) => item.type === "text")?.text;
      showUpdateToast(msg || "检查更新完成", result?.isError ? "error" : "info", 4000);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!silent) {
      showUpdateToast(msg || "检查更新失败", "error", 6000);
    } else {
      versionEl.title = `当前版本 v${pluginVersion}（检查更新失败：${msg}）`;
    }
  } finally {
    isCheckingUpdate = false;
    setUpdateButtonLoading(false);
  }
}

updateToastEl.addEventListener("click", hideUpdateToast);
btnCheckUpdate.addEventListener("click", () => {
  void runUpdateCheck({ force: true, silent: false });
});

async function addTaskContext(port, request) {
  const { requestId, taskId, organizationSlug } = request ?? {};
  if (
    port !== boardPort ||
    !Number.isSafeInteger(requestId) ||
    typeof taskId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(taskId) ||
    typeof organizationSlug !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(organizationSlug)
  ) {
    return;
  }

  try {
    const result = await app.callServerTool({
      name: "get_hifox_task_detail",
      arguments: { taskId, organizationSlug, saveWorkspace: false },
    });
    const task = result.structuredContent?.task;
    const markdown = result.content?.find((item) => item.type === "text")?.text;
    if (result.isError || !task || !markdown) {
      throw new Error((result.isError && markdown) || "读取任务详情失败。");
    }
    if (!matchesRequestedStatuses(task)) {
      throw new Error("任务状态已变更，请刷新看板后重试。");
    }
    if (port !== boardPort) {
      return;
    }

    // The host replaces this view's previous context on every update.
    const nextContexts = new Map(taskContexts);
    const key = `${organizationSlug}/${task.id}`;
    nextContexts.set(key, markdown);
    const text = [...nextContexts.values()].join("\n\n---\n\n");
    try {
      const update = await app.updateModelContext({ content: [{ type: "text", text }] });
      if (update.isError) {
        throw new Error("Context update rejected");
      }
    } catch {
      throw new Error(`当前对话未能接收上下文。可在对话中输入 @HiFox Tasks ${task.identifier}。`);
    }
    taskContexts.set(key, markdown);
    port.postMessage({ requestId });
  } catch (error) {
    port.postMessage({ requestId, error: error instanceof Error ? error.message : String(error) });
  }
}

workspaceFormEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  const value = workspaceInputEl.value.trim();
  if (!value) {
    workspaceErrorEl.textContent = "请输入 HiFox 工作空间名称。";
    workspaceErrorEl.hidden = false;
    return;
  }

  btnWorkspaceSubmit.disabled = true;
  workspaceErrorEl.hidden = true;
  try {
    const res = await app.callServerTool({
      name: "set_hifox_workspace",
      arguments: { workspace: value },
    });
    if (res.isError) {
      const msg =
        res.content?.find((c) => c.type === "text")?.text || "设置工作空间失败。";
      workspaceErrorEl.textContent = msg;
      workspaceErrorEl.hidden = false;
      return;
    }

    const sc = res.structuredContent || {};
    currentWorkspace = sc.workspace || value;
    needsWorkspace = false;
    if (sc.url) {
      defaultUrl = sc.url;
    }
    if (sc.embedUrl) {
      defaultEmbedUrl = sc.embedUrl;
    }
    updateWorkspaceUi();
    workspaceOverlayEl.hidden = true;
    loadView({ url: defaultUrl, embedUrl: defaultEmbedUrl }, true);
  } catch (error) {
    workspaceErrorEl.textContent =
      error instanceof Error ? error.message : String(error);
    workspaceErrorEl.hidden = false;
  } finally {
    btnWorkspaceSubmit.disabled = false;
  }
});

btnOpen.addEventListener("click", async () => {
  try {
    await app.openLink({ url: currentUrl || defaultUrl });
  } catch {
    // Host declined or link opening is unsupported.
  }
});

app.ontoolinput = ({ arguments: args }) => {
  if (!args?.url && !args?.workspace && !needsWorkspace) {
    loadView({ url: defaultUrl, embedUrl: defaultEmbedUrl });
  }
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (!sc) {
    return;
  }
  if (typeof sc.workspace === "string") {
    currentWorkspace = sc.workspace;
  }
  if (typeof sc.needsWorkspace === "boolean") {
    needsWorkspace = sc.needsWorkspace;
  }
  if (sc.defaultUrl) {
    defaultUrl = sc.defaultUrl;
  }
  if (sc.defaultEmbedUrl) {
    defaultEmbedUrl = sc.defaultEmbedUrl;
  }
  updateWorkspaceUi();

  if (needsWorkspace) {
    hideLoading();
    openWorkspacePrompt();
  } else {
    workspaceOverlayEl.hidden = true;
    loadView({
      url: sc.url || defaultUrl,
      embedUrl: sc.embedUrl || defaultEmbedUrl,
    });
  }
};

app.onhostcontextchanged = (ctx) => {
  applyContext(ctx);
};

await app.connect();
applyContext(app.getHostContext());

const capabilities = app.getHostCapabilities();
btnOpen.hidden = !capabilities?.openLinks;
updateWorkspaceUi();
renderUpdateState(
  injectedDefaults.updateState || { status: "idle", effectiveVersion: pluginVersion },
  { silent: true },
);

if (needsWorkspace && !currentEmbedUrl) {
  hideLoading();
  openWorkspacePrompt();
} else if (!currentEmbedUrl) {
  loadView({ url: defaultUrl, embedUrl: defaultEmbedUrl });
}

void runUpdateCheck({ force: false, silent: true });
