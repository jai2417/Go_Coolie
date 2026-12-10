import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../../services/api';
import type { Booking } from '../../types';

interface EarningsResponse {
  summary: {
    today_earnings: number;
    week_earnings: number;
    month_earnings: number;
    total_earnings: number;
    pending_earnings?: number;
    total_paid_jobs: number;
  };
  recentJobs: (Booking & {
    commission_amount?: number;
    net_worker_amount?: number;
    rating?: number | null;
  })[];
  weeklyBreakdown: { day_label: string; amount: number }[];
}

export const WorkerEarningsPage: React.FC = () => {
  const [data, setData] = useState<EarningsResponse | null>(null);

  useEffect(() => {
    apiRequest<EarningsResponse>('/workers/earnings')
      .then(setData)
      .catch(() => undefined);
  }, []);

  const maxDay = Math.max(
    1,
    ...(data?.weeklyBreakdown.map((d) => Number(d.amount || 0)) || [1])
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-fade-up">
      <div className="rounded-xl bg-gradient-to-br from-charcoal to-[#3A3020] text-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs text-white/60 uppercase font-bold">Total Month Paid Earnings</div>
            <div className="font-mono-num text-4xl font-bold text-gold-medium mt-1">
              ₹{Number(data?.summary.month_earnings || 0).toFixed(0)}
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-white/60 uppercase font-bold">Pending Settlement</div>
            <div className="font-mono-num text-2xl font-bold text-orange-300 mt-1">
              ₹{Number(data?.summary.pending_earnings || 0).toFixed(0)}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 mt-5 text-center">
          <div className="bg-white/10 rounded-lg p-3">
            <div className="font-mono-num text-lg font-bold text-gold-medium">
              ₹{Number(data?.summary.today_earnings || 0).toFixed(0)}
            </div>
            <div className="text-[10px] uppercase text-white/60">Today</div>
          </div>
          <div className="bg-white/10 rounded-lg p-3">
            <div className="font-mono-num text-lg font-bold">
              ₹{Number(data?.summary.week_earnings || 0).toFixed(0)}
            </div>
            <div className="text-[10px] uppercase text-white/60">This Week</div>
          </div>
          <div className="bg-white/10 rounded-lg p-3">
            <div className="font-mono-num text-lg font-bold text-emerald-300">
              {data?.summary.total_paid_jobs || 0}
            </div>
            <div className="text-[10px] uppercase text-white/60">Paid Jobs</div>
          </div>
        </div>
      </div>

      <div className="gc-card p-5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-mid mb-4">
          Last 7 Days Paid Breakdown
        </h3>
        {!data?.weeklyBreakdown.length ? (
          <div className="text-xs text-muted py-6 text-center">
            Completed job payouts will chart here automatically.
          </div>
        ) : (
          <div className="flex items-end gap-3 h-32">
            {data.weeklyBreakdown.map((d, i) => {
              const pct = Math.max(10, Math.round((Number(d.amount) / maxDay) * 100));
              return (
                <div key={i} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                  <div className="text-[10px] font-mono-num text-mid">₹{Number(d.amount)}</div>
                  <div className="w-full bg-parchment rounded-t h-24 flex items-end overflow-hidden">
                    <div className="w-full bg-gold rounded-t" style={{ height: `${pct}%` }} />
                  </div>
                  <div className="text-[11px] font-bold text-charcoal">{d.day_label}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="gc-card p-5 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
          Completed Job History
        </h3>
        {!data?.recentJobs.length ? (
          <div className="text-xs text-muted py-4">No completed jobs yet.</div>
        ) : (
          data.recentJobs.map((j) => (
            <Link
              key={j.id}
              to={`/worker/jobs/${j.id}`}
              className="flex items-center justify-between border-b border-border pb-2.5 last:border-none hover:bg-parchment/60 rounded px-2 py-1 transition-colors"
            >
              <div>
                <div className="text-sm font-bold text-charcoal">
                  {j.service_icon} #{j.id} · {j.service_name || j.custom_service || j.service_slug}
                </div>
                <div className="text-xs text-mid">
                  {j.worker_completed_at
                    ? new Date(j.worker_completed_at).toLocaleString()
                    : ''}{' '}
                  · {j.payment_status ? j.payment_status.replace(/_/g, ' ') : 'PENDING'}
                </div>
              </div>
              <div className="text-right">
                <div className="font-mono-num text-sm font-bold text-sage">
                  ₹{j.net_worker_amount ?? j.total_amount}
                </div>
                {Number(j.commission_amount || 0) > 0 && (
                  <div className="text-[10px] text-muted font-mono-num">
                    Gross ₹{j.total_amount}
                  </div>
                )}
              </div>
            </Link>
          ))
        )}
      </div>
    </div>
  );
};
