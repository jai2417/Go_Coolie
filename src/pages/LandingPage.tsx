import React, { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import type { CustomerProfile, WorkerProfile } from '../types';

export const LandingPage: React.FC = () => {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const initialStep = params.get('step') === 'role' ? 'role' : 'splash';
  const initialIntent = params.get('intent') === 'register' ? 'register' : 'login';

  const [step, setStep] = useState<'splash' | 'role'>(initialStep);
  const [intent, setIntent] = useState<'register' | 'login'>(initialIntent);

  if (!loading && session) {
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

  function openRoleSelect(selectedIntent: 'register' | 'login') {
    setIntent(selectedIntent);
    setStep('role');
  }

  function handleSelectRole(selectedRole: 'customer' | 'worker') {
    const modeQuery = intent === 'register' ? '?mode=register' : '';
    navigate(`/login/${selectedRole}${modeQuery}`);
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-cream via-parchment to-[#EDE4D5] flex flex-col justify-between p-5 sm:p-8">
      <header className="max-w-4xl w-full mx-auto flex items-center justify-between">
        {step === 'role' ? (
          <button
            type="button"
            onClick={() => setStep('splash')}
            className="w-10 h-10 rounded-md bg-gold-light text-walnut flex items-center justify-center hover:bg-gold-medium transition-colors"
            aria-label="Back to splash"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        ) : (
          <div className="text-xs font-bold text-walnut tracking-wide">GO COOLIE</div>
        )}
        <Link
          to="/admin/login"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-mid hover:text-walnut px-3 py-1.5 rounded-full border border-border bg-white/80"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-gold" />
          Admin Portal
        </Link>
      </header>

      {step === 'splash' ? (
        <main className="max-w-md w-full mx-auto my-auto text-center animate-fade-up py-8">
          <div className="w-[100px] h-[100px] rounded-[28px] bg-gold text-white flex items-center justify-center mx-auto mb-6 text-5xl shadow-[0_20px_60px_rgba(200,135,42,0.42),0_0_0_8px_rgba(200,135,42,0.10),0_0_0_16px_rgba(200,135,42,0.05)] gc-logo-float">
            🔧
          </div>
          <h1 className="font-display text-4xl sm:text-[42px] text-walnut leading-tight">
            Go Coolie
          </h1>
          <p className="text-sm text-mid mt-2 tracking-wide">Work done. Done right.</p>
          <p className="text-xs text-muted mt-1.5 mb-12">Trusted home services across India</p>

          <div className="space-y-3">
            <button
              type="button"
              onClick={() => openRoleSelect('register')}
              className="gc-btn-gold w-full py-4 text-[15px]"
            >
              Get Started
            </button>
            <button
              type="button"
              onClick={() => openRoleSelect('login')}
              className="w-full py-4 rounded-[18px] border-2 border-gold text-gold font-bold text-[15px] hover:bg-gold-light transition-colors"
            >
              I already have an account
            </button>
          </div>
        </main>
      ) : (
        <main className="max-w-lg w-full mx-auto my-auto py-8 animate-fade-up">
          <h1 className="font-display text-3xl text-walnut text-center mb-1.5 leading-tight">
            {intent === 'login' ? (
              <>
                Welcome back to
                <br />
                Go Coolie
              </>
            ) : (
              <>
                How can
                <br />
                Go Coolie help?
              </>
            )}
          </h1>
          <p className="text-xs text-mid text-center mb-8">
            {intent === 'login'
              ? 'Choose your account type to sign in'
              : 'Choose your role to get started'}
          </p>

          <div className="space-y-3.5">
            <button
              type="button"
              onClick={() => handleSelectRole('customer')}
              className="w-full text-left bg-white border-2 border-gold hover:bg-gold-light rounded-[22px] p-6 flex items-center gap-4 transition-all shadow-card"
            >
              <div className="w-16 h-16 rounded-[18px] bg-gold-light flex items-center justify-center text-3xl shrink-0">
                🏠
              </div>
              <div className="flex-1">
                <div className="text-[17px] font-bold text-charcoal mb-1">
                  {intent === 'login' ? 'Customer Account' : 'I need a service'}
                </div>
                <div className="text-xs text-mid leading-relaxed">
                  {intent === 'login'
                    ? 'Sign in as a customer to book & track home services'
                    : 'Book trusted workers for AC repair, cleaning, plumbing & more'}
                </div>
              </div>
              <span className="text-2xl text-gold">›</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectRole('worker')}
              className="w-full text-left bg-white border-2 border-sage hover:bg-sage-light rounded-[22px] p-6 flex items-center gap-4 transition-all shadow-card"
            >
              <div className="w-16 h-16 rounded-[18px] bg-sage-light flex items-center justify-center text-3xl shrink-0">
                🔧
              </div>
              <div className="flex-1">
                <div className="text-[17px] font-bold text-charcoal mb-1">
                  {intent === 'login' ? 'Worker / Partner Account' : 'I provide a service'}
                </div>
                <div className="text-xs text-mid leading-relaxed">
                  {intent === 'login'
                    ? 'Sign in as a worker partner to manage jobs & earnings'
                    : 'Register as a verified worker, get job requests & earn money'}
                </div>
              </div>
              <span className="text-2xl text-sage">›</span>
            </button>
          </div>
        </main>
      )}

      <footer className="text-center text-[11px] text-muted">
        Go Coolie · Hyperlocal Home Services Marketplace
      </footer>
    </div>
  );
};
