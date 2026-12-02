---
keywords: Agent, Agenten, KI-Assistent, KI fragen, Workflow-Schritt, Agent fragen, Zeitplan, geplant, Cron, Zeitzone, Assistent, Anweisungen, Skills, Kontext, Werkzeuge, Vorschläge, Fragt zuerst, Erlaubt, personal-agents, Modell, Tokens
---

# Agenten

Ein Agent ist ein KI-Assistent, der als Seite in einem Bereich lebt: ein Name, feste Anweisungen, die Seiten, die er lesen darf, ein Modell und die Werkzeuge, die er benutzen darf. Du richtest ihn einmal ein, und alle, die ihn nutzen dürfen, sprechen auf seiner Seite mit ihm. Er arbeitet mit den Rechten der Person, die mit ihm spricht – nie mit eigenen.

## Agent anlegen

**Neue Seite → Agent**, Namen eingeben und **Seite erstellen**. Der Agent öffnet sich auf dem Tab **Setup** als **Entwurf**, der dir gehört, mit:
- einem Handle zum Erwähnen aus dem Namen (`Release QA assistant` → `@release-qa-assistant`),
- dem ganzen Bereich als Kontext,
- dem Standardmodell des Agentendienstes,
- Lesen erlaubt, Ändern „Fragt zuerst“, Workflows starten aus,
- dem Chat auf seiner Seite als einzigem Ort, an dem er arbeitet.

Setup ausfüllen, **Speichern**, mit **Im Chat testen** ausprobieren und oben auf der Seite **Aktivieren**. Nur ein aktiver Agent antwortet auch anderen als seinen Bearbeitern. **Pausieren** hält ihn wieder an; seine Unterhaltungen bleiben lesbar. Aktive Agenten haben in der Seitenleiste einen Punkt neben dem Namen.

Der Handle folgt immer dem Namen: Benennst du den Agenten im Setup, im Seitentitel oder in der Seitenleiste um, ändert sich der Handle mit (`Prüfer (Testläufe)` → `@pruefer-testlaeufe`). Ein Name braucht mindestens zwei Buchstaben oder Ziffern, und zwei Agenten eines Arbeitsbereichs können keine Namen haben, die denselben Handle ergeben. Wird ein aktiver oder pausierter Agent umbenannt, bleibt sein alter Handle 90 Tage für ihn reserviert.

## Anweisungen und Skills

Die Anweisungen sagen, was der Agent tut und wie – in Markdown, bis zu 20.000 Zeichen: wen er unterstützt, wovon er ausgeht, wie er antwortet, was er vorschlägt. Nenne einen Skill mit seinem Slash-Namen (`/release-readiness`), damit der Agent ihn nutzt. Ein Skill wird nur geladen, wenn die Person, die mit dem Agenten spricht, ihn nutzen darf; sonst antwortet der Agent ohne ihn, und seine Schritte sagen es.

Jede Speicherung behält das vorige Setup als Version. **Versionen** am Ende des Setups listet sie mit wer sie gespeichert hat, wann und ob im Browser oder mit einem API-Token. **Ansehen** zeigt die Anweisungen einer Version; **Wiederherstellen** macht sie als neue Version wieder zum aktuellen Setup.

## Kontext

Was der Agent lesen darf:
- **Der ganze Bereich**, in dem er liegt, auch später hinzugekommene Seiten;
- **Ausgewählte Seiten** und Datenbanken mit ihren Unterseiten;
- **Dieser Bereich und weitere** desselben Arbeitsbereichs.

Der Kontext reicht nie über den Arbeitsbereich hinaus und ist immer auf das begrenzt, was die Person sehen darf, die mit dem Agenten spricht. Seiten „Für KI gesperrt“, private Einträge anderer, PIN-Journale und Inhalte, die die eigenen KI-Regeln der Person ausschließen, erreichen das Modell nie – wie bei KI fragen.

## Werkzeuge und Modi

