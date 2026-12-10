import React, { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { AppShell, type NavItem } from '../../layouts/AppShell';
import { useAuth } from '../../hooks/useAuth';
import { apiRequest } from '../../services/api';
import type { Booking, WorkerProfile } from '../../types';

export const WorkerLayout: React.FC = () => {
  const { session } = useAuth();
  const worker = session?.user as WorkerProfile | undefined;
  const [pendingCount, setPendingCount] = useState(0);

  useEffect(() => {
    let active = true;
    const load = () => {
      apiRequest<{ openRequests: Booking[]; myJobs: Booking[] }>('/bookings/worker')
        .then((res) => {
          if (!active) return;
          const activeJobs = res.myJobs.filter((j) =>
            ['ACCEPTED', 'ACTIVE'].includes(j.status)
          ).length;
          setPendingCount(res.openRequests.length + activeJobs);
        })
        .catch(() => undefined);
    };
    load();
    const id = setInterval(load, 8000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  const navItems: NavItem[] = [
    {
      to: '/worker/dashboard',
      icon: '📊',
      label: 'Dashboard',
      section: 'Main',
      badge: pendingCount,
    },
    { to: '/worker/messages', icon: '💬', label: 'Messages', section: 'Main' },
    { to: '/worker/earnings', icon: '💰', label: 'Earnings', section: 'Main' },
    { to: '/worker/onboarding', icon: '📝', label: 'Setup Wizard', section: 'Account' },
    { to: '/worker/profile', icon: '👤', label: 'Profile & Docs', section: 'Account' },
  ];

  return (
    <AppShell
      title="Worker Partner Portal"
      locationLabel={worker?.city_area || worker?.home_address || 'Set service area'}
      navItems={navItems}
    >
      <Outlet />
    </AppShell>
  );
};
