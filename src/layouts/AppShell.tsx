import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, LogOut, MapPin, ShieldCheck, Wrench, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { apiRequest } from '../services/api';
import type { AppNotification } from '../types';

export interface NavItem {
  to: string;
  icon: string;
  label: string;
  section?: 'Main' | 'Account';
  badge?: number;
}

interface AppShellProps {
  title: string;
  locationLabel?: string;
  onLocationClick?: () => void;
  navItems: NavItem[];
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  title,
  locationLabel,
  onLocationClick,
  navItems,
  children,
}) => {
  const { session, logout } = useAuth();
  const { toast } = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const seenIdsRef = useRef<Set<number>>(new Set());
  const initializedRef = useRef(false);

  // Keyed on *who* is signed in, not on the session object: profile refreshes replace the
  // session object every few seconds, and resetting here used to silently swallow new
  // notifications (e.g. a worker's "New request" toast) that arrived in between.
  const sessionKey = session ? `${session.role}:${session.user?.id ?? ''}` : '';

  const applyNotifications = useCallback(
    (res: { notifications: AppNotification[]; unreadCount: number }) => {
      setNotifications(res.notifications);
      setUnreadCount(res.unreadCount);

      if (!initializedRef.current) {
        res.notifications.forEach((n) => seenIdsRef.current.add(n.id));
        initializedRef.current = true;
        return;
      }
      const fresh = res.notifications.filter((n) => !n.read_at && !seenIdsRef.current.has(n.id));
      fresh.forEach((n) => seenIdsRef.current.add(n.id));
      if (fresh.length > 0) {
        const latest = fresh[0];
        toast(
          fresh.length > 1
            ? `${latest.title}: ${latest.message} (+${fresh.length - 1} more)`
            : `${latest.title}: ${latest.message}`,
          'info'
        );
      }
    },
    [toast]
  );

  const fetchNotifications = useCallback(async () => {
    if (!sessionKey) return;
    try {
      const res = await apiRequest<{ notifications: AppNotification[]; unreadCount: number }>(
        '/notifications'
      );
      applyNotifications(res);
    } catch {
      // ignore transient network errors
    }
  }, [applyNotifications, sessionKey]);

  useEffect(() => {
    initializedRef.current = false;
    seenIdsRef.current.clear();
    if (!sessionKey) return;
    let active = true;
    const run = () => {
      apiRequest<{ notifications: AppNotification[]; unreadCount: number }>('/notifications')
        .then((res) => {
          if (active) applyNotifications(res);
        })
        .catch(() => undefined);
    };
    run();
    const timer = setInterval(run, 4000);
    const onFocus = () => run();
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [applyNotifications, sessionKey]);

  async function handleNotificationClick(n: AppNotification) {
    setNotifOpen(false);
    if (!n.read_at) {
      setNotifications((prev) =>
        prev.map((item) =>
          item.id === n.id ? { ...item, read_at: new Date().toISOString() } : item
        )
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      void apiRequest(`/notifications/${n.id}/read`, { method: 'PATCH' }).catch(() => undefined);
    }

    if (n.booking_id) {
      if (session?.role === 'worker') {
        navigate(`/worker/jobs/${n.booking_id}`);
      } else if (session?.role === 'customer') {
        navigate(`/customer/bookings/${n.booking_id}`);
      } else {
        navigate('/admin/dashboard');
      }
      return;
    }

    if (session?.role === 'worker') {
      navigate('/worker/dashboard');
    } else if (session?.role === 'customer') {
      navigate('/customer/profile');
    }
  }

  async function handleMarkAllRead() {
    setNotifications((prev) =>
      prev.map((n) => (n.read_at ? n : { ...n, read_at: new Date().toISOString() }))
    );
    setUnreadCount(0);
    await apiRequest('/notifications/read-all', { method: 'PATCH' }).catch(() => undefined);
  }

  const roleLabel =
    session?.role === 'admin'
      ? 'Platform Admin'
      : session?.role === 'worker'
      ? 'Worker Partner'
      : 'Customer';

  const mainItems = navItems.filter((n) => (n.section || 'Main') === 'Main');
  const accountItems = navItems.filter((n) => n.section === 'Account');

  async function handleLogout() {
    await logout();
    navigate('/');
  }

  return (
    <div className="min-h-screen flex flex-col md:flex-row max-w-[1400px] mx-auto bg-parchment lg:shadow-[0_0_60px_rgba(44,40,32,0.2)]">
      {/* Desktop / Tablet Sidebar */}
      <aside className="hidden md:flex md:w-16 lg:w-[264px] flex-col bg-white border-r border-border shrink-0 z-30">
        <Link
          to={
            session?.role === 'worker'
              ? '/worker/dashboard'
              : session?.role === 'admin'
              ? '/admin/dashboard'
              : '/customer/home'
          }
          className="px-3 lg:px-5 py-5 bg-gradient-to-br from-gold-light to-cream border-b border-gold-medium flex items-center justify-center lg:justify-start gap-3"
        >
          <div className="w-11 h-11 rounded-[13px] bg-gold flex items-center justify-center text-white shadow-[0_6px_20px_rgba(200,135,42,0.3)] shrink-0 gc-logo-float">
            {session?.role === 'admin' ? (
              <ShieldCheck className="w-5 h-5" />
            ) : (
              <Wrench className="w-5 h-5" />
            )}
          </div>
          <div className="hidden lg:block">
            <div className="font-display text-xl text-walnut leading-none">Go Coolie</div>
            <div className="text-[10px] text-muted mt-1">Home Services</div>
          </div>
        </Link>

        {session && (
          <div className="hidden lg:flex items-center gap-2.5 px-4 py-3.5 border-b border-border">
            <div className="w-10 h-10 rounded-md bg-gold-light border-2 border-gold-medium flex items-center justify-center text-lg shrink-0">
              {session.role === 'worker' ? '👨‍🔧' : session.role === 'admin' ? '🛡️' : '🧑'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-bold text-charcoal truncate">
                {session.user.full_name}
              </div>
              <div className="text-[10px] text-muted truncate">{roleLabel}</div>
            </div>
            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
          </div>
        )}

        <nav className="flex-1 p-2.5 overflow-y-auto space-y-1" aria-label="Sidebar navigation">
          <div className="hidden lg:block text-[10px] font-bold text-muted uppercase tracking-wider px-2.5 pt-1 pb-1">
            Main
          </div>
          {mainItems.map((item) => {
            const active =
              location.pathname === item.to ||
              (item.to !== '/' && location.pathname.startsWith(`${item.to}/`));
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex items-center justify-center lg:justify-start gap-2.5 px-2.5 lg:px-3 py-2.5 rounded-md transition-colors ${
                  active
                    ? 'bg-gold text-white font-semibold'
                    : 'text-charcoal hover:bg-gold-light'
                }`}
              >
                <span className="text-lg w-6 text-center shrink-0">{item.icon}</span>
                <span className="hidden lg:inline text-[13px] font-semibold flex-1">
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="hidden lg:inline-flex items-center justify-center min-w-[20px] px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-terra text-white">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}

          {accountItems.length > 0 && (
            <>
              <div className="hidden lg:block text-[10px] font-bold text-muted uppercase tracking-wider px-2.5 pt-3 pb-1">
                Account
              </div>
              {accountItems.map((item) => {
                const active =
                  location.pathname === item.to ||
                  (item.to !== '/' && location.pathname.startsWith(`${item.to}/`));
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`flex items-center justify-center lg:justify-start gap-2.5 px-2.5 lg:px-3 py-2.5 rounded-md transition-colors ${
                      active
                        ? 'bg-gold text-white font-semibold'
                        : 'text-charcoal hover:bg-gold-light'
                    }`}
                  >
                    <span className="text-lg w-6 text-center shrink-0">{item.icon}</span>
                    <span className="hidden lg:inline text-[13px] font-semibold flex-1">
                      {item.label}
                    </span>
                  </Link>
                );
              })}
            </>
          )}
        </nav>

        <div className="p-3 border-t border-border">
          <button
            onClick={handleLogout}
            className="w-full flex items-center justify-center lg:justify-start gap-2.5 px-3 py-2.5 rounded-md text-terra hover:bg-terra-light text-xs font-bold transition-colors"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span className="hidden lg:inline">Logout</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 relative">
        <header className="h-[60px] bg-white border-b border-border px-4 md:px-6 flex items-center gap-3 shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-2 md:hidden">
            <div className="w-8 h-8 rounded-sm bg-gold text-white flex items-center justify-center">
              <Wrench className="w-4 h-4" />
            </div>
          </div>
          <h1 className="font-display text-lg text-walnut truncate">{title}</h1>

          <div className="ml-auto flex items-center gap-2.5 relative">
            {locationLabel && (
              <button
                type="button"
                onClick={onLocationClick}
                className="flex items-center gap-1.5 bg-gold-light border border-gold-medium rounded-full px-3 py-1.5 text-xs font-semibold text-walnut max-w-[180px] hover:bg-cream transition-colors"
              >
                <span className="w-2 h-2 rounded-full bg-gold animate-pulse shrink-0" />
                <MapPin className="w-3 h-3 text-gold shrink-0 hidden sm:inline" />
                <span className="truncate">{locationLabel}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setNotifOpen((v) => !v);
                void fetchNotifications();
              }}
              className="w-9 h-9 rounded-sm bg-parchment flex items-center justify-center relative text-charcoal hover:bg-gold-light transition-colors"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-terra text-white text-[10px] font-bold flex items-center justify-center border border-white">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            <button
              onClick={handleLogout}
              className="md:hidden w-9 h-9 rounded-sm bg-parchment text-terra flex items-center justify-center"
              aria-label="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-12 w-80 sm:w-96 gc-card p-3.5 z-50 animate-fade-up shadow-modal">
                <div className="flex items-center justify-between border-b border-border pb-2 mb-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-mid">
                    Notifications {unreadCount > 0 ? `(${unreadCount} new)` : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={handleMarkAllRead}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-gold hover:underline"
                      >
                        <CheckCheck className="w-3.5 h-3.5" /> Mark all read
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-muted hover:text-charcoal"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                {notifications.length === 0 ? (
                  <div className="text-xs text-muted py-6 text-center">No notifications yet</div>
                ) : (
                  <div className="space-y-2 max-h-80 overflow-y-auto pr-0.5">
                    {notifications.map((n) => {
                      const isUnread = !n.read_at;
                      return (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => handleNotificationClick(n)}
                          className={`w-full text-left p-2.5 rounded-md border transition-colors ${
                            isUnread
                              ? 'bg-gold-light/70 border-gold-medium hover:bg-gold-light'
                              : 'bg-parchment/70 border-transparent hover:bg-gold-light/40'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-xs font-bold text-charcoal">{n.title}</span>
                            {isUnread && (
                              <span className="w-2 h-2 rounded-full bg-terra shrink-0 mt-1" />
                            )}
                          </div>
                          <div className="text-[11px] text-mid mt-0.5 leading-snug">
                            {n.message}
                          </div>
                          <div className="text-[10px] text-muted mt-1">
                            {new Date(n.created_at).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 md:pb-8">{children}</main>

        {/* Mobile Bottom Nav (V2 gold border & indicator) */}
        <nav
          className="md:hidden fixed bottom-0 left-0 right-0 bg-white gc-bnav flex items-center justify-around pt-2 pb-2 px-1 z-40"
          aria-label="Mobile navigation"
        >
          {navItems.slice(0, 4).map((item) => {
            const active =
              location.pathname === item.to ||
              (item.to !== '/' && location.pathname.startsWith(`${item.to}/`));
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-md relative flex-1 ${
                  active ? 'text-gold gc-bni-active' : 'text-muted'
                }`}
              >
                <span className={`text-xl transition-transform ${active ? '-translate-y-0.5' : ''}`}>
                  {item.icon}
                </span>
                <span className="text-[9px] font-bold uppercase tracking-wider">{item.label}</span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="absolute top-0.5 right-[calc(50%-16px)] w-2 h-2 rounded-full bg-terra border border-white" />
                )}
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
};
