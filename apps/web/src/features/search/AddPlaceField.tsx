/**
 * The search field (spec/src/map-view.md §The search field): one field for
 * finding a place you saved and for adding a new one. Typing searches the
 * library first — name, your tags and notes, facts, and review text — and
 * the wider map second, biased toward what the canvas is showing. Paste a
 * Google Maps / Apple Maps / Amap / OSM URL instead and it is parsed locally; a
 * `maps.app.goo.gl` or `surl.amap.com` short link is first expanded by the share service, which
 * follows its redirect and returns only the full URL. A new place is
 * saved to the library with one press; putting it on a list is optional
 * (spec/src/data-model.md §The library).
 *
 * The field lives in the notebook's top bar (2026-07-26 — search-first
 * chrome): a compact single-line input whose results, notices, and the
 * confirm card all open as a floating panel below the header — nothing here
 * may grow the header row.
 *
 * A place no map lists is added by hand: named here, pinned by a tap on the map.
 *
 * Some pastes make network calls: a phone share link that carries only a name
 * and an address is located by them, and any pasted place looks for its own
 * address and hours (./linkedPlace.ts). Two more: an OSM element URL (the geocoder's exact
 * `lookup` fetches that element's facts) and a short link (the expansion
 * above). Offline both fail politely — nothing queues; the user retries
 * online (spec/src/interop.md).
 */
import type { GeocoderCandidate, OsmRef, Place, PlaceFacets, PlaceStatus } from "@psst/domain";
import {
  amapPoiId,
  googleFeatureId,
  matchesFilter,
  osmRefKey,
  parsePastedLink,
  placeKindLine,
} from "@psst/domain";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { nameProximityCandidate } from "../../data/decisions";
import { useLists } from "../../data/hooks";
import { useRepo } from "../../data/RepoContext";
import type { NewPlaceFacts, PlaceFactsPatch } from "../../data/repo";
import { useOnline } from "../../lib/useOnline";
import { geocoder, type PlaceSuggestion } from "../../providers";
import { useLibraryStore } from "../../state/library";
import { paneCovered, usePaneStore } from "../../state/pane";
import { useSelectionStore } from "../../state/projection";
import { useUiStore } from "../../state/ui";
import { useLibraryFacets } from "../library/facets";
import { RatingStars } from "../library/Stars";
import { OwnTag } from "../library/TagChip";
import { AddToList } from "../place/AddToList";
import { enrichPlace } from "../place/enrichment";
import { PlaceFacts } from "../place/PlaceFacts";
import { findLinkedFacts, locateLinked } from "./linkedPlace";
import { expandShortLink } from "./resolveLink";

type Pending =
  | { mode: "notice"; text: string }
  | { mode: "lookup"; ref: OsmRef }
  | { mode: "lookup-error"; ref: OsmRef; message: string }
  | { mode: "expand"; url: string }
  | { mode: "expand-error"; url: string }
  | { mode: "resolve"; suggestion: PlaceSuggestion }
  | { mode: "resolve-error"; suggestion: PlaceSuggestion }
  | { mode: "locate"; link: LinkedPlace }
  | { mode: "locate-error"; link: LinkedPlace }
  | {
      mode: "confirm";
      facts: Omit<NewPlaceFacts, "name">;
      suggestedName?: string;
      /** The position is a guess, by address or by hand: the map moves the pin. */
      guess?: "address" | "manual";
      /** Picked from the results, which are one press back. */
      fromResults?: boolean;
    };

/** A pasted link that names its place but not its position. */
interface LinkedPlace {
  name: string;
  address?: string;
  source: Pick<NewPlaceFacts, "origin" | "googleUrl" | "appleUrl" | "amapUrl">;
}

/** The facts a found place carries into the library, beyond name and position. */
const FACT_KEYS = [
  "address",
  "imageUrl",
  "website",
  "phone",
  "openingHours",
  "cuisine",
  "wheelchair",
] as const;
type FoundFacts = Pick<NewPlaceFacts, (typeof FACT_KEYS)[number]>;

/** The first source that has a fact wins. */
function foundFacts(...sources: (FoundFacts | null | undefined)[]): FoundFacts {
  const facts: FoundFacts = {};
  for (const key of FACT_KEYS) {
    const value = sources.find((source) => source?.[key])?.[key];
    if (value) facts[key] = value;
  }
  return facts;
}

/** "0.4 km", "12 km": a decimal only where it tells neighbours apart. */
function distanceLabel(km: number | undefined): string | undefined {
  if (km === undefined) return undefined;
  return `${km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString("en")} km`;
}

