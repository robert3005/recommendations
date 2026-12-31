import { describe, expect, it } from "vitest";
import { gcj02ToWgs84, usesGcj02, wgs84ToGcj02 } from "./gcj02";
import { distanceMeters } from "./geo";

describe("GCJ-02", () => {
  it("matches the published reference pair for Tiananmen", () => {
    const gcj = wgs84ToGcj02(39.907333, 116.391083);
    expect(distanceMeters(gcj.lat, gcj.lng, 39.908736, 116.397326)).toBeLessThan(2);
  });

  it.each([
    ["Shanghai", 31.2304, 121.4737],
    ["Chengdu", 30.66, 104.07],
    ["Hong Kong", 22.2819, 114.1581],
    ["Urumqi", 43.8256, 87.6168],
  ])("undoes a real offset in %s to within a metre", (_, lat, lng) => {
    const gcj = wgs84ToGcj02(lat, lng);
    expect(distanceMeters(lat, lng, gcj.lat, gcj.lng)).toBeGreaterThan(200);
    const back = gcj02ToWgs84(gcj.lat, gcj.lng);
    expect(distanceMeters(lat, lng, back.lat, back.lng)).toBeLessThan(1);
  });

  it.each([
    ["Taipei", 25.033, 121.5654],
    ["Seoul", 37.5665, 126.978],
    ["Hanoi", 21.0278, 105.8342],
    ["Ulaanbaatar", 47.8864, 106.9057],
    ["Vladivostok", 43.1155, 131.8855],
    ["Tokyo", 35.6762, 139.6503],
    ["Lisbon", 38.7139, -9.1394],
  ])("leaves %s where it is", (_, lat, lng) => {
    expect(usesGcj02(lat, lng)).toBe(false);
    expect(gcj02ToWgs84(lat, lng)).toEqual({ lat, lng });
  });
});
