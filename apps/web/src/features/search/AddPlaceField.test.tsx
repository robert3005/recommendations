/**
 * The paste half of the search field (spec/src/map-view.md §The
 * search field): links are parsed locally. Two pastes call out — an OSM
 * element URL, whose facts come through the geocoder's exact lookup, and a
 * short link, which the share service expands to its full URL first.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RepoProvider } from "../../data/RepoContext";
import { useUiStore } from "../../state/ui";
import { resetEnrichmentAttempts } from "../place/enrichment";
import { AddPlaceField } from "./AddPlaceField";

const geocoder = vi.hoisted(() => ({
  suggest: vi.fn(),
  resolve: vi.fn(),
  search: vi.fn(),
  lookup: vi.fn(),
}));
vi.mock("../../providers", () => ({ geocoder }));
const expandShortLink = vi.hoisted(() => vi.fn());
vi.mock("./resolveLink", () => ({ expandShortLink }));

function renderField() {
  const repo = {
    listLists: vi.fn().mockResolvedValue([]),
    listPlaceViews: vi.fn().mockResolvedValue([]),
    addToList: vi.fn(),
    savePlace: vi.fn(),
    updatePlacePersonal: vi.fn().mockResolvedValue(undefined),
    createList: vi.fn(),
    updatePlaceFacts: vi.fn().mockResolvedValue(undefined),
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RepoProvider repo={repo as never}>
        <AddPlaceField />
      </RepoProvider>
    </QueryClientProvider>,
  );
  return repo;
}

beforeEach(() => {
  geocoder.suggest.mockReset();
  geocoder.resolve.mockReset();
  geocoder.search.mockReset();
  geocoder.lookup.mockReset();
  expandShortLink.mockReset();
  // The shared enrichment pass attempts each place once per session.
  resetEnrichmentAttempts();
});

describe("pasting map links", () => {
  it("expands a maps.app.goo.gl short link and opens the confirm card from the full URL", async () => {
    expandShortLink.mockResolvedValue(
      "https://www.google.com/maps/place/Colonna+&+Small's/@51.5216362,-0.1125268,17z/data=!3d51.5216329!4d-0.1099519",
    );
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste("https://maps.app.goo.gl/AbCdEf123");
    const card = await screen.findByTestId("add-place-confirm");
    expect(expandShortLink).toHaveBeenCalledWith("https://maps.app.goo.gl/AbCdEf123");
    expect(card.textContent).toContain("51.52163");
    expect(screen.getByTestId("confirm-name")).toHaveValue("Colonna & Small's");
    expect(geocoder.search).not.toHaveBeenCalled();
    expect(geocoder.lookup).not.toHaveBeenCalled();
  });

  const PHONE_LINK =
    "https://maps.google.com/?q=Dishoom,+12+Upper+St+Martin's+Ln,+London+WC2H+9FB&ftid=0x1:0x2";
  const paste = async (text: string) => {
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste(text);
  };

  it("finds the venue behind a phone share link that carries no position", async () => {
    geocoder.search.mockResolvedValue([
      {
        name: "Dishoom",
        lat: 51.5124,
        lng: -0.1268,
        address: "12 Upper St Martin's Lane, London WC2H 9FB",
        phone: "+44 20 7420 9320",
      },
    ]);
    renderField();
    await paste(PHONE_LINK);
    expect(await screen.findByTestId("confirm-name")).toHaveValue("Dishoom");
    expect(screen.getByTestId("add-place-confirm").textContent).toContain("+44 20 7420 9320");
    expect(screen.queryByTestId("confirm-guess")).toBeNull();
  });

  it("falls back to the address, with a pin the map can move", async () => {
    geocoder.search.mockResolvedValue([
      {
        name: "12 Upper St Martin's Lane",
        lat: 51.5124,
        lng: -0.1268,
        address: "12 Upper St Martin's Lane, London WC2H 9FB",
      },
    ]);
    renderField();
    await paste(PHONE_LINK);
    expect(await screen.findByTestId("confirm-name")).toHaveValue("Dishoom");
    expect(screen.getByTestId("confirm-guess").textContent).toContain("Placed by its address");
    const pin = useUiStore.getState().previewPin;
    expect(pin?.movable).toBe(true);
    act(() =>
      useUiStore.getState().setPreviewPin({ name: "Dishoom", movable: true, lat: 1, lng: 2 }),
    );
    expect(screen.getByTestId("add-place-confirm").textContent).toContain("at 1.00000, 2.00000");
  });

  it("fills a pasted place's facts only from the same venue at the same spot", async () => {
    geocoder.suggest.mockResolvedValue([
      { id: "far", name: "Time Out Market", distanceKm: 5 },
      { id: "hq", name: "Market HQ", distanceKm: 0.02 },
      { id: "here", name: "Time Out Market Lisboa", distanceKm: 0.02 },
    ]);
    geocoder.resolve.mockResolvedValue({
      name: "Time Out Market Lisboa",
      lat: 38.7,
      lng: -9.1,
      address: "Avenida 24 de Julho, Lisboa",
    });
    renderField();
    await paste("https://www.google.com/maps/place/Time+Out+Market/data=!3d38.7069!4d-9.1459");
    expect((await screen.findByTestId("confirm-where")).textContent).toContain("24 de Julho");
    expect(geocoder.resolve).toHaveBeenCalledExactlyOnceWith("here");
    expect(screen.getByTestId("confirm-name")).toHaveValue("Time Out Market");
  });

  it("says so when a link is not a map link, and never searches for it", async () => {
    renderField();
    await paste("https://example.com/a-restaurant");
    expect(screen.getByTestId("link-notice").textContent).toContain("not a map link");
    expect(geocoder.suggest).not.toHaveBeenCalled();
  });

  it("takes the whole text Amap's share sheet copies and opens the confirm card", async () => {
    expandShortLink.mockResolvedValue(
      "https://wb.amap.com/?p=B00155IV5S%2C31.22802406659832%2C121.45703718066214%2CMeilongzhen+Restaurant%2CNanjing+West+Road+1081",
    );
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste("Meilongzhen Restaurant\nhttps://surl.amap.com/1wtW4BNA13c9C");
    expect(await screen.findByTestId("confirm-name")).toHaveValue("Meilongzhen Restaurant");
    expect(expandShortLink).toHaveBeenCalledWith("https://surl.amap.com/1wtW4BNA13c9C");
    expect(screen.getByTestId("confirm-where").textContent).toBe("Nanjing West Road 1081");
    expect(screen.getByTestId("add-place-confirm").textContent).toContain("at 31.22991, 121.45245");
  });

  it("offers retry and the full-URL fallback when a short link cannot be expanded", async () => {
    expandShortLink.mockRejectedValueOnce(new Error("offline"));
    expandShortLink.mockResolvedValueOnce(
      "https://www.google.com/maps/place/Cervejaria+Ramiro/@38.7,-9.14,17z/data=!3d38.72331!4d-9.13539",
    );
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste("https://maps.app.goo.gl/AbCdEf123");
    const error = await screen.findByTestId("link-expand-error");
    expect(error.textContent).toContain("full address-bar URL");
    await userEvent.click(screen.getByTestId("link-expand-retry"));
    expect(await screen.findByTestId("confirm-name")).toHaveValue("Cervejaria Ramiro");
  });

  it("does not trust an expansion that is not a Google Maps place", async () => {
    expandShortLink.mockResolvedValue("https://example.com/somewhere");
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste("https://maps.app.goo.gl/AbCdEf123");
    expect(await screen.findByTestId("link-expand-error")).toBeInTheDocument();
  });

  it("opens the confirm card from a Google place URL, preferring the !3d/!4d pin", async () => {
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste(
      "https://www.google.com/maps/place/Cervejaria+Ramiro/@38.7,-9.14,17z/data=!3d38.72331!4d-9.13539",
    );
    const card = screen.getByTestId("add-place-confirm");
    expect(card.textContent).toContain("38.72331");
    expect(screen.getByTestId("confirm-name")).toHaveValue("Cervejaria Ramiro");
  });

  it("explains when a Google link carries no location", async () => {
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste("https://www.google.com/maps");
    expect(screen.getByTestId("link-notice").textContent).toContain("does not carry a location");
  });

  it("looks up a pasted OSM element through the geocoder and pre-fills its facts", async () => {
    geocoder.lookup.mockResolvedValue({
      name: "Café A Brasileira",
      lat: 38.7107,
      lng: -9.1421,
      address: "Rua Garrett 122, Lisboa",
      osmRef: { type: "node", id: "42" },
    });
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste("https://www.openstreetmap.org/node/42");
    await waitFor(() =>
      expect(screen.getByTestId("confirm-name")).toHaveValue("Café A Brasileira"),
    );
    expect(geocoder.lookup).toHaveBeenCalledWith({ type: "node", id: "42" });
  });

  it("fails politely offline: nothing queues, retry is offered", async () => {
    geocoder.lookup.mockRejectedValueOnce(new Error("offline"));
    renderField();
    await userEvent.click(screen.getByRole("combobox", { name: "Add a place" }));
    await userEvent.paste("https://www.openstreetmap.org/way/7");
    await waitFor(() => expect(screen.getByTestId("osm-lookup-error")).toBeVisible());

    geocoder.lookup.mockResolvedValueOnce({ name: "Ponte", lat: 41.14, lng: -8.61 });
    await userEvent.click(screen.getByTestId("osm-lookup-retry"));
    await waitFor(() => expect(screen.getByTestId("confirm-name")).toHaveValue("Ponte"));
  });
});

describe("add-time enrichment of search picks", () => {
  const NOW = "2026-07-26T00:00:00.000Z";
  const ESTRELA = {
    name: "Jardim da Estrela",
    lat: 38.7154,
    lng: -9.1607,
    osmRef: { type: "way", id: "77" },
  };
  const ESTRELA_SUGGESTION = {
    id: "openstreetmap:venue:way/77",
    name: "Jardim da Estrela",
    osmRef: ESTRELA.osmRef,
  };
  const IMAGE = "https://commons.wikimedia.org/wiki/Special:FilePath/Estrela.jpg?width=640";

  async function addSearchPick(repo: ReturnType<typeof renderField>) {
    repo.createList.mockResolvedValue({
      id: "list-1",
      name: "Lisbon",
      marker: { shape: "circle", color: "#F97316" },
      createdAt: NOW,
      updatedAt: NOW,
    });
    repo.addToList.mockResolvedValue({
      status: "added",
      place: { id: "place-9", ...ESTRELA, origin: "search", createdAt: NOW, updatedAt: NOW },
    });
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "estrela");
    await userEvent.click(await screen.findByRole("option", { name: /Jardim da Estrela/ }));
    await userEvent.type(await screen.findByTestId("field-list-choice"), "Lisbon");
    await userEvent.click(screen.getByTestId("field-create-option"));
  }

  it("fires one lookup after the add and writes the missing photo and address", async () => {
    geocoder.suggest.mockResolvedValue([ESTRELA_SUGGESTION]);
    geocoder.resolve.mockResolvedValue(ESTRELA);
    geocoder.lookup.mockResolvedValue({
      ...ESTRELA,
      address: "Praça da Estrela, Lisboa",
      imageUrl: IMAGE,
    });
    const repo = renderField();
    await addSearchPick(repo);

    await waitFor(() =>
      expect(repo.updatePlaceFacts).toHaveBeenCalledWith("place-9", {
        imageUrl: IMAGE,
        address: "Praça da Estrela, Lisboa",
      }),
    );
    expect(geocoder.lookup).toHaveBeenCalledTimes(1);
    expect(geocoder.lookup).toHaveBeenCalledWith(ESTRELA.osmRef);
  });

  it("is best-effort: a failed lookup writes nothing and surfaces nothing", async () => {
    geocoder.suggest.mockResolvedValue([ESTRELA_SUGGESTION]);
    geocoder.resolve.mockResolvedValue(ESTRELA);
    geocoder.lookup.mockRejectedValue(new Error("offline"));
    const repo = renderField();
    await addSearchPick(repo);

    // Once for the confirm card, once more after the save.
    await waitFor(() => expect(geocoder.lookup).toHaveBeenCalledTimes(2));
    expect(repo.updatePlaceFacts).not.toHaveBeenCalled();
  });
});

describe("typing to search", () => {
  const SUGGESTION = {
    id: "openstreetmap:venue:way/77",
    name: "Jardim da Estrela",
    where: "Lisboa, Portugal",
    osmRef: { type: "way", id: "77" },
  };
  const RESOLVED = {
    name: "Jardim da Estrela",
    lat: 38.7154,
    lng: -9.1607,
    address: "Praça da Estrela, Lisboa",
    osmRef: { type: "way", id: "77" },
  };

  it("lists suggestions; picking one fetches its full record and opens the confirm card", async () => {
    geocoder.suggest.mockResolvedValue([SUGGESTION]);
    geocoder.resolve.mockResolvedValue(RESOLVED);
    renderField();
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "estrela");
    const option = await screen.findByRole("option", { name: /Jardim da Estrela/ });
    expect(option.textContent).toContain("Lisboa, Portugal");
    expect(geocoder.resolve).not.toHaveBeenCalled();
    await userEvent.click(option);
    expect(await screen.findByTestId("confirm-name")).toHaveValue("Jardim da Estrela");
    expect(geocoder.resolve).toHaveBeenCalledWith("openstreetmap:venue:way/77");
    const card = screen.getByTestId("add-place-confirm");
    expect(card.textContent).toContain("38.71540");
    expect(card.textContent).toContain("Praça da Estrela, Lisboa");
  });

  it("marks and centres the picked place with its facts, and unmarks it on cancel", async () => {
    geocoder.suggest.mockResolvedValue([SUGGESTION]);
    geocoder.resolve.mockResolvedValue({ ...RESOLVED, openingHours: "Mo-Su 07:00-24:00" });
    renderField();
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "estrela");
    await userEvent.click(await screen.findByRole("option", { name: /Jardim da Estrela/ }));
    const card = await screen.findByTestId("add-place-confirm");
    expect(card.textContent).toContain("Mo-Su 07:00-24:00");
    expect(useUiStore.getState().flyTo).toMatchObject({ lat: 38.7154, lng: -9.1607 });
    expect(useUiStore.getState().previewPin).toMatchObject({ name: "Jardim da Estrela" });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useUiStore.getState().previewPin).toBeNull();
  });

  it("lists same-name branches apart by distance, and exact repeats once", async () => {
    const branch = (id: string, distanceKm: number) => ({
      id,
      name: "Dishoom",
      where: "London, England",
      distanceKm,
    });
    geocoder.suggest.mockResolvedValue([branch("a", 1.42), branch("b", 12.6), branch("c", 1.41)]);
    renderField();
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "dishoom");
    const labels = await screen.findAllByTestId("suggestion-distance");
    expect(labels.map((l) => l.textContent)).toEqual(["1.4 km", "13 km"]);
    expect(screen.getByTestId("search-section-geo").textContent).toContain("From map centre");
  });

  it("goes back to the same results from a wrong pick", async () => {
    geocoder.suggest.mockResolvedValue([SUGGESTION]);
    geocoder.resolve.mockResolvedValue(RESOLVED);
    renderField();
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "estrela");
    await userEvent.click(await screen.findByRole("option", { name: /Jardim da Estrela/ }));
    await userEvent.click(await screen.findByTestId("back-to-results"));
    expect(screen.queryByTestId("add-place-confirm")).toBeNull();
    expect(screen.getByRole("option", { name: /Jardim da Estrela/ })).toBeInTheDocument();
    expect(useUiStore.getState().previewPin).toBeNull();
  });

  it("shows results again when the user types over an open card", async () => {
    geocoder.suggest.mockResolvedValue([SUGGESTION]);
    geocoder.resolve.mockResolvedValue(RESOLVED);
    renderField();
    const field = screen.getByRole("combobox", { name: "Add a place" });
    await userEvent.type(field, "estrela");
    await userEvent.click(await screen.findByRole("option", { name: /Jardim da Estrela/ }));
    await screen.findByTestId("add-place-confirm");
    await userEvent.type(field, " x");
    expect(screen.queryByTestId("add-place-confirm")).toBeNull();
    expect(await screen.findByTestId("search-panel")).toBeInTheDocument();
  });

  it("adds a place no map knows by hand, saved as want to go in one press", async () => {
    geocoder.suggest.mockResolvedValue([]);
    const repo = renderField();
    repo.savePlace.mockImplementation(async (facts) => ({
      status: "saved",
      place: { id: "p1", ...facts },
    }));
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "Ana's");
    await userEvent.click(await screen.findByTestId("add-by-hand"));
    expect(screen.getByTestId("confirm-name")).toHaveValue("Ana's");
    act(() =>
      useUiStore.getState().setPreviewPin({ name: "Ana's", movable: true, lat: 3, lng: 4 }),
    );
    await userEvent.click(screen.getByTestId("save-want"));
    expect(repo.savePlace.mock.calls[0]?.[0]).toMatchObject({
      name: "Ana's",
      lat: 3,
      lng: 4,
      origin: "manual",
    });
    await waitFor(() =>
      expect(repo.updatePlacePersonal).toHaveBeenCalledWith("p1", { status: "want" }),
    );
  });

  it("offers retry when the picked place's record cannot be fetched", async () => {
    geocoder.suggest.mockResolvedValue([SUGGESTION]);
    geocoder.resolve.mockRejectedValueOnce(new Error("offline"));
    geocoder.resolve.mockResolvedValueOnce(RESOLVED);
    renderField();
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "estrela");
    await userEvent.click(await screen.findByRole("option", { name: /Jardim da Estrela/ }));
    expect((await screen.findByTestId("place-resolve-error")).textContent).toContain(
      "Could not load Jardim da Estrela",
    );
    await userEvent.click(screen.getByTestId("place-resolve-retry"));
    expect(await screen.findByTestId("confirm-name")).toHaveValue("Jardim da Estrela");
  });

  it("treats a suggestion that no longer resolves as a failure, not a blank card", async () => {
    geocoder.suggest.mockResolvedValue([SUGGESTION]);
    geocoder.resolve.mockResolvedValue(undefined);
    renderField();
    await userEvent.type(screen.getByRole("combobox", { name: "Add a place" }), "estrela");
    await userEvent.click(await screen.findByRole("option", { name: /Jardim da Estrela/ }));
    expect(await screen.findByTestId("place-resolve-error")).toBeInTheDocument();
  });
});

describe("the results dropdown", () => {
  it("puts itself away when a press lands outside the field, and comes back on focus", async () => {
    geocoder.suggest.mockResolvedValue([
      { id: "foursquare:venue:1", name: "Café do Rio", where: "Lisboa" },
    ]);
    renderField();
    const outside = document.createElement("button");
    document.body.append(outside);
    const field = screen.getByRole("combobox", { name: "Add a place" });
    await userEvent.click(field);
    await userEvent.type(field, "cafe");
    expect(await screen.findByRole("option", { name: /Café do Rio/ })).toBeTruthy();

    await userEvent.click(outside);
    expect(screen.queryByTestId("search-panel")).toBeNull();

    await userEvent.click(field);
    expect(await screen.findByRole("option", { name: /Café do Rio/ })).toBeTruthy();
    outside.remove();
  });
});
