# Versanddialog: Mail-Inhalt nach Adress-Verwendung – Implementation Plan (Nachtrag 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Im Rechnungs-Versanddialog bestimmt die Verwendung der angehakten Adressen, was sie erhalten (Rechnung, Anhänge oder beides).

**Architecture:** Eine reine Funktion klassifiziert die angehakten Adressen (`routeInvoiceRecipients`). `sendInvoiceRouted` bekommt zwei optionale Empfängergruppen und verschickt bis zu drei Mails (Rechnung mit Anhängen / Rechnung ohne Anhänge / Anhänge ohne Rechnung). Der Dialog hakt beim Anhaken einer Anhänge-Adresse alle Anhänge an und erklärt die Verteilung.

**Tech Stack:** React 18 + TS, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-customer-mail-routing-design.md` (Abschnitt „Änderung 2“). Baut auf Plan 1 und dem Nachtrag „merge-pages“ auf (beide umgesetzt).

## Global Constraints

- UI-Texte deutsch. Strict TS (`noUnusedLocals`, `noUnusedParameters`); Typecheck-Ratsche (`npm run typecheck:ratchet`, Baseline 30) keine neuen Fehler; ESLint ohne neue Fehler in geänderten Zeilen.
- Interner Zweckwert bleibt `delivery_note` (Anzeige „Anhänge“).
- **Ist keine Anhänge-Adresse angehakt, ist das Verhalten exakt wie bisher** (bestehende Tests bleiben unverändert grün).
- Bei Einfüge-Kunden bleibt es bei einer ZUGFeRD-Mail pro Rechnung und Adresse; Gruppe „nur Rechnung“ bekommt nie Anhänge.
- Tests nur in Docker (FTEST wie in `docs/superpowers/plans/2026-11-13-auth.md` „Testlauf“/`CLAUDE.md`; Backend wird nicht geändert).

## Review Focus

1. Anhänge-Adresse angehakt, aber keine Anhänge ausgewählt → kein Versand, verständliche Meldung (nichts wurde verschickt, kein Entwurf freigegeben). Test Task 16 (Validierung als reine Funktion) und Task 15.
2. Nur Anhänge-Adressen angehakt (keine Rechnungsempfänger) → Versand blockiert, bevor `releaseForOutput` einen Entwurf freigibt. Task 16.
3. Dieselbe Adresse als Haupt-E-Mail und als Anhänge-Adresse (andere Schreibweise) → wird genau einmal und als Anhänge-Adresse behandelt; keine Doppelmail. Test Task 14.
4. Rechnungsmail schlägt fehl → keine Anhänge-Mail; Anhänge-Mail schlägt fehl → Rechnung nicht erneut, Meldung wie bisher (`failed`). Test Task 15.
5. Zwei verschiedene Rechnungs-PDFs (mit/ohne Anhangsseiten) werden beide archiviert (Archiv dedupliziert per SHA, `ON CONFLICT … DO NOTHING`) – kein „nicht archiviert“-Fehlalarm. Prüfung in Task 15 (Lesen von `backend/services/archiveService.js`/`routes/email.js`, Ergebnis im Bericht).

---

### Task 14: Empfänger-Klassifizierung

**Files:**
- Modify: `src/utils/mailRouting.ts`, `src/utils/__tests__/mailRouting.test.ts`

**Interfaces:**
- Produces: 
  ```ts
  export interface InvoiceRouting { full: string[]; invoiceOnly: string[]; attachmentRecipients: string[] }
  export function routeInvoiceRecipients(c: RoutedCustomer, selected: string[]): InvoiceRouting;
  export function validateInvoiceRouting(routing: InvoiceRouting, attachmentCount: number): string | null; // deutsche Fehlermeldung oder null
  ```
- Verhalten `routeInvoiceRecipients`: `selected` getrimmt, ohne Leerstrings, case-insensitiv dedupliziert (erste Schreibweise bleibt). Eine Adresse zählt als Anhänge-Adresse, wenn sie (case-insensitiv) einer **aktiven** Zusatzadresse mit `purpose === 'delivery_note'` entspricht; als Rechnungs-Adresse bei `purpose === 'invoice'`; sonst (Hauptadresse, Allgemein, Mahnung, manuell) „full“. Ist `attachmentRecipients` leer, landen **alle** Adressen in `full` (`invoiceOnly: []`). Gleiche Adresse mit mehreren Zusatz-Einträgen: Anhänge-Zweck hat Vorrang vor Rechnung.
- Verhalten `validateInvoiceRouting`: `full` und `invoiceOnly` beide leer → `'Bitte mindestens eine Adresse wählen, die die Rechnung erhält (nicht nur Anhänge-Adressen).'`; `attachmentRecipients` nicht leer und `attachmentCount === 0` → `'Für die Anhänge-Adresse sind keine Anhänge ausgewählt.'`; sonst `null`.

- [ ] **Step 1: Failing Tests:** keine Anhänge-Adresse → alles in `full`; Anhänge + Rechnung + Hauptadresse → drei Gruppen korrekt; Mahn-Adresse und manuelle Adresse → `full`; inaktive Anhänge-Adresse zählt nicht; Dedupe/Schreibweise (`Anhang@X.de` vs `anhang@x.de`, Leerzeichen); Haupt-E-Mail = Anhänge-Adresse in anderer Schreibweise → einmal, als Anhänge-Adresse; Reihenfolge je Gruppe = Eingabereihenfolge; Validierung: beide Fälle und `null`.
- [ ] **Step 2:** `FTEST src/utils/__tests__/mailRouting.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren (vorhandenen Trim-/Dedupe-Helfer wiederverwenden).
- [ ] **Step 4:** → PASS. Commit `feat(mail): classify selected invoice recipients by purpose`.

