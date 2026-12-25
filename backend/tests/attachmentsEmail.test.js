import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { hasDb, migrateTestDb, resetAuthTables } from './helpers/db.js';
import { loginAs, ORIGIN } from './helpers/auth.js';

const sendMail = vi.fn().mockResolvedValue({ messageId: 'm1', response: '250 OK' });
let historyInserts;
let fakeDb = true;

vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock('../database.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    query: async (sql, params) => {
      if (!fakeDb) return real.query(sql, params);
      if (sql.includes('FROM company')) return { rows: [{ name: 'Muster GmbH', email: 'info@muster.de' }] };
      if (sql.includes('FROM smtp_settings')) return { rows: [] };
      if (sql.includes('INSERT INTO email_history')) historyInserts.push({ sql, params });
      return { rows: [{ id: 'h1' }] };
    },
  };
});

const { sendAttachmentsEmail } = await import('../services/emailService.js');
const { pool } = await import('../database.js');
const { createApp } = await import('../app.js');

const PAYLOAD = '<script>alert(1)</script>';
const company = { primary_color: '#2563eb', secondary_color: '#64748b' };
const invoice = (extra = {}) => ({ id: 'i1', invoiceNumber: 'RE-2026-1', customerId: 'c1', customerName: 'Kunde GmbH', ...extra });
const files = () => [
  { name: 'Lieferschein März.pdf', content: Buffer.from('%PDF-a').toString('base64'), contentType: 'application/pdf' },
  { name: 'Foto.png', content: `data:image/png;base64,${Buffer.from('png').toString('base64')}`, contentType: 'image/png' },
];

describe('sendAttachmentsEmail', () => {
  beforeEach(() => {
    fakeDb = true;
    sendMail.mockClear();
    sendMail.mockResolvedValue({ messageId: 'm1', response: '250 OK' });
    historyInserts = [];
  });

  it('sendet eine Mail an alle Empfänger mit Betreff und allen Anhängen', async () => {
    const result = await sendAttachmentsEmail(['a@x.de', 'b@x.de'], invoice(), files(), company);
    expect(result).toEqual({ success: true, messageId: 'm1' });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.to).toBe('a@x.de, b@x.de');
    expect(mail.subject).toBe('Anlagen zu Rechnung RE-2026-1');
    expect(mail.attachments.map((a) => a.filename)).toEqual(['Lieferschein_März.pdf', 'Foto.png']);
    expect(mail.attachments[0].content.toString()).toBe('%PDF-a');
    expect(mail.attachments[1].content.toString()).toBe('png');
    expect(mail.attachments[1].contentType).toBe('image/png');
  });

  it('Stornorechnung: Betreff nutzt mailTitle', async () => {
    await sendAttachmentsEmail(['a@x.de'], invoice({ mailTitle: 'Stornorechnung ST-1 zu Rechnung RE-1' }), files(), company);
    expect(sendMail.mock.calls[0][0].subject).toBe('Anlagen zu Stornorechnung ST-1 zu Rechnung RE-1');
  });

  it('escaped Rechnungsnummer, Titel, Kunde und Anhangsnamen im HTML', async () => {
    await sendAttachmentsEmail(['a@x.de'], invoice({ invoiceNumber: PAYLOAD, customerName: PAYLOAD }), [
      { name: `${PAYLOAD}.pdf`, content: Buffer.from('x').toString('base64'), contentType: 'application/pdf' },
    ], company);
    const html = sendMail.mock.calls[0][0].html;
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
  });

  it('speichert die Mail im Verlauf mit Typ invoice_attachments', async () => {
    await sendAttachmentsEmail(['a@x.de', 'b@x.de'], invoice(), files(), company);
    expect(historyInserts).toHaveLength(1);
    const { sql, params } = historyInserts[0];
    expect(params).toContain('invoice_attachments');
    expect(params).toContain('a@x.de, b@x.de');
    expect(sql).toContain('INSERT INTO email_history');
  });

  it('wirft bei Sendefehler und speichert „failed“ im Verlauf', async () => {
    sendMail.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(sendAttachmentsEmail(['a@x.de'], invoice(), files(), company)).rejects.toThrow(/SMTP down/);
    expect(historyInserts).toHaveLength(1);
    expect(historyInserts[0].params).toContain('failed');
  });
});

describe.skipIf(!hasDb)('POST /api/email/send-attachments', () => {
  const app = createApp();
  let cookie;
  const post = (body) => request(app).post('/api/email/send-attachments').set('Cookie', cookie).set(ORIGIN).send(body);
  const attachments = [{ name: 'a.pdf', content: Buffer.from('x').toString('base64'), contentType: 'application/pdf' }];
  let draftId;

  beforeAll(async () => {
    fakeDb = false;
    await migrateTestDb();
  });
  afterAll(() => pool.end());

  beforeEach(async () => {
    fakeDb = false;
    sendMail.mockClear();
    await resetAuthTables();
    await pool.query('TRUNCATE invoice_items, invoice_attachments, invoices, customers, yearly_invoice_start_numbers, usage_counters CASCADE');
    ({ cookie } = await loginAs('user'));
    const customer = await pool.query(
      `INSERT INTO customers (name, address, city, postal_code, country, customer_number)
       VALUES ('Kunde GmbH', 'Str. 2', 'Berlin', '10115', 'Deutschland', 'K-1') RETURNING id`
    );
    const year = new Date().getFullYear();
    const created = await request(app).post('/api/invoices').set('Cookie', cookie).set(ORIGIN).send({
      customerId: customer.rows[0].id, issueDate: `${year}-03-10`, dueDate: `${year}-03-24`,
      items: [{ description: 'Montage', quantity: 1, unitPrice: 100, taxRate: 19 }],
    });
    expect(created.status).toBe(201);
    draftId = created.body.id;
  });

  it('leere Anhänge → 400', async () => {
    const res = await post({ customerEmails: ['a@x.de'], invoiceData: { id: draftId }, attachments: [] });
    expect(res.status).toBe(400);
  });

  it('leere Empfänger → 400', async () => {
    const res = await post({ customerEmails: [], invoiceData: { id: draftId }, attachments });
    expect(res.status).toBe(400);
  });

  it('unbekannte Rechnung → 404', async () => {
    const res = await post({ customerEmails: ['a@x.de'], invoiceData: { id: '00000000-0000-0000-0000-000000000000' }, attachments });
    expect(res.status).toBe(404);
  });

  it('Entwurf → 400, nichts wird versendet', async () => {
    const res = await post({ customerEmails: ['a@x.de'], invoiceData: { id: draftId }, attachments });
    expect(res.status).toBe(400);
    expect(sendMail).not.toHaveBeenCalled();
  });
});
