# Kunden-Mailrouting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pro Kunde optionale Zweckadressen (Rechnung, Lieferschein, Mahnung) und die Option „Anhänge in E-Rechnung einbetten“; Rechnungs-/Mahnversand folgt diesen Einstellungen.

**Architecture:** `customer_emails.purpose` und `customers.embed_attachments` im Backend. Die Empfängerauflösung ist eine reine Funktion im Frontend (`mailRouting.ts`). Einbetten geschieht beim Erzeugen des ZUGFeRD-PDF/A-3 (`finalizePdfA`, pdf-lib). Eine Orchestrierungsfunktion (`invoiceSend.ts`) erzeugt PDF, entscheidet den Fallback (zu groß / Fehler) und versendet; das Backend bekommt nur eine neue Route für die separate Anhangs-Mail.

**Tech Stack:** React 18 + TS, pdf-lib, Express (ES modules), PostgreSQL, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-customer-mail-routing-design.md`

## Global Constraints

- UI-Texte deutsch. Strict TS (`noUnusedLocals`, `noUnusedParameters`); Typecheck-Ratsche (`npm run typecheck:ratchet`) darf keine neuen Fehler zeigen.
- Kategorien exakt: `general | invoice | delivery_note | reminder` (Default `general`). `embed_attachments` Default `false`.
- Kunden ohne Zweckadressen und ohne Einbett-Option verhalten sich unverändert.
- „Standard-Adressen“ = Haupt-E-Mail + aktive Zusatzadressen mit Zweck `general`. Zweckadressen gehören nicht dazu.
- Fallback-Grenze: `MAX_EMBEDDED_PDF_BYTES = 15 * 1024 * 1024` (Annahme aus der Spec).
- Pro E-Rechnung eine Mail, bei Einbett-Option nur Format `zugferd`.
- Migrationen idempotent (`IF NOT EXISTS`), Datei `017_customer_mail_routing.js`, `name = '017_customer_mail_routing'`.
- Tests laufen nur in Docker: `BTEST`/`FTEST` wie in `docs/superpowers/plans/2026-11-13-auth.md` („Testlauf“) bzw. `CLAUDE.md`. DB-Tests mit `describe.skipIf(!hasDb)`.

## Review Focus

1. Dieselbe Adresse mit Zweck `invoice` und als Haupt-E-Mail (auch anders geschrieben, `Rechnung@X.de` vs. `rechnung@x.de`) → kommt nur einmal vor. Test Task 2.
2. Zweckadresse inaktiv oder leer → gilt als nicht hinterlegt, Fallback auf Standard-Adressen. Test Task 2.
3. Anhang heißt `factur-x.xml`, zwei Anhänge haben denselben Namen, Name mit Umlauten, Inhalt als Data-URL → PDF bleibt gültig (PDF/A-3, veraPDF), nichts überschreibt das Factur-X-XML. Test Task 3.
4. Einbetten wirft oder PDF ist > 15 MB → Rechnung geht trotzdem raus, Anhänge getrennt bzw. lose. Test Task 5.
5. Zweite Mail (Anhänge) scheitert nach erfolgreicher Rechnungsmail → kein Abbruch/Doppelversand der Rechnung, Nutzer wird informiert. Test Task 5.

---

### Task 1: Datenmodell, Kunden-API, Typen

**Files:**
- Create: `backend/migrations/017_customer_mail_routing.js`, `backend/tests/customerMailRouting.test.js`
- Modify: `backend/migrations/index.js`, `backend/routes/customers.js`, `src/types/index.ts`, `src/services/api.ts`

**Interfaces:**
- Produces (TS, `types/index.ts`): `export type EmailPurpose = 'general' | 'invoice' | 'delivery_note' | 'reminder'`; `CustomerEmail.purpose?: EmailPurpose`; `Customer.embedAttachments?: boolean`.
- Produces (`api.ts`): `addCustomerEmail(customerId, email, label?, purpose?: EmailPurpose)` und `updateCustomerEmail(customerId, emailId, email, label?, purpose?: EmailPurpose)`; Rückgabetyp enthält `purpose: EmailPurpose`. `updateCustomer` akzeptiert `embedAttachments`.
- API-JSON: Zusatzadressen haben `purpose`, Kunden `embedAttachments` (Listen-GET, GET `/:id`, POST, PUT).

- [ ] **Step 1: Failing DB-Test** `customerMailRouting.test.js` (Muster `customerArchive.test.js`): neue Adresse ohne `purpose` → `purpose === 'general'`; mit `purpose: 'invoice'` → in `GET /api/customers` unter `additionalEmails[].purpose`; `purpose: 'foo'` → 400; PUT `/:customerId/emails/:id` ohne `purpose` lässt den Zweck unverändert; Kunde standardmäßig `embedAttachments === false`, nach PUT mit `embedAttachments: true` → `true` (Liste und `/:id`); PUT ohne das Feld lässt es unverändert.
- [ ] **Step 2:** `BTEST tests/customerMailRouting.test.js` → FAIL.
- [ ] **Step 3:** Migration: `ALTER TABLE customer_emails ADD COLUMN IF NOT EXISTS purpose VARCHAR(20) NOT NULL DEFAULT 'general'` mit `CHECK (purpose IN ('general','invoice','delivery_note','reminder'))`, `ALTER TABLE customers ADD COLUMN IF NOT EXISTS embed_attachments BOOLEAN NOT NULL DEFAULT false`; `down` entfernt beide. In `index.js` als `migration017` registrieren. In `customers.js`: `purpose` in beide `JSON_BUILD_OBJECT`s, `c.embed_attachments` in beide SELECT/GROUP BY und in alle vier Antwort-Objekte (`embedAttachments`), POST/PUT-Emails validieren `purpose` gegen die vier Werte (sonst 400, fehlt → `general` bei POST, unverändert bei PUT via `COALESCE`), `PUT /:id` setzt `embed_attachments = COALESCE($11, embed_attachments)`.
- [ ] **Step 4:** `BTEST tests/customerMailRouting.test.js` und `BTEST tests/migration015.test.js tests/customerArchive.test.js` → PASS.
- [ ] **Step 5:** Typen und `api.ts` anpassen (siehe Interfaces). Commit `feat(customers): purpose per email address and embed-attachments flag`.

### Task 2: Empfängerauflösung

**Files:**
- Create: `src/utils/mailRouting.ts`, `src/utils/__tests__/mailRouting.test.ts`

**Interfaces:**
- Produces: `EMAIL_PURPOSE_LABELS: Record<EmailPurpose, string>` (`Allgemein`, `Rechnung`, `Lieferschein`, `Mahnung`); `standardEmails(c: RoutedCustomer): string[]`; `purposeEmails(c, purpose: 'invoice' | 'delivery_note' | 'reminder'): string[]` (ohne Fallback); `resolveRecipients(c, purpose: 'invoice' | 'reminder'): string[]` (Zweckadressen, sonst `standardEmails`). `RoutedCustomer = Pick<Customer, 'email' | 'additionalEmails'>`. Alle Ergebnisse getrimmt, ohne Leerstrings, nach Kleinschreibung dedupliziert (erste Schreibweise bleibt), nur aktive Adressen; fehlendes `purpose` zählt als `general`.

- [ ] **Step 1: Failing Tests:** (a) ohne Zweckadressen liefert `resolveRecipients(c,'invoice')` Haupt- + aktive Zusatzadressen wie bisher; (b) mit `invoice`-Adresse nur diese, `reminder` weiter Standard; (c) `standardEmails` enthält keine Zweckadressen; (d) inaktive Zweckadresse → Fallback; (e) Haupt-E-Mail leer/`undefined`, `additionalEmails` `undefined` → `[]`; (f) Duplikat `Rechnung@X.de`/`rechnung@x.de` und Leerzeichen → einmal; (g) `purposeEmails(c,'delivery_note')` ist leer ohne Fallback.
- [ ] **Step 2:** `FTEST src/utils/__tests__/mailRouting.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren (gemeinsamer Helfer für Trim/Dedupe).
- [ ] **Step 4:** → PASS. Commit `feat(mail): resolve recipients per purpose`.

