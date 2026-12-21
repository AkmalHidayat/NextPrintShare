import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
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
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    return () => {
      timersRef.current.forEach(timer => clearTimeout(timer));
      timersRef.current.clear();
    };
  }, []);

  const dismiss = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setItems(prev => prev.filter(item => item.id !== id));
  }, []);

  const showToast = useCallback((type: ToastType, message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setItems(prev => [...prev.slice(-3), { id, type, message }]);
    const timer = setTimeout(() => {
      timersRef.current.delete(id);
      setItems(prev => prev.filter(item => item.id !== id));
    }, 4500);
    timersRef.current.set(id, timer);
  }, []);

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
                  ? 'var(--toast-success)'
                  : item.type === 'error'
                  ? 'var(--toast-danger)'
                  : 'var(--toast-info)'
            }}
          >
            {item.type === 'success' ? (
              <CheckCircle size={18} aria-hidden="true" />
            ) : item.type === 'error' ? (
              <AlertCircle size={18} aria-hidden="true" />
            ) : (
              <Info size={18} aria-hidden="true" />
            )}
            <span style={{ flex: 1 }}>{item.message}</span>
            <button type="button" onClick={() => dismiss(item.id)} aria-label="Tutup notifikasi" style={{ opacity: 0.9 }}>
              <X size={15} aria-hidden="true" />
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
