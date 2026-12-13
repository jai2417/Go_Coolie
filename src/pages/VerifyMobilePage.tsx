import React, { useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { CheckCircle2, Loader2, LogOut, ShieldAlert, Smartphone } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { isValidIndianMobile, normalizeIndianPhoneDigits } from '../lib/phone';
import { OtpVerificationCard } from '../components/OtpVerificationCard';
import { PhoneEmailButton, type PhoneEmailStatus } from '../components/PhoneEmailButton';
import type { CustomerProfile, WorkerProfile } from '../types';

export const VerifyMobilePage: React.FC = () => {
  const { session, otpConfig, phoneEmail, requestOtp, verifyMobileOtp, logout } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const user = session?.user as CustomerProfile | WorkerProfile | undefined;
  const role = session?.role;

  const [fullName, setFullName] = useState(() => user?.full_name || '');
  const [phone, setPhone] = useState(() => normalizeIndianPhoneDigits(user?.phone || ''));
  const [otpStage, setOtpStage] = useState(false);
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [resendAfter, setResendAfter] = useState(otpConfig.resendCooldownSeconds);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [peStatus, setPeStatus] = useState<PhoneEmailStatus>('not_verified');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const inFlightRef = useRef(false);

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
  const usePhoneEmail = Boolean(phoneEmail.enabled && phoneEmail.clientId);
  const providerReady = usePhoneEmail || !otpConfig.loaded || otpConfig.enabled;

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
      const sent = await requestOtp({ purpose: 'verify_mobile', phone: cleanPhone });
      setDevOtp(sent.devOtp);
      setResendAfter(sent.resendAfterSeconds);
      setOtpStage(true);
      toast(
        sent.devOtp ? `Dev mode: OTP is ${sent.devOtp}` : `OTP sent by SMS to +91 ${cleanPhone}`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to send OTP right now.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      setSending(false);
      inFlightRef.current = false;
    }
  }

  async function handleVerifyOtp(otpCode: string) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setVerifying(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const updatedUser = await verifyMobileOtp(cleanPhone, otpCode, { fullName: fullName.trim() });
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
        err instanceof Error ? err.message : 'OTP verification failed. Please retry.';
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
            title="Verify your mobile number"
            subtitle={`Enter the ${otpConfig.otpLength}-digit code sent to verify your ${
              role === 'worker' ? 'Worker Partner' : 'Customer'
            } account`}
            otpLength={otpConfig.otpLength}
            cooldownSeconds={resendAfter}
            submitting={verifying}
            resending={sending}
            errorMessage={errorMsg}
            successMessage={successMsg}
            submitLabel="Verify & Complete Setup"
            providerLabel={otpConfig.label}
            devOtp={devOtp}
            onVerify={handleVerifyOtp}
            onResend={() => handleRequestOtp()}
            onEditPhone={() => {
              setOtpStage(false);
              setErrorMsg(null);
              setSuccessMsg(null);
              setDevOtp(null);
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
                {role === 'worker' ? '🔧 Worker Verification' : '🏠 Customer Verification'}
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
                {role === 'worker' ? 'worker partner' : 'customer'} accounts verify a mobile
                number with a one-time SMS code before using the app.
              </p>
            </div>

            {!providerReady && phoneEmail.loaded && (
              <div className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Mobile OTP is not configured on this server yet, so verification is temporarily
                  unavailable.
                  {import.meta.env.DEV &&
                    ' (Developer: set VITE_PHONE_EMAIL_CLIENT_ID or ALLOW_DEV_OTP=true in .env — see README.)'}
                </span>
              </div>
            )}

            {usePhoneEmail ? (
              <div className="space-y-4">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                    Full Name *
                  </label>
                  <input
                    required
                    className="gc-input"
                    placeholder={role === 'worker' ? 'Rajesh Kumar' : 'Ravi Shankar'}
                    value={fullName}
                    onChange={(e) => {
                      setErrorMsg(null);
                      setFullName(e.target.value);
                    }}
                  />
                </div>

                {peStatus === 'in_progress' && (
                  <div
                    role="status"
                    className="p-3 rounded-[12px] bg-gold-light border border-gold-medium text-walnut text-xs font-semibold flex items-center gap-2"
                  >
                    <Loader2 className="w-4 h-4 animate-spin text-gold shrink-0" />
                    <span>Confirming verified mobile number with Go Coolie...</span>
                  </div>
                )}

                {successMsg && (
                  <div
                    role="status"
                    className="p-3 rounded-[12px] bg-sage-light border border-sage text-sage-d text-xs font-semibold flex items-center gap-2"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{successMsg}</span>
                  </div>
                )}

                {errorMsg && (
                  <div
                    role="alert"
                    className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2"
                  >
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                <PhoneEmailButton
                  clientId={phoneEmail.clientId}
                  mode="verify"
                  variant="button"
                  fullWidth
                  fullName={fullName.trim()}
                  disabled={!fullName.trim()}
                  buttonLabel={peStatus === 'failed' ? 'Retry Verification' : 'Verify Mobile with OTP'}
                  buttonClassName="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  onStatusChange={(nextStatus) => {
                    setPeStatus(nextStatus);
                    if (nextStatus === 'in_progress') {
                      setErrorMsg(null);
                      setSuccessMsg(null);
                    }
                  }}
                  onErrorMessage={(msg) => setErrorMsg(msg)}
                  onVerified={(updatedUser) => {
                    setSuccessMsg('Mobile number verified and profile saved!');
                    if (role === 'worker') {
                      const w = updatedUser as WorkerProfile;
                      navigate(w.city_area?.trim() ? '/worker/dashboard' : '/worker/onboarding', {
                        replace: true,
                      });
                    } else {
                      navigate('/customer/home', { replace: true });
                    }
                  }}
                />

                {!fullName.trim() && (
                  <p className="text-[11px] text-mid text-center">
                    Enter your full name above to enable mobile verification.
                  </p>
                )}
              </div>
            ) : (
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
                  disabled={sending || !providerReady || !otpConfig.loaded}
                  className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {sending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Smartphone className="w-4 h-4" />
                  )}
                  <span>{sending ? 'Sending OTP...' : 'Send Verification OTP'}</span>
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
