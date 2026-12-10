# Severe Weather Alerts Map

Real-time US severe-weather monitoring: live National Weather Service alerts overlaid with
Meteomatics weather visualization. Part of the experimental outreach series.

A single Node/Express process serves the dashboard (`severe-weather-alerts.html`, a Leaflet
map) and all `/api/*` endpoints.

## Run locally

```bash
npm install
npm start
# open http://localhost:3000/severe-weather-alerts.html
```

On load the app asks for your own Meteomatics API username and password (the **API Login**
button reopens the dialog; it doubles as **Sign out**). Credentials are verified against the
Meteomatics API, then held only in server memory for the session (8 h sliding, HttpOnly
cookie). They are never stored on disk or in the browser, and no credentials are baked into
the deployment. NWS alerts load without a login; weather layers, solar output and the GIF
export need one.

## API endpoints

| Route | Purpose |
|---|---|
| `GET /api/alerts` | Live NWS active alerts (`api.weather.gov`), filtered to severe events |
| `POST/GET/DELETE /api/credentials` | Sign in / session status / sign out (user-supplied Meteomatics credentials) |
| `GET /api/wms` | Meteomatics WMS proxy (uses the signed-in user's credentials; 401 if none) |
| `GET /api/solar-locations` | Static list of US utility-scale solar farms |
| `GET /api/solar-power` | Current Meteomatics solar output for key US regions (login required) |
| `GET /api/animation` | 48-hour animated GIF of the layers currently shown on the map: precipitation, wind, solar farms, storm warnings (`stack=wind,precipitation,solar,storms`, bottom to top; login required) |
| `GET /api/health` | Health check |

## Configuration

| Env var | Default | Notes |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `BASEMAP_TILE_URL` | Esri dark stack | Optional. By default the GIF basemap is Esri's keyless dark-gray base + dark hillshade (relief) + dark-gray reference (borders, place names). Set a tile URL template (`{z}` `{x}` `{y}`) to replace the whole stack with one source (Carto's free tiles now require an API key). |
| `BASEMAP_ATTRIBUTION` | `Basemap © Esri` | Attribution text drawn on the GIF; update it if you change the tile source. |

Meteomatics credentials are **not** configured via environment variables; users enter them in the UI.

## Data sources

- **NWS alerts:** https://api.weather.gov/alerts/active
- **Meteomatics weather:** authenticated WMS + time-series API

## Deployment

Deployed via the shared citizen-devs CI/CD pipeline. See [DEPLOYMENT.md](DEPLOYMENT.md).

## License

MIT
