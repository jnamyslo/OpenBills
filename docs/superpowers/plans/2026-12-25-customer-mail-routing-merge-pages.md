# Anhänge als Seiten zusammenführen – Implementation Plan (Nachtrag)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** „Anhänge einbetten“ erzeugt ein zusammengefügtes ZUGFeRD-PDF (Rechnung + Seiten der Anhänge). Die bisherige Variante (PDF/A-3-Dateianhänge) bleibt über eine Firmeneinstellung wählbar.

**Architecture:** Neues Firmenfeld `attachmentEmbedMode` (`pages` Standard | `files`). Ein neues Modul `mergeAttachments.ts` klassifiziert Anhänge (zusammenführbar: PDF, JPG, PNG) und hängt deren Seiten per pdf-lib an das jsPDF-Ergebnis, bevor `finalizePdfA` das PDF/A-3 mit `factur-x.xml` schließt. `invoiceSend.ts` wählt je nach Modus und führt Fallback für nicht Zusammenführbares aus.

**Tech Stack:** React 18 + TS, pdf-lib, Express (ES modules), PostgreSQL, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-customer-mail-routing-design.md` (Abschnitt „Änderung 2026-12-25“). Baut auf `docs/superpowers/plans/2026-12-25-customer-mail-routing.md` auf (Tasks 1–9 sind umgesetzt).

## Global Constraints

- UI-Texte deutsch. Strict TS (`noUnusedLocals`, `noUnusedParameters`); Typecheck-Ratsche (`npm run typecheck:ratchet`, Baseline 30 Fehler) darf keine neuen Fehler zeigen; ESLint ohne neue Fehler in geänderten Zeilen.
- Modi exakt: `pages` (Standard) und `files`. DB-Spalte `company.attachment_embed_mode VARCHAR(10) NOT NULL DEFAULT 'pages'` mit `CHECK (attachment_embed_mode IN ('pages','files'))`. Migration `018_attachment_embed_mode.js`, `name = '018_attachment_embed_mode'`, idempotent (`IF NOT EXISTS`).
- Zusammenführbar: PDF (`application/pdf` oder `.pdf`), JPG (`image/jpeg`, `.jpg`/`.jpeg`), PNG (`image/png`, `.png`). Alles andere sowie verschlüsselte/defekte PDFs und nicht lesbare Bilder gelten als nicht zusammenführbar.
- Reihenfolge im PDF: Rechnungsseiten, dann die Anhänge in Eingabereihenfolge. Bild = eigene A4-Seite (595.28 × 841.89 pt), Rand 36 pt, proportional auf die Fläche eingepasst, nicht vergrößert, zentriert.
- `factur-x.xml` bleibt eingebettet; Ausgabe ohne Anhänge bleibt byte-identisch zu vorher.
- Fallback-Grenze unverändert `MAX_EMBEDDED_PDF_BYTES = 15 * 1024 * 1024`. Ergebnis > 15 MB oder Fehler beim Zusammenführen → alle Anhänge in den Fallback (Rechnung ohne Anhänge, Anhänge separat bzw. lose wie in Plan 1).
- Kunden ohne Einbett-Option verhalten sich unverändert.
- Tests nur in Docker (FTEST/BTEST wie in `docs/superpowers/plans/2026-11-13-auth.md` „Testlauf“; Postgres-Container `obtest-db` auf Netzwerk `obtest`).

## Review Focus

1. Gemischte Auswahl (Lieferschein-PDF + Word-Datei): PDF-Seiten stecken im Rechnungs-PDF, nur die Word-Datei geht in den Fallback; Hinweistext nennt das. Test Task 12.
2. Passwortgeschütztes oder kaputtes PDF unter mehreren Anhängen: nur dieses geht in den Fallback, die anderen werden zusammengeführt. Test Task 11 (Klassifizierung) und Task 12.
3. Gleichnamige Anhänge / Data-URL-Präfix / Umlaute im Namen: für Seiten irrelevant, aber im Modus `files` weiter korrekt. Test Task 12 (Modus `files` unverändert).
4. Hochformat-, Querformat- und sehr kleine Bilder: korrekt eingepasst, nie außerhalb der Seite. Test Task 11.
5. Ergebnis > 15 MB (z. B. mehrere große Scans): kein Versand-Abbruch, alle Anhänge im Fallback. Test Task 12.

---

### Task 10: Firmeneinstellung `attachmentEmbedMode`

**Files:**
- Create: `backend/migrations/018_attachment_embed_mode.js`, `backend/tests/companyEmbedMode.test.js`
- Modify: `backend/migrations/index.js`, `backend/routes/company.js`, `src/types/index.ts`, `src/context/CompanyContext.tsx`, `src/components/settings/sections.ts`, `src/components/settings/ERechnungSection.tsx` (ggf. `src/components/Settings.tsx`, falls der Bereich für die Speichern-Leiste umverdrahtet werden muss)

**Interfaces:**
- Produces: `export type AttachmentEmbedMode = 'pages' | 'files'` und `Company.attachmentEmbedMode?: AttachmentEmbedMode` (`types/index.ts`); API-JSON `attachmentEmbedMode` in allen Company-Antworten (`GET /api/company`, Antwort von `PUT`), akzeptiert in `PUT /api/company` (anderer Wert → 400, fehlt → unverändert).

- [ ] **Step 1: Failing DB-Test** `companyEmbedMode.test.js` (Muster `customerMailRouting.test.js`, Login-/Request-Helfer aus `backend/tests/helpers`): GET liefert `attachmentEmbedMode === 'pages'`; PUT `{ attachmentEmbedMode: 'files' }` → Antwort und folgender GET `'files'`; PUT mit `'foo'` → 400 und Wert unverändert; PUT ohne das Feld (z. B. nur `name`) lässt den Wert unverändert.
- [ ] **Step 2:** `BTEST tests/companyEmbedMode.test.js` → FAIL.
- [ ] **Step 3:** Migration + `index.js`-Registrierung (`migration018`); in `company.js` beide Zeilenabbildungen (`GET /` und die Antwort von `PUT /`, je `attachmentEmbedMode: row.attachment_embed_mode`) und im `PUT` die Validierung gegen `['pages','files']` plus `updates.push`. Typ, Default `'pages'` in `CompanyContext.tsx`, `sections.ts` (`erechnung`.fields = `['attachmentEmbedMode']`).
- [ ] **Step 4:** UI: `ERechnungSection` erhält den Block „Anhänge in der E-Rechnung“ mit zwei Radio-Optionen, per `useSectionForm(getSection('erechnung').fields)` und `SaveBar` wie `MahnwesenSection`: **„Als Seiten anfügen (empfohlen)“** – „PDF- und Bild-Anhänge werden als Seiten hinter die Rechnung gehängt. Word- und Textdateien gehen separat.“ und **„Als PDF-Dateianhänge einbetten (PDF/A-3)“** – „Anhänge liegen unsichtbar im PDF und sind nur im Anhangs-Panel des PDF-Readers sichtbar.“ Hinweis darunter: „Gilt für alle Kunden mit der Option ‚Anhänge in die E-Rechnung einfügen‘.“ Prüfen, dass die Speichern-Leiste/Dirty-Logik (`SettingsDirtyContext`, vorhandene Tests unter `src/components/settings/__tests__`) für den bisher feldlosen Bereich funktioniert; Tests dort bei Bedarf anpassen.
- [ ] **Step 5:** `BTEST` (neue Datei + gesamte Backend-Suite), `FTEST` (gesamte Suite), Typecheck-Ratsche, ESLint. Commit `feat(settings): choose how attachments are embedded in e-invoices`.

### Task 11: Seiten zusammenführen im PDF

**Files:**
- Create: `src/utils/pdf/mergeAttachments.ts`, `src/utils/pdf/__tests__/mergeAttachments.test.ts`
- Modify: `src/utils/pdf/pdfA.ts`, `src/utils/pdf/zugferdGenerator.ts`, `src/utils/pdfGenerator.ts`, `src/utils/pdf/__tests__/pdfaSamples.test.ts`

**Interfaces:**
- Consumes: `EmbeddedFile` (`pdfA.ts`, `{ name: string; content: string /* base64, optional Data-URL-Präfix */; contentType: string }`).
- Produces (`mergeAttachments.ts`):
  - `classifyAttachments(files: EmbeddedFile[]): Promise<{ mergeable: EmbeddedFile[]; separate: EmbeddedFile[] }>` – Reihenfolge je Liste erhalten; Typ zuerst nach `contentType`, sonst nach Dateiendung; PDF nur zusammenführbar, wenn `PDFDocument.load` (ohne `ignoreEncryption`) gelingt und mindestens eine Seite hat; Bild nur, wenn `embedJpg`/`embedPng` gelingt.
  - `appendAttachmentPages(doc: PDFDocument, files: EmbeddedFile[]): Promise<void>` – hängt PDF-Seiten (`copyPages`, alle Seiten) und Bild-Seiten (siehe Global Constraints) an; wirft bei Fehlern.
- Produces (`pdfA.ts`): `finalizePdfA(pdfBytes, meta, facturX?, embeddedFiles?, appendedFiles?: EmbeddedFile[])` und `finalizePdfABlob` mit demselben fünften Parameter; die Seiten werden direkt nach dem Laden angehängt, nur zusammen mit `facturX`.
- Produces (`pdfGenerator.ts`): `PDFOptions.appendedFiles?: EmbeddedFile[]`, von `generateInvoicePDF` (Format `zugferd`, kein Entwurf) über `embedZUGFeRDXMLIntoPDF` bis `finalizePdfA` durchgereicht.

- [ ] **Step 1: Failing Tests** (`mergeAttachments.test.ts`, PDFs/Bilder im Test mit pdf-lib erzeugen, 1×1-PNG/JPG als Base64-Konstanten): Klassifizierung – PDF, JPG, PNG zusammenführbar; DOCX/TXT, verschlüsseltes PDF (mit `pdf-lib`-fremdem Beispiel oder minimalem Encrypt-Dictionary), Müll-Bytes als `.pdf`, Müll als `.png` → separate; Typ per Dateiendung bei `application/octet-stream`; Reihenfolge erhalten; Data-URL-Präfix wird akzeptiert. `appendAttachmentPages`/Ende-zu-Ende über `generateInvoicePDF({ format:'zugferd', appendedFiles })`: Seitenzahl = Rechnungsseiten + Seiten der PDF-Anhänge + Anzahl Bilder; Reihenfolge der Seiten (Prüfung der MediaBox/Seitengröße der Anhangsseiten); Bildseiten sind A4 und Bild liegt innerhalb der Ränder (Hoch-, Querformat, 1×1-Bild); `factur-x.xml` weiter in `/AF` (genau 1 Eintrag) und im XMP unverändert; zwei gleiche Eingaben → byte-identische Ausgabe; ohne `appendedFiles` byte-identisch zum bisherigen Ergebnis.
- [ ] **Step 2:** `FTEST src/utils/pdf/__tests__/mergeAttachments.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren (Bilder mit `embedJpg`/`embedPng`, Seite `doc.addPage([595.28, 841.89])`). Sample in `pdfaSamples.test.ts` ergänzen (`rechnung-zugferd-seiten.pdf`: ein PDF-Anhang, der selbst aus `generateInvoicePDF`/`generateQuotePDF` stammt, plus ein PNG und ein JPG).
- [ ] **Step 4:** `FTEST` gesamte Suite grün; `scripts/pdfa-validate.sh` ausführen (veraPDF + Mustang). Besteht das Seiten-Sample nicht, die verletzten PDF/A-Regeln (Klausel/Test-Nummer) und deren Ursache (Quell-PDF vs. Zusammenführung) im Bericht nennen – nicht stillschweigend ändern; liegt die Ursache in unserem Zusammenführungscode (z. B. kopierte Annotationen, fehlende Seitenattribute), im Rahmen des Moduls beheben. Commit `feat(pdf): append attachment pages to ZUGFeRD PDF`.

