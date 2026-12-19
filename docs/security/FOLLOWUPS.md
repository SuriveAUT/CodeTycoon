# Sicherheits-Restpunkte (Stand 19.12.2026, PR #22)

Diese Punkte sind aus dem Codex-Recheck 3 bekannt, waren schon vor PR #22 vorhanden und werden bewusst nicht in
diesem PR gelöst. Jeder Punkt braucht eigene Server-Logik und eine Datenmigration.

## Fund 9 – Börse: Idempotenz und serverseitige Buchungen

**Stand:** `POST /api/stocks/trade` meldet nur den Kurseinfluss. Gebucht wird im Client (Geld und Depot im
Spielstand). Wiederholt der Client die Meldung nach einem Netzfehler, zählt der Server den Handel doppelt. Das Depot
für die Verkaufsprüfung kommt aus dem letzten Save plus den Trades seither.

**Vorschlag:**
1. Jeder Trade bekommt eine Client-`requestId` (wie die Community-Pakete, `engine/community.js`). Der Server
   speichert sie eindeutig je Nutzer und beantwortet Wiederholungen mit dem ersten Ergebnis.
2. Neue Tabelle `stock_trades (user_id, request_id UNIQUE, stock_id, shares, direction, price, created_at)`. Kurs und
   Betrag legt der Server fest.
3. Depot und Börsensaldo werden aus diesem Journal berechnet. `stocks` im Save gilt dann nur noch als Anzeige-Cache;
   `sanitizeSave` übernimmt das Depot vom Server statt vom Client.
4. Der Client bucht erst nach der Bestätigung. Bei `unknown` fragt er mit derselben `requestId` nach.

**Tests:** Doppelte `requestId` bucht einmal. Ein Verkauf über dem Journal-Depot ergibt 400. Ein Save mit
manipuliertem `stocks` ändert das Depot nicht.

## Fund 10 – Wirtschaftliche Plausibilität der Saves

**Stand:** Der Server prüft Typen und Grenzen (`saveValidation.js`), Offline-Zeit, Prestige-Sprünge und XP ohne
Refactor. Ressourcen, Gebäude und `stats.total` können aber zwischen zwei Saves beliebig steigen.

**Vorschlag:**
1. Beim Save das Wachstum gegenüber dem letzten Server-Stand begrenzen. Obergrenze: verstrichene Serverzeit mal
   konservative Höchstproduktion, gerechnet aus Gebäuden und Boni des vorherigen Stands (dieselben Formeln wie
   `store/bonuses.js` liegen headless vor). Dazu ein großzügiger Faktor für Offline-Effizienz, Events und Boosts.
2. Wie bei den übrigen Anti-Cheat-Prüfungen flaggen statt blockieren. Geflaggte Konten fallen aus der Rangliste.
3. Rangliste und Wochenwertung nutzen nur serverseitig plausibilisierte Werte.
4. Die Grenzwerte mit `npm run sim` (Bot über mehrere Seeds) kalibrieren, damit ehrliches Spiel nie geflaggt wird.

**Tests:** Ein Save mit Ressourcensprung über der Obergrenze wird geflaggt. Ein Sim-Lauf über 48 h löst keinen Flag aus.
