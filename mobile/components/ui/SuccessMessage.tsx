import { Ionicons } from '@expo/vector-icons';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Themed';
import PrimaryButton from '@/components/ui/PrimaryButton';
import { GasTaColors } from '@/constants/Theme';

interface Props {
  visible: boolean;
  title: string;
  detail?: string;
  message: string;
  onClose: () => void;
}

/** Matches the trip/template success cards on native and web. */
export default function SuccessMessage({ visible, title, detail, message, onClose }: Props) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.card} testID="vehicle-save-feedback">
          <ScrollView style={styles.body} showsVerticalScrollIndicator={false}>
            <View style={styles.icon}><Ionicons name="checkmark-circle" size={28} color={GasTaColors.forestDark} /></View>
            <Text accessibilityRole="header" style={styles.title}>{title}</Text>
            {detail ? <Text style={styles.detail}>{detail}</Text> : null}
            <Text style={styles.message}>{message}</Text>
          </ScrollView>
          <PrimaryButton label="Done" onPress={onClose} style={styles.button} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: 'rgba(23,44,73,0.45)' },
  card: { width: '100%', maxWidth: 360, maxHeight: '90%', padding: 24, borderRadius: 24, backgroundColor: GasTaColors.white },
  body: { flexGrow: 0, flexShrink: 1 },
  icon: { width: 56, height: 56, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: GasTaColors.accent, marginBottom: 18 },
  title: { color: GasTaColors.forestDark, fontSize: 23, lineHeight: 30, fontWeight: '700' },
  detail: { color: GasTaColors.forest, fontSize: 15, lineHeight: 22, fontWeight: '600', marginTop: 8 },
  message: { color: GasTaColors.forestMuted, fontSize: 14, lineHeight: 21, marginTop: 12, marginBottom: 22 },
  button: { minHeight: 48, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 13 },
});