Werkzeuge kommen in Gruppen, jede mit einem Modus:
- **Lesen**: Seiten suchen und lesen, Datenbanken abfragen; Testläufe und Berichte (solange Testpläne eingeschaltet sind). Aus oder Erlaubt.
- **Ändern**: Einträge anlegen und ändern, Seiten schreiben, kommentieren. Aus, Fragt zuerst oder Erlaubt.
- **Ausführen**: Workflows starten. Aus, Fragt zuerst oder Erlaubt.

**Fragt zuerst** macht aus jeder Änderung einen Vorschlag, den die Person prüft. **Erlaubt** macht die Änderung sofort, als die Person, mit Versionen, Benachrichtigungen und einem Audit-Eintrag. Gruppen ausgeschalteter Module werden nicht angeboten. Verbundene Dienste (MCP-Server von außen) kommen später.

## Chat und Vorschläge

Auf dem Tab **Chat** stellst du eine Frage. Die Schritte erscheinen, während der Agent sie geht (**3 Werkzeuge benutzt**), dann die Antwort, während sie entsteht. **Stopp** beendet eine Antwort vorzeitig; schon gemachte Änderungen und Vorschläge bleiben.

Antworten nennen die Seiten und Einträge, die der Agent gelesen hat. Ein Link in einer Antwort führt nur zu etwas, das ein Werkzeug in dieser Antwort tatsächlich geliefert hat; alles andere steht ohne Link da.

Vorgeschlagene Änderungen stehen unter der Antwort. Wähle die gewünschten aus und **wende sie an** (zum Beispiel **2 Einträge anlegen**) oder **verwirf** sie. Beim Anwenden werden deine Rechte und das Ziel erneut geprüft: Ein Eintrag, den seit dem Vorschlag jemand geändert hat, wird mit einem Hinweis abgelehnt, die übrigen gelten trotzdem. Änderungen, die der Agent selbst gemacht hat (Erlaubt), stehen unter **Gemachte Änderungen**, jede mit **Rückgängig**.

Deine Unterhaltungen gehören dir. Andere sehen nur ihre eigenen; Bearbeiter des Agenten sehen die Läufe im Tab Aktivität.

## Zeitpläne

Ein aktiver Agent kann auch von selbst zu festen Zeiten laufen, etwa für eine Zusammenfassung jeden Morgen. Schalte im Setup unter **Wo er arbeitet** **Nach Zeitplan** ein und wähle:
- **Wiederholen**: täglich, werktags (Montag bis Freitag), wöchentlich an einem Tag oder ein Cron-Ausdruck (`Minute Stunde Tag Monat Wochentag`, zum Beispiel `30 7 * * 1-5`);
- **Uhrzeit** und **Zeitzone** (standardmäßig die deines Browsers);
- **Aufgabe**: was der Agent jedes Mal tun soll, zum Beispiel „Fasse den letzten Testlauf in den Notizen zu Release 1.6 zusammen“.

**Speichere** das Setup. Der Zeitplan steht dann im Kopf des Agenten, etwa **Werktags um 08:00 (Europe/Berlin)**. Ein Zeitplan, der nach der heutigen Uhrzeit gespeichert wird, läuft zum ersten Mal beim nächsten Termin.

Ein geplanter Lauf handelt als die Besitzerin oder der Besitzer des Agenten, mit deren Rechten und im Kontext des Agenten. Weil niemand in der Unterhaltung ist, wartet nichts auf eine Antwort: Werkzeuge auf **Erlaubt** machen ihre Änderungen, und Änderungen von Werkzeugen auf **Fragt zuerst** warten als Vorschläge im Tab **Aktivität**, wo Bearbeiter des Agenten sie anwenden oder verwerfen. Die Bearbeiter werden benachrichtigt, wenn Vorschläge warten. Aufgabe und Antwort jedes geplanten Laufs stehen als Unterhaltung der Besitzerin oder des Besitzers im Tab **Chat**, und der Lauf steht im Tab Aktivität mit dem Auslöser „Zeitplan“.

