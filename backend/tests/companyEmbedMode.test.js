import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { pool } from '../database.js';
import { hasDb, migrateTestDb, resetAuthTables } from './helpers/db.js';
import { loginAs, ORIGIN } from './helpers/auth.js';
import { createApp } from '../app.js';

const app = createApp();

describe.skipIf(!hasDb)('Firmeneinstellung attachmentEmbedMode', () => {
  let cookie;

  const send = (method, body) => request(app)[method]('/api/company').set('Cookie', cookie).set(ORIGIN).send(body);

  beforeAll(async () => {
    await migrateTestDb();
    await pool.query(
      `INSERT INTO company (id, name, address, city, postal_code, country, phone, email, tax_id)
       VALUES (1, 'Testfirma', 'Str. 1', 'Berlin', '10115', 'Deutschland', '0', 'a@b.de', 'DE1')
       ON CONFLICT (id) DO NOTHING`
    );
  });
  afterAll(() => pool.end());

  beforeEach(async () => {
    await resetAuthTables();
    await pool.query("UPDATE company SET attachment_embed_mode = 'pages' WHERE id = 1");
    ({ cookie } = await loginAs('admin'));
  });

  it('liefert standardmäßig pages', async () => {
    const res = await send('get');
    expect(res.status).toBe(200);
    expect(res.body.attachmentEmbedMode).toBe('pages');
  });

  it('speichert files und liefert es in PUT-Antwort und folgendem GET', async () => {
    const put = await send('put', { attachmentEmbedMode: 'files' });
    expect(put.status).toBe(200);
    expect(put.body.attachmentEmbedMode).toBe('files');
    expect((await send('get')).body.attachmentEmbedMode).toBe('files');
  });

  it('lehnt ungültige Werte mit 400 ab und lässt den Wert unverändert', async () => {
    await send('put', { attachmentEmbedMode: 'files' });
    const bad = await send('put', { attachmentEmbedMode: 'foo' });
    expect(bad.status).toBe(400);
    expect((await send('get')).body.attachmentEmbedMode).toBe('files');
  });

  it('lässt den Wert bei PUT ohne das Feld unverändert', async () => {
    await send('put', { attachmentEmbedMode: 'files' });
    const put = await send('put', { name: 'Neue Firma' });
    expect(put.status).toBe(200);
    expect(put.body.attachmentEmbedMode).toBe('files');
    expect((await send('get')).body.attachmentEmbedMode).toBe('files');
  });
});
