# Tile service operations

`placemarks-tiles` is a Cloudflare Worker over the R2 bucket `placemarks-tiles`
(see `wrangler.toml`). The bucket holds `world-20261216.pmtiles` (the whole planet, Protomaps build
20261216, z0–15, 140,444,880,723 bytes), the older `europe.pmtiles` (~49 GB,
no longer used by the site), `fonts/` and `sprites/`. The Worker serves:

- `GET /<archive>/<z>/<x>/<y>.mvt`: one tile from `<archive>.pmtiles`, gzip as
  stored, `Cache-Control: public, max-age=604800, s-maxage=2592000`. A tile
  the archive lacks is `204`.
- `GET /fonts/…` and `GET /sprites/…`: passed through from the bucket with the
  same lifetimes.

CORS is open (`*`): it is public, read-only map data.

## Deploy

From `services/tiles`:

```sh
pnpm install
pnpm test
pnpm deploy        # wrangler deploy
```

Replacing the archive needs no redeploy: the Worker notices the new ETag and
re-reads the header. Cached tiles stay in browsers for up to a week and at the
edge for up to a month, so purge the edge cache (or upload under a new archive
name, such as `world-20270115.pmtiles`, and point `VITE_MAP_TILES_URL` at it) when
the map data must change at once.

## Uploading an archive

`wrangler r2 object put` cannot take a file this size. Archives were uploaded
with an R2 multipart upload through a temporary Worker deployed with wrangler
(95 MiB parts, since a Worker request body is capped at 100 MB), deleted
afterwards; the script and Worker live outside the repo in
`~/placemarks-tiles-work` (`upload.py`, `worker/`). Any S3-compatible
multipart tool (rclone) with R2 API credentials works too. Download daily
planet builds from https://build.protomaps.com (list:
https://build-metadata.protomaps.dev/builds.json, with md5 and BLAKE3 sums).

## Checking it live

```sh
T=https://tiles.psst.place
O='Origin: https://psst.place'
for p in world-20261216/0/0/0.mvt world-20261216/14/4823/6160.mvt \
         'fonts/Noto%20Sans%20Regular/0-255.pbf' sprites/v4/light.json; do
  for i in 1 2; do
    curl -sI -H "$O" "$T/$p" | grep -iE '^(HTTP|cache-control|content-encoding|access-control-allow-origin|cf-cache-status)'
  done
done
curl -s --compressed "$T/world-20261216/0/0/0.mvt" | wc -c   # non-zero
```

Expect `200`, the cache-control above, `content-encoding: gzip` on tiles and
`access-control-allow-origin: *`. The Worker stores responses with the Cache
API (`caches.default`). If the second request never reports
`cf-cache-status: HIT`, edge caching is not happening on this host. Turn on
Workers Cache by adding this to `wrangler.toml` and redeploying:

```toml
[cache]
enabled = true
```

Or serve the Worker from a custom domain on a Cloudflare zone.

## The web app

A production build of `apps/web` must name the tile service explicitly (the
build fails closed otherwise):

```sh
VITE_MAP_TILES_URL='https://tiles.psst.place/world-20261216/{z}/{x}/{y}.mvt'
VITE_MAP_GLYPHS_URL='https://tiles.psst.place/fonts/{fontstack}/{range}.pbf'
VITE_MAP_SPRITE_URL='https://tiles.psst.place/sprites/v4/light'
```

Drop any old `VITE_MAP_PMTILES_URL` from the deploy environment. If
`VITE_MAP_TILES_URL` is set it takes precedence anyway, but leaving the old
variable around is confusing.
