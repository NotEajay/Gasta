import { useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';

import { GasTaColors, GasTaRadius } from '@/constants/Theme';

type AuthTextFieldProps = TextInputProps & {
  label: string;
  fontSize?: number;
};

export default function AuthTextField({
  label,
  fontSize = 16,
  style,
  onFocus,
  onBlur,
  secureTextEntry,
  ...props
}: AuthTextFieldProps) {
  const [focused, setFocused] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={[styles.wrapper, focused && styles.wrapperFocused]}>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize={secureTextEntry ? 'none' : props.autoCapitalize}
        autoCorrect={secureTextEntry ? false : props.autoCorrect}
        placeholder={secureTextEntry ? 'Enter your password' : label === 'Email address' ? 'you@example.com' : label}
        placeholderTextColor={GasTaColors.textSoft}
        style={[styles.input, { fontSize }, style]}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        {...props}
        secureTextEntry={Boolean(secureTextEntry && !passwordVisible)}
      />
      {secureTextEntry ? <Pressable accessibilityRole="button" accessibilityLabel={`${passwordVisible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
        onPress={() => setPasswordVisible(value => !value)} style={styles.visibility}>
        <Ionicons name={passwordVisible ? 'eye-off-outline' : 'eye-outline'} size={20} color={GasTaColors.textMuted} />
      </Pressable> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { width: '100%', gap: 8 },
  label: { color: GasTaColors.textPrimary, fontSize: 13, lineHeight: 18, fontWeight: '500' },
  visibility: { width: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  wrapper: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    borderRadius: GasTaRadius.sm,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
    backgroundColor: GasTaColors.white,
    overflow: 'hidden',
  },
  wrapperFocused: { borderColor: GasTaColors.forest, backgroundColor: GasTaColors.white },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: GasTaColors.textPrimary,
  },
});