### Task 15: Versand in bis zu drei Gruppen

**Files:**
- Modify: `src/utils/invoiceSend.ts`, `src/utils/__tests__/invoiceSend.test.ts`, `src/components/InvoiceManagement.tsx`, `src/components/Dashboard.tsx`

**Interfaces:**
- Consumes: `routeInvoiceRecipients`, `validateInvoiceRouting`, `InvoiceRouting` (Task 14), bestehendes `sendInvoiceRouted`.
- Produces: `SendInvoiceRoutedParams` erhält optional `invoiceOnlyRecipients?: string[]` und `attachmentRecipients?: string[]` (beide Default `[]`); `recipients` bleibt die Gruppe „full“. Ergebnis-Typ unverändert; für den ausdrücklichen Anhänge-Versand gilt: `separateMail` = Status dieser Mail (`sent`/`failed`), `separateRecipients` = `attachmentRecipients`.
- Verhalten, wenn `attachmentRecipients` **leer** ist: exakt wie bisher (Gruppen `invoiceOnlyRecipients` sind dann ebenfalls leer). Wenn **nicht leer**:
  1. Gruppe `recipients` (full, falls nicht leer): wie bisher gerendert und versendet (Einfüge-Option/Modus greifen), aber **ohne** Fallback-Versand an Anhänge-Adressen: nicht Zusammenführbares hängt lose an dieser Mail.
  2. Gruppe `invoiceOnlyRecipients` (falls nicht leer): eigene Mail mit demselben Rechnungsformat/den gewählten Formaten (bei Einfüge-Kunden nur `zugferd`), PDF ohne `embeddedFiles`/`appendedFiles`, ohne lose Anhänge.
  3. Danach `apiService.sendAttachmentsEmail(attachmentRecipients, invoice, attachments)` mit **allen** `attachments`, nie werfend (Status `sent`/`failed`, Logging wie bisher).
  Schlägt eine Rechnungsmail fehl (wirft oder `success:false`), wird nichts weiter versendet und der Fehler weitergereicht (bereits versendete frühere Gruppen bleiben versendet; die Fehlermeldung nennt, an wen die Rechnung schon ging — kurze Ergänzung im geworfenen Fehler). `result` = Ergebnis der letzten erfolgreichen Rechnungsmail; `embedded`/`fellBack` beziehen sich nur auf Gruppe 1.
- Callers (`InvoiceManagement` Einzel- und Sammelversand, `Dashboard`): statt `recipients: allEmails` → `routeInvoiceRecipients(customer, allEmails)`, vor dem Aufruf `validateInvoiceRouting(routing, attachmentCount)`; bei Fehlermeldung `alert(...)` und Abbruch **vor** `releaseForOutput`. `attachmentCount` = Anzahl der zu versendenden Anhänge (hochgeladene + ausgewählte Rechnungsanhänge). Im Sammelversand (derzeit nicht erreichbar) gleiche Logik pro Rechnung; ein Validierungsfehler zählt dort als Fehler der Rechnung. Erfolgsmeldung: bei ausdrücklichem Anhänge-Versand mit Status `sent` ergänzen `separateMailNote` die Meldung nicht doppelt — der Single-Alert nennt zusätzlich „Anhänge separat an <adressen> versendet.“ (nur wenn `attachmentRecipients` nicht leer und Status `sent`).

