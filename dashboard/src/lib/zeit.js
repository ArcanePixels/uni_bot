/**
 * Umrechnung zwischen Eingabefeld und Unix-Zeitstempel.
 *
 * Liegt getrennt von der Komponente, damit sich die Rechnung testen laesst -
 * eine Datei mit JSX kann Node nicht ohne Weiteres importieren.
 *
 * Hintergrund: `datetime-local` liefert "2026-12-27T10:35" ohne Zeitzone.
 * Wer das mit `new Date(...)` auswertet, bekommt die Zeitzone des
 * auswertenden Rechners - in einer Server-Action also die des Containers,
 * und der laeuft auf UTC. Aus 10:35 wurde so 11:35, im Sommer 12:35.
 * Deshalb wird hier immer mit einer ausdruecklichen Zeitzone gerechnet.
 */

/** Zeitzone dieses Browsers, z. B. "Europe/Berlin". Leer, wenn unbekannt. */
export function eigeneZeitzone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

/** Gibt es diese Zeitzone? */
export function zeitzoneGueltig(name) {
  if (typeof name !== 'string' || !name) return false;
  try {
    new Intl.DateTimeFormat('de-DE', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/**
 * Unix-Sekunden -> Wert fuer ein `datetime-local`-Feld, in einer Zeitzone.
 *
 * `toISOString()` waere falsch (liefert UTC, das Feld deutet seinen Wert aber
 * als Ortszeit), und die lokalen Getter waeren es, sobald der Post in einer
 * anderen Zone gemeint ist als der Browser steht: die angezeigte Zeit
 * spraenge beim Bearbeiten um den Versatz.
 */
export function tsFuerEingabe(ts, zone) {
  if (!ts) return '';
  try {
    const teile = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: zone || undefined,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
        .formatToParts(new Date(ts * 1000))
        .map((p) => [p.type, p.value]),
    );
    // hour kann "24" sein (Mitternacht in en-CA) - das Feld will "00".
    const stunde = teile.hour === '24' ? '00' : teile.hour;
    return `${teile.year}-${teile.month}-${teile.day}T${stunde}:${teile.minute}`;
  } catch {
    return '';
  }
}

/** Erkennt "2026-12-27T10:35" bzw. "...:10:35:00" - sonst nichts. */
const EINGABE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(:\d{2})?$/;

/**
 * `datetime-local`-Wert + Zeitzone -> Unix-Sekunden.
 *
 * Ohne Zone gilt die des Browsers; das passt, solange nichts anderes
 * gewaehlt ist.
 *
 * Mit Zone wird zweimal korrigiert, und das ist noetig: Der Versatz einer
 * Zone haengt vom Zeitpunkt ab (Sommerzeit). Misst man ihn an der falschen
 * Stelle, landet man im falschen Halbjahr. Beispiel 29.03.2026, 01:30 in
 * Berlin: als UTC gelesen ist das 03:30 Berliner Zeit, also schon nach dem
 * Sprung - der dort gemessene Versatz betraegt zwei Stunden statt einer, und
 * das Ergebnis laege eine Stunde daneben. Die zweite Runde misst am bereits
 * korrigierten Zeitpunkt und trifft damit die richtige Seite der Umstellung.
 */
export function eingabeZuTs(wert, zone) {
  if (typeof wert !== 'string' || !EINGABE.test(wert)) return NaN;
  if (!zone) {
    const ts = new Date(wert).getTime();
    return Number.isFinite(ts) ? Math.floor(ts / 1000) : NaN;
  }

  const alsUtc = Date.parse(`${wert.slice(0, 16)}:00Z`);
  if (!Number.isFinite(alsUtc)) return NaN;

  /** Wie weit liegt die Zone zu diesem Zeitpunkt vor UTC (in Millisekunden)? */
  const versatzBei = (zeit) => {
    const abgelesen = tsFuerEingabe(zeit / 1000, zone);
    return abgelesen ? Date.parse(`${abgelesen}:00Z`) - zeit : NaN;
  };

  const ersterVersatz = versatzBei(alsUtc);
  if (!Number.isFinite(ersterVersatz)) return NaN;
  const zweiterVersatz = versatzBei(alsUtc - ersterVersatz);
  if (!Number.isFinite(zweiterVersatz)) return NaN;

  return Math.floor((alsUtc - zweiterVersatz) / 1000);
}

/** Aktuelle Uhrzeit in einer Zone - macht die Auswahl greifbar. */
export function uhrzeitIn(zone) {
  try {
    return new Date().toLocaleTimeString('de-DE', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Auswahl der Zeitzonen.
 *
 * Normalerweise passt die des Browsers - wer aber den Server aus dem Urlaub
 * oder einem anderen Land betreut, will die Zeiten trotzdem fuer seine
 * Community setzen. Eine kurze Liste gaengiger Zonen statt der ueber 400,
 * die der Browser kennt.
 */
export const ZEITZONEN = [
  'Europe/Berlin',
  'Europe/Vienna',
  'Europe/Zurich',
  'Europe/London',
  'Europe/Lisbon',
  'Europe/Athens',
  'Europe/Moscow',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Bangkok',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Auckland',
  'UTC',
];

/** Die eigene Zone zuerst, danach die Liste ohne Dopplung. */
export function zeitzonenAuswahl(eigene) {
  const rest = ZEITZONEN.filter((z) => z !== eigene);
  return eigene ? [eigene, ...rest] : rest;
}
