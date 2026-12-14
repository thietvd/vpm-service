import { useSyncExternalStore } from 'react';
import type { DemoActionEvent } from '../../demo-bridge';

type Listener = () => void;

let latestEvent: DemoActionEvent | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): DemoActionEvent | null {
  return latestEvent;
}

export function publish(event: DemoActionEvent): void {
  latestEvent = event;
  emit();
}

export function clearDemoAction(): void {
  if (latestEvent === null) {
    return;
  }
  latestEvent = null;
  emit();
}

export function useDemoAction(): DemoActionEvent | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
