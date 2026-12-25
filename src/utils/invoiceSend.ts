import { apiService, type MailSendResult } from '../services/api';
import type { Company, Customer, Invoice } from '../types';
import { blobToBase64 } from './blobUtils';
import logger from './logger';
import { purposeEmails } from './mailRouting';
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
  /** Einbetten wurde versucht, aber nicht verwendet (zu groß / Fehler). */
  fellBack: boolean;
  /** Adressen der separaten Anhänge-Mail, `[]` wenn keine gesendet wurde. */
  separateRecipients: string[];
}

async function renderFormats(
  p: SendInvoiceRoutedParams,
  formats: InvoiceFormat[],
  embeddedFiles?: Attachment[]
) {
  const out: { format: InvoiceFormat; content: string }[] = [];
  for (const format of formats) {
    const blob = await generateInvoicePDF(p.invoice, {
      format,
      company: p.company,
      customer: p.customer,
      ...(embeddedFiles ? { embeddedFiles } : {}),
    });
    if (embeddedFiles && blob.size > MAX_EMBEDDED_PDF_BYTES) {
      throw new Error('Rechnungs-PDF mit eingebetteten Anhängen ist zu groß');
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

  let embedded = true;
  let invoiceFormats: { format: InvoiceFormat; content: string }[];
  try {
    invoiceFormats = await renderFormats(p, ['zugferd'], attachments);
  } catch (error) {
    logger.warn('Einbetten der Anhänge fehlgeschlagen, Fallback ohne Einbettung', {
      invoice: invoice.invoiceNumber,
      message: error instanceof Error ? error.message : String(error),
    });
    embedded = false;
    invoiceFormats = await renderFormats(p, ['zugferd']);
  }

  const deliveryNoteEmails = embedded ? [] : purposeEmails(customer, 'delivery_note');
  const separate = !embedded && deliveryNoteEmails.length > 0;
  const looseAttachments = embedded || separate ? [] : attachments;

  const result = await apiService.sendInvoiceEmailMultiFormat(
    p.recipients,
    invoiceFormats,
    invoice,
    p.customText,
    looseAttachments
  );

  const separateMail =
    separate && result.success ? await sendSeparately(deliveryNoteEmails, invoice, attachments) : 'none';
  return {
    result,
    separateMail,
    embedded,
    fellBack: !embedded,
    separateRecipients: separateMail === 'none' ? [] : deliveryNoteEmails,
  };
}

export function separateMailNote(
  r: Pick<SendInvoiceRoutedResult, 'separateMail' | 'fellBack' | 'separateRecipients'>,
  invoiceNumber?: string
): string {
  const addresses = r.separateRecipients.join(', ');
  if (r.separateMail === 'failed') {
    return ` – ACHTUNG: Die Anhänge-Mail${invoiceNumber ? ` zu ${invoiceNumber}` : ''} an ${addresses} ist fehlgeschlagen und muss separat versendet werden.`;
  }
  if (r.fellBack && r.separateMail === 'sent') {
    return ` – Anhänge konnten nicht eingebettet werden und wurden separat an ${addresses} versendet.`;
  }
  if (r.fellBack) {
    return ' – Anhänge konnten nicht eingebettet werden und hängen lose an der Rechnungsmail.';
  }
  return '';
}
