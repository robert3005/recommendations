/**
 * THE one deep-link module (spec/src/interop.md, spec/src/architecture.md §One
 * module for deep links): the place card, every export writer, the public
 * viewer, and the search field all build and parse the same URLs here.
 *
 * Everything here is pure string work; the one link this module cannot read,
 * a share-sheet short link, is flagged for the caller to expand. Recorded
 * judgements: Google's `!3d`/`!4d` pair (the pin) beats `@lat,lng` (the
 * camera); a coordinate pair sitting in the name slot is not a name; only
 * https Google hosts count as Google links.
 */
import type { OsmRef, Place } from "./entities";
import { osmRefKey } from "./entities";
import { gcj02ToWgs84, googleToWgs84 } from "./gcj02";

export type ParsedLink =
  | {
      kind: "google";
      lat?: number;
      lng?: number;
      name?: string;
      address?: string; // what a phone's share link carries instead of a position
      featureId?: string;
      url: string;
    }
  | {
      kind: "apple";
      lat?: number;
      lng?: number;
      name?: string;
      address?: string;
      url: string;
    }
  | {
      kind: "amap";
      lat?: number; // WGS-84, already shifted back from Amap's own datum
      lng?: number;
      name?: string;
      address?: string;
      url: string;
    }
  | { kind: "osm"; ref: OsmRef }
  | { kind: "short-link"; url: string } // maps.app.goo.gl, surl.amap.com — expanded by the share service
  | undefined;

const GOOGLE_HOSTS = /^((www\.|maps\.)?google\.[a-z]{2,3}(\.[a-z]{2})?|maps\.app\.goo\.gl)$/;
const SHORT_LINK_HOSTS = /^(maps\.app\.goo\.gl|goo\.gl|surl\.amap\.com)$/;
const AMAP_HOSTS = /^((www|wb|m|ditu|uri)\.)?amap\.com$/;
const AMAP_PLACE_PARAMS = new Set([
  "p",
  "q",
  "position",
  "coordinate",
  "lat",
  "lng",
  "name",
  "poiid",
]);
/** Amap's share sheet copies a sentence around the link; the link is found inside it. */
const AMAP_URL_IN_TEXT = /https?:\/\/(?:[a-z]+\.)?amap\.com\/[^\s\u3000-\u303f\uff00-\uffef]*/i;
const APPLE_HOSTS = /^(maps\.apple\.com|beta\.maps\.apple\.com)$/;
const OSM_HOSTS = /(^|\.)openstreetmap\.org$/;
const COORD_PAIR = /^-?\d{1,3}(\.\d+)?,\s*-?\d{1,3}(\.\d+)?$/;

function validCoords(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  );
}

function coordsFrom(
  lat: string | undefined,
  lng: string | undefined,
): { lat: number; lng: number } | undefined {
  if (!lat || !lng) return undefined;
  const parsedLat = Number.parseFloat(lat);
  const parsedLng = Number.parseFloat(lng);
  return validCoords(parsedLat, parsedLng) ? { lat: parsedLat, lng: parsedLng } : undefined;
}

/** The `0x…:0x…` feature-id pair (or `cid=` number) identifying a Google listing — the dedup key. */
export function googleFeatureId(url: string): string | undefined {
  const ftid = url.match(/(0x[0-9a-f]+:0x[0-9a-f]+)/i);
  if (ftid?.[1]) return ftid[1].toLowerCase();
  const cid = url.match(/[?&]cid=(\d+)/);
  if (cid?.[1]) return `cid:${cid[1]}`;
  return undefined;
}

/** Literal coordinates from dropped-pin search URLs (`/maps/search/lat,lng` or `?q=lat,lng`). */
function googleUrlCoords(url: string): { lat: number; lng: number } | undefined {
  // Integer coordinates are legal (dropped pins can carry them verbatim).
  const match =
    url.match(/\/maps\/search\/(-?\d{1,3}(?:\.\d+)?),\s*\+?(-?\d{1,3}(?:\.\d+)?)(?![\d.])/) ??
    url.match(/[?&](?:q|ll|query)=(-?\d{1,3}(?:\.\d+)?)(?:,|%2C)\s*(-?\d{1,3}(?:\.\d+)?)(?![\d.])/);
  return coordsFrom(match?.[1], match?.[2]);
}

/**
 * Google place URLs carry the camera centre in `@lat,lng,zoom` and the pin's
 * own position in `!3d<lat>!4d<lng>`. The pin is the place; the camera is
 * wherever the map happened to be, so it is only the last resort. Both are
 * GCJ-02 in mainland China and are shifted back; a literal coordinate pair is
 * the user's own and is taken as written.
 */
