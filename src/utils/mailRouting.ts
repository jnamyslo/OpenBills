import type { Customer, EmailPurpose } from '../types';

export type RoutedCustomer = Pick<Customer, 'email' | 'additionalEmails'>;

export const EMAIL_PURPOSE_LABELS: Record<EmailPurpose, string> = {
  general: 'Allgemein',
  invoice: 'Rechnung',
  delivery_note: 'Lieferschein',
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
