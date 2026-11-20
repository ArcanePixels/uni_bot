# Konzept-Team (Plugin)

Das Plugin `konzept-team` verbindet den Bot mit dem **Konzept-Team**: einem eigenen Dienst, in dem
mehrere KI-Agenten einen Auftrag verstehen, im Internet recherchieren, prüfen und ein fertiges
Ergebnis schreiben (ein Konzept, eine Namensliste, ein Vergleich ...).

Im Discord sieht das so aus:

1. `/konzept neu auftrag:Ich suche zehn Namen für eine neue Foto-App`
2. Der Bot postet den **Plan** des Teams mit drei Knöpfen: *Plan bestätigen*, *Neu planen …*, *Abbrechen*.
   Erst nach der Bestätigung wird recherchiert. Eine Fehldeutung fällt so nach Sekunden auf.
3. Während der Arbeit zeigt der Bot den Fortschritt (welcher Agent, wie viele Quellen).
4. Zum Schluss postet er die **Kurzfassung**, die **Quellen** als Links und das **vollständige Ergebnis als Datei**.

Weitere Befehle:

| Befehl | Was er tut |
|---|---|
| `/konzept liste` | zeigt die letzten Ergebnisse (nur für dich sichtbar) |
| `/konzept zeigen` | öffnet ein fertiges Ergebnis (mit Vorschlagsliste beim Tippen) |
| `/konzept status` | zeigt, ob das Konzept-Team erreichbar ist und gerade arbeitet |

Zusätzlich meldet der Bot in einem Kanal deiner Wahl, wenn ein Konzept fertig ist, auch bei Läufen,
die jemand im Browser des Konzept-Teams gestartet hat.

---

## Was du brauchst

- Das **Konzept-Team** als Dienst, vom Bot aus erreichbar (z. B. im selben Docker-Netz).
  Einrichtung steht in dessen `README.md` und `docker-compose.yml`.
- Den **Token**, den das Konzept-Team für den Bot erzeugt (`KT_BOT_TOKEN`).

## Einrichtung

**1. Konzept-Team starten.** Dort einen Token erzeugen (`python server.py --make-bot-token`), in die
`.env` des Konzept-Teams als `KT_BOT_TOKEN` eintragen und den Dienst im **selben Docker-Netz** wie den Bot
starten. Der Dienst veröffentlicht keinen Port nach außen; der Bot erreicht ihn über den Dienstnamen,
z. B. `http://konzept-team:8765`.

**2. Bot einstellen.** In der `.env` des Bots:

```
KONZEPT_TEAM_URL=http://konzept-team:8765
KONZEPT_TEAM_TOKEN=<derselbe Wert wie KT_BOT_TOKEN>
```

**3. Plugin einspielen.** Den Ordner `plugins/konzept-team/` auf den Server legen (er liegt im Repo und wird
nur lesend in den Bot eingebunden, siehe `docker-compose.yml`).

**4. Neues Bot-Image.** Dieses Plugin bringt einen eigenen Slash-Befehl mit. Dafür hat der Bot-Kern eine
kleine Erweiterung bekommen (`ctx.extraCommands`, siehe [plugin-entwickeln.md](plugin-entwickeln.md)). Deshalb
muss einmalig das **Image des Bots neu gebaut oder geladen** werden, siehe [aktualisieren.md](aktualisieren.md).
Danach genügt für Plugins wieder ein Neustart.

```bash
docker compose up -d bot
docker compose logs bot --tail 30 | grep -i -E "plugin|Slash"
```

Im Log steht dann zum Beispiel `... Slash-Commands angemeldet (+1 von Plugins: /konzept)`.

**5. Im Dashboard freischalten.** Neuer Reiter **Konzept-Team** (Gruppe Inhalte):

| Feld | Bedeutung |
|---|---|
| Aktiv | schaltet `/konzept` auf diesem Server frei (Standard: aus) |
| Erlaubte Rolle | wer die Rolle hat, darf Aufträge starten. Administratoren dürfen immer. Ohne Rolle dürfen nur Administratoren |
| Sperrzeit in Minuten | Wartezeit zwischen zwei Aufträgen pro Person (Administratoren ausgenommen) |
| Kanal für Meldungen | dorthin meldet der Bot fertige Konzepte aus dem Browser. Leer = keine Meldungen |

