import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { isSupabaseConfigured } from '../lib/supabase';
import { apiRequest } from '../services/api';
import {
  extractMsg91AccessToken,
  extractMsg91FailureMessage,
  loadMsg91SdkOnce,
  watchMsg91OverlayClose,
} from '../lib/msg91Sdk';
import { AuthLoadingOverlay } from '../components/AuthLoadingOverlay';

const PROFESSION_OPTIONS = [
  { slug: 'ac', label: 'AC Repair & HVAC' },
  { slug: 'plumb', label: 'Plumbing' },
  { slug: 'elec', label: 'Electrical Work' },
  { slug: 'wash', label: 'Washing Machine Repair' },
  { slug: 'clean', label: 'House Cleaning' },
  { slug: 'cook', label: 'Cooking' },
  { slug: 'carp', label: 'Carpentry' },
  { slug: 'paint', label: 'Painting' },
  { slug: 'pest', label: 'Pest Control' },
  { slug: 'other', label: 'Other (Custom Profession)' },
];

export const AuthPage: React.FC = () => {
  const [params] = useSearchParams();
  const initialRole = params.get('role') === 'worker' ? 'worker' : 'customer';

  const {
    session,
    loading: authLoading,
    loginWithEmail,
    registerWithEmail,
    sendPhoneOtp,
    verifyPhoneOtp,
    loginWithMsg91Widget,
    loginWithGoogle,
  } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [role, setRole] = useState<'customer' | 'worker'>(initialRole);
  const [authTab, setAuthTab] = useState<'phone' | 'email'>('phone');
  const [emailMode, setEmailMode] = useState<'login' | 'register'>('login');

  // Phone OTP flow (matching v2 scr-login & scr-otp)
  const [otpStage, setOtpStage] = useState(false);
  const [phone, setPhone] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [otpSeconds, setOtpSeconds] = useState(30);
  const otpRefs = useRef<(HTMLInputElement | null)[]>([]);

  // Email flow
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [emailPhone, setEmailPhone] = useState('');
  const [password, setPassword] = useState('');
  const [cityArea, setCityArea] = useState('');
  const [serviceSlug, setServiceSlug] = useState('ac');
  const [customProfession, setCustomProfession] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [phoneOtpEnabled, setPhoneOtpEnabled] = useState<boolean>(true);
  const [msg91Widget, setMsg91Widget] = useState<{
    enabled: boolean;
    widgetId: string;
    tokenAuth: string;
  } | null>(null);

  useEffect(() => {
    apiRequest<{
      phone_otp_enabled: boolean;
      msg91_widget?: { enabled: boolean; widgetId: string; tokenAuth: string };
    }>('/auth/providers')
      .then((res) => {
        setPhoneOtpEnabled(Boolean(res.phone_otp_enabled));
        if (res.msg91_widget) {
          setMsg91Widget(res.msg91_widget);
        }
        if (!res.phone_otp_enabled) {
          setAuthTab('email');
        }
      })
      .catch(() => undefined);
  }, []);

  const isOAuthCallback =
    typeof window !== 'undefined' &&
    (window.location.hash.includes('access_token=') ||
      window.location.search.includes('code='));

  useEffect(() => {
    if (!otpStage || otpSeconds <= 0) return;
    const t = setInterval(() => setOtpSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [otpStage, otpSeconds]);

  if (session) {
    if (session.role === 'worker') return <Navigate to="/worker/dashboard" replace />;
    if (session.role === 'admin') return <Navigate to="/admin/dashboard" replace />;
    return <Navigate to="/customer/home" replace />;
  }

  if (authLoading && isOAuthCallback) {
    return (
      <AuthLoadingOverlay
        title="Signing you in with Google..."
        subtitle="Verifying your Google account and loading your Go Coolie workspace"
      />
    );
  }

  if (googleLoading) {
    return (
      <AuthLoadingOverlay
        title="Connecting to Google..."
        subtitle="Redirecting you safely to Google Sign-In"
      />
    );
  }

  async function handleSendOtp(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!/^[6-9]\d{9}$/.test(phone)) {
      toast('Please enter a valid 10-digit Indian mobile number', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const widgetId =
        (import.meta.env.VITE_MSG91_WIDGET_ID as string | undefined)?.trim() ||
        msg91Widget?.widgetId ||
        '';
      const tokenAuth =
        (import.meta.env.VITE_MSG91_CLIENT_TOKEN as string | undefined)?.trim() ||
        msg91Widget?.tokenAuth ||
        '';

      if (msg91Widget?.enabled && widgetId && tokenAuth) {
        await loadMsg91SdkOnce();
        if (typeof window.initSendOTP !== 'function') {
          throw new Error('MSG91 OTP widget failed to initialize.');
        }

        let completed = false;
        const stopWatch = watchMsg91OverlayClose(() => {
          if (!completed) {
            completed = true;
            setSubmitting(false);
          }
        });

        window.initSendOTP({
          widgetId,
          tokenAuth,
          identifier: `91${phone}`,
          exposeMethods: false,
          success: async (data) => {
            completed = true;
            stopWatch();
            const accessToken = extractMsg91AccessToken(data);
            if (!accessToken) {
              setSubmitting(false);
              toast('MSG91 did not return a valid verification token.', 'error');
              return;
            }
            try {
              await loginWithMsg91Widget(role, phone, accessToken);
              toast('Welcome to Go Coolie!', 'success');
              navigate(role === 'worker' ? '/worker/onboarding' : '/customer/home');
            } catch (err) {
              toast(err instanceof Error ? err.message : 'OTP login failed', 'error');
            } finally {
              setSubmitting(false);
            }
          },
          failure: (error) => {
            completed = true;
            stopWatch();
            setSubmitting(false);
            toast(extractMsg91FailureMessage(error), 'warning');
          },
        });
        return;
      }

      const res = await sendPhoneOtp(role, phone);
      setDevOtpHint(res.dev_otp || null);
      setOtpDigits(['', '', '', '', '', '']);
      setOtpSeconds(30);
      setOtpStage(true);
      toast(`OTP sent to +91 ${phone}`, 'success');
      setTimeout(() => otpRefs.current[0]?.focus(), 100);
      setSubmitting(false);
    } catch (err) {
      setSubmitting(false);
      toast(err instanceof Error ? err.message : 'Unable to send OTP', 'error');
    }
  }

  async function handleVerifyOtp() {
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      toast('Please enter all 6 OTP digits', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await verifyPhoneOtp(role, phone, code);
      toast('Welcome to Go Coolie!', 'success');
      navigate(role === 'worker' ? '/worker/onboarding' : '/customer/home');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'OTP verification failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function handleOtpChange(idx: number, val: string) {
    const clean = val.replace(/\D/g, '');
    const next = [...otpDigits];
    next[idx] = clean ? clean.charAt(clean.length - 1) : '';
    setOtpDigits(next);
    if (next[idx] && idx < 5) {
      otpRefs.current[idx + 1]?.focus();
    }
  }

  function handleOtpKeyDown(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
      otpRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && idx > 0) {
      otpRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowRight' && idx < 5) {
      otpRefs.current[idx + 1]?.focus();
    }
  }

  function handleOtpPaste(e: React.ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!text) return;
    const next = ['', '', '', '', '', ''];
    text.split('').forEach((c, i) => {
      next[i] = c;
    });
    setOtpDigits(next);
    otpRefs.current[Math.min(text.length - 1, 5)]?.focus();
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      if (emailMode === 'login') {
        await loginWithEmail(role, email.trim(), password);
        toast('Welcome back to Go Coolie!', 'success');
        navigate(role === 'worker' ? '/worker/dashboard' : '/customer/home');
      } else {
        await registerWithEmail(role, {
          full_name: fullName.trim(),
          email: email.trim(),
          password,
          phone: emailPhone.trim() || undefined,
          city_area: role === 'worker' ? cityArea.trim() : undefined,
          primary_service_slug: role === 'worker' ? serviceSlug : undefined,
          custom_profession:
            role === 'worker' && serviceSlug === 'other' ? customProfession.trim() : undefined,
        });
        toast('Account created!', 'success');
        navigate(role === 'worker' ? '/worker/onboarding' : '/customer/home');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Authentication failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGoogle() {
    if (googleLoading || submitting) return;
    setGoogleLoading(true);
    try {
      await loginWithGoogle(role);
    } catch (err) {
      setGoogleLoading(false);
      toast(err instanceof Error ? err.message : 'Google sign-in unavailable', 'warning');
    }
  }

  if (otpStage) {
    const allFilled = otpDigits.every((d) => /^\d$/.test(d));
    return (
      <div className="min-h-screen bg-parchment flex flex-col justify-center p-5">
        <div className="max-w-md w-full mx-auto gc-card p-6 sm:p-8 animate-fade-up">
          <button
            type="button"
            onClick={() => setOtpStage(false)}
            className="w-9 h-9 rounded-md bg-gold-light text-walnut flex items-center justify-center mb-5"
            aria-label="Go back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="text-4xl text-center mb-3">📱</div>
          <h1 className="font-display text-2xl text-walnut text-center mb-1">
            Verify your number
          </h1>
          <p className="text-xs text-mid text-center mb-6">
            OTP sent to +91 <span className="font-semibold text-charcoal">{phone}</span>
          </p>

          {devOtpHint && (
            <div className="mb-4 p-2.5 rounded-md bg-gold-light border border-gold-medium text-center text-xs text-walnut">
              Dev Mode OTP (configure MSG91/Twilio for SMS):{' '}
              <strong className="font-mono-num tracking-widest">{devOtpHint}</strong>
            </div>
          )}

          <div className="flex justify-center gap-2 mb-3">
            {otpDigits.map((d, idx) => (
              <input
                key={idx}
                ref={(el) => {
                  otpRefs.current[idx] = el;
                }}
                type="tel"
                inputMode="numeric"
                maxLength={1}
                value={d}
                onChange={(e) => handleOtpChange(idx, e.target.value)}
                onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                onPaste={handleOtpPaste}
                className={`gc-otp-box ${d ? 'filled' : ''}`}
                aria-label={`OTP digit ${idx + 1}`}
              />
            ))}
          </div>

          <div className="text-center text-xs text-mid mb-6">
            {otpSeconds > 0 ? (
              <>
                Resend in{' '}
                <span className="font-bold text-gold font-mono-num">
                  00:{String(otpSeconds).padStart(2, '0')}
                </span>
              </>
            ) : (
              <span className="font-bold text-terra">Expired</span>
            )}
          </div>

          <button
            type="button"
            disabled={!allFilled || submitting}
            onClick={handleVerifyOtp}
            className="gc-btn-gold w-full py-3.5 text-sm"
          >
            {submitting ? 'Verifying...' : 'Verify & Continue'}
          </button>

          <div className="text-center mt-4 text-xs text-mid">
            Didn&apos;t get OTP?{' '}
            <button
              type="button"
              onClick={() => handleSendOtp()}
              className="text-gold font-bold hover:underline"
            >
              Resend
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-parchment flex flex-col justify-center p-4 sm:p-6">
      <div className="max-w-md w-full mx-auto">
        <div className="gc-card p-6 sm:p-8 animate-fade-up">
          <Link
            to="/"
            className="w-9 h-9 rounded-md bg-gold-light text-walnut inline-flex items-center justify-center mb-5"
            aria-label="Back to role selection"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>

          <h1 className="font-display text-3xl text-walnut mb-1">Welcome back</h1>
          <p className="text-xs text-mid mb-5">
            {role === 'worker' ? 'Worker / Partner Portal' : 'Customer Portal'} · Choose sign-in
            method
          </p>

          {/* Customer / Worker role toggle */}
          <div className="grid grid-cols-2 gap-1.5 bg-parchment p-1 rounded-md mb-4">
            <button
              type="button"
              onClick={() => setRole('customer')}
              className={`py-2 rounded-sm text-xs font-bold transition-all ${
                role === 'customer' ? 'bg-gold text-white shadow-sm' : 'text-mid'
              }`}
            >
              🏠 Customer
            </button>
            <button
              type="button"
              onClick={() => setRole('worker')}
              className={`py-2 rounded-sm text-xs font-bold transition-all ${
                role === 'worker' ? 'bg-sage text-white shadow-sm' : 'text-mid'
              }`}
            >
              🔧 Worker Partner
            </button>
          </div>

          {/* Phone OTP vs Email Auth tabs */}
          <div className="flex border-b border-border mb-5 text-xs font-bold">
            <button
              type="button"
              onClick={() => setAuthTab('phone')}
              className={`flex-1 pb-2.5 border-b-2 transition-colors ${
                authTab === 'phone' ? 'border-gold text-walnut' : 'border-transparent text-muted'
              }`}
            >
              📱 Phone OTP
            </button>
            <button
              type="button"
              onClick={() => setAuthTab('email')}
              className={`flex-1 pb-2.5 border-b-2 transition-colors ${
                authTab === 'email' ? 'border-gold text-walnut' : 'border-transparent text-muted'
              }`}
            >
              ✉️ Email &amp; Password
            </button>
          </div>

          {authTab === 'phone' ? (
            !phoneOtpEnabled ? (
              <div className="p-4 rounded-lg border border-border bg-parchment/70 text-xs text-mid space-y-2">
                <div className="font-bold text-walnut">Phone OTP is currently unavailable</div>
                <p>
                  SMS verification is not configured on this environment. Please sign in using{' '}
                  <button
                    type="button"
                    onClick={() => setAuthTab('email')}
                    className="text-gold font-bold underline"
                  >
                    Email &amp; Password
                  </button>{' '}
                  or Google below.
                </p>
              </div>
            ) : (
            <form onSubmit={handleSendOtp} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1.5">
                  Phone Number
                </label>
                <div className="flex gap-2.5">
                  <div className="bg-white border border-border rounded-md px-3.5 py-3 text-sm font-semibold text-charcoal shrink-0">
                    🇮🇳 +91
                  </div>
                  <input
                    type="tel"
                    maxLength={10}
                    required
                    className="gc-input"
                    placeholder="98765 43210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting || googleLoading}
                className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{submitting ? 'Sending OTP...' : 'Send OTP'}</span>
              </button>
            </form>
            )
          ) : (
            <form onSubmit={handleEmailSubmit} className="space-y-3.5">
              {emailMode === 'register' && (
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
              )}

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                  Email Address *
                </label>
                <input
                  type="email"
                  required
                  className="gc-input"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>

              {emailMode === 'register' && (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                    Mobile Number {role === 'worker' ? '*' : '(required before booking)'}
                  </label>
                  <input
                    type="tel"
                    maxLength={10}
                    required={role === 'worker'}
                    className="gc-input"
                    placeholder="9876543210"
                    value={emailPhone}
                    onChange={(e) => setEmailPhone(e.target.value.replace(/\D/g, ''))}
                  />
                </div>
              )}

              {emailMode === 'register' && role === 'worker' && (
                <>
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                      Primary Profession *
                    </label>
                    <select
                      className="gc-input"
                      value={serviceSlug}
                      onChange={(e) => setServiceSlug(e.target.value)}
                    >
                      {PROFESSION_OPTIONS.map((opt) => (
                        <option key={opt.slug} value={opt.slug}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {serviceSlug === 'other' && (
                    <input
                      required
                      className="gc-input"
                      placeholder="Specify custom profession *"
                      value={customProfession}
                      onChange={(e) => setCustomProfession(e.target.value)}
                    />
                  )}
                  <input
                    className="gc-input"
                    placeholder="City / Area (e.g. Anna Nagar, Chennai)"
                    value={cityArea}
                    onChange={(e) => setCityArea(e.target.value)}
                  />
                </>
              )}

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                  Password *
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  className="gc-input"
                  placeholder="Minimum 6 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              <button
                type="submit"
                disabled={submitting || googleLoading}
                className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {submitting
                    ? emailMode === 'login'
                      ? 'Signing in...'
                      : 'Creating account...'
                    : emailMode === 'login'
                    ? `Sign In as ${role === 'worker' ? 'Worker' : 'Customer'}`
                    : `Register as ${role === 'worker' ? 'Worker' : 'Customer'}`}
                </span>
              </button>

              <div className="text-center text-xs text-mid">
                {emailMode === 'login' ? (
                  <>
                    New user?{' '}
                    <button
                      type="button"
                      onClick={() => setEmailMode('register')}
                      className="text-gold font-bold hover:underline"
                    >
                      Create an account
                    </button>
                  </>
                ) : (
                  <>
                    Already registered?{' '}
                    <button
                      type="button"
                      onClick={() => setEmailMode('login')}
                      className="text-gold font-bold hover:underline"
                    >
                      Sign in
                    </button>
                  </>
                )}
              </div>
            </form>
          )}

          <div className="flex items-center gap-3 my-5 text-xs text-muted">
            <span className="flex-1 h-px bg-border" />
            <span>or continue with</span>
            <span className="flex-1 h-px bg-border" />
          </div>

          <button
            type="button"
            disabled={googleLoading || submitting}
            onClick={handleGoogle}
            className="w-full py-3 rounded-[16px] border border-border bg-white hover:border-gold active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-sm font-bold text-charcoal flex items-center justify-center gap-2.5 transition-all"
          >
            {googleLoading ? (
              <Loader2 className="w-4 h-4 animate-spin text-gold" />
            ) : (
              <span className="text-base font-black text-[#4285F4]">G</span>
            )}
            <span>{googleLoading ? 'Connecting to Google...' : 'Continue with Google'}</span>
          </button>
          {!isSupabaseConfigured && (
            <p className="text-[11px] text-muted text-center mt-2">
              Google OAuth activates once Supabase credentials are added to <code>.env</code>.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
