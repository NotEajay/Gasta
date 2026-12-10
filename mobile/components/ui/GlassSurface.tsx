import type { ReactNode } from 'react';
import { StyleSheet, View, type ViewProps } from 'react-native';

import { colors, radii } from '@/constants/Theme';

type GlassSurfaceProps = ViewProps & {
  intensity?: number;
  borderRadius?: number;
  variant?: 'default' | 'strong' | 'input';
};

export default function GlassSurface({
  children,
  style,
  intensity: _intensity,
  borderRadius = radii.lg,
  variant = 'default',
  ...props
}: GlassSurfaceProps) {
  return (
    <View
      style={[
        styles.shell,
        { borderRadius },
        variant === 'strong' && styles.elevated,
        variant === 'input' && { backgroundColor: colors.background },
        style,
      ]}
      {...props}>
      <View style={styles.content}>{children}</View>
    </View>
  );
}

export function AuthBackground({ children, canvas = 'cream' }: {
  children: ReactNode;
  canvas?: 'cream' | 'white';
}) {
  return (
    <View style={[styles.background, canvas === 'white' && { backgroundColor: colors.surface }]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  background: { flex: 1, backgroundColor: colors.background },
  shell: {
    position: 'relative',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  elevated: {
    shadowColor: colors.navy,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.05,
    shadowRadius: 20,
    elevation: 2,
  },
  content: { width: '100%' },
});
