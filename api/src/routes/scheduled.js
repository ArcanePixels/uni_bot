import { Router } from 'express';
import { now } from '@allrounder/shared';

/**
 * Prueft einen Zeitzonen-Namen, indem die Laufzeit ihn anwenden soll.
 * Unbekannte Namen wirft Intl mit RangeError zurueck. Ungeprueft landete
 * sonst Unsinn in der DB und der Scheduler stolperte erst Stunden spaeter
 * darueber - beim Speichern faellt es sofort auf.
 */
function zeitzoneGueltig(name) {
  if (typeof name !== 'string' || !name) return false;
  try {
    new Intl.DateTimeFormat('de-DE', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export function scheduledRoutes(db) {
  const router = Router();

  router.get('/:guildId/scheduled', (req, res) => {
    res.json(
      db
        .prepare('SELECT * FROM scheduled_posts WHERE guild_id = ? ORDER BY id DESC')
        .all(req.params.guildId),
    );
  });

  router.post('/:guildId/scheduled', (req, res) => {
    const { channelId, content, cron = null, runAt = null, timezone = null } = req.body ?? {};
    if (!channelId || !content) {
      return res.status(400).json({ error: 'channelId und content sind Pflicht' });
    }
    // Genau eine der beiden Zeitangaben - sonst waere unklar, was gilt.
    if (Boolean(cron) === Boolean(runAt)) {
      return res.status(400).json({ error: 'Entweder cron ODER runAt angeben' });
    }
    if (timezone !== null && !zeitzoneGueltig(timezone)) {
      return res.status(400).json({ error: `Unbekannte Zeitzone: ${timezone}` });
    }
    const info = db
      .prepare(
        `INSERT INTO scheduled_posts
           (guild_id, channel_id, content, cron, run_at, timezone, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(req.params.guildId, channelId, content, cron, runAt, timezone, now());
    res.status(201).json({ id: info.lastInsertRowid });
  });

  /**
   * Aendert einen geplanten Post. Nur mitgeschickte Felder werden angefasst,
   * der Rest bleibt stehen.
   *
   * Beim Umstellen wird die jeweils andere Zeitangabe geleert: ein Post hat
   * entweder einen Zeitpunkt oder einen Zeitplan, nie beides. Ein erneut
   * eingeplanter Post wird wieder aktiv, sonst haette man ihn bearbeitet und
   * er waere trotzdem still geblieben.
   */
  router.patch('/:guildId/scheduled/:id', (req, res) => {
    const vorhanden = db
      .prepare('SELECT * FROM scheduled_posts WHERE id = ? AND guild_id = ?')
      .get(req.params.id, req.params.guildId);
    if (!vorhanden) return res.status(404).json({ error: 'Nicht gefunden' });

    const { channelId, content, cron, runAt, timezone, enabled } = req.body ?? {};

    if (content !== undefined && !String(content).trim()) {
      return res.status(400).json({ error: 'content darf nicht leer sein' });
    }
    if (channelId !== undefined && !channelId) {
      return res.status(400).json({ error: 'channelId darf nicht leer sein' });
    }
    if (cron !== undefined && runAt !== undefined && Boolean(cron) === Boolean(runAt)) {
      return res.status(400).json({ error: 'Entweder cron ODER runAt angeben' });
    }
    if (timezone !== undefined && timezone !== null && !zeitzoneGueltig(timezone)) {
      return res.status(400).json({ error: `Unbekannte Zeitzone: ${timezone}` });
    }

    const neu = {
      channel_id: channelId ?? vorhanden.channel_id,
      content: content ?? vorhanden.content,
      cron: vorhanden.cron,
      run_at: vorhanden.run_at,
      timezone: timezone !== undefined ? timezone : vorhanden.timezone,
      enabled: enabled === undefined ? vorhanden.enabled : enabled ? 1 : 0,
      last_run_at: vorhanden.last_run_at,
    };

    if (cron !== undefined && cron) {
      neu.cron = cron;
      neu.run_at = null;
    } else if (runAt !== undefined && runAt) {
      neu.run_at = runAt;
      neu.cron = null;
      // Ein neuer Zeitpunkt heisst: soll nochmal laufen. Ohne das Zuruecksetzen
      // haette ein bereits gelaufener Einmal-Post deaktiviert dagestanden und
      // der Scheduler haette ihn wegen last_run_at uebersprungen.
      neu.last_run_at = null;
      if (enabled === undefined) neu.enabled = 1;
    }

    db.prepare(
      `UPDATE scheduled_posts
          SET channel_id = ?, content = ?, cron = ?, run_at = ?,
              timezone = ?, enabled = ?, last_run_at = ?
        WHERE id = ? AND guild_id = ?`,
    ).run(
      neu.channel_id,
      neu.content,
      neu.cron,
      neu.run_at,
      neu.timezone,
      neu.enabled,
      neu.last_run_at,
      req.params.id,
      req.params.guildId,
    );

    res.json(
      db
        .prepare('SELECT * FROM scheduled_posts WHERE id = ? AND guild_id = ?')
        .get(req.params.id, req.params.guildId),
    );
  });

  router.delete('/:guildId/scheduled/:id', (req, res) => {
    const info = db
      .prepare('DELETE FROM scheduled_posts WHERE id = ? AND guild_id = ?')
      .run(req.params.id, req.params.guildId);
    if (!info.changes) return res.status(404).json({ error: 'Nicht gefunden' });
    res.status(204).end();
  });

  return router;
}
