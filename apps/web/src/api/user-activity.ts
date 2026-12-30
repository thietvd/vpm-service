export const ACTIVITY_WINDOW_MS = 60_000;

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
const LISTENER_OPTIONS: AddEventListenerOptions = { capture: true, passive: true };

let lastActivityAt = Date.now();

export function startUserActivity(
  target: Window | undefined = typeof window !== 'undefined' ? window : undefined,
  now: () => number = () => Date.now(),
): () => void {
  lastActivityAt = now();
  if (!target) {
    return () => {};
  }
  const markActive = () => {
    lastActivityAt = now();
  };
  for (const event of ACTIVITY_EVENTS) {
    target.addEventListener(event, markActive, LISTENER_OPTIONS);
  }
  return () => {
    for (const event of ACTIVITY_EVENTS) {
      target.removeEventListener(event, markActive, LISTENER_OPTIONS);
    }
  };
}

export function isUserActive(now: () => number = () => Date.now()): boolean {
  return now() - lastActivityAt <= ACTIVITY_WINDOW_MS;
}
