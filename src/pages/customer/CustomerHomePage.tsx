import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Map as MapIcon, Mic, Search, ShieldCheck, Star } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import type { Booking, CustomerProfile, ServiceCategory, WorkerProfile } from '../../types';
import { LeafletMap } from '../../components/LeafletMap';
import { BookingStatusBadge } from '../../components/BookingStatusBadge';

const DEFAULT_COORDS: [number, number] = [13.085, 80.2101];

export const CustomerHomePage: React.FC = () => {
  const { session } = useAuth();
  const customer = session?.user as CustomerProfile;
  const { toast } = useToast();
  const navigate = useNavigate();

  const [services, setServices] = useState<ServiceCategory[]>([]);
  const [selectedService, setSelectedService] = useState<string>('all');
  const [workers, setWorkers] = useState<WorkerProfile[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [showMap, setShowMap] = useState(false);
  const [loading, setLoading] = useState(true);

  const centerCoords = useMemo<[number, number]>(() => {
    if (customer?.latitude && customer?.longitude) {
      return [Number(customer.latitude), Number(customer.longitude)];
    }
    return DEFAULT_COORDS;
  }, [customer?.latitude, customer?.longitude]);

  useEffect(() => {
    let active = true;
    const load = () => {
      Promise.all([
        apiRequest<{ services: ServiceCategory[] }>('/services'),
        apiRequest<{ bookings: Booking[] }>('/bookings/customer'),
      ])
        .then(([svcRes, bRes]) => {
          if (!active) return;
          setServices(svcRes.services);
          setBookings(bRes.bookings);
        })
        .catch(() => undefined);
    };
    load();
    const id = setInterval(load, 8000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams({
      service: selectedService,
    });
    if (customer?.latitude != null && customer?.longitude != null) {
      qs.set('lat', String(customer.latitude));
      qs.set('lng', String(customer.longitude));
    }
    apiRequest<{ workers: WorkerProfile[] }>(`/workers/discover?${qs}`)
      .then((res) => {
        if (active) setWorkers(res.workers);
      })
      .catch(() => {
        if (active) setWorkers([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [customer?.latitude, customer?.longitude, selectedService]);

  const activeBooking = bookings.find((b) =>
    ['REQUESTED', 'ACCEPTED', 'ACTIVE'].includes(b.status)
  );
  const pastBookings = bookings.filter((b) => b.status === 'COMPLETED').slice(0, 6);

  const mapMarkers = useMemo(() => {
    const list = [
      {
        id: 'customer-me',
        lat: centerCoords[0],
        lng: centerCoords[1],
        title: 'Your Location',
        subtitle: customer?.default_address || 'Selected area',
        emoji: '🏠',
      },
    ];
    for (const w of workers) {
      const pinLat = w.approx_lat ?? w.latitude;
      const pinLng = w.approx_lng ?? w.longitude;
      if (pinLat != null && pinLng != null) {
        list.push({
          id: `w-${w.id}`,
          lat: Number(pinLat),
          lng: Number(pinLng),
          title: w.full_name,
          subtitle: `${w.custom_profession || w.service_name || w.primary_service_slug} · ₹${w.hourly_rate}/hr`,
          emoji: w.service_icon || '👨‍🔧',
        });
      }
    }
    return list;
  }, [centerCoords, customer?.default_address, workers]);

  return (
    <div className="max-w-5xl mx-auto space-y-5 animate-fade-up">
      {/* V2 Home Hero */}
      <section className="gc-card bg-gradient-to-b from-[#FFFAF3] to-cream border-gold/15 p-5 sm:p-6">
        <Link
          to="/customer/addresses"
          className="inline-flex items-center gap-2 bg-white border-[1.5px] border-gold rounded-full px-4 py-2 text-xs font-semibold text-charcoal mb-3.5 hover:bg-gold-light transition-colors"
        >
          <span className="w-2.5 h-2.5 rounded-full bg-gold animate-pulse shrink-0" />
          <span className="truncate max-w-[240px]">
            {customer?.default_address || 'Set your service address'}
          </span>
          <span className="text-[11px] font-bold text-gold">Change</span>
        </Link>

        <h2 className="font-display text-2xl sm:text-3xl text-walnut">
          Good day, {customer?.full_name?.split(' ')[0] || 'there'} 👋
        </h2>
        <p className="text-xs sm:text-sm text-mid mt-0.5 mb-4">What needs fixing today?</p>

        <div
          onClick={() => navigate('/customer/request')}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && navigate('/customer/request')}
          className="flex items-center gap-3 bg-white border-[1.5px] border-border hover:border-gold rounded-[18px] px-4 py-3.5 cursor-pointer shadow-[0_2px_12px_rgba(124,74,30,0.06)] hover:shadow-[0_4px_20px_rgba(200,135,42,0.15)] transition-all"
        >
          <div className="w-8 h-8 rounded-[9px] bg-gold text-white flex items-center justify-center shrink-0">
            <Search className="w-4 h-4" />
          </div>
          <span className="text-sm text-muted flex-1">Describe what you need...</span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toast('Tap to type your service request details', 'info');
              navigate('/customer/request');
            }}
            className="text-mid hover:text-gold"
            aria-label="Describe request"
          >
            <Mic className="w-4 h-4" />
          </button>
        </div>

        {!customer?.phone && (
          <div className="mt-3.5 bg-terra-light border border-terra/40 rounded-md px-4 py-2.5 flex items-center justify-between gap-3">
            <span className="text-xs font-semibold text-terra">
              Mobile number required before submitting a service request.
            </span>
            <Link
              to="/customer/profile?reason=phone_required"
              className="text-xs font-bold text-terra underline shrink-0"
            >
              Add Mobile →
            </Link>
          </div>
        )}
      </section>

      {/* V2 Service Chips Row */}
      <section>
        <div className="flex items-center justify-between pb-1 border-b border-gold/15 mb-3">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-mid">Services</h3>
          <button
            type="button"
            onClick={() => setSelectedService('all')}
            className="text-xs font-bold text-gold hover:underline"
          >
            All Services
          </button>
        </div>

        <div className="flex gap-2.5 overflow-x-auto py-1 pb-2">
          {services.map((svc) => {
            const active = selectedService === svc.slug;
            return (
              <button
                key={svc.slug}
                type="button"
                onClick={() => {
                  setSelectedService(active ? 'all' : svc.slug);
                }}
                onDoubleClick={() => navigate(`/customer/request?service=${svc.slug}`)}
                className={`gc-chip shrink-0 w-[82px] py-2.5 px-2 rounded-[14px] border-[1.5px] flex flex-col items-center gap-1.5 ${
                  active
                    ? 'sel bg-gold border-gold text-white'
                    : 'bg-white border-border text-charcoal hover:bg-gold hover:border-gold hover:text-white'
                }`}
              >
                <span
                  className={`w-9 h-9 rounded-[11px] flex items-center justify-center text-lg ${
                    active ? 'bg-white/20' : 'bg-gold-light'
                  }`}
                >
                  {svc.icon}
                </span>
                <span className="text-[10px] font-semibold leading-tight text-center">
                  {svc.name}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Booking Banner */}
      {activeBooking && (
        <Link
          to={`/customer/bookings/${activeBooking.id}`}
          className="block rounded-[20px] bg-gradient-to-br from-sage-d to-sage text-white p-4 shadow-card hover:opacity-95 transition-opacity"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-md bg-white/20 flex items-center justify-center text-2xl shrink-0">
              {activeBooking.service_icon || '🔧'}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold truncate">
                  {activeBooking.service_name || activeBooking.custom_service || 'Service Request'}
                </span>
                <BookingStatusBadge status={activeBooking.status} />
              </div>
              <div className="text-xs text-white/80 mt-0.5">
                {activeBooking.worker_name
                  ? `${activeBooking.worker_name} · Track live →`
                  : 'Waiting for worker acceptance / quotations →'}
              </div>
            </div>
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-300 animate-pulse shrink-0" />
          </div>
        </Link>
      )}

      {/* Available Near You */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-gold/15">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-mid">
            Available Near You ({workers.length})
          </h3>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-sage">
              <ShieldCheck className="w-3.5 h-3.5" /> Verified only
            </span>
            <button
              type="button"
              onClick={() => setShowMap((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-bold text-gold hover:underline"
            >
              <MapIcon className="w-3.5 h-3.5" />
              {showMap ? 'Hide Map' : 'Map View'}
            </button>
          </div>
        </div>

        {showMap && (
          <LeafletMap center={centerCoords} zoom={12} heightClass="h-56" markers={mapMarkers} />
        )}

        {loading ? (
          <div className="gc-card p-8 text-center text-sm text-mid">Finding nearby workers...</div>
        ) : workers.length === 0 ? (
          <div className="gc-card p-7 text-center">
            <div className="text-3xl mb-2">🔍</div>
            <div className="text-sm font-bold text-charcoal">No workers online nearby right now</div>
            <p className="text-xs text-mid mt-1 mb-4">
              Submit a service request and nearby workers will respond with quotations.
            </p>
            <button
              type="button"
              onClick={() =>
                navigate(`/customer/request?service=${encodeURIComponent(selectedService)}`)
              }
              className="gc-btn-gold px-5 py-2.5 text-xs"
            >
              Request a Service →
            </button>
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 gap-4">
            {workers.map((w) => (
              <div
                key={w.id}
                onClick={() =>
                  navigate(
                    `/customer/request?service=${encodeURIComponent(
                      w.primary_service_slug
                    )}&workerId=${w.id}`
                  )
                }
                role="button"
                tabIndex={0}
                onKeyDown={(e) =>
                  e.key === 'Enter' &&
                  navigate(
                    `/customer/request?service=${encodeURIComponent(
                      w.primary_service_slug
                    )}&workerId=${w.id}`
                  )
                }
                className={`gc-wcard p-4 cursor-pointer flex flex-col justify-between gap-3 ${
                  w.is_available ? 'online-card' : ''
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="w-[52px] h-[52px] rounded-[14px] bg-gold-light flex items-center justify-center text-2xl relative shrink-0">
                    {w.service_icon || '👨‍🔧'}
                    <span
                      className={`w-2.5 h-2.5 rounded-full border-2 border-white absolute -bottom-0.5 -right-0.5 ${
                        w.is_available ? 'bg-emerald-500' : 'bg-yellow-500'
                      }`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-bold text-charcoal truncate">{w.full_name}</div>
                    <div className="text-[11px] text-mid mt-0.5">
                      {w.custom_profession || w.service_name || w.primary_service_slug} ·{' '}
                      {w.experience_years} yrs
                    </div>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      <span className="inline-flex items-center gap-0.5 text-xs text-gold-medium font-bold">
                        <Star className="w-3.5 h-3.5 fill-gold-medium" />
                        <span className="text-mid font-normal">
                          {Number(w.rating_avg || 0).toFixed(1)} ({w.total_jobs})
                        </span>
                      </span>
                      {w.verification_status === 'APPROVED' && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-sage bg-sage-light rounded px-1.5 py-0.5">
                          <ShieldCheck className="w-3 h-3" /> Verified
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5 border-t border-border pt-2.5 text-center">
                  <div>
                    <div className="font-mono-num text-[13px] font-medium text-charcoal">
                      {w.distance_km != null ? `${w.distance_km}km` : 'Nearby'}
                    </div>
                    <div className="text-[9px] text-muted uppercase tracking-wider">Distance</div>
                  </div>
                  <div>
                    <div className="font-mono-num text-[13px] font-medium text-charcoal">
                      {w.eta_minutes || 10}min
                    </div>
                    <div className="text-[9px] text-muted uppercase tracking-wider">Arrival</div>
                  </div>
                  <div>
                    <div className="font-mono-num text-[13px] font-medium text-walnut">
                      ₹{w.hourly_rate}
                    </div>
                    <div className="text-[9px] text-muted uppercase tracking-wider">Per Hour</div>
                  </div>
                </div>

                <button type="button" className="gc-btn-gold w-full py-2.5 text-xs">
                  Book Now →
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* V2 Book Again Section */}
      {pastBookings.length > 0 && (
        <section>
          <div className="flex items-center justify-between pb-1 border-b border-gold/15 mb-3">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-mid">Book Again</h3>
            <Link to="/customer/bookings" className="text-xs font-bold text-gold hover:underline">
              All history
            </Link>
          </div>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {pastBookings.map((pb) => (
              <button
                key={pb.id}
                type="button"
                onClick={() => navigate(`/customer/request?service=${pb.service_slug}`)}
                className="gc-card-sm shrink-0 w-36 p-3 text-left hover:border-gold transition-colors"
              >
                <div className="text-xl mb-1.5">{pb.service_icon || '🔧'}</div>
                <div className="text-xs font-bold text-charcoal truncate">
                  {pb.service_name || pb.custom_service}
                </div>
                <div className="text-[10px] text-mid mt-0.5 font-mono-num">
                  {new Date(pb.created_at).toLocaleDateString()} · ₹{pb.total_amount}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
