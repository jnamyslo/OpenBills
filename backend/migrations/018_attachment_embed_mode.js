/**
 * Migration: Firmeneinstellung, wie Anhänge in die E-Rechnung eingebettet werden
 * ('pages' = als Seiten anfügen, 'files' = PDF/A-3-Dateianhänge).
 * Idempotent (IF NOT EXISTS), da ein Restore alter Backups den migrations-Stand zurücksetzen kann.
 */

export const name = '018_attachment_embed_mode';

export async function up(client) {
  await client.query(`
    ALTER TABLE company
      ADD COLUMN IF NOT EXISTS attachment_embed_mode VARCHAR(10) NOT NULL DEFAULT 'pages'
      CHECK (attachment_embed_mode IN ('pages', 'files'))
  `);
}

export async function down(client) {
  await client.query('ALTER TABLE company DROP COLUMN IF EXISTS attachment_embed_mode');
}
