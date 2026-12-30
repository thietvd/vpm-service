export const ACTIVITY_WINDOW_MS = 60_000;

export interface ActivityClock {
  wall(): number;
  mono(): number;
}

const defaultClock: ActivityClock = {
  wall: () => Date.now(),
  mono: () => performance.now(),
};

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
const LISTENER_OPTIONS: AddEventListenerOptions = { capture: true, passive: true };

let lastWallAt = defaultClock.wall();
let lastMonoAt = defaultClock.mono();

export function startUserActivity(
  target: Window | undefined = typeof window !== 'undefined' ? window : undefined,
  clock: ActivityClock = defaultClock,
): () => void {
  const markActive = () => {
    lastWallAt = clock.wall();
    lastMonoAt = clock.mono();
  };
  markActive();
  if (!target) {
    return () => {};
  }
  for (const event of ACTIVITY_EVENTS) {
    target.addEventListener(event, markActive, LISTENER_OPTIONS);
  }
  return () => {
    for (const event of ACTIVITY_EVENTS) {
      target.removeEventListener(event, markActive, LISTENER_OPTIONS);
    }
  };
}

export function isUserActive(clock: ActivityClock = defaultClock): boolean {
  const wallElapsed = clock.wall() - lastWallAt;
  const monoElapsed = clock.mono() - lastMonoAt;
  return Math.max(wallElapsed, monoElapsed) <= ACTIVITY_WINDOW_MS;
}
