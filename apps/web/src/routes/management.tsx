import type { Permission } from '@vpm/shared';
import { createContext, useContext, type ComponentType } from 'react';
import type { NavItem } from '../layout/nav-items';

export type ManagementRouteAccess =
  | { permission: Permission }
  | { anyOfPermissions: readonly Permission[] };

export interface ManagementRouteNav {
  order: number;
  labelKey: string;
  icon: NavItem['icon'];
}

export interface ManagementRoute {
  path: string;
  component: ComponentType;
  titleKey: string;
  access: ManagementRouteAccess;
  nav?: ManagementRouteNav;
}

const managementModules = import.meta.glob<readonly ManagementRoute[]>('./management/*.tsx', {
  eager: true,
  import: 'default',
});

export function collectManagementRoutes(
  modules: Record<string, readonly ManagementRoute[]>,
): readonly ManagementRoute[] {
  return Object.keys(modules)
    .sort()
    .flatMap((key) => modules[key] ?? []);
}

export const managementRoutes: readonly ManagementRoute[] =
  collectManagementRoutes(managementModules);

export const ManagementRoutesContext = createContext<readonly ManagementRoute[] | undefined>(
  undefined,
);

export function useActiveManagementRoutes(): readonly ManagementRoute[] | undefined {
  return useContext(ManagementRoutesContext);
}
