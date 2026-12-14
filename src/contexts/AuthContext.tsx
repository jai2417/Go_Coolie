import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  type OtpConfig,
  type OtpRequestInput,
  type OtpSendResult,
  type PhoneEmailConfig,
  type PhoneEmailLoginInput,
  type PhoneEmailRegistrationInput,
  type PortalRole,
  type VerifiedRegistrationInput,
} from '../hooks/useAuth';

interface ProvidersResponse {
  phone_otp_enabled?: boolean;
  phone_otp_provider?: string;
  phone_otp_handled_by?: 'backend' | 'supabase' | 'none';
  phone_otp_label?: string;
  otp_length?: number;
  otp_resend_cooldown_seconds?: number;
  otp_dev_mode?: boolean;
  phone_email?: {
    enabled?: boolean;
    clientId?: string;
  };
}

interface OtpSendResponse {
  otp_length: number;
  resend_after_seconds: number;
  dev_otp?: string;
}

const DEFAULT_OTP_CONFIG: OtpConfig = {
  loaded: false,
  enabled: false,
  provider: 'none',
  handledBy: 'none',
  label: 'SMS OTP',
  otpLength: 6,
  resendCooldownSeconds: 30,
  devMode: false,
};

const ENV_PHONE_EMAIL_CLIENT_ID = (
  (import.meta.env.VITE_PHONE_EMAIL_CLIENT_ID as string | undefined) || ''
).trim();

const DEFAULT_PHONE_EMAIL_CONFIG: PhoneEmailConfig = {
  loaded: Boolean(ENV_PHONE_EMAIL_CLIENT_ID),
  enabled: Boolean(ENV_PHONE_EMAIL_CLIENT_ID),
  clientId: ENV_PHONE_EMAIL_CLIENT_ID,
};

function cleanPhoneOrThrow(phone: string): string {
  const e164 = toE164IndianPhone(phone);
  if (!e164) {
    throw new Error('Please enter a valid 10-digit Indian mobile number starting with 6-9.');
  }
  return normalizeIndianPhoneDigits(phone);
}

