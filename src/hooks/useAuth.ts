import { createContext, useContext } from 'react';
import type { AuthSession, CustomerProfile, UserRole, WorkerProfile } from '../types';

export interface AuthContextValue {
  session: AuthSession | null;
  loading: boolean;
  loginWithEmail: (role: UserRole, email: string, password: string) => Promise<void>;
  registerWithEmail: (
    role: 'customer' | 'worker',
    payload: Record<string, unknown>
  ) => Promise<void>;
  sendPhoneOtp: (
    role: 'customer' | 'worker',
    phone: string
  ) => Promise<{ dev_otp?: string; sms_provider: string }>;
  verifyPhoneOtp: (
    role: 'customer' | 'worker',
    phone: string,
    otp: string
  ) => Promise<void>;
  loginWithMsg91Widget: (
    role: 'customer' | 'worker',
    phone: string,
    accessToken: string
  ) => Promise<void>;
  loginWithGoogle: (role: 'customer' | 'worker') => Promise<void>;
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
