import { describe, expect, it } from 'vitest';
import { CustomerEmail, EmailPurpose } from '../../types';
import {
  EMAIL_PURPOSE_LABELS,
  purposeEmails,
  resolveRecipients,
  standardEmails,
} from '../mailRouting';

let n = 0;
const extra = (
  email: string,
  purpose?: EmailPurpose,
  isActive = true
): CustomerEmail => ({ id: `e${n++}`, email, purpose, isActive });

describe('mailRouting', () => {
  it('hat deutsche Labels', () => {
    expect(EMAIL_PURPOSE_LABELS).toEqual({
      general: 'Allgemein',
      invoice: 'Rechnung',
      delivery_note: 'Lieferschein',
      reminder: 'Mahnung',
    });
  });

  it('(a) ohne Zweckadressen: Haupt- + aktive Zusatzadressen', () => {
    const c = {
      email: 'main@x.de',
      additionalEmails: [extra('a@x.de'), extra('off@x.de', 'general', false), extra('b@x.de', 'general')],
    };
    expect(resolveRecipients(c, 'invoice')).toEqual(['main@x.de', 'a@x.de', 'b@x.de']);
    expect(resolveRecipients(c, 'reminder')).toEqual(['main@x.de', 'a@x.de', 'b@x.de']);
  });

  it('(b) mit invoice-Adresse nur diese; reminder bleibt Standard', () => {
    const c = {
      email: 'main@x.de',
      additionalEmails: [extra('a@x.de'), extra('rechnung@x.de', 'invoice')],
    };
    expect(resolveRecipients(c, 'invoice')).toEqual(['rechnung@x.de']);
    expect(resolveRecipients(c, 'reminder')).toEqual(['main@x.de', 'a@x.de']);
  });

  it('(c) standardEmails enthält keine Zweckadressen', () => {
    const c = {
      email: 'main@x.de',
      additionalEmails: [extra('r@x.de', 'invoice'), extra('l@x.de', 'delivery_note'), extra('m@x.de', 'reminder')],
    };
    expect(standardEmails(c)).toEqual(['main@x.de']);
  });

  it('(d) inaktive oder leere Zweckadresse → Fallback', () => {
    const c = {
      email: 'main@x.de',
      additionalEmails: [extra('r@x.de', 'invoice', false), extra('   ', 'invoice')],
    };
    expect(resolveRecipients(c, 'invoice')).toEqual(['main@x.de']);
  });

  it('(e) fehlende Felder → []', () => {
    expect(resolveRecipients({ email: undefined as unknown as string, additionalEmails: undefined }, 'invoice')).toEqual([]);
    expect(resolveRecipients({ email: '', additionalEmails: undefined }, 'reminder')).toEqual([]);
    expect(standardEmails({ email: '  ' })).toEqual([]);
  });

  it('(f) Duplikate (Schreibweise/Leerzeichen) nur einmal, erste Schreibweise bleibt', () => {
    const c = {
      email: ' Rechnung@X.de ',
      additionalEmails: [extra('rechnung@x.de', 'general'), extra('Rechnung@x.DE ')],
    };
    expect(standardEmails(c)).toEqual(['Rechnung@X.de']);
    const c2 = {
      email: 'rechnung@x.de',
      additionalEmails: [extra('Rechnung@X.de', 'invoice'), extra(' RECHNUNG@x.de', 'invoice')],
    };
    expect(resolveRecipients(c2, 'invoice')).toEqual(['Rechnung@X.de']);
  });

  it('(g) purposeEmails ohne Fallback', () => {
    const c = { email: 'main@x.de', additionalEmails: [extra('a@x.de')] };
    expect(purposeEmails(c, 'delivery_note')).toEqual([]);
    const c2 = { email: 'main@x.de', additionalEmails: [extra('l@x.de', 'delivery_note')] };
    expect(purposeEmails(c2, 'delivery_note')).toEqual(['l@x.de']);
  });
});