**6. Rechte des Bots.** In den Kanälen, in denen `/konzept` benutzt wird, braucht der Bot
**Nachrichten senden**, **Links einbetten** und **Dateien anhängen**. Für den Meldungs-Kanal prüft das
Dashboard es und zeigt es unter dem Feld an.

## Wer darf was entscheiden?

- Starten darf, wer die erlaubte Rolle hat (oder Administrator ist).
- Über den **Plan** entscheidet, wer den Auftrag gestartet hat, oder ein Administrator. Alle anderen
  bekommen eine kurze Absage, die nur sie sehen.
- Es läuft **immer nur ein Auftrag gleichzeitig**. Ein zweiter Start meldet, dass das Team gerade beschäftigt ist.

## Was dabei an wen geht

- Der Text des Auftrags geht vom Bot an das Konzept-Team, und die Recherche-Ergebnisse kommen als Antwort zurück.
- Läuft das Konzept-Team mit einem **Cloud-Modell** (Standard auf dem Server), gehen Auftrag und die gelesenen
  Webseiten-Texte an **ollama.com**. Für private Aufträge sollte das nicht genutzt werden. Weise deine
  Mitglieder darauf hin, keine persönlichen Daten in Aufträge zu schreiben.
- Das Konzept-Team speichert Aufträge und Ergebnisse in seinem Datenordner, dazu den Discord-Namen
  der Person, die den Auftrag gestartet hat (zur Nachvollziehbarkeit). Das gehört in eure
  Datenschutzerklärung, siehe [datenschutz.md](datenschutz.md).
- Der Bot merkt sich pro Server nur, welche Aufträge er gerade verfolgt und welche Fertig-Meldungen schon
  gepostet sind (IDs), damit nach einem Neustart nichts doppelt oder gar nicht ankommt.

## Sicherheit

- Der Token ist das einzige Zugriffsmittel. Wer ihn hat, kann Aufträge starten. Er gehört nur in die `.env`
  von Bot und Konzept-Team, **nie** ins Git.
- Das Konzept-Team lauscht nur im Docker-Netz, hat keine Browser-Oberfläche im Server-Betrieb und prüft Token
  und Host bei jeder Anfrage. Falsche Token werden gebremst.
- Jeder Lauf verbraucht Rechenzeit bzw. Cloud-Kontingent. Deshalb: Rolle statt „alle", Sperrzeit und höchstens
  ein Lauf gleichzeitig.

## Fehlerbehebung

| Meldung im Discord | Ursache |
|---|---|
| „beim Bot nicht eingerichtet" | `KONZEPT_TEAM_URL` / `KONZEPT_TEAM_TOKEN` fehlen oder der Bot wurde nach dem Eintragen nicht neu gestartet |
| „nicht freigeschaltet" | im Dashboard unter Konzept-Team **Aktiv** einschalten |
| „fehlt dir die Berechtigung" | Rolle im Dashboard einstellen oder Administrator sein |
| „lehnt den Bot ab (falscher Token)" | Token beim Bot und beim Konzept-Team weichen ab |
| „gerade nicht erreichbar" | Konzept-Team läuft nicht, oder Bot und Konzept-Team liegen nicht im selben Docker-Netz |
| „Keine Verbindung zum Modell-Dienst" im Auftrag | beim Konzept-Team ist Ollama nicht erreichbar oder das Cloud-Modell nicht angemeldet (`ollama signin`) |
| `/konzept` erscheint nicht | Bot-Image ist noch das alte (Schritt 4) oder die Befehle sind noch nicht bei Discord angekommen (bis zu einer Stunde bei globalen Befehlen, meist Sekunden) |

## Dateien

- `plugins/konzept-team/plugin.json`: Dashboard-Reiter
- `plugins/konzept-team/bot.js`: Befehle, Knöpfe, Verfolgen der Aufträge, Fertig-Meldungen
- `plugins/konzept-team/_client.js`: Verbindung zum Konzept-Team (HTTP, Token)
- `plugins/konzept-team/_logic.js`: Nachrichten und Berechtigungsprüfung (reine Funktionen)
- `bot/test/konzept-team.test.js`: Tests ohne Discord (`node --test bot/test/konzept-team.test.js`)
