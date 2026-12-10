const express = require('express');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.static(__dirname));
app.use(express.json());
app.set('trust proxy', 1);

// ─── User-supplied Meteomatics credentials ───────────────────────────────────
// Credentials are typed in by each visitor and held ONLY in server memory,
// keyed by a random HttpOnly session cookie. They are never written to disk,
// logged, or returned to the browser. Restarting the server signs everyone out.
const crypto = require('crypto');
const https = require('https');
const SESSION_COOKIE = 'mm_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours, sliding
const sessions = new Map(); // sid -> { authHeader, user, expires }

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function getSession(req) {
  const sid = parseCookies(req)[SESSION_COOKIE];
  const s = sid && sessions.get(sid);
  if (!s) return null;
  if (s.expires < Date.now()) { sessions.delete(sid); return null; }
  s.expires = Date.now() + SESSION_TTL_MS;
  return s;
}

// Middleware: endpoints that spend Meteomatics credits need a signed-in session.
function requireCredentials(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: 'credentials_required' });
  req.mmAuthHeader = s.authHeader;
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [sid, s] of sessions) if (s.expires < now) sessions.delete(sid);
}, 10 * 60 * 1000).unref();

// Light brute-force guard: max 10 attempts / 5 min per client IP
const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter(t => now - t < 5 * 60 * 1000);
  list.push(now);
  attempts.set(ip, list);
  return list.length > 10;
}

// Verify credentials with a tiny Meteomatics request (200 = valid, 401/403 = invalid)
function verifyCredentials(authHeader) {
  return new Promise((resolve, reject) => {
    const r = https.get('https://api.meteomatics.com/now/t_2m:C/47.4,9.4/json', {
      headers: { Authorization: authHeader }
    }, (resp) => {
      resp.resume();
      resp.on('end', () => resolve(resp.statusCode));
    });
    r.setTimeout(15000, () => r.destroy(new Error('Timed out contacting Meteomatics')));
    r.on('error', reject);
  });
}

app.post('/api/credentials', async (req, res) => {
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password ||
      username.length > 200 || password.length > 200 || username.includes(':')) {
    return res.status(400).json({ error: 'Enter a valid Meteomatics username and password.' });
  }
  const authHeader = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
  try {
    const status = await verifyCredentials(authHeader);
    if (status === 401 || status === 403) {
      return res.status(401).json({ error: 'Meteomatics rejected these credentials.' });
    }
    // Only an explicit 200 proves the credentials work; anything else (429, 404,
    // redirects, 5xx, ...) is an unverified upstream response, so no session is issued.
    if (status !== 200) {
      return res.status(502).json({ error: `Could not verify credentials: unexpected response from Meteomatics (${status}). Try again later.` });
    }
  } catch (e) {
    return res.status(502).json({ error: 'Could not reach the Meteomatics API.' });
  }
  const prev = parseCookies(req)[SESSION_COOKIE];
  if (prev) sessions.delete(prev);
  const sid = crypto.randomBytes(32).toString('hex');
  sessions.set(sid, { authHeader, user: username, expires: Date.now() + SESSION_TTL_MS });
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie',
    `${SESSION_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure ? '; Secure' : ''}`);
  res.json({ ok: true, user: username });
});

app.get('/api/credentials', (req, res) => {
  const s = getSession(req);
  res.json({ authenticated: !!s, user: s ? s.user : null });
});

app.delete('/api/credentials', (req, res) => {
  const sid = parseCookies(req)[SESSION_COOKIE];
  if (sid) sessions.delete(sid);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

// Serve the dashboard at the root path (express.static has no index.html to serve,
// so a bare GET / would otherwise 404 — which fails the Apache deploy health check).
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'severe-weather-alerts.html'));
});

