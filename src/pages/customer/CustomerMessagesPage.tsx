import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../../services/api';
import type { Booking } from '../../types';
import { BookingStatusBadge } from '../../components/BookingStatusBadge';
import { ChatPanel } from '../../components/ChatPanel';

export const CustomerMessagesPage: React.FC = () => {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    apiRequest<{ bookings: Booking[] }>('/bookings/customer')
      .then((res) => {
        if (!active) return;
        const withWorker = res.bookings.filter((b) => b.worker_id);
        setBookings(withWorker);
        if (withWorker.length) setSelectedId(withWorker[0].id);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const selected = bookings.find((b) => b.id === selectedId) || null;

  return (
    <div className="max-w-5xl mx-auto space-y-5 animate-fade-up">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-2xl text-walnut">Messages</h2>
        <Link to="/customer/bookings" className="text-xs font-bold text-gold hover:underline">
          View Bookings
        </Link>
      </div>

      {loading ? (
        <div className="gc-card p-8 text-center text-sm text-mid">Loading conversations...</div>
      ) : bookings.length === 0 ? (
        <div className="gc-card p-8 text-center">
          <div className="text-3xl mb-2">💬</div>
          <div className="text-sm font-bold text-charcoal">No worker conversations yet</div>
          <p className="text-xs text-mid mt-1 mb-4">
            Once a worker is assigned to your booking, you can message them live here.
          </p>
          <Link to="/customer/request" className="gc-btn-gold px-5 py-2.5 text-xs inline-block">
            Request a Service
          </Link>
        </div>
      ) : (
        <div className="grid md:grid-cols-3 gap-5">
          <div className="space-y-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-mid">
              Booking Threads ({bookings.length})
            </div>
            {bookings.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setSelectedId(b.id)}
                className={`w-full text-left gc-card-sm p-3.5 transition-all flex items-center gap-3 ${
                  selectedId === b.id ? 'border-gold bg-gold-light/40' : 'hover:border-gold'
                }`}
              >
                <div className="w-11 h-11 rounded-md bg-gold-light flex items-center justify-center text-xl shrink-0">
                  👨‍🔧
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-charcoal truncate">{b.worker_name}</div>
                  <div className="text-[11px] text-mid truncate">
                    #{b.id} · {b.service_name || b.service_slug}
                  </div>
                  <div className="mt-1">
                    <BookingStatusBadge status={b.status} />
                  </div>
                </div>
              </button>
            ))}
          </div>

          <div className="md:col-span-2">
            {selected && (
              <div className="space-y-3">
                <div className="gc-card-sm p-3.5 flex items-center justify-between">
                  <div className="text-xs">
                    <span className="font-bold text-charcoal">{selected.worker_name}</span> ·{' '}
                    <span className="text-mid">Booking #{selected.id}</span>
                  </div>
                  <Link
                    to={`/customer/bookings/${selected.id}`}
                    className="text-xs font-bold text-gold hover:underline"
                  >
                    Open Booking →
                  </Link>
                </div>
                <ChatPanel
                  bookingId={selected.id}
                  currentRole="CUSTOMER"
                  peerName={selected.worker_name || 'Worker'}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
