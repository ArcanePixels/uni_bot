'use client';

import { useState, useTransition } from 'react';
import { Clock, Plus, Check, Alert } from './Icons.js';
import {
  eigeneZeitzone,
  tsFuerEingabe,
  eingabeZuTs,
  uhrzeitIn,
  zeitzonenAuswahl,
} from '@/lib/zeit.js';

// Gaengige Zeitpläne, damit niemand Cron-Syntax lernen muss.
const PRESETS = [
  { value: '0 9 * * *', label: 'Täglich um 9:00' },
  { value: '0 18 * * *', label: 'Täglich um 18:00' },
  { value: '0 9 * * 1', label: 'Montags um 9:00' },
  { value: '0 20 * * 5', label: 'Freitags um 20:00' },
  { value: '0 * * * *', label: 'Jede volle Stunde' },
  { value: '__custom', label: 'Eigener Cron-Ausdruck…' },
];

function describeCron(cron) {
  const hit = PRESETS.find((p) => p.value === cron);
  return hit ? hit.label : cron;
}

function formatTs(ts) {
  if (!ts) return '–';
  return new Date(ts * 1000).toLocaleString('de-DE', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export function ScheduledPosts({
  guildId,
  posts,
  channels,
  createAction,
  updateAction,
  deleteAction,
}) {
  // null = Formular legt neu an, sonst der Post, der bearbeitet wird.
  const [bearbeitet, setBearbeitet] = useState(null);
  const [mode, setMode] = useState('cron');
  const [preset, setPreset] = useState(PRESETS[0].value);
  const [zone, setZone] = useState(eigeneZeitzone());
  const [status, setStatus] = useState(null);
  const [pending, startTransition] = useTransition();

  const zonen = zeitzonenAuswahl(eigeneZeitzone());

  // Erzwingt ein frisches Formular beim Wechsel zwischen Eintraegen - sonst
  // blieben die alten Eingaben stehen, weil React dasselbe <form> weiternutzt.
  const formKey = bearbeitet ? `edit-${bearbeitet.id}` : 'neu';

  function starteBearbeiten(p) {
    setStatus(null);
    setBearbeitet(p);
    setMode(p.cron ? 'cron' : 'once');
    if (p.cron) setPreset(PRESETS.some((x) => x.value === p.cron) ? p.cron : '__custom');
    // Die am Post gespeicherte Zone gewinnt: sonst wuerde das blosse Oeffnen
    // des Formulars die Zeiten stillschweigend auf die eigene Zone umbiegen.
    setZone(p.timezone || eigeneZeitzone());
    // Damit das Formular im Blick ist, wenn die Liste weit unten steht.
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function abbrechen() {
    setBearbeitet(null);
    setMode('cron');
    setPreset(PRESETS[0].value);
    setZone(eigeneZeitzone());
    setStatus(null);
  }

  function submit(formData) {
    setStatus(null);
    // Die Uhrzeit MUSS hier im Browser umgerechnet werden, nicht in der
    // Server-Action: `datetime-local` liefert "2026-12-27T10:35" ohne
    // Zeitzone, und `new Date(...)` deutet das in der Zeitzone des
    // auswertenden Rechners. Der Container laeuft auf UTC - aus 10:35
    // wurde so 11:35 (im Sommer zwei Stunden).
    const lokal = String(formData.get('runAt') ?? '');
    if (lokal) formData.set('runAtTs', String(eingabeZuTs(lokal, zone)));
    // Die gewaehlte Zone gilt fuer beide Sorten: beim Zeitpunkt fuer die
    // Umrechnung oben, beim Zeitplan fuer die spaetere Auswertung im Bot.
    formData.set('timezone', zone);

    const ziel = bearbeitet;
    startTransition(async () => {
      const res = ziel
        ? await updateAction(guildId, ziel.id, formData)
        : await createAction(guildId, formData);
      setStatus(res);
      if (res?.ok && ziel) abbrechen();
    });
  }

  function remove(id) {
    setStatus(null);
    startTransition(async () => {
      const res = await deleteAction(guildId, id);
      setStatus(res);
      // Den gerade geloeschten Post nicht weiter im Formular halten.
      if (res?.ok && bearbeitet?.id === id) abbrechen();
    });
  }

  const channelName = (id) => channels.find((c) => c.id === id)?.name ?? `Unbekannt (${id})`;

  return (
    <>
      {status?.ok && (
        <div className="notice success">
          <Check width={15} height={15} />
          <div>Gespeichert.</div>
        </div>
      )}
      {status && !status.ok && (
        <div className="notice error">
          <Alert width={15} height={15} />
          <div>{status.error}</div>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <span className="icon"><Plus width={17} height={17} /></span>
          <div>
            <h2>{bearbeitet ? 'Post bearbeiten' : 'Neuen Post planen'}</h2>
            <p className="desc">
              {bearbeitet
                ? `Eintrag ${bearbeitet.id} ändern.`
                : 'Einmalig zu einem Zeitpunkt oder wiederkehrend.'}
            </p>
          </div>
        </div>
        <form action={submit} key={formKey}>
          <div className="field">
            <label>Kanal</label>
            <select
              name="channelId"
              required
              defaultValue={bearbeitet ? bearbeitet.channel_id : ''}
            >
              <option value="" disabled>
                Bitte wählen…
              </option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Text</label>
            <textarea
              name="content"
              required
              placeholder="Was soll gepostet werden?"
              defaultValue={bearbeitet?.content ?? ''}
            />
          </div>

          <div className="field">
            <label>Wann</label>
            <div className="row" style={{ marginBottom: 10 }}>
              <label className="switch shrink">
                <input
                  type="radio"
                  name="mode"
                  value="cron"
                  checked={mode === 'cron'}
                  onChange={() => setMode('cron')}
                />
                <span>Wiederkehrend</span>
              </label>
              <label className="switch shrink">
                <input
                  type="radio"
                  name="mode"
                  value="once"
                  checked={mode === 'once'}
                  onChange={() => setMode('once')}
                />
                <span>Einmalig</span>
              </label>
              <span className="spacer" />
            </div>

            {mode === 'cron' ? (
              <>
                <select value={preset} onChange={(e) => setPreset(e.target.value)}>
                  {PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
                {preset === '__custom' ? (
                  <input
                    type="text"
                    name="cron"
                    placeholder="0 9 * * *"
                    style={{ marginTop: 8 }}
                    defaultValue={bearbeitet?.cron ?? ''}
                    required
                  />
                ) : (
                  <input type="hidden" name="cron" value={preset} />
                )}
              </>
            ) : (
              <input
                type="datetime-local"
                name="runAt"
                required
                defaultValue={tsFuerEingabe(bearbeitet?.run_at, zone)}
              />
            )}
          </div>

          <div className="field">
            <label>Zeitzone</label>
            <select value={zone} onChange={(e) => setZone(e.target.value)}>
              {zonen.map((z) => (
                <option key={z} value={z}>
                  {z === eigeneZeitzone() ? `${z} (deine)` : z}
                  {uhrzeitIn(z) ? ` – gerade ${uhrzeitIn(z)}` : ''}
                </option>
              ))}
            </select>
            <div className="help">
              Die angegebene Uhrzeit gilt in dieser Zeitzone – unabhängig davon, wo der
              Server steht. Normalerweise passt deine eigene; umstellen lohnt sich, wenn
              die Community in einer anderen Zeitzone lebt.
            </div>
          </div>

          <div className="row">
            <button type="submit" disabled={pending}>
              {bearbeitet ? <Check width={14} height={14} /> : <Plus width={14} height={14} />}
              {pending ? 'Speichere…' : bearbeitet ? 'Änderungen speichern' : 'Post anlegen'}
            </button>
            {bearbeitet && (
              <button type="button" className="ghost" onClick={abbrechen} disabled={pending}>
                Abbrechen
              </button>
            )}
          </div>
        </form>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="icon"><Clock width={17} height={17} /></span>
          <div>
            <h2>Geplante Posts</h2>
            <p className="desc">{posts.length === 0 ? 'Noch nichts angelegt.' : `${posts.length} Eintrag${posts.length === 1 ? '' : 'e'}.`}</p>
          </div>
        </div>
        {posts.length === 0 ? (
          <div className="empty">
            <Clock width={26} height={26} />
            Noch keine Posts geplant.
          </div>
        ) : (
          <div className="table-wrap"><table>
            <thead>
              <tr>
                <th>Kanal</th>
                <th>Text</th>
                <th>Zeitplan</th>
                <th>Zuletzt</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {posts.map((p) => (
                <tr key={p.id} className={bearbeitet?.id === p.id ? 'aktiv' : undefined}>
                  <td className="nowrap">#{channelName(p.channel_id)}</td>
                  <td style={{ maxWidth: 260 }}>
                    {p.content.length > 70 ? `${p.content.slice(0, 70)}…` : p.content}
                  </td>
                  <td className="nowrap">
                    {p.cron ? (
                      <span className="badge accent">{describeCron(p.cron)}</span>
                    ) : (
                      <span className="badge">einmalig · {formatTs(p.run_at)}</span>
                    )}
                    {p.timezone && <span className="dim"> · {p.timezone}</span>}
                    {!p.enabled && <span className="badge"> erledigt</span>}
                  </td>
                  <td className="dim nowrap">{formatTs(p.last_run_at)}</td>
                  <td className="nowrap">
                    <span style={{ display: 'inline-flex', gap: 8 }}>
                      <button
                        className="ghost small"
                        onClick={() => starteBearbeiten(p)}
                        disabled={pending}
                      >
                        Bearbeiten
                      </button>
                      <button
                        className="danger small"
                        onClick={() => remove(p.id)}
                        disabled={pending}
                      >
                        Löschen
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
