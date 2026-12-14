import React from 'react';
import { Loader2, Wrench } from 'lucide-react';

interface AuthLoadingOverlayProps {
  title?: string;
  subtitle?: string;
}

/**
 * Branded Go Coolie loading screen for OAuth redirects and session restoration.
 */
export const AuthLoadingOverlay: React.FC<AuthLoadingOverlayProps> = ({
  title = 'Loading Go Coolie...',
  subtitle = 'Securing your session and syncing your profile',
}) => {
  return (
    <div className="min-h-screen bg-parchment flex flex-col items-center justify-center p-6">
      <div className="max-w-sm w-full gc-card p-8 text-center animate-fade-up">
        <div className="relative w-24 h-24 mx-auto mb-6 flex items-center justify-center">
          <span className="gc-pulse-ring inset-0" />
          <span className="gc-pulse-ring inset-0 [animation-delay:0.7s]" />
          <div className="w-16 h-16 rounded-[20px] bg-gold text-white flex items-center justify-center shadow-[0_12px_30px_rgba(200,135,42,0.35)] gc-logo-float relative z-10">
            <Wrench className="w-7 h-7" />
          </div>
        </div>

        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-gold-light text-walnut text-xs font-bold mb-3">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-gold" />
          <span>Please wait</span>
        </div>

        <h2 className="font-display text-xl text-walnut mb-1">{title}</h2>
        <p className="text-xs text-mid leading-relaxed">{subtitle}</p>

        <div className="mt-6 h-1.5 w-full rounded-full bg-gold-light overflow-hidden">
          <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-gold-medium via-gold to-walnut animate-pulse" />
        </div>
      </div>
    </div>
  );
};
