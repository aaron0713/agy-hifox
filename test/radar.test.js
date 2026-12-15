import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { rankModels } from "../src/radar-ranking.js";
import { loadModelRadar } from "../src/radar-source.js";

function fixture() {
  const tasks = [
    { id: "combined", weight: 60 },
    { id: "pompeii", weight: 45 },
    { id: "pelican", weight: 22.5 },
    { id: "candy", weight: 22.5 },
  ];
  const variant = { id: "hydrogen-low", effort: "low" };
  const items = tasks.map(({ id }, i) => ({
    variant_id: variant.id, task_id: id, judge: "done",
    points: [41.4, 19.999999999999996, 14.625, 22.5][i],
  }));
  const source = JSON.stringify({
    schema: 1, round: { id: "round", score_max: 150 }, tasks, items,
    models: [{ name: "Hydrogen", variants: [variant, { id: "untested", effort: "high" }] }],
  });
  const hash = createHash("sha256").update(source).digest("hex");
  const supplement = {
    schema: 1, formal: true, parent: "round", fourScoreSha256: hash,
    progress: { total: 1, graded: 1 },
    weights: { combined: 24, pompeii: 18, pelican: 9, candy: 9, nailong: 90 },
    rows: [{ model: "hydrogen", effort: "low", total: 111.41,
      nailong: { raw: 80, usd: 0.1, seconds: 30 } }],
  };
  const metrics = {
    schema: "gemini-iq-metrics/1", round_id: "round", score_source_sha256: hash,
    items: tasks.map(({ id }) => ({
      variant_id: variant.id, task_id: id, api_equivalent_usd: 0.069, duration_seconds: 15,
    })),
  };
  const calls = [];
  async function read(url, options) {
    const { origin, pathname } = new URL(url);
    calls.push({ origin, pathname, options });
    const files = {
      "/model-iq-data.json": source,
      "/model-iq-nailong.json": JSON.stringify(supplement),
      "/assets/model-iq.js": "const METRICS_URL = '/assets/model-iq-metrics-ab12.json';",
      "/assets/model-iq-metrics-ab12.json": JSON.stringify(metrics),
    };
    return new Response(files[pathname], { status: files[pathname] ? 200 : 404 });
  }
  return { read, calls, metrics, supplement };
}

test("uses fresh same-round sources and rescales only selected tasks", async () => {
  const { read, calls } = fixture();
  const board = await loadModelRadar(read);
  assert.equal(board.variants.length, 1);
  assert.deepEqual(board.warnings, []);
  const full = rankModels(board, board.tasks)[0];
  assert.deepEqual([full.score, full.usd, full.minutes], [111.41, 0.38, 1.5]);
  const four = rankModels(board, board.tasks.filter((task) => task.id !== "nailong"))[0];
  assert.deepEqual([four.score, four.usd, four.minutes], [98.53, 0.28, 1]);
  assert.equal(rankModels(board, [board.tasks.at(-1)])[0].score, 120);
  assert.deepEqual(rankModels(board, []), []);
  await loadModelRadar(read);
  assert.equal(calls.length, 8);
  for (const { origin, options } of calls) {
    assert.equal(origin, "https://geminiradar.com");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
  }
});

test("rejects mixed rounds and missing costs without treating them as free", async () => {
  const { read, metrics, supplement } = fixture();
  supplement.parent = "another-round";
  metrics.score_source_sha256 = "different-snapshot";
  const board = await loadModelRadar(read);
  assert.equal(board.tasks.length, 4);
  assert.equal(board.warnings.length, 2);
  const row = rankModels(board, board.tasks)[0];
  assert.equal(row.score, 98.53);
  assert.equal(row.usd, null);
  assert.equal(row.minutes, null);
  assert.equal(row.recommended, false);
});

test("missing per-task metrics only affect selections that include that task", async () => {
  const { read, metrics } = fixture();
  metrics.items[0].api_equivalent_usd = null;
  const board = await loadModelRadar(read);
  const full = rankModels(board, board.tasks)[0];
  assert.equal(full.minutes, 1.5);
  assert.equal(full.usd, null);
  assert.equal(full.recommended, false);
  assert.equal(rankModels(board, board.tasks.slice(1))[0].usd, 0.31);
});

test("recommends only affordable high scores without a better alternative", () => {
  const variants = [[100, 10], [95, 4], [95, 3], [95, 3], [94, 3], [90, 2], [70, 1], [null, 1]]
    .map(([score, usd]) => ({
      parts: { a: { fraction: score === null ? null : score / 100, usd, seconds: 1 } },
    }));
  const rows = rankModels({ variants, maximum: 100 }, [{ id: "a", weight: 1 }]);
  assert.deepEqual(rows.map((row) => row.rank), [1, 2, 2, 2, 5, 6, 7, null]);
  assert.deepEqual(rows.map((row) => row.recommended), [false, true, true, false, false, true, false, false]);
});
