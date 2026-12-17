import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle, AlertCircle, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  type: ToastType;
  message: string;
}

interface ToastContextValue {
  showToast: (type: ToastType, message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const showToast = useCallback((type: ToastType, message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setItems(prev => [...prev.slice(-3), { id, type, message }]);
    setTimeout(() => {
      setItems(prev => prev.filter(item => item.id !== id));
    }, 4500);
  }, []);

  const dismiss = (id: number) => {
    setItems(prev => prev.filter(item => item.id !== id));
  };

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {items.map(item => (
          <div
            key={item.id}
            className="toast-item"
            style={{
              background:
                item.type === 'success'
                  ? 'var(--success)'
                  : item.type === 'error'
                  ? 'var(--danger)'
                  : 'var(--primary)'
            }}
          >
            {item.type === 'success' ? (
              <CheckCircle size={18} />
            ) : item.type === 'error' ? (
              <AlertCircle size={18} />
            ) : (
              <Info size={18} />
            )}
            <span style={{ flex: 1 }}>{item.message}</span>
            <button onClick={() => dismiss(item.id)} aria-label="Tutup notifikasi" style={{ opacity: 0.85 }}>
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
