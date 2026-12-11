import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, KeyRound, Loader2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { PasswordInput } from '../components/PasswordInput';

export const ResetPasswordPage: React.FC = () => {
  const [params] = useSearchParams();
  const role: 'customer' | 'worker' = params.get('role') === 'worker' ? 'worker' : 'customer';

  const { completeSupabasePasswordReset } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < 6) {
      toast('Password must be at least 6 characters', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast('Passwords do not match', 'error');
      return;
    }

    setSubmitting(true);
    try {
      await completeSupabasePasswordReset(role, newPassword);
      toast('Password reset successfully! Please sign in.', 'success');
      navigate(`/login/${role}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to reset password', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-parchment flex flex-col justify-center p-4 sm:p-6">
      <div className="max-w-md w-full mx-auto gc-card p-6 sm:p-8 animate-fade-up">
        <Link
          to={`/login/${role}`}
          className="w-9 h-9 rounded-md bg-gold-light text-walnut inline-flex items-center justify-center mb-5"
          aria-label="Back to login"
        >
          <ArrowLeft className="w-4 h-4" />
        </Link>

        <div className="flex items-center gap-2.5 mb-2">
          <div className="w-10 h-10 rounded-md bg-gold-light text-walnut flex items-center justify-center">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-2xl text-walnut leading-none">Set New Password</h1>
            <p className="text-xs text-mid mt-1">
              {role === 'worker' ? 'Worker / Partner Account' : 'Customer Account'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 mt-5">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
              New Password *
            </label>
            <PasswordInput
              required
              minLength={6}
              autoComplete="new-password"
              placeholder="Minimum 6 characters"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
              Confirm Password *
            </label>
            <PasswordInput
              required
              minLength={6}
              autoComplete="new-password"
              placeholder="Re-enter new password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="gc-btn-gold w-full py-3.5 text-sm inline-flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{submitting ? 'Updating Password...' : 'Reset Password'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
