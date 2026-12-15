import { rankModels } from "./radar-ranking.js";

const HOUR = 60 * 60 * 1000;

function formatMetric(value) {
  return value === null ? "—" : value.toFixed(2);
}

function makeRow(row, maximum) {
  const tr = document.createElement("tr");
  tr.insertCell().textContent = row.rank ?? "—";
  const model = tr.insertCell();
  const name = document.createElement("span");
  name.textContent = row.name;
  const effort = document.createElement("small");
  effort.textContent = row.effort;
  if (row.recommended) {
    tr.className = "radar-pick";
    const star = document.createElement("span");
    star.textContent = " ★";
    star.setAttribute("aria-label", "推荐");
    effort.append(star);
  }
  model.append(name, effort);
  const score = tr.insertCell();
  if (row.score !== null) {
    const meter = document.createElement("span");
    meter.className = "radar-meter";
    meter.style.setProperty("--score", (row.score / maximum) * 100 + "%");
    score.append(meter);
  }
  score.append(formatMetric(row.score));
  tr.insertCell().textContent = formatMetric(row.usd);
  tr.insertCell().textContent = formatMetric(row.minutes);
  return tr;
}

export function setupRadar(app) {
  const dialog = document.getElementById("radar-dialog");
  const refresh = document.getElementById("radar-refresh");
  const meta = document.getElementById("radar-meta");
  const filters = document.getElementById("radar-filters");
  const tasks = document.getElementById("radar-tasks");
  const selectAll = document.getElementById("radar-all");
  const status = document.getElementById("radar-status");
  const results = document.getElementById("radar-results");
  const rows = document.getElementById("radar-rows");
  const excluded = new Set();
  let board;
  let request;
  let timer;

  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function render() {
    const selected = board.tasks.filter((task) => !excluded.has(task.id));
    const weight = selected.reduce((total, task) => total + task.weight, 0);
    for (const [i, label] of Array.from(tasks.children).entries()) {
      const task = board.tasks[i];
      const checked = !excluded.has(task.id);
      label.querySelector("input").checked = checked;
      label.querySelector("small").textContent = checked
        ? Number((100 * task.weight / weight).toFixed(1)) + "%" : "—";
    }
    selectAll.disabled = selected.length === board.tasks.length;
    results.hidden = !selected.length;
    showStatus(selected.length ? board.warnings.join(" ") : "请至少选择一道测试题。");
    rows.replaceChildren(...rankModels(board, selected).map((row) => makeRow(row, board.maximum)));
  }

  function makeFilter({ id, name }) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = id;
    input.addEventListener("change", () => {
      if (input.checked) excluded.delete(id);
      else excluded.add(id);
      render();
      results.scrollTop = 0;
    });
    label.append(input, name, document.createElement("small"));
    return label;
  }

  function clearBoard() {
    board = null;
    meta.textContent = "";
    filters.hidden = results.hidden = true;
    tasks.replaceChildren();
    rows.replaceChildren();
    showStatus("");
  }

  async function reload() {
    if (request || !dialog.open) return;
    const controller = new AbortController();
    request = controller;
    refresh.disabled = true;
    refresh.textContent = "刷新中";
    if (!board) showStatus("正在读取 Gemini 雷达站成绩…");
    try {
      const result = await app.callServerTool(
        { name: "get_model_radar", arguments: {} },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (result.isError || !result.structuredContent) throw new Error("No Radar results");
      board = result.structuredContent;
      const date = board.completedAt?.slice(0, 10);
      const time = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      meta.textContent = (date ? date + " 批次 · " : "") + time + " 更新";
      document.getElementById("radar-max").textContent = " / " + board.maximum;
      tasks.replaceChildren(...board.tasks.map(makeFilter));
      filters.hidden = false;
      render();
    } catch {
      if (controller.signal.aborted) return;
      clearBoard();
      showStatus("暂时无法读取 Gemini 雷达站成绩，请稍后刷新。");
    } finally {
      if (request === controller) {
        request = null;
        refresh.disabled = false;
        refresh.textContent = "刷新";
      }
    }
  }

  function stop() {
    clearInterval(timer);
    request?.abort();
    request = null;
    excluded.clear();
    clearBoard();
    document.getElementById("radar-help").open = false;
  }

  document.getElementById("btn-radar").addEventListener("click", () => {
    dialog.showModal();
    void reload();
    timer = setInterval(reload, HOUR);
  });
  selectAll.addEventListener("click", () => {
    excluded.clear();
    render();
    results.scrollTop = 0;
  });
  refresh.addEventListener("click", reload);
  document.getElementById("radar-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", stop);
  app.onteardown = async () => {
    stop();
    return {};
  };
}