### Task 3: Anhänge in ZUGFeRD-PDF einbetten

**Files:**
- Modify: `src/utils/pdf/pdfA.ts`, `src/utils/pdf/zugferdGenerator.ts`, `src/utils/pdfGenerator.ts`
- Test: `src/utils/pdf/__tests__/pdfA.test.ts`, `src/utils/pdf/__tests__/pdfaSamples.test.ts`

**Interfaces:**
- Produces (`pdfA.ts`): `export interface EmbeddedFile { name: string; content: string /* base64, optional Data-URL-Präfix */; contentType: string }`; `finalizePdfA(pdfBytes, meta, facturX?, embeddedFiles?: EmbeddedFile[])` und `finalizePdfABlob` mit demselben vierten Parameter; eingebettete Dateien nur zusammen mit `facturX`.
- Produces (`pdfGenerator.ts`): `PDFOptions.embeddedFiles?: EmbeddedFile[]`, von `generateInvoicePDF` (Format `zugferd`, nicht Entwurf) an `embedZUGFeRDXMLIntoPDF` durchgereicht.

- [ ] **Step 1: Failing Tests** in `pdfA.test.ts`: ZUGFeRD-Rechnung mit zwei `embeddedFiles` → Katalog `/AF` hat 3 Einträge, Dateispezifikationen der Anhänge haben `AFRelationship = Supplement` (`factur-x.xml` bleibt `Alternative`), alle Namen stehen im `EmbeddedFiles`-Namensbaum, XMP unverändert (`fx:DocumentFileName` = `factur-x.xml`); Anhang namens `factur-x.xml` und zwei gleichnamige Anhänge → eindeutige Namen, das Factur-X-XML bleibt unverändert; Data-URL-Präfix wird entfernt (eingebettete Bytes = dekodierte Bytes); Umlaut-Name bleibt erhalten; ohne `embeddedFiles` bleibt die Ausgabe byte-identisch zu vorher (bestehender Determinismus-Test grün).
- [ ] **Step 2:** `FTEST src/utils/pdf/__tests__/pdfA.test.ts` → FAIL.
- [ ] **Step 3:** In `finalizePdfA` nach dem `factur-x.xml`-Attach je Datei `doc.attach(bytes, uniqueName, { mimeType, description: 'Anlage zur Rechnung', creationDate: meta.date, modificationDate: meta.date, afRelationship: AFRelationship.Supplement })`. Eindeutige Namen: Kollisionen (auch mit `factur-x.xml`, case-insensitiv) mit Suffix `_2`, `_3` vor der Endung auflösen. Reihenfolge = Eingabereihenfolge (deterministisch).
- [ ] **Step 4:** Tests → PASS. In `pdfaSamples.test.ts` ein Beispiel `rechnung-zugferd-anlagen.pdf` (zwei kleine PDF-/Text-Anhänge, einer mit Umlaut im Namen) ergänzen; `scripts/pdfa-validate.sh` ausführen (veraPDF + Mustang) → alle bestehen. Gelingt die Validierung wegen Offline/Docker nicht, im Commit-Text und im Abschlussbericht ausdrücklich vermerken.
- [ ] **Step 5:** Commit `feat(pdf): embed attachments into ZUGFeRD PDF/A-3`.

