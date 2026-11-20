import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateManifest } from '@allrounder/shared/plugin-manifest';
import { createClient, TeamError } from '../../plugins/konzept-team/_client.js';
import {
  buildCommand, cooldownLeft, extractSummary, fileNameOf, ids, mayUse, planComponents, planEmbed, replanModal,
  resultPayload, runListEmbed, sourcesEmbed, titleOf,
} from '../../plugins/konzept-team/_logic.js';
import { createPlugin } from '../../plugins/konzept-team/bot.js';

/**
 * Das Konzept-Team-Plugin, ohne Discord und ohne Datenbank getestet:
 * Attrappen für Client, Speicher, Schnittstelle und Interaktionen.
 */

const MANIFEST = JSON.parse(readFileSync(new URL('../../plugins/konzept-team/plugin.json', import.meta.url), 'utf8'));

const MD = `# Namensvorschläge

## Kurzfassung
Zehn Namen für eine neue Foto-App.

## Ergebnis
1. PicSelect
`;

const PLAN = { titel: 'Namensfindung', auftrag: 'Zehn Namen finden.', ergebnis: 'Liste mit 10 Namen', nicht_gewollt: ['Technik'], fragen: ['Welche Konventionen gibt es?'], analyse_aufgabe: 'Namen entwerfen', pruefung: '' };

// ---------------------------------------------------------------------------------------- Aufbau
function env({ configured = true, cfg = { enabled: 1, role_id: 'ROLE', cooldown_min: 10, notify_channel_id: 'NOTIFY' }, guilds = ['G1'] } = {}) {
  const sent = [];
  const edits = [];
  const channel = (id) => ({
    id,
    send: async (p) => { const msg = { id: `msg${sent.length + 1}` }; sent.push({ channel: id, msg: msg.id, ...p }); return msg; },
    messages: { edit: async (mid, p) => { edits.push({ channel: id, id: mid, ...p }); } },
  });
  const client = { channels: { fetch: async (id) => channel(id) }, guilds: { cache: new Map(guilds.map((g) => [g, { id: g }])) } };
  const state = {};
  const store = {
    getConfig: () => cfg,
    getState: (g) => state[g] ?? {},
    setState: (g, v) => { state[g] = { ...(state[g] ?? {}), ...JSON.parse(JSON.stringify(v)) }; return state[g]; },
  };
  const calls = [];
  const world = { run: { id: 'run-1', title: 'Namensfindung', status: 'running', progress: { phase: 'Agent 1', agent: 'Rechercheur', task: 'Suche', sources: 2 }, review: null }, runs: [], konzert: { id: 'run-1', title: 'Namensvorschläge', markdown: MD, minutes: 2.5, sources: [{ title: 'Quelle A', url: 'https://a.example' }] } };
  const api = {
    configured,
    start: async (...a) => { calls.push(['start', ...a]); if (world.startError) throw world.startError; return { id: 'run-1' }; },
    run: async (id) => { calls.push(['run', id]); if (world.runError) throw world.runError; return world.run; },
    konzept: async (id) => { calls.push(['konzept', id]); if (world.noConcept) throw new TeamError('kein Ergebnis', { status: 404 }); return world.konzert; },
    plan: async (id, body) => { calls.push(['plan', id, body]); if (world.planError) throw world.planError; return { ok: true }; },
    cancel: async (id) => { calls.push(['cancel', id]); return { ok: true }; },
    runs: async () => world.runs,
    status: async () => ({ busy: false, model: 'gemma4:31b-cloud' }),
  };
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  let clock = 1_000_000;
  const plugin = createPlugin({ api, store, client, log, now: () => clock });
  return { plugin, sent, edits, calls, world, state, tick: (ms = 0) => { clock += ms; return plugin._tick(); }, advance: (ms) => { clock += ms; }, handle: (i) => plugin.handlers.interactionCreate(i) };
}

