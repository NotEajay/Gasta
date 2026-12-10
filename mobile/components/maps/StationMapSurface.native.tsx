import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Linking, StyleSheet } from 'react-native';
import { WebView } from 'react-native-webview';
import type { StationMapSurfaceProps } from './stationMapDocument';

export default function StationMapSurface({ html, update, onMessage, onError }: StationMapSurfaceProps) {
  const configuredSite = process.env.EXPO_PUBLIC_SITE_URL?.trim();
  let baseUrl = 'about:blank';
  try { if (configuredSite?.startsWith('https://')) baseUrl = new URL(configuredSite).origin + '/'; } catch { /* Invalid optional site configuration does not crash the picker. */ }
  const view = useRef<WebView<object> | null>(null);
  const latestUpdate = useRef(update);
  latestUpdate.current = update;
  const source = useMemo(() => ({ html, baseUrl }), [html, baseUrl]);
  const sendUpdate = useCallback(() => {
    if (latestUpdate.current) view.current?.injectJavaScript(`window.postMessage(${JSON.stringify(latestUpdate.current)}, '*');true;`);
  }, []);
  useEffect(() => { sendUpdate(); }, [update, html, sendUpdate]);
  return <WebView ref={view} source={source} style={styles.map} originWhitelist={['*']}
    javaScriptEnabled domStorageEnabled scrollEnabled={false} bounces={false}
    allowFileAccess={false} allowUniversalAccessFromFileURLs={false} mixedContentMode="never"
    setSupportMultipleWindows={false} allowsLinkPreview={false}
    onLoadEnd={sendUpdate}
    onMessage={(event) => {
      try { if (JSON.parse(event.nativeEvent.data).type === 'ready') sendUpdate(); } catch { /* Ignore malformed readiness messages. */ }
      onMessage(event.nativeEvent.data);
    }} onError={onError} onHttpError={onError}
    onRenderProcessGone={onError} onContentProcessDidTerminate={onError}
    onShouldStartLoadWithRequest={(request) => {
      if (request.isTopFrame === false || request.url === 'about:blank' || request.url === baseUrl || request.url.startsWith('data:text/html')) return true;
      if (/^https:\/\/(?:www\.)?(?:google\.com|maps\.google\.com|policies\.google\.com)\//.test(request.url)) {
        void Linking.openURL(request.url).catch(() => {});
      }
      return false;
    }} />;
}
const styles = StyleSheet.create({ map: { flex: 1, backgroundColor: '#EDF1F4' } });
