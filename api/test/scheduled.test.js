import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ensureSchema } from '@allrounder/shared/schema';
import { createApp } from '../src/app.js';

/**
 * Geplante Posts: Bearbeiten und Zeitzonen.
 *
 * Hintergrund: Eine eingegebene Uhrzeit wurde auf dem Server umgerechnet
 * statt beim Nutzer. Da die Container auf UTC laufen, wurde aus 10:35
 * eine Stunde spaeter. Der Zeitstempel kommt jetzt fertig aus dem Browser,
 * und die Zeitzone steht am Post - sonst waere "taeglich um 9:00" fuer
 * jeden ausserhalb der Server-Zeitzone falsch.
 */

const TOKEN = 'test-token-1234567890';
let server, base;
const db = new Database(':memory:');

before(async () => {
  ensureSchema(db);
  server = createApp(db, TOKEN).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.close();
});

const auth = () => ({ Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' });
const sende = (methode, pfad, body) =>
  fetch(`${base}${pfad}`, { method: methode, headers: auth(), body: JSON.stringify(body) });

/** Legt einen Post an und gibt seine ID zurueck. */
async function anlegen(felder) {
  const res = await sende('POST', '/api/guilds/g1/scheduled', {
    channelId: 'c1',
    content: 'Hallo',
    ...felder,
  });
  // Erst lesen, dann pruefen: ein Body laesst sich nur einmal auslesen, und
  // in der Zusicherung gelesen waere er fuer die Rueckgabe schon verbraucht.
  const text = await res.text();
  assert.equal(res.status, 201, `Anlegen fehlgeschlagen: ${text}`);
  return JSON.parse(text).id;
}

const lesen = (id) => db.prepare('SELECT * FROM scheduled_posts WHERE id = ?').get(id);

// --- Zeitzone -------------------------------------------------------------

test('Die Zeitzone wird am Post gespeichert', async () => {
  const id = await anlegen({ cron: '0 9 * * *', timezone: 'Asia/Tokyo' });
  assert.equal(lesen(id).timezone, 'Asia/Tokyo');
});

test('Ohne Zeitzone bleibt das Feld leer', async () => {
  // Aeltere Dashboards schicken nichts mit - der Bot nimmt dann seinen
  // Standard. Ein Fehler waere hier falsch.
  const id = await anlegen({ cron: '0 9 * * *' });
  assert.equal(lesen(id).timezone, null);
});

test('Eine erfundene Zeitzone wird abgewiesen', async () => {
  // Ungeprueft laege der Unsinn in der Datenbank und der Scheduler stolperte
  // erst Stunden spaeter darueber - der Post bliebe stumm.
  const res = await sende('POST', '/api/guilds/g1/scheduled', {
    channelId: 'c1',
    content: 'Hallo',
    cron: '0 9 * * *',
    timezone: 'Mittelerde/Auenland',
  });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Zeitzone/);
});

test('Ein fertiger Zeitstempel wird unveraendert gespeichert', async () => {
  // Der Browser hat 10:35 Berliner Zeit bereits umgerechnet. Die API darf
  // daran nichts mehr drehen - genau das war der gemeldete Fehler.
  const ts = 1798364100; // 27.12.2026, 10:35 in Europe/Berlin
  const id = await anlegen({ runAt: ts, timezone: 'Europe/Berlin' });
  assert.equal(lesen(id).run_at, ts);
  assert.equal(
    new Date(ts * 1000).toLocaleString('de-DE', {
      timeZone: 'Europe/Berlin',
      dateStyle: 'short',
      timeStyle: 'short',
    }),
    '27.12.26, 10:35',
  );
});

// --- Bearbeiten -----------------------------------------------------------

test('Der Text laesst sich aendern', async () => {
  const id = await anlegen({ cron: '0 9 * * *' });
  const res = await sende('PATCH', `/api/guilds/g1/scheduled/${id}`, {
    content: 'Neuer Text',
  });
  assert.equal(res.status, 200);
  assert.equal(lesen(id).content, 'Neuer Text');
});

test('Nicht mitgeschickte Felder bleiben stehen', async () => {
  const id = await anlegen({ cron: '0 9 * * *', timezone: 'Europe/Berlin' });
  await sende('PATCH', `/api/guilds/g1/scheduled/${id}`, { content: 'Nur der Text' });
  const p = lesen(id);
  assert.equal(p.channel_id, 'c1', 'Kanal verloren');
  assert.equal(p.cron, '0 9 * * *', 'Zeitplan verloren');
  assert.equal(p.timezone, 'Europe/Berlin', 'Zeitzone verloren');
});

test('Vom Zeitplan auf einen Zeitpunkt umstellen leert den Zeitplan', async () => {
  // Beides gleichzeitig waere mehrdeutig - der Bot wuesste nicht, was gilt.
  const id = await anlegen({ cron: '0 9 * * *' });
  await sende('PATCH', `/api/guilds/g1/scheduled/${id}`, { runAt: 1799000000 });
  const p = lesen(id);
  assert.equal(p.cron, null);
  assert.equal(p.run_at, 1799000000);
});

test('Vom Zeitpunkt auf einen Zeitplan umstellen leert den Zeitpunkt', async () => {
  const id = await anlegen({ runAt: 1799000000 });
  await sende('PATCH', `/api/guilds/g1/scheduled/${id}`, { cron: '0 18 * * *' });
  const p = lesen(id);
  assert.equal(p.run_at, null);
  assert.equal(p.cron, '0 18 * * *');
});

test('Ein neuer Zeitpunkt macht einen gelaufenen Post wieder aktiv', async () => {
  // Einmalige Posts werden nach dem Senden deaktiviert. Wer danach einen
  // neuen Zeitpunkt setzt, will ihn erneut senden - ohne das Zuruecksetzen
  // haette man bearbeitet und es waere trotzdem nichts passiert.
  const id = await anlegen({ runAt: 1799000000 });
  db.prepare('UPDATE scheduled_posts SET enabled = 0, last_run_at = ? WHERE id = ?')
    .run(1799000000, id);

  await sende('PATCH', `/api/guilds/g1/scheduled/${id}`, { runAt: 1799500000 });
  const p = lesen(id);
  assert.equal(p.enabled, 1, 'Post blieb deaktiviert');
  assert.equal(p.last_run_at, null, 'alter Lauf nicht zurueckgesetzt');
});

test('Ein leerer Text wird abgewiesen', async () => {
  const id = await anlegen({ cron: '0 9 * * *' });
  const res = await sende('PATCH', `/api/guilds/g1/scheduled/${id}`, { content: '   ' });
  assert.equal(res.status, 400);
  assert.equal(lesen(id).content, 'Hallo', 'Text trotz Fehler ueberschrieben');
});

test('Ein Post eines fremden Servers laesst sich nicht aendern', async () => {
  // Sonst koennte ein Admin die Posts eines anderen Servers umschreiben.
  const id = await anlegen({ cron: '0 9 * * *' });
  const res = await sende('PATCH', `/api/guilds/g2/scheduled/${id}`, {
    content: 'Fremdzugriff',
  });
  assert.equal(res.status, 404);
  assert.equal(lesen(id).content, 'Hallo', 'fremder Server konnte aendern');
});

test('Ein unbekannter Post gibt 404', async () => {
  const res = await sende('PATCH', '/api/guilds/g1/scheduled/999999', { content: 'X' });
  assert.equal(res.status, 404);
});

test('Bearbeiten ohne Token ist nicht moeglich', async () => {
  const id = await anlegen({ cron: '0 9 * * *' });
  const res = await fetch(`${base}/api/guilds/g1/scheduled/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'Ohne Token' }),
  });
  assert.equal(res.status, 401);
  assert.equal(lesen(id).content, 'Hallo');
});
