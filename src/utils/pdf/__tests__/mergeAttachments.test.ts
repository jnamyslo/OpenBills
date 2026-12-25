import { describe, expect, it } from 'vitest';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import type { PDFPage } from 'pdf-lib';
import { generateInvoicePDF } from '../../pdfGenerator';
import { appendAttachmentPages, classifyAttachments, jpegOrientation } from '../mergeAttachments';
import type { EmbeddedFile } from '../pdfA';
import { JPEG_1X1_BASE64, jpegWithOrientation, jpegWithSize, solidPng, testInvoice, testItem, testOptions } from './fixtures';

const base64 = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const file = (name: string, bytes: Uint8Array, contentType: string): EmbeddedFile => ({ name, content: base64(bytes), contentType });

const pdfFile = async (name: string, sizes: [number, number][]) => {
  const doc = await PDFDocument.create();
  for (const size of sizes) doc.addPage(size);
  return file(name, await doc.save(), 'application/pdf');
};
const pngFile = async (name: string, w: number, h: number) => file(name, await solidPng(w, h), 'image/png');
const jpgFile = (name: string, w: number, h: number) => file(name, jpegWithSize(JPEG_1X1_BASE64, w, h), 'image/jpeg');

/** PDF mit Encrypt-Dictionary im Trailer (nie entschlüsselbar ohne Passwort). */
const encryptedPdf = async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const { context } = doc;
  context.trailerInfo.Encrypt = context.register(context.obj({
    Filter: 'Standard', V: 1, R: 2, P: -4,
    O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)),
  }));
  return file('Geschützt.pdf', await doc.save(), 'application/pdf');
};

const garbage = new TextEncoder().encode('das ist kein PDF und kein Bild');

