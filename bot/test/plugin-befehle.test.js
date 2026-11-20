import { test } from 'node:test';
import assert from 'node:assert/strict';
import commands, { COMMANDS } from '../src/plugins/commands.js';
import konzept from '../../plugins/konzept-team/bot.js';
import { buildCommand } from '../../plugins/konzept-team/_logic.js';

/**
 * Eigene Slash-Befehle aus Plugins (ctx.extraCommands): Der Kern meldet sie zusammen mit seinen
 * eigenen bei Discord an.
 */

function bot(extraCommands) {
  const gesetzt = [];
  const client = { application: { commands: { set: async (liste) => gesetzt.push(liste) } } };
  const ctx = { db: {}, client, settings: {}, infractions: {}, audit: {} };
  if (extraCommands !== undefined) ctx.extraCommands = extraCommands;
  return { handlers: commands.setup(ctx), gesetzt };
}

test('Plugin-Befehle werden zusammen mit den Kernbefehlen angemeldet', async () => {
  const { handlers, gesetzt } = bot([{ name: 'konzept', description: 'Test', type: 1 }]);
  await handlers.ready();
  assert.equal(gesetzt.length, 1);
  const namen = gesetzt[0].map((c) => c.name);
  assert.equal(namen.length, COMMANDS.length + 1);
  assert.ok(namen.includes('konzept'));
  for (const c of COMMANDS) assert.ok(namen.includes(c.name), `${c.name} muss bleiben`);
});

test('Ein Plugin-Befehl, den es schon gibt, wird übersprungen (Kern und Plugins untereinander)', async () => {
  const { handlers, gesetzt } = bot([
    { name: 'warn', description: 'Versuch, einen Kernbefehl zu überschreiben' },
    { name: 'hallo', description: 'erster' },
    { name: 'hallo', description: 'zweiter' },
  ]);
  await handlers.ready();
  const liste = gesetzt[0];
  assert.equal(liste.filter((c) => c.name === 'warn').length, 1);
  assert.equal(liste.find((c) => c.name === 'warn').description, COMMANDS.find((c) => c.name === 'warn').description);
  assert.equal(liste.filter((c) => c.name === 'hallo').length, 1);
  assert.equal(liste.find((c) => c.name === 'hallo').description, 'erster');
});

test('Ohne extraCommands (ältere Aufrufer) bleibt alles wie vorher', async () => {
  const { handlers, gesetzt } = bot(undefined);
  await handlers.ready();
  assert.equal(gesetzt[0].length, COMMANDS.length);
});

test('Das Konzept-Team-Plugin trägt seinen Befehl ein und verträgt sich mit den Kernbefehlen', () => {
  const extra = [];
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const handlers = konzept.setup({ store: {}, client: {}, log, extraCommands: extra });
  assert.equal(extra.length, 1);
  assert.deepEqual(extra[0], buildCommand());
  assert.equal(typeof handlers.ready, 'function');
  assert.equal(typeof handlers.interactionCreate, 'function');
  assert.ok(!COMMANDS.some((c) => c.name === extra[0].name), 'der Name ist im Kern frei');
  konzept.teardown();
});

test('Das Konzept-Team-Plugin warnt, wenn der Kern ctx.extraCommands noch nicht kennt', () => {
  const warnungen = [];
  const log = { info() {}, warn: (m) => warnungen.push(m), error() {}, debug() {} };
  konzept.setup({ store: {}, client: {}, log }); // kein extraCommands: älterer Bot-Kern
  assert.equal(warnungen.length, 1);
  assert.match(warnungen[0], /extraCommands/);
  konzept.teardown();
});

test('Ohne Konfiguration bleibt das Plugin höflich still statt zu scheitern', async () => {
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const handlers = konzept.setup({ store: { getConfig: () => ({ enabled: 1 }) }, client: {}, log, extraCommands: [] });
  const antworten = [];
  await handlers.interactionCreate({
    guildId: 'G', commandName: 'konzept', isChatInputCommand: () => true, isAutocomplete: () => false, isButton: () => false, isModalSubmit: () => false,
    reply: async (p) => antworten.push(p), memberPermissions: { has: () => true },
  });
  assert.match(antworten[0].content, /nicht eingerichtet/); // KONZEPT_TEAM_URL/TOKEN fehlen in der Test-Umgebung
  konzept.teardown();
});
