import { describe, expect, it } from 'vitest';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFStream, PDFString } from 'pdf-lib';
import { generateInvoicePDF, generateQuotePDF, generateReminderPDF } from '../../pdfGenerator';
import type { EmbeddedFile } from '../pdfA';
import { testInvoice, testItem, testOptions } from './fixtures';
import type { Invoice, Quote } from '../../../types';

const load = async (blob: Blob) => PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
const text = async (blob: Blob) => new TextDecoder('latin1').decode(await blob.arrayBuffer());

const xmpOf = (doc: PDFDocument): string | null => {
  const stream = doc.catalog.lookupMaybe(PDFName.of('Metadata'), PDFStream);
  return stream instanceof PDFRawStream ? new TextDecoder().decode(stream.getContents()) : null;
};

/** Alle Schriften müssen eingebettet sein: keine einfachen Type1-Standardschriften. */
const nonEmbeddedFonts = (doc: PDFDocument): string[] =>
  doc.context.enumerateIndirectObjects()
    .map(([, obj]) => obj)
    .filter((obj): obj is PDFDict => obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Font'))
    .filter(font => font.get(PDFName.of('Subtype')) === PDFName.of('Type1'))
    .map(font => String(font.get(PDFName.of('BaseFont'))));

const invoice = (overrides: Partial<Invoice> = {}): Invoice =>
  testInvoice([testItem({ description: 'Prüfung Größe € 100' })], { status: 'sent', ...overrides });

const quote = (status: Quote['status']): Quote => ({
  ...testInvoice([testItem()]),
  quoteNumber: 'AN-2026-001',
  validUntil: '2026-12-31',
  status,
} as unknown as Quote);

const zugferd = { ...testOptions(), format: 'zugferd' as const };

interface FileSpec { name: string; relationship: string; mime: string; bytes: Uint8Array }

/** Dateispezifikationen aus dem `EmbeddedFiles`-Namensbaum, in Baumreihenfolge. */
const embeddedSpecs = (doc: PDFDocument): FileSpec[] => {
  const tree = doc.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict);
  const names = tree.lookup(PDFName.of('Names'), PDFArray);
  const specs: FileSpec[] = [];
  for (let i = 0; i < names.size(); i += 2) {
    const spec = names.lookup(i + 1, PDFDict);
    const stream = spec.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F'), PDFStream) as PDFRawStream;
    specs.push({
      name: (spec.lookup(PDFName.of('UF')) as PDFHexString | PDFString).decodeText(),
      relationship: String(spec.get(PDFName.of('AFRelationship'))),
      mime: String(stream.dict.get(PDFName.of('Subtype'))),
      bytes: decodePDFRawStream(stream).decode(),
    });
  }
  return specs;
};

const utf8 = (s: string) => new TextEncoder().encode(s);
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const attachment = (name: string, content: string, contentType = 'text/plain') =>
  ({ name, content: base64(utf8(content)), contentType });

describe('PDF/A-3b Anlagen', () => {
  const generate = (embeddedFiles: EmbeddedFile[]) =>
    generateInvoicePDF(invoice(), { ...zugferd, embeddedFiles });

  it('bettet Anlagen als Supplement ein (Namensbaum sortiert), factur-x.xml bleibt Alternative, XMP unverändert', async () => {
    const blob = await generate([attachment('b.txt', 'Zwei'), attachment('a.txt', 'Eins')]);
    const doc = await load(blob);

    expect(doc.catalog.lookup(PDFName.of('AF'), PDFArray).size()).toBe(3);
    const specs = embeddedSpecs(doc);
    expect(specs.map(s => s.name)).toEqual(['a.txt', 'b.txt', 'factur-x.xml']);
    const by = (name: string) => specs.find(s => s.name === name)!;
    expect(by('factur-x.xml').relationship).toBe('/Alternative');
    expect(by('a.txt').relationship).toBe('/Supplement');
    expect(by('b.txt').relationship).toBe('/Supplement');
    expect(by('a.txt').mime).toBe('/text#2Fplain');
    expect(new TextDecoder().decode(by('b.txt').bytes)).toBe('Zwei');

    const xmp = xmpOf(doc)!;
    expect(xmp).toContain('<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>');
    expect(xmp).toBe(xmpOf(await load(await generateInvoicePDF(invoice(), zugferd))));
  });

  it('Anlage namens factur-x.xml und gleichnamige Anlagen erhalten eindeutige Namen', async () => {
    const plain = embeddedSpecs(await load(await generateInvoicePDF(invoice(), zugferd)))[0];
    const blob = await generate([
      attachment('factur-x.xml', '<fake/>', 'text/xml'),
      attachment('Plan.pdf', 'x', 'application/pdf'),
      attachment('plan.PDF', 'y', 'application/pdf'),
      attachment('Plan.pdf', 'z', 'application/pdf'),
    ]);
    const specs = embeddedSpecs(await load(blob));
    expect(specs.map(s => s.name).sort()).toEqual(
      ['Plan.pdf', 'factur-x.xml', 'factur-x_2.xml', 'plan_2.PDF', 'Plan_3.pdf'].sort()
    );
    const facturX = specs.find(s => s.name === 'factur-x.xml')!;
    expect(facturX.relationship).toBe('/Alternative');
    expect(facturX.bytes).toEqual(plain.bytes);
    const fake = specs.find(s => s.name === 'factur-x_2.xml')!;
    expect(new TextDecoder().decode(fake.bytes)).toBe('<fake/>');
  });

  it('entfernt ein Data-URL-Präfix; Umlaut im Namen bleibt erhalten', async () => {
    const raw = Uint8Array.from([0, 1, 2, 250, 251, 252, 255]);
    const blob = await generate([
      { name: 'Übersicht Größe.pdf', content: `data:application/pdf;base64,${base64(raw)}`, contentType: 'application/pdf' },
    ]);
    const specs = embeddedSpecs(await load(blob));
    const spec = specs.find(s => s.name === 'Übersicht Größe.pdf')!;
    expect(spec.bytes).toEqual(raw);
    expect(spec.mime).toBe('/application#2Fpdf');
  });

  it('leere Anlagenliste und fehlende Liste ändern die Ausgabe nicht', async () => {
    const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
    const base = await bytes(await generateInvoicePDF(invoice(), zugferd));
    expect(await bytes(await generate([]))).toEqual(base);
  });
});

