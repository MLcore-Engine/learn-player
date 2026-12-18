import { useCallback, useEffect, useMemo, useRef } from 'react';

/** Coalesce streaming text updates to ~30fps instead of rendering every token. */
export function useThrottledTextSetter(setText: (text: string) => void, intervalMs = 33) {
  const pendingRef = useRef('');
  const lastSentRef = useRef('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setterRef = useRef(setText);
  const mountedRef = useRef(true);
  setterRef.current = setText;

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flushInternal = useCallback((force: boolean) => {
    clearTimer();
    // Timers must never call the setter after unmount. The mount cleanup passes
    // force=true once, synchronously, so the last pending text is not dropped.
    if (!force && !mountedRef.current) return;
    if (pendingRef.current !== lastSentRef.current) {
      lastSentRef.current = pendingRef.current;
      setterRef.current(pendingRef.current);
    }
  }, [clearTimer]);

  const flush = useCallback(() => flushInternal(false), [flushInternal]);

  const push = useCallback((text: string) => {
    if (!mountedRef.current) return;
    pendingRef.current = text;
    if (timerRef.current) return;
    timerRef.current = setTimeout(() => flushInternal(false), intervalMs);
  }, [flushInternal, intervalMs]);

  const reset = useCallback((text = '') => {
    clearTimer();
    pendingRef.current = text;
    lastSentRef.current = text;
    if (mountedRef.current) setterRef.current(text);
  }, [clearTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      flushInternal(true);
      mountedRef.current = false;
    };
  }, [flushInternal]);

  return useMemo(() => ({ push, flush, reset }), [push, flush, reset]);
}

export default useThrottledTextSetter;