/** The saved place these facts would duplicate; `sure` when an id says so, not just name and spot. */
function alreadySaved(
  facts: NewPlaceFacts,
  places: readonly Place[],
): { place: Place; sure: boolean } | undefined {
  const google = facts.googleUrl && googleFeatureId(facts.googleUrl);
  const amap = facts.amapUrl && amapPoiId(facts.amapUrl);
  const osm = facts.osmRef && osmRefKey(facts.osmRef);
  const same = places.find(
    (p) =>
      (google && p.googleUrl && googleFeatureId(p.googleUrl) === google) ||
      (amap && p.amapUrl && amapPoiId(p.amapUrl) === amap) ||
      (osm && p.osmRef && osmRefKey(p.osmRef) === osm),
  );
  if (same) return { place: same, sure: true };
  const near = nameProximityCandidate(facts, places);
  return near && { place: near, sure: false };
}

const osmElementKey = (ref: OsmRef) => ["osm-element", osmRefKey(ref)];

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export interface AddPlaceFieldProps {
  /** Bias search toward a point; defaults to where the map is looking. */
  bias?: { lat: number; lng: number };
  /** "Show all matches": the shell navigates home, where the filter lives. */
  onShowAll?: () => void;
}

/** Library matches offered in the dropdown before "show all". */
const LIBRARY_LIMIT = 5;

/** Floats below the whole top bar, not just the field, so it is wide enough to read on a phone. */
const PANEL =
  "absolute top-full right-2 left-2 z-30 mt-1 rounded-crisp border border-hairline bg-panel shadow-lift";

const SAVE =
  "rounded-pill border border-ink bg-ink px-3.5 py-1.5 text-sm font-medium text-paper disabled:opacity-40";
const SAVE_AS =
  "rounded-pill border border-hairline px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover disabled:opacity-40";

type Option =
  | { kind: "library"; facets: PlaceFacets }
  | { kind: "all"; count: number }
  | { kind: "geo"; suggestion: PlaceSuggestion };

