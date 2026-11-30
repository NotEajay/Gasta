import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Themed';
import ScreenHeader from '@/components/ui/ScreenHeader';
import { GasTaColors } from '@/constants/Theme';

export type TripSectionTab = 'new' | 'saved' | 'history';

const TABS: { key: TripSectionTab; label: string; href: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'new', label: 'New trip', href: '/(tabs)/trip', icon: 'navigate-outline' },
  { key: 'saved', label: 'Saved', href: '/(tabs)/trip/saved', icon: 'bookmark-outline' },
  { key: 'history', label: 'History', href: '/(tabs)/trip/history', icon: 'time-outline' },
];

interface TripSectionHeaderProps {
  active: TripSectionTab;
}

/**
 * Shared Trip Optimizer title and tabs for New / Saved / History.
 * Presentation only — same routes the old header links already used.
 */
export default function TripSectionHeader({ active }: TripSectionHeaderProps) {
  const router = useRouter();

  return (

    <>
      <ScreenHeader compact eyebrow="Go your way" title="Plan a trip" subtitle="Compare costs. Find your best way there."
        action={<View style={styles.brandMark} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Ionicons name="navigate" size={24} color={GasTaColors.forestDark} /></View>} />

      <View style={styles.tabFloat}>
        <View accessibilityRole="tablist" style={styles.tabRow}>
          {TABS.map((tab) => {
            const selected = tab.key === active;
            return (
              <Pressable
                key={tab.key}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={tab.label}
                onPress={() => {
                  if (selected) return;
                  router.push(tab.href as never);
                }}
                style={({ pressed }) => [
                  styles.tab,
                  selected && styles.tabActive,
                  pressed && styles.tabPressed,
                ]}>
                <Ionicons name={tab.icon} size={15} color={selected ? GasTaColors.accent : GasTaColors.forestMuted} />
                <Text style={[styles.tabLabel, selected && styles.tabLabelActive]}>
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  brandMark: {
    width: 46,
    height: 46,
    borderRadius: 16,
    backgroundColor: GasTaColors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ rotate: '-8deg' }],
  },
  tabFloat: {
    marginBottom: 20,
  },
  tabRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 4,
    gap: 4,
    borderRadius: 14,
    backgroundColor: GasTaColors.white,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
  },
  tab: {
    flexDirection: 'row',
    gap: 4,
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 4,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabActive: {
    backgroundColor: GasTaColors.forestDark,
  },
  tabPressed: {
    opacity: 0.75,
  },
  tabLabel: {
    flexShrink: 0,
    fontSize: 13,
    fontWeight: '600',
    color: GasTaColors.forestMuted,
  },
  tabLabelActive: {
    color: GasTaColors.white,
    fontWeight: '700',
  },
});
