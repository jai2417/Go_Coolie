import React, { useEffect, useState } from 'react';
import { Link, Outlet } from 'react-router-dom';
import { AppShell, type NavItem } from '../../layouts/AppShell';
import { useAuth } from '../../hooks/useAuth';
import { apiRequest } from '../../services/api';
import type { Booking, CustomerAddress, CustomerProfile } from '../../types';
import { LeafletMap } from '../../components/LeafletMap';

export const CustomerLayout: React.FC<{ title?: string }> = ({ title = 'Go Coolie' }) => {
  const { session } = useAuth();
  const customer = session?.user as CustomerProfile | undefined;

  const [bookings, setBookings] = useState<Booking[]>([]);
  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const load = () => {
      Promise.all([
        apiRequest<{ bookings: Booking[] }>('/bookings/customer'),
        apiRequest<{ addresses: CustomerAddress[] }>('/customers/profile'),
      ])
        .then(([bRes, pRes]) => {
          if (!active) return;
          setBookings(bRes.bookings);
          setAddresses(pRes.addresses);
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

  const activeBookings = bookings.filter((b) =>
    ['REQUESTED', 'ACCEPTED', 'ACTIVE'].includes(b.status)
  );

  const navItems: NavItem[] = [
    { to: '/customer/home', icon: '🏠', label: 'Home', section: 'Main' },
    {
      to: '/customer/bookings',
      icon: '📋',
      label: 'My Bookings',
      section: 'Main',
      badge: activeBookings.length,
    },
    { to: '/customer/messages', icon: '💬', label: 'Messages', section: 'Main' },
    { to: '/customer/profile', icon: '👤', label: 'Profile', section: 'Account' },
    { to: '/customer/addresses', icon: '📍', label: 'Addresses', section: 'Account' },
  ];

  const center: [number, number] = [
    Number(customer?.latitude || 13.085),
    Number(customer?.longitude || 80.2101),
  ];

  return (
    <>
      <AppShell
        title={title}
        locationLabel={customer?.default_address || 'Set Location'}
        onLocationClick={() => setSheetOpen(true)}
        navItems={navItems}
      >
        <Outlet />
      </AppShell>

      {/* V2 Addresses Bottom Sheet */}
      {sheetOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center">
          <div
            className="fixed inset-0 bg-charcoal/50 backdrop-blur-[2px]"
            onClick={() => setSheetOpen(false)}
          />
          <div className="relative z-10 w-full max-w-xl bg-white rounded-t-[24px] p-5 pb-8 max-h-[85vh] overflow-y-auto animate-fade-up">
            <div className="w-10 h-1 bg-border rounded-full mx-auto mb-4" />
            <h2 className="font-display text-xl text-walnut mb-3">My Addresses</h2>

            <div className="mb-4">
              <LeafletMap
                center={center}
                zoom={13}
                heightClass="h-36"
                markers={[
                  {
                    id: 'cur',
                    lat: center[0],
                    lng: center[1],
                    title: 'Current Location',
                    subtitle: customer?.default_address || '',
                    emoji: '📍',
                  },
                ]}
              />
            </div>

            <div className="gc-card p-3 mb-4 space-y-2">
              {addresses.length === 0 ? (
                <div className="text-xs text-mid py-2 text-center">
                  {customer?.default_address || 'No saved addresses yet.'}
                </div>
              ) : (
                addresses.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between gap-2 py-2 border-b border-border last:border-none"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="text-lg">{a.label === 'Work' ? '💼' : '🏠'}</span>
                      <div>
                        <div className="text-xs font-bold text-charcoal">{a.label}</div>
                        <div className="text-[11px] text-mid">{a.address_line}</div>
                      </div>
                    </div>
                    {a.is_default ? (
                      <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-gold-light text-walnut border border-gold-medium">
                        Default
                      </span>
                    ) : null}
                  </div>
                ))
              )}
            </div>

            <Link
              to="/customer/addresses"
              onClick={() => setSheetOpen(false)}
              className="block w-full text-center py-3 rounded-[16px] border-2 border-gold text-gold font-bold text-sm hover:bg-gold-light"
            >
              ＋ Manage / Add New Address
            </Link>
          </div>
        </div>
      )}
    </>
  );
};
