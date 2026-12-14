import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../../services/api';
import type { Booking } from '../../types';
import { BookingStatusBadge } from '../../components/BookingStatusBadge';

export const CustomerBookingsPage: React.FC = () => {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'ACTIVE' | 'COMPLETED'>('ALL');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const load = () => {
      apiRequest<{ bookings: Booking[] }>('/bookings/customer')
        .then((res) => {
          if (active) setBookings(res.bookings);
        })
        .catch(() => {
          if (active) setBookings([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    load();
    const id = setInterval(load, 6000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  const filtered = bookings.filter((b) => {
    if (filter === 'ACTIVE') return ['REQUESTED', 'ACCEPTED', 'ACTIVE'].includes(b.status);
    if (filter === 'COMPLETED') return b.status === 'COMPLETED';
    return true;
  });

  return (
    <div className="max-w-3xl mx-auto space-y-5 animate-fade-up">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-2xl text-walnut">My Bookings</h2>
        <Link to="/customer/request" className="gc-btn-gold px-4 py-2 text-xs">
          + New Request
        </Link>
      </div>

      <div className="flex gap-2">
        {(['ALL', 'ACTIVE', 'COMPLETED'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setFilter(tab)}
            className={`px-4 py-1.5 rounded-full text-xs font-bold border transition-colors ${
              filter === tab
                ? 'bg-gold border-gold text-white'
                : 'bg-white border-border text-mid hover:border-gold'
            }`}
          >
            {tab === 'ALL' ? 'All' : tab === 'ACTIVE' ? 'Active / Pending' : 'Completed'}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="gc-card p-8 text-center text-sm text-mid">Loading bookings...</div>
      ) : filtered.length === 0 ? (
        <div className="gc-card p-8 text-center">
          <div className="text-3xl mb-2">📋</div>
          <div className="text-sm font-bold text-charcoal">No bookings found</div>
          <p className="text-xs text-mid mt-1 mb-4">
            Submit a service request to connect with nearby professionals.
          </p>
          <Link to="/customer/request" className="gc-btn-gold px-5 py-2.5 text-xs inline-block">
            Request a Service
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((b) => (
            <Link
              key={b.id}
              to={`/customer/bookings/${b.id}`}
              className="block gc-card p-4 hover:border-gold transition-colors"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-md bg-gold-light flex items-center justify-center text-2xl shrink-0">
                    {b.service_icon || '🔧'}
                  </div>
                  <div>
                    <div className="text-sm font-bold text-charcoal">
                      {b.service_name || b.custom_service || b.service_slug}
                    </div>
                    <div className="text-xs text-mid mt-0.5">
                      {b.worker_name ? `Worker: ${b.worker_name}` : 'Awaiting worker selection'} ·{' '}
                      {new Date(b.created_at).toLocaleDateString()}
                    </div>
                    {b.pending_quotes_count ? (
                      <div className="text-[11px] font-bold text-gold-dark mt-1">
                        {b.pending_quotes_count} quotation(s) ready to compare →
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="text-right space-y-1">
                  <BookingStatusBadge status={b.status} />
                  {b.total_amount > 0 ? (
                    <div className="font-mono-num text-sm font-bold text-walnut">
                      ₹{b.total_amount}
                    </div>
                  ) : b.quoted_amount ? (
                    <div className="font-mono-num text-xs text-mid">Quote: ₹{b.quoted_amount}</div>
                  ) : null}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
};