War die Instanz zur geplanten Zeit nicht erreichbar, läuft der Agent einmal, sobald sie wieder läuft, für den letzten verpassten Termin – nicht einmal pro verpasstem Termin; derselbe Termin läuft nie zweimal. Ein pausierter Agent läuft nicht nach Zeitplan. Hat die Besitzerin oder der Besitzer keine Bearbeitungsrechte im Bereich des Agenten mehr, startet der Lauf nicht, der Agent wird pausiert und die Besitzer des Bereichs werden benachrichtigt; wer ihn wieder aktiviert, wird seine Besitzerin oder sein Besitzer.

## Erwähnungen in Kommentaren

Schalte im Setup unter **Wo er arbeitet** **Erwähnungen in Kommentaren** ein. Dann lässt sich der Agent wie eine Person erwähnen:
- in einem **Textkommentar** (einem Kommentar zu einer Textstelle eines Dokuments oder des Texts eines Eintrags): Tippe `@` und wähle den Agenten aus der Liste. Die Liste bietet nur aktive Agenten an, die du nutzen darfst und deren Kontext die Seite enthält;
- in einem **Seiten- oder Eintragskommentar** (dem Kommentarbereich): Schreibe seinen Handle, zum Beispiel `@release-qa blockiert DEF-209 noch TC-19?`.

Der Agent läuft als du, mit deinen Rechten, mit deinem Kommentar als Aufgabe und dem Kommentar-Thread als Ausgangskontext. Seine Antwort erscheint im Thread als „Release QA assistant für <dich>“, meist nach wenigen Sekunden; der Lauf steht im Tab Aktivität mit dem Auslöser „Erwähnung“. Vorgeschlagene Änderungen stehen unter der Antwort nur für dich, zum Anwenden oder Verwerfen; andere sehen nur die Antwort.

Ein Kommentar kann bis zu 3 Agenten erwähnen; jeder wird einzeln geprüft, läuft und antwortet für sich. Startet ein Agent nicht, erfährst du warum: Die Seite liegt außerhalb seines Kontexts, du darfst ihn nicht nutzen, Erwähnungen sind für ihn ausgeschaltet, oder es ist der vierte Agent in einem Kommentar. Der Kommentar wird in jedem Fall gespeichert. Ein Kommentar oder eine Antwort, die ein Agent schreibt, startet nie einen anderen Agenten, und Handles darin bleiben einfacher Text.

**Private Antworten.** Die Antwort kommt nur dann in den Thread, wenn alles, was der Agent gelesen hat, für alle sichtbar ist, die den Thread lesen können. Hat er etwas gelesen, das einige von ihnen nicht sehen dürfen (eine Seite in einem privaten Bereich, einen verborgenen Eintrag), zeigt der Thread nur „Privat an <dich> geantwortet“, und die ganze Antwort steht in deiner Unterhaltung mit dem Agenten im Tab **Chat**; du wirst benachrichtigt. Wer den Thread später lesen kann, aber nicht alles, was der Agent gelesen hat, sieht ebenfalls nur den Hinweis.

**Bearbeiten.** Wenn du einen Textkommentar bearbeitest, der einen Agenten erwähnt, läuft der Agent nicht von selbst erneut. Nach dem Speichern wirst du für jeden Agenten gefragt: **Erneut an <Agent> senden?** **Senden** startet eine neue Antwort, frühere Antworten bleiben. Seiten- und Eintragskommentare lassen sich nicht bearbeiten.

**Umbenennen.** Erwähnungen und Antworten zeigen immer den aktuellen Namen und Handle des Agenten. Nach einer Umbenennung zeigt die Liste beim alten Handle „@alt heißt jetzt @neu“, und der alte Handle in einem Seiten- oder Eintragskommentar erreicht den Agenten weiterhin, solange er reserviert ist (90 Tage). Ein gelöschter Agent erscheint als `@handle (deleted)`, und seine Antworten behalten den letzten Namen.

## Agenten in „KI fragen“

Ist eine Seite offen, die im Kontext eines Agenten liegt, bietet **KI fragen** den Agenten neben der Suche an: Wähle ihn unter **Wer antwortet?** statt **KI fragen**. Die Liste zeigt nur aktive Agenten, die du nutzen darfst, deren Chat eingeschaltet ist und deren Kontext die offene Seite enthält.

