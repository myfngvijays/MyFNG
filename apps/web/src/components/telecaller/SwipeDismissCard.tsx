'use client';

import { useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react';

const DISMISS_DX = 72;
const DISMISS_DY_UP = 52;

type Props = {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  onDismiss: () => void;
};

/** Swipe left, right, or up to dismiss; light drag on inner buttons still works when movement is tiny. */
export default function SwipeDismissCard({ children, className = '', style, onDismiss }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const dragging = useRef(false);

  const clearMotion = () => {
    const el = root.current;
    if (!el) return;
    el.style.transform = '';
    el.style.opacity = '';
    el.style.transition = '';
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    start.current = { x: e.clientX, y: e.clientY };
    dragging.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current || !root.current) return;
    const dx = e.clientX - start.current.x;
    const dy = e.clientY - start.current.y;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) dragging.current = true;
    if (!dragging.current) return;
    root.current.style.transition = '';
    root.current.style.transform = `translate(${dx}px, ${dy}px)`;
    const dist = Math.sqrt(dx * dx + dy * dy);
    root.current.style.opacity = String(Math.max(0.4, 1 - dist / 240));
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (!start.current || !root.current) {
      start.current = null;
      return;
    }
    const dx = e.clientX - start.current.x;
    const dy = e.clientY - start.current.y;
    const up = dy < -DISMISS_DY_UP;
    const side = Math.abs(dx) > DISMISS_DX;
    if (dragging.current && (up || side)) {
      const el = root.current;
      const exitX = dx >= 0 ? 140 : -140;
      const exitY = dy < 0 ? -100 : dy > 0 ? 100 : 0;
      el.style.transition = 'transform 0.16s ease, opacity 0.16s ease';
      el.style.transform = `translate(${dx + exitX}px, ${dy + exitY}px)`;
      el.style.opacity = '0';
      window.setTimeout(() => onDismiss(), 170);
    } else if (dragging.current) {
      const el = root.current;
      el.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
      clearMotion();
      window.setTimeout(clearMotion, 220);
    }
    start.current = null;
    dragging.current = false;
  };

  const onPointerCancel = () => {
    clearMotion();
    start.current = null;
    dragging.current = false;
  };

  return (
    <div
      ref={root}
      className={className}
      style={{ touchAction: 'none', ...style }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {children}
    </div>
  );
}