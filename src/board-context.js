export const BOARD_CONTEXT_CHANNEL = "hifox:board-context";

// The proxy serializes this function into the HiFox iframe's bootstrap script.
export function installBoardContext(channelType, activeStatusNames, iconUrl) {
  const activeStatuses = new Set(activeStatusNames);
  const assignedPath = /^\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\/my-tasks\/assigned\/?$/;
  const cardSelector = "[data-board-task-id]";
  const actionSelector = "[data-hifox-context-action]";
  const detailActionSelector = "[data-hifox-detail-context-action]";
  const summonSelector = 'button[data-testid="task-detail-chat-entry"]';
  const drawerSelector = '[data-testid="task-detail-drawer-panel"], [data-testid="task-detail-nested-drawer-panel"]';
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

  // The HiFox card is a link to /<workspace>/task/<identifier>. Match its
  // actual identifier, not the task title, checkbox, labels or duplicate IDs.
  function getMount(card, organizationSlug) {
    const prefix = `/${organizationSlug}/task/`;
    for (const link of card.querySelectorAll("a[href]")) {
      if (link.origin !== location.origin || !link.pathname.startsWith(prefix)) continue;
      let identifier;
      try {
        identifier = decodeURIComponent(link.pathname.slice(prefix.length).replace(/\/$/, ""));
      } catch {
        continue;
      }
      if (!identifier || identifier.includes("/")) continue;
      const code = [...link.querySelectorAll("p")].find(p => p.textContent.trim() === identifier);
      if (code) return { row: code.parentElement, code };
      // The identifier can be hidden in board preferences; HiFox keeps this
      // header row for working/queued badges even when the code isn't shown.
      const row = link.querySelector(".flex.min-w-0.items-center.gap-1\\.5");
      if (row) return { row };
    }
  }

  function getDetailTask(summon) {
    if (!summon?.isConnected || !summon.closest('[data-testid="task-detail-chat-section"]')) return null;
    const url = new URL(location.href);
    const parts = url.pathname.split("/").filter(Boolean);
    const organizationSlug = parts[0];
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(organizationSlug || "")) return null;
    const drawer = summon.closest(drawerSelector);
    let taskId;
    if (drawer) {
      // A nested detail can show a different task without changing the outer URL.
      // Read only the identifier button of this drawer, not the parent task.
      for (const menu of drawer.querySelectorAll('[data-testid="task-action-menu-trigger"]')) {
        if (menu.closest(drawerSelector) !== drawer) continue;
        const identifier = menu.closest(".h-11")?.querySelector("button[title].shrink-0.px-1.font-medium");
        taskId = identifier?.textContent.trim();
        if (taskId) break;
      }
      if (!taskId && drawer.matches('[data-testid="task-detail-drawer-panel"]')) {
        taskId = url.searchParams.get("selectedTask") || url.searchParams.get("taskId") || url.searchParams.get("task");
      }
    } else if (parts.length === 3 && /^tasks?$/.test(parts[1])) {
      try { taskId = decodeURIComponent(parts[2]); } catch { return null; }
    }
    return taskId && /^[a-zA-Z0-9_-]{1,128}$/.test(taskId) ? { organizationSlug, taskId } : null;
  }

  function taskKey(task) {
    return task ? `${task.organizationSlug}/${task.taskId}` : "";
  }

  function createAction(task, summon) {
    const action = document.createElement("span");
    if (summon) {
      action.dataset.hifoxDetailContextAction = taskKey(task);
      if (summon.closest('[data-testid="task-detail-chat-entry-card"]')) action.dataset.hifoxDetailSidebar = "";
    } else {
      action.dataset.hifoxContextAction = taskKey(task);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.title = "添加到Antigravity上下文";
    button.setAttribute("aria-label", button.title);
    const icon = document.createElement("img");
    icon.src = iconUrl;
    icon.alt = "";
    icon.draggable = false;
    button.append(icon);
    if (summon) {
      // Reuse the native button spacing, hover and theme styles, not its event handlers.
      button.className = summon.className;
      const label = document.createElement("span");
      label.className = summon.querySelector(":scope > span:last-child")?.className || "truncate";
      label.textContent = "加入上下文";
      button.append(label);
    }

    const status = document.createElement("span");
    status.setAttribute("role", "status");
    for (const type of ["pointerdown", "mousedown", "keydown", "keyup", "dblclick"]) {
      button.addEventListener(type, event => event.stopPropagation());
    }
    button.addEventListener("click", event => {
      // The containing card is itself a link. Stop both default navigation
      // and the host's delegated open-card event, including keyboard clicks.
      event.preventDefault();
      event.stopPropagation();
      const currentTask = summon
        ? getDetailTask(summon)
        : getTask(action.closest(cardSelector), assignedPath.exec(location.pathname)?.[1]);
      const key = summon ? action.dataset.hifoxDetailContextAction : action.dataset.hifoxContextAction;
      if (!currentTask || button.disabled || taskKey(currentTask) !== key) return;
      const requestId = ++nextRequestId;
      button.disabled = true;
      status.textContent = "正在加入…";
      pending.set(requestId, { button, status });
      port.postMessage({ requestId, ...currentTask });
    });
    action.append(button, status);
    return action;
  }

  function renderDetailActions() {
    for (const action of document.querySelectorAll(detailActionSelector)) {
      const summon = action.previousElementSibling;
      if (!summon?.matches(summonSelector) || taskKey(getDetailTask(summon)) !== action.dataset.hifoxDetailContextAction) {
        action.remove();
      }
    }
    for (const summon of document.querySelectorAll(summonSelector)) {
      if (summon.nextElementSibling?.matches(detailActionSelector)) continue;
      const task = getDetailTask(summon);
      if (task) summon.after(createAction(task, summon));
    }
  }

  function renderActions() {
    renderFrame = undefined;
    renderDetailActions();
    const organizationSlug = assignedPath.exec(location.pathname)?.[1];
    for (const action of document.querySelectorAll(actionSelector)) {
      const task = getTask(action.closest(cardSelector), organizationSlug);
      if (!task || `${task.organizationSlug}/${task.taskId}` !== action.dataset.hifoxContextAction) {
        action.remove();
      }
    }
    if (!organizationSlug) return;
    for (const card of document.querySelectorAll(cardSelector)) {
      const task = getTask(card, organizationSlug);
      if (!task) continue;
      const mount = getMount(card, organizationSlug);
      const action = card.querySelector(actionSelector);
      if (!mount) {
        action?.remove();
        continue;
      }
      const { row, code } = mount;
      const next = code ? code.nextElementSibling : row.firstElementChild;
      if (!action || action !== next) {
        row.insertBefore(action || createAction(task), next);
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
        const message = data.error || "已加入上下文";
        request.status.textContent = message;
        setTimeout(() => {
          if (request.status.textContent === message) request.status.textContent = "";
        }, data.error ? 8000 : 2200);
      }
    };

    const style = document.createElement("style");
    style.textContent = `
      [data-hifox-context-action] { position:relative; display:inline-flex; flex:none; vertical-align:middle; }
      [data-hifox-context-action] > button {
        display:inline-grid; place-items:center; box-sizing:border-box; width:20px; height:20px;
        border:0; padding:2px; border-radius:50%; background:transparent; cursor:pointer;
        transform: translateY(-2px);
      }
      [data-hifox-context-action] > button:hover { background:var(--item-hover-bg, #8882); }
      [data-hifox-context-action] > button:focus-visible { outline:2px solid currentColor; outline-offset:1px; }
      [data-hifox-context-action] > button:disabled { opacity:.6; cursor:wait; }
      [data-hifox-context-action] img { display:block; width:100%; height:100%; pointer-events:none; }
      [data-hifox-detail-context-action] { position:relative; display:inline-flex; flex:none; min-width:0; }
      [data-hifox-detail-sidebar] { display:flex; width:100%; }
      [data-hifox-detail-context-action] img { display:block; width:14px; height:14px; flex:none; pointer-events:none; }
      [data-hifox-detail-context-action] > button:disabled { opacity:.6; cursor:wait; }
      :is([data-hifox-context-action], [data-hifox-detail-context-action]) > [role="status"]:not(:empty) {
        position:absolute; top:100%; left:0; z-index:2; width:max-content; max-width:min(18rem, 60vw);
        padding:3px 6px; border-radius:4px; background:var(--popover, Canvas); color:var(--popover-foreground, CanvasText);
        font-size:12px; box-shadow:0 1px 5px #0003; pointer-events:none;
      }
    `;
    document.head.append(style);

    new MutationObserver(scheduleRender).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["data-board-task-id", "data-board-column", "data-testid", "href"],
    });
    window.navigation?.addEventListener("currententrychange", scheduleRender);
    window.addEventListener("popstate", scheduleRender);
    scheduleRender();
  });
}
