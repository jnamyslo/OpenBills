import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/api', () => ({
  apiService: { sendInvoiceEmailMultiFormat: vi.fn(), sendAttachmentsEmail: vi.fn() },
}));
vi.mock('../pdfGenerator', () => ({ generateInvoicePDF: vi.fn() }));
vi.mock('../pdf/mergeAttachments', () => ({ classifyAttachments: vi.fn() }));
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { apiService } from '../../services/api';
import { generateInvoicePDF } from '../pdfGenerator';
import { classifyAttachments } from '../pdf/mergeAttachments';
import logger from '../logger';
import { MAX_EMBEDDED_PDF_BYTES, separateMailNote, sendInvoiceRouted } from '../invoiceSend';
import type { Company, Customer, Invoice } from '../../types';

const multiMock = vi.mocked(apiService.sendInvoiceEmailMultiFormat);
const separateMock = vi.mocked(apiService.sendAttachmentsEmail);
const pdfMock = vi.mocked(generateInvoicePDF);
const classifyMock = vi.mocked(classifyAttachments);
const errorLog = vi.mocked(logger.error);
const warnLog = vi.mocked(logger.warn);

const invoice = { id: 'inv-1', invoiceNumber: 'RE-1', status: 'sent' } as Invoice;
const company = { attachmentEmbedMode: 'files' } as Company;
const pagesCompany = { attachmentEmbedMode: 'pages' } as Company;
const noModeCompany = {} as Company;
const pdfFile = { name: 'Lieferschein.pdf', content: 'QUJD', contentType: 'application/pdf' };
const pngFile = { name: 'Foto.png', content: 'iVBO', contentType: 'image/png' };
const docxFile = {
  name: 'Angebot.docx',
  content: 'UEsD',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const attachments = [{ name: 'Lieferschein.pdf', content: 'QUJD', contentType: 'application/pdf' }];
const recipients = ['kunde@x.de'];

const customer = (over: Partial<Customer> = {}) =>
  ({
    id: 'c1',
    email: 'kunde@x.de',
    additionalEmails: [
      { email: 'lager@x.de', isActive: true, purpose: 'delivery_note' },
    ],
    embedAttachments: true,
    ...over,
  }) as unknown as Customer;

const bigBlob = () => {
  const blob = new Blob(['%PDF']);
  Object.defineProperty(blob, 'size', { value: MAX_EMBEDDED_PDF_BYTES + 1 });
  return blob;
};

const params = (c: Customer, over = {}) => ({
  invoice,
  company,
  customer: c,
  formats: ['zugferd' as const, 'xrechnung' as const],
  recipients,
  customText: 'Hallo',
  attachments,
  ...over,
});

beforeEach(() => {
  multiMock.mockReset();
  separateMock.mockReset();
  pdfMock.mockReset();
  classifyMock.mockReset();
  errorLog.mockClear();
  warnLog.mockClear();
  multiMock.mockResolvedValue({ success: true, message: 'ok' });
  separateMock.mockResolvedValue({ success: true, message: 'ok' });
  pdfMock.mockImplementation(async () => new Blob(['%PDF']));
});

describe('sendInvoiceRouted (Modus files)', () => {
  it('Option aus: je Format ein PDF ohne Einbettung, Anhänge lose', async () => {
    const r = await sendInvoiceRouted(params(customer({ embedAttachments: false })));

    expect(pdfMock).toHaveBeenCalledTimes(2);
    for (const call of pdfMock.mock.calls) expect(call[1]).not.toHaveProperty('embeddedFiles');
    expect(pdfMock.mock.calls.map((c) => c[1].format)).toEqual(['zugferd', 'xrechnung']);
    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(multiMock.mock.calls[0][4]).toEqual(attachments);
    expect(separateMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ separateMail: 'none', embedded: false, fellBack: false, separateRecipients: [] });
    expect(classifyMock).not.toHaveBeenCalled();
  });

  it('Option an: nur zugferd mit eingebetteten Anhängen, keine losen', async () => {
    const r = await sendInvoiceRouted(params(customer()));

    expect(pdfMock).toHaveBeenCalledTimes(1);
    expect(pdfMock.mock.calls[0][1]).toMatchObject({ format: 'zugferd', embeddedFiles: attachments });
    expect(pdfMock.mock.calls[0][1]).not.toHaveProperty('appendedFiles');
    expect(classifyMock).not.toHaveBeenCalled();
    expect(multiMock.mock.calls[0][1].map((f) => f.format)).toEqual(['zugferd']);
    expect(multiMock.mock.calls[0][4]).toEqual([]);
    expect(separateMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ separateMail: 'none', embedded: true, fellBack: false, separateRecipients: [] });
  });

  it('PDF über der Grenze: neu ohne Einbettung, Anhänge an Lieferschein-Adressen', async () => {
    pdfMock.mockResolvedValueOnce(bigBlob());
    const r = await sendInvoiceRouted(params(customer()));

    expect(pdfMock).toHaveBeenCalledTimes(2);
    expect(pdfMock.mock.calls[1][1]).not.toHaveProperty('embeddedFiles');
    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(multiMock.mock.calls[0][4]).toEqual([]);
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, attachments);
    expect(r).toMatchObject({
      separateMail: 'sent',
      embedded: false,
      fellBack: true,
      separateRecipients: ['lager@x.de'],
    });
    expect(warnLog).toHaveBeenCalledTimes(1);
  });

  it('Erzeugung mit Einbettung wirft: gleicher Fallback', async () => {
    pdfMock.mockRejectedValueOnce(new Error('InvalidCharacterError'));
    const r = await sendInvoiceRouted(params(customer()));

    expect(pdfMock).toHaveBeenCalledTimes(2);
    expect(pdfMock.mock.calls[1][1]).not.toHaveProperty('embeddedFiles');
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, attachments);
    expect(r).toMatchObject({
      separateMail: 'sent',
      embedded: false,
      fellBack: true,
      separateRecipients: ['lager@x.de'],
    });
    expect(warnLog.mock.calls[0][1]).toMatchObject({ message: 'InvalidCharacterError' });
  });

  it('Fallback ohne Lieferschein-Adresse: Anhänge lose an der Rechnungsmail', async () => {
    pdfMock.mockResolvedValueOnce(bigBlob());
    const r = await sendInvoiceRouted(params(customer({ additionalEmails: [] })));

    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(multiMock.mock.calls[0][4]).toEqual(attachments);
    expect(separateMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ separateMail: 'none', embedded: false, fellBack: true, separateRecipients: [] });
  });

  it('Anhänge-Mail wirft: failed, kein Wurf, Rechnungsmail genau einmal', async () => {
    pdfMock.mockResolvedValueOnce(bigBlob());
    separateMock.mockRejectedValueOnce(new Error('smtp down'));
    const r = await sendInvoiceRouted(params(customer()));

    expect(r).toMatchObject({
      separateMail: 'failed',
      embedded: false,
      fellBack: true,
      separateRecipients: ['lager@x.de'],
    });
    expect(r.result.success).toBe(true);
    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0][1]).toMatchObject({ recipients: ['lager@x.de'], error: expect.any(Error) });
  });

  it('Anhänge-Mail liefert success=false: failed', async () => {
    pdfMock.mockResolvedValueOnce(bigBlob());
    separateMock.mockResolvedValueOnce({ success: false, message: 'nope' });
    const r = await sendInvoiceRouted(params(customer()));
    expect(r.separateMail).toBe('failed');
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('Rechnungsmail liefert success=false: keine Anhänge-Mail, separateMail none', async () => {
    pdfMock.mockResolvedValueOnce(bigBlob());
    multiMock.mockResolvedValueOnce({ success: false, message: 'rejected' });
    const r = await sendInvoiceRouted(params(customer()));

    expect(r.result.success).toBe(false);
    expect(r).toMatchObject({ separateMail: 'none', fellBack: true, separateRecipients: [] });
    expect(separateMock).not.toHaveBeenCalled();
  });

  it('Rechnungsmail wirft: Fehler weitergereicht, keine Anhänge-Mail', async () => {
    pdfMock.mockResolvedValueOnce(bigBlob());
    multiMock.mockRejectedValueOnce(new Error('smtp down'));

    await expect(sendInvoiceRouted(params(customer()))).rejects.toThrow('smtp down');
    expect(separateMock).not.toHaveBeenCalled();
  });

  it('Option an, keine Anhänge: nur zugferd, kein zweiter Versand', async () => {
    const r = await sendInvoiceRouted(params(customer(), { attachments: [] }));

    expect(pdfMock).toHaveBeenCalledTimes(1);
    expect(pdfMock.mock.calls[0][1].format).toBe('zugferd');
    expect(multiMock.mock.calls[0][1].map((f) => f.format)).toEqual(['zugferd']);
    expect(separateMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ separateMail: 'none', embedded: false, fellBack: false, separateRecipients: [] });
  });
});

