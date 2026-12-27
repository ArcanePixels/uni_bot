import { Cron } from 'croner';
import { now } from '@allrounder/shared';
import { createLogger } from '../core/logger.js';

const log = createLogger('scheduler');

const TICK_MS = 30_000;

/**
 * Rueckfall-Zeitzone fuer wiederkehrende Posts.
 *
 * Normalerweise bringt jeder Post seine eigene Zeitzone mit (Spalte
 * `timezone`), gesetzt aus dem Browser dessen, der ihn angelegt hat. Nur
 * Eintraege von vor dieser Aenderung haben keine - fuer die gilt das hier.
 *
 * Ohne Zeitzone rechnet croner in der des Prozesses, und die Container
 * laufen auf UTC: "Taeglich um 9:00" haette um 10:00 deutscher Zeit
 * gepostet, im Sommer um 11:00.
 */
const STANDARD_ZEITZONE = process.env.ZEITZONE || 'Europe/Berlin';

/**
 * Geplante Posts. Zwei Sorten:
 *   - `cron` gesetzt  -> wiederkehrend nach Cron-Ausdruck
 *   - `run_at` gesetzt -> einmalig zum Zeitpunkt, danach deaktiviert
 *
 * Statt fuer jeden Eintrag einen Timer zu halten, prueft ein Tick alle 30s
 * die faelligen Posts. Das ueberlebt Neustarts und Aenderungen ueber die API,
 * ohne dass Timer nachgezogen werden muessen.
 *
 * Einmalige Posts brauchen keine Zeitzone: `run_at` ist bereits ein
 * Unix-Zeitstempel, den der Browser umgerechnet hat.
 */
/**
 * Ist dieser Post zum Zeitpunkt `ts` (Unix-Sekunden) faellig?
 *
 * Steht ausserhalb von `setup`, damit sich die Zeitzonen-Logik testen laesst,
 * ohne einen Discord-Client aufzubauen.
 */
export function isDue(post, ts, standardZone = STANDARD_ZEITZONE) {
  // Einmalige Posts: der Zeitstempel ist eindeutig, keine Zeitzone noetig.
  if (post.run_at) return post.run_at <= ts;
  if (!post.cron) return false;
  const zone = post.timezone || standardZone;
  try {
    // Faellig, wenn seit dem letzten Lauf ein Cron-Slot vergangen ist.
    const ref = post.last_run_at ? new Date(post.last_run_at * 1000) : new Date((ts - 1) * 1000);
    const next = new Cron(post.cron, { timezone: zone }).nextRun(ref);
    return next !== null && next.getTime() / 1000 <= ts;
  } catch (err) {
    log.error(`Post ${post.id} nicht auswertbar (Cron "${post.cron}", Zeitzone "${zone}")`, err);
    return false;
  }
}

export default {
  name: 'scheduler',

  setup({ db, client, audit }) {
    const selectDue = db.prepare('SELECT * FROM scheduled_posts WHERE enabled = 1');
    const markRun = db.prepare('UPDATE scheduled_posts SET last_run_at = ? WHERE id = ?');
    const disable = db.prepare('UPDATE scheduled_posts SET enabled = 0, last_run_at = ? WHERE id = ?');

    async function tick() {
      const ts = now();
      for (const post of selectDue.all()) {
        if (!isDue(post, ts)) continue;
        const channel = await client.channels.fetch(post.channel_id).catch(() => null);
        if (!channel) {
          log.warn(`Post ${post.id}: Kanal ${post.channel_id} nicht erreichbar, deaktiviere`);
          disable.run(ts, post.id);
          continue;
        }
        try {
          await channel.send(post.content);
          post.run_at ? disable.run(ts, post.id) : markRun.run(ts, post.id);
          audit.record({
            guildId: post.guild_id,
            actorId: 'scheduler',
            action: 'scheduler.post',
            target: post.channel_id,
            detail: `Post ${post.id}`,
          });
        } catch (err) {
          log.error(`Post ${post.id} konnte nicht gesendet werden`, err);
        }
      }
    }

    this._timer = setInterval(() => {
      tick().catch((err) => log.error('Scheduler-Tick gescheitert', err));
    }, TICK_MS);
    this._timer.unref?.();

    return {
      ready: () => tick().catch((err) => log.error('Erster Scheduler-Lauf gescheitert', err)),
    };
  },

  teardown() {
    clearInterval(this._timer);
  },
};
