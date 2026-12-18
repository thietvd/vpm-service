import { NavLink, Stack } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useActiveManagementRoutes } from '../routes/management';
import { hasRouteAccess } from '../routes/route-access';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';
import { getNavItems } from './nav-items';

export function NavMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation(['nav']);
  const { me } = useSession();
  const location = useLocation();
  const routes = useActiveManagementRoutes();

  if (!me) {
    return null;
  }

  const visibleItems = getNavItems(routes).filter((item) => {
    const anyAuthenticated =
      item.access.anyAuthenticated ??
      (!item.access.roles && !item.access.permission && !item.access.anyOfPermissions);
    return hasRouteAccess(me, { ...item.access, anyAuthenticated });
  });

  const activePath =
    visibleItems
      .filter((item) =>
        item.path === '/'
          ? location.pathname === '/'
          : location.pathname === item.path || location.pathname.startsWith(`${item.path}/`),
      )
      .sort((a, b) => b.path.length - a.path.length)[0]?.path ?? null;

  return (
    <Stack gap="xs" p="md">
      {visibleItems.map((item) => {
        const Icon = item.icon;
        const isActive = item.path === activePath;

        return (
          <NavLink
            key={item.key}
            component={Link}
            to={item.path}
            label={t(item.labelKey)}
            leftSection={<Icon size={18} />}
            active={isActive}
            onClick={onNavigate}
            className="vpm-touch-nav"
            styles={{
              root: {
                borderRadius: tokens.components['nav-item'].rounded,
                backgroundColor: isActive
                  ? tokens.components['nav-item-active'].backgroundColor
                  : 'transparent',
                color: isActive
                  ? tokens.components['nav-item-active'].textColor
                  : tokens.components['nav-item'].textColor,
                fontWeight: tokens.typography['label-md'].fontWeight,
                transition: `background-color ${tokens.motion.fast.duration} ${tokens.motion.fast.timingFunction}`,
              },
            }}
          />
        );
      })}
    </Stack>
  );
}
