/**
 * Alerts for workers when a new customer request arrives: a short chime, a vibration on
 * phones, and (if the worker allowed it) a system notification that also works when the
 * Go Coolie tab is in the background.
 */

type AudioContextCtor = typeof AudioContext;

const SOUND_PREF_KEY = 'gocoolie_request_sound';

/** Per-device preference: chime on new requests (default on). */
export function isRequestSoundEnabled(): boolean {
  try {
    return window.localStorage.getItem(SOUND_PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setRequestSoundEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SOUND_PREF_KEY, enabled ? 'on' : 'off');
  } catch {
    // storage unavailable — preference just won't persist
  }
}

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor: AudioContextCtor | undefined =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) audioCtx = new Ctor();
  return audioCtx;
}

/**
 * Browsers only allow sound after the user has interacted with the page. Call this from a
 * click/tap handler (e.g. "Enable alerts") so later chimes can play.
 */
export function unlockAlertSound(): void {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  } catch {
    // audio unavailable
  }
}

export function playRequestChime(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    [880, 1175].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + i * 0.18;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.4);
    });
  } catch {
    // audio unavailable
  }
}

export function vibrateForRequest(): void {
  try {
    navigator.vibrate?.([200, 100, 200]);
  } catch {
    // vibration unavailable
  }
}

export type AlertPermission = NotificationPermission | 'unsupported';

export function getNotificationPermission(): AlertPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<AlertPermission> {
  unlockAlertSound();
  if (getNotificationPermission() === 'unsupported') return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return getNotificationPermission();
  }
}

export async function showRequestNotification(title: string, body: string, url: string): Promise<void> {
  if (getNotificationPermission() !== 'granted') return;
  const options: NotificationOptions = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-72.png',
    tag: 'gocoolie-new-request',
    data: { url },
  };
  try {
    // Installed PWA / Android Chrome only allow notifications through the service worker
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg) {
      await reg.showNotification(title, options);
      return;
    }
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      window.location.assign(url);
      n.close();
    };
  } catch {
    // notifications unavailable
  }
}
