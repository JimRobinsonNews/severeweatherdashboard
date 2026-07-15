# Severe Weather Alerts Map

Real-time US severe-weather monitoring: live National Weather Service alerts overlaid with
Meteomatics weather visualization. Part of the experimental outreach series.

A single Node/Express process serves the dashboard (`severe-weather-alerts.html`, a Leaflet
map) and all `/api/*` endpoints.

## Run locally

```bash
npm install
METEOMATICS_USER=... METEOMATICS_PASSWORD=... npm start
# open http://localhost:3000/severe-weather-alerts.html
```

## API endpoints

| Route | Purpose |
|---|---|
| `GET /api/alerts` | Live NWS active alerts (`api.weather.gov`), filtered to severe events |
| `GET /api/wms` | Meteomatics WMS proxy (adds Basic Auth server-side) |
| `GET /api/solar-locations` | Static list of US utility-scale solar farms |
| `GET /api/solar-power` | Current Meteomatics solar output for key US regions |
| `GET /api/animation` | 48-hour animated GIF of a WMS layer |
| `GET /api/health` | Health check |

## Configuration

| Env var | Default | Notes |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `METEOMATICS_USER` | `demo` | Set your real username |
| `METEOMATICS_PASSWORD` | `testuser` | Set your real password |

## Data sources

- **NWS alerts:** https://api.weather.gov/alerts/active
- **Meteomatics weather:** authenticated WMS + time-series API

## Deployment

Deployed via the shared citizen-devs CI/CD pipeline. See [DEPLOYMENT.md](DEPLOYMENT.md).

## License

MIT
