// ARCHIVED LEGACY INTEGRATION (DISABLED) — See docs/integrations/MSG91_LEGACY.md
// Never import or invoke from active application code.

const MSG91_SDK_URLS = [
  'https://verify.msg91.com/otp-provider.js',
  'https://verify.phone91.com/otp-provider.js',
];

export interface Msg91WidgetConfiguration {
  widgetId: string;
  tokenAuth: string;
  identifier?: string;
  exposeMethods?: boolean;
  success: (data: unknown) => void;
  failure: (error: unknown) => void;
}

declare global {
  interface Window {
    initSendOTP?: (config: Msg91WidgetConfiguration) => void;
  }
}

let sdkLoadPromise: Promise<void> | null = null;

export function loadMsg91SdkOnce(): Promise<void> {
  if (typeof window.initSendOTP === 'function') {
    return Promise.resolve();
  }
  if (sdkLoadPromise) {
    return sdkLoadPromise;
  }

  sdkLoadPromise = new Promise((resolve, reject) => {
    let idx = 0;

    function attempt() {
      if (idx >= MSG91_SDK_URLS.length) {
        sdkLoadPromise = null;
        reject(new Error('Unable to load MSG91 OTP SDK. Please check your internet connection.'));
        return;
      }

      const script = document.createElement('script');
      script.src = MSG91_SDK_URLS[idx];
      script.async = true;
      script.dataset.msg91OtpSdk = 'true';
      script.onload = () => {
        if (typeof window.initSendOTP === 'function') {
          resolve();
        } else {
          idx += 1;
          attempt();
        }
      };
      script.onerror = () => {
        script.remove();
        idx += 1;
        attempt();
      };
      document.head.appendChild(script);
    }

    attempt();
  });

  return sdkLoadPromise;
}

export function extractMsg91AccessToken(data: unknown): string {
  if (typeof data === 'string') return data.trim();
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    for (const key of ['message', 'access_token', 'access-token', 'token']) {
      if (typeof record[key] === 'string' && String(record[key]).trim()) {
        return String(record[key]).trim();
      }
    }
  }
  return '';
}

export function extractMsg91FailureMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message;
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error;
  }
  return 'OTP verification failed or was cancelled. Please try again.';
}

/**
 * Observe MSG91 shadow-DOM overlay lifecycle so closing the modal manually
 * never leaves React loading/submitting buttons stuck.
 */
export function watchMsg91OverlayClose(onClosed: () => void): () => void {
  let sawOverlay = false;
  let stopped = false;

  const hasWidgetOverlay = () => {
    const els = document.body.children;
    for (let i = 0; i < els.length; i += 1) {
      const el = els[i];
      if (
        el.shadowRoot?.querySelector('.msg91-otp-overlay, .msg91-widget-content') ||
        el.className?.toString().includes('msg91') ||
        el.id?.toString().includes('msg91')
      ) {
        return true;
      }
    }
    return false;
  };

  const interval = window.setInterval(() => {
    if (stopped) return;
    const present = hasWidgetOverlay();
    if (present) {
      sawOverlay = true;
    } else if (sawOverlay) {
      stopped = true;
      window.clearInterval(interval);
      onClosed();
    }
  }, 350);

  return () => {
    stopped = true;
    window.clearInterval(interval);
  };
}
