import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDue } from '../src/plugins/scheduler.js';

/**
 * Faelligkeit geplanter Posts, insbesondere die Zeitzonen.
 *
 * Hintergrund: Ohne Zeitzonen-Angabe rechnet croner in der Zeitzone des
 * Prozesses. Die Container laufen auf UTC, also haette "Taeglich um 9:00"
 * im Winter um 10:00 und im Sommer um 11:00 deutscher Zeit gepostet.
 *
 * Diese Tests geben die Zeitzone deshalb immer ausdruecklich mit und
 * verlassen sich nie auf die des Rechners - sonst waeren sie auf einem
 * deutschen Entwicklungsrechner gruen und im UTC-Container trotzdem falsch.
 */

/** Unix-Sekunden fuer eine Wanduhrzeit in einer bestimmten Zeitzone. */
function sekunden(text, zone) {
  const alsUtc = Date.parse(`${text}:00Z`);
  const teile = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    })
      .formatToParts(new Date(alsUtc))
      .map((p) => [p.type, p.value]),
  );
  const stunde = teile.hour === '24' ? '00' : teile.hour;
  const alsZone = Date.parse(
    `${teile.year}-${teile.month}-${teile.day}T${stunde}:${teile.minute}:00Z`,
  );
  return Math.floor((alsUtc + (alsUtc - alsZone)) / 1000);
}

const cronPost = (felder = {}) => ({ id: 1, cron: '0 9 * * *', ...felder });

// --- Wiederkehrende Posts und Zeitzonen -----------------------------------

test('Taeglich um 9:00 Berliner Zeit wird um 9:00 Berliner Zeit faellig', () => {
  const post = cronPost({ timezone: 'Europe/Berlin' });
  const kurzDavor = sekunden('2026-12-28T08:59', 'Europe/Berlin');
  const punkt = sekunden('2026-12-28T09:00', 'Europe/Berlin');

  assert.equal(isDue(post, kurzDavor), false, 'zu frueh ausgeloest');
  assert.equal(isDue(post, punkt), true, 'nicht zum Zeitpunkt ausgeloest');
});

test('Die Zeitzone des Prozesses aendert nichts am Ergebnis', () => {
  // Genau der gemeldete Fehler: Der Container laeuft auf UTC. Waere die
  // Prozess-Zeitzone massgeblich, wuerde der Post eine Stunde zu spaet
  // faellig - also erst um 10:00 deutscher Zeit.
  const post = cronPost({ timezone: 'Europe/Berlin' });
  const punkt = sekunden('2026-12-28T09:00', 'Europe/Berlin');

  const vorher = process.env.TZ;
  try {
    for (const tz of ['UTC', 'Europe/Berlin', 'America/New_York', 'Asia/Tokyo']) {
      process.env.TZ = tz;
      assert.equal(isDue(post, punkt), true, `in Prozess-Zeitzone ${tz} nicht faellig`);
      assert.equal(
        isDue(post, sekunden('2026-12-28T08:59', 'Europe/Berlin')),
        false,
        `in Prozess-Zeitzone ${tz} zu frueh faellig`,
      );
    }
  } finally {
    if (vorher === undefined) delete process.env.TZ;
    else process.env.TZ = vorher;
  }
});

test('Sommerzeit wird mitgerechnet', () => {
  // Im Sommer liegt Berlin zwei Stunden vor UTC statt einer. Eine fest
  // verdrahtete Stunde Versatz waere ein halbes Jahr lang falsch.
  const post = cronPost({ timezone: 'Europe/Berlin' });
  assert.equal(isDue(post, sekunden('2026-07-15T09:00', 'Europe/Berlin')), true);
  assert.equal(isDue(post, sekunden('2026-07-15T08:59', 'Europe/Berlin')), false);
});

