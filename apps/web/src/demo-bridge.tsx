import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';

export type DemoSlotName =
  | 'login-accounts'
  | 'role-switcher'
  | 'home-reset'
  | 'email-simulate'
  | 'next-step-notice'
  | 'photo-source';

export type DemoSlotProps =
  | { name: Exclude<DemoSlotName, 'photo-source'> }
  | { name: 'photo-source'; onPick: (sample: string) => void };

export type DemoActionEvent =
  | {
      kind: 'ASSIGNED' | 'REJECTED';
      ticket_id: number;
      ticket_no: string;
      engineer_id: number;
      engineer_name: string;
    }
  | {
      kind: 'SUBMITTED';
      ticket_id: number;
      ticket_no: string;
      station_id: number;
    }
  | {
      kind: 'REVIEW_COMMENT_SAVED';
      ticket_id: number;
      ticket_no: string;
      customer_id: number;
      customer_name: string;
      branch_id: number | null;
    }
  | {
      kind: 'APPROVED' | 'SIGNED' | 'EMAIL_SIMULATED';
      ticket_id: number;
      ticket_no: string;
    };

let LazyDemoSlots: LazyExoticComponent<ComponentType<DemoSlotProps>> | null = null;

if (import.meta.env.VITE_MOCK_API === '1') {
  LazyDemoSlots = lazy(() => import('./mock/ui/slots'));
}

export function DemoSlot(props: DemoSlotProps) {
  if (!LazyDemoSlots) {
    return null;
  }
  const SlotsComponent = LazyDemoSlots;
  return (
    <Suspense fallback={null}>
      <SlotsComponent {...props} />
    </Suspense>
  );
}

export function notifyDemoAction(event: DemoActionEvent): void {
  if (import.meta.env.VITE_MOCK_API === '1') {
    void import('./mock/ui/events').then((mod) => {
      mod.publish(event);
    });
  }
}

export function clearDemoActionOnSessionEnd(): void {
  if (import.meta.env.VITE_MOCK_API === '1') {
    void import('./mock/ui/events').then((mod) => {
      mod.clearDemoAction();
    });
  }
}
