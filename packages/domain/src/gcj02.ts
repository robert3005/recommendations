/**
 * Mainland China's offset datum. Maps published there (Amap, and Google's mainland places) give
 * positions in GCJ-02, which sits 300–700 m from the WGS-84 every other map
 * uses, our basemap included. A position read from one is shifted back before
 * it is stored, so `lat`/`lng` always mean WGS-84 (spec/src/interop.md §One
 * place via a link).
 *
 * The transform is the published approximation; undoing it by iteration is
 * exact to well under a metre.
 */

const SEMI_MAJOR = 6378245;
const ECCENTRICITY_SQ = 0.006693421622965943;

type Box = readonly [north: number, west: number, south: number, east: number];

/** Coarse cover of where the offset applies: the mainland, Hong Kong and Macau. */
const OFFSET_BOXES: readonly Box[] = [
  [49.2204, 79.4462, 42.8899, 96.33],
  [54.1415, 109.6872, 39.3742, 135.0002],
  [42.8899, 73.1246, 29.5297, 124.143255],
  [29.5297, 82.9684, 26.7186, 97.0352],
  [29.5297, 97.0253, 20.414096, 124.367395],
  [20.414096, 107.975793, 17.871542, 111.744104],
];
/** Neighbours the boxes above overlap: Taiwan, northern Vietnam, and Russia's borders. */
const EXCLUDED_BOXES: readonly Box[] = [
  [25.398623, 119.921265, 21.785006, 122.497559],
  [22.284, 101.8652, 20.0988, 106.665],
  [21.5422, 106.4525, 20.4878, 108.051],
  [55.8175, 109.0323, 50.3257, 119.127],
  [55.8175, 127.4568, 49.5574, 137.0227],
  [44.8922, 131.2662, 42.5692, 137.0227],
];

/** Hong Kong (its border with Shenzhen steps south in the west) and Macau. */
const HONG_KONG_MACAU_BOXES: readonly Box[] = [
  [22.42, 113.83, 22.13, 113.95],
  [22.505, 113.95, 22.13, 114.45],
  [22.217, 113.528, 22.1, 113.61],
];

const inside = (lat: number, lng: number, [north, west, south, east]: Box): boolean =>
  lat <= north && lat >= south && lng >= west && lng <= east;

export function usesGcj02(lat: number, lng: number): boolean {
  return (
    OFFSET_BOXES.some((box) => inside(lat, lng, box)) &&
    !EXCLUDED_BOXES.some((box) => inside(lat, lng, box))
  );
}

/**
 * Google shifts only the mainland: Hong Kong and Macau are plain WGS-84 there,
 * while Amap shifts them too.
 */
export function googleToWgs84(lat: number, lng: number): { lat: number; lng: number } {
  return HONG_KONG_MACAU_BOXES.some((box) => inside(lat, lng, box))
    ? { lat, lng }
    : gcj02ToWgs84(lat, lng);
}

/** The position as Google itself writes it, for handing back to Google. */
export function wgs84ToGoogle(lat: number, lng: number): { lat: number; lng: number } {
  return HONG_KONG_MACAU_BOXES.some((box) => inside(lat, lng, box))
    ? { lat, lng }
    : wgs84ToGcj02(lat, lng);
}

function offset(lat: number, lng: number): { lat: number; lng: number } {
  const { PI, sin, cos, sqrt, abs } = Math;
  const x = lng - 105;
  const y = lat - 35;
  const shared = ((20 * sin(6 * x * PI) + 20 * sin(2 * x * PI)) * 2) / 3;
  const north =
    -100 +
    2 * x +
    3 * y +
    0.2 * y * y +
    0.1 * x * y +
    0.2 * sqrt(abs(x)) +
    shared +
    ((20 * sin(y * PI) + 40 * sin((y / 3) * PI)) * 2) / 3 +
    ((160 * sin((y / 12) * PI) + 320 * sin((y / 30) * PI)) * 2) / 3;
  const east =
    300 +
    x +
    2 * y +
    0.1 * x * x +
    0.1 * x * y +
    0.1 * sqrt(abs(x)) +
    shared +
    ((20 * sin(x * PI) + 40 * sin((x / 3) * PI)) * 2) / 3 +
    ((150 * sin((x / 12) * PI) + 300 * sin((x / 30) * PI)) * 2) / 3;
  const rad = (lat / 180) * PI;
  const magic = 1 - ECCENTRICITY_SQ * sin(rad) ** 2;
  const root = sqrt(magic);
  return {
    lat: (north * 180) / (((SEMI_MAJOR * (1 - ECCENTRICITY_SQ)) / (magic * root)) * PI),
    lng: (east * 180) / ((SEMI_MAJOR / root) * cos(rad) * PI),
  };
}

export function wgs84ToGcj02(lat: number, lng: number): { lat: number; lng: number } {
  if (!usesGcj02(lat, lng)) return { lat, lng };
  const d = offset(lat, lng);
  return { lat: lat + d.lat, lng: lng + d.lng };
}

/** Shift a GCJ-02 position back to WGS-84; a position outside the offset area is returned as is. */
export function gcj02ToWgs84(lat: number, lng: number): { lat: number; lng: number } {
  if (!usesGcj02(lat, lng)) return { lat, lng };
  let wgs = { lat, lng };
  for (let i = 0; i < 4; i++) {
    const d = offset(wgs.lat, wgs.lng);
    wgs = { lat: lat - d.lat, lng: lng - d.lng };
  }
  return wgs;
}
