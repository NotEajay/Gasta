import { Image, View } from 'react-native';

const wordmark = require('@/assets/images/gasta-wordmark-trimmed.png');
const symbol = require('@/assets/images/gasta-symbol.png');

// Crop only the export's transparent padding. The compact variant displays
// the symbol from the same artwork so both placements keep identical colors.
const BOUNDS = {
  wordmark: { x: 110, y: 24, width: 1930, height: 676 },
  symbol: { x: 110, y: 24, width: 534, height: 676 },
} as const;

export default function BrandWordmark({
  width,
  variant = 'wordmark',
}: {
  width: number;
  variant?: keyof typeof BOUNDS;
}) {
  const bounds = BOUNDS[variant];
  return (
    <View style={{ width, height: width * bounds.height / bounds.width, flexShrink: 0 }}>
      <Image
        accessibilityLabel="GasTa"
        accessibilityRole="image"
        resizeMode="contain"
        source={variant === 'symbol' ? symbol : wordmark}
        style={{ width: '100%', height: '100%' }}
      />
    </View>
  );
}