describe('sendInvoiceRouted (Modus pages)', () => {
  const run = (over = {}, c: Partial<Customer> = {}, comp: Company = pagesCompany) =>
    sendInvoiceRouted(params(customer(c), { company: comp, attachments: [pdfFile, pngFile], ...over }));

  it('PDF + PNG: beide als appendedFiles, kein embeddedFiles, kein zweiter Versand', async () => {
    classifyMock.mockResolvedValue({ mergeable: [pdfFile, pngFile], separate: [] });
    const r = await run();

    expect(classifyMock).toHaveBeenCalledWith([pdfFile, pngFile]);
    expect(pdfMock).toHaveBeenCalledTimes(1);
    expect(pdfMock.mock.calls[0][1]).toMatchObject({ format: 'zugferd', appendedFiles: [pdfFile, pngFile] });
    expect(pdfMock.mock.calls[0][1]).not.toHaveProperty('embeddedFiles');
    expect(multiMock.mock.calls[0][1].map((f) => f.format)).toEqual(['zugferd']);
    expect(multiMock.mock.calls[0][4]).toEqual([]);
    expect(separateMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ separateMail: 'none', embedded: true, fellBack: false, separateRecipients: [] });
  });

  it('Modus fehlt: verhält sich wie pages', async () => {
    classifyMock.mockResolvedValue({ mergeable: [pdfFile, pngFile], separate: [] });
    const r = await run({}, {}, noModeCompany);

    expect(pdfMock.mock.calls[0][1]).toMatchObject({ appendedFiles: [pdfFile, pngFile] });
    expect(pdfMock.mock.calls[0][1]).not.toHaveProperty('embeddedFiles');
    expect(r).toMatchObject({ embedded: true, fellBack: false });
  });

  it('PDF + DOCX: nur PDF im PDF, DOCX an Lieferschein-Adresse', async () => {
    classifyMock.mockResolvedValue({ mergeable: [pdfFile], separate: [docxFile] });
    const r = await run({ attachments: [pdfFile, docxFile] });

    expect(pdfMock).toHaveBeenCalledTimes(1);
    expect(pdfMock.mock.calls[0][1]).toMatchObject({ appendedFiles: [pdfFile] });
    expect(multiMock.mock.calls[0][4]).toEqual([]);
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, [docxFile]);
    expect(r).toMatchObject({
      separateMail: 'sent',
      embedded: true,
      fellBack: true,
      separateRecipients: ['lager@x.de'],
    });
  });

  it('PDF + DOCX ohne Lieferschein-Adresse: DOCX lose an der Rechnungsmail', async () => {
    classifyMock.mockResolvedValue({ mergeable: [pdfFile], separate: [docxFile] });
    const r = await run({ attachments: [pdfFile, docxFile] }, { additionalEmails: [] });

    expect(pdfMock.mock.calls[0][1]).toMatchObject({ appendedFiles: [pdfFile] });
    expect(multiMock.mock.calls[0][4]).toEqual([docxFile]);
    expect(separateMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ separateMail: 'none', embedded: true, fellBack: true, separateRecipients: [] });
  });

  it('nur DOCX: normales ZUGFeRD-PDF ohne Anhänge, DOCX im Fallback', async () => {
    classifyMock.mockResolvedValue({ mergeable: [], separate: [docxFile] });
    const r = await run({ attachments: [docxFile] });

    expect(pdfMock).toHaveBeenCalledTimes(1);
    expect(pdfMock.mock.calls[0][1]).not.toHaveProperty('appendedFiles');
    expect(pdfMock.mock.calls[0][1]).not.toHaveProperty('embeddedFiles');
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, [docxFile]);
    expect(r).toMatchObject({ separateMail: 'sent', embedded: false, fellBack: true });
  });

  it('Ergebnis über 15 MB: neu ohne Anhänge, alle Anhänge im Fallback', async () => {
    classifyMock.mockResolvedValue({ mergeable: [pdfFile], separate: [docxFile] });
    pdfMock.mockResolvedValueOnce(bigBlob());
    const r = await run({ attachments: [pdfFile, docxFile] });

    expect(pdfMock).toHaveBeenCalledTimes(2);
    expect(pdfMock.mock.calls[1][1]).not.toHaveProperty('appendedFiles');
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, [pdfFile, docxFile]);
    expect(r).toMatchObject({ separateMail: 'sent', embedded: false, fellBack: true });
    expect(warnLog).toHaveBeenCalledTimes(1);
  });

  it('Erzeugung wirft: gleicher Fallback mit allen Anhängen', async () => {
    classifyMock.mockResolvedValue({ mergeable: [pdfFile, pngFile], separate: [] });
    pdfMock.mockRejectedValueOnce(new Error('kaputtes PDF'));
    const r = await run();

    expect(pdfMock).toHaveBeenCalledTimes(2);
    expect(pdfMock.mock.calls[1][1]).not.toHaveProperty('appendedFiles');
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, [pdfFile, pngFile]);
    expect(r).toMatchObject({ embedded: false, fellBack: true, separateRecipients: ['lager@x.de'] });
    expect(warnLog.mock.calls[0][1]).toMatchObject({ message: 'kaputtes PDF' });
  });

  it('Option aus: unverändert, kein classifyAttachments', async () => {
    const r = await run({}, { embedAttachments: false });

    expect(classifyMock).not.toHaveBeenCalled();
    expect(pdfMock).toHaveBeenCalledTimes(2);
    expect(multiMock.mock.calls[0][4]).toEqual([pdfFile, pngFile]);
    expect(r).toMatchObject({ embedded: false, fellBack: false });
  });
});

