import { searchVehicleCatalog, catalogVehicleLabel, catalogEfficiencyLabel } from '@/lib/vehicleCatalog';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Alert } from '@/lib/alert';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Themed';
import SupabaseSetupBanner from '@/components/SupabaseSetupBanner';
import TripSectionHeader from '@/components/trip/TripSectionHeader';
import { automaticTripComparison } from '@/lib/services/automaticTripComparison';
import LabeledInput from '@/components/ui/LabeledInput';
import LoadingState from '@/components/ui/LoadingState';
import PrimaryButton from '@/components/ui/PrimaryButton';
import PriorityBalanceBar from '@/components/ui/PriorityBalanceBar';
import { DEFAULT_MCDA_WEIGHTS } from '@/constants/mcda';
import { ExternalLink } from '@/components/ExternalLink';
import type { TransportModeCode } from '@/constants/transportModes';
import { HomeColors } from '@/constants/home';
import { GasTaColors, palette, radii, spacing, typography } from '@/constants/Theme';
import { useAuth } from '@/context/AuthProvider';
import { useTabBarScrollHandler } from '@/context/TabBarVisibility';
import { useResponsive } from '@/hooks/useResponsive';
import { formatPeso, transportModeLabel } from '@/lib/format';
import { weightsForTimePriority, weightsSumToOne } from '@/lib/mcda';
import { createSavedTrip } from '@/lib/services/savedTrips';
import { logTripToHistory } from '@/lib/services/trips';
import {
  resolveTripFuelPrice,
  type TripFuelPriceResult,
} from '@/lib/services/tripFuelPrice';
import {
  matchBulletinArea,
  regionFromCoordinates,
  reverseGeocodeCityOnly,
} from '@/lib/services/location';
import { fetchBulletinAreas, fetchLatestBulletinForRegion } from '@/lib/services/fuelPrices';
import type { DoeRegionCode } from '@/constants/regions';
import { fetchVehicleCatalog, fetchTripVehicles } from '@/lib/services/vehicles';
import { consumeTripSavedVehicle, stageTripVehicleDraft } from '@/lib/services/tripVehicleDraft';
import { calculateTripRecommendation } from '@/lib/tripCalculator';
import { COMMUTE_MODES, comparisonSetupForTemplate, comparisonSetupFromParam,
  emptyTripComparison, resolveComparisonDraft, type TripComparisonPlan } from '@/lib/tripComparison';
import {
  DirectionsError,
  getDrivingRoute,
  type DirectionsRoute,
} from '@/lib/services/googleMaps';
import { isSupabaseConfigured } from '@/lib/supabase';
import {
  consumeRouteSelection,
  type PickedRoutePoint,
  type RouteLocation,
} from '@/lib/services/routeSelection';
import {
  PlacesAutocompleteError,
  resolvePlaceSuggestion,
  searchPlaceSuggestions,
  type PlaceSuggestion,
} from '@/lib/services/googlePlacesAutocomplete';
import { getReadableAddress } from '@/lib/services/googleGeocoding';
import { restoreSavedTripOrigin, SavedTripOriginError } from '@/lib/services/savedTripOrigin';
import { useTheme } from '@/lib/useTheme';
import type { MCDAWeights, ModeEvaluation } from '@/types/mcda';
import type { Vehicle, VehicleCatalogEntry } from '@/types';

type RouteField = 'origin' | 'destination';

type PlaceSearchState = {
  field: RouteField | null;
  query: string;
  loading: boolean;
  suggestions: PlaceSuggestion[];
  error: string | null;
};

const EMPTY_PLACE_SEARCH: PlaceSearchState = {
  field: null,
  query: '',
  loading: false,
  suggestions: [],
  error: null,
};

function summaryModeIcon(mode: TransportModeCode): keyof typeof Ionicons.glyphMap {
  switch (mode) {
    case 'OWN_VEHICLE': return 'car-sport-outline';
    case 'COMMUTING': return 'bus-outline';
    case 'JEEPNEY': return 'bus-outline';
    case 'TRICYCLE': return 'bicycle-outline';
    case 'RIDE_HAILING': return 'car-outline';
    case 'WALKING': return 'walk-outline';
  }
}

function evaluationPrice(evaluation: ModeEvaluation): string {
  const detail = evaluation.journeyDetails;
  const model = detail?.kind === 'ride_hailing' ? detail.quote.model : null;
  return model ? `${formatPeso(model.fareMin)}–${formatPeso(model.fareMax)}` : formatPeso(evaluation.raw.fuelCost);
}

