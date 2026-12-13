import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, ShieldAlert, Smartphone } from 'lucide-react';
import { apiRequest } from '../services/api';
import { useAuth } from '../hooks/useAuth';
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
  mode?: 'verify' | 'login';
  variant?: 'card' | 'button';
  buttonLabel?: string;
  buttonClassName?: string;
  fullName?: string;
  disabled?: boolean;
  fullWidth?: boolean;
  isVerified?: boolean;
  verifiedCountryCode?: string | null;
  verifiedPhone?: string | null;
  onStatusChange?: (status: PhoneEmailStatus) => void;
  onVerified?: (user: CustomerProfile | WorkerProfile) => void;
  onAuthUrl?: (userJsonUrl: string) => Promise<void>;
  onErrorMessage?: (message: string | null) => void;
}

function normalizeInjectedButton(container: HTMLElement) {
  const interactive = container.querySelectorAll<HTMLElement>('button, a, div, span');
  interactive.forEach((el) => {
    el.style.width = '100%';
    el.style.height = '100%';
    el.style.minWidth = '0';
    el.style.minHeight = '0';
    el.style.margin = '0';
    el.style.padding = '0';
    el.style.border = '0';
    el.style.display = 'block';
    el.style.cursor = 'pointer';
  });
}

export const PhoneEmailButton: React.FC<PhoneEmailButtonProps> = ({
  clientId: propClientId,
  mode = 'verify',
  variant = 'card',
  buttonLabel,
  buttonClassName,
  fullName,
  disabled = false,
  fullWidth = false,
  isVerified = false,
  verifiedCountryCode,
  verifiedPhone,
  onStatusChange,
  onVerified,
  onAuthUrl,
  onErrorMessage,
}) => {
  const { phoneEmail, updateLocalUser } = useAuth();
  const { toast } = useToast();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);

  const [fetchedClientId, setFetchedClientId] = useState<string>('');
  const resolvedClientId =
    propClientId?.trim() ||
    (import.meta.env.VITE_PHONE_EMAIL_CLIENT_ID as string | undefined)?.trim() ||
    phoneEmail.clientId ||
    fetchedClientId;

  const [status, setStatus] = useState<PhoneEmailStatus>('not_verified');
  const [sdkReadyForClientId, setSdkReadyForClientId] = useState<string | null>(null);
  const sdkReady = Boolean(resolvedClientId && sdkReadyForClientId === resolvedClientId);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveStatus: PhoneEmailStatus =
    status === 'in_progress' || status === 'failed'
      ? status
      : isVerified
      ? 'verified'
      : 'not_verified';

  useEffect(() => {
    if (resolvedClientId || phoneEmail.loaded) return;
    let active = true;
    apiRequest<{ phone_email?: { enabled: boolean; clientId: string } }>('/auth/providers')
      .then((res) => {
        if (active && res.phone_email?.clientId) {
          setFetchedClientId(res.phone_email.clientId);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [phoneEmail.loaded, resolvedClientId]);

  const handleListenerRef = useRef<(userObj: PhoneEmailCallbackPayload) => void>(() => undefined);
  const onStatusChangeRef = useRef(onStatusChange);
  const onErrorMessageRef = useRef(onErrorMessage);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
    onErrorMessageRef.current = onErrorMessage;
  }, [onErrorMessage, onStatusChange]);

  useEffect(() => {
    handleListenerRef.current = async (userObj: PhoneEmailCallbackPayload) => {
      if (inFlightRef.current || disabled) return;
      const userJsonUrl = String(userObj?.user_json_url || '').trim();
      if (!userJsonUrl) {
        setStatus('failed');
        onStatusChangeRef.current?.('failed');
        const msg = 'Phone verification did not return a valid confirmation URL. Please retry.';
        setErrorMsg(msg);
        onErrorMessageRef.current?.(msg);
        toast(msg, 'error');
        return;
      }

      inFlightRef.current = true;
      setStatus('in_progress');
      onStatusChangeRef.current?.('in_progress');
      setErrorMsg(null);
      onErrorMessageRef.current?.(null);

      try {
        if (mode === 'login') {
          if (!onAuthUrl) {
            throw new Error('Mobile login handler is not configured.');
          }
          await onAuthUrl(userJsonUrl);
          setStatus('verified');
          onStatusChangeRef.current?.('verified');
          return;
        }

        const res = await apiRequest<{
          ok: boolean;
          country_code: string;
          phone: string;
          user: CustomerProfile | WorkerProfile;
        }>('/auth/verify-phone', {
          method: 'POST',
          body: JSON.stringify({
            user_json_url: userJsonUrl,
            full_name: fullName?.trim() || undefined,
          }),
        });

        setStatus('verified');
        onStatusChangeRef.current?.('verified');
        updateLocalUser(res.user);
        onVerified?.(res.user);
        toast(`Mobile ${res.country_code} ${res.phone} verified!`, 'success');
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Phone verification failed. Please try again.';
        setStatus('failed');
        onStatusChangeRef.current?.('failed');
        setErrorMsg(msg);
        onErrorMessageRef.current?.(msg);
        toast(msg, 'error');
      } finally {
        inFlightRef.current = false;
      }
    };
  }, [disabled, fullName, mode, onAuthUrl, onVerified, toast, updateLocalUser]);

  useEffect(() => {
    if (!resolvedClientId || !containerRef.current) return;
    const containerEl = containerRef.current;

    const listener = (userObj: PhoneEmailCallbackPayload) => {
      handleListenerRef.current(userObj);
    };
    window.phoneEmailListener = listener;

    containerEl.innerHTML = '';
    const syncSdkButton = () => {
      if (containerEl.querySelector('button, a, [role="button"]')) {
        normalizeInjectedButton(containerEl);
        setSdkReadyForClientId(resolvedClientId);
      }
    };

    const observer = new MutationObserver(syncSdkButton);
    observer.observe(containerEl, { childList: true, subtree: true });

    const existingScript = document.querySelector('script[data-phone-email-sdk="true"]');
    if (existingScript) {
      existingScript.remove();
    }

    const script = document.createElement('script');
    script.src = PHONE_EMAIL_SCRIPT_URL;
    script.async = true;
    script.dataset.phoneEmailSdk = 'true';
    script.onload = syncSdkButton;
    script.onerror = () => {
      const msg =
        'Unable to load Phone.Email verification service. Check your network connection.';
      setStatus('failed');
      onStatusChangeRef.current?.('failed');
      setErrorMsg(msg);
      onErrorMessageRef.current?.(msg);
    };
    document.head.appendChild(script);

    return () => {
      observer.disconnect();
      if (window.phoneEmailListener === listener) {
        delete window.phoneEmailListener;
      }
      containerEl.innerHTML = '';
      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
    };
  }, [resolvedClientId]);

  if (!resolvedClientId) {
    return null;
  }

  const labelText =
    buttonLabel ||
    (effectiveStatus === 'failed'
      ? 'Retry Verification'
      : mode === 'login'
      ? 'Continue with Mobile OTP'
      : effectiveStatus === 'verified'
      ? 'Change Number'
      : 'Verify Mobile');

  const triggerBlocked = disabled || effectiveStatus === 'in_progress' || !sdkReady;

  const styledTrigger = (
    <div className={`relative inline-flex ${fullWidth ? 'w-full' : ''}`}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled || effectiveStatus === 'in_progress'}
        className={
          buttonClassName ||
          `gc-btn-gold px-4 py-3 text-xs font-bold inline-flex items-center justify-center gap-1.5 ${
            fullWidth ? 'w-full' : 'shrink-0'
          } ${disabled || (!sdkReady && effectiveStatus !== 'in_progress') ? 'opacity-60' : ''}`
        }
      >
        {effectiveStatus === 'in_progress' ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{mode === 'login' ? 'Signing in...' : 'Verifying...'}</span>
          </>
        ) : effectiveStatus === 'verified' && mode === 'verify' ? (
          <>
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{labelText}</span>
          </>
        ) : (
          <>
            <Smartphone className="w-3.5 h-3.5" />
            <span>{labelText}</span>
          </>
        )}
      </button>

      {/* Transparent native Phone.Email trigger aligned directly over GoCoolie's styled button */}
      <div
        ref={containerRef}
        className={`pe_signin_button absolute inset-0 z-10 opacity-0 overflow-hidden ${
          triggerBlocked ? 'pointer-events-none' : 'cursor-pointer'
        }`}
        data-client-id={resolvedClientId}
      />
    </div>
  );

  if (variant === 'button') {
    return styledTrigger;
  }

  return (
    <div className="p-3.5 rounded-[14px] border border-border bg-parchment/60 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold text-walnut">Mobile OTP Verification</div>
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
          <span>Confirming verified phone number with Go Coolie...</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {styledTrigger}
        <span className="text-[11px] text-mid">
          {effectiveStatus === 'verified'
            ? 'Want to change your verified number? Verify the new number here.'
            : 'Click Verify Mobile to confirm your number via OTP.'}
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