function slash({ sub = 'neu', opts = { auftrag: 'Ich suche zehn Namen für eine Foto-App' }, admin = false, roles = ['ROLE'], user = { id: 'U1', tag: 'u#1' }, guildId = 'G1' } = {}) {
  const log = [];
  const i = {
    guildId, channelId: 'C1', user, commandName: 'konzept', deferred: false, replied: false,
    memberPermissions: { has: () => admin },
    member: { roles: { cache: { has: (r) => roles.includes(r) } } },
    isChatInputCommand: () => true, isAutocomplete: () => false, isButton: () => false, isModalSubmit: () => false,
    options: { getSubcommand: () => sub, getString: (n) => opts[n] ?? null, getFocused: () => '' },
    reply: async (p) => { i.replied = true; log.push(['reply', p]); },
    deferReply: async (p) => { i.deferred = true; log.push(['defer', p]); },
    editReply: async (p) => { log.push(['edit', p]); return { id: 'startmsg' }; },
    log,
  };
  return i;
}

function button(customId, { user = { id: 'U1' }, admin = false } = {}) {
  const log = [];
  return {
    customId, user, memberPermissions: { has: () => admin }, member: { roles: { cache: { has: () => false } } },
    isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => true, isModalSubmit: () => false,
    reply: async (p) => log.push(['reply', p]), deferUpdate: async () => log.push(['deferUpdate']),
    editReply: async (p) => log.push(['edit', p]), followUp: async (p) => log.push(['followUp', p]),
    showModal: async (m) => log.push(['modal', m]), log,
  };
}

const texts = (i) => i.log.map(([, p]) => (typeof p === 'string' ? p : p?.content ?? '')).join(' | ');

// ---------------------------------------------------------------------------------------- Manifest, Befehl
test('Das Manifest ist gültig und der Befehl hat die vier Unterbefehle', () => {
  assert.equal(validateManifest(MANIFEST).ok, true);
  const cmd = buildCommand();
  assert.equal(cmd.name, 'konzept');
  assert.deepEqual(cmd.options.map((o) => o.name), ['neu', 'liste', 'zeigen', 'status']);
  assert.ok(cmd.options.find((o) => o.name === 'zeigen').options[0].autocomplete);
  assert.match(JSON.stringify(cmd), /min_length/);
});

// ---------------------------------------------------------------------------------------- reine Funktionen
test('mayUse: Admin immer, sonst nur mit Rolle; ohne eingestellte Rolle niemand', () => {
  assert.equal(mayUse({ isAdmin: true }, {}), true);
  assert.equal(mayUse({ hasRole: (r) => r === 'R' }, { role_id: 'R' }), true);
  assert.equal(mayUse({ hasRole: () => true }, {}), false);
  assert.equal(mayUse({ hasRole: () => false }, { role_id: 'R' }), false);
});

test('cooldownLeft rundet auf und ist 0 ohne Sperre', () => {
  assert.equal(cooldownLeft(null, 10, 5000), 0);
  assert.equal(cooldownLeft(1000, 0, 2000), 0);
  assert.equal(cooldownLeft(0, 10, 60_000), 9);
  assert.equal(cooldownLeft(0, 10, 11 * 60_000), 0);
});

test('extractSummary nimmt die Kurzfassung, sonst den Textanfang, und kürzt', () => {
  assert.equal(extractSummary(MD), 'Zehn Namen für eine neue Foto-App.');
  assert.match(extractSummary('# Titel\n\nNur Text ohne Abschnitt.'), /Nur Text/);
  assert.ok(extractSummary('## Kurzfassung\n' + 'wort '.repeat(1000), 300).length <= 300);
  assert.equal(titleOf(MD), 'Namensvorschläge');
  assert.equal(fileNameOf('Namensvorschläge für Foto-App!'), 'namensvorschlage-fur-foto-app.md');
});

test('planEmbed und Knöpfe halten die Discord-Grenzen ein', () => {
  const lang = { ...PLAN, fragen: Array.from({ length: 12 }, (_, i) => 'Frage '.repeat(40) + i), auftrag: 'x'.repeat(5000), ergebnis: 'y'.repeat(3000) };
  const e = planEmbed(lang);
  assert.ok(e.title.length <= 256 && e.description.length <= 4096);
  for (const f of e.fields) assert.ok(f.value.length <= 1024 && f.name.length <= 256);
  const row = planComponents('2026-11-20_1555_ich-suche-f-nf-namen-f-r-eine-neue-foto-')[0];
  assert.deepEqual(row.components.map((c) => c.style), [3, 2, 4]);
  for (const c of row.components) assert.ok(c.custom_id.length <= 100);
  assert.equal(replanModal('r').components[0].components[0].max_length, 500);
});