describe('PDF/A-3b', () => {
  it('ZUGFeRD-Rechnung: XMP mit PDF/A-3B und Factur-X, OutputIntent, factur-x.xml mit /AF', async () => {
    const blob = await generateInvoicePDF(invoice(), zugferd);
    const doc = await load(blob);

    expect((await text(blob)).startsWith('%PDF-1.7')).toBe(true);
    const xmp = xmpOf(doc)!;
    expect(xmp).toContain('<pdfaid:part>3</pdfaid:part>');
    expect(xmp).toContain('<pdfaid:conformance>B</pdfaid:conformance>');
    expect(xmp).toContain('<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>');
    expect(xmp).toContain('<fx:ConformanceLevel>XRECHNUNG</fx:ConformanceLevel>');
    expect(xmp).toContain('<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Rechnung RE-2026-001</rdf:li></rdf:Alt></dc:title>');
    expect(xmp).toContain('<xmp:CreateDate>2026-03-01T00:00:00Z</xmp:CreateDate>');

    const intents = doc.catalog.lookup(PDFName.of('OutputIntents'), PDFArray);
    const intent = intents.lookup(0, PDFDict);
    expect(intent.get(PDFName.of('S'))).toBe(PDFName.of('GTS_PDFA1'));
    expect(intent.lookup(PDFName.of('DestOutputProfile'))).toBeInstanceOf(PDFStream);

    expect(doc.catalog.lookup(PDFName.of('AF'), PDFArray).size()).toBe(1);
    expect(await text(blob)).toContain('factur-x.xml');
    expect(doc.getTitle()).toBe('Rechnung RE-2026-001');
    expect(doc.getProducer()).toBe('OpenBills');
    expect(doc.getCreator()).toBe('OpenBills');
    expect(nonEmbeddedFonts(doc)).toEqual([]);
  });

  it('Stornorechnung trägt den Titel „Stornorechnung“', async () => {
    const blob = await generateInvoicePDF(invoice({
      invoiceNumber: 'ST-2026-001', status: 'cancelled', invoiceType: 'cancellation',
      cancelsInvoice: { id: 'orig', invoiceNumber: 'RE-2026-001', issueDate: new Date('2026-02-01') },
      cancellationReason: 'Test',
    }), zugferd);
    expect((await load(blob)).getTitle()).toBe('Stornorechnung ST-2026-001');
  });

  it('Angebot und Mahnung sind PDF/A-3B ohne Factur-X', async () => {
    for (const blob of [
      await generateQuotePDF(quote('sent'), testOptions()),
      await generateReminderPDF(invoice({ status: 'overdue' }), 2, 'Bitte zahlen', 5, zugferd),
    ]) {
      const doc = await load(blob);
      const xmp = xmpOf(doc)!;
      expect(xmp).toContain('<pdfaid:part>3</pdfaid:part>');
      expect(xmp).not.toContain('fx:');
      expect(doc.catalog.get(PDFName.of('OutputIntents'))).toBeDefined();
      expect(doc.catalog.get(PDFName.of('AF'))).toBeUndefined();
      expect(nonEmbeddedFonts(doc)).toEqual([]);
    }
  });

  it('Entwürfe sind kein PDF/A (Wasserzeichen), Schrift trotzdem eingebettet', async () => {
    for (const blob of [
      await generateInvoicePDF(invoice({ status: 'draft' }), zugferd),
      await generateQuotePDF(quote('draft'), testOptions()),
    ]) {
      const doc = await load(blob);
      expect(xmpOf(doc)).toBeNull();
      expect(nonEmbeddedFonts(doc)).toEqual([]);
    }
  });
});
