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
