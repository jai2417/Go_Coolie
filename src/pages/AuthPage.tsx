import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, FlaskConical, KeyRound, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useAuth, type OtpPurpose } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  isValidIndianMobile,
  isValidOtpCode,
  normalizeIndianPhoneDigits,
} from '../lib/phone';
import { ApiError, apiRequest } from '../services/api';
import { AuthLoadingOverlay } from '../components/AuthLoadingOverlay';
import { PasswordInput } from '../components/PasswordInput';
import { OtpVerificationCard } from '../components/OtpVerificationCard';
import { PhoneEmailButton, type PhoneEmailStatus } from '../components/PhoneEmailButton';
import type { CustomerProfile, WorkerProfile } from '../types';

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

interface AuthPageProps {
  fixedRole?: 'customer' | 'worker';
}

export const AuthPage: React.FC<AuthPageProps> = ({ fixedRole }) => {
  const [params] = useSearchParams();
  const role: 'customer' | 'worker' =
    fixedRole || (params.get('role') === 'worker' ? 'worker' : 'customer');
  const initialMode = params.get('mode') === 'register' ? 'register' : 'login';

  const {
    session,
    loading: authLoading,
    otpConfig,
    phoneEmail,
    loginWithEmail,
    requestOtp,
    completeVerifiedRegistration,
    loginWithPhoneOtp,
    loginWithPhoneEmail,
    registerWithPhoneEmail,
    loginWithGoogle,
    sendPasswordResetEmail,
    resetPasswordWithPhoneOtp,
  } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [authTab, setAuthTab] = useState<'phone' | 'email'>(() =>
    initialMode === 'register' ? 'phone' : 'email'
  );
  const [emailModeOverride, setEmailModeOverride] = useState<'login' | 'register' | null>(null);
  const emailMode = emailModeOverride ?? initialMode;
  const setEmailMode = setEmailModeOverride;
  const [forgotMode, setForgotMode] = useState(false);
  const [forgotChannel, setForgotChannel] = useState<'email' | 'mobile'>('email');

  // Mandatory OTP stage (shared by Phone OTP login/register and Email+Mobile register)
  const [otpFlowMode, setOtpFlowMode] = useState<'phone_auth' | 'email_register' | null>(null);
  const [phone, setPhone] = useState('');
  const otpLength = otpConfig.otpLength;
  const usePhoneEmail = Boolean(phoneEmail.enabled && phoneEmail.clientId);
  const phoneOtpEnabled = usePhoneEmail || otpConfig.enabled;
  const [peStatus, setPeStatus] = useState<PhoneEmailStatus>('not_verified');
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [resendAfter, setResendAfter] = useState(otpConfig.resendCooldownSeconds);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpSuccess, setOtpSuccess] = useState<string | null>(null);
  const [resendingOtp, setResendingOtp] = useState(false);

  // Registration & login form state
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [emailPhone, setEmailPhone] = useState('');
  const [password, setPassword] = useState('');
  const [cityArea, setCityArea] = useState('');
  const [serviceSlug, setServiceSlug] = useState('ac');
  const [customProfession, setCustomProfession] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  // Forgot password fields
  const [resetEmail, setResetEmail] = useState('');
  const [resetEmailSent, setResetEmailSent] = useState(false);
  const [resetPhone, setResetPhone] = useState('');
  const [resetOtpSent, setResetOtpSent] = useState(false);
  const [resetOtp, setResetOtp] = useState('');
  const [resetDevOtp, setResetDevOtp] = useState<string | null>(null);
  const [resetOtpSeconds, setResetOtpSeconds] = useState(0);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  const isOAuthCallback =
    typeof window !== 'undefined' &&
    (window.location.hash.includes('access_token=') ||
      window.location.search.includes('code='));

  useEffect(() => {
    if (!resetOtpSent || resetOtpSeconds <= 0) return;
    const t = setInterval(() => setResetOtpSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [resetOtpSent, resetOtpSeconds]);

  if (session) {
    if (session.role === 'admin') return <Navigate to="/admin/dashboard" replace />;
    const prof = session.user as CustomerProfile | WorkerProfile;
    if (!prof?.mobile_verified || !prof?.phone) {
      return <Navigate to="/verify-mobile" replace />;
    }
    if (session.role === 'worker') {
      const w = prof as WorkerProfile;
      return <Navigate to={w.city_area?.trim() ? '/worker/dashboard' : '/worker/onboarding'} replace />;
    }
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

  function navigateAfterVerifiedAuth(user: CustomerProfile | WorkerProfile) {
    if (role === 'worker') {
      const w = user as WorkerProfile;
      navigate(w.city_area?.trim() ? '/worker/dashboard' : '/worker/onboarding', { replace: true });
    } else {
      navigate('/customer/home', { replace: true });
    }
  }

  /** Which OTP purpose the current screen needs */
  function activeOtpPurpose(): OtpPurpose {
    if (otpFlowMode === 'email_register') return 'register';
    return emailMode === 'register' ? 'register' : 'login';
  }

  async function sendOtpFor(purpose: OtpPurpose, cleanPhone: string, withEmail?: string) {
    const sent = await requestOtp({ purpose, role, phone: cleanPhone, email: withEmail });
    setDevOtp(sent.devOtp);
    setResendAfter(sent.resendAfterSeconds);
    toast(
      sent.devOtp ? `Dev mode: your OTP is ${sent.devOtp}` : `OTP sent by SMS to +91 ${cleanPhone}`,
      'success'
    );
  }

  async function handleSendPhoneTabOtp(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (submitting || resendingOtp) return;

    setFormError(null);
    setOtpError(null);
    setOtpSuccess(null);

    const cleanPhone = normalizeIndianPhoneDigits(phone);
    if (!isValidIndianMobile(cleanPhone)) {
      const msg = 'Please enter a valid 10-digit Indian mobile number starting with 6-9.';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }
    if (emailMode === 'register' && !fullName.trim()) {
      const msg = 'Please enter your full name before requesting OTP.';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }
    if (emailMode === 'register' && role === 'worker' && serviceSlug === 'other' && !customProfession.trim()) {
      const msg = 'Please specify your custom profession.';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }

    setSubmitting(true);
    try {
      await sendOtpFor(emailMode === 'register' ? 'register' : 'login', cleanPhone);
      setOtpFlowMode('phone_auth');
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      const msg = err instanceof Error ? err.message : 'Unable to send OTP right now.';
      if (code === 'ACCOUNT_NOT_FOUND' && emailMode === 'login') {
        // New number: switch straight to sign-up with the number kept
        setEmailMode('register');
        const hint = 'No account uses this number yet — enter your name to create one.';
        setFormError(hint);
        toast(hint, 'info');
        return;
      }
      if (code === 'PHONE_ALREADY_IN_USE' && emailMode === 'register') {
        setEmailMode('login');
        const hint = 'This number already has an account — sign in with OTP instead.';
        setFormError(hint);
        toast(hint, 'info');
        return;
      }
      setFormError(msg);
      setOtpError(msg);
      toast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setOtpError(null);
    setOtpSuccess(null);

    if (emailMode === 'login') {
      setSubmitting(true);
      try {
        await loginWithEmail(role, email.trim(), password);
        toast('Welcome back to Go Coolie!', 'success');
        // Note: <RequireRole> or session effect handles verified vs unverified /verify-mobile redirect
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Authentication failed';
        setFormError(msg);
        toast(msg, 'error');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // REGISTRATION WITH MOBILE NUMBER: the account is created only after the mobile OTP is verified
    if (!fullName.trim()) {
      const msg = 'Full name is required.';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      const msg = 'Please enter a valid email address.';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }
    if (!usePhoneEmail) {
      const cleanPhone = normalizeIndianPhoneDigits(emailPhone);
      if (!isValidIndianMobile(cleanPhone)) {
        const msg = 'Please enter a valid 10-digit Indian mobile number (+91) to receive OTP.';
        setFormError(msg);
        toast(msg, 'error');
        return;
      }
    }
    if (password.length < 6) {
      const msg = 'Password must be at least 6 characters.';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }
    if (role === 'worker' && serviceSlug === 'other' && !customProfession.trim()) {
      const msg = 'Please specify your custom profession.';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }

    setSubmitting(true);
    try {
      if (usePhoneEmail) {
        await apiRequest('/auth/check-registration', {
          method: 'POST',
          body: JSON.stringify({ role, email: email.trim().toLowerCase() }),
        });
        setPeStatus('not_verified');
        setOtpFlowMode('email_register');
      } else {
        const cleanPhone = normalizeIndianPhoneDigits(emailPhone);
        // The API checks that the email & number are free before spending an SMS
        await sendOtpFor('register', cleanPhone, email.trim());
        setPhone(cleanPhone);
        setOtpFlowMode('email_register');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to continue registration.';
      setFormError(msg);
      toast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOtpVerifySubmit(otpCode: string) {
    if (submitting) return;
    setOtpError(null);
    setOtpSuccess(null);
    setSubmitting(true);

    const workerFields =
      role === 'worker'
        ? {
            city_area: cityArea.trim(),
            primary_service_slug: serviceSlug,
            custom_profession: serviceSlug === 'other' ? customProfession.trim() : undefined,
          }
        : {};

    try {
      if (otpFlowMode === 'email_register') {
        // Email + password + verified mobile
        const created = await completeVerifiedRegistration({
          role,
          full_name: fullName.trim(),
          email: email.trim(),
          password,
          phone: normalizeIndianPhoneDigits(emailPhone || phone),
          otp: otpCode,
          ...workerFields,
        });
        setOtpSuccess('Mobile verified and account saved!');
        toast('Mobile verified! Welcome to Go Coolie.', 'success');
        navigateAfterVerifiedAuth(created.user as CustomerProfile | WorkerProfile);
        return;
      }

      const cleanPhone = normalizeIndianPhoneDigits(phone);
      if (emailMode === 'register') {
        // Phone-only sign-up: the verified mobile number is the login
        const created = await completeVerifiedRegistration({
          role,
          full_name: fullName.trim(),
          phone: cleanPhone,
          otp: otpCode,
          ...workerFields,
        });
        setOtpSuccess('Mobile verified and account created!');
        toast('Mobile verified! Welcome to Go Coolie.', 'success');
        navigateAfterVerifiedAuth(created.user as CustomerProfile | WorkerProfile);
        return;
      }

      const signedIn = await loginWithPhoneOtp(role, cleanPhone, otpCode);
      setOtpSuccess('Mobile verified!');
      toast('Welcome back to Go Coolie!', 'success');
      navigateAfterVerifiedAuth(signedIn.user as CustomerProfile | WorkerProfile);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OTP verification failed';
      setOtpError(msg);
      toast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendActiveOtp() {
    if (submitting || resendingOtp) return;
    setOtpError(null);
    setResendingOtp(true);
    try {
      const targetPhone = normalizeIndianPhoneDigits(
        otpFlowMode === 'email_register' ? emailPhone || phone : phone
      );
      await sendOtpFor(activeOtpPurpose(), targetPhone);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to resend OTP';
      setOtpError(msg);
      toast(msg, 'error');
    } finally {
      setResendingOtp(false);
    }
  }

  async function handleForgotEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!resetEmail.trim() || submitting) return;
    setSubmitting(true);
    try {
      await sendPasswordResetEmail(role, resetEmail.trim());
      setResetEmailSent(true);
      toast('Password reset link sent to your email!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to send reset link', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSendResetPhoneOtp() {
    if (submitting || resetOtpSeconds > 0) return;
    const cleanPhone = normalizeIndianPhoneDigits(resetPhone);
    if (!isValidIndianMobile(cleanPhone)) {
      toast('Please enter a valid 10-digit mobile number', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const sent = await requestOtp({ purpose: 'reset_password', role, phone: cleanPhone });
      setResetOtp('');
      setResetDevOtp(sent.devOtp);
      setResetOtpSent(true);
      setResetOtpSeconds(sent.resendAfterSeconds);
      toast(
        sent.devOtp ? `Dev mode: your OTP is ${sent.devOtp}` : `OTP sent by SMS to +91 ${cleanPhone}`,
        'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to send OTP', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotMobileReset(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const cleanPhone = normalizeIndianPhoneDigits(resetPhone);
    if (!isValidIndianMobile(cleanPhone)) {
      toast('Please enter a valid 10-digit mobile number', 'error');
      return;
    }
    if (!resetOtpSent) {
      await handleSendResetPhoneOtp();
      return;
    }
    if (!isValidOtpCode(resetOtp, otpLength)) {
      toast(`Please enter the ${otpLength}-digit OTP`, 'error');
      return;
    }
    if (resetNewPassword.length < 6) {
      toast('New password must be at least 6 characters', 'error');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      toast('New password and confirm password do not match', 'error');
      return;
    }

    setSubmitting(true);
    try {
      await resetPasswordWithPhoneOtp(role, cleanPhone, resetOtp, resetNewPassword);
      toast('Password updated! You can now sign in with your new password.', 'success');
      setForgotMode(false);
      setResetPhone('');
      setResetOtp('');
      setResetDevOtp(null);
      setResetOtpSent(false);
      setResetNewPassword('');
      setResetConfirmPassword('');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Password reset failed', 'error');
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

  if (otpFlowMode) {
    if (otpFlowMode === 'email_register' && usePhoneEmail) {
      const workerFields =
        role === 'worker'
          ? {
              city_area: cityArea.trim() || undefined,
              primary_service_slug: serviceSlug,
              custom_profession: serviceSlug === 'other' ? customProfession.trim() : undefined,
            }
          : {};
      return (
        <div className="min-h-screen bg-parchment flex flex-col justify-center p-5">
          <div className="max-w-md w-full mx-auto">
            <div className="gc-card p-6 sm:p-8 animate-fade-up space-y-5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setOtpFlowMode(null);
                    setOtpError(null);
                    setOtpSuccess(null);
                    setPeStatus('not_verified');
                  }}
                  disabled={peStatus === 'in_progress'}
                  className="w-9 h-9 rounded-md bg-gold-light text-walnut flex items-center justify-center hover:bg-gold-medium transition-colors disabled:opacity-50"
                  aria-label="Go back"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-3 py-1 rounded-full bg-gold-light text-walnut border border-gold-medium">
                  <ShieldCheck className="w-3.5 h-3.5 text-gold" />
                  Phone.Email Mobile OTP
                </span>
              </div>

              <div className="text-center space-y-1.5">
                <div className="w-14 h-14 rounded-2xl bg-gold-light text-walnut flex items-center justify-center mx-auto text-2xl shadow-sm">
                  📱
                </div>
                <h2 className="font-display text-2xl text-walnut">
                  Verify Mobile to Complete Signup
                </h2>
                <p className="text-xs text-mid">
                  Your {role === 'worker' ? 'worker partner' : 'customer'} account is created only
                  after your mobile number is verified via Phone.Email OTP.
                </p>
                <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-parchment border border-border text-xs font-bold text-charcoal">
                  <span>✉️ {email.trim()}</span>
                </div>
              </div>

              {peStatus === 'in_progress' && (
                <div
                  role="status"
                  className="p-3 rounded-[12px] bg-gold-light border border-gold-medium text-walnut text-xs font-semibold flex items-center gap-2"
                >
                  <Loader2 className="w-4 h-4 animate-spin text-gold shrink-0" />
                  <span>Verifying mobile number and creating your account...</span>
                </div>
              )}

              {otpError && (
                <div
                  role="alert"
                  className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2"
                >
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{otpError}</span>
                </div>
              )}

              {otpSuccess && (
                <div className="p-3 rounded-[12px] bg-sage-light border border-sage text-sage-d text-xs font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{otpSuccess}</span>
                </div>
              )}

              <PhoneEmailButton
                clientId={phoneEmail.clientId}
                mode="login"
                variant="button"
                fullWidth
                buttonLabel={
                  peStatus === 'failed'
                    ? 'Retry Mobile Verification'
                    : 'Verify Mobile & Create Account'
                }
                buttonClassName="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
                onStatusChange={(nextStatus) => {
                  setPeStatus(nextStatus);
                  if (nextStatus === 'in_progress') {
                    setOtpError(null);
                    setOtpSuccess(null);
                  }
                }}
                onErrorMessage={(msg) => setOtpError(msg)}
                onAuthUrl={async (userJsonUrl) => {
                  const created = await registerWithPhoneEmail({
                    role,
                    userJsonUrl,
                    full_name: fullName.trim(),
                    email: email.trim(),
                    password,
                    ...workerFields,
                  });
                  setOtpSuccess('Mobile verified and account created!');
                  toast('Mobile verified! Welcome to Go Coolie.', 'success');
                  navigateAfterVerifiedAuth(created.user as CustomerProfile | WorkerProfile);
                }}
              />
            </div>
          </div>
        </div>
      );
    }

    const activeDigits = normalizeIndianPhoneDigits(
      otpFlowMode === 'email_register' ? emailPhone || phone : phone
    );
    return (
      <div className="min-h-screen bg-parchment flex flex-col justify-center p-5">
        <div className="max-w-md w-full mx-auto">
          <OtpVerificationCard
            phoneDigits={activeDigits}
            title={
              otpFlowMode === 'email_register'
                ? 'Verify Mobile to Complete Signup'
                : 'Verify your mobile number'
            }
            subtitle={
              otpFlowMode === 'email_register' || emailMode === 'register'
                ? `Your ${role === 'worker' ? 'worker partner' : 'customer'} account is created only after the OTP is confirmed`
                : `Enter the verification code sent to sign in as ${role === 'worker' ? 'Worker Partner' : 'Customer'}`
            }
            otpLength={otpLength}
            cooldownSeconds={resendAfter}
            submitting={submitting}
            resending={resendingOtp}
            errorMessage={otpError}
            successMessage={otpSuccess}
            providerLabel={otpConfig.label}
            devOtp={devOtp}
            submitLabel={
              otpFlowMode === 'email_register' || emailMode === 'register'
                ? 'Verify OTP & Create Account'
                : 'Verify OTP & Sign In'
            }
            onVerify={handleOtpVerifySubmit}
            onResend={handleResendActiveOtp}
            onEditPhone={() => {
              setOtpFlowMode(null);
              setOtpError(null);
              setOtpSuccess(null);
              setDevOtp(null);
            }}
          />
        </div>
      </div>
    );
  }

  if (forgotMode) {
    return (
      <div className="min-h-screen bg-parchment flex flex-col justify-center p-4 sm:p-6">
        <div className="max-w-md w-full mx-auto gc-card p-6 sm:p-8 animate-fade-up">
          <button
            type="button"
            onClick={() => {
              setForgotMode(false);
              setResetEmailSent(false);
              setResetOtpSent(false);
              setResetOtp('');
              setResetDevOtp(null);
            }}
            className="w-9 h-9 rounded-md bg-gold-light text-walnut inline-flex items-center justify-center mb-5"
            aria-label="Back to sign in"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-md bg-gold-light text-walnut flex items-center justify-center">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-2xl text-walnut leading-none">Reset Password</h1>
              <p className="text-xs text-mid mt-1">
                {role === 'worker' ? 'Worker / Partner Account' : 'Customer Account'}
              </p>
            </div>
          </div>

          <div className="flex border-b border-border mb-5 text-xs font-bold">
            <button
              type="button"
              onClick={() => setForgotChannel('email')}
              className={`flex-1 pb-2.5 border-b-2 transition-colors ${
                forgotChannel === 'email'
                  ? 'border-gold text-walnut'
                  : 'border-transparent text-muted'
              }`}
            >
              ✉️ Email Link
            </button>
            <button
              type="button"
              onClick={() => setForgotChannel('mobile')}
              className={`flex-1 pb-2.5 border-b-2 transition-colors ${
                forgotChannel === 'mobile'
                  ? 'border-gold text-walnut'
                  : 'border-transparent text-muted'
              }`}
            >
              📱 Mobile OTP
            </button>
          </div>

          {forgotChannel === 'email' ? (
            resetEmailSent ? (
              <div className="p-4 rounded-lg bg-sage-light border border-sage text-xs text-sage-d space-y-2">
                <div className="font-bold">Reset email sent!</div>
                <p>
                  Check your inbox for <strong>{resetEmail}</strong> and follow the link to set a new
                  password.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setForgotMode(false);
                    setResetEmailSent(false);
                  }}
                  className="text-walnut font-bold underline"
                >
                  Return to sign in
                </button>
              </div>
            ) : (
              <form onSubmit={handleForgotEmailSubmit} className="space-y-4">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                    Registered Email Address *
                  </label>
                  <input
                    type="email"
                    required
                    className="gc-input"
                    placeholder="you@example.com"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2"
                >
                  {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{submitting ? 'Sending Reset Link...' : 'Send Password Reset Email'}</span>
                </button>
              </form>
            )
          ) : (
            <form onSubmit={handleForgotMobileReset} className="space-y-3.5">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                  Registered Mobile Number *
                </label>
                <div className="flex gap-2">
                  <div className="bg-white border border-border rounded-md px-3 py-3 text-xs font-bold text-charcoal shrink-0">
                    🇮🇳 +91
                  </div>
                  <input
                    type="tel"
                    maxLength={10}
                    required
                    readOnly={resetOtpSent}
                    className={`gc-input ${resetOtpSent ? 'bg-parchment/70 cursor-not-allowed' : ''}`}
                    placeholder="9876543210"
                    value={resetPhone}
                    onChange={(e) => setResetPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  />
                </div>
              </div>

              {resetOtpSent && (
                <>
                  {resetDevOtp && (
                    <div
                      role="status"
                      className="p-3 rounded-[12px] border border-dashed border-gold bg-gold-light/60 text-xs text-walnut flex items-center gap-2"
                    >
                      <FlaskConical className="w-4 h-4 shrink-0 text-gold" />
                      <span>
                        Development mode — no SMS was sent. Your code is{' '}
                        <span className="font-mono-num font-bold tracking-[0.25em]">{resetDevOtp}</span>
                      </span>
                    </div>
                  )}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-mid">
                        {otpLength}-Digit SMS OTP *
                      </label>
                      <button
                        type="button"
                        disabled={resetOtpSeconds > 0 || submitting}
                        onClick={handleSendResetPhoneOtp}
                        className="text-[11px] font-bold text-gold hover:underline disabled:opacity-50"
                      >
                        {resetOtpSeconds > 0 ? `Resend in ${resetOtpSeconds}s` : 'Resend OTP'}
                      </button>
                    </div>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={8}
                      required
                      className="gc-input font-mono-num tracking-[0.35em] text-center"
                      placeholder="Enter OTP"
                      value={resetOtp}
                      onChange={(e) => setResetOtp(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                      New Password *
                    </label>
                    <PasswordInput
                      required
                      minLength={6}
                      autoComplete="new-password"
                      placeholder="Minimum 6 characters"
                      value={resetNewPassword}
                      onChange={(e) => setResetNewPassword(e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                      Confirm New Password *
                    </label>
                    <PasswordInput
                      required
                      minLength={6}
                      autoComplete="new-password"
                      placeholder="Re-enter new password"
                      value={resetConfirmPassword}
                      onChange={(e) => setResetConfirmPassword(e.target.value)}
                    />
                  </div>
                </>
              )}

              {!otpConfig.enabled && (
                <p className="text-[11px] text-mid">
                  SMS OTP password reset is not configured on this server. Please use the{' '}
                  <strong>Email Link</strong> tab above to reset your password.
                </p>
              )}

              <button
                type="submit"
                disabled={submitting || !otpConfig.enabled}
                className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {submitting
                    ? resetOtpSent
                      ? 'Verifying OTP...'
                      : 'Sending OTP...'
                    : resetOtpSent
                    ? 'Verify OTP & Reset Password'
                    : 'Send Verification OTP'}
                </span>
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-parchment flex flex-col justify-center p-4 sm:p-6">
      <div className="max-w-md w-full mx-auto">
        <div className="gc-card p-6 sm:p-8 animate-fade-up">
          <div className="flex items-center justify-between mb-5">
            <Link
              to={`/?step=role&intent=${emailMode}`}
              className="w-9 h-9 rounded-md bg-gold-light text-walnut inline-flex items-center justify-center"
              aria-label="Back to role selection"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <span
              className={`text-[11px] font-bold px-3 py-1 rounded-full ${
                role === 'worker'
                  ? 'bg-sage-light text-sage-d border border-sage'
                  : 'bg-gold-light text-walnut border border-gold-medium'
              }`}
            >
              {role === 'worker' ? '🔧 Worker Partner Portal' : '🏠 Customer Portal'}
            </span>
          </div>

          <h1 className="font-display text-3xl text-walnut mb-1">
            {emailMode === 'register'
              ? role === 'worker'
                ? 'Join as Worker'
                : 'Create account'
              : 'Welcome back'}
          </h1>
          <p className="text-xs text-mid mb-6">
            {role === 'worker'
              ? 'Manage service requests, quotes & earnings'
              : 'Book trusted household services near you'}
          </p>

          {/* Phone OTP vs Email Auth tabs */}
          <div className="flex border-b border-border mb-5 text-xs font-bold">
            <button
              type="button"
              onClick={() => {
                setAuthTab('phone');
                setFormError(null);
              }}
              className={`flex-1 pb-2.5 border-b-2 transition-colors ${
                authTab === 'phone' ? 'border-gold text-walnut' : 'border-transparent text-muted'
              }`}
            >
              📱 Phone OTP
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthTab('email');
                setFormError(null);
              }}
              className={`flex-1 pb-2.5 border-b-2 transition-colors ${
                authTab === 'email' ? 'border-gold text-walnut' : 'border-transparent text-muted'
              }`}
            >
              ✉️ Email &amp; Password
            </button>
          </div>

          {authTab === 'phone' ? (
            !phoneEmail.loaded && !otpConfig.loaded ? (
              <div className="p-4 rounded-lg border border-border bg-parchment text-xs text-mid flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Connecting to Go Coolie...
              </div>
            ) : !phoneOtpEnabled ? (
              <div className="p-4 rounded-lg border border-terra/30 bg-terra-light text-xs text-terra space-y-2">
                <div className="font-bold">Mobile OTP is currently unavailable</div>
                <p>
                  SMS verification is not configured on this server yet, and every new account must
                  verify a mobile number. Please try again later.
                </p>
                {import.meta.env.DEV && (
                  <p className="text-[11px] text-mid">
                    Developer: set <code>VITE_PHONE_EMAIL_CLIENT_ID</code> or{' '}
                    <code>ALLOW_DEV_OTP=true</code> in <code>.env</code>, then restart the API.
                  </p>
                )}
              </div>
            ) : usePhoneEmail ? (
              <div className="space-y-4">
                {emailMode === 'register' && !usePhoneEmail && (
                  <>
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
                          setFormError(null);
                          setFullName(e.target.value);
                        }}
                      />
                    </div>
                    {role === 'worker' && (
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
                            onChange={(e) => {
                              setFormError(null);
                              setCustomProfession(e.target.value);
                            }}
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
                  </>
                )}

                {peStatus === 'in_progress' && (
                  <div
                    role="status"
                    className="p-3 rounded-[12px] bg-gold-light border border-gold-medium text-walnut text-xs font-semibold flex items-center gap-2"
                  >
                    <Loader2 className="w-4 h-4 animate-spin text-gold shrink-0" />
                    <span>Verifying your mobile number with Go Coolie...</span>
                  </div>
                )}

                {formError && (
                  <div
                    role="alert"
                    className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2"
                  >
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <PhoneEmailButton
                  clientId={phoneEmail.clientId}
                  mode="login"
                  variant="button"
                  fullWidth
                  disabled={
                    googleLoading ||
                    (emailMode === 'register' &&
                      (!fullName.trim() ||
                        (role === 'worker' && serviceSlug === 'other' && !customProfession.trim())))
                  }
                  buttonLabel={
                    peStatus === 'failed'
                      ? 'Retry Mobile OTP Verification'
                      : emailMode === 'register'
                      ? 'Verify Mobile & Create Account'
                      : `Sign In with Mobile OTP`
                  }
                  buttonClassName="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  onStatusChange={(nextStatus) => {
                    setPeStatus(nextStatus);
                    if (nextStatus === 'in_progress') {
                      setFormError(null);
                    }
                  }}
                  onErrorMessage={(msg) => setFormError(msg)}
                  onAuthUrl={async (userJsonUrl) => {
                    const workerFields =
                      role === 'worker' && emailMode === 'register'
                        ? {
                            city_area: cityArea.trim() || undefined,
                            primary_service_slug: serviceSlug,
                            custom_profession:
                              serviceSlug === 'other' ? customProfession.trim() : undefined,
                          }
                        : {};
                    const synced = await loginWithPhoneEmail({
                      role,
                      userJsonUrl,
                      fullName: emailMode === 'register' ? fullName.trim() : undefined,
                      ...workerFields,
                    });
                    toast(
                      synced.isNewUser
                        ? 'Mobile verified! Welcome to Go Coolie.'
                        : 'Welcome back to Go Coolie!',
                      'success'
                    );
                    navigateAfterVerifiedAuth(synced.user as CustomerProfile | WorkerProfile);
                  }}
                />

                {emailMode === 'register' &&
                  (!fullName.trim() ||
                    (role === 'worker' && serviceSlug === 'other' && !customProfession.trim())) && (
                    <p className="text-[11px] text-mid text-center">
                      Complete the required details above to verify your mobile number via Phone.Email.
                    </p>
                  )}

                <div className="text-center text-xs text-mid">
                  {emailMode === 'login' ? (
                    <>
                      New {role === 'worker' ? 'partner' : 'user'}?{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setEmailMode('register');
                          setFormError(null);
                          setPeStatus('not_verified');
                        }}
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
                        onClick={() => {
                          setEmailMode('login');
                          setFormError(null);
                          setPeStatus('not_verified');
                        }}
                        className="text-gold font-bold hover:underline"
                      >
                        Sign in
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <form onSubmit={handleSendPhoneTabOtp} className="space-y-4">
                {emailMode === 'register' && !usePhoneEmail && (
                  <>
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
                    {role === 'worker' && (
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
                  </>
                )}

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1.5">
                    Mobile Number * (10 digits)
                  </label>
                  <div className="flex gap-2.5">
                    <div className="bg-white border border-border rounded-md px-3.5 py-3 text-sm font-semibold text-charcoal shrink-0">
                      🇮🇳 +91
                    </div>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      required
                      className="gc-input"
                      placeholder="9876543210"
                      value={phone}
                      onChange={(e) => {
                        setFormError(null);
                        setPhone(e.target.value.replace(/\D/g, '').slice(0, 10));
                      }}
                    />
                  </div>
                </div>

                {formError && (
                  <div
                    role="alert"
                    className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2"
                  >
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || googleLoading}
                  className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2"
                >
                  {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{submitting ? 'Sending OTP...' : 'Send Verification OTP'}</span>
                </button>

                <div className="text-center text-xs text-mid">
                  {emailMode === 'login' ? (
                    <>
                      New {role === 'worker' ? 'partner' : 'user'}?{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setEmailMode('register');
                          setFormError(null);
                        }}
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
                        onClick={() => {
                          setEmailMode('login');
                          setFormError(null);
                        }}
                        className="text-gold font-bold hover:underline"
                      >
                        Sign in
                      </button>
                    </>
                  )}
                </div>
              </form>
            )
          ) : (
            <form onSubmit={handleEmailSubmit} className="space-y-3.5">
              {emailMode === 'register' && !usePhoneEmail && (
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

              {emailMode === 'register' && !usePhoneEmail && (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                    Mobile Number * (OTP verified before signup completes)
                  </label>
                  <div className="flex gap-2">
                    <div className="bg-white border border-border rounded-md px-3 py-3 text-xs font-bold text-charcoal shrink-0 flex items-center">
                      🇮🇳 +91
                    </div>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      required
                      className="gc-input"
                      placeholder="9876543210"
                      value={emailPhone}
                      onChange={(e) => {
                        setFormError(null);
                        setEmailPhone(e.target.value.replace(/\D/g, '').slice(0, 10));
                      }}
                    />
                  </div>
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
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-mid">
                    Password *
                  </label>
                  {emailMode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setResetEmail(email.trim());
                        setForgotMode(true);
                      }}
                      className="text-[11px] font-bold text-gold hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <PasswordInput
                  required
                  minLength={6}
                  autoComplete={emailMode === 'login' ? 'current-password' : 'new-password'}
                  placeholder="Minimum 6 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              {formError && (
                <div
                  role="alert"
                  className="p-3 rounded-[12px] bg-terra-light border border-terra/30 text-terra text-xs font-semibold flex items-start gap-2"
                >
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}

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
                      : usePhoneEmail
                      ? 'Checking details...'
                      : 'Sending Verification OTP...'
                    : emailMode === 'login'
                    ? `Sign In as ${role === 'worker' ? 'Worker' : 'Customer'}`
                    : `Verify Mobile & Register ${role === 'worker' ? 'Worker' : 'Customer'}`}
                </span>
              </button>

              <div className="text-center text-xs text-mid">
                {emailMode === 'login' ? (
                  <>
                    New {role === 'worker' ? 'partner' : 'user'}?{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setEmailMode('register');
                        setFormError(null);
                      }}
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
                      onClick={() => {
                        setEmailMode('login');
                        setFormError(null);
                      }}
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