### Task 4: Backend-Route für separate Anhangs-Mail

**Files:**
- Modify: `backend/services/emailService.js`, `backend/routes/email.js`, `src/services/api.ts`
- Test: `backend/tests/attachmentsEmail.test.js`

**Interfaces:**
- Produces (`emailService.js`): `sendAttachmentsEmail(customerEmails: string[], invoiceData: { id, invoiceNumber, customerId, customerName, mailTitle? }, attachments: { name, content, contentType }[], companySettings): Promise<{ success: true, messageId: string }>`; Betreff `Anlagen zu Rechnung <Nr>` (bei `mailTitle` Stornorechnung: `Anlagen zu <mailTitle>`), schlichter HTML-Text (alle Werte per `escapeHtml`), History-`emailType: 'invoice_attachments'`, Dateinamen über `sanitizeFilename`, Data-URL-Präfix entfernen wie in `sendInvoiceEmailMultiFormat`. Wirft bei Fehler (History „failed“), wie die Multi-Format-Funktion.
- Produces (Route): `POST /api/email/send-attachments` Body `{ customerEmails: string[], invoiceData: { id, … }, attachments: [...] }` → `{ success, message }`; 400 bei leeren `customerEmails`/`attachments`, 404 unbekannte Rechnung, 400 bei Entwurf (`status === 'draft'`); Rechnungsdaten (Nummer, Titel, Kunde) kommen aus der DB (`loadInvoiceMeta` erweitern), nicht vom Client. Keine Archivierung.
- Produces (`api.ts`): `sendAttachmentsEmail(customerEmails: string[], invoiceData: Invoice, attachments: EmailAttachment[]): Promise<MailSendResult>`.

