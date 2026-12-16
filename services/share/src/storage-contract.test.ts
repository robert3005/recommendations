/**
 * One contract, run against BOTH `ShareStorage` adapters: the memory adapter
 * and the D1 adapter must agree on the semantics the service depends on —
 * atomic slug claim, live-row-only update, idempotent tombstone, fixed-window
 * counters — so those are stated once, here.
 */
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { type D1Like, D1Storage } from "./d1";
import { MemoryStorage, type ShareStorage, type StoredDocument, type SyncStorage } from "./storage";

const NOW = "2026-07-26T12:00:00.000Z";
const LATER = "2026-07-26T13:00:00.000Z";

function doc(overrides: Partial<StoredDocument> = {}): StoredDocument {
  return {
    kind: "list",
    slug: "lisbon-eats",
    tokenHash: "a".repeat(64),
    body: '{"v":1}',
    revokedAt: null,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Run the adapter's SQL against the actual schema, including transactional batches. */
function sqliteD1(): D1Like {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));

  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      let params: Record<string, SQLInputValue> = {};
      return {
        bind(...values) {
          params = Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v as SQLInputValue]));
          return this;
        },
        async run() {
          return { meta: { changes: Number(stmt.run(params).changes) } };
        },
        async first<T>() {
          return (stmt.get(params) as T | undefined) ?? null;
        },
        async all<T>() {
          return { results: stmt.all(params) as T[] };
        },
      };
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

const adapters: [string, () => ShareStorage & SyncStorage][] = [
  ["MemoryStorage", () => new MemoryStorage()],
  ["D1Storage", () => new D1Storage(sqliteD1())],
];

describe.each(adapters)("ShareStorage contract: %s", (_name, make) => {
  it("claims a slug atomically and refuses a second claim", async () => {
    const storage = make();
    expect(await storage.create(doc())).toBe(true);
    // Live or tombstoned, the slug is never reassigned.
    expect(await storage.create(doc({ tokenHash: "b".repeat(64) }))).toBe(false);
    expect((await storage.get("list", "lisbon-eats"))?.tokenHash).toBe("a".repeat(64));
  });

  it("keeps kinds as separate namespaces", async () => {
    const storage = make();
    await storage.create(doc());
    expect(await storage.get("post", "lisbon-eats")).toBeUndefined();
    expect(await storage.create(doc({ kind: "post" }))).toBe(true);
  });

  it("updates only a live row", async () => {
    const storage = make();
    await storage.create(doc());

    expect(await storage.update("post", "lisbon-eats", '{"v":2}', LATER)).toBe(false);
    expect(await storage.update("list", "lisbon-eats", '{"v":2}', LATER)).toBe(true);
    expect(await storage.get("list", "lisbon-eats")).toMatchObject({
      body: '{"v":2}',
      updatedAt: LATER,
    });

    await storage.revoke("list", "lisbon-eats", LATER);
    expect(await storage.update("list", "lisbon-eats", '{"v":3}', LATER)).toBe(false);
  });

  it("revokes into a bodiless tombstone and leaves an existing tombstone alone", async () => {
    const storage = make();
    await storage.create(doc());
    await storage.revoke("list", "lisbon-eats", LATER);

    const tombstone = await storage.get("list", "lisbon-eats");
    expect(tombstone).toMatchObject({ revokedAt: LATER, body: "" });

    // Idempotent: a repeat revoke does not move the tombstone's timestamp.
    await storage.revoke("list", "lisbon-eats", "2026-07-27T00:00:00.000Z");
    expect((await storage.get("list", "lisbon-eats"))?.revokedAt).toBe(LATER);
    // Revoking a slug that never existed is a no-op, not an error.
    await storage.revoke("list", "never-was", LATER);
    expect(await storage.get("list", "never-was")).toBeUndefined();
  });

  it("counts hits within a fixed window and resets in the next one", async () => {
    const storage = make();
    expect(await storage.hit("bucket", 60_000, 1_000)).toBe(1);
    expect(await storage.hit("bucket", 60_000, 2_000)).toBe(2);
    // A different bucket is independent; a later window starts over.
    expect(await storage.hit("other", 60_000, 2_000)).toBe(1);
    expect(await storage.hit("bucket", 60_000, 120_000)).toBe(1);
  });
});

