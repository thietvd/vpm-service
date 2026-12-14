import { NavLink, Stack } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { hasRouteAccess } from '../routes/route-access';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';
import { NAV_ITEMS } from './nav-items';

export function NavMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation(['nav']);
  const { me } = useSession();
  const location = useLocation();

  if (!me) {
    return null;
  }

  const visibleItems = NAV_ITEMS.filter((item) => {
    const anyAuthenticated = !item.access.roles && !item.access.permission;
    return hasRouteAccess(me, { ...item.access, anyAuthenticated });
  });

  return (
    <Stack gap="xs" p="md">
      {visibleItems.map((item) => {
        const Icon = item.icon;
        const isActive =
          item.path === '/'
            ? location.pathname === '/'
            : location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);

        return (
          <NavLink
            key={item.key}
            component={Link}
            to={item.path}
            label={t(item.labelKey)}
            leftSection={<Icon size={18} />}
            active={isActive}
            onClick={onNavigate}
            styles={{
              root: {
                minHeight: tokens.components['nav-item'].height,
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
