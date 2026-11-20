/**
 * Reine Hilfsfunktionen des Konzept-Team-Plugins: Befehlsbeschreibung, Rechtepruefung
 * und der Bau der Discord-Nachrichten. Bewusst ohne discord.js und ohne Datenbank, damit
 * alles ohne Discord getestet werden kann. Embeds, Knoepfe und Dialoge sind schlichte
 * JSON-Objekte in der Form der Discord-API, die discord.js unveraendert annimmt.
 */

export const COMMAND_NAME = 'konzept';
export const BRAND_COLOR = 0xff9f20;
export const ADMINISTRATOR = 8n; // PermissionFlagsBits.Administrator
export const EPHEMERAL = 64; // MessageFlags.Ephemeral
export const MAX_RUN_AGE_MS = 3 * 60 * 60 * 1000; // so lange verfolgt der Bot einen Lauf, dann gibt er auf

/** Discord-Grenzen (Zeichen). */
const LIMIT = { embedDescription: 4096, fieldValue: 1024, title: 256 };

const SUBCOMMAND = 1;
const STRING = 3;

/** Die Beschreibung des Slash-Befehls /konzept. */
export function buildCommand() {
  return {
    name: COMMAND_NAME,
    description: 'Das Konzept-Team: Aufträge starten und Ergebnisse ansehen',
    type: 1, // ChatInput
    options: [
      {
        type: SUBCOMMAND,
        name: 'neu',
        description: 'Startet einen neuen Auftrag beim Konzept-Team',
        options: [
          { type: STRING, name: 'auftrag', description: 'Was soll das Team erledigen?', required: true, min_length: 8, max_length: 1500 },
          { type: STRING, name: 'ergebnis', description: 'Wie soll das Ergebnis aussehen? (optional)', required: false, max_length: 300 },
        ],
      },
      { type: SUBCOMMAND, name: 'liste', description: 'Zeigt die letzten Ergebnisse' },
      {
        type: SUBCOMMAND,
        name: 'zeigen',
        description: 'Zeigt ein fertiges Ergebnis',
        options: [{ type: STRING, name: 'projekt', description: 'Welches Ergebnis?', required: true, autocomplete: true }],
      },
      { type: SUBCOMMAND, name: 'status', description: 'Zeigt, ob das Konzept-Team erreichbar ist und gerade arbeitet' },
    ],
  };
}

/**
 * Darf dieser Nutzer /konzept benutzen?
 * Administratoren immer, sonst nur mit der im Dashboard eingestellten Rolle (ohne Rolle: niemand).
 */
export function mayUse({ isAdmin = false, hasRole = () => false } = {}, cfg = {}) {
  if (isAdmin) return true;
  return Boolean(cfg.role_id) && hasRole(String(cfg.role_id));
}

/** Verbleibende Sperrzeit in Minuten (aufgerundet), 0 = darf starten. */
export function cooldownLeft(lastStart, cooldownMin, now) {
  if (lastStart == null || !(cooldownMin > 0)) return 0;
  const rest = lastStart + cooldownMin * 60_000 - now;
  return rest > 0 ? Math.ceil(rest / 60_000) : 0;
}

const cut = (text, max) => {
  const s = String(text ?? '');
  return s.length <= max ? s : s.slice(0, max - 1).trimEnd() + '…';
};

/** Titel aus der ersten Ueberschrift des Markdown-Ergebnisses. */
export function titleOf(markdown, fallback = 'Ergebnis') {
  const m = /^#\s+(.+)$/m.exec(String(markdown ?? ''));
  return (m?.[1] ?? fallback).trim();
}

