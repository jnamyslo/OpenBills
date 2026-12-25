import { concatTransformationMatrix, drawObject, PDFDocument, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import type { PDFImage, PDFPage } from 'pdf-lib';
import { decodeBase64 } from './base64';
import type { EmbeddedFile } from './pdfA';

/**
 * Anhänge als Seiten an das Rechnungs-PDF hängen: PDF-Seiten werden kopiert, JPG/PNG
 * erhalten je eine eigene A4-Seite. Alles andere bleibt ein separater Anhang.
 *
 * Einschränkung: Fremde PDFs/Bilder werden unverändert übernommen und sind meist nicht
 * PDF/A-konform (nicht eingebettete Schriften, Annotationen, CMYK/Graustufen ohne passenden
 * OutputIntent). Die ZUGFeRD-Daten (factur-x.xml) bleiben gültig, strenge PDF/A-Prüfer
 * (veraPDF) können das Gesamt-PDF aber beanstanden.
 */

type Kind = 'pdf' | 'jpg' | 'png';

const A4 = { width: 595.28, height: 841.89 } as const;
const MARGIN = 36;

const KIND_BY_MIME: Record<string, Kind> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
};
const KIND_BY_EXTENSION: Record<string, Kind> = { pdf: 'pdf', jpg: 'jpg', jpeg: 'jpg', png: 'png' };

/** Typ zuerst nach MIME-Typ, sonst nach Dateiendung; `null` = nicht zusammenführbar. */
function kindOf(file: EmbeddedFile): Kind | null {
  const mime = file.contentType.split(';')[0].trim().toLowerCase();
  if (KIND_BY_MIME[mime]) return KIND_BY_MIME[mime];
  const dot = file.name.lastIndexOf('.');
  return dot >= 0 ? KIND_BY_EXTENSION[file.name.slice(dot + 1).trim().toLowerCase()] ?? null : null;
}

const loadPdf = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false });
const embedImage = (doc: PDFDocument, kind: 'jpg' | 'png', bytes: Uint8Array) =>
  kind === 'jpg' ? doc.embedJpg(bytes) : doc.embedPng(bytes);

async function isMergeable(file: EmbeddedFile): Promise<boolean> {
  const kind = kindOf(file);
  if (!kind) return false;
  try {
    const bytes = decodeBase64(file.content);
    if (kind === 'pdf') return (await loadPdf(bytes)).getPageCount() > 0;
    await embedImage(await PDFDocument.create(), kind, bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * EXIF-Orientierung (1–8) eines JPEG; bei fehlenden oder defekten Angaben 1. Wirft nie.
 * Aufbau: JPEG-Segmente → APP1 „Exif“ → TIFF-Kopf (II/MM) → IFD0 → Tag 0x0112.
 */
export function jpegOrientation(bytes: Uint8Array): number {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1;
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) return 1;
      const marker = bytes[pos + 1];
      if (marker === 0xff) { pos++; continue; } // Füllbytes
      if (marker === 0xda || marker === 0xd9) return 1; // Bilddaten bzw. Ende erreicht
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { pos += 2; continue; } // ohne Länge
      const length = view.getUint16(pos + 2);
      const start = pos + 4;
      const end = pos + 2 + length;
      if (length < 2 || end > bytes.length) return 1;
      const isExif = marker === 0xe1 && end - start >= 14 && view.getUint32(start) === 0x45786966 && view.getUint16(start + 4) === 0;
      if (isExif) return exifOrientation(view, start + 6, end);
      pos = end;
    }
  } catch {
    // defekte Struktur: unverändert anzeigen
  }
  return 1;
}

function exifOrientation(view: DataView, tiff: number, end: number): number {
  const order = view.getUint16(tiff);
  if (order !== 0x4949 && order !== 0x4d4d) return 1;
  const little = order === 0x4949;
  if (view.getUint16(tiff + 2, little) !== 0x002a) return 1;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return 1;
  const entries = view.getUint16(ifd, little);
  for (let i = 0; i < entries; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return view.getUint16(entry + 2, little) === 3 && value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** Anzeigekoordinaten (x rechts, y unten, in Pixeln) zu gespeicherten Pixelkoordinaten je EXIF-Orientierung. */
const DISPLAY: Record<number, (x: number, y: number, w: number, h: number) => [number, number]> = {
  1: (x, y) => [x, y],
  2: (x, y, w) => [w - x, y],
  3: (x, y, w, h) => [w - x, h - y],
  4: (x, y, _w, h) => [x, h - y],
  5: (x, y) => [y, x],
  6: (x, y, _w, h) => [h - y, x],
  7: (x, y, w, h) => [h - y, w - x],
  8: (x, y, w) => [y, w - x],
};

/** Zeichnet das Bild gemäß EXIF-Orientierung eingepasst (nie vergrößert) und zentriert auf die A4-Seite. */
function drawOriented(page: PDFPage, image: PDFImage, orientation: number) {
  const { width: w, height: h } = image;
  const swapped = orientation >= 5;
  const [displayW, displayH] = swapped ? [h, w] : [w, h];
  const scale = Math.min(1, (A4.width - 2 * MARGIN) / displayW, (A4.height - 2 * MARGIN) / displayH);
  const left = (A4.width - displayW * scale) / 2;
  const bottom = (A4.height - displayH * scale) / 2;

  // Einheitsquadrat des Bildes (u rechts, v oben) → Seite
  const toPage = (u: number, v: number): [number, number] => {
    const [x, y] = DISPLAY[orientation](u * w, (1 - v) * h, w, h);
    return [left + x * scale, bottom + (displayH - y) * scale];
  };
  const [e, f] = toPage(0, 0);
  const [a, b] = toPage(1, 0).map((value, i) => value - [e, f][i]);
  const [c, d] = toPage(0, 1).map((value, i) => value - [e, f][i]);
  const name = page.node.newXObject('Image', image.ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e, f), drawObject(name), popGraphicsState());
}

/** Teilt Anhänge in zusammenführbare (lesbares PDF, JPG, PNG) und separate; Reihenfolge je Liste bleibt erhalten. */
export async function classifyAttachments(files: EmbeddedFile[]): Promise<{ mergeable: EmbeddedFile[]; separate: EmbeddedFile[] }> {
  const mergeable: EmbeddedFile[] = [];
  const separate: EmbeddedFile[] = [];
  for (const file of files) (await isMergeable(file) ? mergeable : separate).push(file);
  return { mergeable, separate };
}

/** Hängt die Seiten der Anhänge in Eingabereihenfolge an `doc`; wirft bei nicht lesbaren Anhängen. */
export async function appendAttachmentPages(doc: PDFDocument, files: EmbeddedFile[]): Promise<void> {
  for (const file of files) {
    const kind = kindOf(file);
    if (!kind) throw new Error(`Anhang nicht zusammenführbar: ${file.name}`);
    const bytes = decodeBase64(file.content);

    if (kind === 'pdf') {
      const source = await loadPdf(bytes);
      for (const page of await doc.copyPages(source, source.getPageIndices())) doc.addPage(page);
      continue;
    }

    const image = await embedImage(doc, kind, bytes);
    drawOriented(doc.addPage([A4.width, A4.height]), image, kind === 'jpg' ? jpegOrientation(bytes) : 1);
  }
}
