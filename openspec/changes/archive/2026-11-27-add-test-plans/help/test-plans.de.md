---
keywords: Testplan, Testfälle, Testlauf, QA, Regression, Funktionstest, Suite, Bericht
---

# Testpläne

Plane Funktionstests in einer Datenbank: Testfälle in Suiten, verknüpft mit den Stories, die sie prüfen, und Testläufe, die festhalten, was bestanden hat. Ein Testplan ist eine gewöhnliche [Datenbank](databases) – Filter, Ansichten, Dashboards und CSV-Export funktionieren auch hier.

## Testplan anlegen

**Neue Seite → Datenbank → Art: Testplan.** Du kannst eine Datenbank als **Anforderungen** wählen, zum Beispiel deine User Stories. Der Plan bekommt dann eine Relation „Anforderung“ dorthin. Wählst du keine, hat der Plan nur den „Link zur Anforderung“ (eine Adresse, etwa ein Jira-Vorgang); eine Relation kannst du später hinzufügen.

Jeder Eintrag ist ein Testfall mit Titel, Suite, Priorität, Vorbedingungen, Schritten (einer pro Zeile), erwartetem Ergebnis, Anforderung, Link zur Anforderung und letztem Ergebnis. Die Ansicht **Testfälle** gruppiert sie nach Suite.

## Suiten

**Neue Suite** in der Ansicht „Testfälle“ legt eine Suite an; sie erscheint sofort als leere Gruppe. Einen Namen, den es schon gibt, lehnt Flowplan ab. Um einen Testfall in eine andere Suite zu verschieben, änderst du seine Suite.

## Tests ausführen

In der Ansicht **Testläufe** wählst du **Testlauf starten** und gibst Name, Build oder Version, Umgebung, Tester und die Suiten an. Der Lauf behält eine Kopie jedes Testfalls, wie er beim Start ist – spätere Änderungen ändern diesen Lauf nicht.

**Ausführen** zeigt einen Testfall nach dem anderen: Vorbedingungen, nummerierte Schritte und erwartetes Ergebnis. Halte **Bestanden**, **Fehlgeschlagen**, **Blockiert** oder **Übersprungen** mit den Knöpfen oder den Tasten ++P++, ++F++, ++B++ und ++S++ fest (nicht beim Tippen in einem Feld). Für „Fehlgeschlagen“ brauchst du einen Link zum Fehler. Mehrere Personen können gleichzeitig im selben Lauf Ergebnisse festhalten.

Die Adresse der Seite merkt sich den offenen Lauf – ein Link oder Neuladen öffnet ihn wieder.

## Der Bericht

**Testlauf abschließen** öffnet den Bericht:

- die Erfolgsquote: Bestanden ÷ (Bestanden + Fehlgeschlagen + Blockiert)
- die Anzahl je Ergebnis, auch „Nicht ausgeführt“
- die fehlgeschlagenen und blockierten Testfälle mit tatsächlichem Ergebnis und Link zum Fehler
- was seit dem vorigen Lauf behoben und was neu fehlgeschlagen ist
- die Ergebnisse je Suite
- **Zusammenfassung kopieren**, als Text für einen Chat oder ein Ticket

Den Bericht gibt es auch, solange der Lauf noch läuft. **Wieder öffnen** macht einen abgeschlossenen Lauf wieder bearbeitbar.

## Letztes Ergebnis

Flowplan setzt das **letzte Ergebnis** jedes Testfalls aus dem neuesten Lauf, der ein Ergebnis für ihn hat. Du kannst Testfälle danach filtern, gruppieren und auswerten wie nach jeder Auswahl-Eigenschaft.

## Abdeckung der Anforderungen

Füge dem Testplan eine Ansicht hinzu, die nach **Anforderung** gruppiert. Jede Gruppe ist eine Story mit ihren Testfällen und deren letztem Ergebnis.

## Kopien, Archive und die API

Beim Duplizieren eines Testplans und im Archiv des Arbeitsbereichs kommen seine Testläufe mit. Eine Seite aus einer Vorlage beginnt ohne Testläufe. Ergebnisse von Einträgen, die du nicht sehen darfst, bleiben zurück.

Die API (die Befehle `testrun.*`, `GET /api/test-runs` und `GET /api/test-run`) und die MCP-Werkzeuge `list_test_runs` und `test_run_report` lesen Testläufe und halten Ergebnisse fest.

> [!ADMIN]
> Testpläne lassen sich unter **Einstellungen → Funktionen** ausschalten oder in der Administration für die ganze Instanz. Vorhandene Testläufe und ihre Ergebnisse bleiben erhalten.
