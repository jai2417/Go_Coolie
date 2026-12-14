import React, { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Phone, ShieldAlert, Star } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useToast } from '../../hooks/useToast';
import type { Booking, BookingStatus } from '../../types';
import { BookingStatusBadge } from '../../components/BookingStatusBadge';
import { LeafletMap } from '../../components/LeafletMap';
import { ChatPanel } from '../../components/ChatPanel';

const LIFECYCLE_STEPS: { key: BookingStatus; title: string; desc: string }[] = [
  { key: 'REQUESTED', title: 'Request Submitted', desc: 'Waiting for worker acceptance or quote' },
  { key: 'ACCEPTED', title: 'Worker Accepted', desc: 'Share arrival code when worker reaches you' },
  { key: 'ACTIVE', title: 'Work In Progress', desc: 'Worker is currently carrying out the job' },
  { key: 'COMPLETED', title: 'Job Completed', desc: 'Work finished and ready for settlement & review' },
];

export const CustomerBookingDetailPage: React.FC = () => {
  const { id } = useParams();
  const { toast } = useToast();

  const [booking, setBooking] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Review state
  const [rating, setRating] = useState(0);
  const [reviewTags, setReviewTags] = useState<string[]>([]);
  const [reviewComment, setReviewComment] = useState('');
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeSubject, setDisputeSubject] = useState('');
  const [disputeDesc, setDisputeDesc] = useState('');

  useEffect(() => {
    if (!id) return;
    let active = true;
    const fetchNow = () => {
      apiRequest<{ booking: Booking }>(`/bookings/${id}`)
        .then((res) => {
          if (active) setBooking(res.booking);
        })
        .catch((err) => {
          if (active) toast(err instanceof Error ? err.message : 'Unable to load booking', 'error');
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
  }, [id, toast]);

  async function handleSelectQuotation(qid: number) {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(
        `/bookings/${booking.id}/quotations/${qid}/select`,
        { method: 'PATCH' }
      );
      setBooking(res.booking);
      toast('Quotation accepted! Worker assigned.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to select quotation', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!booking || booking.status !== 'REQUESTED') return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/cancel`, {
        method: 'PATCH',
        body: JSON.stringify({ reason: 'Cancelled by customer prior to acceptance' }),
      });
      setBooking(res.booking);
      toast('Booking cancelled', 'warning');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Cancellation failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveCharges(approved: boolean) {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(
        `/bookings/${booking.id}/approve-charges`,
        {
          method: 'PATCH',
          body: JSON.stringify({ approved }),
        }
      );
      setBooking(res.booking);
      toast(approved ? 'Additional charges approved' : 'Additional charges declined', 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Action failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handlePay() {
    if (!booking) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({ method: 'CASH' }),
      });
      setBooking(res.booking);
      toast('Cash payment recorded — waiting for worker confirmation', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Payment failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitReview(e: React.FormEvent) {
    e.preventDefault();
    if (!booking || rating === 0) {
      toast('Please select a star rating', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/bookings/${booking.id}/review`, {
        method: 'POST',
        body: JSON.stringify({ rating, tags: reviewTags, comment: reviewComment.trim() }),
      });
      setBooking(res.booking);
      toast('Thank you for your review!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to submit review', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitDispute(e: React.FormEvent) {
    e.preventDefault();
    if (!booking || !disputeSubject.trim() || !disputeDesc.trim()) return;
    setBusy(true);
    try {
      await apiRequest('/complaints', {
        method: 'POST',
        body: JSON.stringify({
          booking_id: booking.id,
          subject: disputeSubject.trim(),
          description: disputeDesc.trim(),
        }),
      });
      setDisputeOpen(false);
      setDisputeSubject('');
      setDisputeDesc('');
      toast('Dispute ticket submitted to Admin team', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to submit dispute', 'error');
    } finally {
      setBusy(false);
    }
  }

  const mapData = useMemo(() => {
    const cLat = Number(booking?.customer_lat || 13.085);
    const cLng = Number(booking?.customer_lng || 80.2101);
    const markers = [
      {
        id: 'cust',
        lat: cLat,
        lng: cLng,
        title: 'Service Location',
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
        title: booking.worker_name || 'Assigned Worker',
        subtitle: booking.status,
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
    return <div className="max-w-3xl mx-auto gc-card p-8 text-center text-sm text-mid">Loading...</div>;
  }

  if (!booking) {
    return (
      <div className="max-w-3xl mx-auto gc-card p-8 text-center">
        <p className="text-sm font-bold text-charcoal mb-3">Booking not found</p>
        <Link to="/customer/bookings" className="gc-btn-gold px-4 py-2 text-xs">
          Back to Bookings
        </Link>
      </div>
    );
  }

  const currentIdx = LIFECYCLE_STEPS.findIndex((s) => s.key === booking.status);
  const isCancelled = booking.status.startsWith('CANCELLED');
  const canCustomerCancel = booking.status === 'REQUESTED';

  return (
    <div className="max-w-4xl mx-auto space-y-5 animate-fade-up">
      <Link
        to="/customer/bookings"
        className="inline-flex items-center gap-1.5 text-xs font-bold text-walnut hover:underline"
      >
        <ArrowLeft className="w-4 h-4" /> Back to My Bookings
      </Link>

      {/* Summary Header (Read-only status — no customer-facing timer) */}
      <div className="gc-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-md bg-gold-light flex items-center justify-center text-2xl">
              {booking.service_icon || '🔧'}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-display text-xl text-walnut">
                  Booking #{booking.id} ·{' '}
                  {booking.service_name || booking.custom_service || booking.service_slug}
                </h2>
                <BookingStatusBadge status={booking.status} />
              </div>
              <p className="text-xs text-mid mt-1">{booking.address_text}</p>
            </div>
          </div>

          {booking.quoted_amount != null && (
            <div className="bg-gold-light border border-gold-medium rounded-md px-4 py-2 text-right">
              <div className="text-[10px] font-bold uppercase text-mid">
                {booking.status === 'COMPLETED' ? 'Final Total' : 'Estimated Total'}
              </div>
              <div className="font-mono-num text-lg font-bold text-walnut">
                ₹
                {booking.total_amount > 0
                  ? booking.total_amount
                  : Math.max(
                      0,
                      Number(booking.quoted_amount || 0) +
                        Number(booking.parts_amount || 0) +
                        (Number(booking.additional_charges_approved) === 1
                          ? Number(booking.additional_charges || 0)
                          : 0) -
                        Number(booking.discount_amount || 0)
                    )}
              </div>
            </div>
          )}
        </div>

        <div className="mt-4 p-3 rounded-md bg-parchment text-xs text-charcoal">
          <span className="font-bold">Problem:</span> {booking.problem_description}
          {booking.notes && <div className="text-mid mt-1">Notes: {booking.notes}</div>}
        </div>

        {booking.status === 'ACCEPTED' && booking.arrival_code && (
          <div className="mt-4 bg-gradient-to-r from-gold to-walnut text-white rounded-lg p-4 flex items-center justify-between">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-white/80 font-bold">
                Arrival Confirmation Code
              </div>
              <div className="text-xs text-white/80 mt-0.5">
                Share this code with {booking.worker_name} when they arrive to begin work.
              </div>
            </div>
            <div className="font-mono-num text-2xl font-bold tracking-[0.25em] bg-white/15 px-4 py-2 rounded-md">
              {booking.arrival_code}
            </div>
          </div>
        )}
      </div>

      {/* Customer Approval for Additional Charges */}
      {Number(booking.additional_charges) > 0 && !booking.additional_charges_approved && (
        <div className="gc-card p-5 border-2 border-gold bg-cream">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-gold-dark shrink-0 mt-0.5" />
            <div className="flex-1">
              <h3 className="text-sm font-bold text-walnut">
                Worker Proposed Additional Charges: ₹{booking.additional_charges}
              </h3>
              <p className="text-xs text-mid mt-1">
                {booking.additional_charges_note || 'Extra parts or scope discovered during inspection.'}
              </p>
              <div className="flex gap-2 mt-3">
                <button
                  disabled={busy}
                  onClick={() => handleApproveCharges(true)}
                  className="gc-btn-sage px-4 py-2 text-xs"
                >
                  Approve ₹{booking.additional_charges}
                </button>
                <button
                  disabled={busy}
                  onClick={() => handleApproveCharges(false)}
                  className="px-4 py-2 rounded-md border border-terra text-terra text-xs font-bold bg-white"
                >
                  Decline
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Live delivery status while waiting for a worker */}
      {booking.status === 'REQUESTED' && booking.dispatch && (
        <div
          role="status"
          className={`gc-card p-4 flex items-start gap-3 border-2 ${
            booking.dispatch.mode === 'direct' || booking.dispatch.eligible_workers > 0
              ? 'border-sage'
              : 'border-gold-medium'
          }`}
        >
          <span className="relative flex w-3 h-3 mt-1 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-gold opacity-60 animate-ping" />
            <span className="relative inline-flex rounded-full w-3 h-3 bg-gold" />
          </span>
          <div className="text-xs">
            {booking.dispatch.mode === 'direct' ? (
              <>
                <div className="font-bold text-charcoal">
                  Sent directly to {booking.dispatch.worker_name || 'your chosen worker'}
                </div>
                <div className="text-mid mt-0.5">
                  They have been notified and can accept, send a quote, or decline. If they decline,
                  your request automatically goes to other nearby workers.
                </div>
              </>
            ) : booking.dispatch.eligible_workers > 0 ? (
              <>
                <div className="font-bold text-charcoal">
                  {booking.dispatch.eligible_workers} nearby worker
                  {booking.dispatch.eligible_workers > 1 ? 's can' : ' can'} see your request
                </div>
                <div className="text-mid mt-0.5">
                  Quotes appear here as they come in — pick one, or a worker may accept directly.
                </div>
              </>
            ) : (
              <>
                <div className="font-bold text-charcoal">Waiting for workers near you</div>
                <div className="text-mid mt-0.5">
                  No verified workers for this service are online near your location right now. Your
                  request stays open and reaches workers as soon as they come online nearby.
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Compare Worker Quotations (when REQUESTED) */}
      {booking.status === 'REQUESTED' && booking.quotations && booking.quotations.length > 0 && (
        <div className="gc-card p-5 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
            Compare Worker Quotations ({booking.quotations.length})
          </h3>
          <div className="grid sm:grid-cols-2 gap-3">
            {booking.quotations.map((q) => (
              <div key={q.id} className="p-4 rounded-lg border border-border bg-parchment/60 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-bold text-charcoal">{q.worker_name}</div>
                  <span className="font-mono-num text-base font-bold text-walnut">
                    ₹{q.estimated_total}
                  </span>
                </div>
                <div className="text-xs text-mid">
                  Labour: ₹{q.labor_rate}/hr · Parts Est: ₹{q.parts_estimate} · ★{' '}
                  {Number(q.worker_rating || 0).toFixed(1)}
                </div>
                {q.notes && <p className="text-xs text-charcoal">{q.notes}</p>}
                <button
                  disabled={busy}
                  onClick={() => handleSelectQuotation(q.id)}
                  className="gc-btn-gold w-full py-2 text-xs"
                >
                  Select & Confirm Worker →
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-5">
        {/* Read-only Tracking Timeline */}
        <div className="gc-card p-5 space-y-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
            Booking Progress (Read-Only)
          </h3>

          {isCancelled ? (
            <div className="p-4 rounded-lg bg-terra-light border border-terra text-terra text-xs font-semibold">
              {booking.status === 'CANCELLED_BY_CUSTOMER'
                ? 'You cancelled this request before worker acceptance.'
                : `Cancelled by worker: ${booking.cancel_reason || 'No reason provided'}`}
            </div>
          ) : (
            <div className="space-y-3">
              {LIFECYCLE_STEPS.map((step, idx) => {
                const done = currentIdx > idx || booking.status === 'COMPLETED';
                const current = currentIdx === idx && booking.status !== 'COMPLETED';
                return (
                  <div key={step.key} className="flex items-start gap-3">
                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                        done
                          ? 'bg-sage text-white'
                          : current
                          ? 'bg-gold text-white'
                          : 'bg-parchment text-muted border border-border'
                      }`}
                    >
                      {done ? <CheckCircle2 className="w-4 h-4" /> : idx + 1}
                    </div>
                    <div>
                      <div
                        className={`text-sm font-bold ${
                          done || current ? 'text-charcoal' : 'text-muted'
                        }`}
                      >
                        {step.title}
                      </div>
                      <div className="text-xs text-mid">{step.desc}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Cancellation Rule Enforcement */}
          {!isCancelled && booking.status !== 'COMPLETED' && (
            <div className="pt-3 border-t border-border">
              {canCustomerCancel ? (
                <button
                  disabled={busy}
                  onClick={handleCancel}
                  className="w-full py-2.5 rounded-md border border-terra bg-terra-light text-terra text-xs font-bold hover:bg-terra hover:text-white transition-colors"
                >
                  Cancel Request
                </button>
              ) : (
                <div className="text-[11px] text-mid bg-parchment p-2.5 rounded-md">
                  Cancellation is disabled because the worker has already{' '}
                  {booking.status === 'ACCEPTED' ? 'accepted' : 'started'} this job.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Map + Assigned Worker Info */}
        <div className="space-y-4">
          <LeafletMap
            center={mapData.center}
            zoom={13}
            heightClass="h-52"
            markers={mapData.markers}
            routeLine={mapData.routeLine}
          />

          {booking.worker_id && (
            <div className="gc-card p-4 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs text-mid uppercase font-bold">Assigned Professional</div>
                <div className="text-sm font-bold text-charcoal mt-0.5">{booking.worker_name}</div>
                <div className="text-xs text-mid">
                  ★ {Number(booking.worker_rating || 0).toFixed(1)} · ₹
                  {booking.worker_hourly_rate || booking.quoted_amount}/hr
                </div>
              </div>
              {booking.worker_phone && (
                <a
                  href={`tel:+91${booking.worker_phone}`}
                  className="gc-btn-sage px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
                >
                  <Phone className="w-3.5 h-3.5" /> Call
                </a>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Live Chat once worker is involved */}
      {booking.worker_id && (
        <ChatPanel
          bookingId={booking.id}
          currentRole="CUSTOMER"
          peerName={booking.worker_name || 'Worker'}
        />
      )}

      {/* Live Charge Breakdown while ACCEPTED / ACTIVE */}
      {['ACCEPTED', 'ACTIVE'].includes(booking.status) && (
        <div className="gc-card p-5 space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
            Current Charges Breakdown
          </h3>
          <div className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-mid">Service / Labor Quote</span>
              <span className="font-mono-num font-semibold">₹{booking.quoted_amount || 0}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-mid">Spare Parts</span>
              <span className="font-mono-num font-semibold">₹{booking.parts_amount || 0}</span>
            </div>
            {Number(booking.additional_charges_approved) === 1 && (
              <div className="flex justify-between text-sage-d">
                <span>Approved Additional Charges</span>
                <span className="font-mono-num font-semibold">+₹{booking.additional_charges}</span>
              </div>
            )}
            {Number(booking.discount_amount || 0) > 0 && (
              <div className="flex justify-between text-terra">
                <span>Worker Discount</span>
                <span className="font-mono-num font-semibold">-₹{booking.discount_amount}</span>
              </div>
            )}
            {booking.bill_notes && (
              <div className="text-[11px] text-mid pt-1">Note: {booking.bill_notes}</div>
            )}
          </div>
        </div>
      )}

      {/* Payment & Review once COMPLETED */}
      {booking.status === 'COMPLETED' && (
        <div className="grid md:grid-cols-2 gap-5">
          <div className="gc-card p-5 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
              Payment Summary
            </h3>
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-mid">Service / Labour</span>
                <span className="font-mono-num font-semibold">₹{booking.quoted_amount || 0}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-mid">Parts Used</span>
                <span className="font-mono-num font-semibold">₹{booking.parts_amount || 0}</span>
              </div>
              {Number(booking.additional_charges_approved) === 1 && (
                <div className="flex justify-between">
                  <span className="text-mid">Approved Additional Charges</span>
                  <span className="font-mono-num font-semibold">
                    +₹{booking.additional_charges}
                  </span>
                </div>
              )}
              {Number(booking.discount_amount || 0) > 0 && (
                <div className="flex justify-between text-terra">
                  <span>Discount</span>
                  <span className="font-mono-num font-semibold">-₹{booking.discount_amount}</span>
                </div>
              )}
              {booking.bill_notes && (
                <div className="text-xs text-mid bg-parchment p-2 rounded">
                  Note: {booking.bill_notes}
                </div>
              )}
              <div className="flex justify-between border-t border-border pt-2 font-bold text-walnut text-base">
                <span>Total Payable</span>
                <span className="font-mono-num">₹{booking.total_amount}</span>
              </div>
            </div>

            {booking.worker_upi_id && (
              <div className="text-xs bg-sage-light text-sage-d p-2.5 rounded-md font-medium">
                Worker UPI: <span className="font-mono-num font-bold">{booking.worker_upi_id}</span>
              </div>
            )}

            {booking.payment?.status === 'COMPLETED' ? (
              <div className="p-3 rounded-md bg-sage-light text-sage-d text-xs font-bold">
                ✓ Payment Completed ({booking.payment.method})
                {booking.payment.transaction_ref ? ` · Ref: ${booking.payment.transaction_ref}` : ''}
              </div>
            ) : booking.payment?.status === 'AWAITING_CONFIRMATION' ? (
              <div className="p-3 rounded-md bg-gold-light text-walnut text-xs font-semibold">
                ⏳ Direct cash payment submitted. Waiting for worker confirmation.
              </div>
            ) : (
              <>
                <p className="text-[11px] text-mid">
                  Pay the worker directly in cash upon completion.
                </p>
                <button disabled={busy} onClick={handlePay} className="gc-btn-gold w-full py-2.5 text-xs">
                  💵 Mark Cash Paid to Worker
                </button>
              </>
            )}
          </div>

          <div className="gc-card p-5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-mid mb-3">
              Rate & Review Worker
            </h3>
            {booking.review ? (
              <div className="space-y-2">
                <div className="flex items-center gap-1 text-gold-medium">
                  {Array.from({ length: booking.review.rating }).map((_, i) => (
                    <Star key={i} className="w-4 h-4 fill-gold-medium" />
                  ))}
                </div>
                <p className="text-sm text-charcoal">{booking.review.comment || 'Thank you!'}</p>
              </div>
            ) : (
              <form onSubmit={handleSubmitReview} className="space-y-3">
                <div className="flex gap-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      type="button"
                      key={n}
                      onClick={() => setRating(n)}
                      className={`text-2xl transition-opacity ${
                        n <= rating ? 'opacity-100 text-gold-medium' : 'opacity-30 text-muted'
                      }`}
                    >
                      ★
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {['Fast Work', 'Polite', 'Skilled', 'Clean', 'Fair Price'].map((tag) => {
                    const sel = reviewTags.includes(tag);
                    return (
                      <button
                        type="button"
                        key={tag}
                        onClick={() =>
                          setReviewTags((prev) =>
                            sel ? prev.filter((t) => t !== tag) : [...prev, tag]
                          )
                        }
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                          sel ? 'bg-gold border-gold text-white' : 'bg-white border-border text-mid'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
                <textarea
                  rows={2}
                  className="gc-input text-xs"
                  placeholder="Share your experience..."
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="gc-btn-gold w-full py-2.5 text-xs"
                >
                  Submit Review
                </button>
              </form>
            )}
          </div>
        </div>
      )}
      {/* Booking Activity & Billing History */}
      {booking.history && booking.history.length > 0 && (
        <div className="gc-card p-5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
              Activity &amp; Billing Timeline
            </h3>
            <button
              type="button"
              onClick={() => setDisputeOpen((v) => !v)}
              className="text-xs font-bold text-terra hover:underline"
            >
              {disputeOpen ? 'Close Issue Form' : 'Report an Issue'}
            </button>
          </div>
          {disputeOpen && (
            <form onSubmit={handleSubmitDispute} className="p-3 rounded-lg bg-parchment space-y-2 border border-border">
              <input
                required
                className="gc-input py-2 text-xs"
                placeholder="Issue subject (e.g. Billing discrepancy, delayed arrival)"
                value={disputeSubject}
                onChange={(e) => setDisputeSubject(e.target.value)}
              />
              <textarea
                required
                rows={2}
                className="gc-input py-2 text-xs"
                placeholder="Describe the issue for our Admin team..."
                value={disputeDesc}
                onChange={(e) => setDisputeDesc(e.target.value)}
              />
              <button type="submit" disabled={busy} className="gc-btn-gold px-4 py-2 text-xs">
                Submit Dispute Ticket
              </button>
            </form>
          )}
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
    </div>
  );
};
