import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Share2, Upload, Wallet } from 'lucide-react';
import { apiRequest, resolveAssetUrl } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { MobileOtpVerifier } from '../../components/MobileOtpVerifier';
import type { Complaint, CustomerAddress, CustomerProfile } from '../../types';

export const CustomerProfilePage: React.FC = () => {
  const [params] = useSearchParams();
  const phoneRequiredBanner =
    params.get('reason') === 'phone_required' ||
    params.get('reason') === 'mobile_verification_required';

  const { updateLocalUser, logout } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [walletBalance, setWalletBalance] = useState(0);
  const [complaints, setComplaints] = useState<Complaint[]>([]);

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [gender, setGender] = useState('');
  const [age, setAge] = useState('');
  const [defaultAddress, setDefaultAddress] = useState('');
  const [saving, setSaving] = useState(false);

  const [compSubject, setCompSubject] = useState('');
  const [compDesc, setCompDesc] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ customer: CustomerProfile; addresses: CustomerAddress[] }>('/customers/profile'),
      apiRequest<{ balance: number }>('/customers/wallet'),
      apiRequest<{ complaints: Complaint[] }>('/complaints/mine'),
    ])
      .then(([pRes, wRes, cRes]) => {
        if (!active) return;
        setProfile(pRes.customer);
        setAddresses(pRes.addresses);
        setWalletBalance(wRes.balance);
        setComplaints(cRes.complaints);

        setFullName(pRes.customer.full_name || '');
        setPhone(pRes.customer.phone || '');
        setGender(pRes.customer.gender || '');
        setAge(pRes.customer.age ? String(pRes.customer.age) : '');
        setDefaultAddress(pRes.customer.default_address || '');
        updateLocalUser(pRes.customer);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [updateLocalUser]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ customer: CustomerProfile }>('/customers/profile', {
        method: 'PUT',
        body: JSON.stringify({
          full_name: fullName.trim(),
          phone: phone.trim(),
          gender: gender || null,
          age: age ? Number(age) : null,
          default_address: defaultAddress.trim() || null,
        }),
      });
      setProfile(res.customer);
      updateLocalUser(res.customer);
      toast('Profile saved!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save profile', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleAvatarChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const form = new FormData();
    form.append('avatar', file);
    try {
      const res = await apiRequest<{ avatar_url: string }>('/customers/avatar', {
        method: 'POST',
        body: form,
      });
      setProfile((prev) => (prev ? { ...prev, avatar_url: res.avatar_url } : prev));
      toast('Profile photo updated!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
  }

  async function handleShare() {
    const shareData = {
      title: 'Go Coolie',
      text: 'Book trusted home services near you on Go Coolie!',
      url: window.location.origin,
    };
    if (navigator.share) {
      await navigator.share(shareData).catch(() => undefined);
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(window.location.origin);
      toast('Invite link copied!', 'success');
    }
  }

  async function handleComplaint(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<{ complaint: Complaint }>('/complaints', {
        method: 'POST',
        body: JSON.stringify({ subject: compSubject.trim(), description: compDesc.trim() }),
      });
      setComplaints((prev) => [res.complaint, ...prev]);
      setCompSubject('');
      setCompDesc('');
      toast('Support ticket submitted to Admin team', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to submit complaint', 'error');
    }
  }

  const avatarSrc = resolveAssetUrl(profile?.avatar_url);

  return (
    <div className="max-w-4xl mx-auto space-y-5 animate-fade-up">
      {phoneRequiredBanner && (
        <div className="bg-terra text-white rounded-lg p-4 text-sm font-semibold">
          Mobile OTP verification is required before submitting a service request. Enter your 10-digit
          mobile number below and click <strong>Verify Mobile</strong>.
        </div>
      )}

      {/* V2 Walnut Gradient Profile Header */}
      <div className="rounded-[20px] bg-gradient-to-br from-walnut to-[#3A2010] p-6 text-white shadow-card">
        <div className="font-display text-2xl mb-4">My Profile</div>
        <div className="flex items-center gap-4">
          <div className="relative">
            <div className="w-[68px] h-[68px] rounded-[20px] bg-gold/25 border-2 border-gold-medium overflow-hidden flex items-center justify-center text-3xl">
              {avatarSrc ? (
                <img src={avatarSrc} alt="Profile" className="w-full h-full object-cover" />
              ) : (
                '🧑'
              )}
            </div>
            <label
              className="absolute -bottom-1 -right-1 w-6 h-6 bg-gold rounded-full border-2 border-walnut flex items-center justify-center text-[11px] cursor-pointer"
              title="Upload photo"
            >
              ✏️
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleAvatarChange}
              />
            </label>
          </div>
          <div>
            <div className="text-xl font-bold">{profile?.full_name || 'Customer'}</div>
            <div className="text-xs text-white/60 mt-0.5">
              {profile?.phone ? `+91 ${profile.phone}` : profile?.email}
            </div>
            <span
              className={`inline-flex items-center gap-1 mt-2 text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                profile?.mobile_verified
                  ? 'bg-sage-light text-sage-d border-sage'
                  : 'bg-gold-light text-walnut border-gold-medium'
              }`}
            >
              {profile?.mobile_verified ? '✓ Mobile Verified' : 'Verify Mobile Number'}
            </span>
          </div>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-5">
        {/* Personal Details Form */}
        <form onSubmit={handleSaveProfile} className="gc-card p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="text-[11px] font-bold uppercase tracking-wider text-mid">
              Personal Details
            </div>
            <label className="text-xs font-bold text-gold cursor-pointer inline-flex items-center gap-1 hover:underline">
              <Upload className="w-3.5 h-3.5" /> Photo
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleAvatarChange}
              />
            </label>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">Full Name *</label>
            <input
              required
              className="gc-input"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </div>

          <MobileOtpVerifier
            phone={phone}
            onPhoneChange={setPhone}
            verifiedCountryCode={profile?.phone_country_code}
            verifiedPhone={profile?.phone}
            isVerified={Boolean(profile?.mobile_verified)}
            highlightError={phoneRequiredBanner}
            onVerified={(updated) => {
              const cust = updated as CustomerProfile;
              setProfile(cust);
              setPhone(cust.phone || '');
              updateLocalUser(cust);
            }}
          />

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase text-mid mb-1">Gender</label>
              <select
                className="gc-input"
                value={gender}
                onChange={(e) => setGender(e.target.value)}
              >
                <option value="">Select</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
                <option value="Prefer not to say">Prefer not to say</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-mid mb-1">Age</label>
              <input
                type="number"
                min={13}
                max={120}
                className="gc-input"
                value={age}
                onChange={(e) => setAge(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">
              Default Address
            </label>
            <input
              className="gc-input"
              placeholder="14, Anna Nagar West, Chennai"
              value={defaultAddress}
              onChange={(e) => setDefaultAddress(e.target.value)}
            />
          </div>

          <button type="submit" disabled={saving} className="gc-btn-gold w-full py-3 text-xs">
            {saving ? 'Saving...' : 'Save Personal Details'}
          </button>
        </form>

        {/* Right Column: Wallet, Saved Addresses, Invite Friends, Support */}
        <div className="space-y-4">
          <div className="rounded-[20px] bg-gradient-to-br from-gold to-walnut p-5 text-white shadow-card">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2 text-xs font-bold uppercase text-white/80">
                <Wallet className="w-4 h-4" /> Wallet Balance
              </div>
              <span className="font-mono-num text-2xl font-bold">₹{walletBalance.toFixed(2)}</span>
            </div>
            <p className="text-[11px] text-white/85 leading-relaxed mt-2">
              Online wallet top-ups are disabled until a payment gateway webhook is configured. Existing verified balances can be used at checkout, or you can pay the worker directly in cash.
            </p>
          </div>

          <div className="gc-card p-5 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-[11px] font-bold uppercase tracking-wider text-mid">
                Saved Addresses ({addresses.length})
              </div>
              <Link to="/customer/addresses" className="text-xs font-bold text-gold hover:underline">
                Manage →
              </Link>
            </div>
            {addresses.slice(0, 2).map((a) => (
              <div
                key={a.id}
                className="flex items-center justify-between py-2 border-b border-border last:border-none"
              >
                <div className="flex items-center gap-2.5">
                  <span>{a.label === 'Work' ? '💼' : '🏠'}</span>
                  <div>
                    <div className="text-xs font-bold text-charcoal">{a.label}</div>
                    <div className="text-[11px] text-mid">{a.address_line}</div>
                  </div>
                </div>
                {a.is_default ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gold-light text-walnut">
                    Default
                  </span>
                ) : null}
              </div>
            ))}
          </div>

          {/* V2 Invite Friends Card */}
          <div className="rounded-[20px] bg-gradient-to-br from-gold to-walnut p-4 text-white">
            <div className="text-sm font-bold mb-1">🎁 Invite Friends &amp; Earn</div>
            <div className="text-xs text-white/80 mb-3">
              Get ₹50 credits per referral on their first booking
            </div>
            <button
              type="button"
              onClick={handleShare}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-white/20 border border-white/30 text-xs font-bold hover:bg-white/30"
            >
              <Share2 className="w-3.5 h-3.5" /> Share Invite Link
            </button>
          </div>

          <form onSubmit={handleComplaint} className="gc-card p-5 space-y-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-mid">
              Help &amp; Complaints ({complaints.length})
            </div>
            <input
              required
              className="gc-input py-2 text-xs"
              placeholder="Subject"
              value={compSubject}
              onChange={(e) => setCompSubject(e.target.value)}
            />
            <textarea
              required
              rows={2}
              className="gc-input py-2 text-xs"
              placeholder="Describe your issue..."
              value={compDesc}
              onChange={(e) => setCompDesc(e.target.value)}
            />
            <button type="submit" className="gc-btn-gold w-full py-2.5 text-xs">
              Submit Support Ticket
            </button>
            {complaints.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-border">
                {complaints.slice(0, 5).map((c) => (
                  <div key={c.id} className="text-xs bg-parchment p-2.5 rounded">
                    <div className="flex justify-between font-bold text-charcoal">
                      <span>#{c.id} · {c.subject}</span>
                      <span className="text-walnut">{c.status}</span>
                    </div>
                    {c.admin_notes && (
                      <div className="text-[11px] text-mid mt-0.5">Admin: {c.admin_notes}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </form>

          <button
            type="button"
            onClick={async () => {
              await logout();
              navigate('/');
            }}
            className="w-full py-3 rounded-[16px] border border-terra bg-terra-light text-terra text-xs font-bold"
          >
            🚪 Logout
          </button>
        </div>
      </div>
    </div>
  );
};
