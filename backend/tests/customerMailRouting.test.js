import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { pool } from '../database.js';
import { hasDb, migrateTestDb, resetAuthTables } from './helpers/db.js';
import { loginAs, ORIGIN } from './helpers/auth.js';
import { createApp } from '../app.js';

const app = createApp();

describe.skipIf(!hasDb)('Kunden-Mailrouting: Zweckadressen und Einbett-Option', () => {
  let cookie;
  let customerId;

  const send = (method, url, body) => request(app)[method](url).set('Cookie', cookie).set(ORIGIN).send(body);
  const fromList = async () => (await send('get', '/api/customers')).body.find((c) => c.id === customerId);
  const fromDetail = async () => (await send('get', `/api/customers/${customerId}`)).body;
  const customerBody = {
    name: 'Kunde GmbH', email: 'info@kunde.de', address: 'Str. 2', city: 'Berlin',
    postalCode: '10115', country: 'Deutschland', taxId: '', phone: '',
  };

  beforeAll(migrateTestDb);
  afterAll(() => pool.end());

  beforeEach(async () => {
    await resetAuthTables();
    await pool.query('TRUNCATE customers CASCADE');
    ({ cookie } = await loginAs('user'));
    const { rows } = await pool.query(
      `INSERT INTO customers (name, address, city, postal_code, country, customer_number)
       VALUES ('Kunde GmbH', 'Str. 2', 'Berlin', '10115', 'Deutschland', 'K-1') RETURNING id`
    );
    customerId = rows[0].id;
  });

  it('neue Adresse ohne Zweck ist general, mit Zweck erscheint er in Liste und Detail', async () => {
    const plain = await send('post', `/api/customers/${customerId}/emails`, { email: 'a@kunde.de' });
    expect(plain.status).toBe(201);
    expect(plain.body.purpose).toBe('general');

    const inv = await send('post', `/api/customers/${customerId}/emails`, { email: 'rechnung@kunde.de', purpose: 'invoice' });
    expect(inv.status).toBe(201);
    expect(inv.body.purpose).toBe('invoice');

    const list = await fromList();
    expect(list.additionalEmails.find((e) => e.id === inv.body.id).purpose).toBe('invoice');
    expect(list.additionalEmails.find((e) => e.id === plain.body.id).purpose).toBe('general');
    const detail = await fromDetail();
    expect(detail.additionalEmails.find((e) => e.id === inv.body.id).purpose).toBe('invoice');
  });

  it('ungültiger Zweck wird mit 400 abgelehnt (POST und PUT)', async () => {
    const bad = await send('post', `/api/customers/${customerId}/emails`, { email: 'x@kunde.de', purpose: 'foo' });
    expect(bad.status).toBe(400);

    const ok = await send('post', `/api/customers/${customerId}/emails`, { email: 'y@kunde.de' });
    const badPut = await send('put', `/api/customers/${customerId}/emails/${ok.body.id}`, { email: 'y@kunde.de', purpose: 'foo' });
    expect(badPut.status).toBe(400);
  });

  it('PUT ohne Zweck lässt ihn unverändert, mit Zweck ändert er ihn', async () => {
    const created = await send('post', `/api/customers/${customerId}/emails`, { email: 'm@kunde.de', purpose: 'reminder' });
    const emailUrl = `/api/customers/${customerId}/emails/${created.body.id}`;

    const keep = await send('put', emailUrl, { email: 'mahnung@kunde.de', label: 'Buchhaltung' });
    expect(keep.status).toBe(200);
    expect(keep.body).toMatchObject({ email: 'mahnung@kunde.de', purpose: 'reminder' });

    const change = await send('put', emailUrl, { email: 'mahnung@kunde.de', purpose: 'delivery_note' });
    expect(change.status).toBe(200);
    expect(change.body.purpose).toBe('delivery_note');
    expect((await fromList()).additionalEmails[0].purpose).toBe('delivery_note');
  });

  it('embedAttachments ist standardmäßig false und wird per PUT gesetzt bzw. bleibt unverändert', async () => {
    expect((await fromList()).embedAttachments).toBe(false);
    expect((await fromDetail()).embedAttachments).toBe(false);

    const on = await send('put', `/api/customers/${customerId}`, { ...customerBody, embedAttachments: true });
    expect(on.status).toBe(200);
    expect(on.body.embedAttachments).toBe(true);
    expect((await fromList()).embedAttachments).toBe(true);
    expect((await fromDetail()).embedAttachments).toBe(true);

    const keep = await send('put', `/api/customers/${customerId}`, { ...customerBody, name: 'Kunde AG' });
    expect(keep.status).toBe(200);
    expect(keep.body.embedAttachments).toBe(true);
    expect((await fromDetail()).embedAttachments).toBe(true);

    const off = await send('put', `/api/customers/${customerId}`, { ...customerBody, embedAttachments: false });
    expect(off.body.embedAttachments).toBe(false);
  });

  it('POST /api/customers liefert embedAttachments', async () => {
    const res = await send('post', '/api/customers', customerBody);
    expect(res.status).toBe(201);
    expect(res.body.embedAttachments).toBe(false);
  });

  it('POST /api/customers speichert embedAttachments: true', async () => {
    const res = await send('post', '/api/customers', { ...customerBody, embedAttachments: true });
    expect(res.status).toBe(201);
    expect(res.body.embedAttachments).toBe(true);
    const detail = await send('get', `/api/customers/${res.body.id}`);
    expect(detail.body.embedAttachments).toBe(true);
  });

  it('POST /api/customers ohne Feld oder mit Nicht-Boolean ergibt false', async () => {
    const without = await send('post', '/api/customers', customerBody);
    expect((await send('get', `/api/customers/${without.body.id}`)).body.embedAttachments).toBe(false);

    const str = await send('post', '/api/customers', { ...customerBody, embedAttachments: 'true' });
    expect(str.status).toBe(201);
    expect(str.body.embedAttachments).toBe(false);
    expect((await send('get', `/api/customers/${str.body.id}`)).body.embedAttachments).toBe(false);
  });
});
