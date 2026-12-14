import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Calculator, CheckCircle2, Clock, Phone, Play, Star } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import type { Booking, WorkerProfile } from '../../types';
import { BookingStatusBadge } from '../../components/BookingStatusBadge';
import { LeafletMap, type MapMarkerPoint } from '../../components/LeafletMap';
import { ChatPanel } from '../../components/ChatPanel';

function formatElapsed(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export const WorkerJobDetailPage: React.FC = () => {
  const { id } = useParams();
  const { session } = useAuth();
  const worker = session?.user as WorkerProfile | undefined;
  const { toast } = useToast();
  const navigate = useNavigate();

  const [booking, setBooking] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [arrivalCodeInput, setArrivalCodeInput] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [extraAmount, setExtraAmount] = useState('');
  const [extraNote, setExtraNote] = useState('');
  const [cancelReason, setCancelReason] = useState('');

  // Worker-side amount adjustment controls
  const [serviceFeeInput, setServiceFeeInput] = useState('');
  const [partsInput, setPartsInput] = useState('0');
  const [discountInput, setDiscountInput] = useState('0');
  const [billNotesInput, setBillNotesInput] = useState('');
  const [amountsDirty, setAmountsDirty] = useState(false);
  const [editingCompletedBill, setEditingCompletedBill] = useState(false);

  const syncAmountInputs = useCallback(
    (bk: Booking, force = false) => {
      if (amountsDirty && !force) return;
      setServiceFeeInput(
        String(bk.quoted_amount != null ? bk.quoted_amount : worker?.hourly_rate || 350)
      );
      setPartsInput(String(bk.parts_amount ?? 0));
      setDiscountInput(String(bk.discount_amount ?? 0));
      setBillNotesInput(bk.bill_notes || '');
    },
    [amountsDirty, worker?.hourly_rate]
  );

  useEffect(() => {
    if (!id) return;
    let active = true;
    const fetchNow = () => {
      apiRequest<{ booking: Booking }>(`/bookings/${id}`)
        .then((res) => {
          if (!active) return;
          setBooking(res.booking);
          syncAmountInputs(res.booking);
        })
        .catch((err) => {
          if (active) toast(err instanceof Error ? err.message : 'Unable to load job', 'error');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    fetchNow();
    const timer = setInterval(fetchNow, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id, syncAmountInputs, toast]);

  // Worker-side live timer while ACTIVE
  useEffect(() => {
    if (booking?.status !== 'ACTIVE' || !booking.worker_started_at) return;
    const startMs = new Date(booking.worker_started_at).getTime();
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [booking?.status, booking?.worker_started_at]);

  const livePricing = useMemo(() => {
    const base = Math.max(0, Number(serviceFeeInput || 0));
    const parts = Math.max(0, Number(partsInput || 0));
    const discount = Math.max(0, Number(discountInput || 0));
    const approvedExtra = booking?.additional_charges_approved
      ? Number(booking.additional_charges || 0)
      : 0;
    const total = Math.max(0, Math.round((base + parts + approvedExtra - discount) * 100) / 100);
    const commPct = Number(booking?.commission_percent || 0);
    const commission = Math.round(((total * commPct) / 100) * 100) / 100;
    const netWorker = Math.round((total - commission) * 100) / 100;
    return { base, parts, discount, approvedExtra, total, commPct, commission, netWorker };
  }, [
    booking?.additional_charges,
    booking?.additional_charges_approved,
    booking?.commission_percent,
    discountInput,
    partsInput,
    serviceFeeInput,
  ]);

  async function handleAcceptRequest() {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/accept`, {
        method: 'PATCH',
        body: JSON.stringify({
          quoted_amount: livePricing.base,
          parts_amount: livePricing.parts,
          bill_notes: billNotesInput.trim() || undefined,
        }),
      });
      setAmountsDirty(false);
      setBooking(res.booking);
      syncAmountInputs(res.booking, true);
      toast('Job accepted! Head to customer location.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to accept job', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSendQuotation() {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/quotations`, {
        method: 'POST',
        body: JSON.stringify({
          labor_rate: livePricing.base,
          parts_estimate: livePricing.parts,
          estimated_total: Math.max(1, livePricing.base + livePricing.parts),
          notes: billNotesInput.trim(),
        }),
      });
      setAmountsDirty(false);
      setBooking(res.booking);
      toast('Quotation sent to customer!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to send quotation', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeclineRequest() {
    if (!booking) return;
    setBusy(true);
    try {
      await apiRequest(`/bookings/${booking.id}/reject`, {
        method: 'PATCH',
        body: JSON.stringify({ reason: 'Declined by worker' }),
      });
      toast('Direct request declined and opened to nearby workers', 'warning');
      navigate('/worker/dashboard');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to decline request', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartWork() {
    if (!booking) return;
    const code = arrivalCodeInput.trim();
    if (!/^\d{4}$/.test(code)) {
      toast('Enter the 4-digit arrival PIN shown on the customer app before starting work', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/start`, {
        method: 'PATCH',
        body: JSON.stringify({ arrival_code: code }),
      });
      setBooking(res.booking);
      toast('Work started! Worker timer is now running.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to start job', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleAdjustAmounts(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/adjust-amount`, {
        method: 'PATCH',
        body: JSON.stringify({
          quoted_amount: livePricing.base,
          parts_amount: livePricing.parts,
          discount_amount: livePricing.discount,
          bill_notes: billNotesInput.trim(),
        }),
      });
      setAmountsDirty(false);
      setEditingCompletedBill(false);
      setBooking(res.booking);
      syncAmountInputs(res.booking, true);
      toast('Amounts updated and customer notified!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to adjust amounts', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleProposeAdditionalCharges(e: React.FormEvent) {
    e.preventDefault();
    if (!booking) return;
    setBusy(true);
    try {
      const amt = Number(extraAmount || 0);
      const res = await apiRequest<{ booking: Booking }>(
        `/bookings/${booking.id}/additional-charges`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            additional_charges: amt,
            note: extraNote.trim(),
          }),
        }
      );
      setBooking(res.booking);
      toast(
        amt > 0
          ? 'Additional charge sent for customer approval'
          : 'Proposed additional charge cleared',
        'info'
      );
      setExtraAmount('');
      setExtraNote('');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to propose charge', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleClearProposedExtra() {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(
        `/bookings/${booking.id}/additional-charges`,
        {
          method: 'PATCH',
          body: JSON.stringify({ additional_charges: 0, note: '' }),
        }
      );
      setBooking(res.booking);
      toast('Proposed additional charge removed', 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to remove charge', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteJob() {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/complete`, {
        method: 'PATCH',
        body: JSON.stringify({
          quoted_amount: livePricing.base,
          parts_amount: livePricing.parts,
          discount_amount: livePricing.discount,
          bill_notes: billNotesInput.trim() || undefined,
          duration_seconds: elapsedSec,
        }),
      });
      setAmountsDirty(false);
      setBooking(res.booking);
      syncAmountInputs(res.booking, true);
      toast(`Job completed! Final Total: ₹${res.booking.total_amount}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to complete job', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmCash() {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/confirm-cash`, {
        method: 'POST',
      });
      setBooking(res.booking);
      toast('Cash payment confirmed!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to confirm cash payment', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleWorkerCancel() {
    if (!booking) return;
    if (!cancelReason.trim()) {
      toast('Please enter a cancellation reason', 'error');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/bookings/${booking.id}/cancel`, {
        method: 'PATCH',
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      toast('Job cancelled', 'warning');
      navigate('/worker/dashboard');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to cancel', 'error');
    } finally {
      setBusy(false);
    }
  }

  const mapData = useMemo(() => {
    const cLat = Number(booking?.customer_lat || 13.085);
    const cLng = Number(booking?.customer_lng || 80.2101);
    const markers: MapMarkerPoint[] = [
      {
        id: 'cust',
        lat: cLat,
        lng: cLng,
        title: booking?.customer_name || 'Customer',
        subtitle: booking?.address_text || '',
        emoji: '🏠',
      },
    ];
    let routeLine: [number, number][] | undefined;
    if (booking?.worker_lat != null && booking?.worker_lng != null) {
      const wLat = Number(booking.worker_lat);
      const wLng = Number(booking.worker_lng);
      markers.push({
        id: 'wrk',
        lat: wLat,
        lng: wLng,
        title: 'Your Location',
        emoji: '👨‍🔧',
      });
      routeLine = [
        [wLat, wLng],
        [cLat, cLng],
      ];
    }
    return { center: [cLat, cLng] as [number, number], markers, routeLine };
  }, [booking]);

  if (loading) {
    return <div className="max-w-3xl mx-auto gc-card p-8 text-center text-sm text-mid">Loading job...</div>;
  }
  if (!booking) {
    return (
      <div className="max-w-3xl mx-auto gc-card p-8 text-center">
        <p className="text-sm font-bold text-charcoal mb-3">Job not found or no longer available</p>
        <Link to="/worker/dashboard" className="gc-btn-gold px-4 py-2 text-xs">
          Back to Dashboard
        </Link>
      </div>
    );
  }

  const isAssignedToMe = booking.worker_id === worker?.id;
  const canEditCompleted =
    booking.status === 'COMPLETED' &&
    (!booking.payment || booking.payment.status === 'PENDING');

  const renderAmountAdjuster = (mode: 'ACCEPTED' | 'ACTIVE' | 'COMPLETED') => (
    <form onSubmit={handleAdjustAmounts} className="gc-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-mid flex items-center gap-1.5">
          <Calculator className="w-3.5 h-3.5 text-gold" />
          Adjust Amounts &amp; Billing
        </h3>
        {amountsDirty && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gold-light text-walnut">
            Unsaved edits
          </span>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <div>
          <label className="block text-[10px] font-bold uppercase text-mid mb-1">
            Service / Labor (₹)
          </label>
          <input
            type="number"
            min={0}
            step="1"
            required
            className="gc-input text-xs font-mono-num"
            value={serviceFeeInput}
            onChange={(e) => {
              setAmountsDirty(true);
              setServiceFeeInput(e.target.value);
            }}
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-mid mb-1">
            Spare Parts (₹)
          </label>
          <input
            type="number"
            min={0}
            step="1"
            className="gc-input text-xs font-mono-num"
            value={partsInput}
            onChange={(e) => {
              setAmountsDirty(true);
              setPartsInput(e.target.value);
            }}
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-mid mb-1">
            Discount (₹)
          </label>
          <input
            type="number"
            min={0}
            step="1"
            className="gc-input text-xs font-mono-num"
            value={discountInput}
            onChange={(e) => {
              setAmountsDirty(true);
              setDiscountInput(e.target.value);
            }}
          />
        </div>
      </div>

      <div>
        <label className="block text-[10px] font-bold uppercase text-mid mb-1">
          Itemized Note / Reason for Adjustment
        </label>
        <input
          className="gc-input text-xs"
          placeholder="e.g. 1.5 hrs labor + capacitor ₹250 - ₹50 discount"
          value={billNotesInput}
          onChange={(e) => {
            setAmountsDirty(true);
            setBillNotesInput(e.target.value);
          }}
        />
      </div>

      {/* Live Breakdown Preview */}
      <div className="rounded-lg bg-parchment p-3 space-y-1 text-xs border border-border">
        <div className="flex justify-between">
          <span className="text-mid">Service / Labor</span>
          <span className="font-mono-num font-semibold">₹{livePricing.base}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-mid">Spare Parts</span>
          <span className="font-mono-num font-semibold">₹{livePricing.parts}</span>
        </div>
        {livePricing.approvedExtra > 0 && (
          <div className="flex justify-between text-sage-d">
            <span>Approved Extra Charges</span>
            <span className="font-mono-num font-semibold">+₹{livePricing.approvedExtra}</span>
          </div>
        )}
        {Number(booking.additional_charges) > 0 && !booking.additional_charges_approved && (
          <div className="flex justify-between text-gold-dark">
            <span>Pending Approval Extra</span>
            <span className="font-mono-num font-semibold">₹{booking.additional_charges} (pending)</span>
          </div>
        )}
        {livePricing.discount > 0 && (
          <div className="flex justify-between text-terra">
            <span>Discount</span>
            <span className="font-mono-num font-semibold">-₹{livePricing.discount}</span>
          </div>
        )}
        <div className="flex justify-between border-t border-border pt-1.5 font-bold text-walnut text-sm">
          <span>Customer Payable Total</span>
          <span className="font-mono-num">₹{livePricing.total}</span>
        </div>
        <div className="flex justify-between text-[11px] text-mid">
          <span>Platform Commission ({livePricing.commPct}%)</span>
          <span className="font-mono-num">-₹{livePricing.commission}</span>
        </div>
        <div className="flex justify-between text-xs font-bold text-sage-d">
          <span>Your Net Earnings</span>
          <span className="font-mono-num">₹{livePricing.netWorker}</span>
        </div>
      </div>

      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="gc-btn-gold flex-1 py-2.5 text-xs">
          {mode === 'COMPLETED' ? 'Save Revised Bill & Notify Customer' : 'Save Amount Adjustment'}
        </button>
        {mode === 'COMPLETED' && (
          <button
            type="button"
            onClick={() => {
              setAmountsDirty(false);
              setEditingCompletedBill(false);
              syncAmountInputs(booking, true);
            }}
            className="px-4 py-2.5 rounded-md border border-border text-xs font-bold text-mid"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );

  return (
    <div className="max-w-4xl mx-auto space-y-5 animate-fade-up">
      <Link
        to="/worker/dashboard"
        className="inline-flex items-center gap-1.5 text-xs font-bold text-walnut hover:underline"
      >
        <ArrowLeft className="w-4 h-4" /> Back to Dashboard
      </Link>

      {/* Header + Worker-Side Timer */}
      <div className="gc-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex-1 min-w-[240px]">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-display text-xl text-walnut">
              Job #{booking.id} · {booking.service_name || booking.custom_service || booking.service_slug}
            </h2>
            <BookingStatusBadge status={booking.status} />
          </div>
          <div className="text-xs text-mid mt-1">
            Customer: <span className="font-bold text-charcoal">{booking.customer_name}</span> ·{' '}
            {booking.address_text}
          </div>
          <div className="text-xs text-charcoal mt-2 bg-parchment p-2.5 rounded-md">
            <div>{booking.problem_description}</div>
            {booking.notes && <div className="text-mid mt-1">Notes: {booking.notes}</div>}
          </div>
        </div>

        <div className="flex items-center gap-3">
          {booking.status === 'ACTIVE' && (
            <div className="bg-sage text-white rounded-lg px-4 py-2.5 text-center">
              <div className="flex items-center justify-center gap-1 text-[10px] uppercase font-bold text-white/80">
                <Clock className="w-3 h-3" /> Worker Timer
              </div>
              <div className="font-mono-num text-xl font-bold">{formatElapsed(elapsedSec)}</div>
            </div>
          )}
          {booking.customer_phone && (
            <a
              href={`tel:+91${booking.customer_phone}`}
              className="gc-btn-sage px-4 py-2.5 text-xs inline-flex items-center gap-1.5"
            >
              <Phone className="w-3.5 h-3.5" /> Call Customer
            </a>
          )}
        </div>
      </div>

      {/* Navigation Map */}
      {booking.customer_lat != null && booking.customer_lng != null && (
        <LeafletMap
          center={mapData.center}
          zoom={13}
          heightClass="h-56"
          markers={mapData.markers}
          routeLine={mapData.routeLine}
        />
      )}

      {/* REQUESTED State — Direct or Broadcast Quote & Accept */}
      {booking.status === 'REQUESTED' && (
        <div className="gc-card p-5 space-y-4 border-2 border-gold">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-walnut">
              {isAssignedToMe
                ? 'Direct Request Assigned to You — Set Quote & Respond'
                : 'Open Request — Quote or Accept'}
            </h3>
            <p className="text-xs text-mid mt-1">
              Adjust your service fee and estimated parts before accepting or sending a quotation.
            </p>
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-mid mb-1">
                Service / Labor Fee (₹)
              </label>
              <input
                type="number"
                min={1}
                className="gc-input text-xs font-mono-num"
                value={serviceFeeInput}
                onChange={(e) => {
                  setAmountsDirty(true);
                  setServiceFeeInput(e.target.value);
                }}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-mid mb-1">
                Estimated Parts (₹)
              </label>
              <input
                type="number"
                min={0}
                className="gc-input text-xs font-mono-num"
                value={partsInput}
                onChange={(e) => {
                  setAmountsDirty(true);
                  setPartsInput(e.target.value);
                }}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-mid mb-1">
                Quote Note
              </label>
              <input
                className="gc-input text-xs"
                placeholder="Includes visit & inspection"
                value={billNotesInput}
                onChange={(e) => {
                  setAmountsDirty(true);
                  setBillNotesInput(e.target.value);
                }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 bg-parchment p-3 rounded-md text-xs">
            <span>
              Total Quote Preview:{' '}
              <strong className="font-mono-num text-sm text-walnut">
                ₹{livePricing.base + livePricing.parts}
              </strong>
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleSendQuotation}
                className="gc-btn-gold px-4 py-2 text-xs"
              >
                Send / Update Quote
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleAcceptRequest}
                className="gc-btn-sage px-4 py-2 text-xs"
              >
                ✓ Accept Job (₹{livePricing.base + livePricing.parts})
              </button>
              {isAssignedToMe && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDeclineRequest}
                  className="px-4 py-2 rounded-md border border-terra bg-terra-light text-terra text-xs font-bold"
                >
                  ✕ Decline
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ACCEPTED State */}
      {booking.status === 'ACCEPTED' && (
        <div className="space-y-5">
          <div className="grid md:grid-cols-2 gap-5">
            <div className="gc-card p-5 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
                Start Work &amp; Verify Arrival PIN
              </h3>
              <p className="text-xs text-mid">
                Ask the customer for the 4-digit arrival PIN from their in-app notification or
                booking screen to confirm arrival and start the job timer.
              </p>
              <input
                type="tel"
                inputMode="numeric"
                className="gc-input font-mono-num tracking-widest text-center text-lg"
                maxLength={4}
                placeholder="Enter 4-digit PIN"
                value={arrivalCodeInput}
                onChange={(e) => setArrivalCodeInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
              />
              <button
                type="button"
                disabled={busy || arrivalCodeInput.trim().length !== 4}
                onClick={handleStartWork}
                className="gc-btn-sage w-full py-3 text-xs flex items-center justify-center gap-2 disabled:opacity-60"
              >
                <Play className="w-4 h-4" /> Verify PIN &amp; Start Work
              </button>
            </div>

            <div className="gc-card p-5 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-terra">
                Worker Cancellation
              </h3>
              <p className="text-xs text-mid">
                If an emergency prevents attending after acceptance, specify a reason before cancelling.
              </p>
              <input
                className="gc-input text-xs"
                placeholder="Cancellation reason *"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              />
              <button
                disabled={busy}
                onClick={handleWorkerCancel}
                className="w-full py-2.5 rounded-md border border-terra bg-terra-light text-terra text-xs font-bold"
              >
                Cancel Accepted Job
              </button>
            </div>
          </div>

          {renderAmountAdjuster('ACCEPTED')}
        </div>
      )}

      {/* ACTIVE State */}
      {booking.status === 'ACTIVE' && (
        <div className="space-y-5">
          <div className="grid md:grid-cols-2 gap-5">
            {renderAmountAdjuster('ACTIVE')}

            <div className="space-y-5">
              <form onSubmit={handleProposeAdditionalCharges} className="gc-card p-5 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
                  Propose Extra Charges (Customer Approval)
                </h3>
                <input
                  type="number"
                  min={0}
                  required
                  className="gc-input text-xs"
                  placeholder="Additional amount (₹)"
                  value={extraAmount}
                  onChange={(e) => setExtraAmount(e.target.value)}
                />
                <input
                  className="gc-input text-xs"
                  placeholder="Reason (e.g. Copper pipe replacement)"
                  value={extraNote}
                  onChange={(e) => setExtraNote(e.target.value)}
                />
                {Number(booking.additional_charges) > 0 && (
                  <div className="text-xs font-semibold text-walnut bg-gold-light p-2.5 rounded flex items-center justify-between gap-2">
                    <span>
                      Proposed: ₹{booking.additional_charges} —{' '}
                      {booking.additional_charges_approved ? '✓ Approved' : '⏳ Pending approval'}
                    </span>
                    {!booking.additional_charges_approved && (
                      <button
                        type="button"
                        onClick={handleClearProposedExtra}
                        className="text-[11px] font-bold text-terra underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                )}
                <button type="submit" disabled={busy} className="gc-btn-gold w-full py-2.5 text-xs">
                  Send for Customer Approval
                </button>
              </form>

              <div className="gc-card p-5 space-y-3 border-2 border-sage/40">
                <h3 className="text-xs font-bold uppercase tracking-wider text-sage-d">
                  Complete Job &amp; Generate Bill
                </h3>
                <div className="text-xs text-mid space-y-1">
                  <div>
                    Elapsed Time: <strong className="font-mono-num text-charcoal">{formatElapsed(elapsedSec)}</strong>
                  </div>
                  <div>
                    Final Total (with your adjustments above):{' '}
                    <strong className="font-mono-num text-base text-walnut">₹{livePricing.total}</strong>
                  </div>
                  <div>
                    Your Net Payout:{' '}
                    <strong className="font-mono-num text-sage-d">₹{livePricing.netWorker}</strong>
                  </div>
                </div>
                <button
                  disabled={busy}
                  onClick={handleCompleteJob}
                  className="gc-btn-sage w-full py-3 text-xs flex items-center justify-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" /> Mark Job Complete (₹{livePricing.total})
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* COMPLETED State */}
      {booking.status === 'COMPLETED' && (
        <div className="space-y-4">
          <div className="gc-card p-5 bg-sage-light border-sage space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-base font-bold text-sage-d">
                  💰 Job Complete! Total ₹{booking.total_amount} · Duration{' '}
                  {formatElapsed(booking.duration_seconds)}
                </div>
                <div className="text-xs text-sage-d/80 mt-1">
                  {booking.payment?.status === 'COMPLETED'
                    ? `Payment Confirmed (${booking.payment.method})`
                    : booking.payment?.status === 'AWAITING_CONFIRMATION'
                    ? 'Customer marked Cash paid — confirm once received'
                    : 'Awaiting customer settlement'}
                </div>
              </div>
              {canEditCompleted && !editingCompletedBill && (
                <button
                  type="button"
                  onClick={() => setEditingCompletedBill(true)}
                  className="px-3.5 py-2 rounded-md bg-white border border-sage text-sage-d text-xs font-bold hover:bg-cream"
                >
                  ✏️ Adjust Final Bill
                </button>
              )}
            </div>

            <div className="bg-white/80 rounded-lg p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-mid">Service / Labor</span>
                <span className="font-mono-num font-semibold">₹{booking.quoted_amount || 0}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-mid">Spare Parts</span>
                <span className="font-mono-num font-semibold">₹{booking.parts_amount || 0}</span>
              </div>
              {Number(booking.additional_charges_approved) === 1 && (
                <div className="flex justify-between">
                  <span className="text-mid">Approved Additional Charges</span>
                  <span className="font-mono-num font-semibold">+₹{booking.additional_charges}</span>
                </div>
              )}
              {Number(booking.discount_amount || 0) > 0 && (
                <div className="flex justify-between text-terra">
                  <span>Discount</span>
                  <span className="font-mono-num font-semibold">-₹{booking.discount_amount}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-border pt-1.5 font-bold text-walnut">
                <span>Final Total</span>
                <span className="font-mono-num">₹{booking.total_amount}</span>
              </div>
              {booking.payment && (
                <div className="flex justify-between text-sage-d font-semibold">
                  <span>Net Worker Payout (after ₹{booking.payment.commission_amount} fee)</span>
                  <span className="font-mono-num">₹{booking.payment.net_worker_amount}</span>
                </div>
              )}
              {booking.bill_notes && (
                <div className="text-[11px] text-mid pt-1">Note: {booking.bill_notes}</div>
              )}
            </div>

            {booking.payment?.status !== 'COMPLETED' && (
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmCash}
                className="gc-btn-sage px-4 py-2.5 text-xs"
              >
                {busy ? 'Confirming...' : '✓ Confirm Cash Payment Received'}
              </button>
            )}
          </div>

          {canEditCompleted && editingCompletedBill && renderAmountAdjuster('COMPLETED')}

          {booking.review && (
            <div className="gc-card p-4 space-y-1.5">
              <div className="text-xs font-bold uppercase text-mid">Customer Review</div>
              <div className="flex items-center gap-1 text-gold-medium">
                {Array.from({ length: booking.review.rating }).map((_, i) => (
                  <Star key={i} className="w-4 h-4 fill-gold-medium" />
                ))}
              </div>
              {booking.review.comment && (
                <p className="text-xs text-charcoal">{booking.review.comment}</p>
              )}
            </div>
          )}

          <div className="gc-card p-4 bg-gold-light border-gold-medium flex items-center gap-3">
            <span className="text-2xl">🏆</span>
            <div>
              <div className="text-sm font-bold text-walnut">+5 Trust Points Earned</div>
              <div className="text-xs text-walnut/75">
                Job completion boosts your profile ranking
              </div>
            </div>
          </div>
        </div>
      )}

      {booking.status.startsWith('CANCELLED') && (
        <div className="gc-card p-4 bg-terra-light border-terra text-terra text-xs font-semibold">
          Booking cancelled: {booking.cancel_reason || booking.status}
        </div>
      )}

      {/* Status & Billing Timeline */}
      {booking.history && booking.history.length > 0 && (
        <div className="gc-card p-5 space-y-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
            Activity &amp; Billing History
          </h3>
          <div className="space-y-2">
            {booking.history.map((h) => (
              <div
                key={h.id}
                className="flex items-start justify-between gap-2 text-xs border-b border-border pb-2 last:border-none"
              >
                <div>
                  <span className="font-bold text-charcoal">{h.to_status}</span>
                  {h.note && <span className="text-mid"> · {h.note}</span>}
                </div>
                <span className="text-[10px] text-muted shrink-0">
                  {new Date(h.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {isAssignedToMe && (
        <ChatPanel
          bookingId={booking.id}
          currentRole="WORKER"
          peerName={booking.customer_name || 'Customer'}
        />
      )}
    </div>
  );
};
