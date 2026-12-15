import { createHash } from "node:crypto";

const TASK_NAMES = {
  combined: "秦始皇",
  pompeii: "庞贝",
  pelican: "鹈鹕",
  candy: "糖果",
  nailong: "奶龙",
};
const TASK_ORDER = Object.keys(TASK_NAMES);

async function readMetrics(read) {
  // Only extract the versioned JSON path. Never run remote JavaScript.
  const script = await read("/assets/model-iq.js");
  const path = script.match(/\/assets\/model-iq-metrics-[a-f0-9]+\.json/)?.[0];
  return path ? JSON.parse(await read(path)) : null;
}

function indexItems(items) {
  return new Map(items.map((item) => [item.variant_id + ":" + item.task_id, item]));
}

function validWeight(weight) {
  return Number.isFinite(weight) && weight > 0;
}

function matchesSupplement(data, digest, supplement) {
  if (supplement?.schema !== 1 || supplement.formal !== true ||
      supplement.parent !== data.round.id || supplement.fourScoreSha256 !== digest) {
    return false;
  }
  const { rows, progress, weights } = supplement;
  const ids = [...data.tasks.map((task) => task.id), "nailong"];
  return Array.isArray(rows) && rows.length > 0 &&
    progress?.total === rows.length && progress.graded === rows.length &&
    ids.every((id) => validWeight(weights?.[id])) &&
    rows.every((row) => Number.isFinite(row.total) &&
      Number.isFinite(row.nailong?.raw) && row.nailong.raw >= 0 && row.nailong.raw <= 100);
}

function taskResult(points, weight, usd, seconds) {
  return {
    fraction: Number.isFinite(points) && points >= 0 && points <= weight ? points / weight : null,
    usd: Number.isFinite(usd) && usd >= 0 ? usd : null,
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
  };
}

export async function loadModelRadar(fetchImpl = fetch) {
  const signal = AbortSignal.timeout(20_000);
  const stamp = Date.now();
  async function read(path) {
    const response = await fetchImpl("https://geminiradar.com" + path + "?_=" + stamp, {
      signal,
      cache: "no-store",
      headers: { "Cache-Control": "no-cache, no-store" },
      redirect: "error",
    });
    if (!response.ok) throw new Error("Radar HTTP " + response.status);
    return response.text();
  }

  const [source, supplement, metrics] = await Promise.all([
    read("/model-iq-data.json"),
    read("/model-iq-nailong.json").then(JSON.parse).catch(() => null),
    readMetrics(read).catch(() => null),
  ]);
  const data = JSON.parse(source);
  const maximum = data.round?.score_max;
  if (data.schema !== 1 || !data.round?.id || !Number.isFinite(maximum) || maximum <= 0 ||
      !data.tasks?.length || !data.tasks.every(({ id, weight }) =>
        typeof id === "string" && id && validWeight(weight))) {
    throw new Error("Invalid Radar score data");
  }

  const digest = createHash("sha256").update(source).digest("hex");
  const scores = indexItems(data.items);
  const costs = metrics?.schema === "gemini-iq-metrics/1" &&
    metrics.round_id === data.round.id && metrics.score_source_sha256 === digest &&
    Array.isArray(metrics.items) ? indexItems(metrics.items) : new Map();

  const tasks = data.tasks.map(({ id, weight }) => ({ id, weight, name: TASK_NAMES[id] ?? id }));
  const warnings = [];
  let extra;
  if (!tasks.some((task) => task.id === "nailong")) {
    if (matchesSupplement(data, digest, supplement)) {
      extra = new Map(supplement.rows.map((row) => [row.model + "-" + row.effort, row.nailong]));
      tasks.push({ id: "nailong", name: TASK_NAMES.nailong });
      for (const task of tasks) task.weight = supplement.weights[task.id];
    } else {
      warnings.push("未取得同批次的奶龙正式成绩，本次仅展示基础题。");
    }
  }

  tasks.sort((a, b) => TASK_ORDER.indexOf(a.id) - TASK_ORDER.indexOf(b.id));
  const variants = [];
  for (const model of data.models) {
    for (const { id, effort } of model.variants) {
      const work = extra?.get(id);
      if (extra && !work) continue;
      const parts = Object.fromEntries(data.tasks.map((task) => {
        const key = id + ":" + task.id;
        const item = scores.get(key);
        const cost = costs.get(key);
        const points = item?.judge === "done" ? item.points : null;
        return [task.id, taskResult(points, task.weight, cost?.api_equivalent_usd, cost?.duration_seconds)];
      }));
      if (work) parts.nailong = taskResult(work.raw, 100, work.usd, work.seconds);
      if (Object.values(parts).some((part) => part.fraction !== null)) {
        variants.push({ name: model.name, effort: effort.toUpperCase(), parts });
      }
    }
  }
  if (!variants.length) throw new Error("No Radar scores");
  if (variants.some(({ parts }) => Object.values(parts).some((p) => p.usd === null || p.seconds === null))) {
    warnings.push("部分费用或耗时缺失，相关合计显示为 —。");
  }
  return { maximum, tasks, variants, completedAt: data.round.completed_at, warnings };
}
