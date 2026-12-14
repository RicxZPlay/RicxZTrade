import { useMemo } from "react";
import { hourlyStats } from "./history.js";

export default function HourlyHistory({ candles }) {
  const stats = useMemo(() => hourlyStats(candles), [candles]);
  if (!stats) return null;
  const { count, up, down, label, total, allUp } = stats;
  const percent = n => (100 * n / count).toFixed(1).replace(".", ",") + "%";
  return (
    <div className="hourly-history" title={`Última hora fechada em relação às três médias. Alta em 24h em todos os cenários: ${total ? Math.round(100 * allUp / total) + "%" : "sem dados"} (${total} dias). Frequências passadas do próprio ativo.`}>
      <strong>{label}</strong>
      <span>Histórico 24h · {count} casos</span>
      {count >= 30 ? <span style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <span className="success">Alta {percent(up)}</span>
        <span className="danger">Queda {percent(down)}</span>
        {up + down < count && <span>Estável {percent(count - up - down)}</span>}
      </span> : <span>Amostra pequena</span>}
    </div>
  );
}
