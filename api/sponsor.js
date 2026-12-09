// Sponsorseite: Link per Mail anfordern und eigene Statistik lesen (ohne Kundendaten).
const crypto = require("crypto");
const S = require("./_shared.js");

const dec = (v) => !v ? undefined
  : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)]))
  : v.arrayValue ? (v.arrayValue.values || []).map(dec)
  : S.fieldValue(v);

async function list(key) {
  const r = await S.fsFetch("bluefix_sync/" + key);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error("Firestore " + r.status);
  return dec((await r.json()).fields?.data) || [];
}

// Signatur: gilt nur für diesen Sponsor und seine aktuelle E-Mail.
const sign = (id, mail, exp) => crypto.createHmac("sha256", "sponsor:" + process.env.FIREBASE_SERVICE_ACCOUNT)
  .update(`${id}|${mail}|${exp}`).digest("base64url");
const mailOf = (s) => String(s.email || "").trim().toLowerCase();

async function requestLink(email) {
  const hits = (await list("bluefix_team_sponsoren")).filter((s) => !s.geloescht && mailOf(s) === email);
  for (const s of hits) {
    const lock = "bluefix_sync/sponsorlink_" + encodeURIComponent(s.id);
    const r = await S.fsFetch(lock);
    const last = r.ok ? Number(S.fieldValue((await r.json()).fields?.at)) || 0 : 0;
    if (Date.now() - last < 5 * 60000) continue; // höchstens eine Mail alle 5 Minuten
    await S.fsFetch(lock, { method: "PATCH", body: JSON.stringify({ fields: { at: { integerValue: String(Date.now()) } } }) });
    const exp = Date.now() + 30 * 864e5;
    const link = `https://blue-fix.ch/werbepartner#t=${encodeURIComponent(s.id)}.${exp}.${sign(s.id, email, exp)}`;
    await S.sendMail(email, "BlueFix - Dein Sponsor-Link",
      `Hallo ${s.name}\n\nHier siehst du deine Statistik:\n${link}\n\nDer Link gilt 30 Tage. Bitte gib ihn nicht weiter.` + S.MAIL_FOOTER);
  }
}

// Einladung: Das Panel legt Empfänger und Text in der Datenbank ab, hier kommt nur die Zufalls-ID an.
// So kann niemand von aussen beliebige Mails über diese Adresse verschicken.
async function invite(id) {
  if (!/^[0-9a-f]{32}$/.test(id)) return false;
  const path = "bluefix_sync/sponsorinvite_" + id;
  const r = await S.fsFetch(path);
  if (!r.ok) return false;
  const d = dec({ mapValue: { fields: (await r.json()).fields } });
  const claim = await S.fsFetch(path + "?currentDocument.exists=true", { method: "DELETE" });
  if (!claim.ok || !S.checkEmail(d.email) || !(Date.now() - d.at < 10 * 60000)) return false;
  await S.sendMail(d.email, "BlueFix - Dein Werbepartner-Bereich",
    String(d.text).slice(0, 3000) + "\n\nHier meldest du dich mit dieser E-Mail-Adresse an:\nhttps://blue-fix.ch/werbepartner" + S.MAIL_FOOTER);
  return true;
}

async function stats(token) {
  const [id, exp, sig] = String(token).split(".");
  const s = (await list("bluefix_team_sponsoren")).find((x) => x.id === id && !x.geloescht);
  if (!s || !mailOf(s) || !(Number(exp) > Date.now())) return null;
  const a = Buffer.from(String(sig)), b = Buffer.from(sign(id, mailOf(s), exp));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const names = [s.name, ...(s.alteNamen || [])], codes = [s.code, ...(s.alteCodes || [])];
  const mine = (o) => o && (names.includes(o.partner) ||
    codes.includes(String(o.partnerCode || "").toUpperCase()) || codes.includes(String(o.rabattCode || "").toUpperCase()));
  const own = (await list("bluefix_team_orders")).filter((o) => o && o.typ === "kunde" && mine(o));
  const ids = new Set(own.map((o) => o.id));
  const ai = (await list("bluefix_ai_orders")).filter((o) => o && o.id && mine(o) && o.status !== "abgesagt" &&
    !(o.status === "uebernommen" && o.orderId && ids.has(o.orderId)));
  const all = own.concat(ai);
  const offen = own.filter((o) => (o.repStatus || "angenommen") !== "fertig").length +
    ai.filter((o) => ["neu", "kontaktiert"].includes(o.status || "neu")).length;
  const prov = (o) => {
    const alt = (s.verlauf || []).find((h) => (o.createdAt || 0) < h.bis);
    return Number(alt ? alt.wert : s.provision) || 0;
  };
  return {
    name: s.name, code: s.code, prozent: s.prozent, anzahl: all.length, offen, fertig: all.length - offen,
    umsatz: all.reduce((n, o) => n + (Number(o.preis) || 0), 0),
    provision: all.reduce((n, o) => n + prov(o), 0)
  };
}

module.exports = async (req, res) => {
  S.cors(res);
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  try {
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
    if (body?.invite) {
      const sent = await invite(String(body.invite));
      return res.status(sent ? 200 : 400).json({ ok: sent });
    }
    if (body?.token) {
      const data = await stats(body.token);
      return data ? res.status(200).json({ ok: true, data }) : res.status(401).json({ ok: false });
    }
    const email = String(body?.email || "").trim().toLowerCase();
    if (!S.checkEmail(email)) return res.status(400).json({ ok: false });
    await requestLink(email);
    return res.status(200).json({ ok: true }); // gleiche Antwort, ob die Adresse bekannt ist oder nicht
  } catch (e) {
    console.error("sponsor:", e.message);
    return res.status(500).json({ ok: false });
  }
};
module.exports.config = { maxDuration: 30 };
