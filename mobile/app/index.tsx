import { Redirect } from 'expo-router';
import { Platform } from 'react-native';

export default function Index() {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (code) {
      return <Redirect href={`/auth/callback?code=${encodeURIComponent(code)}`} />;
    }
  }

  return <Redirect href="/login" />;
}
