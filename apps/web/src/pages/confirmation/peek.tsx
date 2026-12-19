// A number of the statistics that opens the orders it counts (the owner, 2 Dec 2026: « 5 when we hover and 4 if we click
// »): a small bubble by the number while a mouse is on it, a window on a click — or on a tap: a finger does not hover.
// One place for both tables that do it: Confirmées' (StatsOrders.tsx) and En cours' (EnCoursOrders.tsx).
import { CSSProperties, MouseEvent, ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** a mouse that hovers (not a finger): the bubble is for it only */
function useCanHover() {
  const q = '(hover: hover) and (pointer: fine)';
  const [ok, setOk] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setOk(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return ok;
}

/** The number under the mouse (`peek`: its bubble) and the one pressed (`open`: its window). `on(of)`: a number's own
 *  handlers; `hold`: the bubble's, so it stays while the mouse is on it. */
export function usePeek<T>() {
  const [peek, setPeek] = useState<{ of: T; el: HTMLElement } | null>(null);
  const [open, setOpen] = useState<T | null>(null);
  const timer = useRef<number>();
  const hover = useCanHover();
  const later = (f: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(f, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // the bubble sits by its number: a scroll moves the number away, so it closes
  useEffect(() => {
    if (!peek) return;
    const off = () => setPeek(null);
    window.addEventListener('scroll', off, true);
    window.addEventListener('resize', off);
    return () => {
      window.removeEventListener('scroll', off, true);
      window.removeEventListener('resize', off);
    };
  }, [peek]);
  /** the window, whatever the bubble was doing */
  const show = (of: T) => {
    window.clearTimeout(timer.current);
    setPeek(null);
    setOpen(of);
  };
  /** A press that moves the page (a name of the table: back to the top): the numbers that stop under a mouse that stays
   *  where it is open no bubble. */
  const still = useRef<{ x: number; y: number } | null>(null);
  const hush = (e: { clientX: number; clientY: number }) => {
    still.current = { x: e.clientX, y: e.clientY };
  };
  const on = (of: T) => ({
    onMouseEnter: hover
      ? (e: MouseEvent<HTMLElement>) => {
          if (still.current?.x === e.clientX && still.current.y === e.clientY) return;
          still.current = null;
          const el = e.currentTarget;
          later(() => setPeek({ of, el }), peek ? 80 : 280);
        }
      : undefined,
    onMouseLeave: hover ? () => later(() => setPeek(null), 220) : undefined,
    onClick: (e: MouseEvent<HTMLElement>) => {
      // (a line of the table may open something itself: the number opens its orders only)
      e.stopPropagation();
      show(of);
    },
  });
  const hold = { onEnter: () => window.clearTimeout(timer.current), onLeave: () => later(() => setPeek(null), 220), onClose: () => setPeek(null) };
  return { peek, open, on, hold, show, hush, close: () => setOpen(null) };
}

/** The bubble itself: under the number, or over it when the screen has no room below; never off the screen's sides.
 *  `data`: what it shows (its height changes once it comes). */
export function PeekBox({ el, label, data, onEnter, onLeave, onClose, children }: { el: HTMLElement; label: string; data: unknown; onEnter: () => void; onLeave: () => void; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; arrow: number; up: boolean } | null>(null);
  useLayoutEffect(() => {
    const r = el.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 300;
    const w = ref.current?.offsetWidth ?? 400;
    const up = r.bottom + 12 + h > window.innerHeight - 8 && r.top - 12 - h > 8;
    const left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2));
    setPos({ top: up ? r.top - 12 - h : r.bottom + 12, left, arrow: r.left + r.width / 2 - left, up });
  }, [el, data]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div
      ref={ref}
      className={`px-sx-peek${pos?.up ? ' up' : ''}`}
      role="dialog"
      aria-label={label}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, '--ax': `${pos?.arrow ?? 200}px` } as CSSProperties}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      {children}
    </div>,
    document.body,
  );
}

/** The bubble while its orders come. */
export const PeekWait = () => (
  <div className="wait" aria-hidden="true">
    <i />
    <i />
    <i />
  </div>
);
