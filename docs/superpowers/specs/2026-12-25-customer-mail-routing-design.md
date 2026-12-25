# Kunden-Mailrouting (Zweckadressen, eingebettete Anhänge)

## Anlass
Kunde Burgbad verlangt ab 01.01.2027: ZUGFeRD-Rechnung pro Mail an `invoice@`, Anhänge (Lieferschein etc.) in die E-Rechnung eingebettet, nur falls das nicht geht separat an `deliverynote@`, Mahnungen einzeln als PDF nur an `reminder@`. Andere Kunden werden Ähnliches verlangen, daher Einstellung pro Kunde, nicht hartkodiert.

## Ziele
- Pro Kunde optional Adressen je Kategorie: Rechnung, Lieferschein, Mahnung (daneben „Allgemein“ wie bisher).
- Pro Kunde optionale Einstellung „Anhänge in E-Rechnung einbetten“ (Standard: aus).
- Kunden ohne neue Einstellungen verhalten sich exakt wie bisher.

## Nicht-Ziele
- Keine Änderung am Archiv, an Angeboten oder am Mailtext.
- Kein manueller Fallback-Schalter im Dialog.

## Verhalten
- **Rechnung:** Gibt es Rechnungs-Adressen, ist nur an diese vorausgewählt; sonst Haupt- + aktive Zusatzadressen wie bisher. Im Dialog weiter änderbar.
- **Mahnung:** analog mit Mahn-Adressen. Hat der Kunde Mahn-Adressen, geht nur die Mahnung als PDF raus (ohne Originalrechnung/Anhänge). Ohne Mahn-Adressen: wie bisher.
- **Einbetten (Option an):** Pro Rechnung und Adresse eine Mail mit genau einer ZUGFeRD-PDF (XRechnung im Dialog gesperrt). Anhänge werden als PDF/A-3-Dateianhänge (`AFRelationship=Supplement`) eingebettet.
- **Fallback (automatisch):** Übersteigt das PDF nach dem Einbetten 15 MB oder schlägt das Einbetten fehl, wird die Rechnung ohne Anhänge versendet und die Anhänge gehen in einer separaten Mail an die Lieferschein-Adressen. Ohne Lieferschein-Adresse hängen sie lose an der Rechnungsmail (wie bisher).

## Ansatz
Datenmodell: `customer_emails.purpose` (`general|invoice|delivery_note|reminder`, Default `general`), `customers.embed_attachments` (bool, Default false). Empfängerauflösung als kleine reine Funktion im Frontend (testbar), Einbetten in `pdfA.ts` (`finalizePdfA`) im Frontend, Fallback-Entscheidung im Frontend vor dem API-Aufruf, Versand-Routen im Backend bekommen den separaten Anhangsversand.

Verworfen: serverseitiges Einbetten (PDF wird im Browser erzeugt, Backend hätte keinen Zugriff auf die PDF-Pipeline); hartkodierte Burgbad-Regel (nicht wiederverwendbar).

## Entscheidungen des Nutzers
Optionalität je Kategorie mit Fallback auf Standardadressen bestätigt; Fallback bei Größe/Fehler automatisch bestätigt.

## Dem Builder überlassen
Genaue UI-Gestaltung in der Kundenverwaltung, Größenlimit-Konstante (15 MB als Annahme), Validierung mit `scripts/pdfa-validate.sh`.

## Änderung 2026-12-25 (nach erstem Test): „Einbetten“ = Seiten zusammenführen
Der erste Wurf bettete Anhänge als unsichtbare PDF/A-3-Dateianhänge ein. Gemeint war ein zusammengefügtes PDF: Rechnung, danach die Seiten der Anhänge.

- **Standardmodus `pages`:** PDF-Anhänge werden Seite für Seite hinter die Rechnung gehängt (Reihenfolge der Auswahl), JPG/PNG je eine A4-Seite, `factur-x.xml` bleibt eingebettet.
- **Nicht zusammenführbar** (Word/Text/andere Typen, verschlüsselte oder defekte PDFs, nicht lesbare Bilder): Fallback wie bisher – die Rechnung geht ohne diese Anhänge raus, sie gehen separat an die Lieferschein-Adresse bzw. lose an die Rechnungsmail. Zusammenführbare Anhänge einer Mail werden trotzdem zusammengeführt. Schlägt das Zusammenführen als Ganzes fehl oder ist das Ergebnis > 15 MB: alle Anhänge in den Fallback.
- **Modus `files` (bisherige Implementierung):** PDF/A-3-Dateianhänge. Umschaltbar in den Einstellungen (Bereich „eRechnung“) über das Firmenfeld `attachmentEmbedMode` (`pages` | `files`, Standard `pages`), global für alle Kunden mit Einbett-Option.
- **Risiko PDF/A:** Fremd-PDFs sind oft nicht PDF/A-konform (nicht eingebettete Schriften, CMYK). Das Gesamt-PDF kann dann bei strengen Prüfern (veraPDF/Mustang) durchfallen; ZUGFeRD-Daten bleiben gültig. Wird am Beispiel gemessen und berichtet.
- Das Kundenfeld `embedAttachments` bleibt; nur die Texte ändern sich („Anhänge in die E-Rechnung einfügen …“).

## Änderung 2 (2026-12-25): Zweckadressen steuern den Inhalt der Mail im Versanddialog
Bisher war der Zweck nur Vorauswahl; jede angehakte Adresse bekam dieselbe Mail. Neu (Verwendung „Lieferschein“ heißt in der Oberfläche „Anhänge“, interner Wert `delivery_note`):

- **Keine Anhänge-Adresse angehakt:** unverändert (alle angehakten Adressen bekommen Rechnung mit Anhängen; bei Kunden mit Einfüge-Option als Seiten in der PDF, Nicht-Zusammenführbares per bisherigem Fallback).
- **Mindestens eine Anhänge-Adresse angehakt:**
  - Adresse mit Verwendung **Anhänge** → eigene Mail nur mit den ausgewählten Anhängen der Rechnung (ohne Rechnung).
  - Adresse mit Verwendung **Rechnung** → nur die ZUGFeRD-Rechnung ohne Anhänge (nicht eingefügt, nicht lose; bei Einfüge-Kunden nur Format ZUGFeRD).
  - Haupt-/Allgemein-/manuelle/Mahn-Adresse → alles wie bisher (Rechnung mit Anhängen; Einfüge-Option greift; Nicht-Zusammenführbares hängt lose an dieser Mail, kein zusätzlicher Fallback-Versand, da die Anhänge-Adresse sie ohnehin erhält).
- **Dialog:** Hakt man eine Anhänge-Adresse an, werden alle Anhänge der Rechnung angehakt (Abhaken der Adresse ändert die Auswahl nicht). Eine Zeile unter den Adressen erklärt, was an wen geht. Senden ist blockiert, wenn keine Adresse die Rechnung erhält (nur Anhänge-Adressen angehakt) oder eine Anhänge-Adresse angehakt ist, aber keine Anhänge ausgewählt sind.
