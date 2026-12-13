import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Upload } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { MobileOtpVerifier } from '../../components/MobileOtpVerifier';
import type { ServiceCategory, WorkerDocument, WorkerProfile } from '../../types';
import { LeafletMap } from '../../components/LeafletMap';

const DOC_SLOTS: { type: WorkerDocument['doc_type']; label: string; icon: string; required?: boolean }[] = [
  { type: 'AADHAAR_FRONT', label: 'Aadhaar Card — Front', icon: '🪪', required: true },
  { type: 'AADHAAR_BACK', label: 'Aadhaar Card — Back', icon: '📷', required: true },
  { type: 'SELFIE_WITH_ID', label: 'Selfie with Aadhaar', icon: '🤳', required: true },
  { type: 'EXPERIENCE_CERT', label: 'Experience Certificate', icon: '📜' },
  { type: 'SKILL_PROOF', label: 'Skill Certificate / License', icon: '🏅' },
];

export const WorkerOnboardingPage: React.FC = () => {
  const { updateLocalUser } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  // 1..4 = V2 4-step registration, 5 = wdocs, 6 = wpending
  const [step, setStep] = useState(1);
  const [services, setServices] = useState<ServiceCategory[]>([]);
  const [docs, setDocs] = useState<WorkerDocument[]>([]);

  const [fullName, setFullName] = useState('');
  const [dob, setDob] = useState('1994-05-15');
  const [gender, setGender] = useState('Male');
  const [phone, setPhone] = useState('');
  const [cityArea, setCityArea] = useState('');

  const [professionSearch, setProfessionSearch] = useState('');
  const [serviceSlug, setServiceSlug] = useState('ac');
  const [customProfession, setCustomProfession] = useState('');
  const [expLevel, setExpLevel] = useState<'Beginner' | 'Skilled' | 'Expert'>('Skilled');
  const [expYears, setExpYears] = useState('2');

  const [radiusKm, setRadiusKm] = useState(5);
  const [homeAddress, setHomeAddress] = useState('Anna Nagar West, Chennai');
  const [coords, setCoords] = useState<[number, number]>([13.085, 80.2101]);

  const [bio, setBio] = useState('');
  const [hourlyRate, setHourlyRate] = useState('350');
  const [upiId, setUpiId] = useState('');
  const [availableNow, setAvailableNow] = useState(false);
  const [workerProfile, setWorkerProfile] = useState<WorkerProfile | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([
      apiRequest<{ services: ServiceCategory[] }>('/services'),
      apiRequest<{ worker: WorkerProfile; documents: WorkerDocument[] }>('/workers/profile'),
    ])
      .then(([sRes, wRes]) => {
        setServices(sRes.services);
        setDocs(wRes.documents);
        setWorkerProfile(wRes.worker);
        setAvailableNow(Boolean(wRes.worker.is_available && wRes.worker.mobile_verified));
        setFullName(wRes.worker.full_name || '');
        setPhone(wRes.worker.phone || '');
        setCityArea(wRes.worker.city_area || '');
        setServiceSlug(wRes.worker.primary_service_slug || 'ac');
        setCustomProfession(wRes.worker.custom_profession || '');
        setExpLevel(wRes.worker.experience_level || 'Skilled');
        setExpYears(String(wRes.worker.experience_years ?? 2));
        setRadiusKm(Number(wRes.worker.service_radius_km ?? 5));
        setHomeAddress(wRes.worker.home_address || wRes.worker.city_area || '');
        setBio(wRes.worker.bio || '');
        setHourlyRate(String(wRes.worker.hourly_rate ?? 350));
        setUpiId(wRes.worker.upi_id || '');
        if (wRes.worker.latitude && wRes.worker.longitude) {
          setCoords([Number(wRes.worker.latitude), Number(wRes.worker.longitude)]);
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

  async function saveProfileAndProceed(nextStep: number) {
    setSaving(true);
    try {
      const res = await apiRequest<{ worker: WorkerProfile }>('/workers/profile', {
        method: 'PUT',
        body: JSON.stringify({
          full_name: fullName.trim(),
          dob,
          gender,
          phone: phone.trim(),
          city_area: cityArea.trim(),
          primary_service_slug: serviceSlug,
          custom_profession: serviceSlug === 'other' ? customProfession.trim() : null,
          experience_level: expLevel,
          experience_years: Number(expYears || 1),
          service_radius_km: radiusKm,
          home_address: homeAddress.trim(),
          latitude: coords[0],
          longitude: coords[1],
          bio: bio.trim(),
          hourly_rate: Number(hourlyRate || 350),
          upi_id: upiId.trim() || null,
        }),
      });
      if (availableNow && res.worker.mobile_verified) {
        await apiRequest('/workers/availability', {
          method: 'PATCH',
          body: JSON.stringify({ is_available: true }),
        });
      }
      setWorkerProfile(res.worker);
      updateLocalUser(res.worker);
      setStep(nextStep);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to save details', 'error');
    } finally {
      setSaving(false);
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
      toast(`${docType} uploaded!`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
  }

  const pct = step <= 4 ? step * 25 : 100;

  return (
    <div className="max-w-xl mx-auto gc-card p-6 space-y-5 animate-fade-up">
      {/* V2 Progress Header */}
      {step <= 4 && (
        <div>
          <div className="flex justify-between text-[11px] font-bold mb-2">
            <span className="uppercase tracking-wider text-mid">
              Step {step} of 4 —{' '}
              {step === 1
                ? 'Personal Details'
                : step === 2
                ? 'Skill Classification'
                : step === 3
                ? 'Service Radius'
                : 'Final Details'}
            </span>
            <span className={step === 4 ? 'text-sage' : 'text-gold'}>{pct}%</span>
          </div>
          <div className="h-1.5 bg-border rounded-full overflow-hidden mb-3">
            <div
              className={`h-full transition-all duration-300 ${
                step === 4
                  ? 'bg-gradient-to-r from-[#6DBF84] to-sage'
                  : 'bg-gradient-to-r from-gold-medium to-gold'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex gap-1.5">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className={`h-2 rounded-full transition-all ${
                  i < step
                    ? 'w-2 bg-sage'
                    : i === step
                    ? `w-6 ${step === 4 ? 'bg-sage' : 'bg-gold'}`
                    : 'w-2 bg-border'
                }`}
              />
            ))}
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <h2 className="font-display text-2xl text-walnut">Become a Worker</h2>
          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">Full Name *</label>
            <input
              required
              className="gc-input"
              placeholder="Your full legal name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase text-mid mb-1">
                Date of Birth *
              </label>
              <input
                type="date"
                className="gc-input"
                value={dob}
                onChange={(e) => setDob(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-mid mb-1">Gender *</label>
              <select className="gc-input" value={gender} onChange={(e) => setGender(e.target.value)}>
                <option>Male</option>
                <option>Female</option>
                <option>Other</option>
                <option>Prefer not to say</option>
              </select>
            </div>
          </div>
          <MobileOtpVerifier
            phone={phone}
            onPhoneChange={setPhone}
            verifiedPhone={workerProfile?.phone}
            isVerified={Boolean(workerProfile?.mobile_verified)}
            onVerified={(updated) => {
              const w = updated as WorkerProfile;
              setWorkerProfile(w);
              setPhone(w.phone || '');
              updateLocalUser(w);
            }}
          />
          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">
              City / Area *
            </label>
            <input
              className="gc-input"
              placeholder="e.g. Anna Nagar, Chennai"
              value={cityArea}
              onChange={(e) => setCityArea(e.target.value)}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              if (!fullName.trim() || !/^[6-9]\d{9}$/.test(phone)) {
                toast('Please enter your name and valid 10-digit mobile number', 'error');
                return;
              }
              setStep(2);
            }}
            className="gc-btn-gold w-full py-3.5 text-sm"
          >
            Next: Choose Your Skills →
          </button>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <h2 className="font-display text-2xl text-walnut">Your Skills</h2>
          <input
            className="gc-input py-2 text-xs"
            placeholder="Search professions (e.g. AC, Plumbing, Cooking...)"
            value={professionSearch}
            onChange={(e) => setProfessionSearch(e.target.value)}
          />
          <div className="grid grid-cols-3 gap-2.5">
            {filteredServices.map((s) => {
              const sel = serviceSlug === s.slug;
              return (
                <button
                  key={s.slug}
                  type="button"
                  onClick={() => setServiceSlug(s.slug)}
                  className={`p-3 rounded-md border-2 text-center transition-all ${
                    sel
                      ? 'bg-gold border-gold text-white'
                      : 'bg-white border-border text-charcoal hover:border-gold'
                  }`}
                >
                  <div className="text-2xl mb-1">{s.icon}</div>
                  <div className="text-[11px] font-bold leading-tight">{s.name}</div>
                </button>
              );
            })}
          </div>

          {serviceSlug === 'other' && (
            <input
              required
              className="gc-input text-xs"
              placeholder="Enter custom profession *"
              value={customProfession}
              onChange={(e) => setCustomProfession(e.target.value)}
            />
          )}

          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1.5">
              Experience Level *
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['Beginner', '0–1 yr'],
                  ['Skilled', '1–3 yrs'],
                  ['Expert', '3+ yrs'],
                ] as const
              ).map(([lvl, sub]) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setExpLevel(lvl)}
                  className={`p-2.5 rounded-md border-2 text-center ${
                    expLevel === lvl
                      ? 'bg-gold border-gold text-white'
                      : 'bg-white border-border text-charcoal'
                  }`}
                >
                  <div className="text-xs font-bold">{lvl}</div>
                  <div className="text-[10px] opacity-75">{sub}</div>
                </button>
              ))}
            </div>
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

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="px-4 py-3 rounded-[14px] border border-border text-xs font-bold"
            >
              ← Back
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="gc-btn-gold flex-1 py-3.5 text-sm"
            >
              Next: Service Area →
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4">
          <h2 className="font-display text-2xl text-walnut">Service Area</h2>
          <LeafletMap
            center={coords}
            zoom={12}
            heightClass="h-48"
            radiusKm={radiusKm}
            onPickLocation={(lat, lng) => setCoords([lat, lng])}
            markers={[{ id: 'base', lat: coords[0], lng: coords[1], title: 'Home Base', emoji: '📍' }]}
          />
          <div>
            <div className="flex justify-between text-xs font-bold text-mid mb-1">
              <span>How far will you travel?</span>
              <span className="text-gold">{radiusKm} km selected</span>
            </div>
            <input
              type="range"
              min={1}
              max={20}
              value={radiusKm}
              onChange={(e) => setRadiusKm(Number(e.target.value))}
              className="w-full accent-gold"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase text-mid mb-1">
              Home Base Location *
            </label>
            <input
              className="gc-input"
              value={homeAddress}
              onChange={(e) => setHomeAddress(e.target.value)}
            />
          </div>
          <div className="p-3 rounded-lg bg-gold-light border border-gold-medium text-xs text-walnut">
            💡 Tip: A 5–8 km radius is ideal for faster arrival times and steady requests.
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="px-4 py-3 rounded-[14px] border border-border text-xs font-bold"
            >
              ← Back
            </button>
            <button
              type="button"
              onClick={() => setStep(4)}
              className="gc-btn-gold flex-1 py-3.5 text-sm"
            >
              Next: Bio &amp; Rate →
            </button>
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-4">
          <h2 className="font-display text-2xl text-walnut">Your Profile &amp; Rate</h2>
          <div>
            <div className="flex justify-between text-[11px] font-bold uppercase text-mid mb-1">
              <span>Your Bio *</span>
              <span>{bio.length} / 200</span>
            </div>
            <textarea
              maxLength={200}
              rows={3}
              className="gc-input"
              placeholder="Tell customers about your experience, specialties, and reliability..."
              value={bio}
              onChange={(e) => setBio(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase text-mid mb-1">
                Hourly Rate (₹) *
              </label>
              <input
                type="number"
                min={50}
                max={10000}
                className="gc-input font-mono-num"
                value={hourlyRate}
                onChange={(e) => setHourlyRate(e.target.value)}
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

          <label className="flex items-center justify-between p-3.5 rounded-md border border-border bg-parchment/40 cursor-pointer">
            <div>
              <div className="text-xs font-bold text-charcoal">Available for jobs now</div>
              <div className="text-[11px] text-mid">
                {workerProfile?.mobile_verified
                  ? 'Toggle availability anytime from dashboard'
                  : 'Verify your mobile number in Step 1 before going online'}
              </div>
            </div>
            <input
              type="checkbox"
              disabled={!workerProfile?.mobile_verified}
              checked={availableNow && Boolean(workerProfile?.mobile_verified)}
              onChange={(e) => setAvailableNow(e.target.checked)}
              className="w-5 h-5 accent-sage disabled:opacity-50"
            />
          </label>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStep(3)}
              className="px-4 py-3 rounded-[14px] border border-border text-xs font-bold"
            >
              ← Back
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => saveProfileAndProceed(5)}
              className="gc-btn-gold flex-1 py-3.5 text-sm"
            >
              {saving ? 'Saving...' : 'Continue to Verification →'}
            </button>
          </div>
        </div>
      )}

      {step === 5 && (
        <div className="space-y-4">
          <h2 className="font-display text-2xl text-walnut">Upload Documents</h2>
          <div className="p-3 rounded-md bg-terra-light border border-terra text-xs text-terra">
            <strong>🔐 Verification Required:</strong> Documents are reviewed by Admin. Upload your ID
            and skill certificates below.
          </div>

          <div className="space-y-3">
            {DOC_SLOTS.map((slot) => {
              const existing = docs.find((d) => d.doc_type === slot.type);
              return (
                <label
                  key={slot.type}
                  className={`block border-2 border-dashed rounded-md p-4 text-center cursor-pointer transition-all ${
                    existing?.status === 'APPROVED'
                      ? 'border-solid border-sage bg-sage-light'
                      : existing?.status === 'REJECTED'
                      ? 'border-solid border-terra bg-terra-light'
                      : existing
                      ? 'border-solid border-gold-medium bg-gold-light'
                      : 'border-border bg-white hover:border-gold hover:bg-gold-light'
                  }`}
                >
                  <div className="text-2xl mb-1">{slot.icon}</div>
                  <div className="text-xs font-bold text-charcoal">
                    {slot.label} {slot.required ? '*' : '(Optional)'}
                  </div>
                  <div className="text-[11px] text-mid mt-0.5 inline-flex items-center gap-1">
                    <Upload className="w-3 h-3" />
                    {existing ? `${existing.status} · ${existing.file_name}` : 'Tap to Upload'}
                  </div>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    className="hidden"
                    onChange={(e) => handleDocUpload(slot.type, e.target.files?.[0])}
                  />
                </label>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setStep(6)}
            className="gc-btn-gold w-full py-3.5 text-sm"
          >
            Submit for Verification →
          </button>
        </div>
      )}

      {step === 6 && (
        <div className="text-center space-y-5 py-4">
          <div className="w-24 h-24 rounded-[28px] bg-gold-light flex items-center justify-center text-5xl mx-auto">
            ⏳
          </div>
          <h2 className="font-display text-3xl text-walnut">Under Review</h2>
          <p className="text-sm text-mid leading-relaxed">
            Your application is in the Admin verification queue. You can preview your dashboard and
            set your availability anytime.
          </p>
          <div className="gc-card p-4 text-left space-y-2">
            {docs.length === 0 ? (
              <div className="text-xs text-muted">No documents uploaded yet.</div>
            ) : (
              docs.map((d) => (
                <div key={d.id} className="flex items-center justify-between text-xs">
                  <span className="font-bold text-charcoal">{d.doc_type}</span>
                  <span className="px-2 py-0.5 rounded-full bg-gold-light text-walnut font-bold">
                    {d.status}
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setStep(5)}
              className="w-full py-3 rounded-[16px] border-2 border-gold text-gold font-bold text-sm"
            >
              Update Documents →
            </button>
            <button
              type="button"
              onClick={() => navigate('/worker/dashboard')}
              className="gc-btn-gold w-full py-3.5 text-sm"
            >
              Go to Worker Dashboard →
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
