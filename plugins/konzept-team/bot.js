import { createClient, TeamError } from './_client.js';
import {
  ADMINISTRATOR, COMMAND_NAME, EPHEMERAL, MAX_RUN_AGE_MS,
  buildCommand, cooldownLeft, ids, mayUse, planComponents, planEmbed, planKey, progressEmbed, progressKey,
  replanModal, resultPayload, runListEmbed, startEmbed, statusEmbed,
} from './_logic.js';

/**
 * Konzept-Team: Der Bot startet Auftraege beim Konzept-Team (KI-Agenten), zeigt den Plan zur
 * Bestaetigung, meldet den Fortschritt und postet das fertige Ergebnis.
 *
 *   /konzept neu       Auftrag starten (Plan kommt mit Knoepfen: bestaetigen, neu planen, abbrechen)
 *   /konzept liste     letzte Ergebnisse
 *   /konzept zeigen    ein fertiges Ergebnis oeffnen
 *   /konzept status    erreichbar? beschaeftigt?
 *
 * Wer darf, steht im Dashboard (Rolle). Adresse und Token des Konzept-Teams kommen aus der
 * Umgebung des Bots (KONZEPT_TEAM_URL, KONZEPT_TEAM_TOKEN). Siehe docs/konzept-team-plugin.md.
 *
 * Der Code haengt bewusst nicht an discord.js, sondern bekommt `client`, `api` und `store`
 * hereingereicht (createPlugin). So laesst er sich ohne Discord testen.
 */

const POLL_MS = 4_000; // wie oft laufende Auftraege abgefragt werden
const NOTIFY_MS = 60_000; // wie oft nach fertigen Ergebnissen aus dem Browser geschaut wird
const KEEP_ANNOUNCED = 200;

