/**
 * URL shapes taken from what the three map apps actually put on the clipboard.
 */

import { describe, expect, it } from "vitest";
import { distanceMeters } from "./geo";
import {
  amapLink,
  amapPoiId,
  appleLink,
  googleFeatureId,
  googleLink,
  osmLink,
  parsePastedLink,
} from "./links";

describe("parsePastedLink — Google Maps", () => {
  it("prefers the pin's own coordinates (!3d/!4d) over the camera centre (@)", () => {
    // `@` is wherever the map was; `!3d!4d` is the place itself. They differ.
    const link = parsePastedLink(
      "https://www.google.com/maps/place/Cervejaria+Ramiro/@38.7208,-9.1350,17z/data=!4m6!3m5!1s0x1f9a2b:0xdeadbeef!8m2!3d38.7207!4d-9.1352",
    );
    expect(link).toEqual({
      kind: "google",
      lat: 38.7207,
      lng: -9.1352,
      name: "Cervejaria Ramiro",
      featureId: "0x1f9a2b:0xdeadbeef",
      url: "https://www.google.com/maps/place/Cervejaria+Ramiro/@38.7208,-9.1350,17z/data=!4m6!3m5!1s0x1f9a2b:0xdeadbeef!8m2!3d38.7207!4d-9.1352",
    });
  });

  it("falls back to the camera centre when the URL carries nothing better", () => {
    const link = parsePastedLink("https://www.google.com/maps/@51.5074,-0.1278,14z");
    expect(link?.kind).toBe("google");
    if (link?.kind !== "google") return;
    expect(link.lat).toBe(51.5074);
    expect(link.lng).toBe(-0.1278);
    expect(link.name).toBeUndefined();
  });

  it("reads a dropped pin, a q= pin, and a cid listing", () => {
    const pin = parsePastedLink("https://www.google.com/maps/search/38.72,-9.14");
    expect(pin?.kind === "google" && pin.lat).toBe(38.72);
    expect(pin?.kind === "google" && pin.lng).toBe(-9.14);

    const q = parsePastedLink("https://maps.google.com/?q=38.7,-9.1");
    expect(q?.kind === "google" && q.lat).toBe(38.7);

    const cid = parsePastedLink("https://maps.google.com/?cid=123456");
    expect(cid?.kind === "google" && cid.featureId).toBe("cid:123456");
  });

  it("does not mistake a coordinate pair in the name slot for a name", () => {
    const link = parsePastedLink("https://www.google.com/maps/place/38.72,-9.14/@38.72,-9.14,17z");
    expect(link?.kind === "google" && link.name).toBeUndefined();
  });

  it("refuses coordinates outside the world", () => {
    const link = parsePastedLink("https://www.google.com/maps/search/91.0,-9.1");
    expect(link?.kind).toBe("google");
    if (link?.kind !== "google") return;
    expect(link.lat).toBeUndefined();
  });

  it("flags a share-sheet short link instead of failing silently", () => {
    // A short link carries nothing until the share service follows it.
    expect(parsePastedLink("https://maps.app.goo.gl/aBcDeFgHiJk")).toEqual({
      kind: "short-link",
      url: "https://maps.app.goo.gl/aBcDeFgHiJk",
    });
    expect(parsePastedLink(" https://goo.gl/maps/aBcDeFg ")).toEqual({
      kind: "short-link",
      url: "https://goo.gl/maps/aBcDeFg",
    });
  });

  it("only counts https Google hosts as Google links", () => {
    expect(parsePastedLink("http://www.google.com/maps/@51.5,-0.12,14z")).toBeUndefined();
    expect(parsePastedLink("http://maps.app.goo.gl/aBcDeFgHiJk")).toBeUndefined();
  });
});

describe("parsePastedLink — OpenStreetMap", () => {
  it("reads a typed element, which is the case worth having", () => {
    expect(parsePastedLink("https://www.openstreetmap.org/node/240109189")).toEqual({
      kind: "osm",
      ref: { type: "node", id: "240109189" },
    });
  });

  it("keeps the element ref even when the URL also carries a map hash", () => {
    const link = parsePastedLink("https://www.openstreetmap.org/way/12345#map=19/38.72/-9.13");
    expect(link).toEqual({ kind: "osm", ref: { type: "way", id: "12345" } });
  });

  it("yields nothing for a bare marker or map-hash link — only elements resolve", () => {
    expect(
      parsePastedLink("https://www.openstreetmap.org/?mlat=51.5074&mlon=-0.1278#map=17/51.5/-0.12"),
    ).toBeUndefined();
    expect(
      parsePastedLink("https://www.openstreetmap.org/#map=17/38.7207/-9.1352"),
    ).toBeUndefined();
  });
});

