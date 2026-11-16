# Deployment

Severe Weather Alerts Map — a single-service Node/Express app deployed through the
shared **mm-citizen-devs-cicd-pipeline-component**. One process serves the static
dashboard (`severe-weather-alerts.html`) and all `/api/*` routes on the same port.

- **Public hostname:** `weather-alerts-us.meteomatics.dev`
- **Host port:** `3006` (container listens on `3000`, mapped `3006:3000`)
- **Deploy target:** `web-exdevel01.tel.de.t.meteomatics.com` (via the pipeline, master branch only)

## Variable Inventory

Set these as the contents of the GitLab **`ENV_FILE`** (File-type) CI/CD variable on the
project. `ENV_FILE` overrides the committed `.env.template`.

```dotenv
NODE_ENV=production
EXTERNAL_DOMAIN=weather-alerts-us.meteomatics.dev
FRONTEND_PORT=3006
PORT=3000
```

No Meteomatics credentials belong in `ENV_FILE`: each visitor enters their own at runtime.

| Variable | Required | Notes |
|---|---|---|
| `EXTERNAL_DOMAIN` | yes | Single label under `*.meteomatics.dev` (wildcard cert matches one label only). |
| `FRONTEND_PORT` | yes | Public host port Apache routes `/` to. Must be free on the host before deploy. |
| `PORT` | yes | Port the app listens on inside the container (3000). |

- `DEPLOYING_KEY` is inherited from the `mm-experimental-ai-solutions` group — do not add it to the repo.
- No `API_PORT` — `APACHE_ROUTES` only maps `/`; the app serves `/api/*` itself.

## Route Ownership

`APACHE_ROUTES` contains only `/=FRONTEND_PORT`. Public `/api/...` requests are handled by
the Express app behind that single route, not by a direct Apache `/api/` route.

## Authentication

The app has no account of its own and holds no Meteomatics credentials. Each visitor signs in
with their **own** Meteomatics username/password (`POST /api/credentials`), which is verified
against the Meteomatics API and kept only in server memory behind an HttpOnly, SameSite=Strict
session cookie (8 h sliding; cleared on restart/redeploy). `/api/wms`, `/api/animation` and
`/api/solar-power` return 401 without a session, so API credits are only ever spent on the
visitor's own account. Login attempts are rate-limited (10 per 5 min per IP). The session
store is per-process, so run a single replica.

## Verification (post-deploy)

Test through the public URL, not just the container:

```bash
curl -s https://weather-alerts-us.meteomatics.dev/api/health          # {"status":"ok",...}
curl -s https://weather-alerts-us.meteomatics.dev/api/alerts | head    # GeoJSON FeatureCollection
open  https://weather-alerts-us.meteomatics.dev/severe-weather-alerts.html
```

Confirm the map renders, live NWS alerts load, the API Login dialog appears, and after signing in
with valid Meteomatics credentials the weather overlay appears (a 401 from `/api/wms` means
not signed in; a rejected login means bad credentials).

## Rollout order

1. Set `ENV_FILE` on the project (contents above), with `FRONTEND_PORT=3006`.
2. Ensure host port `3006` is free on `web-exdevel01`.
3. Merge to `master` — the deploy stage runs on the default branch only.
4. Watch the **branch** pipeline (not the MR pipeline) and run the verification above.
