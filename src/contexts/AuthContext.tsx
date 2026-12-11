import React, { useCallback, useEffect, useState } from 'react';
import type { AuthSession, CustomerProfile, UserRole, WorkerProfile } from '../types';
import { apiRequest } from '../services/api';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  clearLegacySharedAuthStorage,
  getTabItem,
  removeTabItem,
  setTabItem,
} from '../lib/tabStorage';
import {
  isValidOtpCode,
  mapSupabasePhoneError,
  normalizeIndianPhoneDigits,
  toE164IndianPhone,
} from '../lib/phone';
import {
  AuthContext,
  type ProfilePhoneOtpFlow,
  type VerifiedRegistrationInput,
} from '../hooks/useAuth';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);

  const persistSession = useCallback((next: AuthSession | null) => {
    setSession(next);
    if (next) {
      setTabItem('gocoolie_token', next.token);
      setTabItem('gocoolie_role', next.role);
    } else {
      removeTabItem('gocoolie_token');
      removeTabItem('gocoolie_role');
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    const token = getTabItem('gocoolie_token');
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
    clearLegacySharedAuthStorage();

    async function init() {
      let syncedFromSupabase = false;
      // Handle same-tab Supabase OAuth redirect callback using tab-isolated storage
      if (isSupabaseConfigured && supabase) {
        const pendingRole =
          (getTabItem('gocoolie_oauth_role') as 'customer' | 'worker' | null) || 'customer';
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token && !getTabItem('gocoolie_token')) {
          try {
            const synced = await apiRequest<AuthSession>('/auth/supabase-sync', {
              method: 'POST',
              body: JSON.stringify({
                access_token: data.session.access_token,
                role: pendingRole,
              }),
            });
            removeTabItem('gocoolie_oauth_role');
            if (active) persistSession(synced);
            syncedFromSupabase = true;
          } catch {
            // Fall through to normal tab token check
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

  const checkRegistrationAvailability = useCallback(
    async (role: 'customer' | 'worker', email: string, phone: string) => {
      await apiRequest<{ available: boolean; phone: string }>('/auth/check-registration', {
        method: 'POST',
        body: JSON.stringify({ role, email, phone }),
      });
    },
    []
  );

  const sendPhoneOtp = useCallback(async (phone: string) => {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error('Supabase Auth is not configured for Phone OTP.');
    }
    const e164Phone = toE164IndianPhone(phone);
    if (!e164Phone) {
      throw new Error('Please enter a valid 10-digit Indian mobile number (+91).');
    }

    const { error } = await supabase.auth.signInWithOtp({
      phone: e164Phone,
    });
    if (error) {
      throw new Error(mapSupabasePhoneError(error));
    }
  }, []);

  const verifyPhoneOtp = useCallback(
    async (
      role: 'customer' | 'worker',
      phone: string,
      otp: string,
      options?: {
        otpLength?: number;
        fullName?: string;
        cityArea?: string;
        primaryServiceSlug?: string;
        customProfession?: string;
      }
    ): Promise<AuthSession> => {
      if (!isSupabaseConfigured || !supabase) {
        throw new Error('Supabase Auth is not configured for Phone OTP.');
      }
      const e164Phone = toE164IndianPhone(phone);
      if (!e164Phone) {
        throw new Error('Please enter a valid 10-digit Indian mobile number (+91).');
      }
      const cleanOtp = String(otp || '').trim();
      if (!isValidOtpCode(cleanOtp, options?.otpLength)) {
        throw new Error(`Please enter the ${options?.otpLength || 6}-digit OTP code.`);
      }

      const { data, error } = await supabase.auth.verifyOtp({
        phone: e164Phone,
        token: cleanOtp,
        type: 'sms',
      });
      if (error) {
        throw new Error(mapSupabasePhoneError(error));
      }
      const accessToken = data.session?.access_token;
      if (!accessToken || !data.user) {
        throw new Error('Phone verification could not establish a session. Please try again.');
      }

      const synced = await apiRequest<AuthSession>('/auth/supabase-sync', {
        method: 'POST',
        body: JSON.stringify({
          access_token: accessToken,
          role,
          full_name: options?.fullName?.trim() || undefined,
          city_area: options?.cityArea?.trim() || undefined,
          primary_service_slug: options?.primaryServiceSlug?.trim() || undefined,
          custom_profession: options?.customProfession?.trim() || undefined,
        }),
      });
      const syncedUser = synced.user as CustomerProfile | WorkerProfile;
      if (!syncedUser?.id || !syncedUser?.mobile_verified || !syncedUser?.phone) {
        throw new Error(
          'Profile persistence or verified mobile confirmation failed. Please retry verification.'
        );
      }
      persistSession(synced);
      return synced;
    },
    [persistSession]
  );

  const completeVerifiedRegistration = useCallback(
    async (input: VerifiedRegistrationInput): Promise<AuthSession> => {
      if (!isSupabaseConfigured || !supabase) {
        throw new Error('Supabase Auth is not configured for mandatory Phone OTP verification.');
      }
      const e164Phone = toE164IndianPhone(input.phone);
      if (!e164Phone) {
        throw new Error('Please enter a valid 10-digit Indian mobile number (+91).');
      }
      const cleanOtp = String(input.otp || '').trim();
      if (!isValidOtpCode(cleanOtp, input.otpLength)) {
        throw new Error(`Please enter the ${input.otpLength || 6}-digit OTP code.`);
      }

      const { data, error } = await supabase.auth.verifyOtp({
        phone: e164Phone,
        token: cleanOtp,
        type: 'sms',
      });
      if (error) {
        throw new Error(mapSupabasePhoneError(error));
      }
      const accessToken = data.session?.access_token;
      if (!accessToken || !data.user) {
        throw new Error('Supabase did not confirm OTP verification. Please request a fresh OTP.');
      }

      const created = await apiRequest<AuthSession>('/auth/register-verified', {
        method: 'POST',
        body: JSON.stringify({
          access_token: accessToken,
          role: input.role,
          full_name: input.full_name.trim(),
          email: input.email.trim().toLowerCase(),
          password: input.password,
          city_area: input.city_area?.trim() || undefined,
          primary_service_slug: input.primary_service_slug?.trim() || undefined,
          custom_profession: input.custom_profession?.trim() || undefined,
        }),
      });

      const createdUser = created.user as CustomerProfile | WorkerProfile;
      if (!createdUser?.id || !createdUser?.mobile_verified || !createdUser?.phone) {
        throw new Error('Account persistence did not confirm verified mobile state.');
      }

      // Synchronize full_name metadata onto Supabase Phone Auth user without creating duplicates
      await supabase.auth
        .updateUser({ data: { full_name: input.full_name.trim() } })
        .catch(() => undefined);

      persistSession(created);
      return created;
    },
    [persistSession]
  );

  const sendProfilePhoneOtp = useCallback(async (phone: string): Promise<ProfilePhoneOtpFlow> => {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error('Supabase Auth is not configured for Phone OTP.');
    }
    const e164Phone = toE164IndianPhone(phone);
    if (!e164Phone) {
      throw new Error('Please enter a valid 10-digit Indian mobile number starting with 6-9.');
    }

    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData.session?.access_token) {
      const { error } = await supabase.auth.updateUser({ phone: e164Phone });
      if (error) {
        throw new Error(mapSupabasePhoneError(error));
      }
      return 'phone_change';
    }

    const { error } = await supabase.auth.signInWithOtp({ phone: e164Phone });
    if (error) {
      throw new Error(mapSupabasePhoneError(error));
    }
    return 'sms';
  }, []);

  const verifyProfilePhoneOtp = useCallback(
    async (
      phone: string,
      otp: string,
      flow: ProfilePhoneOtpFlow,
      options?: { otpLength?: number; fullName?: string }
    ): Promise<CustomerProfile | WorkerProfile> => {
      if (!isSupabaseConfigured || !supabase) {
        throw new Error('Supabase Auth is not configured for Phone OTP.');
      }
      const e164Phone = toE164IndianPhone(phone);
      const cleanDigits = normalizeIndianPhoneDigits(phone);
      if (!e164Phone) {
        throw new Error('Please enter a valid 10-digit Indian mobile number (+91).');
      }
      const cleanOtp = String(otp || '').trim();
      if (!isValidOtpCode(cleanOtp, options?.otpLength)) {
        throw new Error(`Please enter the ${options?.otpLength || 6}-digit OTP sent to your phone.`);
      }

      const { data, error } = await supabase.auth.verifyOtp({
        phone: e164Phone,
        token: cleanOtp,
        type: flow,
      });
      if (error) {
        throw new Error(mapSupabasePhoneError(error));
      }
      const accessToken = data.session?.access_token;
      if (!accessToken || !data.user) {
        throw new Error('Supabase did not confirm an active verification session. Please retry.');
      }

      try {
        const res = await apiRequest<{
          ok: boolean;
          user: CustomerProfile | WorkerProfile;
        }>('/auth/verify-supabase-phone', {
          method: 'POST',
          body: JSON.stringify({
            access_token: accessToken,
            phone: cleanDigits,
            full_name: options?.fullName?.trim() || undefined,
          }),
        });
        if (!res.user?.id || !res.user?.mobile_verified || !res.user?.phone) {
          throw new Error('Database persistence did not confirm verified phone number.');
        }
        setSession((prev) => (prev ? { ...prev, user: res.user } : prev));
        return res.user;
      } catch (err) {
        if (flow === 'sms') {
          await supabase.auth.signOut().catch(() => undefined);
        }
        throw err;
      }
    },
    []
  );

  const loginWithGoogle = useCallback(async (role: 'customer' | 'worker') => {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error(
        'Supabase Google OAuth is not configured yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.'
      );
    }
    setTabItem('gocoolie_oauth_role', role);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/login/${role}`,
      },
    });
    if (error) throw new Error(error.message);
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      await apiRequest<{ ok: boolean; has_password: boolean }>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });

      if (isSupabaseConfigured && supabase && session?.role !== 'admin') {
        const { data } = await supabase.auth.getSession();
        if (data.session) {
          await supabase.auth.updateUser({ password: newPassword }).catch(() => undefined);
        }
      }

      setSession((prev) =>
        prev ? { ...prev, user: { ...prev.user, has_password: true } } : prev
      );
    },
    [session?.role]
  );

  const sendPasswordResetEmail = useCallback(
    async (role: 'customer' | 'worker', email: string) => {
      if (!isSupabaseConfigured || !supabase) {
        throw new Error(
          'Email password recovery requires Supabase Auth configuration. Please use Mobile OTP recovery instead.'
        );
      }
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password?role=${role}`,
      });
      if (error) throw new Error(error.message);
    },
    []
  );

  const sendPasswordResetPhoneOtp = useCallback(async (phone: string) => {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error('Supabase Auth is not configured for Mobile OTP password reset.');
    }
    const e164Phone = toE164IndianPhone(phone);
    if (!e164Phone) {
      throw new Error('Please enter a valid 10-digit Indian mobile number starting with 6-9.');
    }
    const { error } = await supabase.auth.signInWithOtp({ phone: e164Phone });
    if (error) {
      throw new Error(mapSupabasePhoneError(error));
    }
  }, []);

  const resetPasswordWithPhoneOtp = useCallback(
    async (
      role: 'customer' | 'worker',
      phone: string,
      otp: string,
      newPassword: string,
      otpLength?: number
    ) => {
      if (!isSupabaseConfigured || !supabase) {
        throw new Error('Supabase Auth is not configured for Mobile OTP password reset.');
      }
      const e164Phone = toE164IndianPhone(phone);
      const cleanDigits = normalizeIndianPhoneDigits(phone);
      if (!e164Phone) {
        throw new Error('Please enter a valid 10-digit Indian mobile number.');
      }
      const cleanOtp = String(otp || '').trim();
      if (!isValidOtpCode(cleanOtp, otpLength)) {
        throw new Error(`Please enter the ${otpLength || 6}-digit OTP.`);
      }

      const { data, error } = await supabase.auth.verifyOtp({
        phone: e164Phone,
        token: cleanOtp,
        type: 'sms',
      });
      if (error) {
        throw new Error(mapSupabasePhoneError(error));
      }
      const accessToken = data.session?.access_token;
      if (!accessToken) {
        throw new Error('Phone verification could not be confirmed. Please retry.');
      }

      try {
        await apiRequest<{ ok: boolean }>('/auth/forgot-password/supabase-phone-reset', {
          method: 'POST',
          body: JSON.stringify({
            role,
            phone: cleanDigits,
            access_token: accessToken,
            new_password: newPassword,
          }),
        });
      } finally {
        await supabase.auth.signOut().catch(() => undefined);
      }
    },
    []
  );

  const completeSupabasePasswordReset = useCallback(
    async (role: 'customer' | 'worker', newPassword: string) => {
      if (!isSupabaseConfigured || !supabase) {
        throw new Error('Supabase Auth is not configured.');
      }
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) {
        throw new Error('Password recovery link is invalid or expired. Please request a new reset email.');
      }
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw new Error(error.message);

      await apiRequest<{ ok: boolean }>('/auth/sync-supabase-password', {
        method: 'POST',
        body: JSON.stringify({
          access_token: accessToken,
          role,
          new_password: newPassword,
        }),
      });
    },
    []
  );

  const updateLocalUser = useCallback((user: CustomerProfile | WorkerProfile) => {
    setSession((prev) => (prev ? { ...prev, user } : prev));
  }, []);

  const logout = useCallback(async () => {
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut().catch(() => undefined);
    }
    removeTabItem('gocoolie_oauth_role');
    persistSession(null);
  }, [persistSession]);

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        loginWithEmail,
        checkRegistrationAvailability,
        completeVerifiedRegistration,
        sendPhoneOtp,
        verifyPhoneOtp,
        sendProfilePhoneOtp,
        verifyProfilePhoneOtp,
        loginWithGoogle,
        changePassword,
        sendPasswordResetEmail,
        sendPasswordResetPhoneOtp,
        resetPasswordWithPhoneOtp,
        completeSupabasePasswordReset,
        refreshProfile,
        updateLocalUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
