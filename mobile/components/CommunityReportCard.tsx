import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '@/components/Themed';
import BrandMark from '@/components/ui/BrandMark';
import FuelTypeBadge from '@/components/ui/FuelTypeBadge';
import { GasTaColors as C, colors, palette, radii } from '@/constants/Theme';
import { VERIFY_CONFIRMATIONS_REQUIRED } from '@/constants/communityReports';
import { formatCurrency, formatDate, formatRelativeReportAge } from '@/lib/format';
import { isExpiredCommunityReport, isHistoricalCommunityReport, type PendingCommunityReport } from '@/lib/services/communityReports';

export default function CommunityReportCard({ report, own = false, awaiting = false, action }: {
  report: PendingCommunityReport; own?: boolean; awaiting?: boolean; action?: ReactNode;
}) {
  const expired = isExpiredCommunityReport(report);
  const historical = report.status === 'verified' && isHistoricalCommunityReport(report);
  const brand = report.station?.brand_label || report.station?.oil_company?.name;
  const hasDistinctBrand = !!brand && brand.trim().toLowerCase() !== report.station?.name?.trim().toLowerCase();
  const net = report.confirmation_count - (report.dispute_count ?? 0);
  const warning = !expired && (report.status === 'needs_review' || report.status === 'pending');
  const rejected = report.status === 'rejected';
  const label = expired && report.status !== 'verified' ? 'Expired' : report.status === 'verified' ? historical ? 'Verified · Historical' : 'Verified'
    : warning && (report.held_upvotes ?? 0) > 0 ? 'Flagged'
    : warning && net === 0 && report.confirmation_count > 0 ? 'Disputed'
    : report.status === 'needs_review' ? 'Needs review' : rejected ? 'Rejected'
    : awaiting ? 'Needs confirmation' : 'Pending';
  const tint = rejected ? palette.dangerSoft : warning ? colors.warningSoft : (historical || expired) ? C.creamDark : colors.successSoft;
  const ink = rejected ? C.error : warning ? colors.warning : (historical || expired) ? C.forestMuted : colors.success;
  return <View testID="fuel-community-card" style={styles.card}>
    <View style={styles.header}>
      <BrandMark brand={brand} slug={report.station?.oil_company?.slug} stationName={report.station?.name} size="md" />
      <View style={styles.copy}>
        <Text style={styles.name}>{report.station?.name ?? 'Station'}</Text>
        {hasDistinctBrand ? <Text style={styles.meta}>{brand}</Text> : null}
        <Text style={styles.age}>{formatRelativeReportAge(report.created_at)}{historical ? ` · ${formatDate(report.created_at)}` : ''}</Text>
      </View>
      <View style={styles.priceColumn}>
        <Text style={styles.price}>{formatCurrency(report.reported_price)}</Text>
        <Text style={styles.unit}>per liter</Text>
      </View>
    </View>
    <View style={styles.tags}>
      {report.fuel_type?.name ? <FuelTypeBadge fuelCode={report.fuel_type.code} label={report.fuel_type.name} /> : null}
      <View style={[styles.status, { backgroundColor: tint }]}>
        <Ionicons name={rejected ? 'close-circle-outline' : historical || expired ? 'time-outline' : report.status === 'verified' ? 'shield-checkmark-outline' : 'alert-circle-outline'} size={15} color={ink} />
        <Text style={[styles.statusText, { color: ink }]}>{label}</Text>
      </View>
      {own ? <Text style={styles.yours}>Your report</Text> : null}
    </View>
    {report.station?.address ? <View style={styles.address}>
      <Ionicons name="location-outline" size={15} color={C.forestMuted} />
      <Text style={[styles.meta, styles.copy]}>{report.station.address}</Text>
    </View> : null}
    {expired ? <Text style={styles.meta}>Historical observation · no longer used for current prices.</Text> : report.expires_at ? <Text style={styles.meta}>Valid until {formatDate(report.expires_at)} · may end sooner with a newer DOE week.</Text> : null}
    {(report.held_upvotes ?? 0) > 0 ? <Text style={styles.meta}>Voting pattern detected. Excluded upvotes: {report.held_upvotes}. Only eligible votes count toward the score.</Text> : null}
    <View style={styles.footer}>
      {action}
      <View style={styles.voteDetails}>
        <View style={styles.counts}>
          <View style={styles.count}><Ionicons name="checkmark-circle-outline" color={colors.success} size={15} /><Text style={styles.countText}>{report.confirmation_count} accurate</Text></View>
          <View style={styles.count}><Ionicons name="close-circle-outline" color={C.forestMuted} size={15} /><Text style={styles.countText}>{report.dispute_count ?? 0} not accurate</Text></View>
        </View>
        {warning ? <View style={styles.progressRow}>
          <View style={styles.track}><View style={[styles.progress, { width: `${Math.min(100, Math.max(0, net / VERIFY_CONFIRMATIONS_REQUIRED * 100))}%` }]} /></View>
          <Text style={styles.age}>{`Score ${net} · target +${VERIFY_CONFIRMATIONS_REQUIRED}`}</Text>
        </View> : null}
      </View>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  card: { backgroundColor: C.glassFillStrong, borderWidth: 1, borderColor: C.glassBorderSubtle, borderRadius: 16, padding: 18, gap: 12, marginBottom: 14, shadowColor: C.forestDark, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.05, shadowRadius: 5 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  copy: { flex: 1, minWidth: 0 },
  name: { color: C.forestDark, fontSize: 17, lineHeight: 23, fontWeight: '700' },
  meta: { color: C.forestMuted, fontSize: 13, lineHeight: 19 },
  age: { color: C.forestMuted, fontSize: 12, lineHeight: 17 },
  priceColumn: { alignItems: 'flex-end', flexShrink: 0, paddingLeft: 4 },
  price: { color: C.forestDark, fontSize: 23, lineHeight: 30, fontWeight: '700', fontVariant: ['tabular-nums'] },
  unit: { color: C.forestMuted, fontSize: 12, lineHeight: 17 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  yours: { backgroundColor: C.forestGlow, color: C.forest, fontSize: 11, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 6, borderRadius: radii.pill },
  statusText: { fontSize: 12, fontWeight: '600' },
  footer: { borderTopWidth: 1, borderTopColor: C.glassBorderSubtle, paddingTop: 12, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  voteDetails: { flexGrow: 1, flexShrink: 1, minWidth: 160, maxWidth: 260, gap: 7 },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' },
  count: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  countText: { fontSize: 12, lineHeight: 17, color: C.forestMuted, fontWeight: '500' },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  track: { flex: 1, minWidth: 36, height: 5, borderRadius: 3, overflow: 'hidden', backgroundColor: C.creamDark },
  progress: { height: 5, backgroundColor: C.forest },
  address: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
});
