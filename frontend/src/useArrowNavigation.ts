import { useEffect } from 'react';

export function useArrowNavigation() {
  useEffect(() => {
    function arrows(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)
      )
        return;
      const active = document.activeElement as HTMLElement;
      if (
        !active ||
        !active.matches('button,a,summary') ||
        active.closest('.viewer-frame,[role="menu"],[role="listbox"]')
      )
        return;
      const dialog =
        document.querySelector('dialog[open]') ||
        document.querySelector('[role="dialog"][aria-modal="true"]');
      const candidates = [
        ...(dialog || document).querySelectorAll<HTMLElement>(
          'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),summary',
        ),
      ].filter(
        (el) =>
          el !== active &&
          !el.closest('[inert]') &&
          el.getBoundingClientRect().width > 0 &&
          (!el.checkVisibility || el.checkVisibility()) &&
          (!el.closest('details:not([open])') || el.closest('summary')),
      );
      const a = active.getBoundingClientRect(),
        ax = a.x + a.width / 2,
        ay = a.y + a.height / 2;
      let best: HTMLElement | undefined,
        score = Infinity;
      for (const el of candidates) {
        const b = el.getBoundingClientRect(),
          dx = b.x + b.width / 2 - ax,
          dy = b.y + b.height / 2 - ay;
        const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight',
          ahead =
            e.key === 'ArrowLeft'
              ? -dx
              : e.key === 'ArrowRight'
                ? dx
                : e.key === 'ArrowUp'
                  ? -dy
                  : dy;
        if (ahead <= 1) continue;
        const distance = ahead + Math.abs(horizontal ? dy : dx) * 3;
        if (distance < score) {
          score = distance;
          best = el;
        }
      }
      if (best) {
        e.preventDefault();
        best.focus();
        best.scrollIntoView({ block: 'nearest' });
      }
    }
    document.addEventListener('keydown', arrows);
    return () => document.removeEventListener('keydown', arrows);
  }, []);
}
