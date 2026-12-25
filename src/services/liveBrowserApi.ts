import type { LiveOutputAPI, LiveSnapshot } from '../types/live';

/** Browser-only audience view: no Electron preload, filesystem or command IPC. */
export function createLiveBrowserApi(): LiveOutputAPI | undefined {
  if (window.location.protocol !== 'http:' || window.location.hostname !== '127.0.0.1'
    || !/^\/live\/[a-f0-9]{64}\/$/.test(window.location.pathname)) return undefined;
  return {
    ready: () => {},
    onSnapshot: listener => {
      let active = true;
      let polling = false;
      let timer: number | undefined;
      let controller: AbortController | undefined;
      let events: EventSource | undefined;
      let consecutiveErrors = 0;
      const poll = async () => {
        controller = new AbortController();
        const timeout = window.setTimeout(() => controller?.abort(), 1200);
        try {
          const response = await fetch('snapshot', { cache: 'no-store', signal: controller.signal });
          if (response.ok) {
            const value: LiveSnapshot | null = await response.json();
            if (active) listener(value);
          }
        } catch { /* retain the last valid snapshot until the freshness deadline */ }
        finally {
          window.clearTimeout(timeout);
          if (active) timer = window.setTimeout(poll, 250);
        }
      };
      const startPolling = () => {
        if (!active || polling) return;
        polling = true;
        events?.close();
        void poll();
      };
      // Push snapshots immediately over one connection. A permanent SSE
      // failure (older running LEP main process, incompatible CEF, or server
      // shutdown) falls back to polling so the next start can reconnect.
      if (typeof EventSource !== 'undefined') {
        events = new EventSource('events');
        events.onmessage = event => {
          if (!active || polling) return;
          try {
            const value = JSON.parse(event.data) as LiveSnapshot | null;
            consecutiveErrors = 0;
            listener(value);
          } catch { /* wait for the next valid heartbeat */ }
        };
        events.onerror = () => {
          if (events?.readyState === EventSource.CLOSED || ++consecutiveErrors >= 2) startPolling();
        };
      } else startPolling();
      return () => {
        active = false;
        events?.close();
        window.clearTimeout(timer);
        controller?.abort();
      };
    }
  };
}