- [ ] **Step 1: Failing Tests** im Stil `emailRouting.test.js` (nodemailer + `../database.js` gemockt) für den Service: `to`, Betreff, Anzahl/Namen der Anhänge, HTML-Escaping von `<script>` im Rechnungsnummer-Feld, History-Typ; Route-Test (`describe.skipIf(!hasDb)`): leere Anhänge → 400, Entwurf → 400, unbekannte ID → 404.
- [ ] **Step 2:** `BTEST tests/attachmentsEmail.test.js` → FAIL.
- [ ] **Step 3:** Implementieren (Header-Gerüst aus `sendInvoiceEmailMultiFormat` wiederverwenden, nicht kopieren, wenn ein Helfer extrahiert werden kann, ohne dessen Verhalten zu ändern; sonst kompaktes eigenes Template).
- [ ] **Step 4:** → PASS, außerdem `BTEST tests/emailRouting.test.js tests/emailHtmlEscaping.test.js` weiter PASS. Commit `feat(email): separate mail for invoice attachments`.

### Task 5: Versand-Orchestrierung mit Fallback

**Files:**
- Create: `src/utils/invoiceSend.ts`, `src/utils/__tests__/invoiceSend.test.ts`

**Interfaces:**
- Consumes: `generateInvoicePDF` (Task 3), `blobToBase64` (`src/utils/blobUtils.ts`), `apiService.sendInvoiceEmailMultiFormat` / `sendAttachmentsEmail` (Task 4), `purposeEmails` (Task 2).
- Produces:
  ```ts
  export const MAX_EMBEDDED_PDF_BYTES: number; // 15 * 1024 * 1024
  export type SeparateMailStatus = 'none' | 'sent' | 'failed';
  export interface SendInvoiceRoutedParams {
    invoice: Invoice;            // freigegeben (nicht Entwurf)
    company: Company; customer: Customer;
    formats: ('zugferd' | 'xrechnung')[];
    recipients: string[];
    customText?: string;
    attachments: { name: string; content: string; contentType: string }[];
  }
  export interface SendInvoiceRoutedResult { result: MailSendResult; separateMail: SeparateMailStatus; embedded: boolean }
  export function sendInvoiceRouted(p: SendInvoiceRoutedParams): Promise<SendInvoiceRoutedResult>;
  export function separateMailNote(status: SeparateMailStatus): string; // '' | '' | ' – ACHTUNG: Die Anhänge-Mail ist fehlgeschlagen und muss separat versendet werden.'
  ```
