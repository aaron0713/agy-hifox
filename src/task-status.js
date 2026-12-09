export const DEFAULT_ACTIVE_STATUSES = ["待开始", "进行中"];

const TODO_ALIASES = new Set(["待开始", "todo", "to do", "not started"]);
const IN_PROGRESS_ALIASES = new Set([
  "进行中",
  "in progress",
  "in_progress",
  "doing",
]);

export const ACTIVE_STATUS_NAMES = [...TODO_ALIASES, ...IN_PROGRESS_ALIASES];

function normalizeStatusToken(value) {
  return String(value || "").trim().toLowerCase();
}

function matchesSingleStatus(taskStatus, requested) {
  const req = normalizeStatusToken(requested);
  if (!req) {
    return false;
  }
  const name = normalizeStatusToken(taskStatus?.name);
  const category = normalizeStatusToken(taskStatus?.category);

  if (TODO_ALIASES.has(req)) {
    return name ? TODO_ALIASES.has(name) : category === "unstarted";
  }
  if (IN_PROGRESS_ALIASES.has(req)) {
    return IN_PROGRESS_ALIASES.has(name);
  }
  return name === req || category === req;
}

export function matchesRequestedStatuses(task, statuses) {
  const list =
    Array.isArray(statuses) && statuses.length > 0
      ? statuses
      : DEFAULT_ACTIVE_STATUSES;
  for (const item of list) {
    const token = normalizeStatusToken(item);
    if (
      token === "all" || token === "全部" || token === "*" ||
      matchesSingleStatus(task?.status, item)
    ) {
      return true;
    }
  }
  return false;
}

export function statusSortRank(status) {
  const name = normalizeStatusToken(status?.name);
  if (IN_PROGRESS_ALIASES.has(name)) {
    return 0;
  }
  if (TODO_ALIASES.has(name)) {
    return 1;
  }
  return 2;
}
