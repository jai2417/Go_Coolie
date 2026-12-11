import { createContext, useContext } from 'react';
import type { AuthSession, CustomerProfile, UserRole, WorkerProfile } from '../types';

export type ProfilePhoneOtpFlow = 'phone_change' | 'sms';

export interface VerifiedRegistrationInput {
  role: 'customer' | 'worker';
  full_name: string;
  email: string;
  password: string;
  phone: string;
  otp: string;
  otpLength?: number;
  city_area?: string;
  primary_service_slug?: string;
  custom_profession?: string;
}

export interface AuthContextValue {
  session: AuthSession | null;
  loading: boolean;
  loginWithEmail: (role: UserRole, email: string, password: string) => Promise<void>;
  checkRegistrationAvailability: (
    role: 'customer' | 'worker',
    email: string,
    phone: string
  ) => Promise<void>;
  completeVerifiedRegistration: (input: VerifiedRegistrationInput) => Promise<AuthSession>;
  sendPhoneOtp: (phone: string) => Promise<void>;
  verifyPhoneOtp: (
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
  ) => Promise<AuthSession>;
  sendProfilePhoneOtp: (phone: string) => Promise<ProfilePhoneOtpFlow>;
  verifyProfilePhoneOtp: (
    phone: string,
    otp: string,
    flow: ProfilePhoneOtpFlow,
    options?: { otpLength?: number; fullName?: string }
  ) => Promise<CustomerProfile | WorkerProfile>;
  loginWithGoogle: (role: 'customer' | 'worker') => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  sendPasswordResetEmail: (role: 'customer' | 'worker', email: string) => Promise<void>;
  sendPasswordResetPhoneOtp: (phone: string) => Promise<void>;
  resetPasswordWithPhoneOtp: (
    role: 'customer' | 'worker',
    phone: string,
    otp: string,
    newPassword: string,
    otpLength?: number
  ) => Promise<void>;
  completeSupabasePasswordReset: (
    role: 'customer' | 'worker',
    newPassword: string
  ) => Promise<void>;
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
