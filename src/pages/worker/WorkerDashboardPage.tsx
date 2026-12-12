import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Bell,
  BellRing,
  CheckCircle2,
  CircleAlert,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import type { Booking, WorkerBroadcastStatus, WorkerInbox, WorkerProfile } from '../../types';
import { BookingStatusBadge } from '../../components/BookingStatusBadge';
import {
  getNotificationPermission,
  isRequestSoundEnabled,
  playRequestChime,
  requestNotificationPermission,
  setRequestSoundEnabled,
  unlockAlertSound,
  type AlertPermission,
} from '../../lib/requestAlerts';

type EarningsSummary = { today_earnings: number; week_earnings: number; pending_earnings?: number };

function fetchDashboardData() {
  return Promise.all([
    apiRequest<{ worker: WorkerProfile }>('/workers/profile'),
    apiRequest<WorkerInbox>('/bookings/worker'),
    apiRequest<{ summary: EarningsSummary }>('/workers/earnings'),
  ]);
}

export const WorkerDashboardPage: React.FC = () => {
  const { updateLocalUser } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [worker, setWorker] = useState<WorkerProfile | null>(null);
  const [myJobs, setMyJobs] = useState<Booking[]>([]);
  const [openRequests, setOpenRequests] = useState<Booking[]>([]);
  const [broadcast, setBroadcast] = useState<WorkerBroadcastStatus | null>(null);
  const [summary, setSummary] = useState({ today_earnings: 0, week_earnings: 0, pending_earnings: 0 });
  const [quoteLabor, setQuoteLabor] = useState<Record<number, string>>({});
  const [quoteParts, setQuoteParts] = useState<Record<number, string>>({});
  const [quoteNotes, setQuoteNotes] = useState<Record<number, string>>({});
  const [jobFilter, setJobFilter] = useState<'ALL' | 'ACTIVE' | 'COMPLETED'>('ALL');
  const [countdown, setCountdown] = useState(45);
  const [loading, setLoading] = useState(true);
  const [soundOn, setSoundOn] = useState(() => isRequestSoundEnabled());
  const [popupPermission, setPopupPermission] = useState<AlertPermission>(() =>
    getNotificationPermission()
  );

  const applyDashboard = useCallback(
    ([pRes, bRes, eRes]: Awaited<ReturnType<typeof fetchDashboardData>>) => {
      setWorker(pRes.worker);
      updateLocalUser(pRes.worker);
      setMyJobs(bRes.myJobs);
      setOpenRequests(bRes.openRequests);
      setBroadcast(bRes.broadcast || null);
      setSummary({
        today_earnings: Number(eRes.summary?.today_earnings || 0),
        week_earnings: Number(eRes.summary?.week_earnings || 0),
        pending_earnings: Number(eRes.summary?.pending_earnings || 0),
      });
    },
    [updateLocalUser]
  );

  const loadDashboard = useCallback(async () => {
    try {
      applyDashboard(await fetchDashboardData());
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, [applyDashboard]);

  useEffect(() => {
    let active = true;
    const run = () => {
      fetchDashboardData()
        .then((data) => {
          if (active) applyDashboard(data);
        })
        .catch(() => undefined)
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    run();
    const id = setInterval(run, 5000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [applyDashboard]);

  async function handleEnablePopups() {
    const result = await requestNotificationPermission();
    setPopupPermission(result);
    if (result === 'granted') {
      toast('Pop-up alerts enabled — you will be alerted even when this tab is in the background.', 'success');
    } else if (result === 'denied') {
      toast('Pop-ups are blocked for this site. Allow notifications in your browser settings.', 'warning');
    }
  }

  function handleToggleSound() {
    const next = !soundOn;
    setSoundOn(next);
    setRequestSoundEnabled(next);
    if (next) {
      unlockAlertSound();
      playRequestChime();
    }
  }

  // V2 Countdown Ring ticker when incoming requests exist
  useEffect(() => {
    if (openRequests.length === 0) return;
    const t = setInterval(() => {
      setCountdown((n) => (n <= 1 ? 45 : n - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [openRequests.length]);

  async function toggleAvailability(checked: boolean) {
    if (checked && !worker?.mobile_verified) {
      toast('Please verify your mobile number in Profile before going online.', 'warning');
      navigate('/worker/profile');
      return;
    }
    try {
      await apiRequest('/workers/availability', {
        method: 'PATCH',
        body: JSON.stringify({ is_available: checked }),
      });
      setWorker((prev) => (prev ? { ...prev, is_available: checked ? 1 : 0 } : prev));
      toast(
        checked ? '🟢 Online — Ready for jobs' : '⚫ Offline — Not accepting jobs',
        checked ? 'success' : 'warning'
      );
      void loadDashboard();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update status', 'error');
    }
  }

  function getQuoteParts(booking: Booking) {
    const base =
      quoteLabor[booking.id] !== undefined && quoteLabor[booking.id] !== ''
        ? Number(quoteLabor[booking.id])
        : Number(booking.quoted_amount || worker?.hourly_rate || 350);
    const parts =
      quoteParts[booking.id] !== undefined && quoteParts[booking.id] !== ''
        ? Number(quoteParts[booking.id])
        : Number(booking.parts_amount || 0);
    const total = Math.max(0, Math.round((base + parts) * 100) / 100);
    return { base, parts, total };
  }

  async function handleAcceptDirect(booking: Booking) {
    const { base, parts } = getQuoteParts(booking);
    try {
      await apiRequest(`/bookings/${booking.id}/accept`, {
        method: 'PATCH',
        body: JSON.stringify({
          quoted_amount: base,
          parts_amount: parts,
          bill_notes: quoteNotes[booking.id]?.trim() || undefined,
        }),
      });
      toast('Job accepted! Head to location.', 'success');
      navigate(`/worker/jobs/${booking.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to accept job', 'error');
    }
  }

  async function handleSendQuotation(booking: Booking) {
    const { base, parts, total } = getQuoteParts(booking);
    try {
      await apiRequest(`/bookings/${booking.id}/quotations`, {
        method: 'POST',
        body: JSON.stringify({
          labor_rate: base,
          parts_estimate: parts,
          estimated_total: total,
          notes: quoteNotes[booking.id]?.trim() || '',
        }),
      });
      toast(`Quotation of ₹${total} sent to customer!`, 'success');
      void loadDashboard();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to send quotation', 'error');
    }
  }

  async function handleDecline(bookingId: number) {
    try {
      await apiRequest(`/bookings/${bookingId}/reject`, {
        method: 'PATCH',
        body: JSON.stringify({ reason: 'Declined by worker' }),
      });
      toast('Request declined and returned to nearby workers', 'warning');
      void loadDashboard();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to decline', 'error');
    }
  }

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto gc-card p-8 text-center text-sm text-mid">
        Loading dashboard...
      </div>
    );
  }

  const urgent = countdown <= 10;
  const dashOffset = Math.round(163 * (1 - (countdown / 60) * 0.75));
  const completedCount = myJobs.filter((j) => j.status === 'COMPLETED').length;
  const directCount = openRequests.filter((r) => r.worker_id === worker?.id || r.is_direct_request).length;

  const filteredJobs = myJobs.filter((j) => {
    if (jobFilter === 'ACTIVE') return ['ACCEPTED', 'ACTIVE'].includes(j.status);
    if (jobFilter === 'COMPLETED') return j.status === 'COMPLETED';
    return true;
  });

  // Request delivery status (from the API, falling back to the profile while it loads)
  const isMobileVerified = Boolean(worker?.mobile_verified);
  const isApproved = worker?.verification_status === 'APPROVED';
  const isOnline = Boolean(worker?.is_available);
  const receiving = broadcast ? broadcast.eligible : isMobileVerified && isApproved && isOnline;
  const hiddenWaiting = broadcast?.hidden_open_requests || 0;
  const radiusKm = broadcast?.service_radius_km ?? worker?.service_radius_km ?? null;
  const onlineLabel = !isOnline
    ? '⚫ Offline — not receiving nearby requests'
    : receiving
    ? '🟢 Online — receiving nearby requests'
    : !isMobileVerified
    ? '🟡 Online — verify your mobile to receive requests'
    : '🟡 Online — waiting for admin approval';

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-fade-up">
      {/* V2 Charcoal Worker Header */}
      <div className="rounded-[20px] bg-gradient-to-br from-charcoal to-[#3A3020] text-white p-5 sm:p-6 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="font-display text-2xl">Good day 👋</h2>
            <div className="text-xs text-white/60 mt-0.5">
              {worker?.full_name} · {worker?.custom_profession || worker?.primary_service_slug}
            </div>
            <div className="flex items-center gap-2 mt-2">
              {worker?.verification_status === 'APPROVED' ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold bg-sage/30 border border-sage text-emerald-200 px-2.5 py-0.5 rounded-full">
                  <ShieldCheck className="w-3.5 h-3.5" /> Verified
                </span>
              ) : (
                <Link
                  to="/worker/onboarding"
                  className="inline-flex items-center gap-1 text-[11px] font-bold bg-terra/30 border border-terra text-orange-200 px-2.5 py-0.5 rounded-full"
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> Verification: {worker?.verification_status}
                </Link>
              )}
              <span className="text-xs text-gold-medium font-mono-num">
                ₹{worker?.hourly_rate}/hr
              </span>
            </div>
          </div>

          <div className="w-12 h-12 rounded-[14px] bg-gold/20 border border-gold-medium flex items-center justify-center text-2xl">
            👨‍🔧
          </div>
        </div>

        <label className="flex items-center justify-between bg-white/10 border border-white/15 rounded-md px-4 py-3 cursor-pointer">
          <div>
            <div className="text-sm font-bold">{onlineLabel}</div>
            <div className="text-[11px] text-white/50">
              {isMobileVerified
                ? 'Go online to get nearby customer requests. Direct requests reach you even when offline.'
                : 'Verify your mobile number in Profile before activating availability'}
            </div>
          </div>
          <input
            type="checkbox"
            aria-label="Online for nearby requests"
            checked={isOnline}
            onChange={(e) => toggleAvailability(e.target.checked)}
            className="w-5 h-5 accent-sage cursor-pointer"
          />
        </label>
      </div>

      {/* Request delivery status: can customer requests reach this worker, and if not, why */}
      <section
        aria-label="Request delivery status"
        className={`gc-card p-4 sm:p-5 space-y-3 border-2 ${receiving ? 'border-sage' : 'border-gold-medium'}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            {receiving ? (
              <CheckCircle2 className="w-5 h-5 text-sage shrink-0 mt-0.5" />
            ) : (
              <CircleAlert className="w-5 h-5 text-gold shrink-0 mt-0.5" />
            )}
            <div>
              <div className="text-sm font-bold text-charcoal">
                {receiving
                  ? 'You are receiving nearby customer requests'
                  : 'Nearby customer requests cannot reach you yet'}
              </div>
              <div className="text-[11px] text-mid mt-0.5">
                {receiving
                  ? `New requests for your services${
                      broadcast?.has_location !== false && radiusKm ? ` within ${radiusKm} km` : ''
                    } appear below automatically, with an alert.`
                  : 'Finish the steps below. Customers who pick you directly can still send you requests.'}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={handleToggleSound}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-border bg-white text-[11px] font-bold text-charcoal hover:border-gold"
            >
              {soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              {soundOn ? 'Alert sound on' : 'Alert sound off'}
            </button>
            {popupPermission !== 'unsupported' && popupPermission !== 'granted' && (
              <button
                type="button"
                onClick={handleEnablePopups}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-gold bg-gold-light text-[11px] font-bold text-walnut hover:bg-gold-medium"
              >
                <Bell className="w-3.5 h-3.5" /> Enable pop-up alerts
              </button>
            )}
          </div>
        </div>

        {!receiving && hiddenWaiting > 0 && (
          <div className="p-2.5 rounded-md bg-gold-light border border-gold text-xs font-bold text-walnut">
            {hiddenWaiting} customer request{hiddenWaiting > 1 ? 's are' : ' is'} waiting near you
            right now — complete the steps below to see {hiddenWaiting > 1 ? 'them' : 'it'}.
          </div>
        )}

        {!receiving && (
          <ul className="grid sm:grid-cols-3 gap-2 text-xs">
            <li
              className={`p-2.5 rounded-md border ${isMobileVerified ? 'border-sage bg-sage-light' : 'border-border bg-parchment'}`}
            >
              <div className="font-bold text-charcoal">
                {isMobileVerified ? '✓' : '1.'} Mobile number verified
              </div>
              {!isMobileVerified && (
                <Link to="/worker/profile" className="text-[11px] font-bold text-gold hover:underline">
                  Verify with OTP →
                </Link>
              )}
            </li>
            <li className={`p-2.5 rounded-md border ${isApproved ? 'border-sage bg-sage-light' : 'border-border bg-parchment'}`}>
              <div className="font-bold text-charcoal">{isApproved ? '✓' : '2.'} Approved by admin</div>
              {!isApproved && (
                <div className="text-[11px] text-mid">
                  Status: {worker?.verification_status || 'PENDING'} ·{' '}
                  <Link to="/worker/onboarding" className="font-bold text-gold hover:underline">
                    Upload ID documents →
                  </Link>
                </div>
              )}
            </li>
            <li className={`p-2.5 rounded-md border ${isOnline ? 'border-sage bg-sage-light' : 'border-border bg-parchment'}`}>
              <div className="font-bold text-charcoal">{isOnline ? '✓' : '3.'} Online</div>
              {!isOnline && (
                <button
                  type="button"
                  onClick={() => toggleAvailability(true)}
                  className="text-[11px] font-bold text-gold hover:underline"
                >
                  Go online →
                </button>
              )}
            </li>
          </ul>
        )}

        <div className="text-[11px] text-mid flex flex-wrap items-center gap-1">
          <MapPin className="w-3 h-3 text-gold shrink-0" />
          {broadcast && !broadcast.has_location
            ? 'No service location saved — requests from any distance are shown.'
            : `Service area: within ${radiusKm ?? 5} km of ${worker?.home_address || worker?.city_area || 'your saved location'}.`}
          <Link to="/worker/profile" className="font-bold text-gold hover:underline">
            Change
          </Link>
        </div>
      </section>

      {/* 4-Col Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
        <div className="gc-card-sm p-3.5">
          <div className="font-mono-num text-xl font-bold text-gold">
            ₹{Number(summary.today_earnings || 0).toFixed(0)}
          </div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-mid mt-1">Today Paid</div>
        </div>
        <div className="gc-card-sm p-3.5">
          <div className="font-mono-num text-xl font-bold text-charcoal">
            ₹{Number(summary.week_earnings || 0).toFixed(0)}
          </div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-mid mt-1">
            This Week
          </div>
        </div>
        <div className="gc-card-sm p-3.5">
          <div className="font-mono-num text-xl font-bold text-terra">
            ₹{Number(summary.pending_earnings || 0).toFixed(0)}
          </div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-mid mt-1">
            Pending Payout
          </div>
        </div>
        <div className="gc-card-sm p-3.5">
          <div className="font-mono-num text-xl font-bold text-sage">
            {Number(worker?.rating_avg || 0).toFixed(1)} ★
          </div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-mid mt-1">Rating</div>
        </div>
      </div>

      {directCount > 0 && (
        <div className="rounded-xl bg-gold-light border-2 border-gold p-4 flex items-center gap-3 shadow-sm">
          <div className="w-10 h-10 rounded-lg bg-gold text-white flex items-center justify-center shrink-0">
            <BellRing className="w-5 h-5" />
          </div>
          <div className="flex-1">
            <div className="text-sm font-bold text-walnut">
              You have {directCount} Direct Booking Request{directCount > 1 ? 's' : ''}!
            </div>
            <div className="text-xs text-mid">
              A customer specifically selected you. Adjust your labor/parts quote below and accept or decline.
            </div>
          </div>
        </div>
      )}

      {/* New Job Requests with V2 SVG Countdown Ring */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-gold animate-pulse" />
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-mid">
            New Job Requests ({openRequests.length})
          </h3>
        </div>

        {openRequests.length === 0 ? (
          <div className="gc-card p-6 text-center text-xs text-mid">
            {receiving
              ? `No open customer requests for your services${
                  broadcast?.has_location !== false ? ` within ${radiusKm ?? 5} km` : ''
                } right now. New requests appear here automatically.`
              : !isApproved
              ? 'Customer requests will appear here once an admin approves your account.'
              : !isOnline
              ? 'You are Offline for nearby requests. Toggle Online above to start receiving them.'
              : 'Verify your mobile number to start receiving nearby requests.'}
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 gap-4">
            {openRequests.map((req) => {
              const isDirect = req.worker_id === worker?.id || Boolean(req.is_direct_request);
              const { total } = getQuoteParts(req);
              return (
                <div
                  key={req.id}
                  className={`gc-card p-4 border-2 space-y-3 ${
                    isDirect ? 'border-terra bg-cream/60' : 'border-gold'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="text-2xl">{req.service_icon || '🔧'}</span>
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-bold text-charcoal">
                            #{req.id} · {req.service_name || req.custom_service || req.service_slug}
                          </span>
                          {isDirect && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-terra text-white">
                              Direct Request
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-mid">
                          {req.customer_name} ·{' '}
                          {req.distance_km != null ? `${req.distance_km} km away` : 'Nearby'}
                        </div>
                      </div>
                    </div>

                    {/* V2 Countdown Ring */}
                    <div className="relative w-14 h-14 shrink-0">
                      <svg width="56" height="56" viewBox="0 0 60 60" className="-rotate-90">
                        <circle cx="30" cy="30" r="26" fill="none" stroke="#E0D8CE" strokeWidth="4" />
                        <circle
                          cx="30"
                          cy="30"
                          r="26"
                          fill="none"
                          stroke={urgent ? '#C0522A' : '#C8872A'}
                          strokeWidth="4"
                          strokeDasharray="163"
                          strokeDashoffset={dashOffset}
                          strokeLinecap="round"
                        />
                      </svg>
                      <div
                        className={`absolute inset-0 flex items-center justify-center font-mono-num text-xs font-bold ${
                          urgent ? 'text-terra cd-urgent' : 'text-gold'
                        }`}
                      >
                        {countdown}
                      </div>
                    </div>
                  </div>

                  <div className="text-xs bg-parchment p-2.5 rounded-md text-charcoal">
                    <div className="font-semibold mb-1">{req.problem_description}</div>
                    <div className="text-mid flex items-center gap-1">
                      <MapPin className="w-3 h-3 text-gold shrink-0" /> {req.address_text}
                    </div>
                    {req.scheduled_type === 'SCHEDULED' && req.scheduled_at && (
                      <div className="text-[11px] font-semibold text-walnut mt-1">
                        Scheduled: {new Date(req.scheduled_at).toLocaleString()}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-center">
                    <div className="bg-parchment rounded p-1.5">
                      <div className="text-xs font-bold">₹{worker?.hourly_rate}/hr</div>
                      <div className="text-[9px] text-muted">Base Rate</div>
                    </div>
                    <div className="bg-parchment rounded p-1.5">
                      <div className="text-xs font-bold font-mono-num text-walnut">₹{total}</div>
                      <div className="text-[9px] text-muted">Your Quote</div>
                    </div>
                    <div className="bg-parchment rounded p-1.5">
                      <div className="text-xs font-bold">{req.scheduled_type}</div>
                      <div className="text-[9px] text-muted">When</div>
                    </div>
                  </div>

                  <div className="space-y-2 bg-parchment/60 p-2.5 rounded-md border border-border">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-mid">
                      Adjust Quote Amount Before Accepting
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-mid mb-0.5">
                          Service / Labor (₹)
                        </label>
                        <input
                          type="number"
                          min={0}
                          className="gc-input py-1.5 text-xs font-mono-num"
                          placeholder={`${req.quoted_amount || worker?.hourly_rate || 350}`}
                          value={quoteLabor[req.id] ?? ''}
                          onChange={(e) =>
                            setQuoteLabor((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-mid mb-0.5">
                          Parts Est. (₹)
                        </label>
                        <input
                          type="number"
                          min={0}
                          className="gc-input py-1.5 text-xs font-mono-num"
                          placeholder="0"
                          value={quoteParts[req.id] ?? ''}
                          onChange={(e) =>
                            setQuoteParts((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                        />
                      </div>
                    </div>
                    <input
                      className="gc-input py-1.5 text-xs"
                      placeholder="Quote breakdown / note for customer"
                      value={quoteNotes[req.id] ?? ''}
                      onChange={(e) =>
                        setQuoteNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                      }
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {isDirect ? (
                      <>
                        <button
                          onClick={() => handleAcceptDirect(req)}
                          className="gc-btn-sage py-2.5 text-xs"
                        >
                          ✓ Accept (₹{total})
                        </button>
                        <button
                          onClick={() => handleDecline(req.id)}
                          className="py-2.5 rounded-[14px] border border-terra bg-terra-light text-terra text-xs font-bold"
                        >
                          ✕ Decline
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSendQuotation(req)}
                          className="col-span-2 py-2 rounded-[12px] border border-gold text-walnut bg-gold-light text-xs font-bold"
                        >
                          Send Updated Quote (₹{total}) for Review
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => handleSendQuotation(req)}
                          className="gc-btn-gold py-2.5 text-xs"
                        >
                          {req.already_quoted ? `Update Quote (₹${total})` : `Send Quote (₹${total})`}
                        </button>
                        <button
                          onClick={() => handleAcceptDirect(req)}
                          className="gc-btn-sage py-2.5 text-xs"
                        >
                          ✓ Accept (₹{total})
                        </button>
                      </>
                    )}
                  </div>

                  <Link
                    to={`/worker/jobs/${req.id}`}
                    className="block text-center text-[11px] font-bold text-gold hover:underline"
                  >
                    Open Full Request Details →
                  </Link>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Active & Completed Jobs */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-mid">
            My Jobs ({myJobs.length}) · Completed ({completedCount})
          </h3>
          <div className="flex gap-1.5">
            {(['ALL', 'ACTIVE', 'COMPLETED'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setJobFilter(tab)}
                className={`px-3 py-1 rounded-full text-[11px] font-bold border ${
                  jobFilter === tab
                    ? 'bg-gold border-gold text-white'
                    : 'bg-white border-border text-mid'
                }`}
              >
                {tab === 'ALL' ? 'All' : tab === 'ACTIVE' ? 'Active' : 'Completed'}
              </button>
            ))}
          </div>
        </div>

        {filteredJobs.length === 0 ? (
          <div className="gc-card p-6 text-center text-xs text-mid">No jobs in this filter yet.</div>
        ) : (
          filteredJobs.map((job) => (
            <Link
              key={job.id}
              to={`/worker/jobs/${job.id}`}
              className="block gc-card-sm p-3.5 hover:border-gold transition-colors"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-charcoal">
                    {job.service_icon || '🔧'} #{job.id} ·{' '}
                    {job.service_name || job.custom_service || job.service_slug}
                  </div>
                  <div className="text-xs text-mid mt-0.5">
                    {job.customer_name} · {job.address_text}
                  </div>
                  {job.status === 'COMPLETED' && job.payment_status && (
                    <div className="text-[11px] font-semibold text-sage-d mt-0.5">
                      Payment: {job.payment_status.replace(/_/g, ' ')}
                    </div>
                  )}
                </div>
                <div className="text-right space-y-1">
                  <BookingStatusBadge status={job.status} />
                  <div className="font-mono-num text-xs font-bold text-walnut">
                    ₹
                    {job.total_amount > 0
                      ? job.total_amount
                      : job.quoted_amount || worker?.hourly_rate}
                  </div>
                </div>
              </div>
            </Link>
          ))
        )}
      </section>
    </div>
  );
};
