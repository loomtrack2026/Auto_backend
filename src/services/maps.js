const toRad = (deg) => (deg * Math.PI) / 180;

/** Free fare estimate: crow-flight distance with a 1.3 road-detour factor, 20 km/h average. */
export function estimateRoute(origin, destination) {
  const lat1 = toRad(origin.lat);
  const lon1 = toRad(origin.lng);
  const lat2 = toRad(destination.lat);
  const lon2 = toRad(destination.lng);
  const dLat = lat2 - lat1;
  const dLon = lon2 - lon1;
  const haversine =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  const straightM = 6_371_000 * 2 * Math.asin(Math.sqrt(haversine));
  const distance_m = Math.trunc(straightM * 1.3);
  const duration_s = Math.trunc(distance_m / (20_000 / 3600));
  return { distance_m, duration_s, polyline: '', summary: 'Approximate distance', steps: [] };
}
