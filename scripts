// Schickt Jerome und Thierry Push-Nachrichten für alles, was Aufmerksamkeit braucht:
// Rechnungen, Termine, Kundenaufträge, KI-Aufträge und Bewertungsanfragen.
// Läuft per GitHub Actions (täglich) – auch wenn die App geschlossen ist.
import { initializeApp } from 'firebase/app';
import { getFirestore, doc, getDoc, setDoc } from 'firebase/firestore/lite';

const DAY = 864e5;
const ALL = ['jerome', 'thierry'];
const ONESIGNAL_APP_ID = '640d8e83-51d5-45df-9225-07fb6ff37912';
const DRY = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const KEY = process.env.ONESIGNAL_REST_API_KEY;
if (!KEY && !DRY) { console.error('ONESIGNAL_REST_API_KEY fehlt (GitHub Secret).'); process.exit(1); }

// ---- Einstellungen: pro Bereich ein-/ausschalten und Abstände anpassen ----
const OVERDUE_DAYS = 7;        // Rechnung gilt nach X Tagen als überfällig (wie in der App)
const ORDER_OPEN_DAYS = 7;     // Kundenauftrag gilt nach X Tagen ohne «Fertig» als liegengeblieben
const AI_WAIT_DAYS = 1;        // KI-Auftrag wartet seit X Tagen auf Antwort
const REVIEW_WAIT_DAYS = 2;    // wie in der App (REVIEW_WAIT_DAYS)
const ON = { rechnung: true, termin: true, auftrag: true, ki: true, bewertung: true };

const db = getFirestore(initializeApp({
  apiKey: 'AIzaSyCKLqJ-YW_PQ0MRFHQLMZaKWaPc28ScSE8',
  projectId: 'bluefix-2255'
}));

const now = Date.now();
const zurichDay = t => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Zurich' });
const today = zurichDay(now), tomorrow = zurichDay(now + DAY);
const age = t => Math.floor((now - (t || now)) / DAY);
const chf = n => 'CHF ' + (Number(n) || 0).toFixed(2);
const nm = o => [o.vorname, o.nachname].filter(Boolean).join(' ') || 'Kunde';

async function loadList(key) {
  const s = await getDoc(doc(db, 'bluefix_sync', key));
  const arr = s.exists() && Array.isArray(s.data().data) ? s.data().data : [];
  return arr.filter(x => x && x.id);
}

// Jede Kategorie liefert Einträge { key, to, one } und baut bei mehreren eine Sammelnachricht.
// every = Tage zwischen zwei Erinnerungen (null = nur einmal).
const CATEGORIES = [
  {
    id: 'rechnung', heading: 'BlueFix – Zahlung offen', every: 7,
    async items() {
      return (await loadList('bluefix_team_invoices'))
        .filter(i => !i.bezahlt && now > (i.faelligBis || ((i.createdAt || now) + OVERDUE_DAYS * DAY)))
        .map(i => ({ key: i.id, to: ALL, amount: Number(i.betrag) || 0,
          one: `${i.kunde}: ${chf(i.betrag)} seit ${age(i.createdAt)} Tagen offen.` }));
    },
    many: l => `${l.length} Rechnungen sind überfällig (zusammen ${chf(l.reduce((n, x) => n + x.amount, 0))}).`
  },
  {
    id: 'termin', heading: 'BlueFix – Termin', every: null,
    async items() {
      const out = [];
      for (const t of await loadList('bluefix_team_termine')) {
        const when = t.datum === today ? 'heute' : t.datum === tomorrow ? 'morgen' : null;
        if (!when) continue;
        const to = (!t.wer || t.wer === 'beide') ? ALL : [t.wer];
        out.push({ key: `termin_${t.id}_${t.datum}_${when}`, to,
          one: `${when === 'heute' ? 'Heute' : 'Morgen'}: ${t.titel || 'Termin'}${t.von ? ' um ' + t.von + ' Uhr' : ''}` });
      }
      return out;
    },
    many: l => l.map(x => x.one).join(' · ')
  },
  {
    id: 'auftrag', heading: 'BlueFix – Auftrag offen', every: 7,
    async items() {
      return (await loadList('bluefix_team_orders'))
        .filter(o => o.typ === 'kunde' && (o.repStatus || 'angenommen') !== 'fertig' && age(o.createdAt) >= ORDER_OPEN_DAYS)
        .map(o => ({ key: `auftrag_${o.id}`, to: ALL,
          one: `${nm(o)}: ${o.modell || 'Gerät'} seit ${age(o.createdAt)} Tagen noch nicht fertig.` }));
    },
    many: l => `${l.length} Kundenaufträge sind seit über ${ORDER_OPEN_DAYS} Tagen offen.`
  },
  {
    id: 'ki', heading: 'BlueFix – KI-Auftrag wartet', every: 2,
    async items() {
      return (await loadList('bluefix_ai_orders'))
        .filter(o => (o.status || 'neu') === 'neu' && age(o.createdAt) >= AI_WAIT_DAYS)
        .map(o => ({ key: `ki_${o.id}`, to: ALL,
          one: `${nm(o)}${o.modell ? ' · ' + o.modell : ''}: noch nicht bearbeitet.` }));
    },
    many: l => `${l.length} KI-Aufträge warten auf eine Antwort.`
  },
  {
    id: 'bewertung', heading: 'BlueFix – Bewertung anfragen', every: 7,
    async items() {
      return (await loadList('bluefix_team_orders'))
        .filter(o => o.typ === 'kunde' && o.repStatus === 'fertig' && !o.bewertung && (o.telefon || o.email)
          && age(o.statusUpdatedAt) >= REVIEW_WAIT_DAYS && age(o.statusUpdatedAt) < 60)
        .map(o => ({ key: `bewertung_${o.id}`, to: ALL,
          one: `${nm(o)}: seit ${age(o.statusUpdatedAt)} Tagen fertig – Bewertung anfragen.` }));
    },
    many: l => `${l.length} Kunden sind bereit für eine Bewertungsanfrage.`
  }
];

