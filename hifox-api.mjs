import { normalizeWorkspaceSlug } from "./workspace-config.mjs";
import {
  DEFAULT_ACTIVE_STATUSES,
  matchesRequestedStatuses,
  statusSortRank,
} from "./src/task-status.js";

export { DEFAULT_ACTIVE_STATUSES, matchesRequestedStatuses } from "./src/task-status.js";

const DEFAULT_API_ORIGIN = "https://api.hifox.com";
const DEFAULT_APP_ORIGIN = "https://app.hifox.com";

export class HifoxAuthError extends Error {
  constructor(message = "未登录 HiFox，请先在 HiFox Tasks 面板中完成登录。") {
    super(message);
    this.name = "HifoxAuthError";
    this.code = "AUTH_REQUIRED";
  }
}

export class HifoxWorkspaceRequiredError extends Error {
  constructor(
    message = "尚未配置 HiFox 工作空间名称，请提供工作空间名称（例如 URL https://app.hifox.com/<工作空间>/my-tasks/assigned 中的路径名）。",
    organizations = [],
  ) {
    super(message);
    this.name = "HifoxWorkspaceRequiredError";
    this.code = "WORKSPACE_REQUIRED";
    this.organizations = organizations;
  }
}

function truncateText(text, maxChars = 12000) {
  if (!text || text.length <= maxChars) {
    return text || "";
  }
  return `${text.slice(0, maxChars)}\n\n...(内容过长，已截断，共 ${text.length} 字符)`;
}

function mapTask(task, spacesById, orgSlug, appOrigin) {
  const space = task?.spaceId ? spacesById.get(task.spaceId) : null;
  const labels = Array.isArray(task?.labels)
    ? task.labels
        .map((l) => (typeof l === "string" ? l : l?.name))
        .filter(Boolean)
    : [];
  const fallbackUrl = task?.identifier
    ? `${appOrigin}/${encodeURIComponent(orgSlug)}/task/${encodeURIComponent(task.identifier)}`
    : `${appOrigin}/${encodeURIComponent(orgSlug)}/my-tasks/assigned`;

  return {
    id: task.id,
    identifier: task.identifier || task.id,
    title: task.title || "",
    description: task.description || "",
    status: task.status
      ? {
          id: task.status.id,
          name: task.status.name || "",
          category: task.status.category || "",
          color: task.status.color || "",
        }
      : { id: "", name: "", category: "", color: "" },
    priority: task.priority || "none",
    spaceId: task.spaceId || "",
    spaceName: space?.name || "",
    labels,
    startDate: task.startDate || null,
    dueDate: task.dueDate || null,
    subtasksCount: Number(task.subtasksCount || 0),
    url: task.url || fallbackUrl,
    updatedAt: task.updatedAt || task.createdAt || null,
  };
}

function normalizeComment(comment) {
  const author =
    comment?.author?.name ||
    comment?.creator?.name ||
    comment?.user?.name ||
    comment?.authorName ||
    comment?.createdBy?.name ||
    "成员";
  const content =
    typeof comment?.content === "string"
      ? comment.content
      : typeof comment?.body === "string"
        ? comment.body
        : typeof comment?.text === "string"
          ? comment.text
          : JSON.stringify(comment?.content ?? "");
  return {
    id: comment?.id || "",
    author,
    createdAt: comment?.createdAt || comment?.updatedAt || null,
    content: content.trim(),
  };
}

export function formatTaskListMarkdown({
  organization,
  statuses,
  tasks,
  assignedOnly = true,
}) {
  const scopeLabel = assignedOnly ? "指派给我的" : "组织内";
  const statusLabel = (statuses?.length ? statuses : DEFAULT_ACTIVE_STATUSES).join(
    " / ",
  );
  const header = `### HiFox ${scopeLabel}任务（${organization?.name || organization?.slug || "HiFox"} · 状态：${statusLabel}，共 ${tasks.length} 条）`;
  if (tasks.length === 0) {
    return `${header}\n\n当前没有符合条件的任务卡片。`;
  }

  const lines = [header, ""];
  for (const task of tasks) {
    const meta = [
      task.status?.name,
      task.spaceName,
      task.priority !== "none" ? `优先级: ${task.priority}` : "",
    ]
      .filter(Boolean)
      .join(" | ");
    lines.push(`- **[${task.identifier}] ${task.title}**（${meta}）`);
    lines.push(`  - 链接: ${task.url}`);
    if (task.description) {
      const compact = truncateText(task.description.trim(), 500).replace(
        /\n+/g,
        "\n    ",
      );
      lines.push(`  - 描述:\n    ${compact}`);
    }
  }
  return lines.join("\n");
}

