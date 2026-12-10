/**
 * Keep the public map-display key separate from the server-only Directions key.
 * Standalone Android uses a separate package/certificate-authorized key.
 * The browser display key stays available to the directory WebView/iframe.
 */
module.exports = ({ config }) => {
  const publicMapsKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY;
  const androidMapsKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY;
  const plugins = [...(config.plugins ?? [])];
  const hasMapsPlugin = plugins.some(
    (plugin) =>
      plugin === "react-native-maps" ||
      (Array.isArray(plugin) && plugin[0] === "react-native-maps"),
  );

  if (!hasMapsPlugin) {
    plugins.push([
      "react-native-maps",
      androidMapsKey || publicMapsKey
        ? { androidGoogleMapsApiKey: androidMapsKey || publicMapsKey } : {},
    ]);
  }

  return {
    ...config,
    plugins,
  };
};
