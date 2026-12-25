import { Invoice, InvoiceItem, Company, Customer } from '../../../types';
import { PDFOptions } from '../../pdfGenerator';

/**
 * Minimal-Fixtures für die eRechnung-Tests. Absichtlich klein gehalten:
 * getestet wird die Steuer-/Rabattlogik im XML, nicht die Stammdaten.
 */

export const testCompany = (overrides: Partial<Company> = {}): Company => ({
  name: 'Musterbetrieb GmbH',
  address: 'Musterstraße 1',
  city: 'Berlin',
  postalCode: '10115',
  country: 'Deutschland',
  phone: '030 123456',
  email: 'rechnung@musterbetrieb.de',
  taxId: 'DE123456789',
  ...overrides,
});

export const testCustomer = (overrides: Partial<Customer> = {}): Customer => ({
  id: 'cust-1',
  customerNumber: '0001',
  name: 'Kunde AG',
  email: 'buchhaltung@kunde.de',
  address: 'Kundenweg 2',
  city: 'Hamburg',
  postalCode: '20095',
  country: 'Deutschland',
  createdAt: new Date('2026-01-01'),
  ...overrides,
});

export const testItem = (overrides: Partial<InvoiceItem> = {}): InvoiceItem => ({
  id: 'item-1',
  description: 'Leistung',
  quantity: 1,
  unitPrice: 100,
  taxRate: 19,
  total: 100,
  order: 1,
  ...overrides,
});

/**
 * Baut eine Rechnung inkl. der gespeicherten Summenfelder. Die Generatoren
 * lesen invoice.subtotal / invoice.total direkt aus dem Datensatz, daher müssen
 * diese Felder zu den Positionen passen — genau wie beim echten Speichern.
 */
export const testInvoice = (
  items: InvoiceItem[],
  overrides: Partial<Invoice> = {}
): Invoice => {
  const subtotal = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
  const itemDiscounts = items.reduce((s, i) => s + (i.discountAmount || 0), 0);
  return {
    id: 'inv-1',
    invoiceNumber: 'RE-2026-001',
    customerId: 'cust-1',
    customerName: 'Kunde AG',
    issueDate: new Date('2026-03-01'),
    dueDate: new Date('2026-03-31'),
    items,
    subtotal,
    taxAmount: 0,
    total: subtotal - itemDiscounts,
    status: 'draft',
    createdAt: new Date('2026-03-01'),
    ...overrides,
  } as Invoice;
};

export const testOptions = (
  company: Partial<Company> = {},
  customer: Partial<Customer> = {}
): PDFOptions => ({
  format: 'xrechnung',
  company: testCompany(company),
  customer: testCustomer(customer),
});

/**
 * Baut das Muster für ein Element mit exaktem Namen.
 * Wichtig: nach dem Namen muss '>' oder Whitespace folgen — sonst würde z.B.
 * <rsm:ExchangedDocument> auch auf <rsm:ExchangedDocumentContext> passen und
 * einen viel zu großen Block einfangen.
 */
const elementPattern = (name: string) =>
  `<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`;

/** Liest den Inhalt eines Tags (erstes Vorkommen). */
export const tag = (xml: string, name: string): string | null => {
  const m = xml.match(new RegExp(elementPattern(name)));
  return m ? m[1].trim() : null;
};

/** Liest alle Vorkommen eines Tags. */
export const tags = (xml: string, name: string): string[] => {
  const out: string[] = [];
  const re = new RegExp(elementPattern(name), 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) out.push(m[1].trim());
  return out;
};

/** Schneidet alle TaxSubtotal-Blöcke heraus. */
export const taxSubtotals = (xml: string): string[] =>
  tags(xml, 'cac:TaxSubtotal');

/** Schneidet alle InvoiceLine-Blöcke heraus. */
export const invoiceLines = (xml: string): string[] =>
  tags(xml, 'cac:InvoiceLine');

/* --- Anhänge als Seiten: Beispielbilder --- */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const zlibDeflate = async (data: Uint8Array): Promise<Uint8Array> => {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** Einfarbiges 8-Bit-Graustufen-PNG mit beliebiger Größe (px). */
export const solidPng = async (width: number, height: number): Promise<Uint8Array> => {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, 0, 0, 0, 0], 8);
  const raw = new Uint8Array((width + 1) * height).fill(128);
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0;
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', await zlibDeflate(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  return Uint8Array.from(parts.flatMap(p => Array.from(p)));
};

/** Gültiges 1×1-JPEG (YCbCr, 3 Komponenten). */
export const JPEG_1X1_BASE64 =
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A+Q6KKK/Cz/VQ/9k=';

/** Setzt Breite/Höhe im SOF-Segment eines JPEG (pdf-lib liest nur dort); Bilddaten bleiben unverändert. */
export const jpegWithSize = (base64Jpeg: string, width: number, height: number): Uint8Array => {
  const bytes = Uint8Array.from(atob(base64Jpeg), c => c.charCodeAt(0));
  for (let i = 0; i < bytes.length - 8; i++) {
    if (bytes[i] === 0xff && (bytes[i + 1] === 0xc0 || bytes[i + 1] === 0xc2)) {
      new DataView(bytes.buffer).setUint16(i + 5, height);
      new DataView(bytes.buffer).setUint16(i + 7, width);
      return bytes;
    }
  }
  throw new Error('kein SOF-Segment');
};

/**
 * JPEG mit EXIF-APP1-Segment (nur Orientation-Tag) direkt hinter dem SOI-Marker; ein vorhandenes
 * EXIF ohne Orientation des Ausgangsbildes folgt dahinter und wird vom Leser übersprungen.
 */
export const jpegWithOrientation = (
  base64Jpeg: string, width: number, height: number, orientation: number, byteOrder: 'II' | 'MM' = 'MM'
): Uint8Array => {
  const jpeg = jpegWithSize(base64Jpeg, width, height);
  const little = byteOrder === 'II';
  const tiff = new Uint8Array(26);
  const view = new DataView(tiff.buffer);
  tiff.set(new TextEncoder().encode(byteOrder), 0);
  view.setUint16(2, 0x002a, little);
  view.setUint32(4, 8, little);
  view.setUint16(8, 1, little); // ein IFD0-Eintrag
  view.setUint16(10, 0x0112, little);
  view.setUint16(12, 3, little); // SHORT
  view.setUint32(14, 1, little);
  view.setUint16(18, orientation, little);
  const segment = new Uint8Array(4 + 6 + tiff.length);
  segment.set([0xff, 0xe1, 0, 2 + 6 + tiff.length, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  segment.set(tiff, 10);
  return Uint8Array.from([...jpeg.subarray(0, 2), ...segment, ...jpeg.subarray(2)]);
};