test('resultPayload: Kurzfassung, Quellen, Datei und kein Massen-Ping', () => {
  const p = resultPayload({ title: 'Namen', markdown: MD, minutes: 2.5, sources: [{ title: 'A [x]', url: 'https://a.example' }, { title: 'kaputt', url: 'javascript:alert(1)' }] }, { userId: 'U1' });
  assert.equal(p.files[0].name, 'namen.md');
  assert.equal(p.files[0].attachment.toString(), MD);
  assert.match(p.embeds[0].description, /Zehn Namen/);
  assert.match(p.embeds[1].description, /\[A x\]\(https:\/\/a\.example\)/);
  assert.doesNotMatch(p.embeds[1].description, /javascript/);
  assert.deepEqual(p.allowedMentions, { users: ['U1'] });
  assert.deepEqual(resultPayload({ markdown: MD }).allowedMentions, { parse: [] });
});

test('sourcesEmbed ohne gültige Links gibt es nicht', () => {
  assert.equal(sourcesEmbed([{ url: 'ftp://x' }]), null);
  assert.equal(sourcesEmbed([]), null);
  assert.equal(runListEmbed([]).description, 'Es gibt noch keine Ergebnisse.');
});

// ---------------------------------------------------------------------------------------- Schnittstellen-Client
test('Client: Fehler werden lesbar und Anfragen tragen den Token', async () => {
  const seen = [];
  const mk = (res) => createClient({ baseUrl: 'http://team:8765/', token: 'T'.repeat(40), fetchImpl: async (url, init) => { seen.push([url, init]); if (res instanceof Error) throw res; return res; } });
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

  const ok = await mk(json(200, { runs: [{ id: 'a' }] })).runs(5);
  assert.deepEqual(ok, [{ id: 'a' }]);
  assert.equal(seen[0][0], 'http://team:8765/api/bot/v1/runs?limit=5');
  assert.equal(seen[0][1].headers.Authorization, `Bearer ${'T'.repeat(40)}`);

  await assert.rejects(mk(new Error('ECONNREFUSED')).status(), (e) => e.offline && /nicht erreichbar/.test(e.message));
  await assert.rejects(mk(json(401, {})).status(), (e) => e.status === 401 && /falscher Token/.test(e.message));
  await assert.rejects(mk(json(409, { error: 'Es läuft bereits ein Projekt.' })).start('Auftrag hier', ''), (e) => e.status === 409 && /läuft bereits/.test(e.message));
  await assert.rejects(createClient({ baseUrl: '', token: '' }).status(), (e) => /nicht eingerichtet/.test(e.message));
  assert.equal(createClient({ baseUrl: '', token: '' }).configured, false);
  // Lauf-IDs mit Sonderzeichen gehören nicht roh in den Pfad
  await mk(json(200, {})).run('a/b?c');
  assert.match(seen.at(-1)[0], /runs\/a%2Fb%3Fc$/);
});

// ---------------------------------------------------------------------------------------- /konzept neu
test('/konzept neu: ohne Einrichtung, ohne Freischaltung und ohne Rolle wird abgelehnt', async () => {
  let e = env({ configured: false });
  let i = slash();
  await e.handle(i);
  assert.match(texts(i), /nicht eingerichtet/);
  assert.equal(e.calls.length, 0);

  e = env({ cfg: { enabled: 0, role_id: 'ROLE' } });
  i = slash();
  await e.handle(i);
  assert.match(texts(i), /nicht freigeschaltet/);

  e = env();
  i = slash({ roles: [] });
  await e.handle(i);
  assert.match(texts(i), /Berechtigung/);
  assert.equal(e.calls.length, 0);

  e = env({ cfg: { enabled: 1 } }); // keine Rolle eingestellt: nur Admins
  i = slash();
  await e.handle(i);
  assert.match(texts(i), /Berechtigung/);
  i = slash({ admin: true });
  await e.handle(i);
  assert.equal(e.calls[0][0], 'start');
});