function googleCoords(url: string): { lat: number; lng: number } | undefined {
  const pin = url.match(/!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
  const fromPin = coordsFrom(pin?.[1], pin?.[2]);
  if (fromPin) return googleToWgs84(fromPin.lat, fromPin.lng);
  const literal = googleUrlCoords(url);
  if (literal) return literal;
  const camera = url.match(/@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/);
  const fromCamera = coordsFrom(camera?.[1], camera?.[2]);
  return fromCamera && googleToWgs84(fromCamera.lat, fromCamera.lng);
}

/** `/maps/place/Cervejaria+Ramiro/@…` → "Cervejaria Ramiro". */
function googleName(pathname: string): string | undefined {
  const match = pathname.match(/\/maps\/place\/([^/@]+)/);
  if (!match?.[1]) return undefined;
  try {
    const decoded = decodeURIComponent(match[1].replace(/\+/g, " ")).trim();
    // A coordinate pair in the name slot is a dropped pin, not a name.
    if (!decoded || COORD_PAIR.test(decoded)) return undefined;
    return decoded;
  } catch {
    return undefined;
  }
}

/**
 * What the phone app's share links expand to: no position, only
 * `?q=<name>, <address>` beside the listing's feature id. Google writes the
 * name first; what follows the first comma is the address.
 */
function googleQuery(params: URLSearchParams): { name?: string; address?: string } {
  const query = (params.get("q") ?? params.get("query"))?.trim();
  if (!query || COORD_PAIR.test(query)) return {};
  const comma = query.indexOf(",");
  const name = (comma < 0 ? query : query.slice(0, comma)).trim();
  const address = comma < 0 ? "" : query.slice(comma + 1).trim();
  return { ...(name ? { name } : {}), ...(address ? { address } : {}) };
}

function parseOsm(parsed: URL): ParsedLink {
  const match = parsed.pathname.match(/^\/(node|way|relation)\/(\d+)$/);
  if (!match?.[1] || !match[2]) return undefined;
  return { kind: "osm", ref: { type: match[1] as OsmRef["type"], id: match[2] } };
}

function parseApple(parsed: URL, url: string): ParsedLink {
  const params = parsed.searchParams;
  // `/place?coordinate=&name=&address=` is what current iPhones share; `ll` and `q` are older.
  const position = params.get("coordinate") ?? params.get("ll") ?? params.get("sll");
  const [lat, lng] = (position ?? "").split(",");
  const coords = coordsFrom(lat, lng);
  // Apple puts either a search term or a coordinate pair in `q`.
  const q = params.get("q")?.trim();
  const ownName = params.get("name")?.trim() || (q && !COORD_PAIR.test(q) ? q : undefined);
  const address = params.get("address")?.trim() || undefined;
  const name = ownName ?? address;
  if (!coords && !name) return undefined;
  return {
    kind: "apple",
    ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
    ...(name ? { name } : {}),
    ...(ownName && address ? { address } : {}),
    url,
  };
}

/** Split Amap's comma-packed parameter; the last field keeps any commas of its own. */
function amapFields(value: string, count: number): string[] {
  const parts = value.split(",").map((part) => part.trim());
  return parts.length <= count
    ? parts
    : [...parts.slice(0, count - 1), parts.slice(count - 1).join(",")];
}

/** The Amap listing id a link names (`?p=<id>,…` or `/place/<id>`) — the dedup key. */
export function amapPoiId(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (!AMAP_HOSTS.test(parsed.hostname)) return undefined;
  const id =
    parsed.searchParams.get("p")?.split(",")[0]?.trim() ??
    parsed.searchParams.get("poiid")?.trim() ??
    parsed.pathname.match(/^\/(?:place|detail)\/([^/]+)/)?.[1];
  return id && /^[A-Z0-9]{8,}$/i.test(id) ? id.toUpperCase() : undefined;
}

/**
 * Amap writes a place four ways: `?p=<id>,<lat>,<lng>,<name>,<address>` for a
 * listing and `?q=<lat>,<lng>,<name>` for a bare point (what share links open),
 * `/marker?position=<lng>,<lat>&name=` (its documented URI scheme, longitude
 * first), and `/regeo?lng=&lat=&name=`. All are in GCJ-02 unless the URI scheme
 * says `coordinate=wgs84`.
 */
function parseAmap(parsed: URL): ParsedLink {
  const params = parsed.searchParams;
  const p = params.get("p");
  const q = params.get("q");
  const position = params.get("position");
  let lat: string | undefined;
  let lng: string | undefined;
  let name: string | undefined;
  let address: string | undefined;
  if (p) [, lat, lng, name, address] = amapFields(p, 5);
  else if (q) [lat, lng, name] = amapFields(q, 3);
  else if (position) {
    [lng, lat] = amapFields(position, 2);
    name = params.get("name") ?? undefined;
  } else {
    lat = params.get("lat") ?? undefined;
    lng = params.get("lng") ?? undefined;
    name = params.get("name") ?? undefined;
  }
  const read = coordsFrom(lat, lng);
  const coords =
    read && params.get("coordinate") !== "wgs84" ? gcj02ToWgs84(read.lat, read.lng) : read;
  const cleanName = name?.trim();
  const cleanAddress = address?.trim();
  // Stored links reopen over https whatever scheme they were pasted with.
  const url = new URL(parsed);
  url.protocol = "https:";
  // Share links carry who shared and what they tapped; the place needs none of it.
  for (const key of [...url.searchParams.keys()]) {
    if (!AMAP_PLACE_PARAMS.has(key)) url.searchParams.delete(key);
  }
  return {
    kind: "amap",
    ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
    ...(cleanName ? { name: cleanName } : {}),
    ...(cleanAddress ? { address: cleanAddress } : {}),
    url: url.toString(),
  };
}

/**
 * Parse a pasted map URL. Returns undefined for anything that is not a Google,
 * Apple, Amap, or OSM-element link, so the caller treats the input as a search query.
 */
export function parsePastedLink(input: string): ParsedLink {
  const pasted = input.trim();
  if (!pasted) return undefined;
  const trimmed =
    pasted.match(AMAP_URL_IN_TEXT)?.[0] ??
    // Share sheets may put the place's name in front of its link.
    (/^https?:/i.test(pasted) ? pasted : pasted.match(/https?:\/\/\S+/i)?.[0]) ??
    pasted;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;

  if (OSM_HOSTS.test(parsed.hostname)) return parseOsm(parsed);
  if (APPLE_HOSTS.test(parsed.hostname)) return parseApple(parsed, trimmed);

  if (AMAP_HOSTS.test(parsed.hostname)) return parseAmap(parsed);

  // Only https Google hosts count as Google links.
  if (parsed.protocol !== "https:") return undefined;
  // A share-sheet short link carries nothing until it is followed, and the
  // browser cannot read a cross-origin redirect: the caller has the share
  // service expand it (spec/src/interop.md §One place via a link).
  if (SHORT_LINK_HOSTS.test(parsed.hostname)) return { kind: "short-link", url: trimmed };
  if (GOOGLE_HOSTS.test(parsed.hostname)) {
    const coords = googleCoords(trimmed);
    const named = googleName(parsed.pathname);
    const { name, address } = named
      ? { name: named, address: undefined }
      : googleQuery(parsed.searchParams);
    const featureId = googleFeatureId(trimmed);
    return {
      kind: "google",
      ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
      ...(name ? { name } : {}),
      ...(address ? { address } : {}),
      ...(featureId ? { featureId } : {}),
      url: trimmed,
    };
  }
  return undefined;
}

// ---------- outbound ----------

/** Public OSM page for an element. */
export function osmElementUrl(ref: OsmRef): string {
  return `https://www.openstreetmap.org/${osmRefKey(ref)}`;
}

/** Only a genuine https host may be reopened from a stored URL. */
function safeStoredUrl(url: string | undefined, hosts: RegExp): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && hosts.test(parsed.hostname)) return url;
  } catch {
    // fall through to the search fallback
  }
  return undefined;
}