- [ ] **Step 1: Failing Tests** (`invoiceSend.test.ts`, wie die bestehenden mit gemocktem `apiService`/`generateInvoicePDF`/`classifyAttachments`/Logger): (a) keine Anhänge-Adresse → bestehende Tests unverändert grün (Regression); (b) full + invoiceOnly + attachmentRecipients: genau drei Aufrufe in der Reihenfolge Rechnung-mit-Anhängen (`recipients`), Rechnung-ohne-Anhänge (`invoiceOnlyRecipients`, PDF-Aufruf ohne `embeddedFiles`/`appendedFiles`, lose Anhänge `[]`), `sendAttachmentsEmail(attachmentRecipients, invoice, allAttachments)`; (c) nur invoiceOnly + attachmentRecipients (kein full) → zwei Aufrufe, kein Merge, Anhänge nur in der Anhänge-Mail; (d) full-Gruppe mit nicht Zusammenführbarem und Anhänge-Adresse → Datei lose an der full-Mail, kein zusätzlicher Fallback-Versand; (e) Rechnungsmail der invoiceOnly-Gruppe wirft → `sendAttachmentsEmail` nicht aufgerufen, Fehlermeldung nennt die bereits belieferten Adressen; (f) Anhänge-Mail wirft → `separateMail: 'failed'`, Rechnungen nur je einmal gesendet; (g) Einfüge-Kunde mit `formats: ['zugferd','xrechnung']` → invoiceOnly-Mail nur `zugferd`.
- [ ] **Step 2:** `FTEST src/utils/__tests__/invoiceSend.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren, Aufrufer anpassen. Zusätzlich lesen und im Bericht festhalten: dass zwei verschiedene Rechnungs-PDFs derselben Rechnung (Archiv, `ON CONFLICT (document_type, document_id, format, sha256) DO NOTHING`) beide ohne Fehler archiviert werden (Review Focus 5).
- [ ] **Step 4:** `FTEST` gesamte Suite, Typecheck-Ratsche, ESLint auf geänderten Dateien, `npm run build`. Commit `feat(invoice): route invoice, attachments and full mails by address purpose`.

### Task 16: Dialog

**Files:**
- Modify: `src/components/EmailSendModal.tsx`

**Interfaces:**
- Consumes: `routeInvoiceRecipients`, `validateInvoiceRouting`, `EMAIL_PURPOSE_LABELS` (Tasks 2/14).

- [ ] **Step 1:** Beim **Anhaken** einer Adresse mit Verwendung „Anhänge“ (aktive Zusatzadresse mit `purpose === 'delivery_note'`) werden alle Rechnungsanhänge (`document.attachments`) in `selectedDocumentAttachmentIds` aufgenommen (bereits angehakte bleiben); Abhaken der Adresse ändert die Anhang-Auswahl nicht. Nur für Rechnungen (`isInvoice`) und nicht im Sammelmodus.
- [ ] **Step 2:** Unter der Empfängerliste eine Zusammenfassung (nur bei Rechnungen, nur wenn eine Anhänge-Adresse angehakt ist), z. B. „Rechnung an: a@…, b@… · Anhänge an: c@…“ bzw. „Rechnung mit Anhängen an: …“ je Gruppe aus `routeInvoiceRecipients`; Gruppen ohne Adressen entfallen.
- [ ] **Step 3:** In `handleSend` vor `onSend`: `validateInvoiceRouting(routing, <Anzahl hochgeladener Anhänge + ausgewählter Rechnungsanhänge>)`; bei Meldung `alert(...)` und Abbruch. Der Senden-Button bleibt wie bisher aktiv, die Prüfung passiert beim Klick (gleiches Muster wie die vorhandene „Keine E-Mail-Adresse“-Prüfung).
- [ ] **Step 4:** `FTEST` gesamte Suite, Typecheck-Ratsche, ESLint, `npm run build`. Commit `feat(invoice): tick attachments and explain routing in the send dialog`.

### Task 17: Gesamtprüfung

- [ ] **Step 1:** `FTEST` (gesamte Suite), `docker build -t openbills-fe-check .`.
- [ ] **Step 2:** Szenario (Wegwerf-Skript außerhalb des Repos, echter Code mit gemocktem `apiService`): Burgbad-Kunde (invoice@ „Rechnung“, deliverynote@ „Anhänge“), Rechnung + 2-seitiges Lieferschein-PDF + DOCX: (a) nur invoice@ angehakt, Einfüge-Option an → eine Mail, PDF mit Anhangsseiten, DOCX an deliverynote@ (bisheriges Verhalten); (b) invoice@ + deliverynote@ angehakt → Mail an invoice@ nur 1 Seite ohne Anhänge, Mail an deliverynote@ mit PDF und DOCX, keine Anhangsseiten im Rechnungs-PDF; (c) zusätzlich Hauptadresse → diese Mail mit Rechnung+Anhängen (Seiten, DOCX lose). Nicht Geprüftes nennen (Browser, SMTP).