test('/konzept neu: startet, merkt sich den Lauf und sperrt kurz', async () => {
  const e = env();
  const i = slash({ opts: { auftrag: 'Ich suche zehn Namen für eine Foto-App', ergebnis: 'Liste mit 10 Namen' } });
  await e.handle(i);
  assert.deepEqual(e.calls[0], ['start', 'Ich suche zehn Namen für eine Foto-App', 'Liste mit 10 Namen', 'u#1']);
  assert.ok(i.deferred);
  assert.match(JSON.stringify(i.log.at(-1)), /legt los/);
  assert.equal(e.plugin._tracked.size, 1);
  assert.equal(e.state.G1.tracked['run-1'].userId, 'U1'); // überlebt einen Neustart

  const again = slash();
  await e.handle(again);
  assert.match(texts(again), /warte noch/);
  e.advance(11 * 60_000);
  const later = slash();
  await e.handle(later);
  assert.equal(e.calls.filter((c) => c[0] === 'start').length, 2);
});

test('/konzept neu: Admins haben keine Sperrzeit, ein belegtes Team wird freundlich gemeldet', async () => {
  const e = env();
  await e.handle(slash({ admin: true }));
  await e.handle(slash({ admin: true }));
  assert.equal(e.calls.filter((c) => c[0] === 'start').length, 2);

  e.world.startError = new TeamError('belegt', { status: 409 });
  const i = slash({ admin: true });
  await e.handle(i);
  assert.match(texts(i), /arbeitet gerade an einem anderen Auftrag/);
  e.world.startError = new TeamError('Das Konzept-Team ist gerade nicht erreichbar.', { offline: true });
  const j = slash({ admin: true });
  await e.handle(j);
  assert.match(texts(j), /nicht erreichbar/);
});

// ---------------------------------------------------------------------------------------- Verfolgen
test('Plan: wird einmal mit Knöpfen gepostet; ein neuer Plan ersetzt den alten, auch wenn er gleich aussieht', async () => {
  const e = env();
  await e.handle(slash());
  e.world.run = { id: 'run-1', title: 'T', status: 'planreview', progress: {}, review: PLAN };

  await e.tick();
  await e.tick();
  assert.equal(e.sent.length, 1, 'derselbe Plan wird nicht doppelt gepostet');
  assert.match(e.sent[0].content, /<@U1>/);
  assert.equal(e.sent[0].components[0].components.length, 3);

  // Neu planen per Knopf und Dialog
  const modal = { customId: ids.modal('run-1'), user: { id: 'U1' }, memberPermissions: { has: () => false }, member: { roles: { cache: { has: () => false } } }, isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => false, isModalSubmit: () => true, fields: { getTextInputValue: () => 'Nur Namen, keine Technik' }, deferUpdate: async () => {}, editReply: async () => {}, followUp: async () => {}, reply: async () => {} };
  await e.handle(modal);
  assert.deepEqual(e.calls.at(-1), ['plan', 'run-1', { action: 'replan', hint: 'Nur Namen, keine Technik' }]);

  e.world.run = { ...e.world.run, review: null }; // Entscheidung wird verarbeitet
  await e.tick();
  assert.equal(e.sent.length, 1);
  e.world.run = { ...e.world.run, review: { ...PLAN } }; // identischer Plan kommt zurück
  await e.tick();
  assert.equal(e.sent.length, 2, 'der Nutzer bekommt wieder Knöpfe');
  assert.deepEqual(e.edits.find((x) => x.id === 'msg1').components, [], 'die Knöpfe des alten Plans sind weg');
});

test('Fortschritt wird nur bei Änderung bearbeitet', async () => {
  const e = env();
  await e.handle(slash());
  await e.tick();
  await e.tick();
  assert.equal(e.edits.length, 1);
  e.world.run = { ...e.world.run, progress: { ...e.world.run.progress, sources: 5 } };
  await e.tick();
  assert.equal(e.edits.length, 2);
  assert.match(JSON.stringify(e.edits[1]), /Quellen/);
});

