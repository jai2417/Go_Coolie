import { createContext, useContext } from 'react';
import type { AuthSession, CustomerProfile, UserRole, WorkerProfile } from '../types';

export type PortalRole = 'customer' | 'worker';

/** What the OTP is for — a code issued for one purpose can never be used for another. */
export type OtpPurpose = 'register' | 'login' | 'verify_mobile' | 'reset_password';

/** Active mobile-OTP setup reported by the API (`GET /api/auth/providers`). */
export interface OtpConfig {
  loaded: boolean;
  enabled: boolean;
  /** fast2sms | dev | supabase | none */
  provider: string;
  handledBy: 'backend' | 'supabase' | 'none';
  label: string;
  otpLength: number;
  resendCooldownSeconds: number;
  devMode: boolean;
}

export interface PhoneEmailConfig {
  loaded: boolean;
  enabled: boolean;
  clientId: string;
}

export interface OtpRequestInput {
  purpose: OtpPurpose;
  phone: string;
  /** Required for register / login / reset_password; taken from the session for verify_mobile */
  role?: PortalRole;
  /** Optional on register — checked for duplicates before the SMS is sent */
  email?: string;
}

export interface OtpSendResult {
  /** Only in local development mode (no SMS is sent) */
  devOtp: string | null;
  resendAfterSeconds: number;
  otpLength: number;
}

export interface VerifiedRegistrationInput {
  role: PortalRole;
  full_name: string;
  phone: string;
  otp: string;
  /** Email & password are optional: phone-only sign-up uses OTP to sign in */
  email?: string;
  password?: string;
  city_area?: string;
  primary_service_slug?: string;
  custom_profession?: string;
}

export interface PhoneEmailLoginInput {
  role: PortalRole;
  userJsonUrl: string;
  fullName?: string;
  city_area?: string;
  primary_service_slug?: string;
  custom_profession?: string;
}

export interface PhoneEmailRegistrationInput {
  role: PortalRole;
  userJsonUrl: string;
  full_name: string;
  email: string;
  password: string;
  city_area?: string;
  primary_service_slug?: string;
  custom_profession?: string;
}

export interface AuthContextValue {
  session: AuthSession | null;
  loading: boolean;
  otpConfig: OtpConfig;
  phoneEmail: PhoneEmailConfig;
  loginWithEmail: (role: UserRole, email: string, password: string) => Promise<void>;
  /** Send an OTP SMS (or a dev-mode code) for the given purpose */
  requestOtp: (input: OtpRequestInput) => Promise<OtpSendResult>;
  /** Create an account after the sign-up OTP is verified */
  completeVerifiedRegistration: (input: VerifiedRegistrationInput) => Promise<AuthSession>;
  /** Passwordless sign-in with a login OTP */
  loginWithPhoneOtp: (role: PortalRole, phone: string, otp: string) => Promise<AuthSession>;
  /** Passwordless sign-in or registration via Phone.Email OTP */
  loginWithPhoneEmail: (
    input: PhoneEmailLoginInput
  ) => Promise<AuthSession & { isNewUser?: boolean }>;
  /** Create an email/password account after Phone.Email mobile OTP verification */
  registerWithPhoneEmail: (input: PhoneEmailRegistrationInput) => Promise<AuthSession>;
  /** Verify or change the signed-in user's mobile number */
  verifyMobileOtp: (
    phone: string,
    otp: string,
    options?: { fullName?: string }
  ) => Promise<CustomerProfile | WorkerProfile>;
  resetPasswordWithPhoneOtp: (
    role: PortalRole,
    phone: string,
    otp: string,
    newPassword: string
  ) => Promise<void>;
  loginWithGoogle: (role: PortalRole) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  sendPasswordResetEmail: (role: PortalRole, email: string) => Promise<void>;
  completeSupabasePasswordReset: (role: PortalRole, newPassword: string) => Promise<void>;
  refreshProfile: () => Promise<void>;
  updateLocalUser: (user: CustomerProfile | WorkerProfile) => void;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
