import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Themed';
import { GasTaColors, palette, radii, spacing } from '@/constants/Theme';

interface SegmentedToggleProps<T extends string> {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  module?: string;
  compact?: boolean;
}

export default function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  accessibilityLabel,
  compact = false,
}: SegmentedToggleProps<T>) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={accessibilityLabel} style={[styles.wrap, compact && styles.wrapCompact]}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled }}
            aria-selected={selected}
            disabled={disabled}
            hitSlop={compact ? 4 : undefined}
            onPress={() => onChange(option.value)}
            style={[styles.item, compact && styles.itemCompact, selected && styles.itemActive]}>
            <Text style={[styles.label, compact && styles.labelCompact, selected && styles.labelActive]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    backgroundColor: GasTaColors.creamDark,
    borderRadius: radii.md,
    padding: 4,
    gap: 4,
    marginBottom: spacing.md,
  },
  item: {
    flex: 1,
    minHeight: 44,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemActive: {
    backgroundColor: GasTaColors.white,
  },
  wrapCompact: { padding: 3, gap: 3, borderRadius: 10, marginBottom: 8 },
  itemCompact: { minHeight: 36, paddingVertical: 6, borderRadius: 8 },
  labelCompact: { fontSize: 12, lineHeight: 18, letterSpacing: 0 },
  label: {
    color: GasTaColors.textSoft,
    fontSize: 14,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  labelActive: {
    color: GasTaColors.forestDark,
    fontWeight: '700',
  },
});
