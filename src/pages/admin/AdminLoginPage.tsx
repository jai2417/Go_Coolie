import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { PasswordInput } from '../../components/PasswordInput';

export const AdminLoginPage: React.FC = () => {
  const { session, loginWithEmail } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  if (session?.role === 'admin') {
    return <Navigate to="/admin/dashboard" replace />;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await loginWithEmail('admin', email.trim(), password);
      toast('Admin authenticated', 'success');
      navigate('/admin/dashboard');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Invalid admin credentials', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-charcoal flex flex-col justify-center p-4">
      <div className="max-w-md w-full mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-xs font-semibold text-gold-medium mb-5 hover:underline"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Go Coolie
        </Link>

        <div className="bg-white rounded-xl p-7 shadow-modal">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-11 h-11 rounded-md bg-walnut text-gold-light flex items-center justify-center">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="font-display text-2xl text-walnut leading-none">Admin Portal</h1>
              <p className="text-xs text-mid mt-1">Protected Operations &amp; Verification Console</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                Admin Email
              </label>
              <input
                type="email"
                required
                className="gc-input"
                placeholder="admin@gocoolie.in"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-mid">
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => setShowForgotHelp((v) => !v)}
                  className="text-[11px] font-bold text-gold hover:underline"
                >
                  Forgot password?
                </button>
              </div>
              <PasswordInput
                required
                autoComplete="current-password"
                placeholder="Enter admin password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            {showForgotHelp && (
              <div className="p-3.5 rounded-lg bg-parchment border border-border text-xs text-charcoal space-y-1.5">
                <div className="font-bold text-walnut">Protected Admin Password Reset</div>
                <p className="text-mid leading-relaxed">
                  For security, Admin passwords cannot be reset from a public webpage. To reset
                  via server CLI, run in <code>Go_Coolie/backend</code>:
                </p>
                <pre className="bg-white border border-border rounded p-2 text-[11px] font-mono-num overflow-x-auto">
                  ADMIN_EMAIL=admin@gocoolie.in ADMIN_PASSWORD=NewStrongPassword123 npm run reset:admin
                </pre>
              </div>
            )}

            <button type="submit" disabled={submitting} className="w-full py-3.5 gc-btn-gold text-sm">
              {submitting ? 'Signing in...' : 'Sign In to Admin Console'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