describe('sendInvoiceRouted (Gruppen nach Adress-Verwendung)', () => {
  const groups = { recipients: ['voll@x.de'], invoiceOnlyRecipients: ['buero@x.de'], attachmentRecipients: ['lager@x.de'] };
  const run = (over = {}, c: Partial<Customer> = {}) => sendInvoiceRouted(params(customer(c), { ...groups, ...over }));

  it('drei Gruppen: Rechnung mit Anhängen, Rechnung ohne Anhänge, Anhänge-Mail in dieser Reihenfolge', async () => {
    const r = await run();

    expect(multiMock).toHaveBeenCalledTimes(2);
    expect(separateMock).toHaveBeenCalledTimes(1);
    expect(multiMock.mock.calls[0][0]).toEqual(['voll@x.de']);
    expect(multiMock.mock.calls[1][0]).toEqual(['buero@x.de']);
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, attachments);
    expect(multiMock.mock.invocationCallOrder[0]).toBeLessThan(multiMock.mock.invocationCallOrder[1]);
    expect(multiMock.mock.invocationCallOrder[1]).toBeLessThan(separateMock.mock.invocationCallOrder[0]);

    expect(pdfMock).toHaveBeenCalledTimes(2);
    expect(pdfMock.mock.calls[0][1]).toMatchObject({ format: 'zugferd', embeddedFiles: attachments });
    expect(pdfMock.mock.calls[1][1]).not.toHaveProperty('embeddedFiles');
    expect(pdfMock.mock.calls[1][1]).not.toHaveProperty('appendedFiles');
    expect(multiMock.mock.calls[0][4]).toEqual([]);
    expect(multiMock.mock.calls[1][4]).toEqual([]);
    expect(r).toMatchObject({
      separateMail: 'sent',
      embedded: true,
      fellBack: false,
      separateRecipients: ['lager@x.de'],
    });
    expect(r.result.success).toBe(true);
  });

  it('nur Rechnung + Anhänge-Adresse: zwei Aufrufe, kein Zusammenführen, Anhänge nur in der Anhänge-Mail', async () => {
    const r = await run({ recipients: [] });

    expect(classifyMock).not.toHaveBeenCalled();
    expect(pdfMock).toHaveBeenCalledTimes(1);
    expect(pdfMock.mock.calls[0][1]).not.toHaveProperty('embeddedFiles');
    expect(pdfMock.mock.calls[0][1]).not.toHaveProperty('appendedFiles');
    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(multiMock.mock.calls[0][0]).toEqual(['buero@x.de']);
    expect(multiMock.mock.calls[0][4]).toEqual([]);
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, attachments);
    expect(r).toMatchObject({ separateMail: 'sent', embedded: false, fellBack: false, separateRecipients: ['lager@x.de'] });
  });

  it('Rechnung-ohne-Anhänge-Gruppe bei Kunde ohne Einfüge-Option: gewählte Formate', async () => {
    await run({}, { embedAttachments: false });

    expect(multiMock).toHaveBeenCalledTimes(2);
    expect(multiMock.mock.calls[0][4]).toEqual(attachments);
    expect(multiMock.mock.calls[1][1].map((f) => f.format)).toEqual(['zugferd', 'xrechnung']);
    expect(multiMock.mock.calls[1][4]).toEqual([]);
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, attachments);
  });

  it('Einfüge-Kunde mit zugferd + xrechnung: Gruppe nur Rechnung bekommt nur zugferd', async () => {
    await run({ recipients: [] });

    expect(multiMock.mock.calls[0][1].map((f) => f.format)).toEqual(['zugferd']);
    expect(pdfMock.mock.calls.map((c) => c[1].format)).toEqual(['zugferd']);
  });

  it('Nicht Zusammenführbares hängt lose an der Mail der vollen Gruppe, kein Fallback-Versand', async () => {
    classifyMock.mockResolvedValue({ mergeable: [pdfFile], separate: [docxFile] });
    const r = await run(
      { company: pagesCompany, attachments: [pdfFile, docxFile], invoiceOnlyRecipients: [] }
    );

    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(multiMock.mock.calls[0][4]).toEqual([docxFile]);
    expect(separateMock).toHaveBeenCalledTimes(1);
    expect(separateMock).toHaveBeenCalledWith(['lager@x.de'], invoice, [pdfFile, docxFile]);
    expect(r).toMatchObject({ separateMail: 'sent', embedded: true, fellBack: true, separateRecipients: ['lager@x.de'] });
  });

  it('Rechnungsmail der Gruppe nur Rechnung wirft: keine Anhänge-Mail, Meldung nennt bereits belieferte Adressen', async () => {
    multiMock.mockResolvedValueOnce({ success: true, message: 'ok' });
    multiMock.mockRejectedValueOnce(new Error('smtp down'));

    const error = await run().catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('smtp down');
    expect((error as Error).message).toContain('voll@x.de');
    expect(separateMock).not.toHaveBeenCalled();
    expect(multiMock).toHaveBeenCalledTimes(2);
  });

  it('Rechnungsmail der Gruppe nur Rechnung liefert success=false: Fehler mit belieferten Adressen', async () => {
    multiMock.mockResolvedValueOnce({ success: true, message: 'ok' });
    multiMock.mockResolvedValueOnce({ success: false, message: 'rejected' });

    await expect(run()).rejects.toThrow(/rejected.*voll@x\.de/);
    expect(separateMock).not.toHaveBeenCalled();
  });

  it('erste Rechnungsmail schlägt fehl: nichts weiter gesendet, Fehler unverändert', async () => {
    multiMock.mockRejectedValueOnce(new Error('smtp down'));

    await expect(run()).rejects.toThrow(/^smtp down$/);
    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(separateMock).not.toHaveBeenCalled();
  });

  it('erste Rechnungsmail success=false: Ergebnis zurück, nichts weiter gesendet', async () => {
    multiMock.mockResolvedValueOnce({ success: false, message: 'rejected' });
    const r = await run();

    expect(r.result.success).toBe(false);
    expect(r.separateMail).toBe('none');
    expect(multiMock).toHaveBeenCalledTimes(1);
    expect(separateMock).not.toHaveBeenCalled();
  });

  it('Anhänge-Mail wirft: failed, Rechnungen nur je einmal gesendet', async () => {
    separateMock.mockRejectedValueOnce(new Error('smtp down'));
    const r = await run();

    expect(r).toMatchObject({ separateMail: 'failed', separateRecipients: ['lager@x.de'] });
    expect(r.result.success).toBe(true);
    expect(multiMock).toHaveBeenCalledTimes(2);
    expect(separateMock).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('archived:false einer Rechnungsmail bleibt im Ergebnis sichtbar', async () => {
    multiMock.mockResolvedValueOnce({ success: true, message: 'ok', archived: false });
    multiMock.mockResolvedValueOnce({ success: true, message: 'ok', archived: true });
    const r = await run();

    expect(r.result.archived).toBe(false);
  });
});

