# Web app — operations

The test deployment is the Cloudflare Worker `placemarks-web`
(<https://psst.place>): the built
single-page app served as static assets.

## Deploy

```sh
cd apps/web
pnpm run deploy
```

That builds the app and publishes it. It needs a Cloudflare login on the
machine (`pnpm exec wrangler login`, once). To build without publishing:
`pnpm run deploy --build-only`.

### From GitHub

Cloudflare's Workers Builds also deploys the site on every push to `develop`.
Its settings live in the dashboard (`placemarks-web` → Settings → Build): root
directory `apps/web`, no build command, deploy command `pnpm run deploy`. A
build command must stay empty: `pnpm run build` refuses to run without the
settings `deploy.mjs` reads from `deploy.env`.

There is no `deploy.env.local` in that build, so unless `VITE_STADIA_KEY` is set
as a build variable, search works on `psst.place` (registered with Stadia) and
not on the `workers.dev` address.

The share service deploys the same way (services/share/OPERATIONS.md). The two
builds run side by side, so either can go live first.

## HTTPS

Plain HTTP is redirected by Cloudflare, not by code: the `psst.place` zone
needs **SSL/TLS → Edge Certificates → Always Use HTTPS** turned on. It covers
`psst.place`, `api.psst.place` and `tiles.psst.place`. The static-assets Worker
would otherwise serve the app over HTTP. To check:

```sh
for h in psst.place api.psst.place tiles.psst.place; do
  curl -sI "http://$h/" | grep -iE '^(HTTP|location)'
done
```

Expect `301` and an `https://` location from each.

HSTS is on in the same place (six months, `includeSubDomains`, `preload`), so
browsers that have visited refuse plain HTTP on every `psst.place` subdomain:
any new subdomain must serve HTTPS from the start.

## Settings

| File | In git | Holds |
| --- | --- | --- |
| `deploy.env` | yes | The deployment's public settings: share service, tile service, OSM lookup. |
| `deploy.env.local` | no (`*.local` is ignored) | Keys and personal overrides. Wins over `deploy.env`. |

`deploy.env.local` on the deploying machine:

```sh
VITE_STADIA_KEY=<the Stadia Maps API key>
```

A plain `vite build` reads neither file, so tests and other builds are
unaffected.

## Stadia Maps key

Place search calls Stadia Maps from the browser, so the key is part of the
public bundle — anyone can read it. Two consequences:

- Changing the Stadia plan (free → Starter → Standard) keeps the same key:
  nothing to rebuild or redeploy.
- If the key is ever abused, rotate it in the Stadia dashboard, put the new
  one in `deploy.env.local`, and deploy again. Registering the site's domain
  in the dashboard (Manage Properties → Authentication Configuration) lets
  the site work with no key in the bundle at all.
