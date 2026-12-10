import { useCallback, useEffect, useRef } from 'react';
import type { StationMapSurfaceProps } from './stationMapDocument';

export default function StationMapSurface({ html, update, onMessage, onError }: StationMapSurfaceProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const written = useRef<{ document: Document; html: string } | null>(null);
  const latestUpdate = useRef(update);
  latestUpdate.current = update;
  const sendUpdate = useCallback(() => {
    if (latestUpdate.current) frame.current?.contentWindow?.postMessage(latestUpdate.current, '*');
  }, []);
  const loadMap = useCallback(() => {
    try {
      const document = frame.current?.contentDocument;
      if (!document) throw new Error('Map frame is unavailable.');
      // srcDoc gives the SDK an about:srcdoc URL, rejected by website-restricted
      // Maps keys. Write into a real same-origin document instead. close() emits
      // another load event, so install each document once and then send updates.
      if (written.current?.document !== document || written.current.html !== html) {
        written.current = { document, html };
        document.open();
        document.write(html);
        document.close();
      }
      sendUpdate();
    } catch {
      onError();
    }
  }, [html, onError, sendUpdate]);
  useEffect(() => { sendUpdate(); }, [html, update, sendUpdate]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      // SDK readiness can follow the iframe load event; resend the latest data.
      if (event.data?.type === 'ready') sendUpdate();
      onMessage(event.data);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [onMessage, sendUpdate]);
  return <iframe key={html} ref={frame} title="Nearby fuel stations on Google Maps" src="/station-map"
    sandbox="allow-scripts allow-same-origin allow-popups" referrerPolicy="strict-origin-when-cross-origin"
    onLoad={loadMap} onError={onError} style={{ border: 0, width: '100%', height: '100%', minHeight: 160 }} />;
}