describe("parsePastedLink — Apple Maps", () => {
  it("reads coordinates and a query name", () => {
    expect(
      parsePastedLink("https://maps.apple.com/?ll=38.7207,-9.1352&q=Cervejaria%20Ramiro"),
    ).toEqual({
      kind: "apple",
      lat: 38.7207,
      lng: -9.1352,
      name: "Cervejaria Ramiro",
      url: "https://maps.apple.com/?ll=38.7207,-9.1352&q=Cervejaria%20Ramiro",
    });
  });

  it("does not take a coordinate pair in q as a name, and falls back to address", () => {
    const pin = parsePastedLink("https://maps.apple.com/?ll=1,2&q=1,2");
    expect(pin?.kind === "apple" && pin.name).toBeUndefined();
    // URLSearchParams decodes `+` as a space, so the address arrives readable.
    const address = parsePastedLink("https://maps.apple.com/?ll=1,2&address=Rua+das+Flores");
    expect(address?.kind === "apple" && address.name).toBe("Rua das Flores");
  });

  it("reads sll when ll is absent, and keeps a bare name for searching", () => {
    const sll = parsePastedLink("https://maps.apple.com/?sll=38.7,-9.1");
    expect(sll?.kind === "apple" && sll.lat).toBe(38.7);
    expect(parsePastedLink("https://maps.apple.com/?q=Ramiro")).toMatchObject({ name: "Ramiro" });
    expect(parsePastedLink("https://maps.apple.com/")).toBeUndefined();
  });

  it("reads the place links current iPhones share", () => {
    expect(
      parsePastedLink(
        "https://maps.apple.com/place?address=Av.+Almirante+Reis+1,+Lisboa&coordinate=38.72,-9.13&name=Ramiro&place-id=I1",
      ),
    ).toMatchObject({
      kind: "apple",
      lat: 38.72,
      lng: -9.13,
      name: "Ramiro",
      address: "Av. Almirante Reis 1, Lisboa",
    });
  });
});

describe("parsePastedLink — phone share links without a position", () => {
  const link =
    "https://maps.google.com/?q=Cervejaria+Ramiro,+Av.+Alm.+Reis+1,+1150-007+Lisboa&ftid=0xd19:0x1a";

  it("splits Google's q into name and address", () => {
    const parsed = parsePastedLink(link);
    expect(parsed).toMatchObject({
      kind: "google",
      name: "Cervejaria Ramiro",
      address: "Av. Alm. Reis 1, 1150-007 Lisboa",
      featureId: "0xd19:0x1a",
    });
    expect(parsed).not.toHaveProperty("lat");
  });

  it("finds a link shared with text in front of it", () => {
    expect(parsePastedLink(`Cervejaria Ramiro\n${link}`)).toMatchObject({
      name: "Cervejaria Ramiro",
    });
    expect(parsePastedLink("Cervejaria Ramiro")).toBeUndefined();
  });
});

describe("parsePastedLink — rejection", () => {
  it.each([
    "",
    "not a url",
    "coffee near me",
    "javascript:alert(1)",
    "https://example.com/maps/place/Somewhere",
    "https://not-google.com/maps/@1,2,3z",
  ])("returns undefined for %j", (input) => {
    expect(parsePastedLink(input)).toBeUndefined();
  });

  it("refuses coordinates outside the world", () => {
    expect(parsePastedLink("https://maps.apple.com/?ll=91,0")).toBeUndefined();
  });
});

describe("googleFeatureId", () => {
  it("reads the 0x…:0x… pair and the cid form, case-insensitively", () => {
    expect(
      googleFeatureId("https://www.google.com/maps/place/R/data=!4m2!3m1!1s0x1F9A2B:0xDEADBEEF"),
    ).toBe("0x1f9a2b:0xdeadbeef");
    expect(googleFeatureId("https://maps.google.com/?cid=123456")).toBe("cid:123456");
  });

  it("yields nothing for a plain search URL", () => {
    expect(googleFeatureId("https://www.google.com/maps/search/lisbon")).toBeUndefined();
  });
});

const AMAP_SHARED =
  "https://wb.amap.com/?p=B00155IV5S%2C31.22802406659832%2C121.45703718066214%2CMeilongzhen+Restaurant+%28Nanjing+West+Road+Head+Office%29%2CNanjing+West+Road+1081+Long+No.22&commonBizInfo=%7B%22share_from%22%3A%22poi_poi%22%7D";

describe("Google links in China", () => {
  const at = (lat: number, lng: number) =>
    parsePastedLink(
      `https://www.google.com/maps/place/X/@${lat},${lng},17z/data=!3d${lat}!4d${lng}`,
    );

  it("shifts a mainland pin back to WGS-84", () => {
    // Google's own position for the Four Seasons Hotel Shanghai.
    const link = at(31.227348, 121.462199);
    if (link?.kind !== "google") throw new Error("not read as a Google link");
    // Where open data puts it.
    expect(distanceMeters(link.lat ?? 0, link.lng ?? 0, 31.22897, 121.4579)).toBeLessThan(60);
  });

  it.each([
    ["Hong Kong", 22.2819, 114.1581],
    ["Macau", 22.1987, 113.5439],
    ["Taipei", 25.033, 121.5654],
  ])("leaves %s alone", (_, lat, lng) => {
    expect(at(lat, lng)).toMatchObject({ lat, lng });
  });

  it("takes a literal coordinate pair as written", () => {
    expect(parsePastedLink("https://www.google.com/maps/search/31.2273,121.4622")).toMatchObject({
      lat: 31.2273,
      lng: 121.4622,
    });
  });
});

