import React, { useCallback, useEffect, useState } from 'react';
import type { AuthSession, CustomerProfile, UserRole, WorkerProfile } from '../types';
import { apiRequest } from '../services/api';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { AuthContext } from '../hooks/useAuth';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);

  const persistSession = useCallback((next: AuthSession | null) => {
    setSession(next);
    if (next) {
      localStorage.setItem('gocoolie_token', next.token);
      localStorage.setItem('gocoolie_role', next.role);
    } else {
      localStorage.removeItem('gocoolie_token');
      localStorage.removeItem('gocoolie_role');
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    const token = localStorage.getItem('gocoolie_token');
    if (!token) {
      setSession(null);
      return;
    }
    try {
      const data = await apiRequest<{ role: UserRole; user: AuthSession['user'] }>('/auth/me');
      setSession({ token, role: data.role, user: data.user });
    } catch {
      persistSession(null);
    }
  }, [persistSession]);

  useEffect(() => {
    let active = true;
    async function init() {
      let syncedFromSupabase = false;
      // Handle Supabase OAuth redirect callback if Supabase is configured
      if (isSupabaseConfigured && supabase) {
        const pendingRole =
          (localStorage.getItem('gocoolie_oauth_role') as 'customer' | 'worker' | null) ||
          'customer';
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token && !localStorage.getItem('gocoolie_token')) {
          try {
            const synced = await apiRequest<AuthSession>('/auth/supabase-sync', {
              method: 'POST',
              body: JSON.stringify({
                access_token: data.session.access_token,
                role: pendingRole,
              }),
            });
            localStorage.removeItem('gocoolie_oauth_role');
            if (active) persistSession(synced);
            syncedFromSupabase = true;
          } catch {
            // Fall through to normal session check
          }
        }
      }
      if (!syncedFromSupabase) {
        await refreshProfile();
      }
      if (active) setLoading(false);
    }
    void init();
    return () => {
      active = false;
    };
  }, [persistSession, refreshProfile]);

  const loginWithEmail = useCallback(
    async (role: UserRole, email: string, password: string) => {
      if (role === 'admin') {
        const res = await apiRequest<AuthSession>('/auth/admin/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        persistSession(res);
        return;
      }

      // If Supabase is configured, try Supabase password sign-in first and sync with MySQL
      if (isSupabaseConfigured && supabase) {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (!error && data.session?.access_token) {
          const synced = await apiRequest<AuthSession>('/auth/supabase-sync', {
            method: 'POST',
            body: JSON.stringify({ access_token: data.session.access_token, role }),
          });
          persistSession(synced);
          return;
        }
        if (error && /email not confirmed/i.test(error.message)) {
          throw new Error(
            'Please confirm your email address using the verification link sent to your inbox before signing in.'
          );
        }
      }

      const res = await apiRequest<AuthSession>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ role, email, password }),
      });
      persistSession(res);
    },
    [persistSession]
  );

  const registerWithEmail = useCallback(
    async (role: 'customer' | 'worker', payload: Record<string, unknown>) => {
      if (isSupabaseConfigured && supabase) {
        const email = String(payload.email || '');
        const password = String(payload.password || '');
        const fullName = String(payload.full_name || '');
        const { data } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName } },
        });
        if (data.session?.access_token) {
          const synced = await apiRequest<AuthSession>('/auth/supabase-sync', {
            method: 'POST',
            body: JSON.stringify({ access_token: data.session.access_token, role }),
          });
          persistSession(synced);
          return;
        }
      }

      const res = await apiRequest<AuthSession>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ ...payload, role }),
      });
      persistSession(res);
    },
    [persistSession]
  );

  const sendPhoneOtp = useCallback(async (role: 'customer' | 'worker', phone: string) => {
    return await apiRequest<{ dev_otp?: string; sms_provider: string }>('/auth/send-otp', {
      method: 'POST',
      body: JSON.stringify({ role, phone }),
    });
  }, []);

  const verifyPhoneOtp = useCallback(
    async (role: 'customer' | 'worker', phone: string, otp: string) => {
      const res = await apiRequest<AuthSession>('/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ role, phone, otp }),
      });
      persistSession(res);
    },
    [persistSession]
  );

  const loginWithMsg91Widget = useCallback(
    async (role: 'customer' | 'worker', phone: string, accessToken: string) => {
      const res = await apiRequest<AuthSession>('/auth/login-msg91-widget', {
        method: 'POST',
        body: JSON.stringify({ role, phone, access_token: accessToken }),
      });
      persistSession(res);
    },
    [persistSession]
  );

  const loginWithGoogle = useCallback(async (role: 'customer' | 'worker') => {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error(
        'Supabase Google OAuth is not configured yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.'
      );
    }
    localStorage.setItem('gocoolie_oauth_role', role);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/login`,
      },
    });
    if (error) throw new Error(error.message);
  }, []);

  const updateLocalUser = useCallback((user: CustomerProfile | WorkerProfile) => {
    setSession((prev) => (prev ? { ...prev, user } : prev));
  }, []);

  const logout = useCallback(async () => {
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut().catch(() => undefined);
    }
    persistSession(null);
  }, [persistSession]);

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        loginWithEmail,
        registerWithEmail,
        sendPhoneOtp,
        verifyPhoneOtp,
        loginWithMsg91Widget,
        loginWithGoogle,
        refreshProfile,
        updateLocalUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
