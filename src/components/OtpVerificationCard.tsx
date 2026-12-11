import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Edit2, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { getConfiguredOtpLength, isValidOtpCode } from '../lib/phone';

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
  onVerify: (otpCode: string, activeLength: number) => Promise<void> | void;
  onResend: () => Promise<void> | void;
  onEditPhone: () => void;
  onBack?: () => void;
}

export const OtpVerificationCard: React.FC<OtpVerificationCardProps> = ({
  phoneDigits,
  title = 'Verify your mobile number',
  subtitle,
  otpLength: propOtpLength,
  cooldownSeconds = 60,
  submitting = false,
  resending = false,
  errorMessage = null,
  successMessage = null,
  submitLabel = 'Verify OTP & Continue',
  onVerify,
  onResend,
  onEditPhone,
  onBack,
}) => {
  const defaultLen = propOtpLength || getConfiguredOtpLength();
  const [activeLength, setActiveLength] = useState<number>(defaultLen);
  const [digits, setDigits] = useState<string[]>(() => Array(defaultLen).fill(''));
  const [cooldownState, setCooldownState] = useState<{ phone: string; remaining: number }>({
    phone: phoneDigits,
    remaining: cooldownSeconds,
  });
  const cooldown =
    cooldownState.phone === phoneDigits ? cooldownState.remaining : cooldownSeconds;
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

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
    setTimeout(() => inputRefs.current[0]?.focus(), 80);
  }, [phoneDigits, activeLength]);

  function handleLengthChange(nextLen: number) {
    setActiveLength(nextLen);
    setDigits(Array(nextLen).fill(''));
  }

  function handleDigitChange(idx: number, rawVal: string) {
    const clean = rawVal.replace(/\D/g, '');
    if (clean.length > 1) {
      // Handle autofill / multi-character SMS suggestion cleanly
      const next = Array(activeLength).fill('');
      clean
        .slice(0, activeLength)
        .split('')
        .forEach((c, i) => {
          next[i] = c;
        });
      setDigits(next);
      const targetIdx = Math.min(clean.length, activeLength - 1);
      inputRefs.current[targetIdx]?.focus();
      return;
    }

    const next = [...digits];
    next[idx] = clean ? clean.charAt(clean.length - 1) : '';
    setDigits(next);
    if (next[idx] && idx < activeLength - 1) {
      inputRefs.current[idx + 1]?.focus();
    }
  }

  function handleKeyDown(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowRight' && idx < activeLength - 1) {
      inputRefs.current[idx + 1]?.focus();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 8);
    if (!pasted) return;
    const targetLen =
      pasted.length !== activeLength && (pasted.length === 4 || pasted.length === 6 || pasted.length === 8)
        ? pasted.length
        : activeLength;
    if (targetLen !== activeLength) {
      setActiveLength(targetLen);
    }
    const next = Array(targetLen).fill('');
    pasted
      .slice(0, targetLen)
      .split('')
      .forEach((c, i) => {
        next[i] = c;
      });
    setDigits(next);
    inputRefs.current[Math.min(pasted.length - 1, targetLen - 1)]?.focus();
  }

  const code = digits.join('');
  const allFilled = isValidOtpCode(code, activeLength);
  const busy = submitting || resending;

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !allFilled) return;
    await onVerify(code, activeLength);
  }

  async function handleResendClick() {
    if (busy || cooldown > 0) return;
    await onResend();
    setDigits(Array(activeLength).fill(''));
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
          Supabase · Twilio Verify
        </span>
      </div>

      <div className="text-center space-y-1.5">
        <div className="w-14 h-14 rounded-2xl bg-gold-light text-walnut flex items-center justify-center mx-auto text-2xl shadow-sm">
          📱
        </div>
        <h2 className="font-display text-2xl text-walnut">{title}</h2>
        <p className="text-xs text-mid">
          {subtitle || `Enter the ${activeLength}-digit verification code sent via SMS to`}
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

      <form onSubmit={handleFormSubmit} className="space-y-4">
        <div className="flex justify-center gap-2">
          {digits.map((d, idx) => (
            <input
              key={`${activeLength}-${idx}`}
              ref={(el) => {
                inputRefs.current[idx] = el;
              }}
              type="tel"
              inputMode="numeric"
              autoComplete={idx === 0 ? 'one-time-code' : 'off'}
              maxLength={idx === 0 ? activeLength : 1}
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
          type="submit"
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

          <div className="flex items-center gap-1 text-[11px] text-muted">
            <span>Code length:</span>
            {[4, 6, 8].map((len) => (
              <button
                key={len}
                type="button"
                disabled={busy}
                onClick={() => handleLengthChange(len)}
                className={`px-1.5 py-0.5 rounded font-bold ${
                  activeLength === len
                    ? 'bg-gold-light text-walnut border border-gold-medium'
                    : 'hover:text-walnut'
                }`}
              >
                {len}
              </button>
            ))}
          </div>
        </div>
      </form>
    </div>
  );
};