test('Fertig: Ergebnis mit Datei und Quellen, Lauf wird nicht mehr verfolgt und nicht doppelt gemeldet', async () => {
  const e = env();
  e.state.G1 = { announced: [] };
  await e.handle(slash());
  e.world.run = { id: 'run-1', title: 'T', status: 'done', progress: {}, review: null };
  await e.tick();
  const post = e.sent.at(-1);
  assert.match(post.content, /<@U1>/);
  assert.equal(post.files[0].name, 'namensvorschlage.md');
  assert.equal(post.embeds.length, 2);
  assert.equal(e.plugin._tracked.size, 0);
  assert.deepEqual(e.state.G1.tracked, {});
  assert.deepEqual(e.state.G1.announced, ['run-1']);
  assert.match(JSON.stringify(e.edits.at(-1)), /Fertig/);
});

test('Fehler und Abbruch werden gemeldet', async () => {
  for (const [status, text] of [['failed', /gescheitert: Keine Verbindung/], ['cancelled', /abgebrochen/]]) {
    const e = env();
    await e.handle(slash());
    e.world.run = { id: 'run-1', status, error: 'Keine Verbindung zum Modell-Dienst', progress: {}, review: null };
    await e.tick();
    assert.match(JSON.stringify(e.edits.at(-1)), text);
    assert.equal(e.plugin._tracked.size, 0);
  }
});

test('Text vom Konzept-Team kann nie zu einem Ping werden', async () => {
  const e = env();
  await e.handle(slash());
  e.world.run = { id: 'run-1', status: 'failed', error: 'Modell sagte: @everyone seht her', progress: {}, review: null };
  await e.tick();
  const bearbeitung = e.edits.at(-1);
  assert.match(bearbeitung.content, /@everyone/); // der Text wird angezeigt ...
  assert.deepEqual(bearbeitung.allowedMentions, { parse: [] }); // ... aber ohne jede Erwähnung
});

test('Nach einem Neustart wird weiterverfolgt, ein verschwundener Lauf aufgegeben', async () => {
  const e = env();
  await e.handle(slash());
  const saved = JSON.parse(JSON.stringify(e.state));

  const neu = env();
  neu.state.G1 = saved.G1;
  neu.plugin.start();
  neu.plugin.stop();
  assert.equal(neu.plugin._tracked.size, 1);
  neu.world.runError = new TeamError('weg', { status: 404 });
  await neu.tick();
  assert.equal(neu.plugin._tracked.size, 0);
  assert.match(JSON.stringify(neu.edits.at(-1)), /existiert/);
});

test('Nach drei Stunden gibt der Bot auf', async () => {
  const e = env();
  await e.handle(slash());
  await e.tick(3 * 60 * 60 * 1000 + 1);
  assert.equal(e.plugin._tracked.size, 0);
  assert.match(JSON.stringify(e.edits.at(-1)), /nicht mehr/);
});

// ---------------------------------------------------------------------------------------- Knöpfe
test('Knöpfe: nur Starter oder Admin; Bestätigen und Abbrechen rufen die Schnittstelle auf; Neu planen öffnet den Dialog', async () => {
  const e = env();
  await e.handle(slash());

  const fremd = button(ids.approve('run-1'), { user: { id: 'U2' } });
  await e.handle(fremd);
  assert.match(texts(fremd), /Nur wer den Auftrag gestartet hat/);
  assert.equal(e.calls.filter((c) => c[0] === 'plan').length, 0);

  const ok = button(ids.approve('run-1'));
  await e.handle(ok);
  assert.deepEqual(e.calls.at(-1), ['plan', 'run-1', { action: 'approve' }]);
  assert.match(texts(ok), /Plan bestätigt/);
  assert.deepEqual(ok.log.find((l) => l[0] === 'edit')[1].components, []);

  const modal = button(ids.replan('run-1'));
  await e.handle(modal);
  assert.equal(modal.log[0][0], 'modal');
  assert.equal(modal.log[0][1].custom_id, ids.modal('run-1'));

  const admin = button(ids.cancel('run-1'), { user: { id: 'ADMIN' }, admin: true });
  await e.handle(admin);
  assert.deepEqual(e.calls.at(-1), ['cancel', 'run-1']);
});

