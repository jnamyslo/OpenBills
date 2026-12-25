import { apiService, type MailSendResult } from '../services/api';
import type { Company, Customer, Invoice } from '../types';
import { blobToBase64 } from './blobUtils';
import logger from './logger';
import { purposeEmails } from './mailRouting';
import { classifyAttachments } from './pdf/mergeAttachments';
import { generateInvoicePDF } from './pdfGenerator';

export const MAX_EMBEDDED_PDF_BYTES = 15 * 1024 * 1024;

export type SeparateMailStatus = 'none' | 'sent' | 'failed';

type Attachment = { name: string; content: string; contentType: string };
type InvoiceFormat = 'zugferd' | 'xrechnung';

export interface SendInvoiceRoutedParams {
  invoice: Invoice;
  company: Company;
  customer: Customer;
  formats: InvoiceFormat[];
  /** Gruppe „voll“: Rechnung mit Anhängen. */
  recipients: string[];
  /** Gruppe „nur Rechnung“: Rechnung ohne Anhänge (nur mit `attachmentRecipients`). */
  invoiceOnlyRecipients?: string[];
  /** Gruppe „nur Anhänge“: eigene Mail mit allen Anhängen, ohne Rechnung. */
  attachmentRecipients?: string[];
  customText?: string;
  attachments: Attachment[];
}

export interface SendInvoiceRoutedResult {
  result: MailSendResult;
  separateMail: SeparateMailStatus;
  embedded: boolean;
  /** Mindestens ein Anhang wurde nicht in die PDF übernommen (nicht zusammenführbar / zu groß / Fehler). */
  fellBack: boolean;
  /** Adressen der separaten Anhänge-Mail, `[]` wenn keine gesendet wurde. */
  separateRecipients: string[];
}

type AttachmentOption = { embeddedFiles: Attachment[] } | { appendedFiles: Attachment[] };

async function renderFormats(
  p: SendInvoiceRoutedParams,
  formats: InvoiceFormat[],
  attachmentOption?: AttachmentOption
) {
  const out: { format: InvoiceFormat; content: string }[] = [];
  for (const format of formats) {
    const blob = await generateInvoicePDF(p.invoice, {
      format,
      company: p.company,
      customer: p.customer,
      ...attachmentOption,
    });
    if (attachmentOption && blob.size > MAX_EMBEDDED_PDF_BYTES) {
      throw new Error('Rechnungs-PDF mit Anhängen ist zu groß');
    }
    out.push({ format, content: await blobToBase64(blob) });
  }
  return out;
}

async function sendSeparately(
  recipients: string[],
  invoice: Invoice,
  attachments: Attachment[]
): Promise<SeparateMailStatus> {
  try {
    const res = await apiService.sendAttachmentsEmail(recipients, invoice, attachments);
    if (!res.success) {
      logger.error('Anhänge-Mail fehlgeschlagen', { invoice: invoice.invoiceNumber, recipients, message: res.message });
    }
    return res.success ? 'sent' : 'failed';
  } catch (error) {
    logger.error('Anhänge-Mail fehlgeschlagen', { invoice: invoice.invoiceNumber, recipients, error });
    return 'failed';
  }
}

async function renderWithAttachments(p: SendInvoiceRoutedParams) {
  const { attachments } = p;
  try {
    if ((p.company.attachmentEmbedMode ?? 'pages') === 'files') {
      const invoiceFormats = await renderFormats(p, ['zugferd'], { embeddedFiles: attachments });
      return { invoiceFormats, included: attachments.length, rest: [] as Attachment[] };
    }
    const { mergeable, separate } = await classifyAttachments(attachments);
    const invoiceFormats = await renderFormats(
      p,
      ['zugferd'],
      mergeable.length > 0 ? { appendedFiles: mergeable } : undefined
    );
    return { invoiceFormats, included: mergeable.length, rest: separate };
  } catch (error) {
    logger.warn('Anhänge konnten nicht in die PDF übernommen werden, Fallback ohne Anhänge', {
      invoice: p.invoice.invoiceNumber,
      message: error instanceof Error ? error.message : String(error),
    });
    return { invoiceFormats: await renderFormats(p, ['zugferd']), included: 0, rest: attachments };
  }
}

