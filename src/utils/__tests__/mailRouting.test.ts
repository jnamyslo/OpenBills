import { describe, expect, it } from 'vitest';
import { CustomerEmail, EmailPurpose } from '../../types';
import {
  EMAIL_PURPOSE_LABELS,
  purposeEmails,
  resolveRecipients,
  routeInvoiceRecipients,
  standardEmails,
  validateInvoiceRouting,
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
      delivery_note: 'Anhänge',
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

  describe('routeInvoiceRecipients', () => {
    it('ohne Anhänge-Adresse landet alles in full', () => {
      const c = {
        email: 'main@x.de',
        additionalEmails: [extra('r@x.de', 'invoice'), extra('a@x.de', 'delivery_note', false)],
      };
      expect(routeInvoiceRecipients(c, ['main@x.de', 'r@x.de', 'a@x.de'])).toEqual({
        full: ['main@x.de', 'r@x.de', 'a@x.de'],
        invoiceOnly: [],
        attachmentRecipients: [],
      });
    });

    it('Anhänge + Rechnung + Hauptadresse → drei Gruppen', () => {
      const c = {
        email: 'main@x.de',
        additionalEmails: [extra('r@x.de', 'invoice'), extra('a@x.de', 'delivery_note')],
      };
      expect(routeInvoiceRecipients(c, ['main@x.de', 'a@x.de', 'r@x.de'])).toEqual({
        full: ['main@x.de'],
        invoiceOnly: ['r@x.de'],
        attachmentRecipients: ['a@x.de'],
      });
    });

    it('Mahn- und manuelle Adresse → full', () => {
      const c = {
        email: 'main@x.de',
        additionalEmails: [extra('m@x.de', 'reminder'), extra('a@x.de', 'delivery_note')],
      };
      expect(routeInvoiceRecipients(c, ['m@x.de', 'manuell@y.de', 'a@x.de'])).toEqual({
        full: ['m@x.de', 'manuell@y.de'],
        invoiceOnly: [],
        attachmentRecipients: ['a@x.de'],
      });
    });

    it('inaktive Anhänge-Adresse zählt nicht', () => {
      const c = {
        email: 'main@x.de',
        additionalEmails: [extra('a@x.de', 'delivery_note', false), extra('r@x.de', 'invoice')],
      };
      expect(routeInvoiceRecipients(c, ['a@x.de', 'r@x.de'])).toEqual({
        full: ['a@x.de', 'r@x.de'],
        invoiceOnly: [],
        attachmentRecipients: [],
      });
    });

    it('Dedupe, Schreibweise und Leerzeichen', () => {
      const c = { email: 'main@x.de', additionalEmails: [extra('anhang@x.de', 'delivery_note')] };
      expect(routeInvoiceRecipients(c, [' Anhang@X.de ', 'anhang@x.de', '', '  ', 'main@x.de', 'MAIN@x.de'])).toEqual({
        full: ['main@x.de'],
        invoiceOnly: [],
        attachmentRecipients: ['Anhang@X.de'],
      });
    });

    it('Haupt-E-Mail = Anhänge-Adresse (andere Schreibweise) → einmal, als Anhänge-Adresse', () => {
      const c = { email: 'Main@X.de', additionalEmails: [extra('main@x.de', 'delivery_note')] };
      expect(routeInvoiceRecipients(c, ['Main@X.de', 'main@x.de'])).toEqual({
        full: [],
        invoiceOnly: [],
        attachmentRecipients: ['Main@X.de'],
      });
    });

    it('Anhänge-Zweck hat Vorrang vor Rechnung', () => {
      const c = {
        email: 'main@x.de',
        additionalEmails: [extra('b@x.de', 'invoice'), extra('B@x.de', 'delivery_note')],
      };
      expect(routeInvoiceRecipients(c, ['b@x.de', 'main@x.de'])).toEqual({
        full: ['main@x.de'],
        invoiceOnly: [],
        attachmentRecipients: ['b@x.de'],
      });
    });

    it('Reihenfolge je Gruppe = Eingabereihenfolge', () => {
      const c = {
        email: 'main@x.de',
        additionalEmails: [
          extra('a1@x.de', 'delivery_note'),
          extra('a2@x.de', 'delivery_note'),
          extra('r1@x.de', 'invoice'),
          extra('r2@x.de', 'invoice'),
        ],
      };
      expect(routeInvoiceRecipients(c, ['r2@x.de', 'a2@x.de', 'z@x.de', 'r1@x.de', 'a1@x.de', 'main@x.de'])).toEqual({
        full: ['z@x.de', 'main@x.de'],
        invoiceOnly: ['r2@x.de', 'r1@x.de'],
        attachmentRecipients: ['a2@x.de', 'a1@x.de'],
      });
    });
  });

  describe('validateInvoiceRouting', () => {
    it('nur Anhänge-Adressen → Fehlermeldung', () => {
      expect(
        validateInvoiceRouting({ full: [], invoiceOnly: [], attachmentRecipients: ['a@x.de'] }, 2)
      ).toBe('Bitte mindestens eine Adresse wählen, die die Rechnung erhält (nicht nur Anhänge-Adressen).');
    });

    it('Anhänge-Adresse ohne Anhänge → Fehlermeldung', () => {
      expect(
        validateInvoiceRouting({ full: ['m@x.de'], invoiceOnly: [], attachmentRecipients: ['a@x.de'] }, 0)
      ).toBe('Für die Anhänge-Adresse sind keine Anhänge ausgewählt.');
    });

    it('gültig → null', () => {
      expect(
        validateInvoiceRouting({ full: ['m@x.de'], invoiceOnly: [], attachmentRecipients: ['a@x.de'] }, 1)
      ).toBeNull();
      expect(
        validateInvoiceRouting({ full: [], invoiceOnly: ['r@x.de'], attachmentRecipients: [] }, 0)
      ).toBeNull();
    });
  });
});