test('Knopf nach bereits getroffener Entscheidung: freundliche Meldung statt Fehler', async () => {
  const e = env();
  await e.handle(slash());
  e.world.planError = new TeamError('schon', { status: 409 });
  const b = button(ids.approve('run-1'));
  await e.handle(b);
  assert.match(texts(b), /schon entschieden/);
});

// ---------------------------------------------------------------------------------------- /konzept liste, zeigen, status, Autocomplete
test('/konzept liste, zeigen und status', async () => {
  const e = env();
  e.world.runs = [{ id: 'a', title: 'Erstes', status: 'done', started: '2026-11-18T17:43:00', minutes: 2.5, has_concept: true }];
  const l = slash({ sub: 'liste' });
  await e.handle(l);
  assert.match(JSON.stringify(l.log.at(-1)), /Erstes/);
  assert.equal(l.log[0][1].flags, 64, 'die Liste sieht nur der Aufrufer');

  const z = slash({ sub: 'zeigen', opts: { projekt: 'a' } });
  await e.handle(z);
  assert.equal(e.calls.at(-1)[0], 'konzept');
  assert.equal(z.log.at(-1)[1].files.length, 1);

  e.world.noConcept = true;
  const z2 = slash({ sub: 'zeigen', opts: { projekt: 'a' } });
  await e.handle(z2);
  assert.match(texts(z2), /kein fertiges Ergebnis/);

  const s = slash({ sub: 'status' });
  await e.handle(s);
  assert.match(JSON.stringify(s.log.at(-1)), /Bereit/);
});

test('Autocomplete bietet nur fertige Ergebnisse an und respektiert die Rechte', async () => {
  const e = env();
  e.world.runs = [
    { id: 'a', title: 'Namensfindung', status: 'done', started: '2026-11-18T17:43:00', has_concept: true },
    { id: 'b', title: 'Läuft noch', status: 'running', has_concept: false },
  ];
  const auto = (roles) => {
    const out = [];
    return { guildId: 'G1', commandName: 'konzept', user: { id: 'U1' }, memberPermissions: { has: () => false }, member: { roles: { cache: { has: (r) => roles.includes(r) } } }, isAutocomplete: () => true, options: { getFocused: () => 'namen' }, respond: async (c) => out.push(...c), out };
  };
  const ok = auto(['ROLE']);
  await e.handle(ok);
  assert.deepEqual(ok.out, [{ name: '11-18 Namensfindung', value: 'a' }]);
  const nein = auto([]);
  await e.handle(nein);
  assert.deepEqual(nein.out, []);
});

// ---------------------------------------------------------------------------------------- Fertig-Meldungen aus dem Browser
test('Fertig-Meldung: erster Durchgang merkt nur den Bestand, danach wird jedes neue Konzept einmal gemeldet', async () => {
  const e = env();
  e.world.runs = [{ id: 'alt', status: 'done', has_concept: true, source: null }];
  await e.plugin._notifyTick();
  assert.equal(e.sent.length, 0, 'nichts nachmelden');
  assert.deepEqual(e.state.G1.announced, ['alt']);

  e.world.runs = [
    { id: 'neu', status: 'done', has_concept: true },
    { id: 'vomBot', status: 'done', has_concept: true, source: 'bot' },
    { id: 'laeuft', status: 'running', has_concept: false },
    { id: 'alt', status: 'done', has_concept: true },
  ];
  await e.plugin._notifyTick();
  await e.plugin._notifyTick();
  assert.equal(e.sent.length, 1);
  assert.equal(e.sent[0].channel, 'NOTIFY');
  assert.match(e.sent[0].content, /neues Konzept ist fertig/);
  assert.ok(e.state.G1.announced.includes('neu') && !e.state.G1.announced.includes('vomBot'));
});

test('Fertig-Meldung: ohne Kanal oder ohne Freischaltung bleibt der Bot still', async () => {
  for (const cfg of [{ enabled: 1, role_id: 'R' }, { enabled: 0, notify_channel_id: 'N' }]) {
    const e = env({ cfg });
    e.world.runs = [{ id: 'x', status: 'done', has_concept: true }];
    await e.plugin._notifyTick();
    await e.plugin._notifyTick();
    assert.equal(e.sent.length, 0);
  }
});
