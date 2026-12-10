import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useSyncExternalStore, type ComponentRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { GasTaColors as C, colors, palette } from '@/constants/Theme';
import { currentWebAlert, dismissWebAlert, respondToWebAlert, subscribeWebAlerts } from '@/lib/webAlerts';

export default function AppAlertHost() {
  const request = useSyncExternalStore(subscribeWebAlerts, currentWebAlert, () => null);
  const initialButton = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => { initialButton.current?.focus(); }, [request?.id]);
  useEffect(() => {
    if (!request) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismissWebAlert(request.id);
    };
    // The alert can sit above another modal; only the top confirmation handles Escape.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [request?.id]);
  if (!request) return null;
  const destructive = request.buttons.some(button => button.style === 'destructive');
  const cancelIndex = request.buttons.findIndex(button => button.style === 'cancel');

  return (
    <Modal visible transparent animationType="fade" onShow={() => initialButton.current?.focus()}
      onRequestClose={() => dismissWebAlert(request.id)}>
      <View style={styles.backdrop}>
        <View role="alertdialog" aria-modal accessibilityLabel={request.title} style={styles.dialog}>
          <View style={[styles.icon, destructive && styles.dangerIcon]}>
            <Ionicons name={destructive ? 'alert-circle-outline' : 'information-circle-outline'} size={24}
              color={destructive ? palette.danger : C.forest} />
          </View>
          <Text accessibilityRole="header" style={styles.title}>{request.title}</Text>
          {request.message ? <ScrollView style={styles.messageScroll}><Text style={styles.message}>{request.message}</Text></ScrollView> : null}
          <View style={styles.actions}>
            {request.buttons.map((button, index) => (
              <Pressable key={index} ref={index === (cancelIndex < 0 ? 0 : cancelIndex) ? initialButton : undefined}
                accessibilityRole="button" accessibilityLabel={button.text || 'OK'}
                onPress={() => respondToWebAlert(request.id, index)}
                style={({ pressed }) => [styles.button, button.style === 'cancel' ? styles.cancel : button.style === 'destructive' ? styles.danger : styles.primary, pressed && styles.pressed]}>
                <Text style={[styles.buttonText, button.style === 'cancel' && styles.cancelText]}>{button.text || 'OK'}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, backgroundColor: 'rgba(25,45,66,0.4)' },
  dialog: { width: '100%', maxWidth: 420, maxHeight: '90%', backgroundColor: C.white, borderRadius: 22, borderWidth: 1, borderColor: C.glassBorderSubtle, padding: 24 },
  icon: { width: 46, height: 46, borderRadius: 15, backgroundColor: C.forestGlow, justifyContent: 'center', alignItems: 'center', marginBottom: 16 },
  dangerIcon: { backgroundColor: palette.dangerSoft },
  title: { color: C.forestDark, fontSize: 20, lineHeight: 27, fontWeight: '700' },
  messageScroll: { flexGrow: 0, marginTop: 10 },
  message: { color: C.textMuted, fontSize: 14, lineHeight: 22 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 24 },
  button: { flexGrow: 1, minWidth: 100, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16 },
  primary: { backgroundColor: colors.primary },
  danger: { backgroundColor: palette.danger },
  cancel: { backgroundColor: C.cream, borderWidth: 1, borderColor: C.glassBorderSubtle },
  buttonText: { color: C.white, fontSize: 14, fontWeight: '600', textAlign: 'center' },
  cancelText: { color: C.forestDark },
  pressed: { opacity: 0.8 },
});
