import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  eingabeZuTs,
  tsFuerEingabe,
  zeitzoneGueltig,
  zeitzonenAuswahl,
  ZEITZONEN,
} from '../src/lib/zeit.js';

/**
 * Der gemeldete Fehler: Eingetragene 10:35 wurden zu 11:35.
 *
 * Ursache war, dass "2026-12-27T10:35" ohne Zeitzone auf dem Server
 * ausgewertet wurde, und der Container laeuft auf UTC. Diese Tests sichern,
 * dass die Umrechnung ausschliesslich von der angegebenen Zeitzone abhaengt
 * und nie von der des Rechners, auf dem sie laeuft.
 */

/** Wie die Zeit einem Menschen in dieser Zone angezeigt wuerde. */
const zeigt = (ts, zone) =>
  new Date(ts * 1000).toLocaleString('de-DE', {
    timeZone: zone,
    dateStyle: 'short',
    timeStyle: 'short',
  });

test('Die eingegebene Uhrzeit bleibt die eingegebene Uhrzeit', () => {
  // Genau der gemeldete Fall.
  const ts = eingabeZuTs('2026-12-27T10:35', 'Europe/Berlin');
  assert.ok(zeigt(ts, 'Europe/Berlin').endsWith('10:35'), zeigt(ts, 'Europe/Berlin'));
});

test('Die Zeitzone des Rechners aendert das Ergebnis nicht', () => {
  // Waere die Prozess-Zeitzone massgeblich, kaeme in UTC 11:35 heraus -
  // das war der Fehler.
  const vorher = process.env.TZ;
  try {
    const werte = new Set();
    for (const tz of ['UTC', 'Europe/Berlin', 'America/New_York', 'Asia/Tokyo']) {
      process.env.TZ = tz;
      werte.add(eingabeZuTs('2026-12-27T10:35', 'Europe/Berlin'));
    }
    assert.equal(werte.size, 1, `verschiedene Ergebnisse je Rechner-Zeitzone: ${[...werte]}`);
  } finally {
    if (vorher === undefined) delete process.env.TZ;
    else process.env.TZ = vorher;
  }
});

test('Sommerzeit wird mitgerechnet', () => {
  // Im Sommer liegt Berlin zwei Stunden vor UTC statt einer. Eine feste
  // Stundenzahl im Code waere ein halbes Jahr lang falsch.
  // Geprueft wird nur die Uhrzeit: wie viele Stellen der Tag bekommt,
  // entscheidet die Laufzeit und gehoert nicht zur Rechnung.
  for (const [wert, erwartet] of [
    ['2026-07-15T10:35', '10:35'],
    ['2026-12-27T10:35', '10:35'],
  ]) {
    const ts = eingabeZuTs(wert, 'Europe/Berlin');
    assert.ok(
      zeigt(ts, 'Europe/Berlin').endsWith(erwartet),
      `${wert} ergab ${zeigt(ts, 'Europe/Berlin')}`,
    );
  }
});

test('Jede Zeitzone ergibt ihren eigenen Zeitpunkt', () => {
  const berlin = eingabeZuTs('2026-12-27T10:35', 'Europe/Berlin');
  const tokio = eingabeZuTs('2026-12-27T10:35', 'Asia/Tokyo');
  assert.notEqual(berlin, tokio, 'verschiedene Zonen, gleicher Zeitstempel');
  assert.ok(zeigt(tokio, 'Asia/Tokyo').endsWith('10:35'), zeigt(tokio, 'Asia/Tokyo'));
});

test('Hin und zurueck ergibt denselben Wert', () => {
  // Beim Bearbeiten wird der gespeicherte Zeitstempel wieder ins Feld
  // geschrieben. Verschoebe sich die Zeit dabei, wanderte sie bei jedem
  // Speichern weiter.
  const faelle = [
    ['2026-12-27T10:35', 'Europe/Berlin'],
    ['2026-07-15T10:35', 'Europe/Berlin'],
    ['2026-12-27T00:00', 'Europe/Berlin'], // Mitternacht
    ['2026-12-27T23:59', 'Asia/Tokyo'],
    ['2026-12-27T10:35', 'America/New_York'],
    ['2026-12-27T10:35', 'Pacific/Auckland'],
    ['2026-12-27T10:35', 'UTC'],
  ];
  for (const [wert, zone] of faelle) {
    const ts = eingabeZuTs(wert, zone);
    assert.equal(tsFuerEingabe(ts, zone), wert, `${wert} in ${zone} verschoben`);
  }
});

test('Die Umstellung auf Sommerzeit verschiebt nichts', () => {
  // In der Nacht zum 29.03.2026 springt die Uhr von 2:00 auf 3:00.
  // Direkt davor und danach muss die Rechnung stimmen.
  for (const wert of ['2026-03-29T01:30', '2026-03-29T04:30']) {
    const ts = eingabeZuTs(wert, 'Europe/Berlin');
    assert.equal(tsFuerEingabe(ts, 'Europe/Berlin'), wert, `${wert} verschoben`);
  }
});

test('Ohne Zeitzone gilt die des Rechners', () => {
  // Rueckfall, wenn der Browser keine Zone meldet.
  const ts = eingabeZuTs('2026-12-27T10:35', '');
  assert.ok(Number.isFinite(ts), 'kein gueltiger Zeitstempel');
});

test('Leere und unsinnige Eingaben ergeben keinen Zeitstempel', () => {
  assert.ok(Number.isNaN(eingabeZuTs('', 'Europe/Berlin')));
  assert.ok(Number.isNaN(eingabeZuTs('kein Datum', 'Europe/Berlin')));
  assert.equal(tsFuerEingabe(null, 'Europe/Berlin'), '');
  assert.equal(tsFuerEingabe(0, 'Europe/Berlin'), '');
});

test('Eine erfundene Zeitzone wird erkannt', () => {
  assert.equal(zeitzoneGueltig('Europe/Berlin'), true);
  assert.equal(zeitzoneGueltig('UTC'), true);
  assert.equal(zeitzoneGueltig('Mittelerde/Auenland'), false);
  assert.equal(zeitzoneGueltig(''), false);
  assert.equal(zeitzoneGueltig(null), false);
});

test('Alle angebotenen Zeitzonen gibt es wirklich', () => {
  // Eine falsch geschriebene Zone in der Liste waere erst beim Speichern
  // aufgefallen - und der Nutzer haette nicht gewusst, warum.
  for (const z of ZEITZONEN) {
    assert.equal(zeitzoneGueltig(z), true, `unbekannte Zeitzone in der Liste: ${z}`);
  }
});

test('Die eigene Zeitzone steht oben und nur einmal', () => {
  const liste = zeitzonenAuswahl('Europe/Berlin');
  assert.equal(liste[0], 'Europe/Berlin');
  assert.equal(liste.filter((z) => z === 'Europe/Berlin').length, 1, 'doppelt in der Liste');

  // Eine Zone, die nicht in der Liste steht, wird ergaenzt statt verschluckt.
  const exotisch = zeitzonenAuswahl('Africa/Nairobi');
  assert.equal(exotisch[0], 'Africa/Nairobi');
  assert.equal(exotisch.length, ZEITZONEN.length + 1);
});
