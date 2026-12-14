import React, { useCallback, useState } from 'react';
import { ToastContext, type ToastType } from '../hooks/useToast';

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, type: ToastType = 'info') => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 3400);
  }, []);

  const bgMap: Record<ToastType, string> = {
    success: 'bg-sage text-white',
    error: 'bg-terra text-white',
    warning: 'bg-walnut text-white',
    info: 'bg-charcoal text-white',
  };

  const iconMap: Record<ToastType, string> = {
    success: '✅',
    error: '❌',
    warning: '⚠️',
    info: 'ℹ️',
  };

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        className="fixed top-4 left-1/2 -translate-x-1/2 z-[9999] flex flex-col gap-2 w-[min(92vw,380px)] pointer-events-none"
        role="alert"
        aria-live="polite"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className={`${bgMap[item.type]} px-4 py-3 rounded-lg shadow-modal text-sm font-medium flex items-center gap-2.5 animate-fade-up pointer-events-auto`}
          >
            <span>{iconMap[item.type]}</span>
            <span>{item.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};
