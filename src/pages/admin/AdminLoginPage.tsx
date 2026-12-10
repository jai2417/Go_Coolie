import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';

export const AdminLoginPage: React.FC = () => {
  const { session, loginWithEmail } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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
              <p className="text-xs text-mid mt-1">Protected Operations & Verification Console</p>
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
              <label className="block text-[11px] font-bold uppercase tracking-wider text-mid mb-1">
                Password
              </label>
              <input
                type="password"
                required
                className="gc-input"
                placeholder="Enter admin password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <button type="submit" disabled={submitting} className="w-full py-3.5 gc-btn-gold text-sm">
              {submitting ? 'Signing in...' : 'Sign In to Admin Console'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
