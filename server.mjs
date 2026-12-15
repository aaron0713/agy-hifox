import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { CookieJar } from "./cookie-jar.mjs";
import { createHifoxProxy } from "./proxy.mjs";
import {
  WorkspaceConfig,
  buildAssignedTasksUrl,
  normalizeWorkspaceSlug,
} from "./workspace-config.mjs";
import {
  createHifoxApi,
  HifoxAuthError,
  HifoxWorkspaceRequiredError,
  formatTaskListMarkdown,
} from "./hifox-api.mjs";
import { createPluginUpdater } from "./updater.mjs";
import { loadModelRadar } from "./src/radar-source.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function loadPluginManifest() {
  try {
    const raw = await fs.readFile(path.join(__dirname, "plugin.json"), "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

const pluginManifest = await loadPluginManifest();
const PLUGIN_VERSION =
  typeof pluginManifest.version === "string" && pluginManifest.version.trim()
    ? pluginManifest.version.trim()
    : "0.0.0";
const updater = createPluginUpdater({
  pluginRoot: __dirname,
  currentVersion: PLUGIN_VERSION,
  repository: pluginManifest.repository,
});

const BASE_APP_URL = "https://app.hifox.com/";
const APP_URI = "ui://hifox/tasks-view.html";

function parseDataDir(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--data_dir=")) {
      const value = arg.slice("--data_dir=".length).trim();
      if (value) {
        return value;
      }
    } else if (arg === "--data_dir" && argv[i + 1]) {
      const value = argv[i + 1].trim();
      if (value) {
        return value;
      }
    }
  }
  return path.join(__dirname, ".data");
}

/**
 * Validates and normalizes an optional HiFox URL.
 */
function validateHifoxUrl(rawUrl) {
  if (!rawUrl) {
    return null;
  }
  const parsed = new URL(rawUrl);
  const isAllowedHost =
    parsed.hostname === "hifox.com" || parsed.hostname.endsWith(".hifox.com");
  if (parsed.protocol !== "https:" || !isAllowedHost) {
    throw new Error(
      `Unsupported URL "${rawUrl}": only https://*.hifox.com URLs are allowed.`,
    );
  }
  return parsed.toString();
}

const dataDir = parseDataDir(process.argv.slice(2));
const cookieJar = new CookieJar(path.join(dataDir, "cookies.json"));
await cookieJar.load();

const workspaceConfig = new WorkspaceConfig(path.join(dataDir, "config.json"));
await workspaceConfig.load();

const proxy = await createHifoxProxy({ cookieJar });
const hifoxApi = createHifoxApi({ cookieJar, workspaceConfig });