- Verhalten: `customer.embedAttachments` aus oder keine Anhänge → wie bisher (jede Format-PDF erzeugen, Anhänge lose, `separateMail: 'none'`, `embedded: false`). Option an → nur Format `zugferd`; PDF mit `embeddedFiles: attachments`; ist `blob.size > MAX_EMBEDDED_PDF_BYTES` oder wirft die Erzeugung → PDF ohne Einbettung neu erzeugen und die Anhänge als „getrennt“ behandeln. Getrennte Anhänge: bei vorhandenen `purposeEmails(customer,'delivery_note')` nach der Rechnungsmail per `sendAttachmentsEmail` an diese (Status `sent`/`failed`, **nie** werfen); ohne Lieferschein-Adresse lose an die Rechnungsmail. Wirft die Rechnungsmail selbst, wird nichts weiter versendet und der Fehler weitergereicht.

- [ ] **Step 1: Failing Tests** (`apiService` und `pdfGenerator` per `vi.mock`): (a) Option aus → je Format ein `generateInvoicePDF`-Aufruf ohne `embeddedFiles`, Anhänge lose; (b) Option an mit `formats: ['zugferd','xrechnung']` → ein Aufruf, Format `zugferd`, `embeddedFiles` gesetzt, lose Anhänge `[]`, kein zweiter Versand, `embedded: true`; (c) Blob größer als Grenze → zweiter PDF-Aufruf ohne `embeddedFiles`, `sendAttachmentsEmail` an Lieferschein-Adressen, `embedded: false`; (d) Erzeugung wirft → gleicher Fallback; (e) Fallback ohne Lieferschein-Adresse → Anhänge lose an der Rechnungsmail, kein zweiter Versand; (f) `sendAttachmentsEmail` wirft → `separateMail: 'failed'`, kein Wurf, Rechnungsmail genau einmal gesendet; (g) Rechnungsmail wirft → `sendAttachmentsEmail` nicht aufgerufen; (h) Option an, keine Anhänge → ein Format `zugferd`, kein zweiter Versand.
- [ ] **Step 2:** `FTEST src/utils/__tests__/invoiceSend.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren.
- [ ] **Step 4:** → PASS. Commit `feat(invoice): routed send with embedded attachments and fallback`.

### Task 6: Rechnungsversand anbinden (Dialog, Rechnungen, Dashboard)

**Files:**
- Modify: `src/components/EmailSendModal.tsx`, `src/components/InvoiceManagement.tsx`, `src/components/Dashboard.tsx`

**Interfaces:**
- Consumes: `resolveRecipients`, `standardEmails`, `EMAIL_PURPOSE_LABELS` (Task 2), `sendInvoiceRouted`, `separateMailNote` (Task 5).
- `EmailSendModalProps.customer` wird zu `{ email: string; additionalEmails?: CustomerEmail[]; embedAttachments?: boolean }` (Aufrufer in `InvoiceManagement`, `Dashboard`, `QuoteManagement` reichen die Felder durch).

- [ ] **Step 1: `EmailSendModal`:** Vorauswahl der Empfänger beim Öffnen = `resolveRecipients(customer, 'invoice')` für Rechnungen, `standardEmails(customer)` für Angebote (statt „alle“). Alle aktiven Adressen bleiben als Checkboxen sichtbar, Adressen mit Zweck zeigen ihn als Zusatz („Rechnung“ usw.) neben dem Label. Hat `customer.embedAttachments`, ist XRechnung abgewählt und gesperrt, mit Hinweis „Für diesen Kunden wird nur ZUGFeRD versendet; Anhänge werden in die E-Rechnung eingebettet.“
- [ ] **Step 2: `InvoiceManagement` Einzelversand und Sammelversand sowie `Dashboard`:** den Block „PDFs erzeugen + `sendInvoiceEmailMultiFormat`“ durch `sendInvoiceRouted` ersetzen; Sammelversand nimmt `resolveRecipients(customer,'invoice')` plus Zusatzadressen aus dem Dialog und überspringt Kunden ohne Empfänger (bisher: ohne `customer.email`); die Erfolgsmeldung hängt `separateMailNote(...)` an und nennt bei `embedded` „Anhänge eingebettet“. Alles andere (Entwurf freigeben, Archivhinweis, Demo-Hinweis) bleibt.
- [ ] **Step 3:** `docker compose --env-file .env.<instanz> -f docker-compose.yml build frontend` ohne neue Typ-/Lint-Fehler (Ratsche). `FTEST` gesamte Suite grün. Commit `feat(invoice): route invoice mails by customer settings`.

### Task 7: Mahnversand anbinden

**Files:**
- Modify: `src/components/ReminderSendModal.tsx`

- [ ] **Step 1:** Vorauswahl der Empfänger (Einzel- und Sammelmodus, bisher „Haupt + alle Zusatzadressen“) = `resolveRecipients(customer, 'reminder')` je Kunde; die Gruppen-/Checkbox-Listen zeigen den Zweck neben dem Label. Der Filter `customerEmailsList` im Versand erlaubt weiterhin alle aktiven Adressen des Kunden (manuelle Auswahl bleibt möglich).
- [ ] **Step 2:** Hat der Kunde Mahn-Adressen (`purposeEmails(c,'reminder').length > 0`), wird `includeOriginalInvoice` für diese Rechnung ignoriert (nur die Mahnung als PDF); im Dialog erscheint bei solchen Kunden der Hinweis „Nur Mahnung als PDF (Kundenvorgabe)“ und die Checkbox ist für den Einzelfall deaktiviert.
- [ ] **Step 3:** Frontend-Build wie in Task 6 grün. Commit `feat(reminder): route reminder mails by customer settings`.

### Task 8: Kundenverwaltung

**Files:**
- Modify: `src/components/CustomerManagement.tsx`

- [ ] **Step 1:** Im Formular „Zusätzliche E-Mail-Adressen“ ein Auswahlfeld „Verwendung“ (Allgemein, Rechnung, Lieferschein, Mahnung; Standard Allgemein) neben „Bezeichnung“; `handleAddEmail` übergibt `purpose` an `apiService.addCustomerEmail` bzw. an den temporären Eintrag; beim Anlegen eines neuen Kunden geht `purpose` mit an `addCustomerEmail`. In der Liste der Adressen ein Badge mit dem Zweck, falls nicht „Allgemein“.
- [ ] **Step 2:** Checkbox „Anhänge in die E-Rechnung einbetten (nur ZUGFeRD, eine E-Mail pro Rechnung)“ im Kundenformular, Teil von `formData.embedAttachments` (Initialwert `false`, beim Bearbeiten aus `customer.embedAttachments`), wird mit `updateCustomer`/`addCustomer` gespeichert; kurzer Hilfetext zu den Zweckadressen („Ist für eine Verwendung keine Adresse hinterlegt, gelten die allgemeinen Adressen“).
- [ ] **Step 3:** Frontend-Build grün. Commit `feat(customers): UI for email purposes and embed option`.

### Task 9: Gesamtprüfung

- [ ] **Step 1:** `BTEST` (gesamte Backend-Suite mit DB) und `FTEST` (gesamte Frontend-Suite) grün; `docker compose … build frontend` (Ratsche, Lint, Vite) grün.
- [ ] **Step 2:** Manuelle Prüfung auf einer lokalen Instanz mit Mailfänger (z. B. mailpit, sonst SMTP-Test-Postfach): Kunde „Burgbad“ mit `invoice@`, `deliverynote@`, `reminder@`, Einbett-Option an. (a) Rechnung mit 2 Anhängen → genau eine Mail an `invoice@` mit einer PDF; im PDF (Acrobat/`pdfdetach -list`) liegen `factur-x.xml` + 2 Anhänge. (b) Mahnung → genau eine Mail an `reminder@` nur mit Mahn-PDF. (c) Anhänge > 15 MB → Rechnungsmail ohne Anhänge an `invoice@`, zweite Mail an `deliverynote@`. (d) Kunde ohne Zweckadressen → Versand wie vor der Änderung (Standard-Adressen, mehrere Formate möglich, Mahnung mit Originalrechnung). Ergebnisse im Abschlussbericht benennen, nicht erfüllte Punkte offen nennen.
- [ ] **Step 3:** Branch `feat/customer-mail-routing` bereit zur Übergabe (kein Merge ohne Freigabe).