async function sendToFullGroup(
  p: SendInvoiceRoutedParams,
  separateFallback: boolean
): Promise<SendInvoiceRoutedResult> {
  const { invoice, customer, attachments } = p;

  if (!customer.embedAttachments || attachments.length === 0) {
    const formats = customer.embedAttachments ? (['zugferd'] as InvoiceFormat[]) : p.formats;
    const invoiceFormats = await renderFormats(p, formats);
    const result = await apiService.sendInvoiceEmailMultiFormat(
      p.recipients,
      invoiceFormats,
      invoice,
      p.customText,
      attachments
    );
    return { result, separateMail: 'none', embedded: false, fellBack: false, separateRecipients: [] };
  }

  const { invoiceFormats, included, rest } = await renderWithAttachments(p);
  const embedded = included > 0;

  const deliveryNoteEmails = separateFallback && rest.length > 0 ? purposeEmails(customer, 'delivery_note') : [];
  const separate = deliveryNoteEmails.length > 0;
  const looseAttachments = separate ? [] : rest;

  const result = await apiService.sendInvoiceEmailMultiFormat(
    p.recipients,
    invoiceFormats,
    invoice,
    p.customText,
    looseAttachments
  );

  const separateMail =
    separate && result.success ? await sendSeparately(deliveryNoteEmails, invoice, rest) : 'none';
  return {
    result,
    separateMail,
    embedded,
    fellBack: rest.length > 0,
    separateRecipients: separateMail === 'none' ? [] : deliveryNoteEmails,
  };
}

function withDeliveredNote(message: string, delivered: string[]): Error {
  return new Error(`${message} – Die Rechnung wurde bereits an ${delivered.join(', ')} versendet.`);
}

async function sendInvoiceOnlyGroup(p: SendInvoiceRoutedParams, recipients: string[]): Promise<MailSendResult> {
  const formats = p.customer.embedAttachments ? (['zugferd'] as InvoiceFormat[]) : p.formats;
  const invoiceFormats = await renderFormats(p, formats);
  return apiService.sendInvoiceEmailMultiFormat(recipients, invoiceFormats, p.invoice, p.customText, []);
}

async function sendInGroups(
  p: SendInvoiceRoutedParams,
  invoiceOnly: string[],
  attachmentRecipients: string[]
): Promise<SendInvoiceRoutedResult> {
  const delivered: string[] = [];
  const results: MailSendResult[] = [];
  let embedded = false;
  let fellBack = false;

  if (p.recipients.length > 0) {
    const full = await sendToFullGroup(p, false);
    if (!full.result.success) return full;
    delivered.push(...p.recipients);
    results.push(full.result);
    ({ embedded, fellBack } = full);
  }

  if (invoiceOnly.length > 0) {
    let result: MailSendResult;
    try {
      result = await sendInvoiceOnlyGroup(p, invoiceOnly);
    } catch (error) {
      if (delivered.length === 0) throw error;
      throw withDeliveredNote(error instanceof Error ? error.message : String(error), delivered);
    }
    if (!result.success) {
      if (delivered.length > 0) throw withDeliveredNote(result.message, delivered);
      return { result, separateMail: 'none', embedded, fellBack, separateRecipients: [] };
    }
    delivered.push(...invoiceOnly);
    results.push(result);
  }

  const last = results[results.length - 1];
  const result = results.some((r) => r.archived === false) ? { ...last, archived: false } : last;
  const separateMail = await sendSeparately(attachmentRecipients, p.invoice, p.attachments);
  return { result, separateMail, embedded, fellBack, separateRecipients: attachmentRecipients };
}

export async function sendInvoiceRouted(p: SendInvoiceRoutedParams): Promise<SendInvoiceRoutedResult> {
  const attachmentRecipients = p.attachmentRecipients ?? [];
  if (attachmentRecipients.length === 0) return sendToFullGroup(p, true);
  return sendInGroups(p, p.invoiceOnlyRecipients ?? [], attachmentRecipients);
}

export function separateMailNote(
  r: Pick<SendInvoiceRoutedResult, 'separateMail' | 'embedded' | 'fellBack' | 'separateRecipients'>,
  invoiceNumber?: string
): string {
  const addresses = r.separateRecipients.join(', ');
  if (r.separateMail === 'failed') {
    return ` – ACHTUNG: Die Anhänge-Mail${invoiceNumber ? ` zu ${invoiceNumber}` : ''} an ${addresses} ist fehlgeschlagen und muss separat versendet werden.`;
  }
  // Teilweise zusammengeführt: Die Erfolgsmeldung nennt bereits eingefügte Anhänge, hier nur der Rest
  const unmerged = r.embedded ? 'Einige Anhänge (z. B. Word-Dateien) konnten' : 'Anhänge konnten';
  if (r.fellBack && r.separateMail === 'sent') {
    return ` – ${unmerged} nicht in die Rechnungs-PDF eingefügt werden und wurden separat an ${addresses} versendet.`;
  }
  if (r.fellBack) {
    return ` – ${unmerged} nicht in die Rechnungs-PDF eingefügt werden und hängen lose an der Rechnungsmail.`;
  }
  return '';
}
