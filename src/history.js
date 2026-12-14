import { toChartLsma, toChartSma } from "./market.js";

const hour = 3600000;
export const regimes = ["Abaixo das três", "Entre as médias", "Acima das três"];

export function hourlyRows(candles) {
  const bars = candles.filter(c => c.closed && Number.isFinite(c.close) && c.open > 0);
  let start = 0;
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].openTime - bars[i - 1].openTime !== hour) start = i;
  }
  const data = bars.slice(start);
  if (data.length < 3800) return [];
  const ma = toChartSma(data, 800);
  const fast = toChartLsma(data, 1700);
  const slow = toChartLsma(data, 3800);
  return slow.map(({ value: b }, i) => {
    const bar = data[i + 3799];
    const a = fast[i + 2100].value;
    const m = ma[i + 3000].value;
    const regime = bar.close > Math.max(a,b,m) ? 2 : bar.close < Math.min(a,b,m) ? 0 : 1;
    return { ...bar, a, b, m, regime };
  });
}

// Sample at the same UTC hour on prior days so 24h outcomes never overlap.
export function hourlyStats(candles) {
  const rows = hourlyRows(candles);
  const last = rows.at(-1);
  if (!last) return null;
  let count = 0, up = 0, down = 0, total = 0, allUp = 0;
  for (let i = rows.length - 25; i >= 0; i -= 24) {
    const change = rows[i + 24].close - rows[i].close;
    total++;
    if (change > 0) allUp++;
    if (rows[i].regime !== last.regime) continue;
    count++;
    if (change > 0) up++;
    if (change < 0) down++;
  }
  return { label: regimes[last.regime], count, up, down, total, allUp };
}
