import React, { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Loader2, LogOut, ShieldAlert, Smartphone } from 'lucide-react';
import { useAuth, type ProfilePhoneOtpFlow } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { apiRequest } from '../services/api';
import {
  getConfiguredOtpLength,
  isValidIndianMobile,
  normalizeIndianPhoneDigits,
} from '../lib/phone';
import { OtpVerificationCard } from '../components/OtpVerificationCard';
import type { CustomerProfile, WorkerProfile } from '../types';

export const VerifyMobilePage: React.FC = () => {
  const { session, sendProfilePhoneOtp, verifyProfilePhoneOtp, logout } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const user = session?.user as CustomerProfile | WorkerProfile | undefined;
  const role = session?.role;

  const [fullName, setFullName] = useState(() => user?.full_name || '');
  const [phone, setPhone] = useState(() => normalizeIndianPhoneDigits(user?.phone || ''));
  const [otpStage, setOtpStage] = useState(false);
  const [activeFlow, setActiveFlow] = useState<ProfilePhoneOtpFlow>('sms');
  const [otpLength, setOtpLength] = useState<number>(() => getConfiguredOtpLength());
  const [providerReady, setProviderReady] = useState<boolean>(true);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    apiRequest<{ phone_otp_enabled: boolean; otp_length?: number }>('/auth/providers')
      .then((res) => {
        setProviderReady(Boolean(res.phone_otp_enabled));
        if (res.otp_length) setOtpLength(res.otp_length);
      })
      .catch(() => undefined);
  }, []);

  if (!session) {
    return <Navigate to="/" replace />;
  }
  if (role === 'admin') {
    return <Navigate to="/admin/dashboard" replace />;
  }

  const alreadyVerified = Boolean(user?.mobile_verified && user?.phone);
  if (alreadyVerified) {
    if (role === 'worker') {
      const worker = user as WorkerProfile;
      return (
        <Navigate
          to={worker.city_area?.trim() ? '/worker/dashboard' : '/worker/onboarding'}
          replace
        />
      );
    }
    return <Navigate to="/customer/home" replace />;
  }

  const cleanPhone = normalizeIndianPhoneDigits(phone);

  async function handleRequestOtp(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (inFlightRef.current) return;
    if (!fullName.trim()) {
      const msg = 'Please enter your full name before verifying your mobile number.';
      setErrorMsg(msg);
      toast(msg, 'error');
      return;
    }
    if (!isValidIndianMobile(cleanPhone)) {
      const msg = 'Please enter a valid 10-digit Indian mobile number starting with 6-9.';
      setErrorMsg(msg);
      toast(msg, 'error');
      return;
    }

    inFlightRef.current = true;
    setSending(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const flow = await sendProfilePhoneOtp(cleanPhone);
      setActiveFlow(flow);
      setOtpStage(true);
      toast(`OTP sent via SMS to +91 ${cleanPhone}`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to send OTP via Twilio Verify.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      setSending(false);
      inFlightRef.current = false;
    }
  }

  async function handleVerifyOtp(otpCode: string, activeLen: number) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setVerifying(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const updatedUser = await verifyProfilePhoneOtp(cleanPhone, otpCode, activeFlow, {
        otpLength: activeLen,
        fullName: fullName.trim(),
      });
      setSuccessMsg('Mobile number verified and profile saved!');
      toast('Mobile verified successfully!', 'success');

      if (role === 'worker') {
        const w = updatedUser as WorkerProfile;
        navigate(w.city_area?.trim() ? '/worker/dashboard' : '/worker/onboarding', {
          replace: true,
        });
      } else {
        navigate('/customer/home', { replace: true });
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'OTP verification or profile persistence failed. Please retry.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      setVerifying(false);
      inFlightRef.current = false;
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-cream via-parchment to-[#EDE4D5] flex flex-col justify-center p-4 sm:p-6">
      <div className="max-w-md w-full mx-auto space-y-4">
        {otpStage ? (
          <OtpVerificationCard
            phoneDigits={cleanPhone}
            title="Mandatory Mobile Verification"
            subtitle={`Enter the SMS OTP sent to verify your ${
              role === 'worker' ? 'Worker Partner' : 'Customer'
            } account`}
            otpLength={otpLength}
            submitting={verifying}
            resending={sending}
            errorMessage={errorMsg}
            successMessage={successMsg}
            submitLabel="Verify & Complete Setup"
            onVerify={handleVerifyOtp}
            onResend={() => handleRequestOtp()}
            onEditPhone={() => {
              setOtpStage(false);
              setErrorMsg(null);
              setSuccessMsg(null);
            }}
          />
        ) : (
          <div className="gc-card p-6 sm:p-8 animate-fade-up space-y-5">
            <div className="flex items-center justify-between gap-2">
              <span
                className={`text-[11px] font-bold px-3 py-1 rounded-full ${
                  role === 'worker'
                    ? 'bg-sage-light text-sage-d border border-sage'
                    : 'bg-gold-light text-walnut border border-gold-medium'
                }`}
              >
                {role === 'worker' ? '🔧 Worker Verification Gate' : '🏠 Customer Verification Gate'}
              </span>
              <button
                type="button"
                onClick={async () => {
                  await logout();
                  navigate('/');
                }}
                className="inline-flex items-center gap-1 text-xs font-bold text-terra hover:underline"
              >
                <LogOut className="w-3.5 h-3.5" /> Sign out
              </button>
            </div>

            <div className="space-y-1.5">
              <h1 className="font-display text-2xl text-walnut">Verify your mobile number</h1>
              <p className="text-xs text-mid leading-relaxed">
                For safety and trusted service bookings, all{' '}
                {role === 'worker' ? 'worker partner' : 'customer'} accounts must verify a mobile
                number via SMS OTP before entering the dashboard.
              </p>
            </div>

            {!providerReady && (
              <div className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Supabase Phone OTP (Twilio Verify) is currently unavailable. Verification cannot be
                  skipped.
                </span>
              </div>
            )}

            <form onSubmit={handleRequestOtp} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                  Full Name *
                </label>
                <input
                  required
                  className="gc-input"
                  placeholder={role === 'worker' ? 'Rajesh Kumar' : 'Ravi Shankar'}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                  Mobile Number * (10 digits)
                </label>
                <div className="flex gap-2.5">
                  <div className="bg-white border border-border rounded-[12px] px-3.5 py-3 text-sm font-semibold text-charcoal shrink-0 flex items-center">
                    🇮🇳 +91
                  </div>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    required
                    className="gc-input"
                    placeholder="9876543210"
                    value={cleanPhone}
                    onChange={(e) => {
                      setErrorMsg(null);
                      setPhone(e.target.value.replace(/\D/g, '').slice(0, 10));
                    }}
                  />
                </div>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2"
                >
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={sending || !providerReady}
                className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {sending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Smartphone className="w-4 h-4" />
                )}
                <span>{sending ? 'Sending Verification OTP...' : 'Send Verification OTP'}</span>
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