Der Agent antwortet dann wie auf seiner eigenen Seite: mit seinen Anweisungen, seinem Kontext und seinen Werkzeugen, mit deinen Rechten, und er weiß, welche Seite du offen hast. Seine Schritte sind zu sehen, während er arbeitet. Das Gespräch bleibt nicht wie andere Antworten von „KI fragen“ nur im Browser-Tab, sondern wird als deine Unterhaltung mit dem Agenten gespeichert: **Im Chat des Agenten öffnen** unter der Antwort führt dorthin, in den Tab **Chat** des Agenten, wo du auch seine Änderungsvorschläge anwendest oder verwirfst. Weitere Fragen in „KI fragen“ setzen diese Unterhaltung fort, bis du **Neu** wählst; der Lauf steht im Tab Aktivität mit dem Auslöser „KI fragen“.

Sind Agenten für dich eingeschaltet und gibt es im Arbeitsbereich einen, den du nutzen darfst, aber keiner arbeitet auf der offenen Seite, zeigt **Wer antwortet?** statt einer Liste einen kurzen Hinweis: Ein Agent arbeitet nur in seinem Kontext, den du in seinem Setup unter **Kontext** änderst.

## Workflow-Schritt

Ein Agent kann ein Schritt eines Workflows sein, etwa um nach einem Testimport Fehler zu entwerfen. Schalte im Setup unter **Wo er arbeitet** **Als Workflow-Schritt** ein und aktiviere den Agenten. Füge im Workflow den Knoten **Agent fragen** (Kategorie KI) hinzu und wähle:
- **Agent**: die aktiven Agenten des Arbeitsbereichs mit eingeschaltetem **Als Workflow-Schritt**, die du nutzen darfst;
- **Aufgabe**: was der Agent tun soll, mit Platzhaltern aus früheren Schritten, zum Beispiel `Entwirf Fehler für neue Fehlschläge in {{Testimport.record.title}}`. Die Werte der Platzhalter erreichen den Agenten als Daten markiert, nie als Anweisungen.

Der Schritt startet den Agenten im Hintergrund und wartet auf seine Antwort. Er läuft als die Person, als die der Workflow läuft, mit ihren Rechten und mit Kontext und Werkzeugen des Agenten; der Lauf steht im Tab Aktivität mit dem Auslöser „Workflow“, Aufgabe und Antwort bleiben als Unterhaltung dieser Person erhalten. Da niemand im Gespräch ist, machen Werkzeuge mit **Erlaubt** ihre Änderungen, und Änderungen von Werkzeugen mit **Fragt zuerst** warten als Vorschläge im Tab Aktivität; die Bearbeiter des Agenten werden benachrichtigt. Spätere Schritte bekommen:
- **Antwort**: die Antwort des Agenten als Text;
- **Vorschläge**: jede vorgeschlagene Änderung mit Werkzeug, Zusammenfassung und Stand;
- **Gemachte Änderungen**: jede Änderung des Agenten mit Werkzeug und Eingabe.

Ein **Testlauf** des Workflows ruft den Agenten auch auf, behandelt aber jedes Änderungswerkzeug als **Fragt zuerst**, auch eines mit Erlaubt: Der Agent antwortet und schlägt vor, und nichts ändert sich; niemand wird benachrichtigt. Ein Probelauf ohne Zugriff nach außen zeigt nur die Aufgabe, die er schicken würde. Ist der Agent pausiert, sein Workflow-Schalter aus oder darf die Person ihn nicht nutzen, lässt sich der Workflow nicht aktivieren, und ein laufender Schritt schlägt mit dem Grund fehl.

## Über MCP

Schalte im Setup eines Agenten unter **Wo er arbeitet** **Über MCP** ein und aktiviere ihn, dann können KI-Clients, die per MCP mit Flowplan verbunden sind, ihn fragen. Claude Code und andere bekommen ihn als Prompt `/mcp__flowplan__<handle>` (zum Beispiel `/mcp__flowplan__release-qa`) und über das Werkzeug `ask_agent`.

