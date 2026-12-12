import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Edit2, FlaskConical, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { isValidOtpCode } from '../lib/phone';

interface OtpVerificationCardProps {
  phoneDigits: string;
  title?: string;
  subtitle?: string;
  otpLength?: number;
  cooldownSeconds?: number;
  submitting?: boolean;
  resending?: boolean;
  errorMessage?: string | null;
  successMessage?: string | null;
  submitLabel?: string;
  /** Short provider label shown in the header badge, e.g. "SMS via Twilio Verify" */
  providerLabel?: string;
  /** Development mode only: the code the API generated (no SMS was sent) */
  devOtp?: string | null;
  onVerify: (otpCode: string, activeLength: number) => Promise<void> | void;
  onResend: () => Promise<void> | void;
  onEditPhone: () => void;
  onBack?: () => void;
}

export const OtpVerificationCard: React.FC<OtpVerificationCardProps> = ({
  phoneDigits,
  title = 'Verify your mobile number',
  subtitle,
  otpLength = 6,
  cooldownSeconds = 30,
  submitting = false,
  resending = false,
  errorMessage = null,
  successMessage = null,
  submitLabel = 'Verify OTP & Continue',
  providerLabel = 'SMS OTP',
  devOtp = null,
  onVerify,
  onResend,
  onEditPhone,
  onBack,
}) => {
  const length = Math.min(8, Math.max(4, otpLength || 6));
  const [digits, setDigits] = useState<string[]>(() => Array(length).fill(''));
  const [cooldownState, setCooldownState] = useState<{ phone: string; remaining: number }>({
    phone: phoneDigits,
    remaining: cooldownSeconds,
  });
  const cooldown =
    cooldownState.phone === phoneDigits ? cooldownState.remaining : cooldownSeconds;
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  // The server decides the code length; reset the boxes if it changes
  const [prevLength, setPrevLength] = useState(length);
  if (prevLength !== length) {
    setPrevLength(length);
    setDigits(Array(length).fill(''));
  }

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => {
      setCooldownState((prev) => {
        const base = prev.phone === phoneDigits ? prev.remaining : cooldownSeconds;
        return { phone: phoneDigits, remaining: Math.max(0, base - 1) };
      });
    }, 1000);
    return () => clearInterval(t);
  }, [cooldown, cooldownSeconds, phoneDigits]);

  useEffect(() => {
    const t = setTimeout(() => inputRefs.current[0]?.focus(), 80);
    return () => clearTimeout(t);
  }, [phoneDigits, length]);

  function fillCode(raw: string) {
    const clean = raw.replace(/\D/g, '').slice(0, length);
    const next = Array(length).fill('');
    clean.split('').forEach((c, i) => {
      next[i] = c;
    });
    setDigits(next);
    inputRefs.current[Math.min(Math.max(clean.length, 1), length) - 1]?.focus();
  }

  function handleDigitChange(idx: number, rawVal: string) {
    const clean = rawVal.replace(/\D/g, '');
    if (clean.length > 1) {
      // Autofill / SMS suggestion / paste into a single box
      fillCode(clean);
      return;
    }
    const next = [...digits];
    next[idx] = clean ? clean.charAt(clean.length - 1) : '';
    setDigits(next);
    if (next[idx] && idx < length - 1) {
      inputRefs.current[idx + 1]?.focus();
    }
  }

  function handleKeyDown(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      // Never let Enter submit a surrounding form (e.g. the profile form)
      e.preventDefault();
      void submitCode();
      return;
    }
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowRight' && idx < length - 1) {
      inputRefs.current[idx + 1]?.focus();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    fillCode(e.clipboardData.getData('text'));
  }

  const code = digits.join('');
  const allFilled = isValidOtpCode(code, length);
  const busy = submitting || resending;

  // Deliberately not a <form>: this card is embedded inside the profile forms, and nested
  // forms make the browser do a full-page submit instead of verifying the code.
  async function submitCode() {
    if (busy || !allFilled) return;
    await onVerify(code, length);
  }

  async function handleResendClick() {
    if (busy || cooldown > 0) return;
    await onResend();
    setDigits(Array(length).fill(''));
    setCooldownState({ phone: phoneDigits, remaining: cooldownSeconds });
  }

  return (
    <div className="gc-card p-6 sm:p-8 animate-fade-up space-y-5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack || onEditPhone}
          disabled={busy}
          className="w-9 h-9 rounded-md bg-gold-light text-walnut flex items-center justify-center hover:bg-gold-medium transition-colors disabled:opacity-50"
          aria-label="Go back"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-3 py-1 rounded-full bg-gold-light text-walnut border border-gold-medium">
          <ShieldCheck className="w-3.5 h-3.5 text-gold" />
          {providerLabel}
        </span>
      </div>

      <div className="text-center space-y-1.5">
        <div className="w-14 h-14 rounded-2xl bg-gold-light text-walnut flex items-center justify-center mx-auto text-2xl shadow-sm">
          📱
        </div>
        <h2 className="font-display text-2xl text-walnut">{title}</h2>
        <p className="text-xs text-mid">
          {subtitle || `Enter the ${length}-digit verification code sent by SMS to`}
        </p>
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-parchment border border-border text-xs font-bold text-charcoal">
          <span>🇮🇳 +91 {phoneDigits}</span>
          <button
            type="button"
            disabled={busy}
            onClick={onEditPhone}
            className="inline-flex items-center gap-1 text-gold hover:underline disabled:opacity-50"
          >
            <Edit2 className="w-3 h-3" /> Edit
          </button>
        </div>
      </div>

      {devOtp && (
        <div
          role="status"
          className="p-3 rounded-[12px] border border-dashed border-gold bg-gold-light/60 text-xs text-walnut flex items-start gap-2"
        >
          <FlaskConical className="w-4 h-4 shrink-0 mt-0.5 text-gold" />
          <div className="flex-1 space-y-1">
            <div className="font-bold">Development mode — no SMS was sent</div>
            <div>
              Your code is{' '}
              <span className="font-mono-num font-bold tracking-[0.25em] text-charcoal">{devOtp}</span>{' '}
              (also printed in the backend console).
            </div>
          </div>
          <button
            type="button"
            onClick={() => fillCode(devOtp)}
            disabled={busy}
            className="shrink-0 px-2.5 py-1 rounded-md bg-white border border-gold-medium font-bold hover:border-gold"
          >
            Fill
          </button>
        </div>
      )}

      <div role="group" aria-label="One-time password" className="space-y-4">
        <div className="flex justify-center gap-2">
          {digits.map((d, idx) => (
            <input
              key={`${length}-${idx}`}
              ref={(el) => {
                inputRefs.current[idx] = el;
              }}
              type="tel"
              inputMode="numeric"
              autoComplete={idx === 0 ? 'one-time-code' : 'off'}
              maxLength={idx === 0 ? length : 1}
              disabled={busy}
              aria-label={`OTP digit ${idx + 1}`}
              value={d}
              onChange={(e) => handleDigitChange(idx, e.target.value)}
              onKeyDown={(e) => handleKeyDown(idx, e)}
              onPaste={handlePaste}
              className={`w-11 h-13 sm:w-12 sm:h-14 text-center text-xl font-bold font-mono-num rounded-[12px] border-2 bg-white text-charcoal outline-none transition-all ${
                d
                  ? 'border-gold bg-gold-light/60'
                  : 'border-border focus:border-gold focus:bg-white'
              } disabled:opacity-60`}
            />
          ))}
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2"
          >
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {successMessage && (
          <div className="p-3 rounded-[12px] bg-sage-light border border-sage text-sage-d text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        <button
          type="button"
          onClick={() => void submitCode()}
          disabled={!allFilled || busy}
          className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
        >
          {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>{submitting ? 'Verifying OTP...' : submitLabel}</span>
        </button>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-mid pt-1">
          <button
            type="button"
            disabled={cooldown > 0 || busy}
            onClick={handleResendClick}
            className="font-bold text-gold hover:underline disabled:text-muted disabled:no-underline inline-flex items-center gap-1"
          >
            {resending && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>
              {resending
                ? 'Resending...'
                : cooldown > 0
                ? `Resend OTP in ${cooldown}s`
                : 'Resend OTP'}
            </span>
          </button>
          <span className="text-[11px] text-muted">Never share this code with anyone</span>
        </div>
      </div>
    </div>
  );
};
