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
  recipients: string[];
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

export async function sendInvoiceRouted(p: SendInvoiceRoutedParams): Promise<SendInvoiceRoutedResult> {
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

  const deliveryNoteEmails = rest.length > 0 ? purposeEmails(customer, 'delivery_note') : [];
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
