import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import LabeledInput from '@/components/ui/LabeledInput';
import PrimaryButton from '@/components/ui/PrimaryButton';
import SelectField from '@/components/ui/SelectField';
import { GasTaColors as C, colors, palette } from '@/constants/Theme';
import { formatPeso } from '@/lib/format';
import { COMMUTE_MODES, MAX_COMMUTE_LEGS, commuteTotals, resolveComparisonDraft,
  type CommuteMode, type TripComparisonDraft } from '@/lib/tripComparison';

interface Props {
  value: TripComparisonDraft;
  onChange: (value: TripComparisonDraft) => void;
  error?: string | null;
}

export default function TripComparisonInputs({ value, onChange, error }: Props) {
  const [commuteOpen, setCommuteOpen] = useState(value.commutingEnabled);
  const [quoteOpen, setQuoteOpen] = useState(value.rideHailingEnabled);
  useEffect(() => { if (value.commutingEnabled) setCommuteOpen(true); }, [value.commutingEnabled]);
  useEffect(() => { if (value.rideHailingEnabled) setQuoteOpen(true); }, [value.rideHailingEnabled]);
  const patch = (update: Partial<TripComparisonDraft>) => onChange({ ...value, ...update });
  const updateLeg = (id: string, update: Partial<TripComparisonDraft['legs'][number]>) =>
    patch({ legs: value.legs.map(leg => leg.id === id ? { ...leg, ...update } : leg) });
  let commuteSummary = 'Add the rides you expect to take';
  try {
    const plan = resolveComparisonDraft({ ...value, rideHailingEnabled: false });
    if (plan.commute) {
      const totals = commuteTotals(plan.commute);
      commuteSummary = `${value.legs.length} ${value.legs.length === 1 ? 'leg' : 'legs'} · ${formatPeso(totals.fare)} · ${totals.minutes} min`;
    }
  } catch { /* The participant can finish entering the journey before validation is shown. */ }
  let quoteSummary = 'Use a quote from Grab or another service';
  try {
    const quote = resolveComparisonDraft({ ...value, commutingEnabled: false }).rideHailing;
    if (quote) quoteSummary = `${formatPeso(quote.fare)} · ${quote.minutes} min · your quote`;
  } catch { /* Keep an incomplete quote editable without presenting it as a valid estimate. */ }

  function header(kind: 'commute' | 'quote', title: string, summary: string) {
    const enabled = kind === 'commute' ? value.commutingEnabled : value.rideHailingEnabled;
    const open = kind === 'commute' ? commuteOpen : quoteOpen;
    const setOpen = kind === 'commute' ? setCommuteOpen : setQuoteOpen;
    const toggle = () => { patch(kind === 'commute' ? { commutingEnabled: !enabled } : { rideHailingEnabled: !enabled }); setOpen(!enabled); };
    return <View style={styles.header}>
      <View style={[styles.modeIcon, enabled && styles.modeIconActive]}>
        <Ionicons name={kind === 'commute' ? 'bus-outline' : 'car-outline'} size={19} color={C.forest} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`${title} details`}
        accessibilityState={{ expanded: enabled && open }} aria-expanded={enabled && open}
        onPress={() => { if (!enabled) toggle(); else setOpen(!open); }} style={styles.headerCopy}>
        <View style={styles.titleRow}><Text style={styles.title}>{title}</Text>
          <Ionicons name={enabled && open ? 'chevron-up' : 'chevron-down'} size={13} color={C.textMuted} /></View>
        <Text style={styles.caption}>{summary}</Text>
      </Pressable>
      <Pressable accessibilityRole="checkbox" accessibilityLabel={`Include ${title.toLowerCase()}`}
        accessibilityState={{ checked: enabled }} aria-checked={enabled} onPress={toggle} hitSlop={6} style={styles.checkboxTarget}>
        <View style={[styles.checkbox, enabled && styles.checkboxChecked]}>
          {enabled ? <Ionicons name="checkmark" size={15} color={C.white} /> : null}
        </View>
      </Pressable>
    </View>;
  }

  return <View testID="trip-comparison-inputs" style={styles.section}>
    <Text style={styles.sectionTitle}>Compare other ways</Text>
    <Text style={styles.scope}>One-way · 1 traveler · Own vehicle compares fuel cost</Text>
    <View style={styles.panel}>
      {header('commute', 'Commuting', commuteSummary)}
      {value.commutingEnabled && commuteOpen ? <View style={styles.body}>
        <Text style={styles.hint}>Enter each ride’s fare and travel time for the full journey.</Text>
        {value.legs.map((leg, index) => <View key={leg.id} style={styles.leg}>
          <View style={styles.legHeading}><Text style={styles.legNumber}>{index + 1}</Text>
            <View style={styles.modeField}><SelectField label={`Ride ${index + 1}`} appearance="standard" value={leg.mode}
              options={COMMUTE_MODES.map(mode => ({ ...mode }))}
              onChange={mode => updateLeg(leg.id, { mode: mode as CommuteMode, ...(mode === 'WALKING' ? { fare: '' } : {}) })} /></View>
            {value.legs.length > 1 ? <Pressable accessibilityRole="button" accessibilityLabel={`Remove ride ${index + 1}`}
              onPress={() => patch({ legs: value.legs.filter(item => item.id !== leg.id) })} style={styles.remove}>
              <Ionicons name="close" size={18} color={C.textMuted} /></Pressable> : null}
          </View>
          <View style={styles.fields}>
            {leg.mode !== 'WALKING' ? <View style={styles.field}><LabeledInput label={`Ride ${index + 1} fare (₱)`}
              value={leg.fare} onChangeText={fare => updateLeg(leg.id, { fare })} keyboardType="decimal-pad"
              placeholder="Fare per person" /></View> : <View style={styles.freeWalk}><Text style={styles.caption}>Walking</Text><Text style={styles.title}>No fare</Text></View>}
            <View style={styles.field}><LabeledInput label={`Ride ${index + 1} time (min)`} value={leg.minutes}
              onChangeText={minutes => updateLeg(leg.id, { minutes })} keyboardType="decimal-pad" placeholder="Travel time" /></View>
          </View>
        </View>)}
        <PrimaryButton label="Add another ride" size="sm" variant="secondary" disabled={value.legs.length >= MAX_COMMUTE_LEGS}
          onPress={() => {
            let id = 1;
            while (value.legs.some(leg => leg.id === `ride-${id}`)) id++;
            patch({ legs: [...value.legs, { id: `ride-${id}`, mode: 'TRICYCLE', fare: '', minutes: '' }] });
          }} />
        <LabeledInput label="Waiting & transfers (min)" value={value.waitingMinutes}
          onChangeText={waitingMinutes => patch({ waitingMinutes })} keyboardType="decimal-pad" placeholder="Optional extra time" />
        <Text style={styles.hint}>Times are added together. Add walking as its own leg; include waiting here.</Text>
      </View> : null}
    </View>
    <View style={styles.panel}>
      {header('quote', 'Ride-hailing', quoteSummary)}
      {value.rideHailingEnabled && quoteOpen ? <View style={styles.body}>
        <Text style={styles.hint}>Use your service’s quoted fare and total estimated time, including pickup.</Text>
        <View style={styles.fields}>
          <View style={styles.field}><LabeledInput label="Quoted fare (₱)" value={value.rideHailingFare}
            onChangeText={rideHailingFare => patch({ rideHailingFare })} keyboardType="decimal-pad" placeholder="Fare from your app" /></View>
          <View style={styles.field}><LabeledInput label="Total time (min)" value={value.rideHailingMinutes}
            onChangeText={rideHailingMinutes => patch({ rideHailingMinutes })} keyboardType="decimal-pad" placeholder="Pickup + travel" /></View>
        </View>
        <Text style={styles.hint}>Entered for this comparison. Check a fresh quote when reusing a saved route.</Text>
      </View> : null}
    </View>
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 10, marginBottom: 20 },
  sectionTitle: { color: C.forestDark, fontSize: 15, fontWeight: '700' },
  scope: { color: C.textMuted, fontSize: 11, lineHeight: 17, marginBottom: 2 },
  panel: { backgroundColor: C.white, borderColor: C.glassBorderSubtle, borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12 },
  headerCopy: { flex: 1, minHeight: 44, justifyContent: 'center', gap: 3 },
  title: { fontSize: 14, lineHeight: 20, color: C.forestDark, fontWeight: '700' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  caption: { fontSize: 11, lineHeight: 17, color: C.textMuted },
  modeIcon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: C.cream },
  modeIconActive: { backgroundColor: C.forestGlow },
  checkboxTarget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  checkbox: { width: 22, height: 22, borderRadius: 7, borderWidth: 1, borderColor: C.glassBorderSubtle, backgroundColor: C.white },
  checkboxChecked: { backgroundColor: colors.primary, borderColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  body: { borderTopWidth: 1, borderTopColor: C.glassBorderSubtle, padding: 14, gap: 12 },
  hint: { color: C.textMuted, fontSize: 12, lineHeight: 19 },
  leg: { gap: 10, borderBottomWidth: 1, borderBottomColor: C.glassBorderSubtle, paddingBottom: 12 },
  legHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  legNumber: { color: C.forest, fontSize: 12, fontWeight: '700', width: 18 },
  modeField: { flex: 1, minWidth: 0 },
  remove: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  fields: { flexDirection: 'row', gap: 10 },
  field: { flex: 1, minWidth: 0 },
  freeWalk: { flex: 1, justifyContent: 'center', gap: 5 },
  error: { color: palette.danger, fontSize: 12, lineHeight: 19 },
});
