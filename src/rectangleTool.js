export function borderDistance(point, start, end) {
  const dx = Math.abs(point.x - (start.x + end.x) / 2) - Math.abs(end.x - start.x) / 2;
  const dy = Math.abs(point.y - (start.y + end.y) / 2) - Math.abs(end.y - start.y) / 2;
  return Math.abs(Math.max(dx, dy));
}

export function rectangleEvents(draft, mark) {
  return {
    onPointerDown(event) {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      if (!draft) mark(event);
    },
    onPointerUp(event) {
      if (!event.isPrimary || !draft || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (Math.abs(event.clientX - bounds.left - draft.start.x) > 4 &&
          Math.abs(event.clientY - bounds.top - draft.start.y) > 4) mark(event);
    },
  };
}
