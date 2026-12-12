import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Edit2, Loader2, ShieldAlert, Smartphone } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { isValidIndianMobile, normalizeIndianPhoneDigits } from '../lib/phone';
import { OtpVerificationCard } from './OtpVerificationCard';
import type { CustomerProfile, WorkerProfile } from '../types';

interface MobileOtpVerifierProps {
  phone: string;
  onPhoneChange: (val: string) => void;
  verifiedCountryCode?: string | null;
  verifiedPhone?: string | null;
  isVerified?: boolean;
  highlightError?: boolean;
  onVerified: (user: CustomerProfile | WorkerProfile) => void;
}

export const MobileOtpVerifier: React.FC<MobileOtpVerifierProps> = ({
  phone,
  onPhoneChange,
  verifiedCountryCode,
  verifiedPhone,
  isVerified,
  highlightError,
  onVerified,
}) => {
  const { otpConfig, requestOtp, verifyMobileOtp } = useAuth();
  const { toast } = useToast();
  const [status, setStatus] = useState<'idle' | 'sending' | 'otp_sent' | 'verifying' | 'error'>(
    'idle'
  );
  const [resending, setResending] = useState(false);
  const [editingNumber, setEditingNumber] = useState(false);
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [resendAfter, setResendAfter] = useState(otpConfig.resendCooldownSeconds);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const inFlightRef = useRef(false);

  const cleanPhone = normalizeIndianPhoneDigits(phone);
  const currentlyVerified = Boolean(
    !editingNumber && isVerified && verifiedPhone && cleanPhone === verifiedPhone
  );

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = setInterval(() => setCooldownSec((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldownSec]);

  async function handleSendOtp() {
    if (inFlightRef.current || cooldownSec > 0) return;
    if (!isValidIndianMobile(cleanPhone)) {
      const msg = 'Enter a valid 10-digit Indian mobile number starting with 6-9.';
      setErrorMsg(msg);
      toast(msg, 'error');
      return;
    }

    const isResend = status === 'otp_sent';
    inFlightRef.current = true;
    if (isResend) setResending(true);
    else setStatus('sending');
    setErrorMsg(null);

    try {
      const sent = await requestOtp({ purpose: 'verify_mobile', phone: cleanPhone });
      setDevOtp(sent.devOtp);
      setResendAfter(sent.resendAfterSeconds);
      setCooldownSec(sent.resendAfterSeconds);
      setStatus('otp_sent');
      toast(
        sent.devOtp ? `Dev mode: OTP is ${sent.devOtp}` : `OTP sent by SMS to +91 ${cleanPhone}`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to send OTP right now.';
      if (!isResend) setStatus('error');
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      setResending(false);
      inFlightRef.current = false;
    }
  }

  async function handleVerifyOtp(otpCode: string) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setStatus('verifying');
    setErrorMsg(null);

    try {
      const updatedUser = await verifyMobileOtp(cleanPhone, otpCode);
      setEditingNumber(false);
      setStatus('idle');
      setCooldownSec(0);
      setDevOtp(null);
      if (updatedUser.phone) {
        onPhoneChange(updatedUser.phone);
      }
      onVerified(updatedUser);
      toast('Mobile number verified successfully!', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OTP verification failed';
      setStatus('otp_sent');
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      inFlightRef.current = false;
    }
  }

  const otpUnavailable = otpConfig.loaded && !otpConfig.enabled;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-[11px] font-bold uppercase text-mid">
          Mobile Number * (10 digits)
        </label>
        {currentlyVerified ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-sage-light text-sage-d border border-sage">
            <CheckCircle2 className="w-3 h-3" /> Mobile Verified
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-gold-light text-walnut border border-gold-medium">
            <ShieldAlert className="w-3 h-3" /> Verification Required
          </span>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="flex flex-1 gap-2">
          <div className="px-3 py-3 rounded-[12px] border-[1.5px] border-border bg-white text-xs font-bold text-charcoal shrink-0 flex items-center">
            🇮🇳 {verifiedCountryCode || '+91'}
          </div>
          <input
            required
            type="tel"
            inputMode="numeric"
            maxLength={10}
            readOnly={currentlyVerified || status === 'otp_sent' || status === 'verifying'}
            className={`gc-input ${
              currentlyVerified || status === 'otp_sent' ? 'bg-parchment/70 cursor-not-allowed' : ''
            } ${highlightError && !currentlyVerified ? 'border-terra' : ''}`}
            placeholder="9876543210"
            value={cleanPhone}
            onChange={(e) => {
              if (currentlyVerified || status === 'otp_sent' || status === 'verifying') return;
              setErrorMsg(null);
              onPhoneChange(e.target.value.replace(/\D/g, '').slice(0, 10));
            }}
          />
        </div>

        {currentlyVerified ? (
          <button
            type="button"
            onClick={() => {
              setEditingNumber(true);
              setStatus('idle');
              setErrorMsg(null);
            }}
            className="px-4 py-3 rounded-[12px] text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 bg-sage-light text-sage-d border border-sage hover:border-walnut transition-all"
          >
            <Edit2 className="w-3.5 h-3.5" />
            <span>Change Number</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={
              status === 'sending' || status === 'verifying' || cooldownSec > 0 || otpUnavailable
            }
            onClick={handleSendOtp}
            className="gc-btn-gold px-4 py-3 rounded-[12px] text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 transition-all disabled:opacity-60"
          >
            {status === 'sending' ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Sending OTP...</span>
              </>
            ) : cooldownSec > 0 && status !== 'otp_sent' ? (
              <span>Resend in {cooldownSec}s</span>
            ) : (
              <>
                <Smartphone className="w-3.5 h-3.5" />
                <span>Verify Mobile</span>
              </>
            )}
          </button>
        )}
      </div>

      {status === 'otp_sent' || status === 'verifying' ? (
        <OtpVerificationCard
          phoneDigits={cleanPhone}
          title="Confirm your mobile number"
          subtitle={`Enter the ${otpConfig.otpLength}-digit code sent by SMS to`}
          otpLength={otpConfig.otpLength}
          cooldownSeconds={resendAfter}
          submitting={status === 'verifying'}
          resending={resending}
          errorMessage={errorMsg}
          submitLabel="Confirm & Save Mobile"
          providerLabel={otpConfig.label}
          devOtp={devOtp}
          onVerify={handleVerifyOtp}
          onResend={handleSendOtp}
          onEditPhone={() => {
            setStatus('idle');
            setErrorMsg(null);
            setDevOtp(null);
          }}
        />
      ) : null}

      {currentlyVerified ? (
        <p className="text-[11px] text-sage-d font-medium">
          Verified mobile ({verifiedCountryCode || '+91'} {verifiedPhone}). Click Change Number to
          update and re-verify via OTP.
        </p>
      ) : status !== 'otp_sent' && status !== 'verifying' ? (
        <p className="text-[11px] text-mid">
          {otpUnavailable
            ? 'Mobile OTP is not configured on this server yet, so numbers cannot be verified right now.'
            : verifiedPhone && cleanPhone !== verifiedPhone
            ? 'New number requires OTP verification before saving. Click Verify Mobile.'
            : 'Click Verify Mobile to receive a one-time code by SMS.'}
        </p>
      ) : null}

      {editingNumber && verifiedPhone && status === 'idle' && (
        <button
          type="button"
          onClick={() => {
            setEditingNumber(false);
            setErrorMsg(null);
            onPhoneChange(verifiedPhone);
          }}
          className="text-[11px] font-bold text-mid hover:underline"
        >
          Cancel number change
        </button>
      )}

      {errorMsg && status !== 'otp_sent' && status !== 'verifying' && (
        <div
          role="alert"
          className="p-2.5 rounded-md bg-terra-light border border-terra/30 text-terra text-xs font-medium"
        >
          {errorMsg}
        </div>
      )}
    </div>
  );
};
