import { apiService, type MailSendResult } from '../services/api';
import type { Company, Customer, Invoice } from '../types';
import { blobToBase64 } from './blobUtils';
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
    return res.success ? 'sent' : 'failed';
  } catch {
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
    return { result, separateMail: 'none', embedded: false };
  }

  let embedded = true;
  let invoiceFormats: { format: InvoiceFormat; content: string }[];
  try {
    invoiceFormats = await renderFormats(p, ['zugferd'], attachments);
  } catch {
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
  return { result, separateMail, embedded };
}

export function separateMailNote(status: SeparateMailStatus): string {
  return status === 'failed'
    ? ' – ACHTUNG: Die Anhänge-Mail ist fehlgeschlagen und muss separat versendet werden.'
    : '';
}