### Task 12: Versand-Orchestrierung und Texte

**Files:**
- Modify: `src/utils/invoiceSend.ts`, `src/utils/__tests__/invoiceSend.test.ts`, `src/components/EmailSendModal.tsx`, `src/components/CustomerManagement.tsx`, `src/components/InvoiceManagement.tsx`, `src/components/Dashboard.tsx` (nur Meldungstexte)

**Interfaces:**
- Consumes: `classifyAttachments` (Task 11), `PDFOptions.appendedFiles`, `Company.attachmentEmbedMode` (Task 10), bestehendes `sendInvoiceRouted`-Ergebnis `{ result, separateMail, embedded, fellBack, separateRecipients }`.
- Verhalten von `sendInvoiceRouted` (Option an, Anhänge vorhanden), `mode = company.attachmentEmbedMode ?? 'pages'`:
  - `files`: unverändert (alle Anhänge als `embeddedFiles`).
  - `pages`: `classifyAttachments`; `mergeable` per `appendedFiles` zusammenführen, `separate` (nicht Zusammenführbares) wie bisher in den Fallback-Versand (Lieferschein-Adresse, sonst lose). Ist `mergeable` leer, wird nur das normale ZUGFeRD-PDF erzeugt. Wirft die Erzeugung oder ist das Ergebnis > 15 MB: PDF ohne Anhänge neu erzeugen, **alle** Anhänge in den Fallback.
  - `embedded` = mindestens ein Anhang wurde ins PDF übernommen; `fellBack` = mindestens ein Anhang wurde nicht übernommen.