describe('classifyAttachments', () => {
  it('PDF, JPG und PNG sind zusammenführbar, Reihenfolge bleibt erhalten', async () => {
    const files = [
      await pngFile('a.png', 4, 4),
      await pdfFile('b.pdf', [[200, 200]]),
      jpgFile('c.jpg', 1, 1),
    ];
    const { mergeable, separate } = await classifyAttachments(files);
    expect(mergeable.map(f => f.name)).toEqual(['a.png', 'b.pdf', 'c.jpg']);
    expect(separate).toEqual([]);
  });

  it('DOCX, TXT, verschlüsseltes PDF und defekte Dateien sind separat; die übrigen bleiben in Reihenfolge', async () => {
    const files = [
      await pdfFile('1.pdf', [[200, 200]]),
      file('Brief.docx', garbage, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
      await encryptedPdf(),
      file('Notiz.txt', new TextEncoder().encode('Hallo'), 'text/plain'),
      file('kaputt.pdf', garbage, 'application/pdf'),
      file('kaputt.png', garbage, 'image/png'),
      file('kaputt.jpg', garbage, 'image/jpeg'),
      await pngFile('2.png', 2, 2),
    ];
    const { mergeable, separate } = await classifyAttachments(files);
    expect(mergeable.map(f => f.name)).toEqual(['1.pdf', '2.png']);
    expect(separate.map(f => f.name)).toEqual(['Brief.docx', 'Geschützt.pdf', 'Notiz.txt', 'kaputt.pdf', 'kaputt.png', 'kaputt.jpg']);
  });

  it('erkennt den Typ bei application/octet-stream an der Dateiendung', async () => {
    const pdf = await pdfFile('Plan.PDF', [[200, 200]]);
    const files = [
      { ...pdf, contentType: 'application/octet-stream' },
      { ...(await pngFile('Foto.png', 3, 3)), contentType: 'application/octet-stream' },
      { ...jpgFile('Foto.JPEG', 1, 1), contentType: 'application/octet-stream' },
      { ...file('Daten.bin', garbage, 'application/octet-stream') },
      { ...pdf, name: 'ohneEndung', contentType: 'application/octet-stream' },
    ];
    const { mergeable, separate } = await classifyAttachments(files);
    expect(mergeable.map(f => f.name)).toEqual(['Plan.PDF', 'Foto.png', 'Foto.JPEG']);
    expect(separate.map(f => f.name)).toEqual(['Daten.bin', 'ohneEndung']);
  });

  it('nimmt Data-URL-Präfix an; ungültiges Base64 ist separat', async () => {
    const pdf = await pdfFile('Lieferschein.pdf', [[200, 200]]);
    const { mergeable, separate } = await classifyAttachments([
      { ...pdf, content: `data:application/pdf;base64,${pdf.content}` },
      { ...pdf, name: 'x.pdf', content: '***kein base64***' },
    ]);
    expect(mergeable.map(f => f.name)).toEqual(['Lieferschein.pdf']);
    expect(separate.map(f => f.name)).toEqual(['x.pdf']);
  });
});

const zugferd = { ...testOptions(), format: 'zugferd' as const };
const invoice = () => testInvoice([testItem({ description: 'Prüfung Größe € 100' })], { status: 'sent' });
const load = async (blob: Blob) => PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const sizes = (doc: PDFDocument) => doc.getPages().map(p => [p.getWidth(), p.getHeight()].map(n => Math.round(n * 100) / 100));

/** Lage des Bildes auf einer Seite: Matrix aus den `cm`-Operatoren im Inhaltsstrom (Einheitsquadrat des Bildes → Seite). */
const imageBox = (page: PDFPage) => {
  const contents = page.node.Contents();
  const streams = contents instanceof PDFStream ? [contents] : (contents as PDFArray).asArray().map(r => page.doc.context.lookup(r as PDFRef, PDFStream));
  const text = streams.map(s => new TextDecoder('latin1').decode(decodePDFRawStream(s as PDFRawStream).decode())).join('\n');
  let m = [1, 0, 0, 1, 0, 0];
  for (const match of text.matchAll(/([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm/g)) {
    const [a, b, c, d, e, f] = match.slice(1).map(Number);
    m = [
      a * m[0] + b * m[2], a * m[1] + b * m[3],
      c * m[0] + d * m[2], c * m[1] + d * m[3],
      e * m[0] + f * m[2] + m[4], e * m[1] + f * m[3] + m[5],
    ];
  }
  const at = (u: number, v: number): [number, number] => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
  const corners = [at(0, 0), at(1, 0), at(0, 1), at(1, 1)];
  const xs = corners.map(c => c[0]);
  const ys = corners.map(c => c[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, at };
};

describe('Anhänge als Seiten (generateInvoicePDF)', () => {
  const generate = (appendedFiles: EmbeddedFile[]) => generateInvoicePDF(invoice(), { ...zugferd, appendedFiles });

  it('Seitenzahl = Rechnungsseiten + PDF-Seiten + Bilder; Reihenfolge: Rechnung, dann Anhänge in Eingabereihenfolge', async () => {
    const base = await load(await generateInvoicePDF(invoice(), zugferd));
    const files = [
      await pdfFile('lieferschein.pdf', [[200, 300], [400, 100]]),
      await pngFile('foto.png', 100, 50),
      await pdfFile('plan.pdf', [[300, 300]]),
      jpgFile('scan.jpg', 10, 10),
    ];
    const merged = await load(await generate(files));
    const n = base.getPageCount();
    expect(merged.getPageCount()).toBe(n + 2 + 1 + 1 + 1);
    expect(sizes(merged).slice(0, n)).toEqual(sizes(base));
    expect(sizes(merged).slice(n)).toEqual([[200, 300], [400, 100], [595.28, 841.89], [300, 300], [595.28, 841.89]]);
  });

  it('übernimmt MediaBox, die die Seite vom Pages-Knoten erbt', async () => {
    const source = await PDFDocument.create();
    source.addPage();
    const leaf = source.getPage(0).node;
    leaf.delete(PDFName.of('MediaBox'));
    source.catalog.lookup(PDFName.of('Pages'), PDFDict).set(PDFName.of('MediaBox'), source.context.obj([0, 0, 250, 350]));
    const merged = await load(await generate([file('geerbt.pdf', await source.save(), 'application/pdf')]));
    expect(sizes(merged)[merged.getPageCount() - 1]).toEqual([250, 350]);
  });

  it('Bildseiten sind A4; Bilder liegen zentriert innerhalb der Ränder (Hoch-, Querformat, 1×1, nicht vergrößert)', async () => {
    const cases: [EmbeddedFile, number, number][] = [
      [await pngFile('hoch.png', 700, 1400), 0, 0],
      [await pngFile('quer.png', 1400, 700), 0, 0],
      [await pngFile('klein.png', 1, 1), 1, 1],
      [await pngFile('mittel.png', 200, 100), 200, 100],
      [jpgFile('hoch.jpg', 700, 1400), 0, 0],
      [jpgFile('eins.jpg', 1, 1), 1, 1],
    ];
    const merged = await load(await generate(cases.map(c => c[0])));
    const pages = merged.getPages().slice(-cases.length);
    pages.forEach((page, i) => {
      expect([page.getWidth(), page.getHeight()].map(n => Math.round(n * 100) / 100)).toEqual([595.28, 841.89]);
      const box = imageBox(page);
      const [, expectedWidth, expectedHeight] = cases[i];
      expect(box.x).toBeGreaterThanOrEqual(36 - 1e-6);
      expect(box.y).toBeGreaterThanOrEqual(36 - 1e-6);
      expect(box.x + box.width).toBeLessThanOrEqual(595.28 - 36 + 1e-6);
      expect(box.y + box.height).toBeLessThanOrEqual(841.89 - 36 + 1e-6);
      expect(box.x + box.width / 2).toBeCloseTo(595.28 / 2, 3);
      expect(box.y + box.height / 2).toBeCloseTo(841.89 / 2, 3);
      if (expectedWidth) {
        expect(box.width).toBeCloseTo(expectedWidth, 3);
        expect(box.height).toBeCloseTo(expectedHeight, 3);
      }
    });
    // Hochformat: Höhe füllt die Fläche (769.89), proportional; Querformat: Breite füllt (523.28)
    expect(imageBox(pages[0]).height).toBeCloseTo(841.89 - 72, 2);
    expect(imageBox(pages[0]).width).toBeCloseTo((841.89 - 72) / 2, 2);
    expect(imageBox(pages[1]).width).toBeCloseTo(595.28 - 72, 2);
    expect(imageBox(pages[1]).height).toBeCloseTo((595.28 - 72) / 2, 2);
  });

  it('factur-x.xml bleibt der einzige /AF-Eintrag, XMP unverändert', async () => {
    const plain = await load(await generateInvoicePDF(invoice(), zugferd));
    const merged = await load(await generate([await pdfFile('a.pdf', [[200, 200]]), await pngFile('b.png', 5, 5)]));
    expect(merged.catalog.lookup(PDFName.of('AF'), PDFArray).size()).toBe(1);
    const tree = merged.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict);
    const names = tree.lookup(PDFName.of('Names'), PDFArray);
    expect(names.size()).toBe(2);
    expect((names.lookup(0) as PDFHexString | PDFString).decodeText()).toBe('factur-x.xml');
    const xmp = (doc: PDFDocument) => new TextDecoder().decode((doc.catalog.lookup(PDFName.of('Metadata'), PDFStream) as PDFRawStream).getContents());
    expect(xmp(merged)).toBe(xmp(plain));
  });

  it('ist deterministisch; ohne oder mit leerer Liste unverändert zur Ausgabe ohne Anhänge', async () => {
    const files = [await pdfFile('a.pdf', [[200, 200], [210, 210]]), await pngFile('b.png', 30, 30), jpgFile('c.jpg', 1, 1)];
    expect(await bytes(await generate(files))).toEqual(await bytes(await generate(files)));
    const base = await bytes(await generateInvoicePDF(invoice(), zugferd));
    expect(await bytes(await generate([]))).toEqual(base);
  });

  it('wirft bei nicht lesbarem Anhang (kein halbes PDF)', async () => {
    await expect(generate([file('kaputt.pdf', garbage, 'application/pdf')])).rejects.toThrow();
    await expect(generate([file('Brief.docx', garbage, 'application/msword')])).rejects.toThrow();
  });
});

describe('appendAttachmentPages', () => {
  it('hängt Seiten an ein vorhandenes Dokument', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    await appendAttachmentPages(doc, [await pdfFile('a.pdf', [[200, 200]]), await pngFile('b.png', 10, 10)]);
    expect(sizes(doc)).toEqual([[100, 100], [200, 200], [595.28, 841.89]]);
  });
});

describe('JPEG-Orientierung (EXIF)', () => {
  const exifJpeg = (w: number, h: number, orientation: number, order: 'II' | 'MM' = 'MM') =>
    jpegWithOrientation(JPEG_1X1_BASE64, w, h, orientation, order);

  it('liest die Orientierung (beide Byte-Reihenfolgen); fehlend, defekt oder abgeschnitten = 1, ohne Fehler', () => {
    for (const order of ['II', 'MM'] as const) {
      for (let o = 1; o <= 8; o++) expect(jpegOrientation(exifJpeg(10, 10, o, order))).toBe(o);
    }
    expect(jpegOrientation(exifJpeg(10, 10, 9))).toBe(1);
    expect(jpegOrientation(exifJpeg(10, 10, 0))).toBe(1);
    expect(jpegOrientation(jpegWithSize(JPEG_1X1_BASE64, 10, 10))).toBe(1); // EXIF ohne Orientation-Tag
    expect(jpegOrientation(garbage)).toBe(1);
    expect(jpegOrientation(new Uint8Array(0))).toBe(1);
    const full = exifJpeg(10, 10, 6);
    for (const cut of [3, 5, 12, 20, 25, 30, 37]) expect(jpegOrientation(full.subarray(0, cut))).toBe(1);
    const broken = full.slice();
    broken.set([0xff, 0xff, 0xff, 0xff], 14); // TIFF-Kopf zerstört
    expect(jpegOrientation(broken)).toBe(1);
    const farIfd = full.slice();
    new DataView(farIfd.buffer).setUint32(16, 0x7fffffff); // IFD-Offset weit außerhalb
    expect(jpegOrientation(farIfd)).toBe(1);
  });

  const zugferdOpts = (appendedFiles: EmbeddedFile[]) => ({ ...zugferd, appendedFiles });
  const place = async (bytesOfJpeg: Uint8Array) => {
    const blob = await generateInvoicePDF(invoice(), zugferdOpts([file('foto.jpg', bytesOfJpeg, 'image/jpeg')]));
    const doc = await load(blob);
    const page = doc.getPages()[doc.getPageCount() - 1];
    expect([page.getWidth(), page.getHeight()].map(n => Math.round(n * 100) / 100)).toEqual([595.28, 841.89]);
    return imageBox(page);
  };

  // Wo landen die gespeicherte obere linke / obere rechte Ecke des Bildes (EXIF-Spezifikation)? T/B = oben/unten, L/R = links/rechts
  const corners: Record<number, [string, string]> = {
    1: ['TL', 'TR'], 2: ['TR', 'TL'], 3: ['BR', 'BL'], 4: ['BL', 'BR'],
    5: ['TL', 'BL'], 6: ['TR', 'BR'], 7: ['BR', 'TR'], 8: ['BL', 'TL'],
  };
  const cornerOf = (box: ReturnType<typeof imageBox>, [x, y]: [number, number]) =>
    `${Math.abs(y - (box.y + box.height)) < 1e-6 ? 'T' : Math.abs(y - box.y) < 1e-6 ? 'B' : '?'}${Math.abs(x - box.x) < 1e-6 ? 'L' : Math.abs(x - (box.x + box.width)) < 1e-6 ? 'R' : '?'}`;

  it('Orientierung 6 und 8: im Querformat gespeichertes Bild erscheint hochkant, eingepasst und zentriert', async () => {
    for (const orientation of [6, 8]) {
      const box = await place(exifJpeg(1400, 700, orientation));
      expect(box.height).toBeCloseTo(841.89 - 72, 2);
      expect(box.width).toBeCloseTo((841.89 - 72) / 2, 2);
      expect(box.x + box.width / 2).toBeCloseTo(595.28 / 2, 3);
      expect(box.y + box.height / 2).toBeCloseTo(841.89 / 2, 3);
      expect(box.x).toBeGreaterThanOrEqual(36);
      expect(box.x + box.width).toBeLessThanOrEqual(595.28 - 36 + 1e-6);
    }
  });

  it('Orientierung 3: Maße wie gespeichert (um 180° gedreht)', async () => {
    const box = await place(exifJpeg(1400, 700, 3));
    expect(box.width).toBeCloseTo(595.28 - 72, 2);
    expect(box.height).toBeCloseTo((595.28 - 72) / 2, 2);
  });

  it('alle Orientierungen 1–8: Ecken liegen richtig (Drehung und Spiegelung), Maße vertauscht ab 5', async () => {
    for (let orientation = 1; orientation <= 8; orientation++) {
      const box = await place(exifJpeg(400, 200, orientation));
      const [w, h] = orientation >= 5 ? [200, 400] : [400, 200]; // nicht vergrößert
      expect(box.width).toBeCloseTo(w, 3);
      expect(box.height).toBeCloseTo(h, 3);
      expect(box.x + box.width / 2).toBeCloseTo(595.28 / 2, 3);
      expect(box.y + box.height / 2).toBeCloseTo(841.89 / 2, 3);
      const [topLeft, topRight] = corners[orientation];
      expect([orientation, cornerOf(box, box.at(0, 1))]).toEqual([orientation, topLeft]);
      expect([orientation, cornerOf(box, box.at(1, 1))]).toEqual([orientation, topRight]);
    }
  });

  it('Orientierung 1, fehlendes und defektes EXIF: unverändert wie bisher', async () => {
    const plain = await place(jpegWithSize(JPEG_1X1_BASE64, 1400, 700));
    const one = await place(exifJpeg(1400, 700, 1));
    const bad = exifJpeg(1400, 700, 6);
    bad.set([0xff, 0xff, 0xff, 0xff], 14);
    const broken = await place(bad);
    for (const box of [plain, one, broken]) {
      expect(box.width).toBeCloseTo(595.28 - 72, 2);
      expect(box.height).toBeCloseTo((595.28 - 72) / 2, 2);
      expect(cornerOf(box, box.at(0, 1))).toBe('TL');
    }
  });

  it('PNG wird nie gedreht', async () => {
    const blob = await generateInvoicePDF(invoice(), zugferdOpts([await pngFile('quer.png', 400, 200)]));
    const doc = await load(blob);
    const box = imageBox(doc.getPages()[doc.getPageCount() - 1]);
    expect(box.width).toBeCloseTo(400, 3);
    expect(box.height).toBeCloseTo(200, 3);
    expect(box.at(0, 1)[1]).toBeCloseTo(box.y + 200, 3);
    expect(box.at(0, 1)[0]).toBeCloseTo(box.x, 3);
  });
});