export default function TripOptimizerScreen() {
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    origin?: string;
    destination?: string;
    vehicleId?: string;
    fuelCostWeight?: string;
    travelTimeWeight?: string;
    templateName?: string;
    templateRunId?: string;
    comparisonSetup?: string;
  }>();
  const { user } = useAuth();
  const tabBarScrollHandler = useTabBarScrollHandler();
  const { isDesktop } = useResponsive();
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const tripScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [origin, setOrigin] = useState('');
  const [originLocation, setOriginLocation] = useState<RouteLocation | null>(
    null,
  );
  const [destination, setDestination] = useState('');
  const [routeInputHeights, setRouteInputHeights] = useState({ origin: 44, destination: 44 });
  const [destinationRouteValue, setDestinationRouteValue] = useState('');
  /**
   * Destination coordinates, kept alongside the Directions string so the trip
   * can be mapped to a DOE pricing area. `destinationRouteValue` is a
   * "lat,lng" payload consumed by Google Maps and is not meant to be parsed by
   * feature code, so the point is retained directly from the picker instead.
   * Stays null when the destination was typed as free text.
   */
  const [destinationPoint, setDestinationPoint] = useState<RouteLocation | null>(null);
  const pickedRouteActive = useRef(false);
  const dismissedTemplateRun = useRef<{ id: string | undefined } | null>(null);
  const [originWasEdited, setOriginWasEdited] = useState(false);
  const [originRestoreAttempt, setOriginRestoreAttempt] = useState(0);
  const [originRestoration, setOriginRestoration] = useState<{
    label: string; loading: boolean; error: string | null; canRetry: boolean;
  } | null>(null);
  const [templateName, setTemplateName] = useState('');
  /**
   * Inline validation for the missing-template-name case. This replaces the
   * previous `Alert.alert('Name required', ...)` so the field itself shows the
   * problem. It never changes the save payload or the service call.
   */
  const [templateNameError, setTemplateNameError] = useState<string | null>(null);
  const [efficiency, setEfficiency] = useState('14');
  const [manualTripFuelPrice, setManualTripFuelPrice] = useState('');
  const manualTripPriceRef = useRef(manualTripFuelPrice);
  manualTripPriceRef.current = manualTripFuelPrice;
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [catalog, setCatalog] = useState<VehicleCatalogEntry[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogSearchQuery, setCatalogSearchQuery] = useState('');
  const [catalogLimit, setCatalogLimit] = useState(12);
  useEffect(() => setCatalogLimit(12), [catalogSearchQuery]);
  const [catalogSearchExpanded, setCatalogSearchExpanded] = useState(false);
  const [selectedCatalogEntry, setSelectedCatalogEntry] = useState<VehicleCatalogEntry | null>(
    null,
  );
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | 'manual'>('manual');
  const [weights, setWeights] = useState<MCDAWeights>(DEFAULT_MCDA_WEIGHTS);
  const [comparisonDraft, setComparisonDraft] = useState(emptyTripComparison);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    kind: 'success' | 'error';
    name: string;
  } | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [placeSearch, setPlaceSearch] = useState<PlaceSearchState>(EMPTY_PLACE_SEARCH);
  const [resolvingPlaceId, setResolvingPlaceId] = useState<string | null>(null);
  const placeSearchRequestId = useRef(0);
  const placeResolveRequestId = useRef(0);
  const placeSearchAbort = useRef<AbortController | null>(null);
  const placeSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeDistanceKm, setRouteDistanceKm] = useState<number | null>(null);
  const [routeDurationMinutes, setRouteDurationMinutes] = useState<number | null>(null);
  const routeKey = JSON.stringify([
    originLocation ? `${originLocation.latitude},${originLocation.longitude}` : origin.trim(),
    destinationRouteValue || destination.trim(),
  ]);
  const [resolvedRouteKey, setResolvedRouteKey] = useState<string | null>(null);
  const compareInFlight = useRef<number | null>(null);
  const routePreviewRequestId = useRef(0);
  const fareRoutePath = useRef<{ key: string; points: DirectionsRoute['coordinates'] } | null>(null);
  const fareCityCache = useRef(new Map<string, string>());
  const optimizeAbort = useRef<AbortController | null>(null);
  const saveInFlight = useRef(false);
  const formRevision = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyStatus, setHistoryStatus] = useState<'unsaved' | 'saving' | 'saved'>('unsaved');
  const [historyFeedback, setHistoryFeedback] = useState<'saved' | 'error' | null>(null);
  const historyResult = useRef<ReturnType<typeof calculateTripRecommendation> | null>(null);
  const historySavingFor = useRef<ReturnType<typeof calculateTripRecommendation> | null>(null);
  const historySavedFor = useRef<ReturnType<typeof calculateTripRecommendation> | null>(null);
  const [vehicleError, setVehicleError] = useState<string | null>(null);
  const vehiclesLoaded = useRef(false);
  const selectedVehicleRef = useRef(selectedVehicleId);
  selectedVehicleRef.current = selectedVehicleId;
  const [lastOptimizeElapsedMs, setLastOptimizeElapsedMs] = useState<number | null>(null);
  const [result, setResult] = useState<ReturnType<typeof calculateTripRecommendation> | null>(null);

  useEffect(() => {
    // Native navigation can retain old template parameters while clearing them.
    // Only a new explicit Re-run may hydrate a form that Done has finished.
    if (dismissedTemplateRun.current &&
      (!params.templateRunId || params.templateRunId === dismissedTemplateRun.current.id)) return;
    dismissedTemplateRun.current = null;
    pickedRouteActive.current = false;
    setOriginWasEdited(false);
    setActiveStep(1);
    setComparisonDraft(comparisonSetupFromParam(params.comparisonSetup));
    setComparisonError(null);
    if (params.origin !== undefined) {
      setOrigin(params.origin);
      setOriginLocation(null);
    }
    if (params.destination !== undefined) {
      setDestination(params.destination);
      setDestinationRouteValue('');
      setDestinationPoint(null);
    }
    if (params.templateName) setTemplateName(params.templateName);
    if (params.vehicleId) {
      setSelectedVehicleId(params.vehicleId === 'manual' ? 'manual' : params.vehicleId);
    }
    if (params.fuelCostWeight && params.travelTimeWeight) {
      const fuelCost = Number(params.fuelCostWeight);
      const travelTime = Number(params.travelTimeWeight);
      if (weightsSumToOne({ fuelCost, travelTime })) {
        setWeights({ fuelCost, travelTime });
      }
    }
  }, [
    params.origin,
    params.destination,
    params.vehicleId,
    params.fuelCostWeight,
    params.travelTimeWeight,
    params.templateName,
    params.templateRunId,
    params.comparisonSetup,
  ]);

  useFocusEffect(
    useCallback(() => {
      const selection = consumeRouteSelection();
      if (!selection) return;
      setComparisonDraft(emptyTripComparison());
      setComparisonError(null);
      pickedRouteActive.current = true;
      setActiveStep(1);
      placeResolveRequestId.current += 1;
      placeSearchRequestId.current += 1;
      placeSearchAbort.current?.abort();
      if (placeSearchTimer.current) clearTimeout(placeSearchTimer.current);
      setPlaceSearch(EMPTY_PLACE_SEARCH);
      setResolvingPlaceId(null);
      setOrigin(selection.origin?.displayName ?? '');
      setOriginLocation(selection.origin);
      setDestination(selection.destination.displayName);
      setDestinationRouteValue(selection.destination.directionsValue);
      setDestinationPoint(selection.destination);
    }, [])
  );

  useFocusEffect(useCallback(() => {
    let cancelled = false;
    const saved = user ? consumeTripSavedVehicle(user.id) : null;
    if (saved) {
      selectedVehicleRef.current = saved.id;
      setSelectedVehicleId(saved.id);
      setVehicles(current => [saved, ...current.filter(vehicle => vehicle.id !== saved.id)]);
      if (Number(manualTripPriceRef.current) > 0) {
        setUseCustomFuelPrice(true);
        setCustomFuelPriceInput(manualTripPriceRef.current);
      }
    }
    async function load() {
      if (!isSupabaseConfigured) { setLoading(false); return; }
      try {
        const list = user ? await fetchTripVehicles(user.id) : [] as Vehicle[];
        if (cancelled) return;
        setVehicles(list);
        setVehicleError(null);
        const current = selectedVehicleRef.current;
        if (!list.some((vehicle) => vehicle.id === current)) {
          if (current !== 'manual') {
            setVehicleError('That vehicle is no longer available. Choose an active vehicle or enter vehicle details.');
          }
          setSelectedVehicleId(!vehiclesLoaded.current && !params.vehicleId ? list[0]?.id ?? 'manual' : 'manual');
        }
        vehiclesLoaded.current = true;
      } catch {
        if (!cancelled) {
          setVehicles([]);
          setSelectedVehicleId('manual');
          setVehicleError('Could not load your vehicles. Try reopening this tab, or enter vehicle details.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [user, params.vehicleId]));
  useEffect(() => {
    if (!catalogSearchExpanded || catalog.length) return;
    let cancelled = false;
    setCatalogLoading(true); setCatalogError(null);
    void fetchVehicleCatalog().then(rows => { if (!cancelled) setCatalog(rows); })
      .catch(() => { if (!cancelled) setCatalogError('Catalog unavailable. You can enter the vehicle details manually.'); })
      .finally(() => { if (!cancelled) setCatalogLoading(false); });
    return () => { cancelled = true; };
  }, [catalogSearchExpanded, catalog.length]);

  // Resolve restored labels through the same working Places API as manual selection.
  // Watch actual origin state too: reopening another template with the same label
  // can clear its coordinates even though params.origin itself has not changed.
  useEffect(() => {
    const label = params.origin?.trim();
    if (!user || !label || origin.trim() !== label || originLocation || originWasEdited || pickedRouteActive.current) {
      setOriginRestoration(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setOriginRestoration({ label, loading: true, error: null, canRetry: true });
    void restoreSavedTripOrigin(label, controller.signal).then((point) => {
      if (!cancelled) setOriginLocation(point);
    }).catch((error) => {
      if (!cancelled) setOriginRestoration({ label, loading: false,
        error: error instanceof SavedTripOriginError ? error.userMessage : 'Could not restore this saved origin. Check your connection and try again.',
        canRetry: error instanceof SavedTripOriginError ? error.canRetry : true });
    });
    return () => { cancelled = true; controller.abort(); };
  }, [params.origin, origin, originLocation, originWasEdited, originRestoreAttempt, user?.id]);

  const selectedVehicle = vehicles.find((vehicle) => vehicle.id === selectedVehicleId);
  const hasRegisteredVehicles = vehicles.length > 0;
  const isManualVehicle = selectedVehicleId === 'manual';

  const catalogSearchResults = useMemo(() => {
    if (!catalogSearchQuery.trim() || selectedCatalogEntry) return [];
    return searchVehicleCatalog(catalog, catalogSearchQuery);
  }, [catalog, catalogSearchQuery, selectedCatalogEntry]);

  useEffect(() => {
    if (!selectedVehicle) return;
    setEfficiency(String(selectedVehicle.fuel_efficiency_km_per_liter));
  }, [selectedVehicle]);

  const handleSelectCatalogEntry = useCallback((entry: VehicleCatalogEntry) => {
    setSelectedCatalogEntry(entry);
    setEfficiency(entry.fuel_efficiency_km_per_liter == null ? '' : String(entry.fuel_efficiency_km_per_liter));
    setCatalogSearchQuery('');
  }, []);

  const handleClearCatalogSelection = useCallback(() => {
    setSelectedCatalogEntry(null);
  }, []);

  const handleVehicleChipChange = useCallback((vehicleId: string) => {
    setSelectedVehicleId(vehicleId === 'manual' ? 'manual' : vehicleId);
    if (vehicleId === 'manual') return;
    setSelectedCatalogEntry(null);
    setCatalogSearchQuery('');
  }, []);

  /*
   * Trusted fuel price for this trip.
   *
   * Replaces `vehicle.last_refill_price` as the optimizer's price input. A
   * refill figure is what the driver happened to pay at one past fill-up, which
   * is a poor proxy for what fuel costs around the trip being planned. The
   * resolver prefers a fresh VERIFIED community price for the trip's region and
   * the vehicle's fuel type, then falls back to the official DOE bulletin.
   * Pending / unverified community reports are never consulted.
   *
   * A manual trip still lets the user type a price, because that is an explicit
   * input for this specific trip rather than a stored historical value.
   */
  const [tripFuelPrice, setTripFuelPrice] = useState<TripFuelPriceResult | null>(null);
  const [tripFuelPriceLoading, setTripFuelPriceLoading] = useState(false);
  /*
   * Optional per-trip price override.
   *
   * Off by default, so the trusted automatic price (verified community > DOE) is
   * what normally drives the cost. Toggled on only when the driver knows better
   * than the bulletin -- e.g. they just paid, or saw a price at a station.
   *
   * Lifetime is intentionally one screen. It is never written back to the
   * vehicle, never turned into a refill, and never submitted as a community
   * report, so it cannot silently become a trusted price for anyone else.
   */
  const [useCustomFuelPrice, setUseCustomFuelPrice] = useState(false);
  const [customFuelPriceInput, setCustomFuelPriceInput] = useState('');
  const [customFuelPriceError, setCustomFuelPriceError] = useState<string | null>(null);
  const [customPriceConfirmed, setCustomPriceConfirmed] = useState(false);
  /**
   * The comparison result is presented in a bottom sheet, which is the single
   * canonical place it appears. The form underneath keeps its state, so
   * closing the sheet keeps its inputs; Done starts a fresh trip.
   */
  const [showResultSheet, setShowResultSheet] = useState(false);
  const [showCostBreakdown, setShowCostBreakdown] = useState(false);
  const [showTemplateForm, setShowTemplateForm] = useState(false);
  const [showFullRoute, setShowFullRoute] = useState(false);
  useEffect(() => {
    setShowCostBreakdown(false);
    setShowTemplateForm(false);
    setShowFullRoute(false);
    setSaveFeedback(null);
  }, [result]);

  const manualPriceValue = useMemo(() => {
    if (!isManualVehicle && !useCustomFuelPrice) return null;
    const manual = Number((isManualVehicle ? manualTripFuelPrice : customFuelPriceInput).trim());
    return Number.isFinite(manual) && manual > 0 ? manual : null;
  }, [isManualVehicle, useCustomFuelPrice, customFuelPriceInput, manualTripFuelPrice]);

  /*
   * Where the fuel for this trip would actually be bought.
   *
   * ORIGIN first, not destination. An own-vehicle trip normally fuels up near
   * where it starts, so pricing the trip at the destination area was quietly
   * wrong for any long cross-region route. The destination is still used, fully,
   * for routing and the Directions call.
   *
   * Precedence:
   *   1. explicit origin coordinates (picked on the map)
   *   2. the device's current location, when there is no explicit origin
   *   3. nearest-centroid region from those coordinates
   *   4. the area a bulletin actually publishes for that region
   *   5. nothing -> the screen says the price is unavailable
   */
  const [originPlace, setOriginPlace] = useState<{
    regionCode: DoeRegionCode;
    city: string | null;
    originKey: string;
  } | null>(null);
  const [originArea, setOriginArea] = useState<string | null>(null);
  const [originAreaKey, setOriginAreaKey] = useState<string | null>(null);
  const originKey = originLocation ? `${originLocation.latitude},${originLocation.longitude}` : null;
  const matchedOriginArea = originAreaKey === originKey ? originArea : null;

  const tripRegion = useMemo(
    () => originLocation ? regionFromCoordinates(originLocation.latitude, originLocation.longitude) : null,
    [originLocation]
  );

  /*
   * Only ever reached once a region is known, and it resolves the bulletin
   * itself rather than depending on Prices state: Trip does not hold a
   * bulletin. It asks the region for its real areas and returns a matching real
   * area name, or null. It never invents one, so a failed match simply leaves
   * Area unset and the price falls back to the region figure.
   */
  useEffect(() => {
    if (!originPlace?.city || originPlace.originKey !== originKey) {
      setOriginArea(null);
      return;
    }
    let cancelled = false;
    setOriginArea(null);
    void (async () => {
      try {
        const week = await fetchLatestBulletinForRegion(originPlace.regionCode);
        if (cancelled) return;
        if (!week) {
          setOriginArea(null);
          return;
        }
        const areas = await fetchBulletinAreas(week.id, originPlace.regionCode);
        if (!cancelled) {
          setOriginArea(matchBulletinArea(originPlace.city, areas));
          setOriginAreaKey(originKey);
        }
      } catch {
        if (!cancelled) setOriginArea(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [originPlace, originKey]);

  /*
   * Derive the origin's place from the origin the map picker returned.
   *
   * There is deliberately NO second location control on this screen: the picker
   * already offers "Current location", and it is the single place location is
   * chosen. What this screen needs is not a control but the resolved geography
   * for whatever origin came back.
   *
   * The region is computed synchronously from the coordinates, so the price
   * geography is correct immediately. The city is reverse-geocoded once per
   * origin change (and the location service caches per session), purely to try
   * to match a real bulletin area. A failed or absent city is harmless: the
   * area simply stays unset and pricing falls back to the regional figure.
   */
  useEffect(() => {
    if (!originLocation) {
      setOriginPlace(null);
      return;
    }
    const regionCode = regionFromCoordinates(originLocation.latitude, originLocation.longitude);
    let cancelled = false;
    setOriginArea(null);
    setOriginPlace({ regionCode, city: null, originKey: `${originLocation.latitude},${originLocation.longitude}` });
    void reverseGeocodeCityOnly(originLocation.latitude, originLocation.longitude).then(
      (city) => {
        if (cancelled) return;
        setOriginPlace({ regionCode, city, originKey: `${originLocation.latitude},${originLocation.longitude}` });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [originLocation]);

  /*
   * The single number the existing MCDA consumes. `calculateTripRecommendation`
   * takes a plain `fuelPricePerLiter: number` and that contract is preserved:
   * only the *source* of the number changed. It stays null when no trusted
   * price exists, so the optimizer refuses to score rather than invent a cost.
   */
  const effectiveFuelPrice = useMemo(() => {
    // Precedence: manual > verified community > DOE > unavailable.
    if (isManualVehicle || useCustomFuelPrice) return manualPriceValue;
    if (!tripFuelPrice || tripFuelPrice.status !== 'ok') return null;
    return tripFuelPrice.price.pricePerLiter;
  }, [manualPriceValue, isManualVehicle, tripFuelPrice, useCustomFuelPrice]);

  /**
   * Own-vehicle cost breakdown, derived from the SAME numbers the calculator
   * already used.
   *
   * `buildModeRawScores` computes `ownFuelCost` as exactly
   * `(distanceKm / fuelEfficiencyKmPerLiter) * fuelPricePerLiter`, so the litres
   * shown here are that same quotient and the total is the figure MCDA already
   * produced. Nothing is recomputed with a second formula, and
   * `tripCalculator.ts` is untouched -- `raw.fuelCost` is displayed as the total
   * rather than being multiplied out again.
   */
  const ownVehicleBreakdown = useMemo(() => {
    if (!result?.recommended || result.recommended.modeCode !== 'OWN_VEHICLE') return null;
    if (routeDistanceKm == null || effectiveFuelPrice == null) return null;
    const efficiencyKmPerLiter = result.recommended.vehicleDetails?.efficiency ?? Number(efficiency.trim());
    if (!Number.isFinite(efficiencyKmPerLiter) || efficiencyKmPerLiter <= 0) return null;

    const litersNeeded = routeDistanceKm / efficiencyKmPerLiter;
    return {
      distanceKm: routeDistanceKm,
      efficiencyKmPerLiter,
      litersNeeded,
      pricePerLiter: result.recommended.vehicleDetails?.price ?? effectiveFuelPrice,
      // The authoritative total: straight from the MCDA evaluation.
      totalCost: result.recommended.raw.fuelCost,
    };
  }, [result, routeDistanceKm, effectiveFuelPrice, efficiency]);

  /** Which source produced the number the MCDA used, for the result card. */
  const fuelPriceProvenance = useMemo(() => {
    if (manualPriceValue != null) {
      return { label: 'Your price', detail: 'Entered for this trip only' };
    }
    if (!useCustomFuelPrice && tripFuelPrice?.status === 'ok') {
      return { label: tripFuelPrice.price.sourceLabel, detail: tripFuelPrice.price.detail };
    }
    return null;
  }, [manualPriceValue, tripFuelPrice, useCustomFuelPrice]);

  /**
   * Per-mode confidence line, straight from the fare configuration.
   *
   * A mode with `fareSource` is a regulated figure and names the guide and its
   * class. A mode without one is a local assumption, and says so. That
   * distinction is the point: the optimizer may compare them, but it must not
   * present all of them as equally authoritative.
   *
   * Declared after `fuelPriceProvenance` because it reads it.
   */
  const modeFareNote = useCallback(
    (mode: TransportModeCode): string => {
      if (mode === 'OWN_VEHICLE') {
        return fuelPriceProvenance
          ? `Estimated fuel cost · ${fuelPriceProvenance.label}`
          : 'Estimated fuel cost';
      }
      if (mode === 'WALKING') return 'No fare';
      return result?.fares.find(fare => fare.mode === mode)?.note ?? 'Fare unavailable';
    },
    [fuelPriceProvenance, result]
  );

  /**
   * What the recommended mode's cost number actually represents.
   *
   * For OWN_VEHICLE it really is a fuel cost: a trusted price multiplied by the
   * litres the trip needs. For every other mode `raw.fuelCost` is a FARE taken
   * from the configured constants, so calling it "fuel cost" was simply wrong.
   * They are estimates from static configuration, not quotes, and the copy now
   * says so rather than implying a live or exact fare.
   */
  const recommendedCost = useMemo(() => {
    const mode = result?.recommended?.modeCode;
    if (!mode) return null;
    if (mode === 'OWN_VEHICLE') {
      return {
        label: 'Trip fuel cost (you spend)',
        sourceNote: result?.recommended.vehicleDetails?.source || (fuelPriceProvenance
          ? `${fuelPriceProvenance.label} · ${fuelPriceProvenance.detail}`
          : null),
        disclaimer: null as string | null,
      };
    }
    const modeName = transportModeLabel(mode).toLowerCase();
    if (mode === 'COMMUTING' || (mode === 'RIDE_HAILING' && result?.groupedComparison)) {
      const commuteEstimate = result?.recommended.journeyDetails?.kind === 'commuting'
        ? result.recommended.journeyDetails.commute.estimate : null;
      return {
        label: mode === 'COMMUTING' ? commuteEstimate ? 'Estimated jeepney fare' : 'Total commute fare' : 'Ride-hailing planning estimate',
        sourceNote: mode === 'COMMUTING' ? commuteEstimate ? 'LTFRB fare guide · traditional jeepney · one boarding' : 'Google Maps transit fare · one traveler' : result?.recommended.journeyDetails?.kind === 'ride_hailing' && result.recommended.journeyDetails.quote.model ? 'Sedan rate model · 2× scenario used for comparison · driving time excludes pickup wait' : 'Grab upper fare estimate · Google driving duration plus pickup ETA',
        disclaimer: commuteEstimate ? 'One direct jeepney ride assumed. Extra rides and transfers may cost more; route availability is not verified.'
          : mode === 'RIDE_HAILING' ? 'Planning estimate, not a live quote. Pickup charges, tolls and other fees are extra; availability is not checked.' : null,
      };
    }
    return {
      label: `Trip ${modeName} fare (you spend)`,
      sourceNote: mode === 'WALKING' ? 'No fare · walking time is an estimate'
        : `${result?.fares.find(fare => fare.mode === mode)?.source?.authority ?? 'Fare estimate'} · one passenger`,
      disclaimer:
        mode === 'RIDE_HAILING' ? 'Actual app fare may vary with traffic and demand.' : null,
    };
  }, [result, fuelPriceProvenance]);

  const missingFuelPrice =
    !isManualVehicle && tripFuelPrice !== null && tripFuelPrice.status === 'unavailable';

  /*
   * Resolve the trusted price whenever the inputs that define it change.
   *
   * Keyed on the vehicle's fuel type and the trip's region, so switching
   * vehicle, changing destination, or moving to a different DOE area recomputes
   * the source and its date. A stale price from a previous selection cannot
   * survive: the previous result is cleared before the new one is requested,
   * and the fetch is guarded against out-of-order resolution.
   */
  useEffect(() => {
    if (isManualVehicle) {
      setTripFuelPrice(null);
      setTripFuelPriceLoading(false);
      return;
    }
    const fuelTypeId = selectedVehicle?.fuel_type_id ?? null;
    if (!fuelTypeId || !tripRegion) {
      setTripFuelPrice(null);
      setTripFuelPriceLoading(false);
      return;
    }

    let cancelled = false;
    setTripFuelPriceLoading(true);
    setTripFuelPrice(null);
    void resolveTripFuelPrice({ fuelTypeId, regionCode: tripRegion, areaName: matchedOriginArea })
      .then((result) => {
        if (!cancelled) setTripFuelPrice(result);
      })
      .catch(() => {
        if (!cancelled) {
          setTripFuelPrice({
            status: 'unavailable',
            reason: 'error',
            message: 'Could not load current fuel prices.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setTripFuelPriceLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isManualVehicle, selectedVehicle?.fuel_type_id, tripRegion, matchedOriginArea]);

  useEffect(() => {
    if (!isManualVehicle && !useCustomFuelPrice && !customFuelPriceError) return;
    const raw = (isManualVehicle ? manualTripFuelPrice : customFuelPriceInput).trim();
    if (raw === '') {
      setCustomFuelPriceError(null);
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      setCustomFuelPriceError('Enter a number, for example 80.00');
    } else if (value <= 0) {
      setCustomFuelPriceError('Enter a price greater than zero.');
    } else {
      setCustomFuelPriceError(null);
    }
  }, [customFuelPriceInput, useCustomFuelPrice, customFuelPriceError, isManualVehicle, manualTripFuelPrice]);

  const optimizeRequestId = useRef(0);

  /*
   * Inputs stay editable without recalculating. Changing them invalidates the
   * COMPARISON, so the stale result and sheet are cleared here.
   *
   * The old preview may remain visible as "Updating", but its endpoint key
   * must match before it can be scored, compared or saved.
   *
   * Priority changes invalidate the comparison but retain the resolved route,
   * so the next explicit comparison does not need another Directions request.
   */
  useEffect(() => {
    optimizeRequestId.current += 1;
    optimizeAbort.current?.abort();
    compareInFlight.current = null;
    setOptimizing(false);
    setResult(null);
    historyResult.current = null;
    historySavingFor.current = null;
    historySavedFor.current = null;
    setHistoryStatus('unsaved');
    setHistoryFeedback(null);
    setRouteError(null);
    setLastOptimizeElapsedMs(null);
    setHistoryError(null);
    setShowResultSheet(false);
  }, [
    destination,
    destinationRouteValue,
    destinationPoint,
    efficiency,
    isManualVehicle,
    effectiveFuelPrice,
    manualTripFuelPrice,
    origin,
    originLocation,
    selectedVehicleId,
    weights,
    comparisonDraft, vehicles, selectedVehicleId, tripRegion, matchedOriginArea, fuelPriceProvenance,
  ]);

  /*
   * Resolve the driving route as soon as the endpoints are set.
   *
   * Distance used to appear only after "Compare trip costs", because the single
   * Directions call lived inside the optimize handler. That made a user pick two
   * endpoints and get nothing back until they had also committed to a
   * comparison -- the number needed in order to judge the route was hidden behind
   * the very action meant to use it.
   *
   * This resolves the route on its own, from route/directions state, so the
   * Route card updates as soon as the endpoints settle. Compare reuses this
   * route when it matches the current endpoints, or fetches it if needed.
   *
   * Debounced so it never fires per keystroke, and guarded so a stale response
   * from a previous pair of endpoints cannot overwrite the current one. Clearing
   * the endpoints clears the distance rather than leaving a stale figure.
   */
  /*
   * Whether a replacement route is in flight.
   *
   * Kept SEPARATE from `routeDistanceKm` on purpose. A single piece of state
   * forced a choice: either keep showing the old distance while the new one
   * loads (then the number is briefly wrong), or clear it (then the row blinks
   * out and back). Holding the last good value and flagging "loading"
   * independently lets the row stay put and just read `Updating…`.
   */
  const [routePreviewLoading, setRoutePreviewLoading] = useState(false);

  useEffect(() => {
    const originText = origin.trim();
    const destinationText = destination.trim();

    // Only an ACTUALLY cleared endpoint removes the preview. Changing one keeps
    // the last valid distance on screen until its replacement arrives.
    if (!originText || !destinationText) {
      setRoutePreviewLoading(false);
      setResolvedRouteKey(null);
      setRouteDistanceKm(null);
      setRouteDurationMinutes(null);
      return;
    }

    const originForDirections = originLocation
      ? `${originLocation.latitude},${originLocation.longitude}`
      : originText;
    const destinationForDirections = destinationRouteValue || destinationText;

    let cancelled = false;
    const previewId = ++routePreviewRequestId.current;
    setRoutePreviewLoading(true);

    const timer = setTimeout(() => {
      if (previewId !== routePreviewRequestId.current) return;
      void getDrivingRoute(originForDirections, destinationForDirections)
        .then((route) => {
          if (cancelled || previewId !== routePreviewRequestId.current) return;
          // Both values land in the same commit, so the chip never shows a new
          // distance beside a stale duration.
          fareRoutePath.current = { key: routeKey, points: route.coordinates };
          setResolvedRouteKey(routeKey);
          setRouteDistanceKm(route.distanceKm);
          setRouteDurationMinutes(route.durationMinutes);
          setRoutePreviewLoading(false);
        })
        .catch((error) => {
          if (cancelled || previewId !== routePreviewRequestId.current) return;
          setResolvedRouteKey(null);
          setRouteDistanceKm(null);
          setRouteDurationMinutes(null);
          setRouteError(error instanceof DirectionsError ? error.userMessage : "Couldn’t load this route. Please try again.");
          setRoutePreviewLoading(false);
        });
    }, ROUTE_PREVIEW_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      // Timer cleared here, so a superseded request never sets the flag off
      // while the newer one is still in flight.
      clearTimeout(timer);
    };
  }, [origin, destination, originLocation, destinationRouteValue, routeKey]);

  // Comparing never writes history. Only an explicit Save to history action does.
  const presentComparison = useCallback((scored: ReturnType<typeof calculateTripRecommendation>) => {
    historyResult.current = scored;
    historySavingFor.current = null;
    historySavedFor.current = null;
    setHistoryStatus('unsaved');
    setHistoryError(null);
    setHistoryFeedback(null);
    setResult(scored);
    setShowResultSheet(true);
  }, []);

  const handleSaveHistory = useCallback(async () => {
    const scored = result;
    if (!scored?.recommended || historyResult.current !== scored || routeDistanceKm == null || resolvedRouteKey !== routeKey) return;
    if (historySavingFor.current === scored || historySavedFor.current === scored) return;
    if (!user) {
      setHistoryError('Sign in to save this trip to history. Your estimate is still available.');
      setHistoryFeedback('error');
      return;
    }
    historySavingFor.current = scored;
    setHistoryStatus('saving');
    setHistoryError(null);
    try {
      await logTripToHistory({
        userId: user.id,
        vehicleId: scored.recommended.modeCode === 'OWN_VEHICLE' ? scored.recommended.vehicleId || (selectedVehicleId === 'manual' ? null : selectedVehicleId) : null,
        distanceKm: routeDistanceKm,
        originLabel: origin.trim() || undefined,
        destinationLabel: destination.trim() || undefined,
        weights,
        evaluations: scored.evaluations,
        recommendedModeCode: scored.recommended.modeCode,
      });
      if (!mounted.current || historyResult.current !== scored) return;
      historySavedFor.current = scored;
      setHistoryStatus('saved');
      setHistoryFeedback('saved');
    } catch {
      if (!mounted.current || historyResult.current !== scored) return;
      setHistoryStatus('unsaved');
      setHistoryError('This trip could not be saved to Trip History. Your estimate is still here; check your connection and try again.');
      setHistoryFeedback('error');
    } finally {
      if (historySavingFor.current === scored) historySavingFor.current = null;
    }
  }, [result, routeDistanceKm, resolvedRouteKey, routeKey, user, selectedVehicleId, origin, destination, weights]);

  const handleRouteQueryChange = useCallback(
    (field: RouteField, value: string) => {
      // Fare and time assumptions apply only to the selected endpoints.
      setComparisonDraft(emptyTripComparison());
      setComparisonError(null);
      if (field === 'origin') {
        setOriginWasEdited(true);
        setOrigin(value);
        setOriginLocation(null);
        setOriginPlace(null);
      } else {
        setDestination(value);
        setDestinationRouteValue('');
        setDestinationPoint(null);
      }

      placeResolveRequestId.current += 1;
      placeSearchRequestId.current += 1;
      placeSearchAbort.current?.abort();
      placeSearchAbort.current = null;
      if (placeSearchTimer.current) {
        clearTimeout(placeSearchTimer.current);
        placeSearchTimer.current = null;
      }

      const trimmed = value.trim();
      if (trimmed.length < 2) {
        setPlaceSearch(EMPTY_PLACE_SEARCH);
        setResolvingPlaceId(null);
        return;
      }

      const requestId = ++placeSearchRequestId.current;
      const abortController = new AbortController();
      placeSearchAbort.current = abortController;
      const biasPoint =
        field === 'destination'
          ? originLocation
          : destinationPoint
            ? {
                latitude: destinationPoint.latitude,
                longitude: destinationPoint.longitude,
              }
            : null;

      placeSearchTimer.current = setTimeout(() => {
        setPlaceSearch({
          field,
          query: trimmed,
          loading: true,
          suggestions: [],
          error: null,
        });
        void searchPlaceSuggestions(
          trimmed,
          biasPoint
            ? { latitude: biasPoint.latitude, longitude: biasPoint.longitude }
            : undefined,
          abortController.signal,
        )
          .then((suggestions) => {
            if (requestId !== placeSearchRequestId.current) return;
            setPlaceSearch({
              field,
              query: trimmed,
              loading: false,
              suggestions,
              error: null,
            });
          })
          .catch((error) => {
            if (
              requestId !== placeSearchRequestId.current ||
              abortController.signal.aborted
            ) {
              return;
            }
            setPlaceSearch({
              field,
              query: trimmed,
              loading: false,
              suggestions: [],
              error:
                error instanceof PlacesAutocompleteError
                  ? error.userMessage
                  : 'Could not search for that location.',
            });
          })
          .finally(() => {
            if (placeSearchAbort.current === abortController) {
              placeSearchAbort.current = null;
            }
          });
      }, 300);
    },
    [destinationPoint, originLocation],
  );

  const handlePlaceSuggestionPress = useCallback(
    async (field: RouteField, suggestion: PlaceSuggestion) => {
      const requestId = ++placeResolveRequestId.current;
      setResolvingPlaceId(suggestion.placeId);
      setPlaceSearch({
        field,
        query: suggestion.description,
        loading: false,
        suggestions: [],
        error: null,
      });

      if (field === 'origin') {
        setOriginWasEdited(true);
        setOrigin(suggestion.description);
        setOriginLocation(null);
        setOriginPlace(null);
      } else {
        setDestination(suggestion.description);
        setDestinationRouteValue('');
        setDestinationPoint(null);
      }

      try {
        const place = await resolvePlaceSuggestion(suggestion.placeId);
        if (requestId !== placeResolveRequestId.current) return;

        const point: PickedRoutePoint = {
          displayName:
            field === 'origin'
              ? getReadableAddress(place.description)
              : place.description,
          latitude: place.latitude,
          longitude: place.longitude,
          directionsValue: `${place.latitude},${place.longitude}`,
        };

        if (field === 'origin') {
          setOrigin(point.displayName);
          setOriginLocation(point);
        } else {
          setDestination(point.displayName);
          setDestinationRouteValue(point.directionsValue);
          setDestinationPoint(point);
        }
        setPlaceSearch(EMPTY_PLACE_SEARCH);
        setResolvingPlaceId(null);
      } catch (error) {
        if (requestId !== placeResolveRequestId.current) return;
        setResolvingPlaceId(null);
        setPlaceSearch({
          field,
          query: suggestion.description,
          loading: false,
          suggestions: [],
          error:
            error instanceof PlacesAutocompleteError
              ? error.userMessage
              : "Could not load that place's exact location.",
        });
      }
    },
    [],
  );

  useEffect(() => {
    return () => {
      optimizeRequestId.current += 1;
      routePreviewRequestId.current += 1;
      optimizeAbort.current?.abort();
      placeSearchRequestId.current += 1;
      placeResolveRequestId.current += 1;
      placeSearchAbort.current?.abort();
      if (placeSearchTimer.current) clearTimeout(placeSearchTimer.current);
    };
  }, []);

  const handleOptimize = useCallback(async () => {
    if (optimizing || compareInFlight.current !== null) return;

    if (!origin.trim() || !destination.trim()) {
      setRouteError('Enter both an origin and a destination before optimizing.');
      return;
    }

    const fuelEfficiencyKmPerLiter = Number(efficiency.trim());
    const price = effectiveFuelPrice;
    if (!Number.isFinite(fuelEfficiencyKmPerLiter) || fuelEfficiencyKmPerLiter <= 0) {
      Alert.alert('Invalid fuel efficiency', isManualVehicle
        ? 'Enter a fuel efficiency greater than zero.'
        : 'Update this vehicle’s efficiency in Vehicles, or choose Other vehicle to enter details.');
      return;
    }
    if (!weightsSumToOne(weights)) {
      Alert.alert('Invalid weights', 'Criterion weights must sum to 1.0.');
      return;
    }
    if (!isManualVehicle && !selectedVehicle) {
      Alert.alert('Vehicle required', 'Select a registered vehicle before optimizing.');
      return;
    }
    if (price == null || !Number.isFinite(price) || price <= 0) {
      // Refuse to score rather than inventing a cost. The MCDA still needs one
      // numeric fuel price, so a route with no trusted price simply is not
      // ranked until a current DOE, verified community, or user-entered price
      // exists.
      Alert.alert(
        'Current fuel price unavailable',
        isManualVehicle
          ? 'Enter the fuel price (₱/L) for this trip before optimizing.'
          : customFuelPriceError ??
            (tripFuelPrice?.status === 'unavailable'
              ? tripFuelPrice.message
              : 'No current DOE or verified community price is available for this fuel yet.')
      );
      return;
    }

    const scoreTrip = async (distanceKm: number, durationMinutes: number, path: DirectionsRoute['coordinates'] = []) => {
      const comparisonRequest = automaticTripComparison({ origin: originLocation ? `${originLocation.latitude},${originLocation.longitude}` : origin,
        destination: destinationRouteValue || destination, pickUp: originLocation ?? path[0],
        dropOff: destinationPoint ?? path[path.length - 1], drivingMinutes: durationMinutes, distanceKm }, optimizeAbort.current?.signal);
      const prices = new Map<string, Promise<TripFuelPriceResult>>();
      const activeVehicles = vehicles.filter(vehicle => vehicle.archived_at == null);
      const candidates = await Promise.all(activeVehicles.map(async vehicle => {
        const efficiency = Number(vehicle.fuel_efficiency_km_per_liter);
        if (!(efficiency > 0) || !Number.isFinite(efficiency)) return null;
        let fuelPrice = vehicle.id === selectedVehicleId ? price : null;
        let source = vehicle.id === selectedVehicleId ? fuelPriceProvenance?.detail ?? 'Trip fuel price' : '';
        if (fuelPrice == null && tripRegion && vehicle.fuel_type_id) {
          if (!prices.has(vehicle.fuel_type_id)) prices.set(vehicle.fuel_type_id, resolveTripFuelPrice({ fuelTypeId: vehicle.fuel_type_id, regionCode: tripRegion, areaName: matchedOriginArea }));
          try { const resolved = await prices.get(vehicle.fuel_type_id)!;
            if (resolved.status === 'ok') { fuelPrice = resolved.price.pricePerLiter; source = resolved.price.detail; }
          } catch { /* Unavailable prices are excluded. */ }
        }
        return fuelPrice != null && fuelPrice > 0 && Number.isFinite(fuelPrice) ? { vehicleId: vehicle.id,
          label: vehicle.nickname || `${vehicle.brand} ${vehicle.model}`, efficiency, price: fuelPrice, source } : null;
      }));
      const eligible = candidates.filter((value): value is NonNullable<typeof value> => value !== null);
      if (isManualVehicle) eligible.unshift({ vehicleId: '', label: 'Other vehicle', efficiency: fuelEfficiencyKmPerLiter, price, source: 'Your trip inputs' });
      return calculateTripRecommendation({ distanceKm, fuelPricePerLiter: price, fuelEfficiencyKmPerLiter, weights,
        ownVehicleTravelTimeMinutes: durationMinutes, comparison: await comparisonRequest, vehicles: eligible,
        unavailableVehicles: candidates.map((value, index) => value ? null : activeVehicles[index]).filter((vehicle): vehicle is Vehicle => vehicle !== null).map(vehicle => vehicle.nickname || `${vehicle.brand} ${vehicle.model}`) });
    };

    /*
     * Reuse the resolved distance and duration, then score only on this button
     * press. Selecting endpoints and adjusting priorities never score a trip.
     */
    if (resolvedRouteKey === routeKey && routeDistanceKm != null && routeDurationMinutes != null) {
      const compareId = ++optimizeRequestId.current;
      compareInFlight.current = compareId;
      optimizeAbort.current = new AbortController();
      setOptimizing(true);
      setHistoryError(null);
      try {
        const next = await scoreTrip(routeDistanceKm, routeDurationMinutes, fareRoutePath.current?.key === routeKey ? fareRoutePath.current.points : []);
        if (compareId !== optimizeRequestId.current) return;
        presentComparison(next);
        setRouteError(null);

      } catch {
        if (compareId === optimizeRequestId.current) setRouteError('These trip values could not be calculated. Check the distance, fuel price and efficiency.');
      } finally {
        if (compareInFlight.current === compareId) compareInFlight.current = null;
        if (compareId === optimizeRequestId.current) setOptimizing(false);
      }
      return;
    }

    const requestId = ++optimizeRequestId.current;
    const startedAt = Date.now();
    let outcome: 'success' | 'error' = 'error';
    let routeResult: DirectionsRoute | null = null;

    compareInFlight.current = requestId;
    routePreviewRequestId.current += 1;
    const controller = new AbortController();
    optimizeAbort.current = controller;
    setOptimizing(true);
    setHistoryError(null);
    setRouteError(null);

    try {
      const originForDirections = originLocation
        ? `${originLocation.latitude},${originLocation.longitude}`
        : origin;
      const destinationForDirections = destinationRouteValue || destination;

      routeResult = await getDrivingRoute(originForDirections, destinationForDirections, controller.signal);
      if (requestId !== optimizeRequestId.current) return;

      const scored = await scoreTrip(routeResult.distanceKm, routeResult.durationMinutes, routeResult.coordinates);
      if (requestId !== optimizeRequestId.current) return;
      fareRoutePath.current = { key: routeKey, points: routeResult.coordinates };
      setResolvedRouteKey(routeKey);
      setRouteDistanceKm(routeResult.distanceKm);
      setRouteDurationMinutes(routeResult.durationMinutes);
      presentComparison(scored);

      outcome = 'success';
    } catch (error) {
      if (requestId !== optimizeRequestId.current) return;
      setRouteError(
        error instanceof DirectionsError
          ? error.userMessage
          : "Couldn't retrieve a route. Check your connection and try again."
      );
    } finally {
      if (compareInFlight.current === requestId) compareInFlight.current = null;
      if (optimizeAbort.current === controller) optimizeAbort.current = null;
      if (requestId === optimizeRequestId.current) {
        setRoutePreviewLoading(false);
        setOptimizing(false);
        const elapsedMs = Date.now() - startedAt;
        setLastOptimizeElapsedMs(elapsedMs);
        if (outcome === 'success') {
          console.log('[Trip Optimizer] Optimize flow completed', {
            elapsedMs,
            distanceKm: routeResult?.distanceKm,
            durationMinutes: routeResult?.durationMinutes,
          });
        } else {
          console.warn('[Trip Optimizer] Optimize flow failed', { elapsedMs });
        }
      }
    }
  }, [
    presentComparison,
    customFuelPriceError,
    destination,
    destinationRouteValue,
    destinationPoint,
    efficiency,
    isManualVehicle,
    effectiveFuelPrice,
    optimizing,
    origin,
    originLocation,
    result,
    routeDistanceKm,
    routeDurationMinutes,
    routeKey,
    resolvedRouteKey,
    selectedVehicle,
    tripFuelPrice,
    weights,
    comparisonDraft, vehicles, selectedVehicleId, tripRegion, matchedOriginArea, fuelPriceProvenance,
  ]);

  /**
   * Presentation helper only. `result.evaluations` is already sorted by
   * weightedScore and `result.recommended` is its first entry, so removing it
   * here preserves the exact MCDA ranking order for the remaining rows.
   */
  const remainingEvaluations = useMemo(
    () =>
      result
        ? result.evaluations.filter((ev) => ev !== result.recommended)
        : [],
    [result]
  );

  /**
   * User-facing presets for the same two MCDA weights.
   *
   * Slider position maps to travel-time focus: 0 = Cheapest (fuelCost 1),
   * 0.5 = Balanced, 1 = Fastest (travelTime 1). `calculateTripRecommendation`
   * still receives fuelCost + travelTime summing to 1.0.
   */
  const handlePriorityChange = useCallback((timeFocus: number) => {
    setWeights(weightsForTimePriority(timeFocus));
  }, []);

  /** Visual slider position: 0 cheapest → 1 fastest. */
  const priorityPosition = weights.travelTime;

  const requireAuth = useCallback(() => {
    Alert.alert('Sign in required', 'Sign in to save trips and view history.');
    router.push('/login');
    return false;
  }, [router]);

  const handleSaveTemplate = useCallback(async () => {
    if (saveInFlight.current) return;
    if (!user && !requireAuth()) return;
    if (!user) return;

    const name = templateName.trim();
    if (!name) {
      // Missing-name is a simple field-level problem, so it is now surfaced
      // inline on the input instead of in a modal. The service is not called.
      setTemplateNameError('Please enter a template name.');
      return;
    }
    if (!result?.recommended || routeDistanceKm == null || resolvedRouteKey !== routeKey) {
      Alert.alert('Optimize first', 'Run Optimize successfully before saving this trip template.');
      return;
    }
    if (!weightsSumToOne(weights)) {
      Alert.alert('Invalid weights', 'Criterion weights must sum to 1.0.');
      return;
    }

    saveInFlight.current = true;
    const revision = formRevision.current;
    Keyboard.dismiss();
    setSaveFeedback(null);
    setSavingTemplate(true);
    try {
      await createSavedTrip({
        userId: user.id,
        name,
        originLabel: origin.trim() || undefined,
        destinationLabel: destination.trim() || undefined,
        vehicleId: selectedVehicleId === 'manual' ? null : selectedVehicleId,
        distanceKm: routeDistanceKm,
        weights,

      });
      if (mounted.current && revision === formRevision.current) {
        setShowTemplateForm(false);
        setSaveFeedback({ kind: 'success', name });
      }
    } catch (e) {
      if (mounted.current && revision === formRevision.current) setSaveFeedback({ kind: 'error', name });
    } finally {
      if (revision === formRevision.current) {
        saveInFlight.current = false;
        if (mounted.current) setSavingTemplate(false);
      }
    }
  }, [
    user,
    requireAuth,
    templateName,
    origin,
    destination,
    result,
    routeDistanceKm,
    routeKey,
    resolvedRouteKey,
    selectedVehicleId,
    weights,
    comparisonDraft,
  ]);

  const handleDone = useCallback(() => {
    Keyboard.dismiss();
    dismissedTemplateRun.current = { id: params.templateRunId };
    formRevision.current += 1;
    optimizeRequestId.current += 1;
    routePreviewRequestId.current += 1;
    placeSearchRequestId.current += 1;
    placeResolveRequestId.current += 1;
    optimizeAbort.current?.abort();
    optimizeAbort.current = null;
    placeSearchAbort.current?.abort();
    placeSearchAbort.current = null;
    if (placeSearchTimer.current) clearTimeout(placeSearchTimer.current);
    placeSearchTimer.current = null;
    compareInFlight.current = null;
    saveInFlight.current = false;
    pickedRouteActive.current = false;
    fareRoutePath.current = null;
    fareCityCache.current.clear();
    setShowResultSheet(false);
    setSaveFeedback(null);
    setSavingTemplate(false);
    setOptimizing(false);
    setResult(null);
    historyResult.current = null;
    historySavingFor.current = null;
    historySavedFor.current = null;
    setHistoryStatus('unsaved');
    setHistoryFeedback(null);
    setOrigin('');
    setOriginLocation(null);
    setDestination('');
    setDestinationRouteValue('');
    setDestinationPoint(null);
    setRouteInputHeights({ origin: 44, destination: 44 });
    setOriginWasEdited(true);
    setOriginRestoreAttempt(0);
    setOriginRestoration(null);
    setOriginPlace(null);
    setOriginArea(null);
    setOriginAreaKey(null);
    setRouteDistanceKm(null);
    setRouteDurationMinutes(null);
    setResolvedRouteKey(null);
    setRoutePreviewLoading(false);
    setRouteError(null);
    setHistoryError(null);
    setVehicleError(null);
    setLastOptimizeElapsedMs(null);
    setPlaceSearch(EMPTY_PLACE_SEARCH);
    setResolvingPlaceId(null);
    setSelectedVehicleId('manual');
    setSelectedCatalogEntry(null);
    setCatalogSearchQuery('');
    setCatalogSearchExpanded(false);
    setEfficiency('');
    setManualTripFuelPrice('');
    setUseCustomFuelPrice(false);
    setCustomFuelPriceInput('');
    setCustomFuelPriceError(null);
    setCustomPriceConfirmed(false);
    setTripFuelPrice(null);
    setTripFuelPriceLoading(false);
    setTemplateName('');
    setTemplateNameError(null);
    setWeights(DEFAULT_MCDA_WEIGHTS);
    setComparisonDraft(emptyTripComparison());
    setComparisonError(null);
    setShowCostBreakdown(false);
    setShowTemplateForm(false);
    setShowFullRoute(false);
    setActiveStep(1);
    // Remove template parameters so an old saved origin cannot refill the form.
    router.setParams({ origin: undefined, destination: undefined, vehicleId: undefined,
      fuelCostWeight: undefined, travelTimeWeight: undefined, templateName: undefined, templateRunId: undefined, comparisonSetup: undefined });
    tripScrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [router, params.templateRunId]);

  if (!isSupabaseConfigured) {
    return (
      <View style={styles.flex}>
        <SupabaseSetupBanner />
      </View>
    );
  }

  if (loading) return <LoadingState message="Loading trip data…" />;

  const routeStepReady = Boolean(origin.trim() && destination.trim());
  const vehicleStepReady = (isManualVehicle || Boolean(selectedVehicle)) &&
    Number.isFinite(Number(efficiency)) && Number(efficiency) > 0 && effectiveFuelPrice != null;

  function openStep(step: 1 | 2 | 3) {
    Keyboard.dismiss();
    setActiveStep(step);
    tripScrollRef.current?.scrollTo({ y: 0, animated: false });
  }

  function renderStepHeader(step: 1 | 2 | 3, title: string, summary: string) {
    const expanded = activeStep === step;
    const complete = step === 1 ? routeStepReady : step === 2 ? vehicleStepReady : result != null;
    return <Pressable accessibilityRole="button" accessibilityLabel={`Step ${step}, ${title}`}
      accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => openStep(step)}
      style={({ pressed }) => [styles.stepHeader, pressed && styles.pressed]}>
      <View style={[styles.stepNumber, expanded && styles.stepNumberActive, !expanded && complete && styles.stepNumberComplete]}>
        {!expanded && complete ? <Ionicons name="checkmark" size={16} color={GasTaColors.forestDark} />
          : <Text style={[styles.stepNumberText, expanded && styles.stepNumberTextActive]}>{step}</Text>}
      </View>
      <View style={styles.stepHeaderCopy}>
        <Text style={styles.stepTitle}>{title}</Text>
        {!expanded ? <Text style={styles.stepSummary} numberOfLines={2}>{summary}</Text> : null}
      </View>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={GasTaColors.forestMuted} />
    </Pressable>;
  }

  return (
    <View style={styles.flex}>
    <ScrollView
      key={formRevision.current}
      ref={tripScrollRef}
      onScroll={tabBarScrollHandler}
      scrollEventThrottle={16}
      style={[styles.flex, { backgroundColor: theme.background }]}
      contentContainerStyle={[
        styles.padding,
        { maxWidth: 720, alignSelf: 'center', width: '100%' },
      ]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag">
      <TripSectionHeader active="new" />

      <View style={styles.sectionsGrid}>
      {/*
        ROUTE. One warm-white surface holding the two endpoints, the map
        picker and the live distance summary. The picker, its params and the
        Google Directions call are all unchanged -- only the presentation moved
        onto a card.
      */}
      <View style={[styles.step, activeStep === 1 && styles.stepActive]}>
        {renderStepHeader(1, 'Route', origin.trim() && destination.trim() ? `${origin.trim()} → ${destination.trim()}` : 'Choose your start and destination')}
        <View style={[styles.stepBody, styles.routeStepBody, activeStep !== 1 && styles.hiddenStep]}>
      <View style={styles.innerStepSection}>
        <View style={[styles.sectionCard, styles.routeCard]}>
          {/* Addresses wrap inside their own input area, below the field label. */}
          <View style={styles.routeFields}>
            <View style={styles.routeField}>
              <View style={styles.routeFieldHeading}>
                <Ionicons name="radio-button-on-outline" size={14} color={GasTaColors.forest} />
                <Text style={styles.routeFieldLabel}>Origin</Text>
              </View>
              <TextInput
                accessibilityLabel="Origin"
                value={origin}
                onChangeText={(value) => handleRouteQueryChange('origin', value)}
                onFocus={() => {
                  if (!originLocation && origin.trim().length >= 2 && placeSearch.field !== 'origin') {
                    handleRouteQueryChange('origin', origin);
                  }
                }}
                placeholder="Search starting point"
                placeholderTextColor={GasTaColors.textMuted}
                style={[styles.routeFieldInput, { height: routeInputHeights.origin }]}
                onContentSizeChange={({ nativeEvent }) => {
                  const height = Math.max(44, Math.min(180, Math.ceil(nativeEvent.contentSize.height)));
                  setRouteInputHeights((current) => current.origin === height ? current : { ...current, origin: height });
                }}
                multiline
                scrollEnabled={false}
                textAlignVertical="top"
                submitBehavior="blurAndSubmit"
                autoCorrect={false}
                returnKeyType="search"
              />
            </View>
            {placeSearch.field === 'origin' ? (
              <View style={styles.suggestionList}>
                {placeSearch.loading || resolvingPlaceId ? (
                  <Text style={styles.suggestionStatus}>Searching places…</Text>
                ) : null}
                {placeSearch.error ? (
                  <Text style={styles.suggestionError}>{placeSearch.error}</Text>
                ) : null}
                {!placeSearch.loading &&
                !resolvingPlaceId &&
                !placeSearch.error &&
                placeSearch.suggestions.length === 0 &&
                placeSearch.query.length >= 2 ? (
                  <Text style={styles.suggestionStatus}>No matching places</Text>
                ) : null}
                {placeSearch.suggestions.map((suggestion, index) => (
                  <Pressable
                    key={suggestion.placeId}
                    accessibilityRole="button"
                    accessibilityLabel={`Use ${suggestion.description}`}
                    onPress={() => void handlePlaceSuggestionPress('origin', suggestion)}
                    style={({ pressed }) => [
                      styles.suggestionRow,
                      index > 0 && styles.suggestionRowDivider,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons name="location-outline" size={16} color={GasTaColors.forest} />
                    <Text style={styles.suggestionText} numberOfLines={2}>
                      {suggestion.description}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {/* Lightweight relationship marker. Deliberately thin: it shows the
                two fields are one route, and stays out of the way. */}
            <View style={styles.routeConnector} />

            <View style={styles.routeField}>
              <View style={styles.routeFieldHeading}>
                <Ionicons name="location-outline" size={14} color={GasTaColors.forest} />
                <Text style={styles.routeFieldLabel}>Destination</Text>
              </View>
              <TextInput
                accessibilityLabel="Destination"
                value={destination}
                onChangeText={(value) => handleRouteQueryChange('destination', value)}
                onFocus={() => {
                  if (
                    !destinationPoint && destination.trim().length >= 2 &&
                    placeSearch.field !== 'destination'
                  ) {
                    handleRouteQueryChange('destination', destination);
                  }
                }}
                placeholder="Search destination"
                placeholderTextColor={GasTaColors.textMuted}
                style={[styles.routeFieldInput, { height: routeInputHeights.destination }]}
                onContentSizeChange={({ nativeEvent }) => {
                  const height = Math.max(44, Math.min(180, Math.ceil(nativeEvent.contentSize.height)));
                  setRouteInputHeights((current) => current.destination === height ? current : { ...current, destination: height });
                }}
                multiline
                scrollEnabled={false}
                textAlignVertical="top"
                submitBehavior="blurAndSubmit"
                autoCorrect={false}
                returnKeyType="search"
              />
            </View>
            {placeSearch.field === 'destination' ? (
              <View style={styles.suggestionList}>
                {placeSearch.loading || resolvingPlaceId ? (
                  <Text style={styles.suggestionStatus}>Searching places…</Text>
                ) : null}
                {placeSearch.error ? (
                  <Text style={styles.suggestionError}>{placeSearch.error}</Text>
                ) : null}
                {!placeSearch.loading &&
                !resolvingPlaceId &&
                !placeSearch.error &&
                placeSearch.suggestions.length === 0 &&
                placeSearch.query.length >= 2 ? (
                  <Text style={styles.suggestionStatus}>No matching places</Text>
                ) : null}
                {placeSearch.suggestions.map((suggestion, index) => (
                  <Pressable
                    key={suggestion.placeId}
                    accessibilityRole="button"
                    accessibilityLabel={`Use ${suggestion.description}`}
                    onPress={() =>
                      void handlePlaceSuggestionPress('destination', suggestion)
                    }
                    style={({ pressed }) => [
                      styles.suggestionRow,
                      index > 0 && styles.suggestionRowDivider,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons name="location-outline" size={16} color={GasTaColors.forest} />
                    <Text style={styles.suggestionText} numberOfLines={2}>
                      {suggestion.description}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>

          {/* Real route values only -- never a placeholder. The last good figure
              stays on screen while a replacement is in flight, so the row does
              not blink; only the chip gains a quiet "updating" note. */}
          {routeDistanceKm != null ? (
            <View style={styles.routeStatRow}>
              <Text style={styles.routeStatLabel}>Total distance</Text>
              <View style={styles.routeStatChip}>
                <Text style={styles.routeStatValue}>
                  {routeDistanceKm.toFixed(1)} km
                </Text>
                {routeDurationMinutes != null ? (
                  <Text style={styles.routeStatMeta}>
                    {' '}
                    · {Math.round(routeDurationMinutes)} min
                  </Text>
                ) : null}
                {routePreviewLoading ? (
                  <Text style={styles.routeStatMeta}> · updating…</Text>
                ) : null}
              </View>
            </View>
          ) : null}

          {/*
            Secondary, not a competing CTA. A compact outlined pill under the
            fields, so the addresses stay the focus and the card does not carry
            a large full-width button block.
          */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Choose origin and destination on a map"
            hitSlop={8}
            onPress={() =>
              router.push({
                pathname: '/(tabs)/trip/pick-map' as never,
                params: {
                  origin: origin.trim() || undefined,
                  destination: destination.trim() || undefined,
                  originLatitude: originLocation ? String(originLocation.latitude) : undefined,
                  originLongitude: originLocation ? String(originLocation.longitude) : undefined,
                  destinationLatitude: destinationPoint ? String(destinationPoint.latitude) : undefined,
                  destinationLongitude: destinationPoint ? String(destinationPoint.longitude) : undefined,
                },
              })
            }
            style={({ pressed }) => [styles.pickMapPill, pressed && styles.pressed]}>
            <Ionicons name="map-outline" size={17} color={GasTaColors.forestDark} />
            <Text style={styles.pickMapPillText}>Pick on map</Text>
            <Ionicons name="arrow-forward" size={15} color={GasTaColors.forestDark} />
          </Pressable>

          {routeError ? <Text style={[styles.error, styles.routeError]}>{routeError}</Text> : null}
        </View>
      </View>

        <PrimaryButton label="Continue to vehicle" onPress={() => openStep(2)}
          disabled={!origin.trim() || !destination.trim()} style={styles.routeContinue} />
        </View>
      </View>

      <View style={[styles.step, activeStep === 2 && styles.stepActive]}>
        {renderStepHeader(2, 'Vehicle & fuel', `${selectedVehicle ? selectedVehicle.nickname ?? `${selectedVehicle.brand} ${selectedVehicle.model}` : 'Other vehicle'} · ${effectiveFuelPrice != null ? `${formatPeso(effectiveFuelPrice)}/L` : 'Fuel price needed'}`)}
        <View style={[styles.stepBody, activeStep !== 2 && styles.hiddenStep]}>
      {/*
        VEHICLE. Owned vehicles are compact selectable tiles rather than a chip
        row, because a chip row read as a filter and gave no room to show the
        efficiency that actually drives the cost. Selection logic, the vehicle
        query and `handleVehicleChipChange` are untouched -- only the control
        changed, and it calls the same handler.
      */}
      <View style={[styles.innerStepSection, !hasRegisteredVehicles && styles.hiddenStep]}>
        <Text style={styles.stepFieldLabel}>Your vehicle</Text>
        {vehicleError ? <Text style={styles.error}>{vehicleError}</Text> : null}
        <View style={styles.flatStepCard}>
          {hasRegisteredVehicles ? (
            <>
              <View style={styles.vehicleGrid}>
                {vehicles.map((vehicle) => {
                  const selected = selectedVehicleId === vehicle.id;
                  const name = vehicle.nickname ?? `${vehicle.brand} ${vehicle.model}`;
                  return (
                    <Pressable
                      key={vehicle.id}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${name}, ${vehicle.fuel_efficiency_km_per_liter} kilometers per liter`}
                      onPress={() => handleVehicleChipChange(vehicle.id)}
                      style={({ pressed }) => [
                        styles.vehicleTile,
                        selected && styles.vehicleTileSelected,
                        pressed && !selected && styles.pressed,
                      ]}>
                      <View style={styles.vehicleTileTop}>
                        <Ionicons
                          name="car-outline"
                          size={15}
                          color={selected ? GasTaColors.white : GasTaColors.forest}
                        />
                        <Text
                          numberOfLines={1}
                          style={[styles.vehicleTileName, selected && styles.vehicleTileSelectedText]}>
                          {name}
                        </Text>
                        {selected ? (
                          <View style={[styles.vehicleTileCheck, styles.vehicleTileCheckOnDark]}>
                            <Ionicons
                              name="checkmark"
                              size={11}
                              color={GasTaColors.forestDark}
                            />
                          </View>
                        ) : null}
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[styles.vehicleTileMeta, selected && styles.vehicleTileSelectedMeta]}>
                        {vehicle.brand} {vehicle.model} ·{' '}
                        {vehicle.fuel_efficiency_km_per_liter} km/L
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isManualVehicle }}
                  accessibilityLabel="Other vehicle, enter details manually"
                  onPress={() => handleVehicleChipChange('manual')}
                  style={({ pressed }) => [
                    styles.vehicleTile,
                    isManualVehicle && styles.vehicleTileSelected,
                    pressed && !isManualVehicle && styles.pressed,
                  ]}>
                  <View style={styles.vehicleTileTop}>
                    <Ionicons
                      name="add-circle-outline"
                      size={15}
                      color={isManualVehicle ? GasTaColors.white : GasTaColors.forest}
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.vehicleTileName,
                        isManualVehicle && styles.vehicleTileSelectedText,
                      ]}>
                      Other vehicle
                    </Text>
                    {isManualVehicle ? (
                      <View style={[styles.vehicleTileCheck, styles.vehicleTileCheckOnDark]}>
                        <Ionicons name="checkmark" size={11} color={GasTaColors.forestDark} />
                      </View>
                    ) : null}
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.vehicleTileMeta,
                      isManualVehicle && styles.vehicleTileSelectedMeta,
                    ]}>
                    Enter efficiency and price
                  </Text>
                </Pressable>
              </View>

            </>
          ) : null}
        </View>
      </View>

      {/*
        FUEL PRICE. Its own section rather than a detail buried under Vehicle,
        because this single assumption is what the whole cost estimate rests
        on, and the user should be able to see -- and challenge -- it before
        comparing anything. Precedence is unchanged: manual > verified community
        > DOE > unavailable.
      */}
      <View style={styles.innerStepSection}>
        <Text style={styles.stepFieldLabel}>Fuel price</Text>
        <View style={styles.flatStepCard}>
          {!isManualVehicle && selectedVehicle ? (
            <>
              {/*
                No origin is not the same problem as "no price available".

                Without an origin the resolver has no geography to price against,
                so it is never even called. Showing the generic unavailable copy
                there would blame the price data when the real gap is a missing
                trip start, and it would invite the user to go hunting for a
                bulletin that is sitting there perfectly fine.

                This is deliberately NOT a location prompt. The app never asks for
                the device location on its own -- the user picks an origin, and
                "Current location" is offered inside the map picker. The message
                points at that existing path rather than introducing a second one.
              */}
              {!useCustomFuelPrice && !tripRegion ? (
                <View style={styles.originNeededBox}>
                  <Text style={styles.originNeededTitle}>
                    {originRestoration?.loading ? 'Restoring saved origin…' : originRestoration?.error ? 'Saved origin needs attention' : 'Select an origin to load local fuel prices.'}
                  </Text>
                  <Text style={styles.originNeededBody}>
                    {originRestoration?.loading ? 'Finding its location to load current local fuel prices.'
                      : originRestoration?.error ?? 'Fuel pricing is based on where your trip starts. Choose a start point, or pick your current location on the map.'}
                  </Text>
                  {originRestoration?.error ? <PrimaryButton size="sm" variant="secondary"
                    label={originRestoration.canRetry ? 'Retry origin lookup' : 'Choose starting point'}
                    onPress={() => originRestoration.canRetry ? setOriginRestoreAttempt((value) => value + 1) : openStep(1)}
                    style={styles.originRestoreButton} /> : null}
                </View>
              ) : !useCustomFuelPrice && (missingFuelPrice || tripFuelPriceLoading) ? (
              <View style={styles.warnBox}>
                <Text style={styles.warnTitle}>
                  {tripFuelPriceLoading ? 'Loading fuel price…' : 'Current fuel price unavailable'}
                </Text>
                <Text style={styles.warnBody}>
                  {tripFuelPriceLoading
                    ? 'Checking the latest DOE bulletin and verified community prices.'
                    : tripFuelPrice?.status === 'unavailable'
                      ? tripFuelPrice.message
                      : 'No current DOE or verified community price is available for this fuel yet.'}
                </Text>
                <Text style={styles.warnHint}>
                  Costs are not estimated without a current, trusted price.
                </Text>
              </View>
            ) : (
              <>
                <View style={styles.statRow}>
                  <Text style={styles.statLabel}>{useCustomFuelPrice ? 'Trip fuel price' : 'Current fuel price'}</Text>
                  <View style={styles.statValueBlock}>
                    <Text style={styles.statValue}>
                      {effectiveFuelPrice != null
                        ? `${formatPeso(effectiveFuelPrice)}/L`
                        : '—'}
                    </Text>
                    {fuelPriceProvenance ? (
                      <Text style={styles.priceSource} numberOfLines={2}>
                        {fuelPriceProvenance.detail}
                      </Text>
                    ) : null}
                  </View>
                </View>

              </>
            )}
              {/*
                Optional override. Off by default, so the trusted automatic
                price drives the cost unless the driver opts in. Toggling back
                re-runs the resolver immediately -- nothing is cleared or
                reopened.
              */}
              {useCustomFuelPrice ? (
                <View style={styles.overrideBlock}>
                  <LabeledInput
                    label="Price per liter"
                    value={customFuelPriceInput}
                    onChangeText={(text) => {
                      setCustomFuelPriceInput(text);
                      setCustomPriceConfirmed(false);
                      if (customFuelPriceError) setCustomFuelPriceError(null);
                    }}
                    onFocus={() => setCustomPriceConfirmed(false)}
                    keyboardType="decimal-pad"
                    returnKeyType="done"
                    onSubmitEditing={() => {
                      Keyboard.dismiss();
                      const raw = customFuelPriceInput.trim();
                      if (raw) {
                        const val = Number(raw);
                        if (!Number.isFinite(val) || val <= 0) {
                          setCustomFuelPriceError('Enter a price greater than zero.');
                          return;
                        }
                        setCustomPriceConfirmed(true);
                      }
                    }}
                    placeholder="Enter price per liter"
                    error={customFuelPriceError ?? undefined}
                  />
                  <Text style={styles.overrideAuto}>
                    Use a price you recently saw or paid. It applies to this trip only.
                  </Text>
                  {tripFuelPrice?.status === 'ok' ? (
                    <Text style={styles.overrideAuto}>
                      Automatic price: {formatPeso(tripFuelPrice.price.pricePerLiter)}/L ·{' '}
                      {tripFuelPrice.price.sourceLabel}
                    </Text>
                  ) : null}
                  {!customPriceConfirmed ? (
                    <View style={styles.overrideButtonsRow}>
                      <PrimaryButton
                        label="Apply price"
                        variant="primary"
                        size="sm"
                        onPress={() => {
                          Keyboard.dismiss();
                          const raw = customFuelPriceInput.trim();
                          if (!raw) {
                            setCustomFuelPriceError('Enter a price, for example 80.00');
                            return;
                          }
                          const val = Number(raw);
                          if (!Number.isFinite(val) || val <= 0) {
                            setCustomFuelPriceError('Enter a price greater than zero.');
                            return;
                          }
                          setCustomFuelPriceError(null);
                          setCustomPriceConfirmed(true);
                        }}
                        style={styles.overrideDoneBtn}
                      />
                      <PrimaryButton
                        label="Use automatic price"
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          Keyboard.dismiss();
                          setUseCustomFuelPrice(false);
                          setCustomFuelPriceInput('');
                          setCustomPriceConfirmed(false);
                          setCustomFuelPriceError(null);
                        }}
                        style={styles.overrideAutoBtn}
                      />
                    </View>
                  ) : (
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 8 }}>
                      <Pressable onPress={() => {
                        setUseCustomFuelPrice(false);
                        setCustomFuelPriceInput('');
                        setCustomPriceConfirmed(false);
                        setCustomFuelPriceError(null);
                      }} hitSlop={8}>
                        <Text style={{ fontSize: 13, color: GasTaColors.textSoft, textDecorationLine: 'underline' }}>
                          Revert to automatic price
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              ) : (
                <PrimaryButton
                  label="Use my own price"
                  variant="secondary"
                  size="sm"
                  onPress={() => setUseCustomFuelPrice(true)}
                  style={styles.overrideToggle}
                />
              )}
          </>
        ) : (
          <>
            <Text style={styles.sectionHint}>
              {hasRegisteredVehicles
                ? 'Enter efficiency and price for this trip.'
                : 'Enter your vehicle’s efficiency and fuel price.'}
            </Text>

            <Pressable accessibilityRole="button" accessibilityLabel="Look up a vehicle"
              accessibilityState={{ expanded: catalogSearchExpanded }} aria-expanded={catalogSearchExpanded}
              onPress={() => { Keyboard.dismiss(); setCatalogSearchExpanded((value) => !value); }}
              style={({ pressed }) => [styles.catalogToggle, pressed && styles.pressed]}>
              <Ionicons name="search-outline" size={17} color={GasTaColors.forest} />
              <Text style={styles.catalogToggleText}>{selectedCatalogEntry ? `${selectedCatalogEntry.brand} ${selectedCatalogEntry.model}` : 'Look up a vehicle'}</Text>
              <Ionicons name={catalogSearchExpanded ? 'chevron-up' : 'chevron-down'} size={16} color={GasTaColors.forest} />
            </Pressable>
            <View style={!catalogSearchExpanded && styles.hiddenStep}>
            {catalogLoading ? <Text style={styles.sectionHint}>Loading vehicle catalog…</Text> : null}
            {catalogError ? <Text style={styles.fieldError}>{catalogError}</Text> : null}
            <LabeledInput
              label="Search vehicle catalog"
              value={catalogSearchQuery}
              onChangeText={setCatalogSearchQuery}
              placeholder="Type brand or model…"
              editable={!selectedCatalogEntry}
            />

            {selectedCatalogEntry ? (
              <View style={styles.catalogChip}>
                <View style={styles.catalogChipTextBlock}>
                  <Text style={styles.catalogChipTitle}>
                    {catalogVehicleLabel(selectedCatalogEntry)}
                  </Text>
                  <Text style={styles.catalogChipMeta}>
                    {catalogEfficiencyLabel(selectedCatalogEntry)}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear catalog selection"
                  onPress={handleClearCatalogSelection}
                  style={styles.catalogClearBtn}>
                  <Ionicons name="close" size={16} color={GasTaColors.textOnForest} />
                </Pressable>
              </View>
            ) : null}

            {catalogSearchResults.length > 0 ? (
              <View style={styles.catalogResults}>
                {catalogSearchResults.slice(0, catalogLimit).map((entry) => (
                  <Pressable
                    key={entry.id}
                    onPress={() => handleSelectCatalogEntry(entry)}
                    style={({ pressed }) => [
                      styles.catalogResultItem,
                      pressed && styles.catalogResultItemPressed,
                    ]}>
                    <Text style={styles.catalogResultTitle}>
                      {catalogVehicleLabel(entry)}
                    </Text>
                    <Text style={styles.catalogResultMeta}>
                      {catalogEfficiencyLabel(entry)}
                    </Text>
                  </Pressable>
                ))}
                {catalogSearchResults.length > catalogLimit ? <Pressable accessibilityRole="button" accessibilityLabel="Show more vehicle models" onPress={() => setCatalogLimit(value => value + 12)} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 }}><Text style={styles.catalogResultTitle}>Show more ({catalogSearchResults.length - catalogLimit})</Text></Pressable> : null}
              </View>
            ) : null}

            </View>

            <LabeledInput
              label="Fuel efficiency (km/L)"
              value={efficiency}
              onChangeText={setEfficiency}
              keyboardType="decimal-pad"
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
              placeholder="14.0"
            />
            <LabeledInput
              label="Fuel price (₱/L)"
              value={manualTripFuelPrice}
              onChangeText={setManualTripFuelPrice}
              keyboardType="decimal-pad"
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
              placeholder="Enter price per liter"
            />
            {customFuelPriceError ? <Text style={styles.fieldError}>{customFuelPriceError}</Text> : null}
            <PrimaryButton label="Save vehicle to Vehicles" variant="secondary" size="sm"
              onPress={() => {
                if (!user) { setVehicleError('Sign in to save this vehicle.'); return; }
                stageTripVehicleDraft(user.id, { efficiency, catalog: selectedCatalogEntry });
                router.navigate('/(tabs)/vehicles');
              }} />
            <Text style={styles.sectionHint}>Review its details in Vehicles. Your trip stays here.</Text>
          </>
        )}
        </View>
      </View>

        <PrimaryButton label="Continue to priorities" onPress={() => openStep(3)}
          disabled={!vehicleStepReady} style={styles.stepContinue} />
        </View>
      </View>

      <View style={[styles.step, activeStep === 3 && styles.stepActive]}>
        {renderStepHeader(3, 'Priorities & compare', `${Math.round(weights.fuelCost * 100)}% cost · ${Math.round(weights.travelTime * 100)}% time`)}
        <View style={[styles.stepBody, activeStep !== 3 && styles.hiddenStep]}>
      <Text style={styles.sectionHint}>Automatically compare saved vehicles, available commute fares and a ride-hailing planning estimate. No extra fare details needed.</Text>
      {/*
        The slider sets the two SAW weights. Results appear only when the user
        presses Compare; changing priority keeps the resolved route available.
      */}
      <View style={[styles.prefBlock, isDesktop && styles.fullWidthDesktop]}>
        <View style={styles.prefHeadRow}>
          <Ionicons name="options-outline" size={18} color={GasTaColors.accent} />
          <Text style={styles.prefTitle}>What matters more?</Text>
        </View>
        <Text style={styles.prefHint}>
          Choose what matters most for this trip.
        </Text>

        <PriorityBalanceBar
          value={priorityPosition}
          onChange={handlePriorityChange}
          estimatedCost={result?.recommended?.raw.fuelCost ?? null}
          estimatedTimeMinutes={result?.recommended?.raw.travelTime ?? null}
          costLabel={recommendedCost?.label ?? 'Estimated cost'}
          recommendedModeLabel={
            result?.recommended
              ? (result.recommended.label || transportModeLabel(result.recommended.modeCode))
              : null
          }
          costFormatter={formatPeso}
          tone="dark"
        />

        {!weightsSumToOne(weights) ? (
          <Text style={styles.tuneError}>Weights must sum to 1.0</Text>
        ) : null}
      </View>

      {/* Main action. Spacing above and below signals the transition from
          "set up" to "run". The handler and disabled/loading behaviour are
          untouched. */}
      <View style={[styles.ctaBlock, isDesktop && styles.fullWidthDesktop]}>
        <PrimaryButton
          label={optimizing ? 'Comparing…' : 'Compare trip costs'}
          variant="primary"
          onPress={handleOptimize}
          disabled={optimizing}
          style={styles.optimizeBtn}
        />
        {routeError ? <Text style={styles.error}>{routeError}</Text> : null}
        {!result ? (
          <Text style={styles.ctaHint}>
            Available fares and saved vehicles are compared automatically when you tap Compare.
          </Text>
        ) : null}
      </View>

      {/*
        Reopen affordance after dismissing the comparison sheet. Save / log live
        inside the sheet now, so this row only brings the result back.
      */}
      {result?.recommended ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Show last trip comparison"
          onPress={() => setShowResultSheet(true)}
          style={({ pressed }) => [
            styles.lastResultBtn,
            isDesktop && styles.fullWidthDesktop,
            pressed && styles.pressed,
          ]}>
          <Ionicons name="sparkles-outline" size={14} color={HomeColors.primary} />
          <Text style={styles.lastResultText}>
            Last result · {(result.recommended.label || transportModeLabel(result.recommended.modeCode))} ·{' '}
            {evaluationPrice(result.recommended)}
          </Text>
        </Pressable>
      ) : null}
        </View>
      </View>
      </View>
    </ScrollView>

      {/*
        RESULT SHEET. Rendered as a sibling of the form ScrollView (not inside
        it) so the Modal is not clipped / blocked by scroll parents. Dismissal
        only hides the sheet; inputs and the scored result stay on the form.
      */}
      <Modal
        visible={showResultSheet && result?.recommended != null}
        transparent
        animationType="slide"
        onRequestClose={() => historyFeedback ? setHistoryFeedback(null) : saveFeedback ? setSaveFeedback(null) : setShowResultSheet(false)}>
        <View style={[styles.sheetBackdrop, (saveFeedback || historyFeedback) && styles.saveFeedbackBackdrop]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={historyFeedback ? 'Dismiss history message' : saveFeedback ? 'Dismiss save message' : 'Dismiss trip comparison'}
            style={saveFeedback || historyFeedback ? StyleSheet.absoluteFill : styles.sheetBackdropDismiss}
            onPress={() => historyFeedback ? setHistoryFeedback(null) : saveFeedback ? setSaveFeedback(null) : setShowResultSheet(false)}
          />
          {historyFeedback ? <View accessibilityViewIsModal accessibilityRole="alert" accessibilityLiveRegion="polite"
            style={styles.saveFeedbackCard} testID="trip-history-feedback">
            <ScrollView style={styles.saveFeedbackBody} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <View style={[styles.saveFeedbackIcon, historyFeedback === 'error' && styles.saveFeedbackErrorIcon]}>
                <Ionicons name={historyFeedback === 'error' ? 'alert-circle-outline' : historyFeedback === 'saved' ? 'checkmark-circle' : 'receipt-outline'}
                  size={28} color={historyFeedback === 'error' ? palette.danger : GasTaColors.forestDark} />
              </View>
              <Text accessibilityRole="header" style={styles.saveFeedbackTitle}>{historyFeedback === 'saved' ? 'Saved to Trip History' : 'Couldn’t save trip'}</Text>
              {result?.recommended ? <Text style={styles.saveFeedbackName}>{evaluationPrice(result.recommended)} · {result.recommended.label || transportModeLabel(result.recommended.modeCode)}</Text> : null}
              <Text style={styles.saveFeedbackMessage}>{historyFeedback === 'saved'
                ? 'Your trip estimate is now in Trip History. Actual spending changes only when refill costs are accepted.'
                : historyError || 'Your estimate is still available. Check your connection and try again.'}</Text>
            </ScrollView>
            {historyFeedback === 'error' ? <>
              <PrimaryButton label={historyStatus === 'saving' ? 'Saving to history…' : 'Retry saving to history'}
                onPress={handleSaveHistory} disabled={historyStatus === 'saving'} style={styles.saveFeedbackPrimary} />
              <PrimaryButton label="Back to summary" variant="secondary" onPress={() => setHistoryFeedback(null)} />
            </> : <PrimaryButton label="View summary" onPress={() => setHistoryFeedback(null)} style={styles.saveFeedbackPrimary} />}
            <Pressable accessibilityRole="button" onPress={handleDone} style={styles.saveFeedbackSecondary}>
              <Text style={styles.saveFeedbackSecondaryText}>Done</Text>
            </Pressable>
          </View> : null}
          {saveFeedback ? <View accessibilityViewIsModal accessibilityRole="alert" accessibilityLiveRegion="polite"
            style={styles.saveFeedbackCard} testID="template-save-feedback">
            <ScrollView style={styles.saveFeedbackBody} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={[styles.saveFeedbackIcon, saveFeedback.kind === 'error' && styles.saveFeedbackErrorIcon]}>
              <Ionicons name={saveFeedback.kind === 'success' ? 'bookmark' : 'alert-circle-outline'} size={28}
                color={saveFeedback.kind === 'success' ? GasTaColors.forestDark : palette.danger} />
            </View>
            <Text accessibilityRole="header" style={styles.saveFeedbackTitle}>{saveFeedback.kind === 'success' ? 'Route saved' : 'Couldn’t save route'}</Text>
            <Text style={styles.saveFeedbackName} numberOfLines={3}>{saveFeedback.name}</Text>
            <Text style={styles.saveFeedbackMessage}>{saveFeedback.kind === 'success'
              ? 'Your template is ready in Saved trips. Open it anytime to compare this route again.'
              : 'Your details are still here. Check your connection and try again. If you chose a registered vehicle, make sure it is still active.'}</Text>
            </ScrollView>
            <PrimaryButton label={saveFeedback.kind === 'success' ? 'View saved trips' : 'Try again'}
              onPress={saveFeedback.kind === 'success' ? () => {
                setSaveFeedback(null);
                setShowResultSheet(false);
                router.push('/(tabs)/trip/saved');
              } : handleSaveTemplate} style={styles.saveFeedbackPrimary} />
            <Pressable accessibilityRole="button" onPress={() => setSaveFeedback(null)}
              style={({ pressed }) => [styles.saveFeedbackSecondary, pressed && styles.pressed]}>
              <Text style={styles.saveFeedbackSecondaryText}>{saveFeedback.kind === 'success' ? 'Back to summary' : 'Back to template'}</Text>
            </Pressable>
          </View> : null}
          <View accessibilityViewIsModal style={[styles.sheet, isDesktop && styles.sheetDesktop, { paddingBottom: Math.max(insets.bottom, 16) }, (saveFeedback || historyFeedback) && styles.hiddenStep]}>
            <View style={styles.sheetHandle} />
            <View style={styles.summaryHeader}>
              <Text accessibilityRole="header" style={styles.summaryTitle}>Trip summary</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close trip summary"
                onPress={() => setShowResultSheet(false)} style={styles.summaryClose}>
                <Ionicons name="close" size={22} color={GasTaColors.forestDark} />
              </Pressable>
            </View>
            <ScrollView style={styles.sheetBody} contentContainerStyle={styles.sheetBodyContent}
              keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <View style={styles.summaryHero} testID="trip-summary-recommendation">
                <View style={styles.summaryBadge}><Ionicons name="checkmark-circle" size={14} color={GasTaColors.forestDark} />
                  <Text style={styles.summaryBadgeText}>{result && result.evaluations.length > 1 ? 'Recommended' : 'Fuel estimate'}</Text></View>
                <Text style={styles.summaryMode}>{result ? (result.recommended.label || transportModeLabel(result.recommended.modeCode)) : ''}</Text>
                <View style={styles.summaryMetrics}>
                  <View style={styles.summaryCostBlock}>
                    <Text style={styles.summaryMetricLabel}>{result?.recommended.modeCode === 'OWN_VEHICLE' ? 'Estimated fuel cost' : result?.recommended.modeCode === 'COMMUTING' ? 'Estimated commute fare' : result?.recommended.modeCode === 'RIDE_HAILING' ? 'Ride-hailing planning estimate' : 'Estimated fare per person'}</Text>
                    <Text style={styles.summaryCost} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65}>
                      {result ? evaluationPrice(result.recommended) : ''}
                    </Text>
                  </View>
                  <View style={styles.summaryTimeBlock}>
                    <Text style={styles.summaryMetricLabel}>Travel time</Text>
                    <Text style={styles.summaryTime} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                      {result ? `${Math.round(result.recommended.raw.travelTime)} min` : '—'}
                    </Text>
                  </View>
                </View>
                <View style={styles.summaryPriority}>
                  <Ionicons name="options-outline" size={14} color={GasTaColors.accent} />
                  <Text style={styles.summaryPriorityText}>{Math.round(weights.fuelCost * 100)}% cost · {Math.round(weights.travelTime * 100)}% time</Text>
                </View>
              </View>
              {recommendedCost?.sourceNote ? <View style={styles.summarySource}>
                <Ionicons name="information-circle-outline" size={15} color={GasTaColors.forestMuted} />
                <Text style={styles.summarySourceText}>{recommendedCost.sourceNote}</Text>
              </View> : null}
              {recommendedCost?.disclaimer ? <Text style={styles.summarySourceText}>{recommendedCost.disclaimer}</Text> : null}

              <Pressable accessibilityRole="button" accessibilityLabel="Show full route"
                accessibilityState={{ expanded: showFullRoute }} aria-expanded={showFullRoute}
                onPress={() => setShowFullRoute((value) => !value)} style={styles.summaryRoute}>
                <View style={styles.summaryRouteHeader}>
                  <Ionicons name="map-outline" size={16} color={GasTaColors.forest} />
                  <Text style={styles.summaryRouteTitle}>Your route</Text>
                  {routeDistanceKm != null ? <Text style={styles.summaryDistance}>{routeDistanceKm.toFixed(1)} km</Text> : null}
                  <Ionicons name={showFullRoute ? 'chevron-up' : 'chevron-down'} size={15} color={GasTaColors.forestMuted} />
                </View>
                <View style={styles.summaryRoutePoint}><Text style={styles.summaryPointLabel}>From</Text>
                  <Text style={styles.summaryPointValue} numberOfLines={showFullRoute ? undefined : 2}>{origin.trim() || 'Origin'}</Text></View>
                <View style={styles.summaryRoutePoint}><Text style={styles.summaryPointLabel}>To</Text>
                  <Text style={styles.summaryPointValue} numberOfLines={showFullRoute ? undefined : 2}>{destination.trim() || 'Destination'}</Text></View>
              </Pressable>

              {remainingEvaluations.length > 0 ? <View style={styles.summaryAlternatives}>
                <Text style={styles.summarySectionTitle}>Other options</Text>
                {remainingEvaluations.map((ev) => <View key={ev.vehicleId || ev.modeCode} style={styles.summaryAlternative}>
                  <View style={styles.summaryModeIcon}><Ionicons name={summaryModeIcon(ev.modeCode)} size={19} color={GasTaColors.forest} /></View>
                  <Text style={styles.summaryAlternativeName}>{(ev.label || transportModeLabel(ev.modeCode))}</Text>
                  <View style={styles.summaryAlternativeMetrics}>
                    <Text style={styles.summaryAlternativeCost}>{evaluationPrice(ev)}</Text>
                    <Text style={styles.summaryAlternativeTime}>{Math.round(ev.raw.travelTime)} min</Text>
                  </View>
                </View>)}
                {result?.fares.filter(fare => fare.mode === 'COMMUTING' && fare.price == null).map(fare => (
                  <View key="commuting-unavailable" testID="commuting-unavailable" style={styles.summaryAlternative}>
                    <View style={styles.summaryModeIcon}><Ionicons name="bus-outline" size={19} color={GasTaColors.forestMuted} /></View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.summaryAlternativeName}>Commuting</Text>
                      <Text style={styles.summaryAlternativeTime}>{fare.note}</Text>
                    </View>
                    <Text style={styles.summaryAlternativeTime}>Unavailable</Text>
                  </View>
                ))}
              </View> : null}

              <Text style={styles.receiptNote}>One-way · 1 traveler. Own vehicle is fuel only; parking and tolls are extra.</Text>
              {result && result.evaluations.length === 1 ? <Text style={styles.receiptNote}>Other alternatives could not be priced for this trip.</Text> : null}
              {result?.unavailableVehicles?.length ? <Text style={styles.receiptNote}>Could not price: {result.unavailableVehicles.join(', ')}. Check fuel type, efficiency and current fuel prices.</Text> : null}
              {result?.fares.some(fare => fare.price == null) ? <Text style={styles.receiptNote}>Only options with available prices are ranked. See Cost breakdown for availability.</Text> : null}
              <View style={styles.summaryDisclosure}>
                <Pressable accessibilityRole="button" accessibilityLabel="Show cost breakdown"
                  accessibilityState={{ expanded: showCostBreakdown }} aria-expanded={showCostBreakdown}
                  onPress={() => setShowCostBreakdown((value) => !value)} style={styles.summaryDisclosureButton}>
                  <Ionicons name="receipt-outline" size={18} color={GasTaColors.forest} />
                  <Text style={styles.summaryDisclosureTitle}>Cost breakdown</Text>
                  <Ionicons name={showCostBreakdown ? 'chevron-up' : 'chevron-down'} size={17} color={GasTaColors.forestMuted} />
                </Pressable>
                <View style={[styles.summaryDisclosureBody, !showCostBreakdown && styles.hiddenStep]}>
                  {ownVehicleBreakdown ? <>
                    <View style={styles.receiptRow}><Text style={styles.receiptRowLabel}>Distance</Text><Text style={styles.receiptRowValue}>{ownVehicleBreakdown.distanceKm.toFixed(1)} km</Text></View>
                    <View style={styles.receiptRow}><Text style={styles.receiptRowLabel}>Fuel efficiency</Text><Text style={styles.receiptRowValue}>{ownVehicleBreakdown.efficiencyKmPerLiter} km/L</Text></View>
                    <View style={styles.receiptRow}><Text style={styles.receiptRowLabel}>Fuel needed</Text><Text style={styles.receiptRowValue}>{ownVehicleBreakdown.litersNeeded.toFixed(2)} L</Text></View>
                    <View style={styles.receiptRow}><Text style={styles.receiptRowLabel}>Fuel price</Text><Text style={styles.receiptRowValue}>{formatPeso(ownVehicleBreakdown.pricePerLiter)}/L</Text></View>
                    {result?.recommended.label ? <Text style={styles.receiptNote}>{result.recommended.label}</Text> : null}
                  </> : <Text style={styles.receiptNote}>{result ? modeFareNote(result.recommended.modeCode) : ''}</Text>}
                  {result?.evaluations.filter(ev => ev.journeyDetails?.kind === 'commuting').map(ev => {
                    const detail = ev.journeyDetails;
                    if (detail?.kind !== 'commuting') return null;
                    return <View key={ev.vehicleId || ev.modeCode} style={styles.summaryFareAssumption}>
                      <Text style={styles.summaryAssumptionLabel}>{detail.commute.estimate ? 'Commuting · LTFRB jeepney estimate' : detail.commute.automatic ? 'Commuting · Google Maps journey' : 'Commuting · entered journey'}</Text>
                      {detail.commute.estimate ? <>
                        <Text style={styles.receiptNote}>{formatPeso(detail.commute.estimate.baseFare)} first {detail.commute.estimate.includedKm} km, then {formatPeso(detail.commute.estimate.perKmAfter)}/km · {detail.commute.estimate.distanceKm.toFixed(1)} km driving-route distance</Text>
                        <Text style={styles.receiptNote}>Modeled time: driving time × {detail.commute.estimate.timeFactor} + {detail.commute.estimate.waitingMinutes} min waiting allowance.</Text>
                        <Text style={styles.receiptNote}>{detail.commute.estimate.assumptions}</Text>
                      </> : null}
                      {detail.commute.automatic?.steps.map((step, index) => <Text key={index} style={styles.receiptNote}>{step.label} · {Math.round(step.minutes)} min</Text>)}
                      {detail.commute.legs.map((leg, index) => <View key={index} style={styles.receiptRow}>
                        <Text style={styles.receiptRowLabel}>{index + 1}. {COMMUTE_MODES.find(mode => mode.value === leg.mode)?.label}</Text>
                        <Text style={styles.receiptRowValue}>{formatPeso(leg.fare)} · {leg.minutes} min</Text>
                      </View>)}
                      <View style={styles.receiptRow}><Text style={styles.receiptRowLabel}>Waiting & transfers</Text>
                        <Text style={styles.receiptRowValue}>{detail.commute.automatic ? "Included in total" : `${detail.commute.waitingMinutes} min`}</Text></View>
                      <View style={styles.receiptRow}><Text style={styles.receiptRowLabel}>Commute total</Text>
                        <Text style={styles.receiptRowValue}>{evaluationPrice(ev)} · {ev.raw.travelTime} min</Text></View>
                    </View>;
                  })}
                  {result?.evaluations.map(ev => {
                    const model = ev.journeyDetails?.kind === 'ride_hailing' ? ev.journeyDetails.quote.model : null;
                    return model ? <View key="ride-model" style={styles.summaryFareAssumption}>
                      <Text style={styles.summaryAssumptionLabel}>Ride-hailing planning estimate · sedan</Text>
                      <Text style={styles.receiptNote}>{formatPeso(model.fareMin)}–{formatPeso(model.fareMax)} · 1× and 2× surge scenarios</Text>
                      <Text style={styles.receiptNote}>{formatPeso(model.baseFare)} + ({formatPeso(model.perKm)}/km × {model.distanceKm.toFixed(1)} km + {formatPeso(model.perMinute)}/min × {Math.round(model.drivingMinutes)} min) × surge. Upper scenario used for ranking.</Text>
                      <Text style={styles.receiptNote}>{model.exclusions}</Text>
                      {model.sourceUrls.map((url, index) => <ExternalLink key={url} href={url} style={styles.fareSourceLink}>View {index ? 'surge formula' : 'published sedan rates'}</ExternalLink>)}
                    </View> : null;
                  })}
                  {result?.evaluations.map(ev => {
                    const quote = ev.journeyDetails?.kind === 'ride_hailing' ? ev.journeyDetails.quote.automatic : null;
                    return quote ? <Text key="grab-range" style={styles.receiptNote}>{quote.serviceName}: {formatPeso(quote.fareMin)}–{formatPeso(quote.fareMax)} · {quote.pickupMinutes} min pickup. Upper fare used in ranking.</Text> : null;
                  })}
                  {result?.fares.filter(fare => fare.price == null).map(fare => <Text key={fare.mode} style={styles.receiptNote}>{fare.note}</Text>)}
                  {remainingEvaluations.map((ev) => <View key={ev.vehicleId || ev.modeCode} style={styles.summaryFareAssumption}>
                    <Text style={styles.summaryAssumptionLabel}>{(ev.label || transportModeLabel(ev.modeCode))}</Text>
                    <Text style={styles.receiptNote}>{ev.vehicleDetails ? `${ev.vehicleDetails.efficiency} km/L · ${formatPeso(ev.vehicleDetails.price)}/L · ${ev.vehicleDetails.source}` : modeFareNote(ev.modeCode)}</Text>
                  </View>)}
                  {result?.fares.filter(fare => fare.source && result.evaluations.some(ev => ev.modeCode === fare.mode)).map(fare => <View key={fare.mode} style={styles.summaryFareAssumption}>
                    <Text style={styles.summaryAssumptionLabel}>{transportModeLabel(fare.mode)} · regular fare per passenger</Text>
                    <Text style={styles.receiptNote}>{fare.source?.authority}{fare.source?.effectiveDate ? ` · effective ${fare.source.effectiveDate}` : ''}</Text>
                    {fare.source?.sourceUrls?.map((url, index) => <ExternalLink key={url} href={url} style={styles.fareSourceLink}>View fare source{index ? ` ${index + 1}` : ''}</ExternalLink>)}
                  </View>)}
                </View>
              </View>

              <View style={styles.summaryDisclosure}>
                <Pressable accessibilityRole="button" accessibilityLabel="Show save template form"
                  accessibilityState={{ expanded: showTemplateForm }} aria-expanded={showTemplateForm}
                  onPress={() => setShowTemplateForm((value) => !value)} style={styles.summaryDisclosureButton}>
                  <Ionicons name="bookmark-outline" size={18} color={GasTaColors.forest} />
                  <Text style={styles.summaryDisclosureTitle}>Save this route</Text>
                  <Ionicons name={showTemplateForm ? 'chevron-up' : 'chevron-down'} size={17} color={GasTaColors.forestMuted} />
                </Pressable>
                <View style={[styles.summaryDisclosureBody, !showTemplateForm && styles.hiddenStep]}>
                  <Text style={styles.summarySaveHint}>Keep this setup in Saved trips to compare again later.</Text>
                <LabeledInput
                  key={`template-${formRevision.current}`}
                  label="Template name"
                  value={templateName}
                  onChangeText={(value) => {
                    setTemplateName(value);
                    if (value.trim() && templateNameError) setTemplateNameError(null);
                  }}
                  placeholder="e.g. Work commute"
                  style={templateNameError ? { borderColor: palette.danger } : undefined}
                />
                {templateNameError ? (
                  <Text style={styles.fieldError}>{templateNameError}</Text>
                ) : null}
                <PrimaryButton
                  label={savingTemplate ? 'Saving…' : 'Save as template'}
                  variant="secondary"
                  onPress={handleSaveTemplate}
                  disabled={savingTemplate || !result?.recommended || resolvedRouteKey !== routeKey}
                  style={styles.saveSecondaryBtn}
                />
                </View>
              </View>
              <View style={styles.summaryHistory}>
                <Ionicons name={historyError ? 'alert-circle-outline' : 'time-outline'} size={14} color={GasTaColors.forestMuted} />
                <Text style={styles.summarySourceText}>{historyError ?? (historyStatus === 'saved' ? 'Saved to Trip History.' : historyStatus === 'saving' ? 'Saving to Trip History…' : 'Estimate only until you choose Save to history.')}</Text>
              </View>
            </ScrollView>
            <View style={styles.summaryFooter} testID="trip-summary-footer">
              <PrimaryButton label="Done" variant="secondary" onPress={handleDone} style={{ ...styles.summaryDone, flex: 1 }} />
              <PrimaryButton label={historyStatus === 'saving' ? 'Saving…' : historyStatus === 'saved' ? 'Saved' : 'Save to history'}
                onPress={handleSaveHistory} disabled={historyStatus === 'saving' || historyStatus === 'saved'} style={{ ...styles.summaryDone, flex: 1.6 }} />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

/**
 * How long the endpoints must sit still before the route is previewed.
 *
 * Long enough that typing an address never triggers a Directions request per
 * keystroke, short enough that the distance still feels immediate once the user
 * has finished.
 */
const ROUTE_PREVIEW_DEBOUNCE_MS = 600;

const styles = StyleSheet.create({
  fareSourceLink: { color: GasTaColors.forest, fontSize: 12, lineHeight: 20, paddingVertical: 8 },
  saveFeedbackBackdrop: { justifyContent: 'center', alignItems: 'center', padding: 24 },
  saveFeedbackCard: { width: '100%', maxWidth: 360, maxHeight: '90%', borderRadius: 24, backgroundColor: GasTaColors.white, padding: 24 },
  saveFeedbackBody: { flexGrow: 0, flexShrink: 1 },
  saveFeedbackIcon: { width: 56, height: 56, borderRadius: 18, backgroundColor: GasTaColors.accent, alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  saveFeedbackErrorIcon: { backgroundColor: palette.dangerSoft },
  saveFeedbackTitle: { fontSize: 23, lineHeight: 30, fontWeight: '700', color: GasTaColors.forestDark },
  saveFeedbackName: { fontSize: 15, lineHeight: 22, fontWeight: '600', color: GasTaColors.forest, marginTop: 8 },
  saveFeedbackMessage: { fontSize: 14, lineHeight: 21, color: GasTaColors.forestMuted, marginTop: 12, marginBottom: 22 },
  saveFeedbackPrimary: { minHeight: 48, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 13 },
  saveFeedbackSecondary: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  saveFeedbackSecondaryText: { fontSize: 13, lineHeight: 20, fontWeight: '600', color: GasTaColors.forestMuted },
  summaryHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  summaryTitle: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: GasTaColors.forestDark },
  summaryClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: GasTaColors.cream },
  summaryHero: { backgroundColor: GasTaColors.forestDark, borderRadius: 20, padding: 16 },
  summaryBadge: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: GasTaColors.accent },
  summaryBadgeText: { fontSize: 11, lineHeight: 16, fontWeight: '700', color: GasTaColors.forestDark },
  summaryMode: { fontSize: 18, lineHeight: 24, fontWeight: '700', color: GasTaColors.white, marginTop: 6 },
  summaryMetrics: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 10 },
  summaryCostBlock: { flex: 1, minWidth: 0 },
  summaryMetricLabel: { fontSize: 11, lineHeight: 16, color: 'rgba(255,255,255,0.8)' },
  summaryCost: { fontSize: 38, lineHeight: 42, fontWeight: '700', letterSpacing: -0.7, fontVariant: ['tabular-nums'], color: GasTaColors.white, marginTop: 2 },
  summaryTimeBlock: { minWidth: 76, paddingLeft: 14, borderLeftWidth: 1, borderLeftColor: 'rgba(255,255,255,0.2)' },
  summaryTime: { fontSize: 22, lineHeight: 30, fontWeight: '600', fontVariant: ['tabular-nums'], color: GasTaColors.white, marginTop: 4 },
  summaryPriority: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 10, marginTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.16)' },
  summaryPriorityText: { flex: 1, fontSize: 12, lineHeight: 16, color: 'rgba(255,255,255,0.85)' },
  summarySource: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 10, marginBottom: 4 },
  summarySourceText: { flex: 1, fontSize: 11, lineHeight: 17, color: GasTaColors.forestMuted },
  summaryRoute: { padding: 10, marginTop: 12, borderRadius: 14, backgroundColor: GasTaColors.cream, borderWidth: 1, borderColor: GasTaColors.glassBorderSubtle },
  summaryRouteHeader: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 8 },
  summaryRouteTitle: { flex: 1, fontSize: 12, lineHeight: 18, fontWeight: '600', color: GasTaColors.forestDark },
  summaryDistance: { fontSize: 12, lineHeight: 18, fontWeight: '600', color: GasTaColors.forest },
  summaryRoutePoint: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 4 },
  summaryPointLabel: { width: 30, fontSize: 11, lineHeight: 18, color: GasTaColors.forestMuted },
  summaryPointValue: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18, color: GasTaColors.forestDark },
  summaryAlternatives: { marginTop: 16, marginBottom: 8 },
  summarySectionTitle: { fontSize: 14, lineHeight: 21, fontWeight: '700', color: GasTaColors.forestDark, marginBottom: 4 },
  summaryAlternative: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: GasTaColors.glassBorderSubtle },
  summaryModeIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: GasTaColors.forestGlow, alignItems: 'center', justifyContent: 'center' },
  summaryAlternativeName: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, fontWeight: '600', color: GasTaColors.forestDark },
  summaryAlternativeMetrics: { alignItems: 'flex-end' },
  summaryAlternativeCost: { fontSize: 15, lineHeight: 21, fontWeight: '700', fontVariant: ['tabular-nums'], color: GasTaColors.forestDark },
  summaryAlternativeTime: { fontSize: 11, lineHeight: 16, color: GasTaColors.forestMuted, marginTop: 1 },
  summaryDisclosure: { borderBottomWidth: 1, borderBottomColor: GasTaColors.glassBorderSubtle },
  summaryDisclosureButton: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  summaryDisclosureTitle: { flex: 1, fontSize: 13, lineHeight: 20, fontWeight: '600', color: GasTaColors.forestDark },
  summaryDisclosureBody: { paddingBottom: 14 },
  summaryFareAssumption: { marginTop: 12 },
  summaryAssumptionLabel: { fontSize: 12, lineHeight: 18, fontWeight: '600', color: GasTaColors.forestDark },
  summarySaveHint: { fontSize: 12, lineHeight: 18, color: GasTaColors.forestMuted, marginBottom: 12 },
  summaryHistory: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 14 },
  summaryFooter: { flexDirection: 'row', gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: GasTaColors.glassBorderSubtle },
  summaryDone: { minHeight: 48, paddingVertical: 12, borderRadius: 14 },

  flex: { flex: 1 },
  step: { borderRadius: 20, borderWidth: 1, borderColor: GasTaColors.glassBorderSubtle, backgroundColor: GasTaColors.white, marginBottom: 12, overflow: 'hidden' },
  stepActive: { borderColor: GasTaColors.forestBorder },
  stepHeader: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12 },
  stepNumber: { width: 32, height: 32, borderRadius: 11, backgroundColor: GasTaColors.cream, alignItems: 'center', justifyContent: 'center' },
  stepNumberActive: { backgroundColor: GasTaColors.forestDark },
  stepNumberComplete: { backgroundColor: GasTaColors.accent },
  stepNumberText: { fontSize: 13, fontWeight: '700', color: GasTaColors.forestMuted },
  stepNumberTextActive: { color: GasTaColors.white },
  stepHeaderCopy: { flex: 1, minWidth: 0 },
  stepTitle: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: GasTaColors.forestDark },
  stepSummary: { fontSize: 12, lineHeight: 18, color: GasTaColors.forestMuted, marginTop: 3 },
  stepBody: { paddingHorizontal: 12, paddingBottom: 12 },
  routeStepBody: { paddingHorizontal: 0 },
  hiddenStep: { display: 'none' },
  innerStepSection: { marginBottom: 12 },
  flatStepCard: { padding: 0 },
  catalogToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  catalogToggleText: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: '600', color: GasTaColors.forest },
  stepFieldLabel: { fontSize: 12, lineHeight: 18, fontWeight: '600', color: GasTaColors.forestMuted, marginBottom: 8 },
  stepContinue: { minHeight: 48, borderRadius: 12 },
  routeContinue: { minHeight: 48, borderRadius: 12, marginHorizontal: 12 },

  padding: {
    paddingHorizontal: spacing.md,
    paddingTop: 12,
    paddingBottom: 112,
  },

  // ------------------------------------------------ numbered step blocks
  /* ------------------------------------------------------------------
   * Section surfaces.
   *
   * The screen used to be one long column of form fields with numbered
   * headings and no surface behind any of them, so Route, Vehicle, Fuel and
   * Compare all ran together and the page read as a single form. Each major
   * step now sits on its own warm-white card, separated by generous vertical
   * space, so the hierarchy is legible before any scrolling.
   *
   * Depth is deliberately restrained: a hairline border and a very light
   * shadow. No gradients, no glass, and no card nested inside another card --
   * inside a section the layout is rows, dividers and quiet inner surfaces.
   * ------------------------------------------------------------------ */
  /* Vertical rhythm between the Route / Vehicle / Fuel price / Compare /
     Result surfaces. */
  /* ---- origin-needed notice (not an error, not a permission prompt) ---- */
  originNeededBox: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GasTaColors.forestBorder,
    backgroundColor: GasTaColors.forestGlow,
  },
  originRestoreButton: { marginTop: 12, alignSelf: 'flex-start' },
  originNeededTitle: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '600',
    color: GasTaColors.forestDark,
  },
  originNeededBody: {
    fontSize: 12,
    lineHeight: 18,
    color: GasTaColors.textSoft,
    marginTop: 3,
  },
  /* ---- route fields (label inside, address is the hero) ---- */
  routeCard: {
    backgroundColor: GasTaColors.forestDark,
    borderColor: GasTaColors.forestDark,
    borderRadius: 0,
    padding: 16,
  },
  routeError: {
    color: '#FECACA',
    marginTop: 10,
  },
  routeFields: {
    gap: spacing.xs,
  },
  suggestionList: {
    marginTop: 2,
    marginBottom: spacing.xs,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GasTaColors.forestBorder,
    backgroundColor: GasTaColors.white,
    overflow: 'hidden',
  },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  suggestionRowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GasTaColors.forestBorder,
  },
  suggestionText: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    color: GasTaColors.forestDark,
  },
  suggestionStatus: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: 12,
    color: GasTaColors.forestMuted,
  },
  suggestionError: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: 12,
    lineHeight: 17,
    color: palette.danger,
  },
  routeField: {
    backgroundColor: GasTaColors.cream,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8,
    overflow: 'hidden',
  },
  routeFieldHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  routeFieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: GasTaColors.textMuted,
  },
  routeFieldInput: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '500',
    color: GasTaColors.forestDark,
    marginTop: 6,
    paddingHorizontal: 0,
    paddingVertical: 6,
    height: 44,
    textAlignVertical: 'top',
  },
  routeConnector: {
    width: 2,
    height: 10,
    alignSelf: 'flex-start',
    marginLeft: 19,
    borderRadius: 1,
    backgroundColor: GasTaColors.accent,
  },
  routeStatRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 14,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.16)',
  },
  routeStatLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: 'rgba(255,255,255,0.8)',
  },
  routeStatChip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    paddingVertical: 2,
  },
  routeStatValue: {
    fontSize: 19,
    fontWeight: '700',
    color: GasTaColors.white,
  },
  routeStatMeta: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.8)',
  },
  /* Secondary map action -- a small pill, not a full-width block. */
  pickMapPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    marginTop: 14,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: GasTaColors.accent,
  },
  pickMapPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: GasTaColors.forestDark,
  },
  /* ---- receipt sheet ---- */
  receiptHead: {
    paddingBottom: spacing.sm,
    marginBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GasTaColors.forestGlow,
  },
  receiptRoute: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    color: GasTaColors.textSoft,
    marginTop: 2,
  },
  /* Slightly lifted summary block. One shadow, restrained, on the total only. */
  receiptTotal: {
    padding: spacing.md,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: GasTaColors.forestBorder,
    backgroundColor: GasTaColors.forestGlow,
  },
  receiptTotalLabel: {
    ...typography.label,
    fontSize: 11,
    lineHeight: 17,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: GasTaColors.forestMuted,
  },
  receiptTotalMode: {
    fontSize: 17,
    fontWeight: '800',
    color: GasTaColors.forestDark,
    marginTop: 2,
  },
  receiptTotalValue: {
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '800',
    letterSpacing: -1,
    color: GasTaColors.forestDark,
    marginTop: 2,
  },
  receiptCostTypeTag: {
    fontSize: 11,
    fontWeight: '600',
    color: GasTaColors.forestMuted,
    marginTop: 4,
  },
  receiptSectionLabel: {
    ...typography.label,
    fontSize: 10,
    letterSpacing: 1.1,
    textTransform: 'uppercase',
    color: GasTaColors.forestMuted,
    marginTop: spacing.lg,
    marginBottom: spacing.xs,
  },
  receiptRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 4,
    paddingVertical: 7,
  },
  receiptRowLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    color: GasTaColors.textSoft,
  },
  receiptRowValue: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '600',
    color: GasTaColors.forestDark,
    flexShrink: 1,
    textAlign: 'right',
  },
  receiptRowLabelStrong: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: '800',
    color: GasTaColors.forestDark,
  },
  receiptRowValueStrong: {
    fontSize: 17,
    fontWeight: '800',
    color: GasTaColors.forestDark,
    flexShrink: 0,
  },
  receiptDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: GasTaColors.forestGlow,
    marginVertical: spacing.sm,
  },
  receiptNote: {
    fontSize: 11,
    lineHeight: 16,
    color: GasTaColors.textSoft,
    marginTop: 3,
  },
  receiptOptionBlock: {
    paddingVertical: 5,
  },
  sectionsGrid: {},
  /**
   * Desktop form: Route / Vehicle on the first row, Fuel / Compare on the
   * second, with the priority control and CTA spanning both columns. Phones
   * keep the original single-column section stack.
   */
  sectionsGridDesktop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: spacing.xl,
  },
  section: {
    marginBottom: 20,
  },
  sectionDesktop: {
    flexBasis: '45%',
    flexGrow: 1,
    maxWidth: '49%',
    marginBottom: 0,
  },
  fullWidthDesktop: {
    width: '100%',
  },
  sectionLabel: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    color: GasTaColors.textPrimary,
    marginBottom: 10,
  },
  sectionCostNote: {
    fontSize: 12,
    lineHeight: 18,
    color: GasTaColors.textSoft,
    marginTop: -4,
    marginBottom: 10,
  },
  sectionCard: {
    backgroundColor: GasTaColors.white,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
    padding: spacing.md,
  },
  /* Inner fields sit on a warm-beige well so the card does not read as one
     undifferentiated white block. */
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: GasTaColors.forestBorder,
    marginVertical: spacing.md,
  },
  /* ---- vehicle tiles ---- */
  vehicleGrid: {
    gap: spacing.sm,
  },
  vehicleTile: {
    minWidth: 0,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
    backgroundColor: GasTaColors.white,
  },
  vehicleTileSelected: {
    backgroundColor: GasTaColors.forest,
    borderColor: GasTaColors.forest,
  },
  vehicleTileSelectedText: {
    color: GasTaColors.white,
  },
  vehicleTileSelectedMeta: {
    color: 'rgba(255,255,255,0.86)',
  },
  vehicleTileTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  vehicleTileName: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: GasTaColors.forestDark,
  },
  vehicleTileCheck: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: GasTaColors.forestGlow,
  },
  vehicleTileCheckOnDark: {
    backgroundColor: GasTaColors.accent,
  },
  vehicleTileMeta: {
    fontSize: 12,
    lineHeight: 17,
    color: GasTaColors.textSoft,
    marginTop: 2,
  },
  pressed: { opacity: 0.7 },
  /* ---- fuel price headline ---- */
  priceHeadline: {
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: -0.6,
    color: GasTaColors.forestDark,
  },
  priceHeadlineMeta: {
    fontSize: 12,
    lineHeight: 17,
    color: GasTaColors.textSoft,
    marginTop: 2,
  },
  /* ---- mode confidence rows ---- */
  /* ---- fuel efficiency strip (inside the Vehicle card) ---- */
  effRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: GasTaColors.glassBorderSubtle,
  },
  effLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    fontWeight: '500',
    color: GasTaColors.forestMuted,
  },
  effValue: {
    fontSize: 15,
    fontWeight: '800',
    color: GasTaColors.forestDark,
  },
  /* ---- compare transport rows ---- */
  modeList: {
    gap: 10,
    padding: 0,
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  modeRowOwn: {
    backgroundColor: GasTaColors.white,
  },
  modeRowJeepney: {
    backgroundColor: GasTaColors.white,
  },
  modeRowTricycle: {
    backgroundColor: GasTaColors.white,
  },
  modeRowRideHailing: {
    backgroundColor: GasTaColors.white,
  },
  modeRowWalking: {
    backgroundColor: GasTaColors.white,
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
  },
  modeRowRecommended: {
    backgroundColor: GasTaColors.accent,
    borderColor: GasTaColors.accent,
  },
  modeIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: GasTaColors.forestGlow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeIconRecommended: {
    backgroundColor: GasTaColors.forestDark,
  },
  modeRowBody: {
    flex: 1,
    minWidth: 0,
  },
  modeRowTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexWrap: 'wrap',
  },
  modeRowTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: GasTaColors.forestDark,
  },
  modeRowBadge: {
    fontSize: 10,
    fontWeight: '700',
    color: GasTaColors.forestDark,
  },
  modeRowNote: {
    fontSize: 12,
    lineHeight: 17,
    color: GasTaColors.forestMuted,
    marginTop: 3,
  },
  modeRowMetrics: {
    alignItems: 'flex-end',
    flexShrink: 0,
    minWidth: 72,
  },
  modeRowCostLabel: {
    fontSize: 10,
    fontWeight: '500',
    color: GasTaColors.forestMuted,
    marginBottom: 2,
  },
  modeRowCost: {
    fontSize: 15,
    fontWeight: '800',
    color: GasTaColors.forestDark,
    letterSpacing: -0.2,
  },
  modeRowTime: {
    fontSize: 11,
    fontWeight: '600',
    color: GasTaColors.forestMuted,
    marginTop: 2,
  },

  subheading: {
    ...typography.label,
    color: HomeColors.muted,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  // Manual-mode helper (no registered vehicles).
  sectionHint: {
    fontSize: 13,
    lineHeight: 19,
    color: HomeColors.muted,
    marginBottom: spacing.md,
    marginTop: -spacing.xs,
  },
  hint: {
    fontSize: 12,
    lineHeight: 17,
    color: HomeColors.muted,
    marginTop: 4,
    marginBottom: spacing.md,
  },

  // Route

  // Vehicle & fuel
  vehicleName: {
    fontSize: 16,
    fontWeight: '700',
    color: HomeColors.navy,
    marginBottom: 2,
  },
  vehicleMeta: {
    fontSize: 13,
    color: HomeColors.muted,
    marginBottom: spacing.md,
  },
  catalogChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    borderRadius: radii.sm,
    backgroundColor: GasTaColors.forest,
    marginBottom: spacing.md,
  },
  catalogChipTextBlock: {
    flex: 1,
    marginRight: spacing.sm,
  },
  catalogChipTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: GasTaColors.textOnForest,
  },
  catalogChipMeta: {
    fontSize: 12,
    color: GasTaColors.textOnForest,
    opacity: 0.85,
    marginTop: 2,
  },
  catalogClearBtn: {
    padding: spacing.xs,
  },
  catalogResults: {
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  catalogResultItem: {
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    borderRadius: radii.sm,
    backgroundColor: HomeColors.primarySoft,
    borderWidth: 1,
    borderColor: HomeColors.primaryBorder,
  },
  catalogResultItemPressed: {
    opacity: 0.85,
  },
  catalogResultTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: HomeColors.navy,
  },
  catalogResultMeta: {
    fontSize: 12,
    color: HomeColors.muted,
    marginTop: 2,
  },
  statRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm + 2,
  },
  statLabel: {
    fontSize: 14,
    // forestMuted rather than HomeColors.muted: the label pairs with a bold
    // value directly to its right, and the greyer tone lost the pairing on the
    // white Fuel card. Still clearly lighter than the value it labels.
    color: GasTaColors.forestMuted,
  },
  statValue: {
    fontSize: 15,
    fontWeight: '700',
    color: GasTaColors.forestDark,
  },
  statValueBlock: {
    flex: 1,
    minWidth: 0,
    alignItems: 'flex-end',
    paddingLeft: spacing.md,
  },
  statDivider: {
    height: 1,
    backgroundColor: HomeColors.border,
  },

  // Restrained inline warning
  warnBox: {
    padding: spacing.md,
    borderRadius: radii.sm,
    backgroundColor: GasTaColors.white,
    borderWidth: 1,
    borderColor: HomeColors.border,
    borderLeftWidth: 3,
    borderLeftColor: palette.warning,
  },
  warnTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: HomeColors.navy,
    marginBottom: 2,
  },
  warnBody: {
    fontSize: 13,
    lineHeight: 19,
    color: HomeColors.muted,
    marginBottom: spacing.md,
  },
  /* Provenance line under the price: which bulletin, or which verified report. */
  /*
   * Provenance line under the price. `textSoft` was too pale on the white card
   * and made the DOE/verified-community detail -- the part that tells the user
   * whether to trust the number above it -- the hardest text in the card to
   * read. forestMuted keeps it clearly subordinate to the value.
   */
  priceSource: {
    fontSize: 11,
    lineHeight: 16,
    color: GasTaColors.forestMuted,
    marginTop: 2,
    textAlign: 'right',
  },
  overrideToggle: {
    alignSelf: 'flex-start',
    marginTop: spacing.md,
  },
  overrideBlock: {
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GasTaColors.forestBorder,
  },
  overrideAuto: {
    fontSize: 11,
    lineHeight: 16,
    color: GasTaColors.textSoft,
    marginBottom: spacing.sm,
  },
  overrideButtonsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  overrideDoneBtn: {
    flex: 1,
  },
  overrideAutoBtn: {
    flex: 1,
  },
  warnHint: {
    fontSize: 11,
    lineHeight: 16,
    color: GasTaColors.textSoft,
    marginTop: 6,
  },

  // ------------------ what matters more (presets + savings slider)
  // Deliberately the lightest block: tinted surface, muted copy, no step badge.
  prefBlock: {
    padding: 20,
    borderRadius: 20,
    backgroundColor: GasTaColors.forestDark,
    borderWidth: 1,
    borderColor: GasTaColors.forestDark,
    marginBottom: spacing.md,
  },
  prefHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  prefTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: '700',
    color: GasTaColors.white,
    flex: 1,
  },
  prefHint: {
    fontSize: 12,
    lineHeight: 18,
    color: 'rgba(255,255,255,0.8)',
    marginTop: 6,
    marginBottom: spacing.md,
  },
  tuneError: {
    fontSize: 12,
    fontWeight: '600',
    color: palette.danger,
    marginTop: spacing.xs,
  },

  // --------------------------------------------- main action (the single CTA)
  ctaBlock: {
    marginBottom: spacing.lg,
  },
  optimizeBtn: {
    minHeight: 50,
    borderRadius: 14,
    paddingVertical: 12,
  },
  ctaHint: {
    fontSize: 12,
    lineHeight: 18,
    color: HomeColors.muted,
    textAlign: 'center',
    marginTop: 10,
  },

  // ------------------------------------------------------- result section
  resultSection: {
    marginBottom: spacing.xl,
  },
  resultHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: spacing.md,
  },
  resultHead: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.2,
    color: HomeColors.navy,
  },
  hero: {
    padding: spacing.md + 2,
    borderRadius: radii.sm,
    backgroundColor: HomeColors.primarySoft,
    borderWidth: 1,
    borderColor: HomeColors.primaryBorder,
    borderLeftWidth: 3,
    borderLeftColor: HomeColors.primary,
  },
  heroKicker: {
    ...typography.label,
    color: HomeColors.primary,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: spacing.xs,
  },
  heroMode: {
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: -0.3,
    color: HomeColors.navy,
  },
  heroDivider: {
    height: 1,
    backgroundColor: HomeColors.primaryBorder,
    marginVertical: spacing.sm + 2,
  },
  heroLabel: {
    fontSize: 12,
    lineHeight: 17,
    color: HomeColors.muted,
    marginBottom: 2,
  },
  /* Provenance under the headline cost: which price source, or that a fare is
     an estimate from configured rules. */
  heroSource: {
    fontSize: 11,
    lineHeight: 16,
    color: HomeColors.muted,
    marginTop: 4,
  },
  /* Compact detail rows under the headline cost. */
  heroDetail: {
    marginTop: spacing.md,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HomeColors.border,
  },
  /* ---- result bottom sheet ---- */
  lastResultBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: GasTaColors.forestBorder,
    backgroundColor: GasTaColors.forestGlow,
  },
  lastResultText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: GasTaColors.forestDark,
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(25,45,66,0.45)',
    justifyContent: 'flex-end',
  },
  /** Tappable dimmed area above the sheet; keeps the sheet itself a plain View. */
  sheetBackdropDismiss: {
    flex: 1,
  },
  sheet: {
    maxHeight: '88%',
    backgroundColor: GasTaColors.creamLight,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    borderTopWidth: 1,
    borderColor: GasTaColors.forestBorder,
    shadowColor: GasTaColors.forestDark,
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 16,
  },
  sheetDesktop: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  sheetSaveBlock: {
    marginTop: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GasTaColors.forestBorder,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: GasTaColors.glassBorderSubtle,
    marginBottom: spacing.md,
  },
  sheetKicker: {
    ...typography.label,
    color: GasTaColors.forestMuted,
    textTransform: 'uppercase',
    letterSpacing: 1.1,
  },
  sheetBody: { flexGrow: 0 },
  sheetBodyContent: { paddingBottom: spacing.md },
  heroValue: {
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: -0.6,
    color: HomeColors.primaryDark,
  },
  heroRouteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: spacing.sm,
  },
  heroRoute: {
    fontSize: 13,
    fontWeight: '600',
    color: HomeColors.muted,
  },

  // -------------------------------------- save / log (inside result sheet)
  saveActionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: GasTaColors.forestDark,
    marginBottom: 2,
  },
  saveSecondaryBtn: {
    borderColor: HomeColors.border,
  },
  sheetHistoryNote: {
    marginTop: spacing.sm,
    fontSize: 11,
    lineHeight: 16,
    color: GasTaColors.forestMuted,
  },
  // Inline field validation (template name). Small red helper text, no card.
  fieldError: {
    fontSize: 12,
    lineHeight: 17,
    color: palette.danger,
    marginTop: -spacing.sm,
    marginBottom: spacing.md,
  },

  error: { color: palette.danger, fontSize: 13, fontWeight: '600' },
});
