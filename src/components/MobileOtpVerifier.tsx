import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, ShieldAlert, Smartphone } from 'lucide-react';
import { apiRequest } from '../services/api';
import { useToast } from '../hooks/useToast';
import {
  extractMsg91AccessToken,
  extractMsg91FailureMessage,
  loadMsg91SdkOnce,
  watchMsg91OverlayClose,
} from '../lib/msg91Sdk';
import { PhoneEmailButton } from './PhoneEmailButton';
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
  const { toast } = useToast();
  const [status, setStatus] = useState<'idle' | 'loading' | 'verifying_server' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const inFlightRef = useRef(false);

  const cleanPhone = phone.replace(/\D/g, '').slice(0, 10);
  const currentlyVerified = Boolean(isVerified && verifiedPhone && cleanPhone === verifiedPhone);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = setInterval(() => setCooldownSec((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldownSec]);

  async function handleStartVerification() {
    if (inFlightRef.current) return;
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      const msg = 'Enter a valid 10-digit Indian mobile number starting with 6-9.';
      setErrorMsg(msg);
      toast(msg, 'error');
      return;
    }

    inFlightRef.current = true;
    setStatus('loading');
    setErrorMsg(null);

    try {
      const widgetCfg = await apiRequest<{ enabled: boolean; widgetId: string; tokenAuth: string }>(
        '/otp/widget-config'
      );
      const resolvedWidgetId =
        (import.meta.env.VITE_MSG91_WIDGET_ID as string | undefined)?.trim() || widgetCfg.widgetId;
      const resolvedTokenAuth =
        (import.meta.env.VITE_MSG91_CLIENT_TOKEN as string | undefined)?.trim() ||
        widgetCfg.tokenAuth;

      if (!widgetCfg.enabled || !resolvedWidgetId || !resolvedTokenAuth) {
        throw new Error(
          'MSG91 OTP Widget is not configured yet (set VITE_MSG91_WIDGET_ID, VITE_MSG91_CLIENT_TOKEN, and backend MSG91_AUTHKEY).'
        );
      }

      const challenge = await apiRequest<{
        ok: boolean;
        identifier: string;
        cooldown_seconds: number;
      }>('/otp/start-challenge', {
        method: 'POST',
        body: JSON.stringify({ phone: cleanPhone }),
      });

      setCooldownSec(challenge.cooldown_seconds || 30);

      await loadMsg91SdkOnce();
      if (typeof window.initSendOTP !== 'function') {
        throw new Error('MSG91 OTP widget failed to initialize.');
      }

      let completed = false;
      const stopWatch = watchMsg91OverlayClose(() => {
        if (!completed) {
          completed = true;
          inFlightRef.current = false;
          setStatus('idle');
        }
      });

      window.initSendOTP({
        widgetId: resolvedWidgetId,
        tokenAuth: resolvedTokenAuth,
        identifier: challenge.identifier,
        exposeMethods: false,
        success: async (data) => {
          completed = true;
          stopWatch();
          const accessToken = extractMsg91AccessToken(data);
          if (!accessToken) {
            inFlightRef.current = false;
            setStatus('error');
            setErrorMsg('MSG91 did not return a valid verification token.');
            return;
          }

          setStatus('verifying_server');
          try {
            const res = await apiRequest<{
              ok: boolean;
              user: CustomerProfile | WorkerProfile;
            }>('/otp/verify-widget', {
              method: 'POST',
              body: JSON.stringify({
                access_token: accessToken,
                phone: cleanPhone,
              }),
            });
            onVerified(res.user);
            setStatus('idle');
            setErrorMsg(null);
            toast('Mobile number verified successfully!', 'success');
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Server OTP verification failed';
            setStatus('error');
            setErrorMsg(msg);
            toast(msg, 'error');
          } finally {
            inFlightRef.current = false;
          }
        },
        failure: (error) => {
          completed = true;
          stopWatch();
          inFlightRef.current = false;
          const msg = extractMsg91FailureMessage(error);
          setStatus('error');
          setErrorMsg(msg);
          toast(msg, 'warning');
        },
      });
    } catch (err) {
      inFlightRef.current = false;
      const msg = err instanceof Error ? err.message : 'Unable to start OTP verification';
      setStatus('error');
      setErrorMsg(msg);
      toast(msg, 'error');
    }
  }

  return (
    <div className="space-y-2">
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
            🇮🇳 +91
          </div>
          <input
            required
            type="tel"
            maxLength={10}
            readOnly={currentlyVerified}
            className={`gc-input ${currentlyVerified ? 'bg-parchment/70 cursor-not-allowed' : ''} ${highlightError && !currentlyVerified ? 'border-terra' : ''}`}
            placeholder="9876543210"
            value={cleanPhone}
            onChange={(e) => {
              if (currentlyVerified) return;
              setErrorMsg(null);
              onPhoneChange(e.target.value.replace(/\D/g, '').slice(0, 10));
            }}
          />
        </div>

        <button
          type="button"
          disabled={
            currentlyVerified ||
            status === 'loading' ||
            status === 'verifying_server' ||
            cooldownSec > 0
          }
          onClick={handleStartVerification}
          className={`px-4 py-3 rounded-[12px] text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 transition-all ${
            currentlyVerified
              ? 'bg-sage-light text-sage-d border border-sage cursor-default'
              : 'gc-btn-gold disabled:opacity-60'
          }`}
        >
          {status === 'loading' || status === 'verifying_server' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>
                {status === 'verifying_server' ? 'Confirming...' : 'Opening OTP...'}
              </span>
            </>
          ) : currentlyVerified ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Verified</span>
            </>
          ) : cooldownSec > 0 ? (
            <span>Resend in {cooldownSec}s</span>
          ) : (
            <>
              <Smartphone className="w-3.5 h-3.5" />
              <span>Verify Mobile</span>
            </>
          )}
        </button>
      </div>

      {!currentlyVerified && (
        <p className="text-[11px] text-mid">
          {verifiedPhone && cleanPhone !== verifiedPhone
            ? 'Changing your mobile number resets verification. Click Verify Mobile to confirm the new number.'
            : 'Click Verify Mobile to receive a one-time SMS code via MSG91.'}
        </p>
      )}

      {errorMsg && (
        <div className="p-2.5 rounded-md bg-terra-light border border-terra/30 text-terra text-xs font-medium">
          {errorMsg}
        </div>
      )}

      <PhoneEmailButton
        isVerified={Boolean(isVerified)}
        verifiedCountryCode={verifiedCountryCode || '+91'}
        verifiedPhone={verifiedPhone}
        onVerified={onVerified}
      />
    </div>
  );
};
