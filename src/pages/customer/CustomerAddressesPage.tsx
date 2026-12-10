import React, { useEffect, useState } from 'react';
import { LocateFixed, Trash2 } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import type { CustomerAddress, CustomerProfile } from '../../types';
import { LeafletMap } from '../../components/LeafletMap';

export const CustomerAddressesPage: React.FC = () => {
  const { updateLocalUser } = useAuth();
  const { toast } = useToast();

  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [label, setLabel] = useState('Home');
  const [addressLine, setAddressLine] = useState('');
  const [isDefault, setIsDefault] = useState(true);
  const [coords, setCoords] = useState<[number, number]>([13.085, 80.2101]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest<{ customer: CustomerProfile; addresses: CustomerAddress[] }>('/customers/profile')
      .then((res) => {
        if (!active) return;
        setAddresses(res.addresses);
        if (res.customer.latitude && res.customer.longitude) {
          setCoords([Number(res.customer.latitude), Number(res.customer.longitude)]);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!addressLine.trim()) return;
    setSaving(true);
    try {
      const res = await apiRequest<{ addresses: CustomerAddress[] }>('/customers/addresses', {
        method: 'POST',
        body: JSON.stringify({
          label: label.trim() || 'Home',
          address_line: addressLine.trim(),
          latitude: coords[0],
          longitude: coords[1],
          is_default: isDefault,
        }),
      });
      setAddresses(res.addresses);
      setAddressLine('');
      const prof = await apiRequest<{ customer: CustomerProfile }>('/customers/profile');
      updateLocalUser(prof.customer);
      toast('Address saved!', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save address', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: number) {
    try {
      const res = await apiRequest<{ addresses: CustomerAddress[] }>(`/customers/addresses/${id}`, {
        method: 'DELETE',
      });
      setAddresses(res.addresses);
      toast('Address deleted', 'info');
    } catch {
      // ignore
    }
  }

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
        toast('Pinned to your current GPS location!', 'success');
      },
      () => toast('Unable to access GPS. Tap the map to pin manually.', 'warning')
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5 animate-fade-up">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-2xl text-walnut">My Addresses</h2>
        <button
          type="button"
          onClick={handleUseGps}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-gold hover:underline"
        >
          <LocateFixed className="w-3.5 h-3.5" /> Use Current GPS
        </button>
      </div>

      <LeafletMap
        center={coords}
        zoom={13}
        heightClass="h-52"
        onPickLocation={(lat, lng) => setCoords([lat, lng])}
        markers={[
          {
            id: 'pin',
            lat: coords[0],
            lng: coords[1],
            title: 'Pin Location',
            subtitle: `${coords[0]}, ${coords[1]}`,
            emoji: '📍',
          },
        ]}
      />

      <div className="gc-card p-5 space-y-3">
        <div className="text-[11px] font-bold uppercase tracking-wider text-mid">
          Saved Addresses ({addresses.length})
        </div>
        {addresses.length === 0 ? (
          <div className="text-xs text-muted py-3">
            No saved addresses yet. Click the map and add one below.
          </div>
        ) : (
          addresses.map((a) => (
            <div
              key={a.id}
              className="flex items-center justify-between gap-3 py-2.5 border-b border-border last:border-none"
            >
              <div className="flex items-center gap-3">
                <span className="text-xl">{a.label === 'Work' ? '💼' : '🏠'}</span>
                <div>
                  <div className="text-sm font-bold text-charcoal">{a.label}</div>
                  <div className="text-xs text-mid">{a.address_line}</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {a.is_default ? (
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-gold-light text-walnut border border-gold-medium">
                    Default
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => handleDelete(a.id)}
                  className="p-1.5 rounded text-terra hover:bg-terra-light"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <form onSubmit={handleAdd} className="gc-card p-5 space-y-3">
        <div className="text-[11px] font-bold uppercase tracking-wider text-mid">
          Add New Address
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <select
            className="gc-input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          >
            <option value="Home">🏠 Home</option>
            <option value="Work">💼 Work</option>
            <option value="Other">📍 Other</option>
          </select>
          <input
            required
            className="gc-input sm:col-span-2"
            placeholder="Flat / Street / Area / Pincode"
            value={addressLine}
            onChange={(e) => setAddressLine(e.target.value)}
          />
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-charcoal cursor-pointer">
          <input
            type="checkbox"
            checked={isDefault}
            onChange={(e) => setIsDefault(e.target.checked)}
            className="accent-gold"
          />
          Set as default service address
        </label>
        <button type="submit" disabled={saving} className="gc-btn-gold w-full py-3 text-xs">
          {saving ? 'Saving...' : '＋ Save Address'}
        </button>
      </form>
    </div>
  );
};
