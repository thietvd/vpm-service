import { lazy } from 'react';
import type { DemoSlotProps } from '../../demo-bridge';

const LoginAccounts = lazy(() => import('./LoginAccounts'));
const RoleSwitcher = lazy(() => import('./RoleSwitcher'));
const HomeReset = lazy(() => import('./HomeReset'));
const EmailSimulate = lazy(() => import('./EmailSimulate'));
const NextStepNotice = lazy(() => import('./NextStepNotice'));
const PhotoSource = lazy(() => import('./PhotoSource'));

export default function DemoSlots(props: DemoSlotProps) {
  switch (props.name) {
    case 'login-accounts':
      return <LoginAccounts />;
    case 'role-switcher':
      return <RoleSwitcher />;
    case 'home-reset':
      return <HomeReset />;
    case 'email-simulate':
      return <EmailSimulate />;
    case 'next-step-notice':
      return <NextStepNotice />;
    case 'photo-source':
      return <PhotoSource onPick={props.onPick} />;
  }
}
