import { PDFDocument } from 'pdf-lib';
import { decodeBase64 } from './pdfA';
import type { EmbeddedFile } from './pdfA';

/**
 * Anhänge als Seiten an das Rechnungs-PDF hängen: PDF-Seiten werden kopiert, JPG/PNG
 * erhalten je eine eigene A4-Seite. Alles andere bleibt ein separater Anhang.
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
    const scale = Math.min(1, (A4.width - 2 * MARGIN) / image.width, (A4.height - 2 * MARGIN) / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    const page = doc.addPage([A4.width, A4.height]);
    page.drawImage(image, { x: (A4.width - width) / 2, y: (A4.height - height) / 2, width, height });
  }
}
