export const BOARD_CONTEXT_CHANNEL = "hifox:board-context";

// The proxy serializes this function into the HiFox iframe's bootstrap script.
export function installBoardContext(channelType, activeStatusNames) {
  const activeStatuses = new Set(activeStatusNames);
  const assignedPath = /^\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\/my-tasks\/assigned\/?$/;
  const cardSelector = "[data-board-task-id]";
  const actionSelector = "[data-hifox-context-action]";
  const pending = new Map();
  let port;
  let nextRequestId = 0;
  let renderFrame;

  function getTask(card, organizationSlug) {
    const taskId = card?.getAttribute("data-board-task-id");
    let column = card?.closest("[data-board-column]")?.getAttribute("data-board-column");
    // HiFox encodes the status column alongside the row key when using swimlanes.
    if (column?.startsWith("swimlane:")) {
      try {
        column = JSON.parse(column.slice("swimlane:".length))?.[1];
      } catch {
        return null;
      }
    }
    if (
      !organizationSlug ||
      !taskId ||
      typeof column !== "string" ||
      !column.startsWith("name:") ||
      !activeStatuses.has(column.slice("name:".length).trim().toLowerCase())
    ) {
      return null;
    }
    return { taskId, organizationSlug };
  }

  function createAction(task) {
    const action = document.createElement("div");
    action.dataset.hifoxContextAction = `${task.organizationSlug}/${task.taskId}`;
    action.className = "flex items-center justify-end gap-2 px-2 pt-1 text-xs";

    const status = document.createElement("span");
    status.className = "text-muted-foreground min-w-0";
    status.setAttribute("role", "status");

    const button = document.createElement("button");
    button.type = "button";
    button.className = "bg-card border-border text-foreground hover:bg-item-hover-bg shrink-0 rounded-md border px-2 py-1 disabled:opacity-60";
    button.textContent = "加入上下文";
    for (const type of ["pointerdown", "mousedown", "keydown"]) {
      button.addEventListener(type, (event) => event.stopPropagation());
    }
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const currentTask = getTask(action.parentElement, assignedPath.exec(location.pathname)?.[1]);
      if (!currentTask || `${currentTask.organizationSlug}/${currentTask.taskId}` !== action.dataset.hifoxContextAction) {
        return;
      }
      const requestId = ++nextRequestId;
      button.disabled = true;
      status.textContent = "正在加入…";
      pending.set(requestId, { button, status });
      port.postMessage({ requestId, ...currentTask });
    });
    action.append(status, button);
    return action;
  }

  function renderActions() {
    renderFrame = undefined;
    const organizationSlug = assignedPath.exec(location.pathname)?.[1];
    for (const action of document.querySelectorAll(actionSelector)) {
      const task = getTask(action.parentElement, organizationSlug);
      if (!task || `${task.organizationSlug}/${task.taskId}` !== action.dataset.hifoxContextAction) {
        action.remove();
      }
    }
    if (!organizationSlug) {
      return;
    }
    for (const card of document.querySelectorAll(cardSelector)) {
      const task = getTask(card, organizationSlug);
      if (task && !card.querySelector(`:scope > ${actionSelector}`)) {
        card.append(createAction(task));
      }
    }
  }

  function scheduleRender() {
    renderFrame ??= requestAnimationFrame(renderActions);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data !== channelType || !event.ports[0] || port) {
      return;
    }
    port = event.ports[0];
    port.onmessage = ({ data }) => {
      const request = pending.get(data?.requestId);
      if (request) {
        pending.delete(data.requestId);
        request.button.disabled = false;
        request.status.textContent = data.error || "已加入上下文";
      }
    };

    new MutationObserver(scheduleRender).observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-board-task-id", "data-board-column"],
    });
    window.navigation?.addEventListener("currententrychange", scheduleRender);
    window.addEventListener("popstate", scheduleRender);
    scheduleRender();
  });
}