export function createPlugin({ api, store, client, log, now = () => Date.now() }) {
  /** Zeitpunkt des letzten Auftrags je Nutzer (nur im Arbeitsspeicher). */
  const lastStart = new Map();
  /** Laufende Auftraege, die der Bot verfolgt: runId -> Eintrag. */
  const tracked = new Map();
  let polling = false;
  let notifying = false;
  let pollTimer = null;
  let notifyTimer = null;

  const cfgOf = (guildId) => store.getConfig(guildId) ?? {};
  const reply = (i, content) => i.reply({ content, flags: EPHEMERAL });
  const errText = (err) => (err instanceof TeamError ? err.message : 'Da ist etwas schiefgegangen. Details stehen im Bot-Log.');

  const channelOf = async (id) => {
    try {
      return (await client.channels.fetch(id)) ?? null;
    } catch {
      return null;
    }
  };

  function who(i) {
    return {
      isAdmin: Boolean(i.memberPermissions?.has(ADMINISTRATOR)),
      hasRole: (roleId) => Boolean(i.member?.roles?.cache?.has(roleId)),
    };
  }

  // ------------------------------------------------------------------ Merkzettel
  function persist(guildId) {
    const mine = {};
    for (const e of tracked.values()) if (e.guildId === guildId) mine[e.runId] = e;
    store.setState(guildId, { tracked: mine });
  }

  function markAnnounced(guildId, runId) {
    const list = store.getState(guildId).announced;
    if (!Array.isArray(list) || list.includes(runId)) return;
    store.setState(guildId, { announced: [...list, runId].slice(-KEEP_ANNOUNCED) });
  }

  function drop(entry) {
    tracked.delete(entry.runId);
    persist(entry.guildId);
  }

  /** Nach einem Neustart des Bots weiterverfolgen, was noch lief. */
  function resume() {
    for (const guild of client.guilds?.cache?.values?.() ?? []) {
      const saved = store.getState(guild.id).tracked ?? {};
      for (const e of Object.values(saved)) tracked.set(e.runId, e);
    }
    if (tracked.size) log.info(`${tracked.size} laufende(r) Auftrag/Aufträge werden weiterverfolgt`);
  }

  // ------------------------------------------------------------------ Verfolgen eines Auftrags
  async function edit(entry, messageId, payload) {
    const ch = await channelOf(entry.channelId);
    if (!ch || !messageId) return;
    try {
      // Texte vom Konzept-Team können KI-Text enthalten: keine Erwähnung darf daraus einen Ping machen.
      await ch.messages.edit(messageId, { allowedMentions: { parse: [] }, ...payload });
    } catch (err) {
      log.warn(`Nachricht ${messageId} lässt sich nicht bearbeiten: ${err.message}`);
    }
  }

  async function advance(e) {
    if (now() - e.started > MAX_RUN_AGE_MS) {
      await edit(e, e.progressMsgId, { content: '⚠️ Ich verfolge diesen Auftrag nicht mehr (nach 3 Stunden aufgegeben). Das Ergebnis findest du mit /konzept liste.', embeds: [], components: [] });
      return drop(e);
    }
    let info;
    try {
      info = await api.run(e.runId);
      e.failures = 0;
    } catch (err) {
      if (err instanceof TeamError && err.status === 404) {
        await edit(e, e.progressMsgId, { content: '❌ Der Auftrag existiert beim Konzept-Team nicht mehr.', embeds: [], components: [] });
        return drop(e);
      }
      e.failures = (e.failures ?? 0) + 1;
      if (e.failures === 30) {
        const ch = await channelOf(e.channelId);
        await ch?.send({ content: '⚠️ Das Konzept-Team antwortet gerade nicht. Ich versuche es weiter.', allowedMentions: { parse: [] } });
      }
      return;
    }

    if (info.status === 'planreview') {
      if (!info.review) return; // eine Entscheidung wird gerade verarbeitet
      const key = planKey(info.review);
      if (e.planKey === key) return;
      if (e.planMsgId) await edit(e, e.planMsgId, { components: [] }); // alter Plan: Knöpfe weg
      const ch = await channelOf(e.channelId);
      if (!ch) return drop(e);
      const msg = await ch.send({
        content: `<@${e.userId}> Der Plan ist fertig. Bitte prüfen:`,
        embeds: [planEmbed(info.review)],
        components: planComponents(e.runId),
        allowedMentions: { users: [e.userId] },
      });
      e.planKey = key;
      e.planMsgId = msg.id;
      e.lastKey = null;
      return persist(e.guildId);
    }

    if (info.status === 'running') {
      const key = progressKey(info);
      if (e.lastKey === key) return;
      e.lastKey = key;
      return edit(e, e.progressMsgId, { embeds: [progressEmbed(info)] });
    }

    if (info.status === 'done') {
      const ch = await channelOf(e.channelId);
      try {
        const k = await api.konzept(e.runId);
        await ch?.send(resultPayload(k, { userId: e.userId }));
        await edit(e, e.progressMsgId, { content: '✅ Fertig.', embeds: [] });
      } catch (err) {
        log.warn(`Ergebnis von ${e.runId} lässt sich nicht holen: ${err.message}`);
        await ch?.send({ content: `<@${e.userId}> Der Auftrag ist fertig, aber ich komme nicht an das Ergebnis. Versuch es mit /konzept zeigen.`, allowedMentions: { users: [e.userId] } });
      }
      markAnnounced(e.guildId, e.runId);
      return drop(e);
    }

    // failed / cancelled / interrupted
    const text = info.status === 'cancelled' ? '🚫 Der Auftrag wurde abgebrochen.'
      : `❌ Der Auftrag ist gescheitert${info.error ? `: ${info.error}` : '.'}`;
    await edit(e, e.progressMsgId, { content: text, embeds: [], components: [] });
    if (e.planMsgId) await edit(e, e.planMsgId, { components: [] });
    markAnnounced(e.guildId, e.runId);
    return drop(e);
  }

  async function tick() {
    if (polling) return;
    polling = true;
    try {
      for (const e of [...tracked.values()]) {
        try {
          await advance(e);
        } catch (err) {
          log.error(`Auftrag ${e.runId}: Abfrage gescheitert`, err);
        }
      }
    } finally {
      polling = false;
    }
  }

  // ------------------------------------------------------------------ Fertig-Meldungen für Läufe aus dem Browser
  async function notifyTick() {
    if (notifying || !api.configured) return;
    notifying = true;
    try {
      let runs;
      try {
        runs = await api.runs(15);
      } catch {
        return; // Team gerade nicht erreichbar: später wieder
      }
      // Läufe, die per Bot gestartet wurden, meldet der Bot dort, wo sie gestartet wurden.
      const fertig = runs.filter((r) => r.status === 'done' && r.has_concept && r.source !== 'bot');
      for (const guild of client.guilds?.cache?.values?.() ?? []) {
        const cfg = cfgOf(guild.id);
        if (!cfg.enabled || !cfg.notify_channel_id) continue;
        const announced = store.getState(guild.id).announced;
        if (!Array.isArray(announced)) {
          // Erster Durchgang: Bestand merken, nichts nachmelden.
          store.setState(guild.id, { announced: fertig.map((r) => r.id).slice(-KEEP_ANNOUNCED) });
          continue;
        }
        const neu = fertig.filter((r) => !announced.includes(r.id)).reverse(); // älteste zuerst
        for (const r of neu) {
          try {
            const ch = await channelOf(cfg.notify_channel_id);
            if (ch) await ch.send(resultPayload(await api.konzept(r.id), { note: 'Ein neues Konzept ist fertig.' }));
          } catch (err) {
            log.warn(`Fertig-Meldung für ${r.id} gescheitert: ${err.message}`);
          }
          markAnnounced(guild.id, r.id); // auch bei Fehlschlag: sonst käme sie in jeder Runde wieder
        }
      }
    } finally {
      notifying = false;
    }
  }

  // ------------------------------------------------------------------ Befehle
  /** Gemeinsame Vorprüfung: eingerichtet, freigeschaltet, berechtigt. Gibt die Serverkonfiguration zurück oder antwortet. */
  async function gate(i) {
    if (!i.guildId) { await reply(i, 'Das geht nur auf einem Server.'); return null; }
    if (!api.configured) { await reply(i, 'Das Konzept-Team ist beim Bot nicht eingerichtet. Der Bot-Betreiber muss KONZEPT_TEAM_URL und KONZEPT_TEAM_TOKEN setzen.'); return null; }
    const cfg = cfgOf(i.guildId);
    if (!cfg.enabled) { await reply(i, 'Das Konzept-Team ist auf diesem Server nicht freigeschaltet. Ein Administrator kann es im Dashboard unter „Konzept-Team“ aktivieren.'); return null; }
    if (!mayUse(who(i), cfg)) { await reply(i, 'Dafür fehlt dir die Berechtigung. Du brauchst die Rolle, die im Dashboard dafür eingestellt ist.'); return null; }
    return cfg;
  }

  async function cmdNew(i, cfg) {
    if (!who(i).isAdmin) {
      const left = cooldownLeft(lastStart.get(i.user.id), cfg.cooldown_min ?? 10, now());
      if (left > 0) return reply(i, `Bitte warte noch etwa ${left} Min. bis zum nächsten Auftrag.`);
    }
    const idea = i.options.getString('auftrag', true).trim();
    const result = i.options.getString('ergebnis')?.trim() || '';
    await i.deferReply();
    let run;
    try {
      run = await api.start(idea, result, `${i.user.tag ?? i.user.username ?? i.user.id}`);
    } catch (err) {
      const busy = err instanceof TeamError && err.status === 409;
      return i.editReply(busy ? '⏳ Das Konzept-Team arbeitet gerade an einem anderen Auftrag. Bitte versuch es später noch einmal.' : `❌ ${errText(err)}`);
    }
    lastStart.set(i.user.id, now());
    const msg = await i.editReply({ embeds: [startEmbed({ idea, result, userId: i.user.id })], allowedMentions: { parse: [] } });
    const entry = { runId: run.id, guildId: i.guildId, channelId: i.channelId, userId: i.user.id, progressMsgId: msg?.id ?? null, started: now(), planKey: null, planMsgId: null, lastKey: null, failures: 0 };
    tracked.set(entry.runId, entry);
    persist(entry.guildId);
  }

  async function cmdList(i) {
    await i.deferReply({ flags: EPHEMERAL });
    try {
      await i.editReply({ embeds: [runListEmbed(await api.runs(10))] });
    } catch (err) {
      await i.editReply(`❌ ${errText(err)}`);
    }
  }

  async function cmdShow(i) {
    const runId = i.options.getString('projekt', true);
    await i.deferReply();
    try {
      await i.editReply(resultPayload(await api.konzept(runId), { userId: null }));
    } catch (err) {
      await i.editReply(err instanceof TeamError && err.status === 404 ? 'Dazu gibt es kein fertiges Ergebnis.' : `❌ ${errText(err)}`);
    }
  }

  async function cmdStatus(i) {
    await i.deferReply({ flags: EPHEMERAL });
    try {
      await i.editReply({ embeds: [statusEmbed(await api.status())] });
    } catch (err) {
      await i.editReply(`❌ ${errText(err)}`);
    }
  }

  async function onCommand(i) {
    const cfg = await gate(i);
    if (!cfg) return;
    const sub = i.options.getSubcommand();
    if (sub === 'neu') return cmdNew(i, cfg);
    if (sub === 'liste') return cmdList(i);
    if (sub === 'zeigen') return cmdShow(i);
    if (sub === 'status') return cmdStatus(i);
  }

  async function onAutocomplete(i) {
    if (!i.guildId || !api.configured) return i.respond([]);
    const cfg = cfgOf(i.guildId);
    if (!cfg.enabled || !mayUse(who(i), cfg)) return i.respond([]);
    try {
      const q = String(i.options.getFocused() ?? '').toLowerCase();
      const runs = (await api.runs(25)).filter((r) => r.has_concept && (!q || r.title.toLowerCase().includes(q)));
      await i.respond(runs.slice(0, 25).map((r) => ({ name: `${(r.started ?? '').slice(5, 10)} ${r.title}`.trim().slice(0, 100), value: r.id.slice(0, 100) })));
    } catch {
      await i.respond([]).catch(() => {});
    }
  }

  // ------------------------------------------------------------------ Knöpfe und Dialog
  /** Darf dieser Nutzer über den Plan entscheiden? Wer den Auftrag gestartet hat, oder ein Administrator. */
  const maySteer = (i, entry) => who(i).isAdmin || entry?.userId === i.user.id;
  const deny = (i) => reply(i, 'Nur wer den Auftrag gestartet hat (oder ein Administrator) kann den Plan entscheiden.');

  async function onButton(i) {
    const [, action, runId] = i.customId.split(':');
    const entry = tracked.get(runId);
    if (!maySteer(i, entry)) return deny(i);
    if (action === 'replan') return i.showModal(replanModal(runId)); // muss sofort passieren
    await i.deferUpdate();
    try {
      if (action === 'approve') {
        await api.plan(runId, { action: 'approve' });
        await i.editReply({ content: `✅ Plan bestätigt von <@${i.user.id}>. Das Team legt los.`, components: [], allowedMentions: { parse: [] } });
      } else if (action === 'cancel') {
        await api.cancel(runId);
        await i.editReply({ content: `🚫 Abgebrochen von <@${i.user.id}>.`, components: [], allowedMentions: { parse: [] } });
      }
      if (entry) { entry.lastKey = null; entry.planKey = null; } // ein neuer Plan soll auch dann gepostet werden, wenn er dem alten gleicht
    } catch (err) {
      const done = err instanceof TeamError && (err.status === 409 || err.status === 404);
      await i.followUp({ content: done ? 'Dazu wurde schon entschieden, oder der Auftrag läuft nicht mehr.' : `❌ ${errText(err)}`, flags: EPHEMERAL });
      if (done) await i.editReply({ components: [] }).catch(() => {});
    }
  }

  async function onModal(i) {
    const runId = i.customId.split(':')[2];
    const entry = tracked.get(runId);
    if (!maySteer(i, entry)) return deny(i);
    const hint = i.fields.getTextInputValue('hint').trim();
    await i.deferUpdate();
    try {
      await api.plan(runId, { action: 'replan', hint });
      await i.editReply({ content: `🔄 Neuer Plan angefordert von <@${i.user.id}>: „${hint.slice(0, 200)}“`, components: [], allowedMentions: { parse: [] } });
      if (entry) { entry.lastKey = null; entry.planKey = null; }
    } catch (err) {
      await i.followUp({ content: errText(err), flags: EPHEMERAL });
    }
  }

  // ------------------------------------------------------------------ Verdrahtung mit dem Bot
  return {
    /** Die Befehlsbeschreibung, die der Bot beim Anmelden der Slash-Befehle mitschickt. */
    command: buildCommand(),

    start() {
      resume();
      pollTimer = setInterval(() => void tick(), POLL_MS);
      notifyTimer = setInterval(() => void notifyTick(), NOTIFY_MS);
      pollTimer.unref?.();
      notifyTimer.unref?.();
      void notifyTick(); // erster Durchgang merkt sich nur den Bestand
    },

    stop() {
      clearInterval(pollTimer);
      clearInterval(notifyTimer);
    },

    handlers: {
      async interactionCreate(i) {
        try {
          if (i.isAutocomplete?.() && i.commandName === COMMAND_NAME) return await onAutocomplete(i);
          if (i.isChatInputCommand?.() && i.commandName === COMMAND_NAME) return await onCommand(i);
          if (i.isButton?.() && i.customId.startsWith('kt:')) return await onButton(i);
          if (i.isModalSubmit?.() && i.customId.startsWith(ids.modal(''))) return await onModal(i);
        } catch (err) {
          log.error('Konzept-Team: Interaktion gescheitert', err);
          const msg = 'Da ist etwas schiefgegangen. Details stehen im Bot-Log.';
          if (i.deferred || i.replied) await i.editReply?.(msg).catch(() => {});
          else await reply(i, msg).catch(() => {});
        }
      },
    },

    // Für Tests
    _tick: tick,
    _notifyTick: notifyTick,
    _tracked: tracked,
  };
}

let plugin = null;

export default {
  name: 'konzept-team',

  setup(ctx) {
    plugin = createPlugin({ api: createClient(), store: ctx.store, client: ctx.client, log: ctx.log });
    if (Array.isArray(ctx.extraCommands)) {
      ctx.extraCommands.push(plugin.command);
    } else {
      ctx.log.warn('Dieser Bot kennt ctx.extraCommands noch nicht (Kern aktualisieren): /konzept wird nicht angemeldet.');
    }
    return {
      ready: () => plugin.start(),
      ...plugin.handlers,
    };
  },

  teardown() {
    plugin?.stop();
  },
};
