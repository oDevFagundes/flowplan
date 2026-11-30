---
keywords: automatisierte Tests, CI, Pipeline, JUnit, Playwright, pytest, Jest, Cypress, GitHub Actions, Azure Pipelines, Token, wackelig
---

# Automatisierte Tests

Deine automatisierten Tests bleiben in eurem Repository und laufen in eurer Pipeline. Flowplan nimmt ihre Ergebnisse in einen [Testplan](test-plans) auf – in dieselben Testläufe, Berichte und dasselbe letzte Ergebnis wie beim manuellen Testen.

## Einen Test mit einem Testfall verknüpfen

Jeder Testfall hat eine ID wie `TC-12`. Schreib sie in den Namen des Tests: `test("TC-12 lehnt eine Reklamation ohne Chargennummer ab", …)`. Ein Tag oder eine Eigenschaft mit der ID geht auch, ebenso `tc_12` in Python-Testnamen. Alternativ trägst du den vollen Namen des Tests (`Datei › Name`) als **Automatisierungs-ID** des Testfalls ein.

Setze bei jedem Testfall **Automatisierung** auf Manuell, Automatisiert oder Beides. **Testlauf starten** kann dann nur manuelle oder nur automatisierte Testfälle aufnehmen.

## Ein Token für die Pipeline

**Einstellungen → API → Nur Testergebnisse senden (CI)**, Testplan und Gültigkeit wählen (standardmäßig 90 Tage). Das Token (`fpr_…`) kann nur Ergebnisse an diesen einen Plan senden; alles andere lehnt es ab. Leg es als Secret der Pipeline ab, z. B. `FLOWPLAN_TEST_TOKEN`, nie im Repository.

## Ergebnisse senden

Lass dein Testwerkzeug einen JUnit-XML-Bericht schreiben (Playwright-Reporter `junit`, pytest `--junitxml`, `jest-junit`, Maven Surefire, Cypress, .NET-Logger) und sende ihn nach den Tests – auch wenn Tests fehlschlagen:

```yaml
# GitHub Actions
- name: Ergebnisse an Flowplan senden
  if: always()
  env:
    FLOWPLAN_TEST_TOKEN: ${{ secrets.FLOWPLAN_TEST_TOKEN }}
  run: |
    curl --fail-with-body -sS -X POST "https://flowplan.example.com/api/test-runs/import" \
      --url-query "page=<ID des Testplans>" --url-query "pipeline=$GITHUB_WORKFLOW" \
      --url-query "job=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" \
      -H "Authorization: Bearer $FLOWPLAN_TEST_TOKEN" -H "Content-Type: application/xml" \
      --data-binary @results.xml
```

In Azure Pipelines läuft derselbe Schritt mit `condition: always()`; die geheime Variable muss über `env` in das Skript (`FLOWPLAN_TEST_TOKEN: $(FLOWPLAN_TEST_TOKEN)`).

Jeder Bericht startet einen neuen Testlauf mit der Kennzeichnung **CI**, oder mit `run=<ID>` geht er in einen offenen Lauf. Ein Lauf, den der Bericht gestartet hat oder der mit **Automatisierte Tests starten** gestartet wurde, ist **Abgeschlossen**, sobald seine Ergebnisse da sind; ein Lauf, den eine Person gestartet hat, **läuft** weiter. Mit `complete=false` bleibt ein Lauf für weitere Berichte offen (etwa bei aufgeteilten Jobs), mit `complete=true` beim letzten wird er abgeschlossen. Ein fehlgeschlagener Test behält seinen Fehler als tatsächliches Ergebnis und den Link zum Pipeline-Job als Link zum Fehler; ein Test, der erst beim Wiederholen bestand, zählt als bestanden und ist **wackelig** markiert, sofern der Bericht die Wiederholung zeigt (Surefire, pytest-rerunfailures, wiederholte Testfälle – der JUnit-Bericht von Playwright zeigt sie nicht); Tests ohne passenden Testfall stehen unter **Tests ohne Testfall**. Personen können in einem laufenden Lauf weiter Ergebnisse festhalten oder ändern; einen abgeschlossenen Lauf öffnen sie dazu erst wieder.

## Erst die Verknüpfung prüfen

Mit `dryRun=true` siehst du, welcher Test welchen Testfall erreicht, ohne dass etwas festgehalten wird. KI-Assistenten tun dasselbe mit dem MCP-Werkzeug `check_test_link`.

## Von einem KI-Assistenten einrichten lassen

Starte über MCP den Prompt **setup_test_automation** (in Claude Code `/flowplan:setup_test_automation`) im Repository: Er holt sich die Anleitung für dein Framework und deine CI (`get_test_automation_guide`), schreibt Tests mit den Fall-IDs (`list_test_cases`), prüft die Verknüpfung und ergänzt den Pipeline-Schritt. Das Token legst du selbst an.

## Die Pipeline aus Flowplan starten

Im Testplan unter **… → Pipeline für automatisierte Tests** verbindest du einen GitHub-Actions-Workflow oder eine Azure-Pipelines-Pipeline mit einem Zugriffstoken (GitHub: fein abgestuftes Token für dieses Repository mit „Actions: Read and write“; Azure: persönliches Zugriffstoken mit „Build: Read & execute“). **Testlauf starten → Automatisierte Tests starten** startet die Pipeline dann mit den Eingaben `flowplan_run` und `environment` – deklariere beide im Workflow (`workflow_dispatch`-Inputs) bzw. in der Pipeline (`parameters`) und gib beim Senden `run=$flowplan_run` mit. Der Lauf zeigt **Warte auf die Pipeline**, bis ihre Ergebnisse da sind, oder warum sie nicht starten konnte, mit **Erneut versuchen**. Ein Testfall, dessen Automatisierungs-ID mit der Datei beginnt, verlinkt den Test im Repository.

> [!ADMIN]
> Hinter einer Login-Sperre (Reverse Proxy mit Forward-Auth) lässt du genau `/api/test-runs/import` ohne Anmeldung durch, wie `/api/mcp`: Der Pfad nimmt nur ein Token für Testergebnisse an, ignoriert Cookies und Identitäts-Header und erlaubt 30 Importe pro Minute und Token. GitHub Enterprise und Azure DevOps Server brauchen `TEST_PIPELINE_ALLOWED_HOSTS`.
