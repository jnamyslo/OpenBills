import type { Customer, EmailPurpose } from '../types';

export type RoutedCustomer = Pick<Customer, 'email' | 'additionalEmails'>;

export const EMAIL_PURPOSE_LABELS: Record<EmailPurpose, string> = {
  general: 'Allgemein',
  invoice: 'Rechnung',
  delivery_note: 'Anhänge',
  reminder: 'Mahnung',
};

function uniqueTrimmed(addresses: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of addresses) {
    const address = (raw ?? '').trim();
    const key = address.toLowerCase();
    if (!address || seen.has(key)) continue;
    seen.add(key);
    result.push(address);
  }
  return result;
}

function activeExtras(c: RoutedCustomer, purpose: EmailPurpose): Array<string | undefined> {
  return (c.additionalEmails ?? [])
    .filter((e) => e.isActive && (e.purpose ?? 'general') === purpose)
    .map((e) => e.email);
}

/** Haupt-E-Mail + aktive Zusatzadressen mit Zweck `general`. */
export function standardEmails(c: RoutedCustomer): string[] {
  return uniqueTrimmed([c.email, ...activeExtras(c, 'general')]);
}

/** Aktive Adressen genau dieses Zwecks, ohne Fallback. */
export function purposeEmails(
  c: RoutedCustomer,
  purpose: 'invoice' | 'delivery_note' | 'reminder'
): string[] {
  return uniqueTrimmed(activeExtras(c, purpose));
}

/** Zweckadressen, sonst Standard-Adressen. */
export function resolveRecipients(c: RoutedCustomer, purpose: 'invoice' | 'reminder'): string[] {
  const specific = purposeEmails(c, purpose);
  return specific.length > 0 ? specific : standardEmails(c);
}

export interface InvoiceRouting {
  full: string[];
  invoiceOnly: string[];
  attachmentRecipients: string[];
}

/**
 * Verteilt die angehakten Adressen: Anhänge-Adressen (aktiv, Zweck `delivery_note`) erhalten
 * die Anhänge, Rechnungs-Adressen nur die Rechnung, alle übrigen Rechnung mit Anhängen.
 * Ohne Anhänge-Adresse landet alles in `full`.
 */
export function routeInvoiceRecipients(c: RoutedCustomer, selected: string[]): InvoiceRouting {
  const attachmentKeys = new Set(purposeEmails(c, 'delivery_note').map((a) => a.toLowerCase()));
  const invoiceKeys = new Set(purposeEmails(c, 'invoice').map((a) => a.toLowerCase()));
  const addresses = uniqueTrimmed(selected);
  if (!addresses.some((a) => attachmentKeys.has(a.toLowerCase()))) {
    return { full: addresses, invoiceOnly: [], attachmentRecipients: [] };
  }
  const routing: InvoiceRouting = { full: [], invoiceOnly: [], attachmentRecipients: [] };
  for (const address of addresses) {
    const key = address.toLowerCase();
    if (attachmentKeys.has(key)) routing.attachmentRecipients.push(address);
    else if (invoiceKeys.has(key)) routing.invoiceOnly.push(address);
    else routing.full.push(address);
  }
  return routing;
}

/** Deutsche Fehlermeldung, wenn der Versand so nicht möglich ist, sonst `null`. */
export function validateInvoiceRouting(routing: InvoiceRouting, attachmentCount: number): string | null {
  if (routing.full.length === 0 && routing.invoiceOnly.length === 0) {
    return 'Bitte mindestens eine Adresse wählen, die die Rechnung erhält (nicht nur Anhänge-Adressen).';
  }
  if (routing.attachmentRecipients.length > 0 && attachmentCount === 0) {
    return 'Für die Anhänge-Adresse sind keine Anhänge ausgewählt.';
  }
  return null;
}
