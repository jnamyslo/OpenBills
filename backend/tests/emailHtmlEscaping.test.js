import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMail = vi.fn().mockResolvedValue({ messageId: 'm1', response: '250 OK' });
let historyInserts;

vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock('../database.js', () => ({
  query: async (sql, params) => {
    if (sql.includes('FROM company')) return { rows: [{ name: SENDER_PAYLOAD, email: 'info@muster.de' }] };
    if (sql.includes('FROM smtp_settings')) return { rows: [] };
    if (sql.includes('INSERT INTO email_history')) historyInserts.push(params);
    return { rows: [{ id: 'h1' }] };
  },
}));

const PAYLOAD = '<img src=x onerror=alert(document.domain)>';
const SENDER_PAYLOAD = '<script>alert(1)</script>Firma';

const {
  sendInvoiceEmailMultiFormat, sendInvoiceEmail, sendQuoteEmail, sendReminderEmail,
} = await import('../services/emailService.js');

const invoiceData = (extra = {}) => ({
  id: 1, invoiceNumber: PAYLOAD, total: 119, issueDate: '2026-01-01', dueDate: '2026-01-31', ...extra,
});
const sentHtml = () => sendMail.mock.calls.at(-1)[0].html;
const savedHtml = () => historyInserts.flat().filter((v) => typeof v === 'string' && v.includes('<html'));

function expectNoActiveMarkup(html) {
  expect(html).not.toContain('<img');
  expect(html).not.toContain('<script');
}

beforeEach(() => {
  sendMail.mockClear();
  historyInserts = [];
});

describe('Kundenmails: nutzergesteuerte Werte werden HTML-escaped', () => {
  it('Rechnung (Multi-Format): Rechnungsnummer und Absendername', async () => {
    await sendInvoiceEmailMultiFormat('kunde@example.com', [{ format: 'zugferd', content: Buffer.from('x') }], invoiceData());
    expectNoActiveMarkup(sentHtml());
    expect(sentHtml()).toContain('&lt;img src=x');
    savedHtml().forEach(expectNoActiveMarkup);
    expect(savedHtml().length).toBeGreaterThan(0);
  });

  it('Rechnung (einzelnes Format): Rechnungsnummer und Absendername', async () => {
    await sendInvoiceEmail('kunde@example.com', Buffer.from('x'), invoiceData(), 'standard');
    expectNoActiveMarkup(sentHtml());
    expect(sentHtml()).toContain('&lt;img src=x');
  });

  it('Angebot: Angebotsnummer und Absendername', async () => {
    await sendQuoteEmail(
      ['kunde@example.com'],
      { quoteNumber: PAYLOAD, customerName: 'Kunde', total: 119, issueDate: '2026-01-01', validUntil: '2026-02-01', pdfBuffer: Buffer.from('x').toString('base64') },
      { name: 'Muster GmbH', primary_color: '#2563eb', secondary_color: '#64748b' },
    );
    expectNoActiveMarkup(sentHtml());
    expect(sentHtml()).toContain('&lt;img src=x');
  });

  it('Zahlungserinnerung: Rechnungsnummer und Absendername', async () => {
    await sendReminderEmail(['kunde@example.com'], Buffer.from('x').toString('base64'), invoiceData(), 1, 5);
    expectNoActiveMarkup(sentHtml());
    expect(sentHtml()).toContain('&lt;img src=x');
  });

  it('Nicht-String-Werte (Zahl, Array) lösen keinen Fehler aus und werden escaped', async () => {
    await sendInvoiceEmail('kunde@example.com', Buffer.from('x'), invoiceData({ invoiceNumber: 12345 }), 'standard');
    expect(sentHtml()).toContain('12345');
    await sendInvoiceEmail('kunde@example.com', Buffer.from('x'), invoiceData({ invoiceNumber: [PAYLOAD] }), 'standard');
    expectNoActiveMarkup(sentHtml());
  });
});