// Severe NWS alerts as GeoJSON features (polygon geometry where NWS provides it)
const SEVERE_EVENTS = new Set([
  'Tornado Warning', 'Severe Thunderstorm Warning',
  'Tornado Watch', 'Severe Thunderstorm Watch',
  'Flash Flood Warning', 'Flash Flood Watch',
  'Hurricane Warning', 'Hurricane Watch',
  'Tropical Storm Warning', 'Tropical Storm Watch',
  'Extreme Wind Warning', 'Dust Storm Warning'
]);

async function fetchSevereAlerts() {
  const url = 'https://api.weather.gov/alerts/active?status=actual&message_type=alert';
  const data = await new Promise((resolve, reject) => {
    https.get(url, {
      headers: { 'User-Agent': 'SevereWeatherApp/1.0', Accept: 'application/geo+json' }
    }, (resp) => {
      let body = '';
      resp.on('data', c => body += c);
      resp.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
  return (data.features || []).filter(f => SEVERE_EVENTS.has(f.properties?.event));
}

// NWS Active Alerts — returns GeoJSON FeatureCollection with polygon geometry
app.get('/api/alerts', async (req, res) => {
  try {
    res.json({ type: 'FeatureCollection', features: await fetchSevereAlerts() });
  } catch (error) {
    console.error('Alerts API error:', error);
    res.status(500).json({ error: error.message });
  }
});

// WMS proxy — adds the visitor's Basic Auth server-side so tiles never carry credentials
app.get('/api/wms', requireCredentials, async (req, res) => {
  try {

    const query = { ...req.query };
    if (!query.TIME && !query.time) {
      // Round down to the nearest hour for a valid Meteomatics time slot
      const now = new Date();
      now.setMinutes(0, 0, 0);
      query.TIME = now.toISOString().replace('.000Z', 'Z');
    }
    const params = new URLSearchParams(query).toString();
    const targetUrl = `https://api.meteomatics.com/wms?${params}`;
    console.log('WMS proxy →', targetUrl);

    const proxyReq = https.get(targetUrl, {
      headers: { Authorization: req.mmAuthHeader }
    }, (proxyRes) => {
      console.log('WMS proxy ←', proxyRes.statusCode);
      if (proxyRes.statusCode !== 200) {
        let body = '';
        proxyRes.on('data', c => body += c);
        proxyRes.on('end', () => console.log('WMS error body:', body));
      }
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', (err) => {
      console.error('WMS proxy error:', err.message);
      res.status(502).end();
    });
  } catch (error) {
    console.error('WMS proxy error:', error);
    res.status(500).end();
  }
});

// NOTE: the former GET /api/weather/map endpoint was removed — it returned
// Meteomatics credentials embedded in a WMS URL directly to the browser.
// The UI uses the server-side /api/wms proxy (above), which keeps credentials
// on the server. Do not reintroduce a client-facing URL containing credentials.

// US utility-scale solar farms >= 150 MW AC capacity
const SOLAR_FARMS = [
  // California
  {n:"Topaz Solar Farm",lat:35.3686,lon:-120.0326,st:"CA",mw:585.9},
  {n:"Solar Star 1",lat:34.8142,lon:-118.3890,st:"CA",mw:314.4},
  {n:"Desert Sunlight 300",lat:33.8236,lon:-115.3941,st:"CA",mw:313.7},
  {n:"Stateline Solar",lat:35.5871,lon:-115.4285,st:"CA",mw:299.5},
  {n:"Solar Star 2",lat:34.8297,lon:-118.4412,st:"CA",mw:279.5},
  {n:"McCoy Solar Energy",lat:33.7037,lon:-114.7648,st:"CA",mw:270.6},
  {n:"Mount Signal Solar V",lat:32.6683,lon:-115.5597,st:"CA",mw:252.3},
  {n:"California Valley Solar Ranch",lat:35.3175,lon:-119.9257,st:"CA",mw:250.0},
  {n:"Oberon Solar",lat:33.7257,lon:-115.3752,st:"CA",mw:250.0},
  {n:"AV Solar Ranch One",lat:34.7921,lon:-118.4351,st:"CA",mw:241.5},
  {n:"Arlington Energy Center II",lat:33.7066,lon:-114.7858,st:"CA",mw:233.0},
  {n:"Blythe Mesa Solar II",lat:33.5755,lon:-114.7394,st:"CA",mw:223.6},
  {n:"Imperial Valley Solar",lat:32.6757,lon:-115.5965,st:"CA",mw:206.7},
  {n:"RE Tranquillity",lat:36.5709,lon:-120.3994,st:"CA",mw:205.3},
  {n:"Great Valley Solar",lat:36.5853,lon:-120.3839,st:"CA",mw:200.0},
  {n:"Wright Solar Park",lat:37.0189,lon:-120.9619,st:"CA",mw:200.0},
  {n:"Golden Field Solar III",lat:34.8301,lon:-118.3711,st:"CA",mw:192.0},
  {n:"RE Garland",lat:34.8222,lon:-118.5280,st:"CA",mw:180.0},
  {n:"Centinela Solar",lat:32.6908,lon:-115.6441,st:"CA",mw:170.0},
  {n:"Rancho Seco Solar II",lat:38.3479,lon:-121.1119,st:"CA",mw:160.0},
  {n:"Solar Gen 2",lat:33.0856,lon:-115.4715,st:"CA",mw:155.1},
  {n:"Springbok Solar Farm 2",lat:35.2488,lon:-117.9736,st:"CA",mw:155.0},
  {n:"CA Flats Solar 150",lat:35.8299,lon:-120.2949,st:"CA",mw:150.0},
  {n:"Mustang Two",lat:36.2035,lon:-119.9006,st:"CA",mw:150.0},
  // Nevada
  {n:"Copper Mountain Solar 3",lat:35.8818,lon:-114.9655,st:"NV",mw:255.0},
  {n:"Copper Mountain Solar 5",lat:35.7718,lon:-114.9767,st:"NV",mw:250.0},
  {n:"Silver State Solar South",lat:35.6079,lon:-115.3373,st:"NV",mw:250.0},
  {n:"Moapa Southern Paiute",lat:36.5259,lon:-114.7546,st:"NV",mw:250.0},
  {n:"Techren Solar II",lat:35.8677,lon:-114.9556,st:"NV",mw:200.0},
  // Arizona
  {n:"Agua Caliente Solar",lat:32.9814,lon:-113.4980,st:"AZ",mw:290.0},
  {n:"Mesquite Solar 1",lat:33.3454,lon:-112.9238,st:"AZ",mw:170.0},
  {n:"Sun Streams",lat:33.3543,lon:-112.8393,st:"AZ",mw:158.0},
  {n:"Mesquite Solar 3",lat:33.3409,lon:-112.9507,st:"AZ",mw:154.0},
  {n:"Sun Streams 2",lat:33.3192,lon:-112.8167,st:"AZ",mw:150.0},
  // Texas
  {n:"2W Permian Solar",lat:32.0929,lon:-102.5771,st:"TX",mw:420.0},
  {n:"Roadrunner Solar TX",lat:31.2139,lon:-102.1992,st:"TX",mw:410.0},
  {n:"Prospero Solar",lat:32.3066,lon:-102.8582,st:"TX",mw:303.6},
  {n:"Titan Solar TX",lat:31.6783,lon:-104.4587,st:"TX",mw:260.0},
  {n:"Greasewood Solar",lat:31.0383,lon:-102.4580,st:"TX",mw:255.0},
  {n:"Taygete Energy",lat:31.1829,lon:-103.1612,st:"TX",mw:255.0},
  {n:"Phoebe Solar",lat:31.8362,lon:-102.8770,st:"TX",mw:250.0},
  {n:"Prospero Solar II",lat:32.2694,lon:-102.8749,st:"TX",mw:250.0},
  {n:"Samson Solar III",lat:33.4424,lon:-95.3022,st:"TX",mw:250.0},
  {n:"RE Maplewood",lat:30.9825,lon:-102.2495,st:"TX",mw:250.0},
  {n:"Sun Valley Solar TX",lat:31.8541,lon:-97.0237,st:"TX",mw:250.0},
  {n:"Pisgah Ridge Solar",lat:31.8819,lon:-96.4727,st:"TX",mw:250.0},
  {n:"Misae Solar",lat:34.3867,lon:-100.1531,st:"TX",mw:240.0},
  {n:"Fighting Jays Solar",lat:29.3470,lon:-95.7318,st:"TX",mw:227.5},
  {n:"Long Draw Solar",lat:32.7738,lon:-101.6235,st:"TX",mw:225.0},
  {n:"Azure Sky Solar",lat:32.9960,lon:-99.6181,st:"TX",mw:225.0},
  {n:"Blue Jay Solar I",lat:30.7145,lon:-96.0773,st:"TX",mw:210.0},
  {n:"Holstein 1 Solar",lat:32.0884,lon:-100.1711,st:"TX",mw:204.4},
  {n:"Taygete II Energy",lat:31.1491,lon:-103.0939,st:"TX",mw:203.8},
  {n:"Brazoria County Solar",lat:29.1840,lon:-95.7547,st:"TX",mw:203.0},
  {n:"Brazoria West",lat:29.2073,lon:-95.6558,st:"TX",mw:200.0},
  {n:"ANSON Solar",lat:32.7979,lon:-99.9150,st:"TX",mw:200.0},
  {n:"Corazon Energy",lat:27.6568,lon:-99.2318,st:"TX",mw:200.0},
  {n:"Rambler Solar",lat:31.5252,lon:-100.6277,st:"TX",mw:200.0},
  {n:"Impact Solar 1",lat:33.4335,lon:-95.3893,st:"TX",mw:198.5},
  {n:"Midway Solar TX",lat:31.0096,lon:-102.2165,st:"TX",mw:182.0},
  {n:"Aragorn Solar",lat:31.7228,lon:-104.4506,st:"TX",mw:180.0},
  {n:"Castle Gap Solar",lat:31.2600,lon:-102.2830,st:"TX",mw:180.0},
  {n:"Upton County Solar",lat:31.2588,lon:-102.2613,st:"TX",mw:157.5},
  {n:"RE Roserock",lat:30.9940,lon:-103.2994,st:"TX",mw:157.5},
  {n:"Buckthorn Westex",lat:31.0808,lon:-102.8393,st:"TX",mw:154.0},
  {n:"CED Crane Solar",lat:31.2571,lon:-102.3238,st:"TX",mw:152.5},
  // Alabama
  {n:"Muscle Shoals Solar",lat:34.7661,lon:-87.9202,st:"AL",mw:227.0},
  // Colorado
  {n:"Neptune Energy Center",lat:38.3322,lon:-104.4186,st:"CO",mw:325.0},
  {n:"Thunder Wolf Energy",lat:38.1708,lon:-104.3824,st:"CO",mw:248.0},
  {n:"Bighorn Solar 1",lat:38.1926,lon:-104.5991,st:"CO",mw:240.0},
  {n:"Sun Mountain Solar 1",lat:38.1727,lon:-104.5243,st:"CO",mw:200.0},
  // Georgia
  {n:"Cool Springs Solar",lat:30.7424,lon:-84.6628,st:"GA",mw:213.0},
  {n:"Twiggs Solar",lat:32.5821,lon:-83.5108,st:"GA",mw:204.0},
  {n:"Hickory Park Solar",lat:31.2910,lon:-84.1309,st:"GA",mw:195.5},
  // Virginia
  {n:"Pleinmont Solar 2",lat:38.2343,lon:-77.7541,st:"VA",mw:240.0},
  {n:"Skipjack Solar",lat:37.3806,lon:-77.1876,st:"VA",mw:175.0},
  {n:"Highlander Solar",lat:38.2547,lon:-77.7538,st:"VA",mw:165.0},
  // Illinois
  {n:"Prairie Wolf Solar",lat:39.5505,lon:-87.9778,st:"IL",mw:200.0},
  // Indiana
  {n:"Riverstart Solar Park",lat:40.0452,lon:-85.0514,st:"IN",mw:200.0},
];

app.get('/api/solar-locations', (req, res) => {
  res.json(SOLAR_FARMS);
});

// Current solar power output from Meteomatics for key US solar regions
app.get('/api/solar-power', requireCredentials, async (req, res) => {
  try {

    const regions = [
      { name: 'Mojave Desert, CA',   lat: 35.05,  lon: -117.50 },
      { name: 'Sonoran Desert, AZ',  lat: 33.45,  lon: -112.07 },
      { name: 'West Texas',          lat: 31.50,  lon: -102.50 },
      { name: 'Southern Nevada',     lat: 35.80,  lon: -115.00 },
      { name: 'SE Colorado',         lat: 38.17,  lon: -104.40 },
      { name: 'SE United States',    lat: 32.50,  lon:  -83.50 },
    ];

    const locStr = regions.map(r => `${r.lat},${r.lon}`).join('+');
    const now = new Date();
    now.setMinutes(0, 0, 0);
    const timeStr = now.toISOString().replace('.000Z', 'Z');
    // Returns kW output per 1 MW installed — divide by 10 to get capacity factor %
    const param = 'solar_power_installed_capacity_1_tilt_25_orientation_180_tracking_type_fixed:kW';
    const url = `https://api.meteomatics.com/${timeStr}/${param}/${locStr}/json`;

    const data = await new Promise((resolve, reject) => {
      https.get(url, { headers: { Authorization: req.mmAuthHeader } }, (resp) => {
        let body = '';
        resp.on('data', c => body += c);
        resp.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
      }).on('error', reject);
    });

    const coords = data.data?.[0]?.coordinates ?? [];
    const results = regions.map((r, i) => {
      const val = coords[i]?.dates?.[0]?.value ?? null;
      return {
        name: r.name,
        lat: r.lat,
        lon: r.lon,
        kw: val,
        // capacity factor %: 1000 kW = 1 MW installed, val/10 = CF%
        cf: val != null ? Math.round(val / 10) : null,
      };
    }).sort((a, b) => (b.kw ?? -1) - (a.kw ?? -1));

    res.json({ results, timestamp: timeStr });
  } catch (error) {
    console.error('Solar power API error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Carto's free basemap tiles now return "API KEY REQUIRED" watermark tiles, so the GIF
// basemap is built from Esri's keyless dark layers: dark-gray base + dark hillshade
// (terrain relief) + dark-gray reference (borders, roads, place names).
// Set BASEMAP_TILE_URL (placeholders {z} {x} {y}) to replace the whole stack with a single
// tile source of your own, e.g. one that needs an API key.
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const BASEMAP_LAYERS = process.env.BASEMAP_TILE_URL
  ? [{ url: process.env.BASEMAP_TILE_URL, alpha: 1 }]
  : [
      { url: `${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, alpha: 1 },
      { url: `${ESRI}/Elevation/World_Hillshade_Dark/MapServer/tile/{z}/{y}/{x}`, alpha: 1, blend: 'overlay' },
      { url: `${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, alpha: 1 },
    ];
const BASEMAP_ATTRIBUTION = process.env.BASEMAP_ATTRIBUTION || 'Basemap © Esri';

// Fetch and stitch basemap tiles into a canvas cropped to a lat/lon bbox
async function buildBasemap(minLat, minLon, maxLat, maxLon, W, H) {
  const https = require('https');
  const { createCanvas, loadImage } = require('canvas');
  const TILE = 256;
  // Pick zoom so we get roughly W/256 tiles across, capped at 8
  const lonExtent = maxLon - minLon;
  const ZOOM = Math.max(1, Math.min(8, Math.round(Math.log2(W / TILE * 360 / lonExtent))));

  function latLonToTile(lat, lon) {
    const n = Math.pow(2, ZOOM);
    const x = Math.floor((lon + 180) / 360 * n);
    const lr = lat * Math.PI / 180;
    const y = Math.floor((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n);
    return { x, y };
  }
  function lonToPx(lon, x0) { return ((lon + 180) / 360 * Math.pow(2, ZOOM) - x0) * TILE; }
  function latToPx(lat, y0) {
    const lr = lat * Math.PI / 180;
    return ((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * Math.pow(2, ZOOM) - y0) * TILE;
  }

  const tl = latLonToTile(maxLat, minLon);
  const br = latLonToTile(minLat, maxLon);

  const fetchTile = (template, z, x, y) => new Promise((resolve, reject) => {
    const url = template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    https.get(url, {
      headers: { 'User-Agent': 'SevereWeatherApp/1.0' }
    }, (resp) => {
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error(`basemap tile ${resp.statusCode}`)); }
      const chunks = [];
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });

  const stitchW = (br.x - tl.x + 1) * TILE;
  const stitchH = (br.y - tl.y + 1) * TILE;
  const stitch = createCanvas(stitchW, stitchH);
  const sCtx = stitch.getContext('2d');
  sCtx.fillStyle = '#0d1117';
  sCtx.fillRect(0, 0, stitchW, stitchH);

  // Fetch every layer's tiles in parallel, then composite them in layer order
  const layerTiles = await Promise.all(BASEMAP_LAYERS.map(async layer => {
    const jobs = [];
    for (let tx = tl.x; tx <= br.x; tx++) {
      for (let ty = tl.y; ty <= br.y; ty++) {
        const px = (tx - tl.x) * TILE, py = (ty - tl.y) * TILE;
        jobs.push(fetchTile(layer.url, ZOOM, tx, ty)
          .then(async buf => ({ px, py, img: await loadImage(buf) }))
          .catch(() => null));
      }
    }
    return (await Promise.all(jobs)).filter(Boolean);
  }));
  BASEMAP_LAYERS.forEach((layer, i) => {
    sCtx.globalAlpha = layer.alpha;
    sCtx.globalCompositeOperation = layer.blend || 'source-over';
    layerTiles[i].forEach(t => sCtx.drawImage(t.img, t.px, t.py));
  });
  sCtx.globalAlpha = 1;
  sCtx.globalCompositeOperation = 'source-over';

  // Crop stitch to exact bbox, scale to output dimensions
  const sx = lonToPx(minLon, tl.x), sy = latToPx(maxLat, tl.y);
  const sw = lonToPx(maxLon, tl.x) - sx, sh = latToPx(minLat, tl.y) - sy;
  const out = createCanvas(W, H);
  const oCtx = out.getContext('2d');
  oCtx.drawImage(stitch, sx, sy, sw, sh, 0, 0, W, H);
  return out;
}

// 48-hour animated GIF of a WMS layer
app.get('/api/animation', requireCredentials, async (req, res) => {
  const {
    layer   = 'precip_1h:mm',
    // Overlay stack, bottom to top, e.g. "wind,precipitation,solar,storms".
    // Omitted -> just `layer` (backwards compatible).
    stack   = '',
    source  = 'mm-us1k',
    width   = 800,
    height  = 500,
    // CONUS bbox: minLat,minLon,maxLat,maxLon for WMS 1.3.0
    bbox    = '24,-126,50,-65',
    hours   = 48,
    delay   = 12  // centiseconds per frame (12 = ~8 fps)
  } = req.query;

  const { createCanvas, loadImage } = require('canvas');
  const GifEncoder = require('gif-encoder-2');

  const W = parseInt(width), H = parseInt(height), N = Math.min(parseInt(hours), 48);

  // Only these names may be requested (WMS layers map to Meteomatics parameters)
  const WMS_LAYERS = { precipitation: layer, wind: 'wind_speed_10m:kmh' };
  const KNOWN = new Set([...Object.keys(WMS_LAYERS), 'solar', 'storms']);
  let layerStack = String(stack).split(',').map(x => x.trim()).filter(x => KNOWN.has(x));
  if (!layerStack.length) layerStack = ['precipitation'];
  layerStack = [...new Set(layerStack)];
  const wmsNames = layerStack.filter(n => WMS_LAYERS[n]);

  const fetchFrame = (wmsLayer, isoTime) => new Promise((resolve, reject) => {
    const params = new URLSearchParams({
      SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetMap',
      LAYERS: wmsLayer, STYLES: '', FORMAT: 'image/png', TRANSPARENT: 'false',
      WIDTH: W, HEIGHT: H, CRS: 'EPSG:4326', BBOX: bbox,
      TIME: isoTime, ...(source !== 'mix' ? { source } : {})
    });
    https.get(`https://api.meteomatics.com/wms?${params}`, {
      headers: { Authorization: req.mmAuthHeader }
    }, (resp) => {
      const chunks = [];
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => {
        if (resp.statusCode !== 200) return reject(new Error(`WMS ${resp.statusCode}`));
        resolve(Buffer.concat(chunks));
      });
    }).on('error', reject);
  });

  // Round start time down to nearest hour
  const start = new Date();
  start.setMinutes(0, 0, 0);

  // Parse bbox: "minLat,minLon,maxLat,maxLon"
  const [minLat, minLon, maxLat, maxLon] = bbox.split(',').map(Number);

  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Content-Disposition', `attachment; filename="weather-${layerStack.join('-')}-48h.gif"`);

  // Octree quantiser keeps small isolated colours (the logo's turquoise) that the
  // default neuquant averages into the surrounding blues.
  const encoder = new GifEncoder(W, H, 'octree');
  encoder.setDelay(parseInt(delay) * 10);
  encoder.setRepeat(0);
  encoder.createReadStream().pipe(res);
  encoder.start();

  // Build basemap once — reused for every frame
  console.log('Building basemap...');
  const basemap = await buildBasemap(minLat, minLon, maxLat, maxLon, W, H);

  // Meteomatics logo (top-right), rasterised once at the exact size we draw it so it
  // stays sharp. The SVG ships in mm units, so rewrite width/height to pixels.
  let logo = null;
  try {
    const lw = Math.max(110, Math.round(W * 0.16));
    const lh = Math.round(lw * 34.0157 / 96.378);
    const svg = require('fs').readFileSync(path.join(__dirname, 'meteomatics-logo.svg'), 'utf8')
      .replace('width="34mm"', `width="${lw}"`).replace('height="12mm"', `height="${lh}"`);
    logo = { img: await loadImage(Buffer.from(svg)), w: lw, h: lh };
  } catch (e) {
    console.error('Logo load failed:', e.message);
  }

  // Vector overlays (solar farms, storm warnings) are placed with Web Mercator so they
  // line up with the basemap tiles.
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  const projX = (lon) => (lon - minLon) / (maxLon - minLon) * W;
  const projY = (lat) => (merc(maxLat) - merc(lat)) / (merc(maxLat) - merc(minLat)) * H;

  let alertFeatures = [];
  if (layerStack.includes('storms')) {
    try { alertFeatures = (await fetchSevereAlerts()).filter(f => f.geometry); }
    catch (e) { console.error('GIF alerts fetch failed:', e.message); }
  }
  const solarVisible = layerStack.includes('solar')
    ? SOLAR_FARMS.filter(f => f.lat >= minLat && f.lat <= maxLat && f.lon >= minLon && f.lon <= maxLon)
    : [];

  const ALERT_COLORS = [
    [/tornado warning/i, '#ef4444'], [/severe thunderstorm warning/i, '#f97316'],
    [/flash flood warning/i, '#22c55e'], [/tornado watch/i, '#facc15'],
    [/severe thunderstorm watch/i, '#fb923c'], [/flash flood watch/i, '#4ade80'],
    [/hurricane warning/i, '#dc2626'], [/hurricane watch/i, '#f87171'],
  ];
  const alertColor = (ev) => (ALERT_COLORS.find(([re]) => re.test(ev)) || [0, '#94a3b8'])[1];

  function drawStorms(frameTime) {
    alertFeatures.forEach(f => {
      // Only show alerts that are still in effect at this frame's time
      const exp = f.properties.expires ? new Date(f.properties.expires).getTime() : Infinity;
      if (exp <= frameTime.getTime()) return;
      const color = alertColor(f.properties.event || '');
      const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates]
        : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
      polys.forEach(poly => {
        ctx.beginPath();
        poly.forEach(ring => ring.forEach(([lon, lat], i) => {
          const x = projX(lon), y = projY(lat);
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }));
        ctx.closePath();
        ctx.globalAlpha = 0.25; ctx.fillStyle = color; ctx.fill('evenodd');
        ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
      });
    });
  }

  function drawSolar() {
    solarVisible.forEach(f => {
      const r = Math.max(3, Math.min(9, f.mw / 100));
      ctx.beginPath();
      ctx.arc(projX(f.lon), projY(f.lat), r, 0, Math.PI * 2);
      ctx.globalAlpha = 0.35; ctx.fillStyle = '#fbbf24'; ctx.fill();
      ctx.globalAlpha = 1; ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 1.5; ctx.stroke();
    });
  }

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 14px sans-serif';

  for (let i = 0; i < N; i++) {
    const frameTime = new Date(start.getTime() + i * 3600 * 1000);
    const isoTime = frameTime.toISOString().replace('.000Z', 'Z');
    try {
      const imgs = {};
      await Promise.all(wmsNames.map(async n => {
        imgs[n] = await loadImage(await fetchFrame(WMS_LAYERS[n], isoTime));
      }));

      // Basemap first, then the requested overlays in the user's stacking order
      ctx.drawImage(basemap, 0, 0, W, H);
      layerStack.forEach(n => {
        if (imgs[n]) {
          ctx.globalAlpha = 0.7;
          ctx.drawImage(imgs[n], 0, 0, W, H);
          ctx.globalAlpha = 1;
        } else if (n === 'solar') drawSolar();
        else if (n === 'storms') drawStorms(frameTime);
      });

      // Logo, top-right
      if (logo) {
        const m = 16;
        ctx.drawImage(logo.img, W - logo.w - m, m, logo.w, logo.h);
      }

      // Timestamp label
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(8, H - 28, 220, 22);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(frameTime.toUTCString().slice(0, 25), 12, H - 11);

      // Basemap attribution (bottom-right)
      ctx.font = '11px sans-serif';
      const aw = ctx.measureText(BASEMAP_ATTRIBUTION).width + 12;
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(W - aw - 8, H - 24, aw, 18);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(BASEMAP_ATTRIBUTION, W - aw - 2, H - 11);
      ctx.font = 'bold 14px sans-serif';

      encoder.addFrame(ctx);
      console.log(`Frame ${i + 1}/${N} OK`);
    } catch (err) {
      console.error(`Frame ${i} failed (${isoTime}):`, err.message);
    }
  }
  encoder.finish();
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    app: 'Severe Weather Alerts Map'
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`\n🌩️  Severe Weather Alerts Map`);
  console.log(`📊 Running at http://localhost:${PORT}`);
  console.log(`🗺️  Map: http://localhost:${PORT}/severe-weather-alerts.html`);
  console.log(`\n✅ Features:`);
  console.log(`   • Real-time NOAA SPC alerts`);
  console.log(`   • Meteomatics weather visualization`);
  console.log(`   • Interactive alert dashboard\n`);
});
