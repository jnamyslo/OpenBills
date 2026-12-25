/**
 * Migration: Zweckadressen pro Kunde (Rechnung, Lieferschein, Mahnung) und Option
 * "Anhänge in E-Rechnung einbetten".
 * Siehe docs/superpowers/specs/2026-12-25-customer-mail-routing-design.md.
 * Idempotent (IF NOT EXISTS), da ein Restore alter Backups den migrations-Stand zurücksetzen kann.
 */

export const name = '017_customer_mail_routing';

export async function up(client) {
  await client.query(`
    ALTER TABLE customer_emails
      ADD COLUMN IF NOT EXISTS purpose VARCHAR(20) NOT NULL DEFAULT 'general'
      CHECK (purpose IN ('general', 'invoice', 'delivery_note', 'reminder'))
  `);
  await client.query('ALTER TABLE customers ADD COLUMN IF NOT EXISTS embed_attachments BOOLEAN NOT NULL DEFAULT false');
}

export async function down(client) {
  await client.query('ALTER TABLE customers DROP COLUMN IF EXISTS embed_attachments');
  await client.query('ALTER TABLE customer_emails DROP COLUMN IF EXISTS purpose');
}
