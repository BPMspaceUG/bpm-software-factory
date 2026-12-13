# SF-8: Verbindliches visuelles Design der Statusseite

**Status:** Planned
**Erstellt:** 2026-12-13

## Abhängigkeiten
- SF-7 (Pro-Repo-PR-Dashboard) — liefert die Struktur (Karten, Chips, Checks), die hier nur noch gestylt wird. Kein neues HTML-Markup, keine neue Logik.

## User Stories
- Als Betreiber möchte ich eine Statusseite, die wie ein durchgestaltetes Produkt aussieht (Typografie, Farben, Abstände), nicht wie unformatiertes Standard-HTML, damit ich sie gerne benutze statt sie nur zu ertragen.

## Außerhalb des Umfangs
- Neue Inhalte, neue Datenquellen, neues Markup — reines Re-Styling der bestehenden Struktur aus SF-7/SF-1.
- Logo, Header-Struktur, EN/DE-Umschalter, Footer-Inhalt (Version/Commit/Build) — das ist der Taildash-Vertrag aus SF-7 und bleibt unverändert, nur farblich/typografisch angepasst.

## Hintergrund
SF-7 wurde korrekt nach Spec gebaut, aber die Spec hatte das Design nur als "Ausgangspunkt, nicht als Pflicht" markiert — deshalb kam Standard-Browser-Styling statt eines gestalteten Looks heraus. Diese Spec macht das Design verbindlich, mit konkreten, prüfbaren Werten statt einer losen Vorlage.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen die Seite wird gerendert, dann bindet sie im `<head>` die Google-Fonts-URL `https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@700;800&family=Public+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap` ein (per `<link>`, siehe Technische Anforderungen für Details).
- [ ] AK-2: Angenommen die Seite wird gerendert, dann enthält das `<style>`-Element die CSS-Variablen `--bg`, `--surface`, `--surface-2`, `--line`, `--ink`, `--ink-dim`, `--ink-faint`, `--accent`, `--good`, `--good-bg`, `--warn`, `--warn-bg` mit genau den Werten aus dem Abschnitt "Design-Tokens" unten, für Dunkel- und Hellmodus (über `@media (prefers-color-scheme: light)`).
- [ ] AK-3: Angenommen eine Repo-Karte (`.pr-card`) wird gerendert, dann nutzt ihr Titel die Schrift `'Big Shoulders Display'`, Fließtext nutzt `'Public Sans'`, PR-Nummern/Chips/Checks nutzen `'IBM Plex Mono'`.
- [ ] AK-4: Angenommen ein Status-Chip wird gerendert ("bereit zu mergen" / "Konflikt mit main" / "Entwurf" / "wird geprüft"), dann hat er die Pill-Form (`border-radius: 999px`) und die jeweilige Semantikfarbe aus den Design-Tokens (grün/amber/grau/amber), nicht die aktuellen Rot-/Grün-/Gelbtöne aus SF-7.
- [ ] AK-5: Angenommen die Seite wird auf einem schmalen Bildschirm (<600px) angezeigt, dann bleibt das Karten-Grid einspaltig lesbar (bereits bestehendes Verhalten aus SF-7/SF-3, hier nur mit den neuen Abständen/Radien erhalten).
- [ ] AK-6: Angenommen die Seite wird im Browser mit `prefers-color-scheme: dark` und ohne diese Einstellung geöffnet, dann sind in beiden Fällen Kontrast und Lesbarkeit erhalten (Tokens aus beiden Design-Tokens-Blöcken, kein hartcodiertes Schwarz/Weiß außerhalb der Variablen).

## Design-Tokens
Dunkel (Standard):
```css
--bg: #12171c; --surface: #1a2127; --surface-2: #212830; --line: rgba(255,255,255,.09);
--ink: #edf1f3; --ink-dim: #93a1ab; --ink-faint: #5c6a74;
--accent: #52bcc8; --good: #74d183; --good-bg: rgba(116,209,131,.14);
--warn: #e3ab52; --warn-bg: rgba(227,171,82,.14);
```
Hell (`@media (prefers-color-scheme: light)`):
```css
--bg: #eef1f2; --surface: #ffffff; --surface-2: #f4f6f7; --line: rgba(20,33,38,.1);
--ink: #16232a; --ink-dim: #55666e; --ink-faint: #8b9aa1;
--accent: #1b7986; --good: #2f8f49; --good-bg: rgba(47,143,73,.12);
--warn: #a4680c; --warn-bg: rgba(164,104,12,.12);
```

## Edge Cases
- EC-1: Google Fonts nicht erreichbar (z. B. Netzwerkproblem beim Betrachter) → Browser fällt auf `system-ui, sans-serif` zurück (als `font-family`-Fallback definiert), Seite bleibt benutzbar, kein Crash serverseitig möglich, da rein clientseitiges CSS.

## Technische Anforderungen (optional)
- Betrifft ausschließlich das CSS in `runner/status.ts` (`renderStatusPage`/zugehörige Style-Konstanten) — kein neues HTML-Markup, keine neue Logik, keine neuen Dateien.
- Referenzimplementierung mit exakt diesen Tokens: Prototyp-Artefakt vom 2026-12-13 (Dashboard-Mockup), CSS-Klassen `.card`/`.pr-card`, `.chip.ready`/`.chip.conflict`/`.chip.draft`/`.chip.checking`, `.card-count`.
- Schriftgrößen/Abstände können aus der Referenzimplementierung übernommen werden (Karten-Padding `1.15rem 1.2rem 1.3rem`, `border-radius: 12px`, Chip-Padding `.14rem .5rem`), das sind jedoch keine AK — nur die Farb-/Schrift-/Pill-Form-Kriterien oben sind verbindlich geprüft.

## Offene Fragen
- Keine

## Product Decisions
- Design wird diesmal über prüfbare Akzeptanzkriterien mit konkreten Werten festgeschrieben statt als unverbindliche Vorlage — SF-7 zeigte, dass "Ausgangspunkt, nicht Pflicht" von der Factory korrekt als "optional" gelesen wird (2026-12-13).