function sameUser(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [otpConfig, setOtpConfig] = useState<OtpConfig>(DEFAULT_OTP_CONFIG);
  const [phoneEmail, setPhoneEmail] = useState<PhoneEmailConfig>(DEFAULT_PHONE_EMAIL_CONFIG);
  // Legacy Supabase profile verification uses either `phone_change` (signed-in Supabase user) or `sms`
  const supabaseProfileFlowRef = useRef<'sms' | 'phone_change'>('sms');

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

  // Discover which mobile OTP provider the API is using
  useEffect(() => {
    let active = true;
    apiRequest<ProvidersResponse>('/auth/providers')
      .then((res) => {
        if (!active) return;
        const handledBy = res.phone_otp_handled_by || (res.phone_otp_enabled ? 'supabase' : 'none');
        // The Supabase flow runs in the browser, so it also needs the VITE_SUPABASE_* variables
        const usable =
          Boolean(res.phone_otp_enabled) && (handledBy !== 'supabase' || isSupabaseConfigured);
        setOtpConfig({
          loaded: true,
          enabled: usable,
          provider: res.phone_otp_provider || 'none',
          handledBy,
          label: res.phone_otp_label || 'SMS OTP',
          otpLength: Number(res.otp_length) || 6,
          resendCooldownSeconds: Number(res.otp_resend_cooldown_seconds ?? 30),
          devMode: Boolean(res.otp_dev_mode),
        });
        const resolvedPeClientId =
          ENV_PHONE_EMAIL_CLIENT_ID || String(res.phone_email?.clientId || '').trim();
        setPhoneEmail({
          loaded: true,
          enabled: Boolean(resolvedPeClientId),
          clientId: resolvedPeClientId,
        });
      })
      .catch(() => {
        if (active) {
          setOtpConfig({ ...DEFAULT_OTP_CONFIG, loaded: true });
          setPhoneEmail((prev) => ({ ...prev, loaded: true }));
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    clearLegacySharedAuthStorage();

    async function init() {
      let syncedFromSupabase = false;
      // Handle same-tab Supabase OAuth redirect callback using tab-isolated storage
      if (isSupabaseConfigured && supabase) {
        const pathRole =
          typeof window !== 'undefined' && window.location.pathname.includes('/login/worker')
            ? 'worker'
            : 'customer';
        const pendingRole =
          (getTabItem('gocoolie_oauth_role') as 'customer' | 'worker' | null) || pathRole;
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

  // ---------------------------------------------------------------------------
  // Legacy Supabase Auth phone OTP (used only when the API reports provider "supabase")
  // ---------------------------------------------------------------------------

  const supabaseVerifySms = useCallback(async (phone: string, otp: string, type: 'sms' | 'phone_change') => {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error('Supabase Auth is not configured for Phone OTP.');
    }
    const { data, error } = await supabase.auth.verifyOtp({
      phone: toE164IndianPhone(phone) || '',
      token: otp,
      type,
    });
    if (error) throw new Error(mapSupabasePhoneError(error));
    const accessToken = data.session?.access_token;
    if (!accessToken || !data.user) {
      throw new Error('Phone verification could not establish a session. Please request a new OTP.');
    }
    return accessToken;
  }, []);

  const supabaseRequestOtp = useCallback(
    async ({ purpose, phone, role, email }: OtpRequestInput): Promise<void> => {
      if (!isSupabaseConfigured || !supabase) {
        throw new Error('Supabase Auth is not configured for Phone OTP.');
      }
      const e164 = toE164IndianPhone(phone) || '';
      if (purpose === 'register' && email && role) {
        await apiRequest('/auth/check-registration', {
          method: 'POST',
          body: JSON.stringify({ role, email, phone: normalizeIndianPhoneDigits(phone) }),
        });
      }
      if (purpose === 'verify_mobile') {
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token) {
          const { error } = await supabase.auth.updateUser({ phone: e164 });
          if (error) throw new Error(mapSupabasePhoneError(error));
          supabaseProfileFlowRef.current = 'phone_change';
          return;
        }
        supabaseProfileFlowRef.current = 'sms';
      }
      const { error } = await supabase.auth.signInWithOtp({ phone: e164 });
      if (error) throw new Error(mapSupabasePhoneError(error));
    },
    []
  );

  // ---------------------------------------------------------------------------
  // Mobile OTP (backend providers: Fast2SMS, dev mode)
  // ---------------------------------------------------------------------------

  const assertOtpReady = useCallback(() => {
    if (!otpConfig.enabled) {
      throw new Error(
        otpConfig.loaded
          ? 'Mobile OTP verification is not configured on this server yet.'
          : 'Still connecting to the server. Please try again in a moment.'
      );
    }
  }, [otpConfig.enabled, otpConfig.loaded]);

  const requestOtp = useCallback(
    async (input: OtpRequestInput): Promise<OtpSendResult> => {
      assertOtpReady();
      const phone = cleanPhoneOrThrow(input.phone);

      if (otpConfig.handledBy === 'supabase') {
        await supabaseRequestOtp({ ...input, phone });
        return { devOtp: null, resendAfterSeconds: 60, otpLength: otpConfig.otpLength };
      }

      const res = await apiRequest<OtpSendResponse>('/otp/send', {
        method: 'POST',
        body: JSON.stringify({
          purpose: input.purpose,
          role: input.role,
          phone,
          email: input.email?.trim().toLowerCase() || undefined,
        }),
      });
      return {
        devOtp: res.dev_otp || null,
        resendAfterSeconds: Number(res.resend_after_seconds ?? otpConfig.resendCooldownSeconds),
        otpLength: Number(res.otp_length) || otpConfig.otpLength,
      };
    },
    [assertOtpReady, otpConfig.handledBy, otpConfig.otpLength, otpConfig.resendCooldownSeconds, supabaseRequestOtp]
  );

  const assertOtpCode = useCallback(
    (otp: string) => {
      const clean = String(otp || '').trim();
      if (!isValidOtpCode(clean, otpConfig.otpLength)) {
        throw new Error(`Please enter the ${otpConfig.otpLength}-digit OTP sent to your mobile.`);
      }
      return clean;
    },
    [otpConfig.otpLength]
  );

  const completeVerifiedRegistration = useCallback(
    async (input: VerifiedRegistrationInput): Promise<AuthSession> => {
      assertOtpReady();
      const phone = cleanPhoneOrThrow(input.phone);
      const otp = assertOtpCode(input.otp);
      const profileFields = {
        city_area: input.city_area?.trim() || undefined,
        primary_service_slug: input.primary_service_slug?.trim() || undefined,
        custom_profession: input.custom_profession?.trim() || undefined,
      };

      let created: AuthSession;
      if (otpConfig.handledBy === 'supabase') {
        const accessToken = await supabaseVerifySms(phone, otp, 'sms');
        created = input.email
          ? await apiRequest<AuthSession>('/auth/register-verified', {
              method: 'POST',
              body: JSON.stringify({
                access_token: accessToken,
                role: input.role,
                full_name: input.full_name.trim(),
                email: input.email.trim().toLowerCase(),
                password: input.password,
                ...profileFields,
              }),
            })
          : await apiRequest<AuthSession>('/auth/supabase-sync', {
              method: 'POST',
              body: JSON.stringify({
                access_token: accessToken,
                role: input.role,
                full_name: input.full_name.trim(),
                ...profileFields,
              }),
            });
        await supabase?.auth
          .updateUser({ data: { full_name: input.full_name.trim() } })
          .catch(() => undefined);
      } else {
        created = await apiRequest<AuthSession>('/otp/register', {
          method: 'POST',
          body: JSON.stringify({
            role: input.role,
            phone,
            otp,
            full_name: input.full_name.trim(),
            email: input.email?.trim().toLowerCase() || undefined,
            password: input.password || undefined,
            ...profileFields,
          }),
        });
      }

      const user = created.user as CustomerProfile | WorkerProfile;
      if (!user?.id || !user?.mobile_verified || !user?.phone) {
        throw new Error('Account could not be confirmed with a verified mobile number. Please retry.');
      }
      persistSession(created);
      return created;
    },
    [assertOtpCode, assertOtpReady, otpConfig.handledBy, persistSession, supabaseVerifySms]
  );

  const loginWithPhoneOtp = useCallback(
    async (role: PortalRole, phone: string, otp: string): Promise<AuthSession> => {
      assertOtpReady();
      const cleanPhone = cleanPhoneOrThrow(phone);
      const cleanOtp = assertOtpCode(otp);

      let synced: AuthSession;
      if (otpConfig.handledBy === 'supabase') {
        const accessToken = await supabaseVerifySms(cleanPhone, cleanOtp, 'sms');
        synced = await apiRequest<AuthSession>('/auth/supabase-sync', {
          method: 'POST',
          body: JSON.stringify({ access_token: accessToken, role }),
        });
      } else {
        synced = await apiRequest<AuthSession>('/otp/login', {
          method: 'POST',
          body: JSON.stringify({ role, phone: cleanPhone, otp: cleanOtp }),
        });
      }
      persistSession(synced);
      return synced;
    },
    [assertOtpCode, assertOtpReady, otpConfig.handledBy, persistSession, supabaseVerifySms]
  );

  const loginWithPhoneEmail = useCallback(
    async (input: PhoneEmailLoginInput): Promise<AuthSession & { isNewUser?: boolean }> => {
      const synced = await apiRequest<AuthSession & { isNewUser?: boolean }>(
        '/auth/login-phone-email',
        {
          method: 'POST',
          body: JSON.stringify({
            role: input.role,
            user_json_url: input.userJsonUrl,
            full_name: input.fullName?.trim() || undefined,
            city_area: input.city_area?.trim() || undefined,
            primary_service_slug: input.primary_service_slug?.trim() || undefined,
            custom_profession: input.custom_profession?.trim() || undefined,
          }),
        }
      );
      const user = synced.user as CustomerProfile | WorkerProfile;
      if (!user?.id || !user?.mobile_verified || !user?.phone) {
        throw new Error('Could not verify your mobile number with Phone.Email. Please retry.');
      }
      persistSession(synced);
      return synced;
    },
    [persistSession]
  );

  const registerWithPhoneEmail = useCallback(
    async (input: PhoneEmailRegistrationInput): Promise<AuthSession> => {
      const created = await apiRequest<AuthSession>('/auth/register-phone-email', {
        method: 'POST',
        body: JSON.stringify({
          role: input.role,
          user_json_url: input.userJsonUrl,
          full_name: input.full_name.trim(),
          email: input.email.trim().toLowerCase(),
          password: input.password,
          city_area: input.city_area?.trim() || undefined,
          primary_service_slug: input.primary_service_slug?.trim() || undefined,
          custom_profession: input.custom_profession?.trim() || undefined,
        }),
      });
      const user = created.user as CustomerProfile | WorkerProfile;
      if (!user?.id || !user?.mobile_verified || !user?.phone) {
        throw new Error('Account could not be confirmed with a verified mobile number. Please retry.');
      }
      persistSession(created);
      return created;
    },
    [persistSession]
  );

  const verifyMobileOtp = useCallback(
    async (
      phone: string,
      otp: string,
      options?: { fullName?: string }
    ): Promise<CustomerProfile | WorkerProfile> => {
      assertOtpReady();
      const cleanPhone = cleanPhoneOrThrow(phone);
      const cleanOtp = assertOtpCode(otp);
      const body: Record<string, string | undefined> = {
        phone: cleanPhone,
        full_name: options?.fullName?.trim() || undefined,
      };

      let res: { user: CustomerProfile | WorkerProfile };
      if (otpConfig.handledBy === 'supabase') {
        const flow = supabaseProfileFlowRef.current;
        const accessToken = await supabaseVerifySms(cleanPhone, cleanOtp, flow);
        try {
          res = await apiRequest('/auth/verify-supabase-phone', {
            method: 'POST',
            body: JSON.stringify({ ...body, access_token: accessToken }),
          });
        } catch (err) {
          if (flow === 'sms') await supabase?.auth.signOut().catch(() => undefined);
          throw err;
        }
      } else {
        res = await apiRequest('/otp/verify-mobile', {
          method: 'POST',
          body: JSON.stringify({ ...body, otp: cleanOtp }),
        });
      }

      if (!res.user?.id || !res.user?.mobile_verified || !res.user?.phone) {
        throw new Error('The server did not confirm your verified mobile number. Please retry.');
      }
      setSession((prev) => (prev ? { ...prev, user: res.user } : prev));
      return res.user;
    },
    [assertOtpCode, assertOtpReady, otpConfig.handledBy, supabaseVerifySms]
  );

  const resetPasswordWithPhoneOtp = useCallback(
    async (role: PortalRole, phone: string, otp: string, newPassword: string) => {
      assertOtpReady();
      const cleanPhone = cleanPhoneOrThrow(phone);
      const cleanOtp = assertOtpCode(otp);

      if (otpConfig.handledBy === 'supabase') {
        const accessToken = await supabaseVerifySms(cleanPhone, cleanOtp, 'sms');
        try {
          await apiRequest('/auth/forgot-password/supabase-phone-reset', {
            method: 'POST',
            body: JSON.stringify({
              role,
              phone: cleanPhone,
              access_token: accessToken,
              new_password: newPassword,
            }),
          });
        } finally {
          await supabase?.auth.signOut().catch(() => undefined);
        }
        return;
      }

      await apiRequest('/otp/reset-password', {
        method: 'POST',
        body: JSON.stringify({ role, phone: cleanPhone, otp: cleanOtp, new_password: newPassword }),
      });
    },
    [assertOtpCode, assertOtpReady, otpConfig.handledBy, supabaseVerifySms]
  );

  const loginWithGoogle = useCallback(async (role: PortalRole) => {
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

  const sendPasswordResetEmail = useCallback(async (role: PortalRole, email: string) => {
    if (!isSupabaseConfigured || !supabase) {
      throw new Error(
        'Email password recovery requires Supabase Auth configuration. Please use Mobile OTP recovery instead.'
      );
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password?role=${role}`,
    });
    if (error) throw new Error(error.message);
  }, []);

  const completeSupabasePasswordReset = useCallback(
    async (role: PortalRole, newPassword: string) => {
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
    // Pages refresh the profile on a timer — skip identical updates so the whole app
    // (and the notification poller) is not re-rendered every few seconds for nothing.
    setSession((prev) => {
      if (!prev) return prev;
      const merged = { ...prev.user, ...user };
      return sameUser(prev.user, merged) ? prev : { ...prev, user: merged };
    });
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
        otpConfig,
        phoneEmail,
        loginWithEmail,
        requestOtp,
        completeVerifiedRegistration,
        loginWithPhoneOtp,
        loginWithPhoneEmail,
        registerWithPhoneEmail,
        verifyMobileOtp,
        resetPasswordWithPhoneOtp,
        loginWithGoogle,
        changePassword,
        sendPasswordResetEmail,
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
