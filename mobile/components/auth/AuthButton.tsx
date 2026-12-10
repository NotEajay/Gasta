import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import AnimatedPressable from '@/components/auth/AnimatedPressable';
import { GasTaColors, GasTaRadius } from '@/constants/Theme';

type AuthButtonProps = {
  label: string;
  onPress?: () => void;
  variant?: 'primary' | 'secondary' | 'ghost';
  loading?: boolean;
  disabled?: boolean;
  fontSize?: number;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
};

const HOVER_DURATION = 180;

export default function AuthButton({
  label,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  fontSize = 16,
  icon,
}: AuthButtonProps) {
  const isPrimary = variant === 'primary';
  const isSecondary = variant === 'secondary';
  const hoverProgress = useSharedValue(0);

  const animatedSurfaceStyle = useAnimatedStyle(() => {
    if (!isPrimary && !isSecondary) {
      return {};
    }

    if (isPrimary) {
      return {
        backgroundColor: interpolateColor(
          hoverProgress.value,
          [0, 1],
          [GasTaColors.forest, GasTaColors.forestDark],
        ),
      };
    }

    return {
      backgroundColor: interpolateColor(
        hoverProgress.value,
        [0, 1],
        [GasTaColors.white, GasTaColors.cream],
      ),
    };
  });

  const handleHoverIn = () => {
    if (!disabled && !loading && Platform.OS === 'web') {
      hoverProgress.value = withTiming(1, { duration: HOVER_DURATION });
    }
  };

  const handleHoverOut = () => {
    if (Platform.OS === 'web') {
      hoverProgress.value = withTiming(0, { duration: HOVER_DURATION });
    }
  };

  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: loading, disabled: disabled || loading }}
      disabled={disabled || loading}
      hoverScale={1.01}
      pressScale={0.975}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      onPress={onPress}
      style={[
        styles.base,
        isPrimary && styles.primary,
        isSecondary && styles.secondary,
        variant === 'ghost' && styles.ghost,
        (disabled || loading) && styles.disabled,
      ]}>
      {(isPrimary || isSecondary) && (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.surface,
            isPrimary && styles.primary,
            isSecondary && styles.secondary,
            animatedSurfaceStyle,
          ]}
        />
      )}
      <View style={styles.content}>
        {loading ? (
          <ActivityIndicator color={isPrimary ? GasTaColors.textOnForest : GasTaColors.forest} />
        ) : (
          <>
          {icon ? <Ionicons name={icon} size={18} color={isPrimary ? GasTaColors.white : GasTaColors.textPrimary} /> : null}
          <Text
            style={[
              styles.label,
              { fontSize },
              isPrimary && styles.primaryLabel,
              isSecondary && styles.secondaryLabel,
              variant === 'ghost' && styles.ghostLabel,
            ]}>
            {label}
          </Text>
          </>
        )}
      </View>
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  base: {
    width: '100%',
    borderRadius: GasTaRadius.sm,
    minHeight: 48,
    overflow: 'hidden',
    position: 'relative',
  },
  surface: {
    borderRadius: GasTaRadius.sm,
  },
  content: {
    minHeight: 48,
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: {
    backgroundColor: GasTaColors.forest,
    shadowColor: GasTaColors.forest,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0,
    shadowRadius: 12,
    elevation: 0,
  },
  secondary: {
    backgroundColor: GasTaColors.white,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
  },
  ghost: {
    backgroundColor: 'transparent',
  },
  disabled: {
    opacity: 0.5,
  },
  label: {
    fontWeight: '600',
    letterSpacing: 0,
  },
  primaryLabel: {
    color: GasTaColors.textOnForest,
  },
  secondaryLabel: {
    color: GasTaColors.textPrimary,
  },
  ghostLabel: {
    color: GasTaColors.forestDark,
    fontWeight: '600',
  },
});