- Texte: `separateMailNote` sagt „konnten nicht in die Rechnungs-PDF eingefügt werden“ statt „eingebettet“ (sonst gleiche Struktur/Reihenfolge); Erfolgsmeldungen nennen „Anhänge in die PDF eingefügt“ statt „Anhänge eingebettet“; `EmailSendModal`-Hinweis: „Für diesen Kunden wird nur ZUGFeRD versendet; Anhänge werden in die E-Rechnung integriert.“; Checkbox in `CustomerManagement`: „Anhänge in die E-Rechnung einfügen (nur ZUGFeRD, eine E-Mail pro Rechnung)“, Hilfetext-Satz: „Lieferschein-Adressen werden nur genutzt, wenn Anhänge nicht in die E-Rechnung eingefügt werden können (z. B. Word-Dateien).“

- [ ] **Step 1: Failing Tests** (`invoiceSend.test.ts`, `classifyAttachments` und `generateInvoicePDF` gemockt, Logger gemockt): (a) Modus `pages`, nur PDF+PNG → ein Aufruf mit `appendedFiles` = beide, kein `embeddedFiles`, `embedded: true`, `fellBack: false`, kein zweiter Versand; (b) PDF + DOCX → `appendedFiles` = nur PDF, `sendAttachmentsEmail` an Lieferschein-Adresse nur mit DOCX, `embedded: true`, `fellBack: true`; ohne Lieferschein-Adresse hängt die DOCX lose an der Rechnungsmail; (c) nur DOCX → ein Aufruf ohne `appendedFiles`/`embeddedFiles`, `embedded: false`, `fellBack: true`; (d) Ergebnis > 15 MB → zweiter Aufruf ohne Anhänge, alle Anhänge im Fallback; (e) Erzeugung wirft → gleicher Fallback; (f) Modus `files` → wie bisher (`embeddedFiles`, kein `classifyAttachments`-Aufruf); (g) Modus fehlt (`undefined`) → verhält sich wie `pages`; (h) Option aus → unverändert; (i) Text-Test der `separateMailNote`-Ausgaben (neue Formulierung); bestehende Tests an die neuen Texte anpassen.
- [ ] **Step 2:** `FTEST src/utils/__tests__/invoiceSend.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren; Texte in den genannten Komponenten ersetzen (Suche nach „eingebettet“, „einbetten“, „Einbett“ in `src/`, nur Anzeigetexte ändern, Feldnamen bleiben).
- [ ] **Step 4:** `FTEST` gesamte Suite, Typecheck-Ratsche, ESLint auf geänderten Dateien, `npm run build`. Commit `feat(invoice): merge attachment pages into ZUGFeRD PDF with fallback`.

### Task 13: Gesamtprüfung (Nachtrag)

- [ ] **Step 1:** `BTEST` (gesamte Backend-Suite mit DB), `FTEST` (gesamte Frontend-Suite), `docker build -t openbills-fe-check .`, `scripts/pdfa-validate.sh` – alle grün bzw. Befunde benannt.
- [ ] **Step 2:** Szenario (ohne Browser, Wegwerf-Skript außerhalb des Repos): Kunde „Burgbad“ mit Einbett-Option, Modus `pages`: Rechnung (1 Seite) + 2-seitiges Lieferschein-PDF + PNG + DOCX → eine Mail an `invoice@` mit einer PDF mit 4 Seiten (Seitenzahl aus dem PDF geprüft), `factur-x.xml` vorhanden, DOCX-Mail an `deliverynote@`; dasselbe im Modus `files` (1 Seite, 3 Dateianhänge + XML); mit Mailpit-Container, soweit mit vertretbarem Aufwand möglich. Nicht Geprüftes ausdrücklich benennen (Browser, echter SMTP, Acrobat, KoSIT).
