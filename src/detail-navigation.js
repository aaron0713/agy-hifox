// Serialized by proxy.mjs into the embedded HiFox document (no outer-scope imports).
export function installDetailNavigation() {
  const menuSelector = 'button[data-testid="task-action-menu-trigger"]';
  const marker = "data-hifox-detail-back";
  const detailPath = /^\/[^/]+\/tasks?\/[^/]+\/?$/;
  const assignedPath = /^\/[^/]+\/my-tasks\/assigned\/?$/;
  const workspace = (url) => /^\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})(?:\/|$)/.exec(url.pathname)?.[1];
  const hasDrawer = (url) => url.searchParams.has("selectedTask") || url.searchParams.has("taskId");
  let boardHref;
  let frame;

  // Remember the exact list URL, including filters, even on hosts without window.navigation.
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("[data-board-task-id] a[href]");
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const current = new URL(location.href);
    if (!detailPath.test(current.pathname) && !hasDrawer(current)) boardHref = current.href;
  }, true);

  function goBack(menu) {
    // An in-place drawer can open without a history entry. Use its own close handler.
    const drawer = menu.closest('[data-testid="task-detail-drawer-panel"], [data-testid="task-detail-nested-drawer-panel"]');
    if (drawer) {
      const toolbar = menu.closest(".h-11");
      const close = toolbar?.querySelector('button:is([aria-label="关闭"],[aria-label="Close"],[aria-label="閉じる"],[aria-label="닫기"])');
      if (close) { close.click(); return; }
    }
    const current = new URL(location.href);
    const slug = workspace(current);
    if (!slug) return;
    const previous = window.navigation?.entries().find((entry) => entry.index === window.navigation.currentEntry?.index - 1);
    if (previous?.url) {
      const url = new URL(previous.url);
      if (url.origin === current.origin && workspace(url) === slug && !hasDrawer(url) &&
          (url.href === boardHref || assignedPath.test(url.pathname))) {
        history.back();
        return;
      }
    }
    if (boardHref && workspace(new URL(boardHref)) === slug) {
      location.replace(boardHref);
    } else if (!detailPath.test(current.pathname) && hasDrawer(current)) {
      // A directly linked drawer: retain its board filters and remove only detail state.
      for (const name of ["selectedTask", "taskId", "ai", "conversationId"]) current.searchParams.delete(name);
      location.replace(current.href);
    } else {
      location.replace(`/${slug}/my-tasks/assigned`);
    }
  }

  function render() {
    frame = undefined;
    const menus = document.querySelectorAll(menuSelector);
    const anchors = new Set();
    for (const menu of menus) {
      // The menu is wrapped with its own badge. Keep our button outside that wrapper.
      const anchor = menu.closest("span.relative.inline-flex") || menu;
      anchors.add(anchor);
      if (anchor.previousElementSibling?.hasAttribute(marker)) continue;
      const back = document.createElement("button");
      back.type = "button";
      back.className = menu.className;
      back.setAttribute(marker, "");
      back.setAttribute("aria-label", "返回");
      back.title = "返回";
      back.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m12 19-7-7 7-7M5 12h14"/></svg>';
      back.addEventListener("click", () => {
        const currentMenu = anchor.matches(menuSelector) ? anchor : anchor.querySelector(menuSelector);
        if (currentMenu) goBack(currentMenu);
      });
      anchor.before(back);
    }
    for (const back of document.querySelectorAll(`[${marker}]`)) {
      if (!anchors.has(back.nextElementSibling)) back.remove();
    }
  }

  const schedule = () => { frame ??= requestAnimationFrame(render); };
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["data-testid"],
  });
  schedule();
}