/** Die Kurzfassung eines Ergebnisses (Abschnitt "Kurzfassung"/"Zusammenfassung"), sonst der Textanfang. */
export function extractSummary(markdown, max = 1500) {
  const md = String(markdown ?? '').replace(/\r\n/g, '\n');
  const sec = /^##\s+(?:\d+\.\s*)?(?:Kurzfassung|Zusammenfassung)\s*$/im.exec(md);
  let body;
  if (sec) {
    const rest = md.slice(sec.index + sec[0].length);
    const next = /^#{1,3}\s+/m.exec(rest);
    body = next ? rest.slice(0, next.index) : rest;
  } else {
    body = md.replace(/^#\s+.+$/m, '');
  }
  return cut(body.trim().replace(/\n{3,}/g, '\n\n'), max);
}

/** Dateiname fuer den Anhang. */
export function fileNameOf(title) {
  const base = String(title ?? 'konzept')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
  return `${base || 'konzept'}.md`;
}

const fmtMinutes = (m) => (m == null ? '' : `${String(m).replace('.', ',')} Min.`);

/** Ein Lauf in der Liste: "✅ Titel – 18.11. 17:43 · 2,5 Min." */
function runLine(run, i) {
  const icon = { done: '✅', running: '⏳', planreview: '📋', failed: '❌', cancelled: '🚫', interrupted: '⚠️' }[run.status] ?? '•';
  const d = run.started ? new Date(run.started) : null;
  const when = d && !Number.isNaN(d) ? `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}. ` +
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '';
  return `\`${i + 1}.\` ${icon} **${cut(run.title, 80)}**\n${[when, fmtMinutes(run.minutes)].filter(Boolean).join(' · ')}`;
}

export function runListEmbed(runs) {
  if (!runs.length) return { color: BRAND_COLOR, title: 'Konzept-Team', description: 'Es gibt noch keine Ergebnisse.' };
  return {
    color: BRAND_COLOR,
    title: 'Die letzten Ergebnisse',
    description: cut(runs.map(runLine).join('\n\n'), LIMIT.embedDescription),
    footer: { text: 'Mit /konzept zeigen öffnest du ein fertiges Ergebnis.' },
  };
}

export function statusEmbed(st) {
  return {
    color: BRAND_COLOR,
    title: 'Konzept-Team',
    description: st.busy ? '⏳ Arbeitet gerade an einem Auftrag.' : '✅ Bereit für einen neuen Auftrag.',
    fields: [{ name: 'Modell', value: String(st.model || 'nicht eingestellt'), inline: true }],
  };
}

export function startEmbed({ idea, result, userId }) {
  const fields = [];
  if (result) fields.push({ name: 'Gewünschtes Ergebnis', value: cut(result, LIMIT.fieldValue) });
  return {
    color: BRAND_COLOR,
    title: '🧠 Das Konzept-Team legt los',
    description: `<@${userId}> hat einen Auftrag gestartet:\n>>> ${cut(idea, 1500)}`,
    fields,
    footer: { text: 'Zuerst kommt der Plan zur Bestätigung. Das dauert einen Moment.' },
  };
}

/** Der Plan des Dirigenten zur Bestaetigung. */
export function planEmbed(plan) {
  const nummeriert = (plan.fragen ?? []).map((f, i) => `${i + 1}. ${cut(f, 200)}`).join('\n');
  const fields = [];
  if (plan.ergebnis) fields.push({ name: 'Gewünschtes Ergebnis', value: cut(plan.ergebnis, LIMIT.fieldValue) });
  if ((plan.nicht_gewollt ?? []).length) {
    fields.push({ name: 'Nicht Teil des Auftrags', value: cut(plan.nicht_gewollt.map((x) => `• ${x}`).join('\n'), LIMIT.fieldValue) });
  }
  if (nummeriert) fields.push({ name: 'Das recherchiert das Team', value: cut(nummeriert, LIMIT.fieldValue) });
  if (plan.analyse_aufgabe) fields.push({ name: 'Aufgabe des Analysten', value: cut(plan.analyse_aufgabe, LIMIT.fieldValue) });
  if (plan.pruefung) fields.push({ name: 'Einzelprüfung', value: cut(plan.pruefung, LIMIT.fieldValue) });
  return {
    color: BRAND_COLOR,
    title: cut(`📋 Plan: ${plan.titel ?? ''}`, LIMIT.title),
    description: cut(`**Auftrag:** ${plan.auftrag ?? ''}`, LIMIT.embedDescription),
    fields,
    footer: { text: 'Erst nach deiner Bestätigung wird recherchiert.' },
  };
}

export const ids = {
  approve: (runId) => `kt:approve:${runId}`,
  replan: (runId) => `kt:replan:${runId}`,
  cancel: (runId) => `kt:cancel:${runId}`,
  modal: (runId) => `kt:replanmodal:${runId}`,
};

/** Die drei Knoepfe unter dem Plan. */
export function planComponents(runId) {
  return [{
    type: 1,
    components: [
      { type: 2, style: 3, label: 'Plan bestätigen', custom_id: ids.approve(runId) },
      { type: 2, style: 2, label: 'Neu planen …', custom_id: ids.replan(runId) },
      { type: 2, style: 4, label: 'Abbrechen', custom_id: ids.cancel(runId) },
    ],
  }];
}

/** Dialog zum Neu-planen: ein Textfeld fuer den Hinweis. */
export function replanModal(runId) {
  return {
    title: 'Plan neu erstellen',
    custom_id: ids.modal(runId),
    components: [{
      type: 1,
      components: [{
        type: 4, custom_id: 'hint', label: 'Was soll am Plan anders sein?', style: 2,
        required: true, min_length: 3, max_length: 500,
        placeholder: 'z. B. Es geht nur um Namen, nicht um die Technik der Software',
      }],
    }],
  };
}

/** Fortschrittsanzeige waehrend des Laufs. */
export function progressEmbed(info) {
  const p = info.progress ?? {};
  const fields = [];
  if (p.agent) fields.push({ name: p.agent, value: cut(p.task || p.phase || 'arbeitet …', LIMIT.fieldValue) });
  if (p.sources) fields.push({ name: 'Quellen', value: String(p.sources), inline: true });
  return {
    color: BRAND_COLOR,
    title: `⏳ ${cut(info.title || 'Konzept-Team', 200)}`,
    description: p.phase ? cut(p.phase, 300) : 'Das Team arbeitet …',
    fields,
  };
}

/** Text, an dem man erkennt, ob sich der Fortschritt geaendert hat (spart Bearbeitungen). */
export function progressKey(info) {
  const p = info.progress ?? {};
  return [info.status, p.phase, p.agent, p.task, p.sources].join('|');
}

export function planKey(plan) {
  return JSON.stringify([plan.titel, plan.auftrag, plan.ergebnis, plan.fragen, plan.analyse_aufgabe, plan.pruefung]);
}

/** Quellenliste als Embed (hoechstens 10 Links). */
export function sourcesEmbed(sources) {
  const list = (sources ?? []).filter((s) => /^https?:\/\//.test(s.url ?? ''));
  if (!list.length) return null;
  const lines = list.slice(0, 10).map((s) => `• [${cut(String(s.title ?? s.url).replace(/[[\]]/g, ''), 80)}](${s.url})`);
  return {
    color: BRAND_COLOR,
    title: 'Quellen',
    description: cut(lines.join('\n'), LIMIT.embedDescription),
    footer: { text: list.length > 10 ? `${list.length} Quellen insgesamt, alle stehen in der Datei.` : `${list.length} Quellen` },
  };
}

/** Das fertige Ergebnis: Kurzfassung, Quellen und das vollstaendige Konzept als Datei. */
export function resultPayload(k, { userId = null, note = '' } = {}) {
  const title = k.title || titleOf(k.markdown);
  const fields = [];
  if (k.minutes != null) fields.push({ name: 'Dauer', value: fmtMinutes(k.minutes), inline: true });
  if ((k.sources ?? []).length) fields.push({ name: 'Quellen', value: String(k.sources.length), inline: true });
  const embeds = [{
    color: BRAND_COLOR,
    title: cut(`✅ ${title}`, LIMIT.title),
    description: extractSummary(k.markdown) || 'Das Ergebnis steht in der Datei.',
    fields,
    footer: { text: 'Das vollständige Ergebnis hängt als Datei an.' },
  }];
  const src = sourcesEmbed(k.sources);
  if (src) embeds.push(src);
  return {
    content: [userId ? `<@${userId}>` : '', note].filter(Boolean).join(' ') || undefined,
    embeds,
    files: [{ attachment: Buffer.from(String(k.markdown ?? ''), 'utf8'), name: fileNameOf(title) }],
    allowedMentions: userId ? { users: [userId] } : { parse: [] },
  };
}