describe('separateMailNote', () => {
  const none = { separateMail: 'none' as const, embedded: false, fellBack: false, separateRecipients: [] };

  it('kein Fallback und keine separate Mail: leer', () => {
    expect(separateMailNote(none)).toBe('');
    expect(separateMailNote({ ...none, separateMail: 'sent', separateRecipients: ['lager@x.de'] })).toBe('');
  });

  it('Fallback, Anhänge separat versendet: nennt die Adressen', () => {
    expect(
      separateMailNote({ ...none, separateMail: 'sent', fellBack: true, separateRecipients: ['a@x.de', 'b@x.de'] })
    ).toBe(' – Anhänge konnten nicht in die Rechnungs-PDF eingefügt werden und wurden separat an a@x.de, b@x.de versendet.');
  });

  it('Fallback ohne separate Mail: Anhänge lose an der Rechnungsmail', () => {
    expect(separateMailNote({ ...none, fellBack: true })).toBe(
      ' – Anhänge konnten nicht in die Rechnungs-PDF eingefügt werden und hängen lose an der Rechnungsmail.'
    );
  });

  it('teilweise zusammengeführt (embedded + fellBack): nur "einige" Anhänge, kein Widerspruch zur Erfolgsmeldung', () => {
    expect(
      separateMailNote({ ...none, embedded: true, separateMail: 'sent', fellBack: true, separateRecipients: ['lager@x.de'] })
    ).toBe(' – Einige Anhänge (z. B. Word-Dateien) konnten nicht in die Rechnungs-PDF eingefügt werden und wurden separat an lager@x.de versendet.');
    expect(separateMailNote({ ...none, embedded: true, fellBack: true })).toBe(
      ' – Einige Anhänge (z. B. Word-Dateien) konnten nicht in die Rechnungs-PDF eingefügt werden und hängen lose an der Rechnungsmail.'
    );
  });

  it('vollständig zusammengeführt (embedded, kein Fallback): leer', () => {
    expect(separateMailNote({ ...none, embedded: true })).toBe('');
  });

  it('fehlgeschlagene Anhänge-Mail: Warnung mit Adressen, optional mit Rechnungsnummer', () => {
    const failed = { ...none, separateMail: 'failed' as const, fellBack: true, separateRecipients: ['lager@x.de'] };
    expect(separateMailNote(failed)).toBe(
      ' – ACHTUNG: Die Anhänge-Mail an lager@x.de ist fehlgeschlagen und muss separat versendet werden.'
    );
    expect(separateMailNote({ ...failed, embedded: true })).toBe(separateMailNote(failed));
    expect(separateMailNote(failed, 'RE-1')).toBe(
      ' – ACHTUNG: Die Anhänge-Mail zu RE-1 an lager@x.de ist fehlgeschlagen und muss separat versendet werden.'
    );
  });
});