describe.each(adapters)("SyncStorage contract: %s", (_name, make) => {
  const LIB = "c".repeat(32);
  const library = { id: LIB, tokenHash: "a".repeat(64), createdAt: NOW };
  const row = (k: string, c: string) => ({ k: k.repeat(64), c });

  it("claims a library atomically and refuses a second claim", async () => {
    const storage = make();
    expect(await storage.createLibrary(library)).toBe(true);
    expect(await storage.createLibrary({ ...library, tokenHash: "b".repeat(64) })).toBe(false);
    expect((await storage.getLibrary(LIB))?.tokenHash).toBe("a".repeat(64));
    expect(await storage.getLibrary("d".repeat(32))).toBeUndefined();
  });

  it("numbers every write, so 'after N' is complete and ordered", async () => {
    const storage = make();
    await storage.createLibrary(library);
    expect(await storage.putRows(LIB, [row("1", "one"), row("2", "two")])).toBe(2);
    expect(await storage.putRows(LIB, [row("3", "three")])).toBe(3);
    expect((await storage.changesSince(LIB, 0, 10)).map((r) => r.seq)).toEqual([1, 2, 3]);
    expect((await storage.changesSince(LIB, 2, 10)).map((r) => r.c)).toEqual(["three"]);
    expect(await storage.changesSince(LIB, 0, 2)).toHaveLength(2);
  });

  it("rewriting a row replaces it and moves it to the end", async () => {
    const storage = make();
    await storage.createLibrary(library);
    await storage.putRows(LIB, [row("1", "one"), row("2", "two")]);
    expect(await storage.putRows(LIB, [row("1", "one again")])).toBe(3);
    expect(await storage.countRows(LIB)).toBe(2);
    expect(await storage.changesSince(LIB, 2, 10)).toEqual([{ ...row("1", "one again"), seq: 3 }]);
  });

  it("does not resurrect rows when a delayed push follows deletion", async () => {
    const storage = make();
    await storage.createLibrary(library);
    await storage.deleteLibrary(LIB);
    await expect(storage.putRows(LIB, [row("1", "late")])).rejects.toThrow("library not found");
    expect(await storage.countRows(LIB)).toBe(0);
  });

  it("keeps libraries apart and deletes one whole", async () => {
    const storage = make();
    const other = "e".repeat(32);
    await storage.createLibrary(library);
    await storage.createLibrary({ ...library, id: other });
    await storage.putRows(LIB, [row("1", "mine")]);
    await storage.putRows(other, [row("1", "theirs")]);
    expect((await storage.changesSince(other, 0, 10)).map((r) => r.c)).toEqual(["theirs"]);

    await storage.deleteLibrary(LIB);
    expect(await storage.getLibrary(LIB)).toBeUndefined();
    expect(await storage.countRows(LIB)).toBe(0);
    expect(await storage.countRows(other)).toBe(1);
  });
});

it("rolls back all D1 rows and the cursor when a write fails mid-push", async () => {
  const storage = new D1Storage(sqliteD1());
  const id = "a".repeat(32);
  await storage.createLibrary({ id, tokenHash: "b".repeat(64), createdAt: NOW });
  const first = { k: "one", c: "first" };
  // Exercise SQLite's NOT NULL constraint after the first insert.
  await expect(
    storage.putRows(id, [first, { k: "two", c: null as unknown as string }]),
  ).rejects.toThrow(/NOT NULL/);
  expect(await storage.countRows(id)).toBe(0);
  expect(await storage.putRows(id, [first])).toBe(1);
});
