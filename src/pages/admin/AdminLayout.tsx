import React from 'react';
import { Outlet } from 'react-router-dom';
import { AppShell, type NavItem } from '../../layouts/AppShell';

export const AdminLayout: React.FC = () => {
  const navItems: NavItem[] = [
    { to: '/admin/dashboard', icon: '🛡️', label: 'Operations Console' },
  ];

  return (
    <AppShell title="Go Coolie Admin" locationLabel="Protected Console" navItems={navItems}>
      <Outlet />
    </AppShell>
  );
};