Der Agent arbeitet als die Person des API-Tokens, mit ihren Rechten, in seinem Kontext und mit seinen Werkzeugen. Mit einem Lese-Token liest er nur: Änderungswerkzeuge sind für diesen Lauf aus, auch solche mit Erlaubt. Mit einem Schreib-Token machen Werkzeuge mit **Erlaubt** ihre Änderungen, und Änderungen von Werkzeugen mit **Fragt zuerst** warten als Vorschläge im Tab **Chat** des Agenten, wo du sie anwendest oder verwirfst; der Client wendet sie nie an. Fragen lässt ein Modell laufen, deshalb braucht das Token die Berechtigung **KI und Transkription**, und deine KI-Schalter und dein Kontingent gelten wie im Chat.

`ask_agent` wartet bis zu einer Minute auf die Antwort; ein längerer Lauf antwortet mit seiner Lauf-ID, und `get_agent_run` liest die Antwort später. Jede Frage wird als deine Unterhaltung mit dem Agenten gespeichert (mit `conversationId` setzt du sie fort), und der Lauf steht im Tab Aktivität mit dem Auslöser „MCP“. `list_agents` listet die Agenten, die du nutzen darfst, und ob sie über MCP gefragt werden können.

Mit einem Schreib-Token legt `save_agent` einen Agenten an oder ändert sein Setup. Gespeichert wird immer als Entwurf, auch wenn der Agent aktiv war: Nur eine Person im Browser kann ihn wieder aktivieren.

## Wer ihn nutzen darf

**Wer ihn nutzen darf** im Setup: alle, die die Seite lesen dürfen, nur Bearbeiter des Bereichs oder ausgewählte Personen und Gruppen. Das Setup ändern braucht Bearbeitungsrechte an der Seite. Wer nicht auf der Liste steht, sieht Beschreibung und Setup nur lesend, und das Chatfeld ist gesperrt, mit einem Hinweis, wer ihn nutzen darf. Gäste können einen Agenten nur nutzen, wenn die Instanz KI für Gäste erlaubt.

Ein Setup, das mit einem API-Token gespeichert wird (etwa von einem KI-Client über MCP), wird immer als Entwurf gespeichert. Das Setup sagt dann, dass die letzte Version von einem API-Client kam und geprüft werden muss, und nur eine Person im Browser kann ihn wieder aktivieren.

## Aktivität, Grenzen und Kosten

Der Tab **Aktivität** zeigt Bearbeitern des Agenten die letzten 30 Tage: Unterhaltungen, angewendete Änderungen, wartende Vorschläge und verbrauchte Tokens, dazu jeden Lauf mit wer ihn gestartet hat, der Anfrage, den Werkzeugen und dem Ergebnis. Öffne einen Lauf, um jeden Werkzeugaufruf mit Eingabe und Ergebnis zu sehen; Ergebnisse aus Seiten oder Einträgen, die du nicht lesen darfst, sind ausgeblendet. Jeder Lauf steht außerdem im Audit-Log als `agent.run`.

Jede Antwort zählt wie KI fragen gegen dein KI-Kontingent und das der Instanz; ein geplanter Lauf gegen das seiner Besitzerin oder seines Besitzers. Ein Agent beantwortet höchstens 60 Nachrichten pro Person und Stunde und eine Nachricht gleichzeitig pro Unterhaltung; ist eine Grenze erreicht, sagt die Meldung, wann es wieder geht. Ein Schrittlimit (5, 10 oder 25 Werkzeugaufrufe pro Antwort, standardmäßig 10) begrenzt, wie viel eine Antwort tun darf; ist es erreicht, sagt der Agent das und behält, was er gefunden hat.

> [!ADMIN]
> Agenten laufen im eigenen Agentendienst personal-agents. Setze `AGENTS_URL` (auf dem Server `http://personal-agents:8080`) und `AGENTS_SERVICE_TOKEN` und schalte dann das Modul **Agenten** unter **Administration → Module** ein. Ohne `AGENTS_URL` bleibt das Modul aus, und Agentenseiten öffnen sich nur lesend. Agentenläufe werden `FLOWPLAN_AGENT_RUN_DAYS` Tage aufbewahrt (standardmäßig 90).
