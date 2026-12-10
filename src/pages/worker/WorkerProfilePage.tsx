import React, { useEffect, useMemo, useState } from 'react';
import { LocateFixed, Upload } from 'lucide-react';
import { apiRequest, openProtectedDocument } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { MobileOtpVerifier } from '../../components/MobileOtpVerifier';
import type {
  Complaint,
  ServiceCategory,
  WorkerAvailabilitySlot,
  WorkerDocument,
  WorkerOfferedService,
  WorkerProfile,
} from '../../types';
import { LeafletMap } from '../../components/LeafletMap';

const DOC_SLOTS: { type: WorkerDocument['doc_type']; label: string; required?: boolean }[] = [
  { type: 'AADHAAR_FRONT', label: 'Aadhaar / ID Front', required: true },
  { type: 'AADHAAR_BACK', label: 'Aadhaar / ID Back', required: true },
  { type: 'SELFIE_WITH_ID', label: 'Selfie with ID', required: true },
  { type: 'EXPERIENCE_CERT', label: 'Experience Certificate' },
  { type: 'SKILL_PROOF', label: 'Skill Proof / License' },
];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const WorkerProfilePage: React.FC = () => {
  const { updateLocalUser } = useAuth();
  const { toast } = useToast();

  const [services, setServices] = useState<ServiceCategory[]>([]);
  const [worker, setWorker] = useState<WorkerProfile | null>(null);
  const [docs, setDocs] = useState<WorkerDocument[]>([]);
  const [extraServices, setExtraServices] = useState<Record<string, { enabled: boolean; rate: string }>>({});
  const [slots, setSlots] = useState<WorkerAvailabilitySlot[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);

  const [professionSearch, setProfessionSearch] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [cityArea, setCityArea] = useState('');
  const [serviceSlug, setServiceSlug] = useState('ac');
  const [customProfession, setCustomProfession] = useState('');
  const [expLevel, setExpLevel] = useState<'Beginner' | 'Skilled' | 'Expert'>('Skilled');
  const [expYears, setExpYears] = useState('2');
  const [radiusKm, setRadiusKm] = useState('5');
  const [hourlyRate, setHourlyRate] = useState('350');
  const [upiId, setUpiId] = useState('');
  const [bio, setBio] = useState('');
  const [coords, setCoords] = useState<[number, number]>([13.085, 80.2101]);
  const [saving, setSaving] = useState(false);

  const [compSubject, setCompSubject] = useState('');
  const [compDesc, setCompDesc] = useState('');

  useEffect(() => {
    Promise.all([
      apiRequest<{ services: ServiceCategory[] }>('/services'),
      apiRequest<{ worker: WorkerProfile; documents: WorkerDocument[] }>('/workers/profile'),
      apiRequest<{ services: WorkerOfferedService[] }>('/workers/me/services').catch(() => ({
        services: [] as WorkerOfferedService[],
      })),
      apiRequest<{ slots: WorkerAvailabilitySlot[] }>('/workers/me/availability').catch(() => ({
        slots: [] as WorkerAvailabilitySlot[],
      })),
      apiRequest<{ complaints: Complaint[] }>('/complaints/mine').catch(() => ({
        complaints: [] as Complaint[],
      })),
    ])
      .then(([sRes, wRes, msRes, avRes, cmpRes]) => {
        setServices(sRes.services);
        setWorker(wRes.worker);
        setDocs(wRes.documents);
        setComplaints(cmpRes.complaints);
        setFullName(wRes.worker.full_name || '');
        setPhone(wRes.worker.phone || '');
        setCityArea(wRes.worker.city_area || '');
        setServiceSlug(wRes.worker.primary_service_slug || 'ac');
        setCustomProfession(wRes.worker.custom_profession || '');
        setExpLevel(wRes.worker.experience_level || 'Skilled');
        setExpYears(String(wRes.worker.experience_years ?? 1));
        setRadiusKm(String(wRes.worker.service_radius_km ?? 5));
        setHourlyRate(String(wRes.worker.hourly_rate ?? 350));
        setUpiId(wRes.worker.upi_id || '');
        setBio(wRes.worker.bio || '');
        if (wRes.worker.latitude && wRes.worker.longitude) {
          setCoords([Number(wRes.worker.latitude), Number(wRes.worker.longitude)]);
        }

        const svcMap: Record<string, { enabled: boolean; rate: string }> = {};
        for (const ms of msRes.services) {
          svcMap[ms.slug] = {
            enabled: Boolean(ms.is_active),
            rate: ms.quoted_rate != null ? String(ms.quoted_rate) : String(wRes.worker.hourly_rate || 350),
          };
        }
        setExtraServices(svcMap);

        if (avRes.slots.length > 0) {
          setSlots(avRes.slots);
        } else {
          setSlots(
            [1, 2, 3, 4, 5, 6].map((day) => ({
              available_date: null,
              weekday: day,
              start_time: '09:00',
              end_time: '19:00',
              is_available: 1,
            }))
          );
        }
      })
      .catch(() => undefined);
  }, []);

  const filteredServices = useMemo(() => {
    const q = professionSearch.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) => s.name.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q)
    );
  }, [professionSearch, services]);

  function handleUseGps() {
    if (!navigator.geolocation) {
      toast('Geolocation is not supported by your browser', 'warning');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords([
          Number(pos.coords.latitude.toFixed(6)),
          Number(pos.coords.longitude.toFixed(6)),
        ]);
        toast('Location pinned to your current GPS coordinates!', 'success');
      },
      () => toast('Unable to access GPS location. Click the map to set manually.', 'warning')
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ worker: WorkerProfile }>('/workers/profile', {
        method: 'PUT',
        body: JSON.stringify({
          full_name: fullName.trim(),
          phone: phone.trim(),
          city_area: cityArea.trim(),
          primary_service_slug: serviceSlug,
          custom_profession: serviceSlug === 'other' ? customProfession.trim() : null,
          experience_level: expLevel,
          experience_years: Number(expYears || 1),
          service_radius_km: Number(radiusKm || 5),
          hourly_rate: Number(hourlyRate || 350),
          upi_id: upiId.trim() || null,
          bio: bio.trim(),
          latitude: coords[0],
          longitude: coords[1],
        }),
      });
      setWorker(res.worker);
      updateLocalUser(res.worker);
      toast('Worker profile updated!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveOfferedServices() {
    const payload = services.map((s) => {
      const entry = extraServices[s.slug];
      const isPrimary = s.slug === serviceSlug;
      return {
        slug: s.slug,
        is_active: isPrimary ? true : Boolean(entry?.enabled),
        quoted_rate: entry?.rate ? Number(entry.rate) : Number(hourlyRate || 350),
      };
    });
    try {
      await apiRequest('/workers/me/services', {
        method: 'PUT',
        body: JSON.stringify({ services: payload }),
      });
      toast('Offered services & rates saved!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save offered services', 'error');
    }
  }

  async function handleSaveAvailability() {
    try {
      const res = await apiRequest<{ slots: WorkerAvailabilitySlot[] }>('/workers/me/availability', {
        method: 'PUT',
        body: JSON.stringify({ slots }),
      });
      setSlots(res.slots);
      toast('Weekly availability schedule saved!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save availability', 'error');
    }
  }

  async function handleDocUpload(docType: WorkerDocument['doc_type'], file?: File) {
    if (!file) return;
    const form = new FormData();
    form.append('doc_type', docType);
    form.append('file', file);
    try {
      const res = await apiRequest<{ documents: WorkerDocument[] }>('/workers/documents', {
        method: 'POST',
        body: form,
      });
      setDocs(res.documents);
      toast(`${docType} uploaded for verification`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Document upload failed', 'error');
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
      toast(err instanceof Error ? err.message : 'Failed to submit ticket', 'error');
    }
  }

  return (
    <div className="max-w-5xl mx-auto grid md:grid-cols-2 gap-6 animate-fade-up">
      <form onSubmit={handleSave} className="gc-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl text-walnut">Worker Profile &amp; Rates</h2>
          <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-gold-light text-walnut">
            Status: {worker?.verification_status || 'PENDING'}
          </span>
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
          verifiedCountryCode={worker?.phone_country_code}
          verifiedPhone={worker?.phone}
          isVerified={Boolean(worker?.mobile_verified)}
          onVerified={(updated) => {
            const w = updated as WorkerProfile;
            setWorker(w);
            setPhone(w.phone || '');
            updateLocalUser(w);
          }}
        />

        <div>
          <label className="block text-[11px] font-bold uppercase text-mid mb-1">
            Default Hourly / Base Rate (₹) *
          </label>
          <input
            required
            type="number"
            min={50}
            className="gc-input font-mono-num"
            value={hourlyRate}
            onChange={(e) => setHourlyRate(e.target.value)}
          />
        </div>

        {/* Searchable Profession Dropdown + Other custom input */}
        <div className="space-y-2 p-3 rounded-lg bg-parchment border border-border">
          <label className="block text-[11px] font-bold uppercase text-mid">
            Primary Profession (Searchable) *
          </label>
          <input
            className="gc-input py-2 text-xs"
            placeholder="Filter professions..."
            value={professionSearch}
            onChange={(e) => setProfessionSearch(e.target.value)}
          />
          <select
            className="gc-input"
            value={serviceSlug}
            onChange={(e) => setServiceSlug(e.target.value)}
          >
            {filteredServices.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.icon} {s.name}
              </option>
            ))}
            {!filteredServices.some((s) => s.slug === 'other') && (
              <option value="other">🛠️ Other Household Services</option>
            )}
          </select>

          {serviceSlug === 'other' && (
            <input
              required
              className="gc-input text-xs"
              placeholder="Enter custom profession *"
              value={customProfession}
              onChange={(e) => setCustomProfession(e.target.value)}
            />
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">
              Experience Level
            </label>
            <select
              className="gc-input"
              value={expLevel}
              onChange={(e) => setExpLevel(e.target.value as 'Beginner' | 'Skilled' | 'Expert')}
            >
              <option value="Beginner">Beginner (0-1 yr)</option>
              <option value="Skilled">Skilled (1-3 yrs)</option>
              <option value="Expert">Expert (3+ yrs)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">
              Years of Experience
            </label>
            <input
              type="number"
              min={0}
              max={60}
              className="gc-input"
              value={expYears}
              onChange={(e) => setExpYears(e.target.value)}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">
              City / Base Area
            </label>
            <input
              className="gc-input"
              value={cityArea}
              onChange={(e) => setCityArea(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">UPI ID</label>
            <input
              className="gc-input"
              placeholder="name@upi"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
            />
          </div>
        </div>

        <div>
          <div className="flex justify-between text-[11px] font-bold uppercase text-mid mb-1">
            <span>Service Radius</span>
            <span className="text-gold">{radiusKm} km</span>
          </div>
          <input
            type="range"
            min={1}
            max={25}
            value={radiusKm}
            onChange={(e) => setRadiusKm(e.target.value)}
            className="w-full accent-gold"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase text-mid">Base Map Location</span>
            <button
              type="button"
              onClick={handleUseGps}
              className="inline-flex items-center gap-1 text-xs font-bold text-gold hover:underline"
            >
              <LocateFixed className="w-3.5 h-3.5" /> Use GPS
            </button>
          </div>
          <LeafletMap
            center={coords}
            zoom={12}
            heightClass="h-44"
            radiusKm={Number(radiusKm)}
            onPickLocation={(lat, lng) => setCoords([lat, lng])}
            markers={[{ id: 'base', lat: coords[0], lng: coords[1], title: 'Home Base', emoji: '👨‍🔧' }]}
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold uppercase text-mid mb-1">Bio</label>
          <textarea
            rows={2}
            className="gc-input text-xs"
            value={bio}
            onChange={(e) => setBio(e.target.value)}
          />
        </div>

        <button type="submit" disabled={saving} className="gc-btn-gold w-full py-3 text-xs">
          {saving ? 'Saving...' : 'Save Worker Profile'}
        </button>
      </form>

      {/* Right Column: Docs, Multi-Service Rates, Weekly Availability, Support */}
      <div className="space-y-5">
        <div className="gc-card p-5 space-y-4">
          <div>
            <h2 className="font-display text-xl text-walnut">Identity &amp; Skill Verification</h2>
            <p className="text-xs text-mid mt-1">
              Upload your ID and skill certificates for Admin review.
            </p>
            {worker?.verification_note && (
              <div className="mt-2 p-2.5 rounded-md bg-terra-light text-terra text-xs font-semibold">
                Admin Note: {worker.verification_note}
              </div>
            )}
          </div>

          <div className="space-y-3">
            {DOC_SLOTS.map((slot) => {
              const existing = docs.find((d) => d.doc_type === slot.type);
              return (
                <div
                  key={slot.type}
                  className="p-3.5 rounded-lg border border-border bg-parchment/50 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-charcoal">
                      {slot.label} {slot.required ? '*' : '(Optional)'}
                    </div>
                    {existing ? (
                      <div className="text-[11px] mt-0.5">
                        <span
                          className={`font-bold ${
                            existing.status === 'APPROVED'
                              ? 'text-sage'
                              : existing.status === 'REJECTED'
                              ? 'text-terra'
                              : 'text-gold-dark'
                          }`}
                        >
                          {existing.status}
                        </span>{' '}
                        ·{' '}
                        <button
                          type="button"
                          onClick={() =>
                            void openProtectedDocument(existing.id).catch((err) =>
                              toast(err instanceof Error ? err.message : 'Unable to open document', 'error')
                            )
                          }
                          className="underline text-walnut font-semibold"
                        >
                          {existing.file_name}
                        </button>
                        {existing.rejection_reason && (
                          <div className="text-terra">{existing.rejection_reason}</div>
                        )}
                      </div>
                    ) : (
                      <div className="text-[11px] text-muted">Not uploaded yet</div>
                    )}
                  </div>

                  <label className="gc-btn-gold px-3 py-2 text-[11px] inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                    <Upload className="w-3.5 h-3.5" /> {existing ? 'Replace' : 'Upload'}
                    <input
                      type="file"
                      accept="image/*,.pdf"
                      className="hidden"
                      onChange={(e) => handleDocUpload(slot.type, e.target.files?.[0])}
                    />
                  </label>
                </div>
              );
            })}
          </div>
        </div>

        {/* Multi-Service & Per-Service Rate Configuration */}
        <div className="gc-card p-5 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
            Additional Services &amp; Per-Service Rates
          </h3>
          <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
            {services.map((s) => {
              const isPrimary = s.slug === serviceSlug;
              const entry = extraServices[s.slug] || {
                enabled: isPrimary,
                rate: hourlyRate || '350',
              };
              return (
                <div
                  key={s.slug}
                  className="flex items-center justify-between gap-2 p-2 rounded border border-border bg-parchment/40 text-xs"
                >
                  <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                    <input
                      type="checkbox"
                      disabled={isPrimary}
                      checked={isPrimary || entry.enabled}
                      onChange={(e) =>
                        setExtraServices((prev) => ({
                          ...prev,
                          [s.slug]: {
                            enabled: e.target.checked,
                            rate: entry.rate,
                          },
                        }))
                      }
                      className="accent-gold"
                    />
                    <span className="truncate font-semibold text-charcoal">
                      {s.icon} {s.name} {isPrimary ? '(Primary)' : ''}
                    </span>
                  </label>
                  <input
                    type="number"
                    min={50}
                    className="gc-input py-1 px-2 w-24 text-xs font-mono-num"
                    value={entry.rate}
                    onChange={(e) =>
                      setExtraServices((prev) => ({
                        ...prev,
                        [s.slug]: {
                          enabled: isPrimary || entry.enabled,
                          rate: e.target.value,
                        },
                      }))
                    }
                  />
                </div>
              );
            })}
          </div>
          <button
            type="button"
            onClick={handleSaveOfferedServices}
            className="gc-btn-gold w-full py-2.5 text-xs"
          >
            Save Offered Services &amp; Rates
          </button>
        </div>

        {/* Weekly Availability Slots */}
        <div className="gc-card p-5 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-mid">
            Weekly Working Hours
          </h3>
          <div className="space-y-2">
            {slots.map((slot, idx) => (
              <div
                key={idx}
                className="flex items-center gap-2 text-xs bg-parchment/50 p-2 rounded border border-border"
              >
                <span className="w-10 font-bold text-charcoal">
                  {slot.weekday != null ? WEEKDAYS[slot.weekday] : 'Day'}
                </span>
                <input
                  type="time"
                  className="gc-input py-1 px-2 text-xs"
                  value={slot.start_time.slice(0, 5)}
                  onChange={(e) =>
                    setSlots((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, start_time: e.target.value } : item))
                    )
                  }
                />
                <span className="text-muted">to</span>
                <input
                  type="time"
                  className="gc-input py-1 px-2 text-xs"
                  value={slot.end_time.slice(0, 5)}
                  onChange={(e) =>
                    setSlots((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, end_time: e.target.value } : item))
                    )
                  }
                />
                <input
                  type="checkbox"
                  checked={Boolean(slot.is_available)}
                  onChange={(e) =>
                    setSlots((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, is_available: e.target.checked ? 1 : 0 } : item
                      )
                    )
                  }
                  className="accent-sage"
                />
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={handleSaveAvailability}
            className="gc-btn-sage w-full py-2.5 text-xs"
          >
            Save Availability Schedule
          </button>
        </div>

        {/* Worker Support & Disputes */}
        <form onSubmit={handleComplaint} className="gc-card p-5 space-y-2.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-mid">
            Help &amp; Support Tickets ({complaints.length})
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
                  {c.admin_notes && <div className="text-[11px] text-mid mt-0.5">Admin: {c.admin_notes}</div>}
                </div>
              ))}
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