/**
 * The retained Google URL reopens the exact listing; otherwise a name/coord
 * search URL, which always works.
 */
export function googleLink(p: Pick<Place, "name" | "lat" | "lng" | "googleUrl">): string {
  const stored = safeStoredUrl(p.googleUrl, GOOGLE_HOSTS);
  if (stored) return stored;
  const query = `${p.name ? `${p.name} ` : ""}${p.lat},${p.lng}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/** The retained Apple URL, else a `maps.apple.com` coordinate link. */
export function appleLink(p: Pick<Place, "name" | "lat" | "lng" | "appleUrl">): string {
  const stored = safeStoredUrl(p.appleUrl, APPLE_HOSTS);
  if (stored) return stored;
  return `https://maps.apple.com/?ll=${p.lat},${p.lng}${p.name ? `&q=${encodeURIComponent(p.name)}` : ""}`;
}

/** The retained Amap page. There is no fallback: only a place that arrived from Amap links back. */
export function amapLink(p: Pick<Place, "amapUrl">): string | undefined {
  return safeStoredUrl(p.amapUrl, AMAP_HOSTS);
}

/** The OSM element page when `osmRef`, else an osm.org `?mlat&mlon` map link. */
export function osmLink(p: Pick<Place, "lat" | "lng" | "osmRef">): string {
  if (p.osmRef) return osmElementUrl(p.osmRef);
  return `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}`;
}