describe("Amap links", () => {
  it("reads a shared listing, shifts it to WGS-84 and drops the sharing parameters", () => {
    const link = parsePastedLink(AMAP_SHARED);
    if (link?.kind !== "amap") throw new Error("not read as an Amap link");
    expect(link.name).toBe("Meilongzhen Restaurant (Nanjing West Road Head Office)");
    expect(link.address).toBe("Nanjing West Road 1081 Long No.22");
    // Where Foursquare's open data puts the same restaurant, to within a block.
    expect(distanceMeters(link.lat ?? 0, link.lng ?? 0, 31.22994, 121.45225)).toBeLessThan(60);
    expect(link.url).toContain("B00155IV5S");
    expect(link.url).not.toContain("commonBizInfo");
    expect(parsePastedLink(link.url)).toEqual(link);
  });

  it("finds the short link inside the text the share sheet copies", () => {
    for (const gap of ["\n", "", " "]) {
      expect(
        parsePastedLink(`梅龙镇酒家\n南京西路1081弄22号${gap}https://surl.amap.com/1wtW4BNA13c9C`),
      ).toEqual({ kind: "short-link", url: "https://surl.amap.com/1wtW4BNA13c9C" });
    }
  });

  it("reads the other shapes, longitude first where Amap writes it so", () => {
    const uri = "https://uri.amap.com/marker?position=121.4522,31.2299&name=A&coordinate=wgs84";
    expect(parsePastedLink(uri)).toMatchObject({ name: "A", lat: 31.2299, lng: 121.4522 });
    expect(parsePastedLink("http://wb.amap.com/?q=38.7139,-9.1394,Tasca")).toMatchObject({
      kind: "amap",
      name: "Tasca",
      lat: 38.7139,
      lng: -9.1394,
      url: expect.stringMatching(/^https:/),
    });
    const listing = parsePastedLink("https://www.amap.com/place/B00155IV5S");
    expect(listing).toEqual({ kind: "amap", url: "https://www.amap.com/place/B00155IV5S" });
  });

  it("ignores look-alike hosts", () => {
    expect(parsePastedLink("https://wb.amap.com.evil.example/?q=1,2,x")).toBeUndefined();
    expect(amapLink({ amapUrl: "https://evil.example/?p=B00155IV5S" })).toBeUndefined();
  });

  it("names the listing for dedup", () => {
    expect(amapPoiId(AMAP_SHARED)).toBe("B00155IV5S");
    expect(amapPoiId("https://www.amap.com/place/B00155IV5S")).toBe("B00155IV5S");
    expect(amapPoiId("https://wb.amap.com/?q=31.2,121.4,x")).toBeUndefined();
  });
});

describe("outbound links", () => {
  it("reopens the exact Google listing when one was retained", () => {
    const url = googleLink({
      name: "Ramiro",
      lat: 38.72,
      lng: -9.14,
      googleUrl: "https://www.google.com/maps/place/Ramiro/data=!4m2!3m1!1s0x1f:0x2a",
    });
    expect(url).toContain("/maps/place/Ramiro");
  });

  it("ignores a stored URL that is not an https Google host", () => {
    for (const googleUrl of ["https://evil.example/steal", "http://www.google.com/maps/place/R"]) {
      const url = googleLink({ name: "R", lat: 38.72, lng: -9.14, googleUrl });
      expect(url).toContain("google.com/maps/search");
      expect(url).not.toContain(googleUrl);
    }
  });

  it("searches by name and coordinates when nothing was retained", () => {
    expect(googleLink({ name: "Ramiro", lat: 38.72, lng: -9.14 })).toBe(
      "https://www.google.com/maps/search/?api=1&query=Ramiro%2038.72%2C-9.14",
    );
  });

  it("reuses a retained Apple link, else builds a working one", () => {
    expect(
      appleLink({ name: "R", lat: 1, lng: 2, appleUrl: "https://maps.apple.com/?ll=1,2&q=R" }),
    ).toBe("https://maps.apple.com/?ll=1,2&q=R");
    expect(appleLink({ name: "Ramiro", lat: 38.72, lng: -9.14 })).toBe(
      "https://maps.apple.com/?ll=38.72,-9.14&q=Ramiro",
    );
  });

  it("links the OSM element page when bound, else an mlat/mlon map link — always a string", () => {
    expect(osmLink({ lat: 1, lng: 2, osmRef: { type: "node", id: "7" } })).toBe(
      "https://www.openstreetmap.org/node/7",
    );
    expect(osmLink({ lat: 38.72, lng: -9.14 })).toBe(
      "https://www.openstreetmap.org/?mlat=38.72&mlon=-9.14",
    );
  });
});
