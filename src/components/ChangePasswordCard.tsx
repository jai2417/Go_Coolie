import React, { useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { PasswordInput } from './PasswordInput';

export const ChangePasswordCard: React.FC = () => {
  const { session, changePassword } = useAuth();
  const { toast } = useToast();

  const hasPassword = session?.user?.has_password !== false;
  const minLen = session?.role === 'admin' ? 8 : 6;

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < minLen) {
      toast(`New password must be at least ${minLen} characters`, 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast('New password and confirm password do not match', 'error');
      return;
    }

    setSaving(true);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast('Password updated successfully!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to change password', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="gc-card p-5 space-y-3">
      <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-mid">
        <KeyRound className="w-3.5 h-3.5 text-gold" />
        <span>{hasPassword ? 'Change Password' : 'Set Account Password'}</span>
      </div>

      {hasPassword && (
        <div>
          <label className="block text-[11px] font-bold uppercase text-mid mb-1">
            Current Password *
          </label>
          <PasswordInput
            required
            autoComplete="current-password"
            placeholder="Enter current password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
        </div>
      )}

      <div>
        <label className="block text-[11px] font-bold uppercase text-mid mb-1">
          New Password * (min {minLen} chars)
        </label>
        <PasswordInput
          required
          minLength={minLen}
          autoComplete="new-password"
          placeholder={`Minimum ${minLen} characters`}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
        />
      </div>

      <div>
        <label className="block text-[11px] font-bold uppercase text-mid mb-1">
          Confirm New Password *
        </label>
        <PasswordInput
          required
          minLength={minLen}
          autoComplete="new-password"
          placeholder="Re-enter new password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />
      </div>

      <button
        type="submit"
        disabled={saving}
        className="gc-btn-gold w-full py-2.5 text-xs inline-flex items-center justify-center gap-2"
      >
        {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        <span>{saving ? 'Updating...' : hasPassword ? 'Update Password' : 'Save Password'}</span>
      </button>
    </form>
  );
};