const pushIds = {};
async function pushIdOf(u) {
  if (!(u in pushIds)) {
    const s = await getDoc(doc(db, 'bluefix_push_ids', u));
    pushIds[u] = s.exists() && s.data().pushId ? s.data().pushId : null;
  }
  return pushIds[u];
}

let failed = false;
for (const cat of CATEGORIES) {
  if (!ON[cat.id]) continue;
  try {
    // Nur Einträge, bei denen die letzte Erinnerung lange genug her ist
    // (gleiche Sammlung wie in der App, damit nichts doppelt kommt).
    const due = [];
    for (const it of await cat.items()) {
      const ref = doc(db, 'bluefix_reminders', it.key);
      const s = await getDoc(ref);
      const last = s.exists() ? (s.data().lastSent || 0) : 0;
      if (last && (cat.every == null || now - last < cat.every * DAY - 2 * 36e5)) continue;
      due.push({ ...it, ref });
    }
    console.log(`[${cat.id}] ${due.length} zu erinnern.`);
    if (!due.length) continue;

    // Pro Empfänger-Gruppe eine Nachricht (z.B. Termin nur für Thierry)
    const groups = {};
    due.forEach(d => (groups[d.to.join(',')] ||= []).push(d));

    for (const [who, items] of Object.entries(groups)) {
      const text = items.length === 1 ? items[0].one : cat.many(items);
      console.log(`[${cat.id}] → ${who}: ${text}`);
      if (DRY) continue;

      const ids = [];
      for (const u of who.split(',')) { const id = await pushIdOf(u); if (id) ids.push(id); }
      if (!ids.length) { console.error(`[${cat.id}] Keine Push-IDs (App öffnen und Push erlauben).`); failed = true; continue; }

      const res = await fetch('https://api.onesignal.com/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Key ' + KEY },
        body: JSON.stringify({ app_id: ONESIGNAL_APP_ID, include_subscription_ids: ids,
          headings: { en: cat.heading }, contents: { en: text } })
      });
      if (!res.ok) { console.error('OneSignal-Fehler', res.status, await res.text()); failed = true; continue; }
      for (const d of items) await setDoc(d.ref, { lastSent: now, by: 'github-action' });
      console.log(`[${cat.id}] Push gesendet, Erinnerungen vermerkt.`);
    }
  } catch (e) {
    console.error(`[${cat.id}] Fehler:`, e);
    failed = true;
  }
}
if (DRY) console.log('DRY_RUN: es wurde nichts gesendet.');
process.exit(failed ? 1 : 0);
