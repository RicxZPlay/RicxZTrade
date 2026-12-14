export default function Rectangle({ start, end, selected, draft }) {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const width = Math.abs(start.x - end.x);
  const height = Math.abs(start.y - end.y);
  return (
    <g stroke="#bc4bd6" fill="#ac33bf">
      <rect x={x} y={y} width={width} height={height} fillOpacity={0.17} />
      {(selected || draft) && [[x,y], [x+width,y], [x,y+height], [x+width,y+height]].map(([cx,cy], i) =>
        <circle key={i} cx={cx} cy={cy} r={3} fill="white" />
      )}
    </g>
  );
}
