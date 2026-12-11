import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest, openProtectedDocument } from '../../services/api';
import { useToast } from '../../hooks/useToast';
import type { Booking, Complaint, CustomerProfile, ServiceCategory, WorkerProfile } from '../../types';
import { BookingStatusBadge } from '../../components/BookingStatusBadge';
import { ChangePasswordCard } from '../../components/ChangePasswordCard';

type AdminTab =
  | 'analytics'
  | 'workers'
  | 'customers'
  | 'bookings'
  | 'services'
  | 'complaints'
  | 'security';

interface AdminStats {
  total_customers: number;
  total_workers: number;
  pending_verifications: number;
  verified_workers: number;
  total_bookings: number;
  active_bookings: number;
  completed_bookings: number;
  open_complaints: number;
  gross_revenue: number;
  total_commission: number;
}

export const AdminDashboardPage: React.FC = () => {
  const { toast } = useToast();
  const [tab, setTab] = useState<AdminTab>('analytics');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [commissionPct, setCommissionPct] = useState('0');
  const [workers, setWorkers] = useState<WorkerProfile[]>([]);
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [services, setServices] = useState<ServiceCategory[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);

  // New service form
  const [svcSlug, setSvcSlug] = useState('');
  const [svcName, setSvcName] = useState('');
  const [svcIcon, setSvcIcon] = useState('🔧');
  const [svcDesc, setSvcDesc] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [stRes, wRes, cRes, bRes, sRes, cmpRes] = await Promise.all([
        apiRequest<{ stats: AdminStats; settings: Record<string, string> }>('/admin/stats'),
        apiRequest<{ workers: WorkerProfile[] }>('/admin/workers'),
        apiRequest<{ customers: CustomerProfile[] }>('/admin/customers'),
        apiRequest<{ bookings: Booking[] }>('/admin/bookings'),
        apiRequest<{ services: ServiceCategory[] }>('/admin/services'),
        apiRequest<{ complaints: Complaint[] }>('/admin/complaints'),
      ]);
      setStats(stRes.stats);
      setCommissionPct(stRes.settings.commission_percent || '0');
      setWorkers(wRes.workers);
      setCustomers(cRes.customers);
      setBookings(bRes.bookings);
      setServices(sRes.services);
      setComplaints(cmpRes.complaints);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load admin data', 'error');
    }
  }, [toast]);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ stats: AdminStats; settings: Record<string, string> }>('/admin/stats'),
      apiRequest<{ workers: WorkerProfile[] }>('/admin/workers'),
      apiRequest<{ customers: CustomerProfile[] }>('/admin/customers'),
      apiRequest<{ bookings: Booking[] }>('/admin/bookings'),
      apiRequest<{ services: ServiceCategory[] }>('/admin/services'),
      apiRequest<{ complaints: Complaint[] }>('/admin/complaints'),
    ])
      .then(([stRes, wRes, cRes, bRes, sRes, cmpRes]) => {
        if (!active) return;
        setStats(stRes.stats);
        setCommissionPct(stRes.settings.commission_percent || '0');
        setWorkers(wRes.workers);
        setCustomers(cRes.customers);
        setBookings(bRes.bookings);
        setServices(sRes.services);
        setComplaints(cmpRes.complaints);
      })
      .catch((err) => {
        if (active) toast(err instanceof Error ? err.message : 'Failed to load admin data', 'error');
      });
    return () => {
      active = false;
    };
  }, [toast]);

  async function handleVerifyWorker(workerId: number, status: 'APPROVED' | 'REJECTED' | 'NEEDS_RESUBMISSION') {
    const note =
      status === 'APPROVED' ? 'Verified by admin' : 'Please re-upload clear identity documents';
    try {
      await apiRequest(`/admin/workers/${workerId}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ verification_status: status, note }),
      });
      toast(`Worker marked ${status}`, 'success');
      void loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Update failed', 'error');
    }
  }

  async function handleSaveCommission(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ commission_percent: Number(commissionPct) }),
      });
      toast('Commission rate updated', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update commission', 'error');
    }
  }

  async function handleAddService(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<{ services: ServiceCategory[] }>('/admin/services', {
        method: 'POST',
        body: JSON.stringify({
          slug: svcSlug.trim(),
          name: svcName.trim(),
          icon: svcIcon.trim() || '🔧',
          description: svcDesc.trim(),
        }),
      });
      setServices(res.services);
      setSvcSlug('');
      setSvcName('');
      setSvcDesc('');
      toast('Service category added', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to add service', 'error');
    }
  }

  async function handleToggleService(id: number, active: boolean) {
    const res = await apiRequest<{ services: ServiceCategory[] }>(`/admin/services/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: active }),
    });
    setServices(res.services);
  }

  async function handleResolveComplaint(id: number, status: 'IN_REVIEW' | 'RESOLVED' | 'DISMISSED') {
    await apiRequest(`/admin/complaints/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, admin_notes: `Marked ${status} by Admin` }),
    });
    toast(`Complaint ${status}`, 'success');
    void loadAll();
  }

  async function toggleUserActive(kind: 'customers' | 'workers', id: number, nextActive: boolean) {
    await apiRequest(`/admin/${kind}/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: nextActive }),
    });
    toast('Account status updated', 'info');
    void loadAll();
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fade-up">
      {/* Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['analytics', 'Analytics & Commission'],
            ['workers', `Workers & Verification (${stats?.pending_verifications || 0} pending)`],
            ['customers', `Customers (${customers.length})`],
            ['bookings', `Bookings (${bookings.length})`],
            ['services', 'Service Categories'],
            ['complaints', `Disputes (${stats?.open_complaints || 0} open)`],
            ['security', 'Account & Security'],
          ] as [AdminTab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-4 py-2 rounded-full text-xs font-bold border transition-colors ${
              tab === key
                ? 'bg-gold border-gold text-white'
                : 'bg-white border-border text-charcoal hover:border-gold'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'analytics' && stats && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="gc-card p-4">
              <div className="text-[11px] font-bold uppercase text-mid">Customers</div>
              <div className="font-mono-num text-2xl font-bold text-walnut mt-1">
                {stats.total_customers}
              </div>
            </div>
            <div className="gc-card p-4">
              <div className="text-[11px] font-bold uppercase text-mid">Workers (Verified)</div>
              <div className="font-mono-num text-2xl font-bold text-sage mt-1">
                {stats.total_workers} ({stats.verified_workers})
              </div>
            </div>
            <div className="gc-card p-4">
              <div className="text-[11px] font-bold uppercase text-mid">Total Bookings</div>
              <div className="font-mono-num text-2xl font-bold text-charcoal mt-1">
                {stats.total_bookings}
              </div>
            </div>
            <div className="gc-card p-4">
              <div className="text-[11px] font-bold uppercase text-mid">Gross Volume</div>
              <div className="font-mono-num text-2xl font-bold text-gold-dark mt-1">
                ₹{Number(stats.gross_revenue || 0).toFixed(0)}
              </div>
            </div>
          </div>

          <form onSubmit={handleSaveCommission} className="gc-card p-5 max-w-md space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
              Platform Commission Management
            </h3>
            <p className="text-xs text-mid">
              Current Commission Collected: ₹{Number(stats.total_commission || 0).toFixed(2)}
            </p>
            <div className="flex gap-2">
              <input
                type="number"
                min={0}
                max={50}
                step="0.5"
                className="gc-input font-mono-num"
                value={commissionPct}
                onChange={(e) => setCommissionPct(e.target.value)}
              />
              <button type="submit" className="gc-btn-gold px-5 text-xs shrink-0">
                Save %
              </button>
            </div>
          </form>
        </div>
      )}

      {tab === 'workers' && (
        <div className="space-y-4">
          {workers.map((w) => (
            <div key={w.id} className="gc-card p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="text-base font-bold text-charcoal">
                    {w.full_name} ·{' '}
                    <span className="text-xs font-semibold text-mid">
                      {w.custom_profession || w.service_name || w.primary_service_slug}
                    </span>
                  </div>
                  <div className="text-xs text-mid mt-0.5">
                    {w.email} · {w.phone || 'No phone'} · ₹{w.hourly_rate}/hr ·{' '}
                    {w.city_area || 'Area unset'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold px-3 py-1 rounded-full bg-gold-light text-walnut">
                    {w.verification_status}
                  </span>
                  <button
                    onClick={() => toggleUserActive('workers', w.id, !w.is_active)}
                    className="text-xs font-bold px-3 py-1 rounded border border-border"
                  >
                    {w.is_active ? 'Deactivate' : 'Activate'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {w.documents && w.documents.length > 0 ? (
                  w.documents.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() =>
                        void openProtectedDocument(d.id).catch((err) =>
                          toast(err instanceof Error ? err.message : 'Unable to open document', 'error')
                        )
                      }
                      className="text-xs bg-parchment border border-border px-3 py-1.5 rounded-md hover:border-gold"
                    >
                      📄 {d.doc_type} ({d.status})
                    </button>
                  ))
                ) : (
                  <span className="text-xs text-muted">No documents uploaded yet</span>
                )}
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  onClick={() => handleVerifyWorker(w.id, 'APPROVED')}
                  className="gc-btn-sage px-4 py-2 text-xs"
                >
                  ✓ Approve Verification
                </button>
                <button
                  onClick={() => handleVerifyWorker(w.id, 'NEEDS_RESUBMISSION')}
                  className="px-4 py-2 rounded-md border border-gold text-walnut text-xs font-bold bg-gold-light"
                >
                  Request Resubmission
                </button>
                <button
                  onClick={() => handleVerifyWorker(w.id, 'REJECTED')}
                  className="px-4 py-2 rounded-md border border-terra text-terra text-xs font-bold bg-terra-light"
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'customers' && (
        <div className="gc-card overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-parchment text-mid uppercase">
              <tr>
                <th className="p-3">Customer</th>
                <th className="p-3">Phone</th>
                <th className="p-3">Status</th>
                <th className="p-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {customers.map((c) => (
                <tr key={c.id}>
                  <td className="p-3">
                    <div className="font-bold text-charcoal">{c.full_name}</div>
                    <div className="text-muted">{c.email}</div>
                  </td>
                  <td className="p-3 font-mono-num">{c.phone || '—'}</td>
                  <td className="p-3">{c.is_active ? 'Active' : 'Disabled'}</td>
                  <td className="p-3">
                    <button
                      onClick={() => toggleUserActive('customers', c.id, !c.is_active)}
                      className="px-3 py-1 rounded border border-border font-semibold"
                    >
                      {c.is_active ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'bookings' && (
        <div className="space-y-3">
          {bookings.map((b) => (
            <div key={b.id} className="gc-card p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-bold text-charcoal">
                  #{b.id} · {b.service_name || b.custom_service}
                </div>
                <div className="text-xs text-mid">
                  Customer: {b.customer_name} · Worker: {b.worker_name || 'Unassigned'} ·{' '}
                  {b.address_text}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <BookingStatusBadge status={b.status} />
                <span className="font-mono-num text-sm font-bold text-walnut">
                  ₹{b.total_amount > 0 ? b.total_amount : b.quoted_amount || 0}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'services' && (
        <div className="grid md:grid-cols-2 gap-6">
          <div className="gc-card p-5 space-y-2.5">
            <h3 className="text-xs font-bold uppercase text-mid mb-2">Service Categories</h3>
            {services.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between border-b border-border pb-2 last:border-none"
              >
                <div className="text-sm font-semibold">
                  {s.icon} {s.name} <span className="text-xs text-muted">({s.slug})</span>
                </div>
                <button
                  onClick={() => handleToggleService(s.id, !s.is_active)}
                  className={`px-3 py-1 rounded text-xs font-bold ${
                    s.is_active ? 'bg-sage-light text-sage-d' : 'bg-terra-light text-terra'
                  }`}
                >
                  {s.is_active ? 'Active' : 'Disabled'}
                </button>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddService} className="gc-card p-5 space-y-3 h-fit">
            <h3 className="text-xs font-bold uppercase text-mid">Add Service Category</h3>
            <input
              required
              className="gc-input text-xs"
              placeholder="Slug (e.g. solar)"
              value={svcSlug}
              onChange={(e) => setSvcSlug(e.target.value)}
            />
            <input
              required
              className="gc-input text-xs"
              placeholder="Display Name (e.g. Solar Maintenance)"
              value={svcName}
              onChange={(e) => setSvcName(e.target.value)}
            />
            <input
              className="gc-input text-xs"
              placeholder="Emoji Icon (e.g. ☀️)"
              value={svcIcon}
              onChange={(e) => setSvcIcon(e.target.value)}
            />
            <input
              className="gc-input text-xs"
              placeholder="Description"
              value={svcDesc}
              onChange={(e) => setSvcDesc(e.target.value)}
            />
            <button type="submit" className="gc-btn-gold w-full py-2.5 text-xs">
              Add Category
            </button>
          </form>
        </div>
      )}

      {tab === 'complaints' && (
        <div className="space-y-3">
          {complaints.length === 0 ? (
            <div className="gc-card p-6 text-center text-xs text-mid">No complaints filed.</div>
          ) : (
            complaints.map((c) => (
              <div key={c.id} className="gc-card p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-bold text-charcoal">
                    #{c.id} · {c.subject}
                  </div>
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-gold-light text-walnut">
                    {c.status}
                  </span>
                </div>
                <p className="text-xs text-mid">
                  Raised by {c.raised_by_role} #{c.raised_by_id}: {c.description}
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleResolveComplaint(c.id, 'IN_REVIEW')}
                    className="px-3 py-1.5 rounded border border-border text-xs font-bold"
                  >
                    Mark In Review
                  </button>
                  <button
                    onClick={() => handleResolveComplaint(c.id, 'RESOLVED')}
                    className="gc-btn-sage px-3 py-1.5 text-xs"
                  >
                    Resolve
                  </button>
                  <button
                    onClick={() => handleResolveComplaint(c.id, 'DISMISSED')}
                    className="px-3 py-1.5 rounded border border-terra text-terra text-xs font-bold"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'security' && (
        <div className="max-w-md">
          <ChangePasswordCard />
        </div>
      )}
    </div>
  );
};
