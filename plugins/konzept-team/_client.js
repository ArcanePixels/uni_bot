/**
 * Verbindung zum Konzept-Team (HTTP-Schnittstelle /api/bot/v1, geschützt mit einem Token).
 *
 * Adresse und Token kommen aus der Umgebung des Bots:
 *   KONZEPT_TEAM_URL    z. B. http://konzept-team:8765 (im selben Docker-Netz)
 *   KONZEPT_TEAM_TOKEN  derselbe Wert wie KT_BOT_TOKEN beim Konzept-Team
 */

export class TeamError extends Error {
  /**
   * @param {string} message  lesbar, darf dem Nutzer angezeigt werden
   * @param {{status?: number, offline?: boolean, data?: object}} [info]
   */
  constructor(message, { status = 0, offline = false, data = {} } = {}) {
    super(message);
    this.name = 'TeamError';
    this.status = status;
    this.offline = offline;
    this.data = data;
  }
}

export function createClient({
  baseUrl = process.env.KONZEPT_TEAM_URL,
  token = process.env.KONZEPT_TEAM_TOKEN,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
} = {}) {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  const secret = String(token ?? '').trim();
  const configured = Boolean(base && secret);

  async function call(method, path, body) {
    if (!configured) {
      throw new TeamError('Das Konzept-Team ist beim Bot nicht eingerichtet (KONZEPT_TEAM_URL und KONZEPT_TEAM_TOKEN fehlen).');
    }
    let res;
    try {
      res = await fetchImpl(`${base}/api/bot/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new TeamError('Das Konzept-Team ist gerade nicht erreichbar.', { offline: true });
    }
    let data = {};
    try {
      data = await res.json();
    } catch {
      // Antwort ohne JSON: unten wird sie über den Statuscode gemeldet.
    }
    if (!res.ok) {
      const text =
        res.status === 401 ? 'Das Konzept-Team lehnt den Bot ab (falscher Token).'
        : res.status === 503 ? 'Die Bot-Schnittstelle des Konzept-Teams ist nicht eingerichtet.'
        : data.error || `Das Konzept-Team meldet Fehler ${res.status}.`;
      throw new TeamError(text, { status: res.status, data });
    }
    return data;
  }

  const id = (runId) => encodeURIComponent(runId);
  return {
    configured,
    status: () => call('GET', '/status'),
    runs: async (limit = 10) => (await call('GET', `/runs?limit=${limit}`)).runs ?? [],
    run: (runId) => call('GET', `/runs/${id(runId)}`),
    konzept: (runId) => call('GET', `/runs/${id(runId)}/konzept`),
    start: (idea, result, requestedBy) =>
      call('POST', '/runs', { idea, result: result || '', requested_by: requestedBy || '' }),
    plan: (runId, body) => call('POST', `/runs/${id(runId)}/plan`, body),
    cancel: (runId) => call('POST', `/runs/${id(runId)}/cancel`, {}),
  };
}
