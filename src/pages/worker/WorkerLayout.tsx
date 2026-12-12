import React, { useEffect, useRef, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { AppShell, type NavItem } from '../../layouts/AppShell';
import { useAuth } from '../../hooks/useAuth';
import { apiRequest } from '../../services/api';
import type { Booking, WorkerInbox, WorkerProfile } from '../../types';
import {
  isRequestSoundEnabled,
  playRequestChime,
  showRequestNotification,
  vibrateForRequest,
} from '../../lib/requestAlerts';

function describeRequest(req: Booking, extra: number): { title: string; body: string } {
  const service = req.service_name || req.custom_service || req.service_slug || 'service';
  const title = req.is_direct_request
    ? `New direct request #${req.id}`
    : `New ${service} request #${req.id}`;
  const where = req.distance_km != null ? `${req.distance_km} km away` : 'near you';
  const more = extra > 0 ? ` (+${extra} more)` : '';
  return { title, body: `${req.customer_name || 'A customer'} needs ${service} · ${where}${more}` };
}

export const WorkerLayout: React.FC = () => {
  const { session } = useAuth();
  const worker = session?.user as WorkerProfile | undefined;
  const [pendingCount, setPendingCount] = useState(0);
  const [unseenWhileHidden, setUnseenWhileHidden] = useState(0);
  // null until the first load, so requests already waiting at sign-in don't trigger an alert
  const knownRequestIdsRef = useRef<Set<number> | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      apiRequest<WorkerInbox>('/bookings/worker')
        .then((res) => {
          if (!active) return;
          const activeJobs = res.myJobs.filter((j) =>
            ['ACCEPTED', 'ACTIVE'].includes(j.status)
          ).length;
          setPendingCount(res.openRequests.length + activeJobs);

          const known = knownRequestIdsRef.current;
          if (known === null) {
            knownRequestIdsRef.current = new Set(res.openRequests.map((r) => r.id));
            return;
          }
          const fresh = res.openRequests.filter((r) => !known.has(r.id));
          res.openRequests.forEach((r) => known.add(r.id));
          if (fresh.length === 0) return;

          // New customer request(s) reached this worker
          if (isRequestSoundEnabled()) playRequestChime();
          vibrateForRequest();
          if (document.visibilityState !== 'visible') {
            const { title, body } = describeRequest(fresh[0], fresh.length - 1);
            void showRequestNotification(title, body, `/worker/jobs/${fresh[0].id}`);
            setUnseenWhileHidden((n) => n + fresh.length);
          }
        })
        .catch(() => undefined);
    };
    load();
    const id = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  // "(2) New request · …" in the browser tab title while the worker is looking elsewhere
  useEffect(() => {
    const baseTitle = document.title.replace(/^\(\d+\) New requests? · /, '');
    if (unseenWhileHidden > 0) {
      document.title = `(${unseenWhileHidden}) New request${unseenWhileHidden > 1 ? 's' : ''} · ${baseTitle}`;
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') setUnseenWhileHidden(0);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      document.title = baseTitle;
    };
  }, [unseenWhileHidden]);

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
