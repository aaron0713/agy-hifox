import fs from "node:fs/promises";
import path from "node:path";

const SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export function normalizeWorkspaceSlug(input) {
  const raw = String(input || "").trim();
  if (!raw) {
    throw new Error("工作空间名称不能为空。");
  }

  let candidate = raw;
  if (/^https?:\/\//i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`无效的 HiFox URL: "${raw}"`);
    }
    const isHifoxHost =
      parsed.hostname === "hifox.com" || parsed.hostname.endsWith(".hifox.com");
    if (!isHifoxHost) {
      throw new Error(`不支持的域名 "${parsed.hostname}"，请输入 HiFox 工作空间名称。`);
    }
    const firstSegment = parsed.pathname.split("/").filter(Boolean)[0] || "";
    candidate = decodeURIComponent(firstSegment);
  } else {
    candidate = raw.replace(/^\/+|\/+$/g, "").split("/")[0] || "";
  }

  if (!SLUG_PATTERN.test(candidate)) {
    throw new Error(
      `无效的工作空间名称 "${candidate}"，请仅输入字母、数字、连字符或下划线（如 my-team）。`,
    );
  }
  return candidate;
}

export function buildAssignedTasksUrl(slug) {
  const normalized = normalizeWorkspaceSlug(slug);
  return `https://app.hifox.com/${encodeURIComponent(normalized)}/my-tasks/assigned`;
}

/**
 * Persists the user's selected HiFox workspace slug inside PLUGIN_DATA.
 */
export class WorkspaceConfig {
  constructor(filePath) {
    this.filePath = filePath;
    this.organizationSlug = null;
  }

  async load() {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.organizationSlug === "string") {
        this.organizationSlug = normalizeWorkspaceSlug(parsed.organizationSlug);
      }
    } catch {
      this.organizationSlug = null;
    }
  }

  getWorkspace() {
    return this.organizationSlug;
  }

  async setWorkspace(input) {
    const slug = normalizeWorkspaceSlug(input);
    this.organizationSlug = slug;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    await fs.writeFile(
      tmpPath,
      JSON.stringify({ organizationSlug: slug }, null, 2),
      { mode: 0o600 },
    );
    await fs.rename(tmpPath, this.filePath);
    return slug;
  }
}
