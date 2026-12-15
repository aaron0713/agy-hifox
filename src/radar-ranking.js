// Keep full precision until the final sum (e.g. 98.52499999999999 → 98.53).
function round2(value) {
  return Math.round(value * 100 + 1e-8) / 100;
}

function sum(parts, field, divisor = 1) {
  if (parts.some((part) => !Number.isFinite(part[field]))) return null;
  return round2(parts.reduce((total, part) => total + part[field], 0) / divisor);
}

function medianPrice(rows) {
  const prices = rows
    .filter((row) => row.score !== null && row.usd !== null)
    .map((row) => row.usd)
    .sort((a, b) => a - b);
  if (!prices.length) return null;
  const mid = Math.floor(prices.length / 2);
  return prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
}

export function rankModels({ maximum, variants }, tasks) {
  if (!tasks.length) return [];
  const weight = tasks.reduce((total, task) => total + task.weight, 0);
  const rows = variants.map(({ name, effort, parts }) => {
    const selected = tasks.map(({ id }) => parts[id]);
    const points = selected.every((part) => Number.isFinite(part.fraction))
      ? tasks.reduce((total, task) => total + task.weight * parts[task.id].fraction, 0)
      : null;
    return {
      name,
      effort,
      score: points === null ? null : round2(maximum * points / weight),
      usd: sum(selected, "usd"),
      minutes: sum(selected, "seconds", 60),
      rank: null,
      recommended: false,
    };
  });
  rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) ||
    (a.usd ?? Number.MAX_VALUE) - (b.usd ?? Number.MAX_VALUE));

  const median = medianPrice(rows);
  const threshold = (rows[0]?.score ?? 0) * 0.9;
  // Earlier rows have a higher score or the same score at a lower or equal price.
  let bestPrice = Infinity;
  rows.forEach((row, index) => {
    if (row.score === null) return;
    const previous = rows[index - 1];
    row.rank = previous?.score === row.score ? previous.rank : index + 1;
    if (row.usd === null || row.score <= 0 || row.score < threshold) return;
    const tied = previous?.score === row.score && previous.usd === row.usd;
    row.recommended = tied ? previous.recommended : row.usd <= median && row.usd < bestPrice;
    bestPrice = Math.min(bestPrice, row.usd);
  });
  return rows;
}