export function AddPlaceField({ bias: biasProp, onShowAll }: AddPlaceFieldProps) {
  const repo = useRepo();
  const queryClient = useQueryClient();
  const lists = useLists();
  // Select AND fly in one call (spec/src/map-view.md §Selection is bidirectional).
  const focusPlace = useSelectionStore((s) => s.focusPlace);
  const clearSelection = useSelectionStore((s) => s.clearSelection);
  const requestFlyTo = useUiStore((s) => s.requestFlyTo);
  const setPreviewPin = useUiStore((s) => s.setPreviewPin);
  useEffect(() => () => setPreviewPin(null), [setPreviewPin]);

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [pending, setPending] = useState<Pending>();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const debouncedQuery = useDebounced(query.trim(), 250);
  const listboxId = useId();
  const fieldRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** The list choices open below their field: bring the field to the top of a phone's short card. */
  const revealListChoices = () => {
    requestAnimationFrame(() => {
      const card = cardRef.current;
      const field = listRef.current;
      if (card && field) {
        card.scrollTop += field.getBoundingClientRect().top - card.getBoundingClientRect().top;
      }
    });
  };
  /** Counts paste/pick fetches so a late answer never lands on a newer state. */
  const asyncRun = useRef(0);

  // The results are a transient dropdown: pressing anywhere outside the field
  // (the map, a list, the gear, the home link) or moving focus elsewhere puts
  // them away. The typed text stays, so focusing the field brings them back.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && fieldRef.current?.contains(e.target)) return;
      setOpen(false);
      setActiveIndex(-1);
    };
    // Only a focus move to a known element outside closes here: a press that
    // leaves focus nowhere (Safari does not focus buttons) is the pointer
    // handler's to judge, so a click on an option still lands.
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget;
      if (next instanceof Node && !fieldRef.current?.contains(next)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    };
    const field = fieldRef.current;
    document.addEventListener("pointerdown", onPointerDown, true);
    field?.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      field?.removeEventListener("focusout", onFocusOut);
    };
  }, [open]);
  // The geocoder leans toward what the canvas shows, and the rows' distances
  // count from there. Coarsened to the ~1 km grid the stored camera uses, so a
  // located position is never sent precisely.
  const mapCenter = useUiStore((s) => s.mapCenter);
  const bias =
    biasProp ??
    (mapCenter
      ? { lat: Math.round(mapCenter.lat * 100) / 100, lng: Math.round(mapCenter.lng * 100) / 100 }
      : undefined);
  const patchFilter = useLibraryStore((s) => s.patchFilter);
  const library = useLibraryFacets();

  const online = useOnline();
  const searchQuery = useQuery({
    queryKey: ["geocode", debouncedQuery, bias?.lat, bias?.lng],
    queryFn: () => geocoder.suggest(debouncedQuery, bias),
    // Moving the map while the results are put away costs no search.
    enabled: online && open && debouncedQuery.length >= 2,
    placeholderData: (prev) => prev,
  });
  const results: PlaceSuggestion[] =
    online && debouncedQuery.length >= 2 ? (searchQuery.data ?? []) : [];

  // The library answers instantly and comes first: what you saved outranks
  // anything the wider map knows.
  const typed = query.trim();
  const libraryMatches =
    typed.length >= 2 ? (library ?? []).filter((f) => matchesFilter(f, { text: typed })) : [];
  const savedOsm = new Set(
    (library ?? []).flatMap((f) =>
      f.place.osmRef ? [`${f.place.osmRef.type}/${f.place.osmRef.id}`] : [],
    ),
  );
  // A geocoder hit that is already saved is not offered as "new"; identical
  // name + location + distance repeats collapse to one row, while branches of
  // one restaurant in one city stay apart.
  const seenGeo = new Set<string>();
  const freshResults = results.filter((c) => {
    if (c.osmRef && savedOsm.has(`${c.osmRef.type}/${c.osmRef.id}`)) return false;
    const key = `${c.name}|${c.where ?? ""}|${distanceLabel(c.distanceKm) ?? ""}`;
    if (seenGeo.has(key)) return false;
    seenGeo.add(key);
    return true;
  });
  const options: Option[] = [
    ...libraryMatches
      .slice(0, LIBRARY_LIMIT)
      .map((facets) => ({ kind: "library", facets }) as const),
    ...(libraryMatches.length > 0 && onShowAll
      ? [{ kind: "all", count: libraryMatches.length } as const]
      : []),
    ...freshResults.map((suggestion) => ({ kind: "geo", suggestion }) as const),
  ];

  const showAll = () => {
    patchFilter({ text: typed });
    setOpen(false);
    setActiveIndex(-1);
    setQuery("");
    onShowAll?.();
  };

  const pickOption = (option: Option) => {
    if (option.kind === "library") {
      setOpen(false);
      setActiveIndex(-1);
      setQuery("");
      focusPlace(option.facets.place.id);
    } else if (option.kind === "all") {
      showAll();
    } else {
      void pickSuggestion(option.suggestion);
    }
  };

  const confirmFacts = (
    facts: Omit<NewPlaceFacts, "name">,
    suggestedName?: string,
    how: { guess?: "address" | "manual"; fromResults?: boolean } = {},
  ) => {
    setPending({ mode: "confirm", facts, ...(suggestedName ? { suggestedName } : {}), ...how });
    setName(suggestedName ?? "");
    // Show where it is: mark it, bring it to the middle of the map, and on a
    // phone lower a sheet that hides the map.
    clearSelection();
    setPreviewPin({
      name: suggestedName ?? "",
      lat: facts.lat,
      lng: facts.lng,
      ...(how.guess ? { movable: true } : {}),
    });
    // By hand the user is still looking for the spot: stay wide enough to find it.
    requestFlyTo({ lat: facts.lat, lng: facts.lng, zoom: how.guess === "manual" ? 14 : 16 });
    const pane = usePaneStore.getState();
    if (paneCovered(pane)) pane.collapse();
  };

  /** Not on any map we can search: the user names it and taps where it is. */
  const addByHand = (
    suggestedName: string,
    known: Partial<Omit<NewPlaceFacts, "name">> = {},
    fromResults = false,
  ) => {
    asyncRun.current++;
    setOpen(false);
    setActiveIndex(-1);
    const centre = useUiStore.getState().mapCenter ?? bias ?? { lat: 0, lng: 0 };
    confirmFacts({ origin: "manual", ...known, lat: centre.lat, lng: centre.lng }, suggestedName, {
      guess: "manual",
      fromResults,
    });
  };

  /**
   * The phone apps' share links carry a name and an address but no position:
   * find the place by both, settle for its address, and failing that let the
   * user point at it.
   */
  const locateLink = async (link: LinkedPlace) => {
    const { name, address, source } = link;
    if (!address) {
      // A bare name is a search like any other.
      setPending(undefined);
      setQuery(name);
      setOpen(true);
      return;
    }
    const run = ++asyncRun.current;
    setPending({ mode: "locate", link });
    let found: Awaited<ReturnType<typeof locateLinked>>;
    try {
      found = await locateLinked(geocoder, { name, address });
    } catch {
      if (run === asyncRun.current) setPending({ mode: "locate-error", link });
      return;
    }
    if (run !== asyncRun.current) return;
    if (!found) {
      addByHand(name, { ...source, address });
      return;
    }
    const { candidate, exact } = found;
    confirmFacts(
      {
        lat: candidate.lat,
        lng: candidate.lng,
        address,
        ...(exact ? foundFacts(candidate) : {}),
        ...source,
        ...(exact && candidate.osmRef ? { osmRef: candidate.osmRef } : {}),
      },
      name,
      exact ? {} : { guess: "address" },
    );
  };

  /** The one paste-time network call: exact facts for a pasted OSM element. */
  const lookupOsm = async (ref: OsmRef) => {
    setPending({ mode: "lookup", ref });
    try {
      const candidate = await geocoder.lookup(ref);
      if (!candidate) throw new Error("no such element");
      queryClient.setQueryData(osmElementKey(ref), candidate);
      confirmFacts(
        {
          lat: candidate.lat,
          lng: candidate.lng,
          ...foundFacts(candidate),
          origin: "osm",
          osmRef: ref,
        },
        candidate.name,
      );
    } catch {
      setPending({
        mode: "lookup-error",
        ref,
        message: "Could not reach OpenStreetMap to look this up. Try again when you are online.",
      });
    }
  };

  /**
   * A short link reveals nothing until its redirect is followed: the share
   * service does that and the full URL it returns goes through the same local
   * parsing as a pasted one. A stale answer (the user moved on) is dropped.
   */
  const expandLink = async (url: string) => {
    const run = ++asyncRun.current;
    setPending({ mode: "expand", url });
    let expanded: string | undefined;
    try {
      expanded = await expandShortLink(url);
    } catch {
      expanded = undefined;
    }
    if (run !== asyncRun.current) return;
    const parsed = expanded ? parsePastedLink(expanded) : undefined;
    if (parsed?.kind !== "google" && parsed?.kind !== "amap") {
      setPending({ mode: "expand-error", url });
      return;
    }
    takeLink(expanded as string);
  };

  /** Returns true when the input was taken as a map link. */
  const takeLink = (raw: string): boolean => {
    const parsed = parsePastedLink(raw);
    if (!parsed) {
      if (!/^https?:\/\/\S+$/i.test(raw.trim())) return false;
      setPending({
        mode: "notice",
        text: "This is not a map link Psst can read. Search for the place by its name instead.",
      });
      return true;
    }
    if (parsed.kind === "short-link") {
      void expandLink(parsed.url);
      return true;
    }
    if (parsed.kind === "osm") {
      void lookupOsm(parsed.ref);
      return true;
    }
    if (parsed.lat === undefined || parsed.lng === undefined) {
      if (parsed.name) {
        void locateLink({
          name: parsed.name,
          ...(parsed.address ? { address: parsed.address } : {}),
          source:
            parsed.kind === "google"
              ? { origin: "google-link", googleUrl: parsed.url }
              : parsed.kind === "apple"
                ? { origin: "apple-link", appleUrl: parsed.url }
                : { origin: "amap-link", amapUrl: parsed.url },
        });
        return true;
      }
      setPending({
        mode: "notice",
        text:
          "This link does not carry a location. Open it in the map app, make sure a specific " +
          "place is selected, then copy the URL again.",
      });
      return true;
    }
    if (parsed.kind === "apple") {
      confirmFacts(
        {
          lat: parsed.lat,
          lng: parsed.lng,
          ...(parsed.address ? { address: parsed.address } : {}),
          origin: "apple-link",
          appleUrl: parsed.url,
        },
        parsed.name,
      );
      return true;
    }
    if (parsed.kind === "amap") {
      confirmFacts(
        {
          lat: parsed.lat,
          lng: parsed.lng,
          ...(parsed.address ? { address: parsed.address } : {}),
          origin: "amap-link",
          amapUrl: parsed.url,
        },
        parsed.name,
      );
      return true;
    }
    confirmFacts(
      {
        lat: parsed.lat,
        lng: parsed.lng,
        origin: "google-link",
        googleUrl: parsed.url,
      },
      parsed.name,
    );
    return true;
  };

  /**
   * A suggestion is only a name and a rough "where": the pick fetches the full
   * record — its position and address — before the confirm card can open. A
   * stale answer (the user moved on) is dropped.
   */
  const pickSuggestion = async (suggestion: PlaceSuggestion) => {
    const run = ++asyncRun.current;
    setOpen(false);
    setActiveIndex(-1);
    setPending({ mode: "resolve", suggestion });
    let candidate: GeocoderCandidate | undefined;
    try {
      candidate = await geocoder.resolve(suggestion.id);
    } catch {
      candidate = undefined;
    }
    if (run !== asyncRun.current) return;
    if (!candidate) {
      setPending({ mode: "resolve-error", suggestion });
      return;
    }
    // A result sourced from OSM records its osmRef; any other source carries
    // none (spec/src/data-model.md §Normative rules).
    confirmFacts(
      {
        lat: candidate.lat,
        lng: candidate.lng,
        ...foundFacts(candidate),
        origin: "search",
        ...(candidate.osmRef ? { osmRef: candidate.osmRef } : {}),
      },
      candidate.name,
      { fromResults: true },
    );
  };

  // A pasted link knows a name and a spot, nothing more: the same place in the
  // geocoder adds the address, hours and contacts a picked result has.
  const confirmFactsBase = pending?.mode === "confirm" ? pending.facts : undefined;
  const linkedName = pending?.mode === "confirm" ? pending.suggestedName : undefined;
  const fromLink =
    linkedName !== undefined &&
    pending?.mode === "confirm" &&
    !pending.guess &&
    !pending.facts.osmRef &&
    pending.facts.origin.endsWith("-link");
  const linkedQuery = {
    queryKey: ["linked-facts", linkedName, confirmFactsBase?.lat, confirmFactsBase?.lng],
    queryFn: async () =>
      (confirmFactsBase &&
        linkedName &&
        (await findLinkedFacts(geocoder, { name: linkedName, ...confirmFactsBase }))) ||
      null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  };
  const linked = useQuery({ ...linkedQuery, enabled: online && fromLink });

  // The element's own tags add the cuisine and photo search does not carry.
  // Best effort: the card is complete enough to save without them.
  const confirmRef = confirmFactsBase?.osmRef ?? (fromLink ? linked.data?.osmRef : undefined);
  const elementQuery = useQuery({
    queryKey: confirmRef ? osmElementKey(confirmRef) : ["osm-element"],
    queryFn: async () => (confirmRef && (await geocoder.lookup(confirmRef))) ?? null,
    enabled: online && confirmRef !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const previewPin = useUiStore((s) => s.previewPin);
  const guess = pending?.mode === "confirm" ? pending.guess : undefined;
  const confirmed = confirmFactsBase
    ? {
        ...confirmFactsBase,
        ...foundFacts(confirmFactsBase, fromLink ? linked.data : undefined, elementQuery.data),
        ...(confirmRef ? { osmRef: confirmRef } : {}),
        // The pin is where the user last put it.
        ...(guess && previewPin ? { lat: previewPin.lat, lng: previewPin.lng } : {}),
      }
    : undefined;
  const existing = confirmed
    ? alreadySaved(
        { ...confirmed, name: name.trim() },
        (library ?? []).map((f) => f.place),
      )
    : undefined;

  /** Post-add enrichment reads the element the card already fetched. */
  const enrich = (place: Place) =>
    enrichPlace(
      repo,
      {
        lookup: async (ref) =>
          (await queryClient.fetchQuery({
            queryKey: osmElementKey(ref),
            queryFn: async () => (await geocoder.lookup(ref)) ?? null,
            staleTime: Number.POSITIVE_INFINITY,
            retry: false,
          })) ?? undefined,
      },
      place,
    );

  const reset = () => {
    asyncRun.current++;
    setPreviewPin(null);
    setPending(undefined);
    setQuery("");
    setName("");
    setOpen(false);
    setActiveIndex(-1);
  };

  /** Put the card away and show the results it was picked from. */
  const backToResults = () => {
    asyncRun.current++;
    setPreviewPin(null);
    setPending(undefined);
    setOpen(true);
  };

  /** Saved before the geocoder answered: what it finds still lands on the place. */
  const fillFromLink = async (place: Place) => {
    try {
      const facts = await queryClient.fetchQuery(linkedQuery);
      if (!facts) return;
      const patch: PlaceFactsPatch = {};
      for (const [key, value] of Object.entries(foundFacts(facts))) {
        if (place[key as keyof FoundFacts] === undefined) patch[key as keyof FoundFacts] = value;
      }
      if (Object.keys(patch).length > 0) await repo.updatePlaceFacts(place.id, patch);
    } catch {
      // Best effort, like all enrichment.
    }
  };
  const fillIn = (place: Place) => {
    if (fromLink && !linked.data) void fillFromLink(place);
    void enrich(place);
  };

  /** Save to the library on no list — the one-press path. */
  const saveWithoutList = async (
    facts: NewPlaceFacts,
    opts: { status?: PlaceStatus; forceNew?: boolean } = {},
  ) => {
    setSaving(true);
    try {
      const result = await repo.savePlace(facts, opts.forceNew ? { forceNew: true } : undefined);
      // Already in the library (exactly, or by name and position): open that
      // place rather than minting a second copy.
      const place = result.status === "name-proximity-conflict" ? result.existing : result.place;
      if (result.status === "saved") {
        if (opts.status) await repo.updatePlacePersonal(place.id, { status: opts.status });
        fillIn(place);
      }
      reset();
      focusPlace(place.id);
    } finally {
      setSaving(false);
    }
  };

  const takeText = (next: string) => {
    // A URL is never a geocoder query: hand it to the link flow instead.
    asyncRun.current++;
    if (takeLink(next)) {
      // A link that only names its place has put the name in the field.
      const parsed = parsePastedLink(next);
      const searchesByName =
        parsed !== undefined &&
        "name" in parsed &&
        parsed.name !== undefined &&
        parsed.lat === undefined &&
        parsed.address === undefined;
      if (searchesByName) return;
      setQuery("");
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    // Typing again means looking for something else: the card makes way.
    if (pending) {
      setPending(undefined);
      setPreviewPin(null);
    }
    setQuery(next);
    setOpen(true);
    setActiveIndex(-1);
  };

  // A phone has no paste key: one press reads the link copied in the map app.
  const phone = usePaneStore((state) => state.mode === "mobile");
  const canPaste = phone && typeof navigator.clipboard?.readText === "function";
  const pasteCopied = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) takeText(text);
    } catch {
      // Declined: the field is still there to paste into.
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open || options.length === 0) {
      if (e.key === "Escape") setOpen(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      const option = options[activeIndex];
      if (option) pickOption(option);
    } else if (e.key === "Enter" && libraryMatches.length > 0 && onShowAll) {
      // Enter with nothing highlighted: show every match on the map.
      e.preventDefault();
      showAll();
    } else if (e.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div ref={fieldRef} className="w-full" data-testid="add-place-field">
      <input
        type="search"
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-label="Add a place"
        placeholder={phone ? "Search or paste" : "Search or paste a link"}
        value={query}
        onChange={(e) => takeText(e.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="w-full rounded-pill border border-hairline bg-paper px-3 py-1.5 text-sm text-ink focus:border-ink focus:outline-none"
      />

      {open && typed === "" && pending === undefined && canPaste ? (
        <div className={PANEL}>
          <button
            type="button"
            onClick={() => void pasteCopied()}
            className="block w-full px-3 py-3 text-left text-sm font-medium text-ink"
            data-testid="paste-link"
          >
            Paste a copied link
            <span className="block text-xs font-normal text-ink/60">
              From Google Maps, Apple Maps or Amap
            </span>
          </button>
        </div>
      ) : null}

      {open && typed.length >= 2 && pending === undefined ? (
        <div className={`${PANEL} max-h-[70vh] overflow-y-auto`} data-testid="search-panel">
          {options.length > 0 ? (
            <ul
              id={listboxId}
              // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: ul[role=listbox] with option children is the standard ARIA combobox pattern
              role="listbox"
              aria-label="Search results"
            >
              {options.map((option, index) => {
                const first = index === 0 || options[index - 1]?.kind !== option.kind;
                const heading =
                  option.kind === "library" && first
                    ? "Your places"
                    : option.kind === "geo" && first
                      ? "Add a new place"
                      : undefined;
                const active = index === activeIndex ? "bg-hover" : "";
                return (
                  <li
                    key={
                      option.kind === "library"
                        ? `lib-${option.facets.place.id}`
                        : option.kind === "all"
                          ? "all"
                          : `geo-${option.suggestion.id}`
                    }
                    role="presentation"
                  >
                    {heading ? (
                      <p
                        className="label-mono border-t border-hairline px-3 pt-2 pb-0.5 text-ink/60 first:border-t-0"
                        data-testid={`search-section-${option.kind}`}
                      >
                        {heading}
                        {option.kind === "geo" &&
                        freshResults.some((c) => c.distanceKm !== undefined) ? (
                          <span className="float-right">From map centre</span>
                        ) : null}
                      </p>
                    ) : null}
                    {option.kind === "library" ? (
                      <button
                        type="button"
                        role="option"
                        aria-selected={index === activeIndex}
                        onClick={() => pickOption(option)}
                        onMouseEnter={() => setActiveIndex(index)}
                        className={`block w-full px-3 py-2 text-left text-sm ${active}`}
                        data-testid="search-library-option"
                      >
                        <span className="flex items-baseline gap-2">
                          <span className="font-medium text-ink">{option.facets.place.name}</span>
                          <RatingStars stars={option.facets.place.stars} />
                        </span>
                        <span className="block truncate text-xs text-ink/60">
                          {[placeKindLine(option.facets.place), option.facets.place.address]
                            .filter(Boolean)
                            .join(" — ")}
                        </span>
                        {(option.facets.place.tags?.length ?? 0) > 0 ? (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {(option.facets.place.tags ?? []).slice(0, 4).map((tag) => (
                              <OwnTag key={tag} tag={tag} />
                            ))}
                          </span>
                        ) : null}
                      </button>
                    ) : option.kind === "all" ? (
                      <button
                        type="button"
                        role="option"
                        aria-selected={index === activeIndex}
                        onClick={() => pickOption(option)}
                        onMouseEnter={() => setActiveIndex(index)}
                        className={`block w-full px-3 py-2 text-left text-sm font-medium text-ink underline ${active}`}
                        data-testid="search-show-all"
                      >
                        Show all {option.count} on the map
                      </button>
                    ) : (
                      <button
                        type="button"
                        role="option"
                        aria-selected={index === activeIndex}
                        onClick={() => pickOption(option)}
                        onMouseEnter={() => setActiveIndex(index)}
                        className={`block w-full px-3 py-2 text-left text-sm ${active}`}
                      >
                        <span className="flex items-baseline justify-between gap-3">
                          <span className="font-medium text-ink">{option.suggestion.name}</span>
                          {option.suggestion.distanceKm !== undefined ? (
                            <span
                              className="shrink-0 text-xs text-ink/60"
                              data-testid="suggestion-distance"
                            >
                              {distanceLabel(option.suggestion.distanceKm)}
                            </span>
                          ) : null}
                        </span>
                        {option.suggestion.where ? (
                          <span className="block text-xs text-ink/60">
                            {option.suggestion.where}
                          </span>
                        ) : null}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {debouncedQuery.length >= 2 &&
          (searchQuery.isPending || searchQuery.isError || freshResults.length === 0) ? (
            <output
              className={`block px-3 py-2 text-sm ${options.length > 0 ? "border-t border-hairline" : ""}`}
              data-testid="search-status"
            >
              {!online ? (
                <span className="text-ink/60">
                  {libraryMatches.length
                    ? "Searching saved places only."
                    : "No saved places match."}{" "}
                  Reconnect to search the wider map.
                </span>
              ) : searchQuery.isPending ? (
                <span className="text-ink/60">Searching…</span>
              ) : searchQuery.isError ? (
                <span className="text-ink">Search is unavailable right now.</span>
              ) : (
                <span className="text-ink/60">
                  {libraryMatches.length > 0 ? "No other places found." : "No places found."}
                </span>
              )}
            </output>
          ) : null}
          {!online || (debouncedQuery === typed && !searchQuery.isFetching) ? (
            <button
              type="button"
              onClick={() => addByHand(typed, {}, true)}
              className="block w-full border-t border-hairline px-3 py-2.5 text-left text-sm font-medium text-ink hover:bg-hover"
              data-testid="add-by-hand"
            >
              Add “{typed}” yourself
              <span className="block text-xs font-normal text-ink/60">
                Not listed? Mark the spot on the map.
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Every pending state floats as one panel below the field: the header
          row must never grow. Solid raised surfaces (bg-panel) so the panel
          reads over whatever the notebook is showing. */}
      {pending?.mode === "notice" ? (
        <output className={`${PANEL} block p-2 text-xs text-ink`} data-testid="link-notice">
          {pending.text}
          <button
            type="button"
            onClick={reset}
            className="ml-2 font-medium underline"
            data-testid="link-notice-dismiss"
          >
            OK
          </button>
        </output>
      ) : null}

      {pending?.mode === "lookup" ? (
        <output
          className={`${PANEL} block p-2 text-xs text-ink/60`}
          data-testid="osm-lookup-pending"
        >
          Looking this up on OpenStreetMap…
        </output>
      ) : null}

      {pending?.mode === "lookup-error" ? (
        <output className={`${PANEL} block p-2 text-xs text-ink`} data-testid="osm-lookup-error">
          {pending.message}
          <span className="ml-2 inline-flex gap-2">
            <button
              type="button"
              onClick={() => void lookupOsm(pending.ref)}
              className="font-medium underline"
              data-testid="osm-lookup-retry"
            >
              Retry
            </button>
            <button type="button" onClick={reset} className="underline">
              Cancel
            </button>
          </span>
        </output>
      ) : null}

      {pending?.mode === "expand" ? (
        <output
          className={`${PANEL} block p-2 text-xs text-ink/60`}
          data-testid="link-expand-pending"
        >
          Opening this share link…
        </output>
      ) : null}

      {pending?.mode === "expand-error" ? (
        <output className={`${PANEL} block p-2 text-xs text-ink`} data-testid="link-expand-error">
          Could not open this share link. Try again when you are online, or open it in
          {pending.url.includes("amap.com") ? " Amap " : " Google Maps "}
          and paste the full address-bar URL instead.
          <span className="ml-2 inline-flex gap-2">
            <button
              type="button"
              onClick={() => void expandLink(pending.url)}
              className="font-medium underline"
              data-testid="link-expand-retry"
            >
              Retry
            </button>
            <button type="button" onClick={reset} className="underline">
              Cancel
            </button>
          </span>
        </output>
      ) : null}

      {pending?.mode === "locate" ? (
        <output className={`${PANEL} block p-3 text-sm text-ink/60`} data-testid="link-locating">
          Finding {pending.link.name}…
        </output>
      ) : null}

      {pending?.mode === "locate-error" ? (
        <output className={`${PANEL} block p-2 text-xs text-ink`} data-testid="link-locate-error">
          Could not look up {pending.link.name}. Try again when you are online.
          <span className="ml-2 inline-flex gap-2">
            <button
              type="button"
              onClick={() => void locateLink(pending.link)}
              className="font-medium underline"
            >
              Retry
            </button>
            <button type="button" onClick={reset} className="underline">
              Cancel
            </button>
          </span>
        </output>
      ) : null}

      {pending?.mode === "resolve" ? (
        <output
          className={`${PANEL} block p-2 text-xs text-ink/60`}
          data-testid="place-resolve-pending"
        >
          Finding {pending.suggestion.name}…
        </output>
      ) : null}

      {pending?.mode === "resolve-error" ? (
        <output className={`${PANEL} block p-2 text-xs text-ink`} data-testid="place-resolve-error">
          Could not load {pending.suggestion.name}. Try again when you are online.
          <span className="ml-2 inline-flex gap-2">
            <button
              type="button"
              onClick={() => void pickSuggestion(pending.suggestion)}
              className="font-medium underline"
              data-testid="place-resolve-retry"
            >
              Retry
            </button>
            <button type="button" onClick={reset} className="underline">
              Cancel
            </button>
          </span>
        </output>
      ) : null}

      {pending?.mode === "confirm" && confirmed ? (
        // On a phone the card has the half sheet below the top bar to fit in, and scrolls there.
        <div
          className={`${PANEL} p-3 max-md:max-h-[calc(50dvh-5.5rem)] max-md:overflow-y-auto`}
          data-testid="add-place-confirm"
          ref={cardRef}
        >
          <div className="-mt-1 flex items-center justify-between gap-2">
            {pending.fromResults && typed !== "" ? (
              <button
                type="button"
                onClick={backToResults}
                className="py-1 text-xs font-medium text-ink underline"
                data-testid="back-to-results"
              >
                ‹ Back to results
              </button>
            ) : (
              <span className="py-1 text-xs font-medium text-ink/60">
                {existing ? "Saved place" : "New place"}
              </span>
            )}
            <button
              type="button"
              onClick={reset}
              aria-label="Cancel"
              className="-mr-1 flex size-8 items-center justify-center rounded-pill text-ink/60 hover:bg-hover"
            >
              ✕
            </button>
          </div>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Name"
            placeholder="Name this place"
            className="w-full rounded-pill border border-hairline bg-paper px-3 py-1.5 text-sm font-medium text-ink"
            data-testid="confirm-name"
          />
          {confirmed.cuisine ? (
            <p className="mt-1 text-xs text-ink/70" data-testid="confirm-kind">
              {placeKindLine(confirmed)}
            </p>
          ) : null}
          {confirmed.address ? (
            <p className="mt-1 text-xs text-ink/80" data-testid="confirm-where">
              {confirmed.address}
            </p>
          ) : null}
          {guess ? (
            <p className="mt-1 text-xs font-medium text-ink" data-testid="confirm-guess">
              {guess === "address"
                ? "Placed by its address. Tap the map to move the pin."
                : "Tap the right spot on the map to move the pin."}
            </p>
          ) : null}
          {/* Saving comes before the facts: on a phone it must never need a scroll. */}
          {name.trim() === "" ? (
            <p className="mt-1 text-xs text-ink/60">Give the place a name to add it.</p>
          ) : (
            <>
              {existing ? (
                <p className="mt-2 text-xs text-ink" data-testid="confirm-existing">
                  {existing.sure
                    ? "Already in your places."
                    : `You already saved a “${existing.place.name}” here.`}
                </p>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveWithoutList({ ...confirmed, name: name.trim() })}
                  className={SAVE}
                  data-testid="save-place"
                >
                  {existing ? "Open it" : "Save place"}
                </button>
                {existing ? (
                  existing.sure ? null : (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void saveWithoutList(
                          { ...confirmed, name: name.trim() },
                          { forceNew: true },
                        )
                      }
                      className={SAVE_AS}
                      data-testid="save-as-new"
                    >
                      Save as another place
                    </button>
                  )
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={saving}
                      aria-label="Save as want to go"
                      onClick={() =>
                        void saveWithoutList(
                          { ...confirmed, name: name.trim() },
                          { status: "want" },
                        )
                      }
                      className={SAVE_AS}
                      data-testid="save-want"
                    >
                      Want to go
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      aria-label="Save as been"
                      onClick={() =>
                        void saveWithoutList(
                          { ...confirmed, name: name.trim() },
                          { status: "been" },
                        )
                      }
                      className={SAVE_AS}
                      data-testid="save-been"
                    >
                      Been
                    </button>
                  </>
                )}
              </div>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: only watches its own field's events bubble, to scroll */}
              <div ref={listRef} onFocus={revealListChoices} onInput={revealListChoices}>
                <AddToList
                  source={{ kind: "new", facts: { ...confirmed, name: name.trim() } }}
                  lists={lists}
                  idPrefix="field"
                  onAdded={(place) => {
                    // Post-add enrichment (spec/src/data-model.md §Normative
                    // rules): one shared best-effort pass fills missing facts
                    // from the element's tags and its Wikipedia article. It
                    // skips pins without an osmRef and never blocks the add.
                    fillIn(place);
                    reset();
                    focusPlace(place.id);
                  }}
                />
              </div>
            </>
          )}
          <PlaceFacts
            website={confirmed.website}
            phone={confirmed.phone}
            openingHours={confirmed.openingHours}
            wheelchair={confirmed.wheelchair}
          />
          <p className="mt-1 font-mono text-[11px] text-ink/60">
            at {confirmed.lat.toFixed(5)}, {confirmed.lng.toFixed(5)}
          </p>
        </div>
      ) : null}
    </div>
  );
}