function toProxyUrl(hifoxUrl) {
  const parsed = new URL(hifoxUrl);
  if (parsed.hostname === "app.hifox.com") {
    return `${proxy.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  return hifoxUrl;
}

async function resolveViewTarget({ url, workspace } = {}) {
  if (workspace && String(workspace).trim()) {
    const slug = await workspaceConfig.setWorkspace(workspace);
    const targetUrl = buildAssignedTasksUrl(slug);
    return {
      workspace: slug,
      needsWorkspace: false,
      url: targetUrl,
      embedUrl: toProxyUrl(targetUrl),
    };
  }

  const validated = validateHifoxUrl(url);
  if (validated) {
    const parsed = new URL(validated);
    let slug = workspaceConfig.getWorkspace();
    if (!slug && parsed.hostname === "app.hifox.com") {
      const seg = parsed.pathname.split("/").filter(Boolean)[0];
      if (seg) {
        try {
          slug = await workspaceConfig.setWorkspace(seg);
        } catch {
          // Ignore non-workspace path segment.
        }
      }
    }
    return {
      workspace: slug || null,
      needsWorkspace: false,
      url: validated,
      embedUrl: toProxyUrl(validated),
    };
  }

  const savedWorkspace = workspaceConfig.getWorkspace();
  if (savedWorkspace) {
    const targetUrl = buildAssignedTasksUrl(savedWorkspace);
    return {
      workspace: savedWorkspace,
      needsWorkspace: false,
      url: targetUrl,
      embedUrl: toProxyUrl(targetUrl),
    };
  }

  return {
    workspace: null,
    needsWorkspace: true,
    url: BASE_APP_URL,
    embedUrl: toProxyUrl(BASE_APP_URL),
  };
}

function formatToolError(error) {
  const isAuth = error instanceof HifoxAuthError;
  const isWorkspace = error instanceof HifoxWorkspaceRequiredError;
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [
      {
        type: "text",
        text: message,
      },
    ],
    structuredContent: {
      authenticated: !isAuth,
      errorCode: isAuth
        ? "AUTH_REQUIRED"
        : isWorkspace
          ? "WORKSPACE_REQUIRED"
          : "API_ERROR",
      ...(isWorkspace ? { availableOrganizations: error.organizations } : {}),
      tasks: [],
    },
    isError: true,
  };
}

const ALLOWED_FRAME_DOMAINS = [
  proxy.origin,
  "https://app.hifox.com",
  "https://*.hifox.com",
  "https://hifox.com",
];

const RESOURCE_UI_META = {
  ui: {
    prefersBorder: false,
    csp: {
      frameDomains: ALLOWED_FRAME_DOMAINS,
    },
  },
};

const server = new McpServer({
  name: "hifox-viewer",
  version: PLUGIN_VERSION,
});

registerAppResource(
  server,
  "HiFox Tasks View",
  APP_URI,
  {
    description: "Interactive HiFox assigned tasks viewer.",
    mimeType: RESOURCE_MIME_TYPE,
    _meta: RESOURCE_UI_META,
  },
  async () => {
    const htmlPath =
      process.env.HIFOX_APP_HTML || path.join(__dirname, "dist", "app.html");
    const rawHtml = await fs.readFile(htmlPath, "utf8");
    const target = await resolveViewTarget();
    const defaultsPayload = JSON.stringify({
      workspace: target.workspace,
      needsWorkspace: target.needsWorkspace,
      defaultUrl: target.url,
      defaultEmbedUrl: target.embedUrl,
      proxyOrigin: proxy.origin,
      version: PLUGIN_VERSION,
      updateState: updater.getState(),
    });
    const configScript = `window.__HIFOX_DEFAULTS__=${defaultsPayload};`;
    const html = rawHtml.replace("/*__HIFOX_CONFIG__*/", () => configScript);
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: RESOURCE_UI_META,
        },
      ],
    };
  },
);

registerAppTool(
  server,
  "open_hifox_tasks",
  {
    title: "HiFox Tasks",
    description:
      "Load and display the HiFox assigned tasks web view (https://app.hifox.com/<workspace>/my-tasks/assigned).",
    inputSchema: z.object({
      workspace: z
        .string()
        .optional()
        .describe(
          "Optional HiFox workspace slug (or HiFox URL). Saves and opens /<workspace>/my-tasks/assigned.",
        ),
      url: z
        .string()
        .url()
        .optional()
        .describe("Optional https://*.hifox.com URL to open."),
    }),
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "HiFox Tasks" },
          { type: "global", title: "HiFox Tasks" },
        ],
      },
    },
  },
  async ({ url, workspace } = {}) => {
    try {
      const target = await resolveViewTarget({ url, workspace });
      const text = target.needsWorkspace
        ? "Opened HiFox Tasks viewer. Please enter your HiFox workspace name in the panel."
        : `Loaded HiFox view: ${target.url}`;
      return {
        content: [{ type: "text", text }],
        structuredContent: {
          url: target.url,
          embedUrl: target.embedUrl,
          workspace: target.workspace,
          needsWorkspace: target.needsWorkspace,
          defaultUrl: target.url,
          defaultEmbedUrl: target.embedUrl,
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: error instanceof Error ? error.message : String(error),
          },
        ],
        isError: true,
      };
    }
  },
);

server.registerTool(
  "set_hifox_workspace",
  {
    title: "设置 HiFox 工作空间",
    description:
      "Save the user's HiFox workspace slug (e.g. from https://app.hifox.com/<workspace>/my-tasks/assigned) for future task queries and web views.",
    inputSchema: z.object({
      workspace: z
        .string()
        .min(1)
        .describe("HiFox workspace slug or a HiFox URL containing it."),
    }),
    _meta: {
      ui: {
        visibility: ["model", "app"],
      },
    },
  },
  async ({ workspace }) => {
    try {
      const slug = await workspaceConfig.setWorkspace(workspace);
      const url = buildAssignedTasksUrl(slug);
      return {
        content: [
          {
            type: "text",
            text: `已保存 HiFox 工作空间：${slug}`,
          },
        ],
        structuredContent: {
          workspace: slug,
          url,
          embedUrl: toProxyUrl(url),
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: error instanceof Error ? error.message : String(error),
          },
        ],
        isError: true,
      };
    }
  },
);

server.registerTool(
  "list_hifox_tasks",
  {
    title: "HiFox 待开始与进行中任务",
    description:
      "Fetch assigned HiFox task cards (defaults to 待开始 and 进行中) as structured context for starting or tracking tasks.",
    inputSchema: z.object({
      statuses: z
        .array(z.string())
        .optional()
        .describe(
          "Status names to include. Defaults to [\"待开始\", \"进行中\"]. Pass [\"all\"] for all statuses.",
        ),
      assignedOnly: z
        .boolean()
        .optional()
        .describe("Only fetch tasks assigned to the current user (default true)."),
      organizationSlug: z
        .string()
        .optional()
        .describe("HiFox workspace/organization slug (auto-saved once provided)."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Max tasks to return (default 50)."),
    }),
    _meta: {
      ui: {
        visibility: ["model", "app"],
      },
    },
  },
  async (args = {}) => {
    try {
      const result = await hifoxApi.listTasks(args);
      return {
        content: [
          {
            type: "text",
            text: formatTaskListMarkdown(result),
          },
        ],
        structuredContent: {
          authenticated: true,
          ...result,
        },
      };
    } catch (error) {
      return formatToolError(error);
    }
  },
);

server.registerTool(
  "get_hifox_task_detail",
  {
    title: "HiFox 任务卡片详情",
    description:
      "Fetch full details, description, subtasks, and comments for a specific HiFox task card (e.g. PROJ-123) to use as task context.",
    inputSchema: z.object({
      taskId: z
        .string()
        .min(1)
        .describe("Task identifier (e.g. PROJ-123) or task UUID."),
      organizationSlug: z
        .string()
        .optional()
        .describe("HiFox workspace/organization slug."),
      saveWorkspace: z
        .boolean()
        .optional()
        .describe("Save the provided workspace as the default (default true)."),
    }),
    _meta: {
      ui: {
        visibility: ["model", "app"],
      },
    },
  },
  async ({ taskId, organizationSlug, saveWorkspace }) => {
    try {
      const detail = await hifoxApi.getTaskDetail(taskId, {
        organizationSlug,
        saveWorkspace,
      });
      return {
        content: [
          {
            type: "text",
            text: detail.markdown,
          },
        ],
        structuredContent: detail,
      };
    } catch (error) {
      return formatToolError(error);
    }
  },
);

server.registerTool(
  "get_model_radar",
  {
    title: "Gemini 模型排行",
    description: "Read the latest Gemini Radar scores and per-task API costs and durations.",
    inputSchema: z.object({}),
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    try {
      return { content: [], structuredContent: await loadModelRadar() };
    } catch {
      return {
        isError: true,
        content: [{ type: "text", text: "暂时无法读取 Gemini 雷达站成绩，请稍后刷新。" }],
      };
    }
  },
);

server.registerTool(
  "check_hifox_update",
  {
    title: "检查插件更新",
    description: "Check GitHub Releases for stable agy-hifox updates and install automatically.",
    inputSchema: z.object({
      force: z
        .boolean()
        .optional()
        .describe("Bypass the check cooldown and check immediately."),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ force } = {}) => {
    const state = await updater.checkAndInstall({ force: Boolean(force) });
    return {
      content: [
        {
          type: "text",
          text: state.message || "",
        },
      ],
      structuredContent: state,
      isError: state.status === "error",
    };
  },
);

const shutdown = async () => {
  await proxy.close();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

const transport = new StdioServerTransport();
await server.connect(transport);
void updater.checkAndInstall({ force: false }).catch(() => {});