test('Jede Zeitzone bekommt ihre eigene 9 Uhr', () => {
  // Der Fall mit mehreren Servern auf einer Installation: Tokio und Berlin
  // haben beide "taeglich um 9:00", meinen aber verschiedene Momente.
  const tokio = cronPost({ id: 2, timezone: 'Asia/Tokyo' });
  const berlin = cronPost({ id: 3, timezone: 'Europe/Berlin' });
  const neunInTokio = sekunden('2026-12-28T09:00', 'Asia/Tokyo');

  assert.equal(isDue(tokio, neunInTokio), true, 'Tokio nicht zur eigenen 9 Uhr faellig');
  assert.equal(isDue(berlin, neunInTokio), false, 'Berlin zur Tokioter 9 Uhr faellig');
});

test('Ohne gespeicherte Zeitzone greift der Standard', () => {
  // Posts von vor dieser Aenderung haben keine Zeitzone. Sie muessen weiter
  // funktionieren, nicht stillschweigend ausfallen.
  const alt = cronPost({ timezone: null });
  assert.equal(isDue(alt, sekunden('2026-12-28T09:00', 'Europe/Berlin'), 'Europe/Berlin'), true);
  assert.equal(isDue(alt, sekunden('2026-12-28T09:00', 'Asia/Tokyo'), 'Asia/Tokyo'), true);
});

test('Eine kaputte Zeitzone legt den Scheduler nicht lahm', () => {
  // Faellt ein einzelner Post aus, duerfen die anderen weiterlaufen.
  const kaputt = cronPost({ timezone: 'Mittelerde/Auenland' });
  assert.equal(isDue(kaputt, sekunden('2026-12-28T09:00', 'Europe/Berlin')), false);
});

test('Ein ungueltiger Cron-Ausdruck wird abgefangen', () => {
  assert.equal(isDue(cronPost({ cron: 'jeden zweiten Dienstag' }), 1799000000), false);
});

test('Ein bereits gelaufener Post wird nicht doppelt faellig', () => {
  const punkt = sekunden('2026-12-28T09:00', 'Europe/Berlin');
  const gelaufen = cronPost({ timezone: 'Europe/Berlin', last_run_at: punkt });
  assert.equal(isDue(gelaufen, punkt), false, 'zweimal am selben Slot faellig');
  // Am naechsten Tag aber wieder.
  assert.equal(isDue(gelaufen, sekunden('2026-12-29T09:00', 'Europe/Berlin')), true);
});

// --- Einmalige Posts ------------------------------------------------------

test('Ein einmaliger Post wird genau zu seinem Zeitpunkt faellig', () => {
  // Hier steckt keine Zeitzone drin: der Zeitstempel ist bereits eindeutig,
  // umgerechnet im Browser des Nutzers.
  const ts = sekunden('2026-12-27T10:35', 'Europe/Berlin');
  const post = { id: 4, run_at: ts, cron: null };

  assert.equal(isDue(post, ts - 60), false);
  assert.equal(isDue(post, ts), true);
  assert.equal(isDue(post, ts + 60), true, 'verpasster Post wird nicht nachgeholt');
});

test('Ein einmaliger Post ignoriert die Zeitzone des Prozesses', () => {
  const ts = sekunden('2026-12-27T10:35', 'Europe/Berlin');
  const post = { id: 5, run_at: ts, cron: null };

  const vorher = process.env.TZ;
  try {
    for (const tz of ['UTC', 'Asia/Tokyo']) {
      process.env.TZ = tz;
      assert.equal(isDue(post, ts - 60), false, `in ${tz} zu frueh`);
      assert.equal(isDue(post, ts), true, `in ${tz} nicht faellig`);
    }
  } finally {
    if (vorher === undefined) delete process.env.TZ;
    else process.env.TZ = vorher;
  }
});

test('Ein Post ohne Zeitplan und ohne Zeitpunkt ist nie faellig', () => {
  assert.equal(isDue({ id: 6, cron: null, run_at: null }, 1799000000), false);
});
