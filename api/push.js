// Vercel-Funktion: sendet OneSignal-Pushes an jerome und/oder thierry.
// Der REST API Key liegt NUR als Umgebungsvariable ONESIGNAL_REST_API_KEY auf Vercel,
// nie im Code und nie in der Webseite.

const APP_ID = process.env.ONESIGNAL_APP_ID || '640d8e83-51d5-45df-9225-07fb6ff37912';
const FB_PROJECT = process.env.FIREBASE_PROJECT_ID || 'bluefix-2255';
const FB_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyCKLqJ-YW_PQ0MRFHQLMZaKWaPc28ScSE8';
const USERS = ['jerome', 'thierry'];
const EXTRA = (process.env.PUSH_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const ORIGINS = ['https://blue-fix.ch', 'https://www.blue-fix.ch', ...EXTRA];

// einfache Bremse gegen Missbrauch (pro Server-Instanz)
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 40;
}

async function pushIdOf(user) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + FB_PROJECT +
    '/databases/(default)/documents/bluefix_push_ids/' + user + '?key=' + FB_API_KEY;
  const r = await fetch(url);
  if (!r.ok) return null;
  const d = await r.json();
  return (d && d.fields && d.fields.pushId && d.fields.pushId.stringValue) || null;
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  let allowed = false;
  try {
    allowed = ORIGINS.includes(origin) || (!!origin && new URL(origin).host === req.headers.host);
  } catch (e) {}
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.status(allowed ? 204 : 403).end();

  const key = (process.env.ONESIGNAL_REST_API_KEY || '').trim();
  if (req.method === 'GET') return res.status(200).json({ ok: true, configured: !!key });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!allowed) return res.status(403).json({ error: 'origin' });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
  if (tooMany(ip)) return res.status(429).json({ error: 'rate' });
  if (!key) return res.status(500).json({ error: 'key_missing' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'body' });

  const to = [...new Set((Array.isArray(body.to) ? body.to : []).filter(u => USERS.includes(u)))];
  const title = String(body.title || '').trim().slice(0, 80);
  const text = String(body.text || '').trim().slice(0, 300);
  if (!to.length || !title || !text) return res.status(400).json({ error: 'fields' });

  try {
    const ids = (await Promise.all(to.map(pushIdOf))).filter(Boolean);
    if (!ids.length) return res.status(200).json({ ok: true, sent: 0, reason: 'no_subscription' });

    const r = await fetch('https://api.onesignal.com/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Key ' + key },
      body: JSON.stringify({
        app_id: APP_ID,
        include_subscription_ids: ids,
        headings: { en: title },
        contents: { en: text }
      })
    });
    if (!r.ok) {
      const status = r.status >= 400 && r.status < 500 ? r.status : 502;
      return res.status(status).json({ error: 'onesignal_' + r.status });
    }
    return res.status(200).json({ ok: true, sent: ids.length });
  } catch (e) {
    return res.status(502).json({ error: 'network' });
  }
}
