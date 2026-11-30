import {
  PlacesAutocompleteError,
  resolvePlaceSuggestion,
  searchPlaceSuggestions,
} from '@/lib/services/googlePlacesAutocomplete';
import type { RouteLocation } from '@/lib/services/routeSelection';

export class SavedTripOriginError extends Error {
  constructor(readonly userMessage: string, readonly canRetry = true) {
    super(userMessage);
    this.name = 'SavedTripOriginError';
  }
}

/** Restore real geography from an existing saved label using the deployed Places service. */
export async function restoreSavedTripOrigin(label: string, signal?: AbortSignal): Promise<RouteLocation> {
  const displayName = label.trim();
  const chooseAgain = 'Choose the starting point again in Route so we can load its local fuel prices.';
  if (!displayName || /^current location(?:$|\s*[·•–—-])/i.test(displayName)) {
    // A historical device-location label does not identify the original coordinates.
    throw new SavedTripOriginError(chooseAgain, false);
  }

  const coordinates = /^(?:Pinned location\s*)?\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?$/i.exec(displayName);
  const validPoint = (latitude: number, longitude: number) => Number.isFinite(latitude) && Number.isFinite(longitude) &&
    latitude >= 4 && latitude <= 22.5 && longitude >= 116 && longitude <= 127;
  if (coordinates) {
    const latitude = Number(coordinates[1]), longitude = Number(coordinates[2]);
    if (!validPoint(latitude, longitude)) throw new SavedTripOriginError(chooseAgain, false);
    return { displayName, latitude, longitude };
  }

  try {
    const suggestions = await searchPlaceSuggestions(displayName, undefined, signal);
    if (!suggestions.length) throw new SavedTripOriginError(chooseAgain, false);
    const point = await resolvePlaceSuggestion(suggestions[0].placeId, signal);
    if (!validPoint(point.latitude, point.longitude)) throw new SavedTripOriginError(chooseAgain, false);
    return { displayName, latitude: point.latitude, longitude: point.longitude };
  } catch (error) {
    if (error instanceof SavedTripOriginError) throw error;
    throw new SavedTripOriginError(error instanceof PlacesAutocompleteError
      ? error.userMessage
      : 'Could not restore this saved origin. Check your connection and try again.');
  }
}