export function formatTaskDetailMarkdown({
  organization,
  task,
  subtasks = [],
  comments = [],
}) {
  const lines = [
    `## [${task.identifier}] ${task.title}`,
    "",
    `- **工作空间**: ${organization?.name || organization?.slug || "HiFox"}`,
    `- **状态**: ${task.status?.name || "未知"}`,
    task.spaceName ? `- **空间**: ${task.spaceName}` : null,
    task.priority && task.priority !== "none"
      ? `- **优先级**: ${task.priority}`
      : null,
    task.labels?.length ? `- **标签**: ${task.labels.join(", ")}` : null,
    task.dueDate ? `- **截止时间**: ${task.dueDate}` : null,
    `- **任务链接**: ${task.url}`,
    "",
    "### 任务描述",
    task.description
      ? truncateText(task.description.trim(), 12000)
      : "（无描述）",
  ].filter((line) => line !== null);

  if (subtasks.length > 0) {
    lines.push("", `### 子任务（${subtasks.length}）`);
    for (const sub of subtasks) {
      lines.push(
        `- [${sub.identifier}] ${sub.title}（${sub.status?.name || "未知"}）`,
      );
    }
  }

  lines.push("", `### 评论与上下文记录（${comments.length}）`);
  if (comments.length === 0) {
    lines.push("（暂无评论）");
  } else {
    for (const c of comments) {
      const time = c.createdAt ? ` (${c.createdAt})` : "";
      lines.push(`- **${c.author}**${time}:`);
      lines.push(
        `  ${truncateText(c.content || "（空）", 2000).replace(/\n+/g, "\n  ")}`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Server-side HiFox REST API client backed by CookieJar and WorkspaceConfig.
 */
export function createHifoxApi({
  cookieJar,
  workspaceConfig,
  apiOrigin = DEFAULT_API_ORIGIN,
  appOrigin = DEFAULT_APP_ORIGIN,
}) {
  async function apiGet(pathname, extraHeaders = {}) {
    const url = new URL(pathname, apiOrigin);
    const headers = {
      accept: "application/json",
      origin: appOrigin,
      referer: `${appOrigin}/`,
      ...extraHeaders,
    };
    const cookieHeader = cookieJar.getCookieHeader(url.hostname, url.pathname);
    if (cookieHeader) {
      headers.cookie = cookieHeader;
    }

    const res = await fetch(url, { method: "GET", headers });
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      await cookieJar.setFromHeaders(url.hostname, url.pathname, setCookies);
    }

    const payload = await res.json().catch(() => null);
    if (res.status === 401) {
      throw new HifoxAuthError();
    }
    if (!res.ok) {
      const msg =
        payload?.error?.message ||
        payload?.message ||
        `HiFox API error: ${res.status} ${res.statusText}`;
      throw new Error(msg);
    }
    return payload;
  }

  async function resolveContext(organizationSlug, saveWorkspace = true) {
    const payload = await apiGet("/rest/v1/auth/accounts");
    const accounts = payload?.data?.accounts;
    if (!Array.isArray(accounts) || accounts.length === 0) {
      throw new HifoxAuthError();
    }
    const account = accounts[0];
    const orgs = Array.isArray(account.organizations)
      ? account.organizations.map((o) => ({
          id: o.id || "",
          name: o.name || o.slug || "",
          slug: o.slug || "",
        }))
      : [];

    let slug = null;
    if (organizationSlug && String(organizationSlug).trim()) {
      slug = normalizeWorkspaceSlug(organizationSlug);
      if (workspaceConfig && saveWorkspace) {
        await workspaceConfig.setWorkspace(slug);
      }
    } else if (workspaceConfig) {
      slug = workspaceConfig.getWorkspace();
    }

    if (!slug) {
      throw new HifoxWorkspaceRequiredError(undefined, orgs);
    }

    const org = orgs.find((o) => o.slug === slug) || {
      id: "",
      name: slug,
      slug,
    };

    return {
      account,
      org,
      headers: {
        "X-Organization-Slug": org.slug,
        "X-User-Account-ID": account.id,
      },
    };
  }

  async function fetchSpacesMap(headers) {
    const map = new Map();
    try {
      const payload = await apiGet("/rest/v1/spaces", headers);
      for (const space of payload?.data || []) {
        if (space?.id) {
          map.set(space.id, space);
        }
      }
    } catch {
      // Space metadata is enrichment only; keep task fetching resilient.
    }
    return map;
  }

  async function listTasks({
    statuses = DEFAULT_ACTIVE_STATUSES,
    assignedOnly = true,
    organizationSlug,
    limit = 50,
  } = {}) {
    const { account, org, headers } = await resolveContext(organizationSlug);
    const effectiveStatuses =
      Array.isArray(statuses) && statuses.length > 0
        ? statuses
        : DEFAULT_ACTIVE_STATUSES;

    const spacesPromise = fetchSpacesMap(headers);
    const allTasks = [];
    const pageLimit = 100;
    const maxPages = 5;

    for (let page = 0; page < maxPages; page += 1) {
      const offset = page * pageLimit;
      const params = new URLSearchParams({
        limit: String(pageLimit),
        offset: String(offset),
      });
      if (assignedOnly) {
        params.set("assigneeId", account.id);
      }
      const res = await apiGet(`/rest/v1/tasks?${params.toString()}`, headers);
      const items = Array.isArray(res?.data) ? res.data : [];
      allTasks.push(...items);

      const total = Number(res?.meta?.pagination?.total ?? items.length);
      if (items.length === 0 || allTasks.length >= total) {
        break;
      }
    }

    const spacesById = await spacesPromise;
    const filtered = allTasks
      .filter((t) => matchesRequestedStatuses(t, effectiveStatuses))
      .map((t) => mapTask(t, spacesById, org.slug, appOrigin))
      .sort((a, b) => {
        const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
        if (rankDiff !== 0) {
          return rankDiff;
        }
        const aTime = a.updatedAt ? Date.parse(a.updatedAt) : 0;
        const bTime = b.updatedAt ? Date.parse(b.updatedAt) : 0;
        return bTime - aTime;
      })
      .slice(0, limit);

    return {
      account: {
        id: account.id,
        name: account.name || "",
        email: account.email || "",
      },
      organization: org,
      statuses: effectiveStatuses,
      assignedOnly,
      tasks: filtered,
    };
  }

  async function getTaskDetail(taskId, { organizationSlug, saveWorkspace } = {}) {
    const trimmed = String(taskId || "").trim();
    if (!trimmed) {
      throw new Error("taskId is required.");
    }
    const { org, headers } = await resolveContext(organizationSlug, saveWorkspace);

    const [taskRes, spacesById] = await Promise.all([
      apiGet(`/rest/v1/tasks/${encodeURIComponent(trimmed)}`, headers),
      fetchSpacesMap(headers),
    ]);
    const rawTask = taskRes?.data;
    if (!rawTask?.id) {
      throw new Error(`Task "${trimmed}" not found.`);
    }

    const task = mapTask(rawTask, spacesById, org.slug, appOrigin);

    const commentsPromise = apiGet(
      `/rest/v1/tasks/${encodeURIComponent(rawTask.id)}/comments`,
      headers,
    )
      .then((res) =>
        (Array.isArray(res?.data) ? res.data : []).map(normalizeComment),
      )
      .catch(() => []);

    const subtasksPromise =
      task.subtasksCount > 0
        ? apiGet(
            `/rest/v1/tasks?parentTaskId=${encodeURIComponent(rawTask.id)}&limit=50`,
            headers,
          )
            .then((res) =>
              (Array.isArray(res?.data) ? res.data : []).map((st) =>
                mapTask(st, spacesById, org.slug, appOrigin),
              ),
            )
            .catch(() => [])
        : Promise.resolve([]);

    const [comments, subtasks] = await Promise.all([
      commentsPromise,
      subtasksPromise,
    ]);

    const markdown = formatTaskDetailMarkdown({
      organization: org,
      task,
      subtasks,
      comments,
    });

    return {
      organization: org,
      task,
      subtasks,
      comments,
      markdown,
    };
  }

  return {
    listTasks,
    getTaskDetail,
  };
}
