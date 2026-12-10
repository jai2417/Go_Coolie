import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../services/api';
import { useToast } from '../hooks/useToast';
import type { CustomerProfile, WorkerProfile } from '../types';

const PHONE_EMAIL_SCRIPT_URL = 'https://www.phone.email/sign_in_button_v1.js';

interface PhoneEmailCallbackPayload {
  user_json_url?: string;
}

declare global {
  interface Window {
    phoneEmailListener?: (userObj: PhoneEmailCallbackPayload) => void;
  }
}

export type PhoneEmailStatus = 'not_verified' | 'in_progress' | 'verified' | 'failed';

interface PhoneEmailButtonProps {
  clientId?: string;
  isVerified?: boolean;
  verifiedCountryCode?: string | null;
  verifiedPhone?: string | null;
  onStatusChange?: (status: PhoneEmailStatus) => void;
  onVerified: (user: CustomerProfile | WorkerProfile) => void;
}

export const PhoneEmailButton: React.FC<PhoneEmailButtonProps> = ({
  clientId: propClientId,
  isVerified = false,
  verifiedCountryCode,
  verifiedPhone,
  onStatusChange,
  onVerified,
}) => {
  const { toast } = useToast();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);

  const [resolvedClientId, setResolvedClientId] = useState<string>(
    () =>
      propClientId?.trim() ||
      (import.meta.env.VITE_PHONE_EMAIL_CLIENT_ID as string | undefined)?.trim() ||
      ''
  );
  const [status, setStatus] = useState<PhoneEmailStatus>('not_verified');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveStatus: PhoneEmailStatus =
    status === 'in_progress' || status === 'failed'
      ? status
      : isVerified
      ? 'verified'
      : 'not_verified';

  useEffect(() => {
    if (resolvedClientId) return;
    let active = true;
    apiRequest<{ phone_email?: { enabled: boolean; clientId: string } }>('/auth/providers')
      .then((res) => {
        if (active && res.phone_email?.clientId) {
          setResolvedClientId(res.phone_email.clientId);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [resolvedClientId]);

  const handleListenerRef = useRef<(userObj: PhoneEmailCallbackPayload) => void>(() => undefined);

  useEffect(() => {
    handleListenerRef.current = async (userObj: PhoneEmailCallbackPayload) => {
      if (inFlightRef.current) return;
      const userJsonUrl = String(userObj?.user_json_url || '').trim();
      if (!userJsonUrl) {
        setStatus('failed');
        onStatusChange?.('failed');
        const msg = 'Phone verification did not return a valid confirmation URL.';
        setErrorMsg(msg);
        toast(msg, 'error');
        return;
      }

      inFlightRef.current = true;
      setStatus('in_progress');
      onStatusChange?.('in_progress');
      setErrorMsg(null);

      try {
        const res = await apiRequest<{
          ok: boolean;
          country_code: string;
          phone: string;
          user: CustomerProfile | WorkerProfile;
        }>('/auth/verify-phone', {
          method: 'POST',
          body: JSON.stringify({ user_json_url: userJsonUrl }),
        });

        setStatus('verified');
        onStatusChange?.('verified');
        onVerified(res.user);
        toast(`Mobile ${res.country_code} ${res.phone} verified!`, 'success');
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Phone verification failed. Please try again.';
        setStatus('failed');
        onStatusChange?.('failed');
        setErrorMsg(msg);
        toast(msg, 'error');
      } finally {
        inFlightRef.current = false;
      }
    };
  }, [onStatusChange, onVerified, toast]);

  useEffect(() => {
    if (!resolvedClientId || !containerRef.current) return;
    const containerEl = containerRef.current;

    const listener = (userObj: PhoneEmailCallbackPayload) => {
      handleListenerRef.current(userObj);
    };
    window.phoneEmailListener = listener;

    // Clear container and any previous script instance so React remounts never duplicate listeners or buttons
    containerEl.innerHTML = '';
    const existingScript = document.querySelector('script[data-phone-email-sdk="true"]');
    if (existingScript) {
      existingScript.remove();
    }

    const script = document.createElement('script');
    script.src = PHONE_EMAIL_SCRIPT_URL;
    script.async = true;
    script.dataset.phoneEmailSdk = 'true';
    script.onerror = () => {
      setStatus('failed');
      onStatusChange?.('failed');
      setErrorMsg('Unable to load Phone.Email verification button. Check your network connection.');
    };
    document.head.appendChild(script);

    return () => {
      if (window.phoneEmailListener === listener) {
        delete window.phoneEmailListener;
      }
      containerEl.innerHTML = '';
      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
    };
  }, [resolvedClientId, onStatusChange]);

  if (!resolvedClientId) {
    return null;
  }

  return (
    <div className="p-3.5 rounded-[14px] border border-border bg-parchment/60 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold text-walnut">
          Verify Mobile with Phone.Email
        </div>
        {effectiveStatus === 'verified' ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-sage-light text-sage-d border border-sage">
            <CheckCircle2 className="w-3 h-3" /> Verified
          </span>
        ) : effectiveStatus === 'in_progress' ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-gold-light text-walnut border border-gold-medium">
            <Loader2 className="w-3 h-3 animate-spin text-gold" /> Verification in Progress
          </span>
        ) : effectiveStatus === 'failed' ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-terra-light text-terra border border-terra/40">
            <ShieldAlert className="w-3 h-3" /> Verification Failed
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-gold-light text-walnut border border-gold-medium">
            <ShieldAlert className="w-3 h-3" /> Not Verified
          </span>
        )}
      </div>

      {effectiveStatus === 'verified' && verifiedPhone && (
        <div className="text-xs font-semibold text-sage-d">
          Phone Verification Successful! ({verifiedCountryCode || '+91'} {verifiedPhone})
        </div>
      )}

      {effectiveStatus === 'in_progress' && (
        <div className="flex items-center gap-2 text-xs text-walnut font-medium">
          <Loader2 className="w-4 h-4 animate-spin text-gold" />
          <span>Confirming verified phone number with server...</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div
          ref={containerRef}
          className="pe_signin_button"
          data-client-id={resolvedClientId}
        />
        <span className="text-[11px] text-mid">
          {effectiveStatus === 'verified'
            ? 'Want to change your verified number? Verify the new number here.'
            : 'Complete instant mobile verification without leaving your profile.'}
        </span>
      </div>

      {errorMsg && (
        <div className="p-2.5 rounded-md bg-terra-light border border-terra/30 text-terra text-xs font-medium">
          {errorMsg}
        </div>
      )}
    </div>
  );
};
