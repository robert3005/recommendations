/**
 * Finding the place a pasted link means (spec/src/interop.md §One place via a
 * link). A link carries either a name and a spot, or — from the phone apps —
 * a name and an address. Both are matched against the geocoder on evidence
 * only: a wrong match is worse than none.
 */
import {
  addressesAgreeStrongly,
  autoPlaceDecision,
  type GeocoderCandidate,
  normalizeName,
} from "@psst/domain";
import type { geocoder } from "../../providers";

type Geocoder = typeof geocoder;

/** Map apps put one venue's pin at most about this far apart. */
const SAME_SPOT_KM = 0.1;

function sameVenue(a: string, b: string): boolean {
  const [x, y] = [normalizeName(a), normalizeName(b)];
  if (x === "" || y === "") return false;
  // "Time Out Market" is "Time Out Market Lisboa" when they share a doorstep.
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
}

/** Name and spot known: the same venue's record, for its address, hours and contacts. */
export async function findLinkedFacts(
  geo: Pick<Geocoder, "suggest" | "resolve">,
  link: { name: string; lat: number; lng: number },
): Promise<GeocoderCandidate | undefined> {
  const nearby = await geo.suggest(link.name, { lat: link.lat, lng: link.lng });
  const match = nearby?.find(
    (s) =>
      s.distanceKm !== undefined && s.distanceKm <= SAME_SPOT_KM && sameVenue(s.name, link.name),
  );
  return match && (await geo.resolve(match.id));
}

/** Name and address known: the venue itself (`exact`), else the address's position. */
export async function locateLinked(
  geo: Pick<Geocoder, "search">,
  link: { name: string; address: string },
): Promise<{ candidate: GeocoderCandidate; exact: boolean } | undefined> {
  const joint = await geo.search(`${link.name}, ${link.address}`);
  const decision = autoPlaceDecision({ title: link.name, address: link.address }, joint);
  if (decision.kind === "auto") return { candidate: decision.candidate, exact: true };
  const atAddress = (c: GeocoderCandidate) => addressesAgreeStrongly(link.address, c.address);
  const door = joint.find(atAddress) ?? (await geo.search(link.address)).find(atAddress);
  return door && { candidate: door, exact: false };
}
