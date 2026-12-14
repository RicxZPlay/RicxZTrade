import { useRef, useState } from "react";
import { formatPrice } from "./market";

const corners = [["start", "start"], ["start", "end"], ["end", "start"], ["end", "end"]];

export default function Rectangle({ drawing, start, end, selected, draft, readPoint, onEdit }) {
  const drag = useRef(null);
  const [preview, setPreview] = useState(null);
  const points = preview?.points ?? { start, end };
  const prices = preview?.drawing ?? drawing;
  const x = Math.min(points.start.x, points.end.x);
  const y = Math.min(points.start.y, points.end.y);
  const width = Math.abs(points.start.x - points.end.x);
  const height = Math.abs(points.start.y - points.end.y);

  function begin(event, horizontal, vertical) {
    event.stopPropagation();
    if (!event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, horizontal, vertical };
  }

  function resize(event, finish) {
    event.stopPropagation();
    if (drag.current?.id !== event.pointerId) return;
    const { horizontal, vertical } = drag.current;
    const point = readPoint(event);
    let next = preview;
    if (point) {
      const updated = { ...drawing };
      const screen = { start, end };
      // Time and price can belong to different endpoints at a mixed corner.
      updated[horizontal] = { ...updated[horizontal], ...point, price: updated[horizontal].price };
      updated[vertical] = { ...updated[vertical], price: point.price };
      screen[horizontal] = { ...screen[horizontal], x: point.x };
      screen[vertical] = { ...screen[vertical], y: point.y };
      if (Math.abs(screen.start.x - screen.end.x) > 4 && Math.abs(screen.start.y - screen.end.y) > 4) {
        next = { drawing: updated, points: screen };
      }
    }
    if (finish) {
      if (next) onEdit(next.drawing);
      drag.current = null;
    }
    setPreview(finish ? null : next);
  }

  return (
    <g stroke="#bc4bd6" fill="#ac33bf">
      <rect x={x} y={y} width={width} height={height} fillOpacity={0.17} />
      {(selected || draft) && corners.map(([h, v]) =>
        <g key={h + v} transform={`translate(${points[h].x} ${points[v].y})`}
          style={{ pointerEvents: draft ? "none" : "all", touchAction: "none",
            cursor: (points[h].x === x) === (points[v].y === y) ? "nwse-resize" : "nesw-resize" }}
          onPointerDown={event => begin(event, h, v)}
          onPointerMove={event => resize(event, false)}
          onPointerUp={event => resize(event, true)}
          onLostPointerCapture={() => { drag.current = null; setPreview(null); }}
          onClick={event => event.stopPropagation()}>
          <circle r={12} fill="transparent" stroke="none" />
          <circle r={4} fill="white" strokeWidth={2} />
        </g>
      )}
      {(selected || draft) && ["start", "end"].map(key =>
        <PriceTag key={key} price={prices[key].price} y={points[key].y}
          offset={(points[key].y === y ? -1 : 1) * Math.max(0, (22 - height) / 2)} />
      )}
    </g>
  );
}

function PriceTag({ price, y, offset }) {
  const text = formatPrice(price).slice(1);
  const width = Math.max(52, text.length * 7.3 + 12);
  return (
    <g pointerEvents="none" stroke="none">
      <line x1="0" x2="100%" y1={y} y2={y} stroke="#bc4bd6" strokeDasharray="4 4" opacity=".6" />
      <svg x="100%" y={y + offset} overflow="visible" width={1} height={1}>
        <rect x={-width} y={-10} width={width} height={20} fill="#8834ad" rx={2} />
        <text x={-6} y={4} textAnchor="end" fontSize={12} fontFamily="monospace" fill="white">{text}</text>
      </svg>
    </g>
  );
}
