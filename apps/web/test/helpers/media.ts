import { vi } from 'vitest';

const PX_PER_EM = 16;
const FEATURE_RE = /\(\s*(min-width|max-width)\s*:\s*([\d.]+)\s*(em|rem|px)\s*\)/gi;

function toEm(rawValue: string, unit: string): number {
  const value = Number(rawValue);
  if (unit === 'px') {
    return value / PX_PER_EM;
  }
  return value;
}

function evaluateMediaQuery(query: string, widthEm: number): boolean {
  const branches = query.split(',');
  return branches.some((branch) => {
    const trimmed = branch.trim();
    if (trimmed.length === 0) {
      return false;
    }

    const negated = /^not\s+/i.test(trimmed);
    let hasWidthFeature = false;
    let allMatch = true;

    for (const match of trimmed.matchAll(FEATURE_RE)) {
      const rawFeature = match[1];
      const rawValue = match[2];
      const rawUnit = match[3];
      if (!rawFeature || !rawValue || !rawUnit) {
        continue;
      }
      hasWidthFeature = true;
      const feature = rawFeature.toLowerCase();
      const thresholdEm = toEm(rawValue, rawUnit.toLowerCase());
      if (feature === 'min-width' && !(widthEm >= thresholdEm)) {
        allMatch = false;
        break;
      }
      if (feature === 'max-width' && !(widthEm <= thresholdEm)) {
        allMatch = false;
        break;
      }
    }

    if (!hasWidthFeature) {
      return false;
    }
    return negated ? !allMatch : allMatch;
  });
}

export interface MockMediaController {
  setWidth: (nextWidthEm: number) => void;
  restore: () => void;
}

/**
 * Mocks `window.matchMedia` using real width media-query evaluation (`min-width`/`max-width` in em/rem/px).
 */
export function mockMediaWidth(widthEm: number): MockMediaController {
  let currentWidthEm = widthEm;
  const entries = new Set<{
    query: string;
    mql: MediaQueryList;
    listeners: Set<(event: MediaQueryListEvent) => void>;
  }>();

  const spy = vi.spyOn(window, 'matchMedia').mockImplementation((query: string): MediaQueryList => {
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const mql: MediaQueryList = {
      get matches() {
        return evaluateMediaQuery(query, currentWidthEm);
      },
      media: query,
      onchange: null,
      addListener(listener) {
        if (listener) {
          listeners.add(listener as (event: MediaQueryListEvent) => void);
        }
      },
      removeListener(listener) {
        if (listener) {
          listeners.delete(listener as (event: MediaQueryListEvent) => void);
        }
      },
      addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === 'change' && typeof listener === 'function') {
          listeners.add(listener as (event: MediaQueryListEvent) => void);
        }
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === 'change' && typeof listener === 'function') {
          listeners.delete(listener as (event: MediaQueryListEvent) => void);
        }
      },
      dispatchEvent() {
        return true;
      },
    };
    entries.add({ query, mql, listeners });
    return mql;
  });

  return {
    setWidth(nextWidthEm: number) {
      const prevWidth = currentWidthEm;
      currentWidthEm = nextWidthEm;
      for (const entry of entries) {
        const prevMatch = evaluateMediaQuery(entry.query, prevWidth);
        const nextMatch = evaluateMediaQuery(entry.query, currentWidthEm);
        if (prevMatch !== nextMatch) {
          const event = { matches: nextMatch, media: entry.query } as MediaQueryListEvent;
          entry.mql.onchange?.call(entry.mql, event);
          for (const listener of entry.listeners) {
            listener(event);
          }
        }
      }
    },
    restore() {
      entries.clear();
      spy.mockRestore();
    },
  };
}
