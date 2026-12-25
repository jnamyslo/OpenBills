import express from 'express';
import { query } from '../database.js';
import logger from '../utils/logger.js';
import { validateSchema, schemas } from '../utils/validation.js';
import { requireFeature, sendPlanError } from '../utils/plan.js';
import { assertCustomerSlotAvailable } from '../services/quotaService.js';
import { audit } from '../auth/audit.js';
import { customerArchivedError, sendCustomerArchivedError } from '../utils/customerArchive.js';

const router = express.Router();

const EMAIL_PURPOSES = ['general', 'invoice', 'delivery_note', 'reminder'];

// Kundenspezifische Stundensätze/Materialien nur ab Professional; Bestandsdaten bleiben lesbar
router.use(['/:id/hourly-rates', '/:id/materials'], requireFeature('customerPricing', { allowRead: true }));

// Get all customers
router.get('/', async (req, res) => {
  try {
    // Use a single query with LEFT JOINs to get all data at once
    const result = await query(`
      SELECT 
        c.id,
        c.customer_number,
        c.name,
        c.email,
        c.address,
        c.address_supplement,
        c.city,
        c.postal_code,
        c.country,
        c.tax_id,
        c.phone,
        c.created_at,
        c.archived_at,
        c.embed_attachments,
        -- Additional emails (JSON aggregation)
        COALESCE(
          JSON_AGG(
            CASE 
              WHEN ce.id IS NOT NULL THEN 
                JSON_BUILD_OBJECT(
                  'id', ce.id,
                  'email', ce.email,
                  'label', ce.label,
                  'purpose', ce.purpose,
                  'isActive', ce.is_active
                )
              ELSE NULL
            END
          ) FILTER (WHERE ce.id IS NOT NULL), 
          '[]'::json
        ) as additional_emails,
        -- Hourly rates (JSON aggregation)
        COALESCE(
          JSON_AGG(
            CASE 
              WHEN chr.id IS NOT NULL THEN 
                JSON_BUILD_OBJECT(
                  'id', chr.id,
                  'name', chr.name,
                  'description', chr.description,
                  'rate', chr.rate,
                  'taxRate', COALESCE(chr.tax_rate, 0),
                  'isDefault', chr.is_default,
                  'createdAt', chr.created_at,
                  'updatedAt', chr.updated_at
                )
              ELSE NULL
            END
          ) FILTER (WHERE chr.id IS NOT NULL), 
          '[]'::json
        ) as hourly_rates,
        -- Materials (JSON aggregation)
        COALESCE(
          JSON_AGG(
            CASE 
              WHEN cm.id IS NOT NULL THEN 
                JSON_BUILD_OBJECT(
                  'id', cm.id,
                  'name', cm.name,
                  'description', cm.description,
                  'unitPrice', cm.unit_price,
                  'unit', cm.unit,
                  'taxRate', COALESCE(cm.tax_rate, 0),
                  'isDefault', cm.is_default,
                  'createdAt', cm.created_at,
                  'updatedAt', cm.updated_at
                )
              ELSE NULL
            END
          ) FILTER (WHERE cm.id IS NOT NULL), 
          '[]'::json
        ) as materials
      FROM customers c
      LEFT JOIN customer_emails ce ON c.id = ce.customer_id AND ce.is_active = true
      LEFT JOIN customer_specific_hourly_rates chr ON c.id = chr.customer_id
      LEFT JOIN customer_specific_materials cm ON c.id = cm.customer_id
      GROUP BY 
        c.id, c.customer_number, c.name, c.email, c.address, c.address_supplement, c.city, 
        c.postal_code, c.country, c.tax_id, c.phone, c.created_at, c.archived_at, c.embed_attachments
      ORDER BY c.created_at DESC
    `);
    
    const customers = result.rows.map(row => ({
      id: row.id,
      customerNumber: row.customer_number,
      name: row.name,
      email: row.email,
      address: row.address,
      addressSupplement: row.address_supplement,
      city: row.city,
      postalCode: row.postal_code,
      country: row.country,
      taxId: row.tax_id,
      phone: row.phone,
      additionalEmails: row.additional_emails || [],
      hourlyRates: (row.hourly_rates || []).map(rate => ({
        ...rate,
        rate: parseFloat(rate.rate),
        taxRate: parseFloat(rate.taxRate)
      })),
      materials: (row.materials || []).map(material => ({
        ...material,
        unitPrice: parseFloat(material.unitPrice),
        taxRate: parseFloat(material.taxRate)
      })),
      createdAt: row.created_at,
      archivedAt: row.archived_at,
      embedAttachments: row.embed_attachments
    }));
    res.json(customers);
  } catch (error) {
    logger.error('Failed to fetch customers', {
      error: error.message,
      stack: error.stack,
      method: 'GET',
      endpoint: '/customers'
    });
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

// Get customer by ID
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    
    // Use a single query with LEFT JOINs to get all data at once
    const result = await query(`
      SELECT 
        c.id,
        c.customer_number,
        c.name,
        c.email,
        c.address,
        c.address_supplement,
        c.city,
        c.postal_code,
        c.country,
        c.tax_id,
        c.phone,
        c.created_at,
        c.archived_at,
        c.embed_attachments,
        -- Additional emails (JSON aggregation)
        COALESCE(
          JSON_AGG(
            CASE 
              WHEN ce.id IS NOT NULL THEN 
                JSON_BUILD_OBJECT(
                  'id', ce.id,
                  'email', ce.email,
                  'label', ce.label,
                  'purpose', ce.purpose,
                  'isActive', ce.is_active
                )
              ELSE NULL
            END
          ) FILTER (WHERE ce.id IS NOT NULL), 
          '[]'::json
        ) as additional_emails,
        -- Hourly rates (JSON aggregation with ordering)
        COALESCE(
          JSON_AGG(
            CASE 
              WHEN chr.id IS NOT NULL THEN 
                JSON_BUILD_OBJECT(
                  'id', chr.id,
                  'name', chr.name,
                  'description', chr.description,
                  'rate', chr.rate,
                  'taxRate', COALESCE(chr.tax_rate, 0),
                  'isDefault', chr.is_default,
                  'createdAt', chr.created_at,
                  'updatedAt', chr.updated_at,
                  'sortOrder', CASE WHEN chr.is_default THEN 0 ELSE 1 END || chr.name
                )
              ELSE NULL
            END
          ) FILTER (WHERE chr.id IS NOT NULL), 
          '[]'::json
        ) as hourly_rates,
        -- Materials (JSON aggregation with ordering)
        COALESCE(
          JSON_AGG(
            CASE 
              WHEN cm.id IS NOT NULL THEN 
                JSON_BUILD_OBJECT(
                  'id', cm.id,
                  'name', cm.name,
                  'description', cm.description,
                  'unitPrice', cm.unit_price,
                  'unit', cm.unit,
                  'taxRate', COALESCE(cm.tax_rate, 0),
                  'isDefault', cm.is_default,
                  'createdAt', cm.created_at,
                  'updatedAt', cm.updated_at,
                  'sortOrder', CASE WHEN cm.is_default THEN 0 ELSE 1 END || cm.name
                )
              ELSE NULL
            END
          ) FILTER (WHERE cm.id IS NOT NULL), 
          '[]'::json
        ) as materials
      FROM customers c
      LEFT JOIN customer_emails ce ON c.id = ce.customer_id AND ce.is_active = true
      LEFT JOIN customer_specific_hourly_rates chr ON c.id = chr.customer_id
      LEFT JOIN customer_specific_materials cm ON c.id = cm.customer_id
      WHERE c.id = $1
      GROUP BY 
        c.id, c.customer_number, c.name, c.email, c.address, c.address_supplement, c.city, 
        c.postal_code, c.country, c.tax_id, c.phone, c.created_at, c.archived_at, c.embed_attachments
    `, [id]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const row = result.rows[0];
    const customer = {
      id: row.id,
      customerNumber: row.customer_number,
      name: row.name,
      email: row.email,
      address: row.address,
      addressSupplement: row.address_supplement,
      city: row.city,
      postalCode: row.postal_code,
      country: row.country,
      taxId: row.tax_id,
      phone: row.phone,
      additionalEmails: row.additional_emails || [],
      hourlyRates: (row.hourly_rates || [])
        .map(rate => ({
          id: rate.id,
          name: rate.name,
          description: rate.description,
          rate: parseFloat(rate.rate),
          taxRate: parseFloat(rate.taxRate),
          isDefault: rate.isDefault,
          createdAt: rate.createdAt,
          updatedAt: rate.updatedAt
        }))
        .sort((a, b) => {
          // Sort by isDefault first (true first), then by name
          if (a.isDefault !== b.isDefault) {
            return b.isDefault - a.isDefault;
          }
          return a.name.localeCompare(b.name);
        }),
      materials: (row.materials || [])
        .map(material => ({
          id: material.id,
          name: material.name,
          description: material.description,
          unitPrice: parseFloat(material.unitPrice),
          unit: material.unit,
          taxRate: parseFloat(material.taxRate),
          isDefault: material.isDefault,
          createdAt: material.createdAt,
          updatedAt: material.updatedAt
        }))
        .sort((a, b) => {
          // Sort by isDefault first (true first), then by name
          if (a.isDefault !== b.isDefault) {
            return b.isDefault - a.isDefault;
          }
          return a.name.localeCompare(b.name);
        }),
      createdAt: row.created_at,
      archivedAt: row.archived_at,
      embedAttachments: row.embed_attachments
    };
    
    res.json(customer);
  } catch (error) {
    logger.error('Failed to fetch customer', {
      error: error.message,
      stack: error.stack,
      customerId: req.params.id,
      method: 'GET',
      endpoint: '/customers/:id'
    });
    res.status(500).json({ error: 'Failed to fetch customer' });
  }
});

// Create new customer
router.post('/', async (req, res) => {
  try {
    const { name, email, address, addressSupplement, city, postalCode, country, taxId, phone, embedAttachments } = req.body;

    const validation = validateSchema(req.body, schemas.customer);
    if (!validation.valid) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }

    await assertCustomerSlotAvailable();

    const maxAttempts = 5;
    let lastError;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // Generate customer number - find highest existing number and increment.
      // Always format as 4-digit number with leading zeros (e.g., 0001, 0002, etc.).
      // Only consider purely numeric customer_number values - legacy/imported data may
      // contain non-numeric values, which would otherwise make CAST(...AS INTEGER) throw
      // for the whole query and block customer creation entirely.
      const maxNumberResult = await query(`
        SELECT customer_number FROM customers
        WHERE customer_number ~ '^[0-9]+$'
        ORDER BY CAST(customer_number AS INTEGER) DESC LIMIT 1
      `);
      let customerNumber;
      if (maxNumberResult.rows.length === 0) {
        // No customers exist, start with 0001
        customerNumber = '0001';
      } else {
        const lastNumber = parseInt(maxNumberResult.rows[0].customer_number);
        if (isNaN(lastNumber)) {
          // Fallback if parsing fails
          customerNumber = '0001';
        } else {
          customerNumber = String(lastNumber + 1).padStart(4, '0');
        }
      }

      try {
        const result = await query(`
          INSERT INTO customers (customer_number, name, email, address, address_supplement, city, postal_code, country, tax_id, phone, embed_attachments)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11, false))
          RETURNING *
        `, [customerNumber, name, email || null, address, addressSupplement || null, city, postalCode, country, taxId, phone, typeof embedAttachments === 'boolean' ? embedAttachments : null]);

        const row = result.rows[0];
        const customer = {
          id: row.id,
          customerNumber: row.customer_number,
          name: row.name,
          email: row.email,
          address: row.address,
          addressSupplement: row.address_supplement,
          city: row.city,
          postalCode: row.postal_code,
          country: row.country,
          taxId: row.tax_id,
          phone: row.phone,
          createdAt: row.created_at,
          embedAttachments: row.embed_attachments
        };

        return res.status(201).json(customer);
      } catch (error) {
        // Concurrent requests can generate the same customer_number; retry with a fresh one.
        if (error.code === '23505' && attempt < maxAttempts - 1) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }

    throw lastError;
  } catch (error) {
    if (sendPlanError(res, error)) return;
    logger.error('Failed to create customer', {
      error: error.message,
      stack: error.stack,
      customerData: { name: req.body.name, email: req.body.email },
      method: 'POST',
      endpoint: '/customers'
    });
    res.status(500).json({ error: 'Failed to create customer' });
  }
});

// Update customer
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, address, addressSupplement, city, postalCode, country, taxId, phone, embedAttachments } = req.body;

    // Archivierte Kunden: Stammdaten bleiben unverändert (nachträglich erzeugte Fassungen = Original)
    const result = await query(`
      UPDATE customers 
      SET name = $1, email = $2, address = $3, address_supplement = $4, city = $5, postal_code = $6, 
          country = $7, tax_id = $8, phone = $9, embed_attachments = COALESCE($11, embed_attachments)
      WHERE id = $10 AND archived_at IS NULL
      RETURNING *
    `, [name, email || null, address, addressSupplement || null, city, postalCode, country, taxId, phone, id, typeof embedAttachments === 'boolean' ? embedAttachments : null]);

    if (result.rows.length === 0) {
      const exists = await query('SELECT 1 FROM customers WHERE id = $1', [id]);
      if (exists.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
      sendCustomerArchivedError(res, customerArchivedError());
      return;
    }

    const row = result.rows[0];
    const customer = {
      id: row.id,
      customerNumber: row.customer_number,
      name: row.name,
      email: row.email,
      address: row.address,
      addressSupplement: row.address_supplement,
      city: row.city,
      postalCode: row.postal_code,
      country: row.country,
      taxId: row.tax_id,
      phone: row.phone,
      createdAt: row.created_at,
      embedAttachments: row.embed_attachments
    };

    res.json(customer);
  } catch (error) {
    logger.error('Failed to update customer', {
      error: error.message,
      stack: error.stack,
      customerId: req.params.id,
      customerData: { name: req.body.name, email: req.body.email },
      method: 'PUT',
      endpoint: '/customers/:id'
    });
    res.status(500).json({ error: 'Failed to update customer' });
  }
});

// Delete customer
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    // Freigegebene/stornierte Rechnungen unterliegen der Aufbewahrungspflicht und dürfen
    // nicht per ON DELETE CASCADE mit dem Kunden verschwinden (Sperre, siehe utils/invoiceLock.js).
    const result = await query(
      `DELETE FROM customers c WHERE c.id = $1
         AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id AND i.status <> 'draft')
       RETURNING id`,
      [id]
    );

    if (result.rows.length === 0) {
      const exists = await query('SELECT 1 FROM customers WHERE id = $1', [id]);
      if (exists.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
      return res.status(409).json({
        code: 'CUSTOMER_HAS_INVOICES',
        error: 'Der Kunde hat freigegebene Rechnungen. Diese müssen aufbewahrt werden, daher kann der Kunde nicht gelöscht werden.',
      });
    }

    res.json({ message: 'Customer deleted successfully' });
  } catch (error) {
    logger.error('Failed to delete customer', {
      error: error.message,
      stack: error.stack,
      customerId: req.params.id,
      method: 'DELETE',
      endpoint: '/customers/:id'
    });
    res.status(500).json({ error: 'Failed to delete customer' });
  }
});

// Archivieren statt löschen (Kunden mit aufbewahrungspflichtigen Rechnungen); idempotent
async function setArchived(req, res, archived) {
  try {
    const { id } = req.params;
    const result = await query(
      `UPDATE customers SET archived_at = ${archived ? 'COALESCE(archived_at, now())' : 'NULL'}
       WHERE id = $1 RETURNING id, archived_at`,
      [id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    await audit(req, { action: archived ? 'customer.archived' : 'customer.unarchived', entityType: 'customer', entityId: id });
    res.json({ id, archivedAt: result.rows[0].archived_at });
  } catch (error) {
    logger.error(`Failed to ${archived ? 'archive' : 'unarchive'} customer`, { error: error.message, customerId: req.params.id });
    res.status(500).json({ error: archived ? 'Kunde konnte nicht archiviert werden' : 'Kunde konnte nicht wiederhergestellt werden' });
  }
}

router.post('/:id/archive', (req, res) => setArchived(req, res, true));
router.post('/:id/unarchive', (req, res) => setArchived(req, res, false));

// Add additional email to customer
router.post('/:id/emails', async (req, res) => {
  try {
    const { id } = req.params;
    const { email, label, purpose } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }
    if (purpose !== undefined && purpose !== null && !EMAIL_PURPOSES.includes(purpose)) {
      return res.status(400).json({ error: 'Invalid purpose' });
    }

    // Check if customer exists
    const customerResult = await query('SELECT id FROM customers WHERE id = $1', [id]);
    if (customerResult.rows.length === 0) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Check if email already exists for this customer
    const existingEmailResult = await query(
      'SELECT id FROM customer_emails WHERE customer_id = $1 AND email = $2',
      [id, email]
    );
    
    if (existingEmailResult.rows.length > 0) {
      return res.status(400).json({ error: 'Email address already exists for this customer' });
    }

    const result = await query(`
      INSERT INTO customer_emails (customer_id, email, label, purpose, is_active)
      VALUES ($1, $2, $3, $4, true)
      RETURNING id, email, label, purpose, is_active
    `, [id, email, label || null, purpose || 'general']);

    const newEmail = {
      id: result.rows[0].id,
      email: result.rows[0].email,
      label: result.rows[0].label,
      purpose: result.rows[0].purpose,
      isActive: result.rows[0].is_active
    };

    res.status(201).json(newEmail);
  } catch (error) {
    logger.error('Error adding customer email:', error);
    res.status(500).json({ error: 'Failed to add customer email' });
  }
});

// Update additional email
router.put('/:customerId/emails/:emailId', async (req, res) => {
  try {
    const { customerId, emailId } = req.params;
    const { email, label, purpose } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }
    if (purpose !== undefined && purpose !== null && !EMAIL_PURPOSES.includes(purpose)) {
      return res.status(400).json({ error: 'Invalid purpose' });
    }

    // Check if email belongs to customer
    const result = await query(`
      UPDATE customer_emails 
      SET email = $1, label = $2, purpose = COALESCE($5, purpose)
      WHERE id = $3 AND customer_id = $4
      RETURNING id, email, label, purpose, is_active
    `, [email, label || null, emailId, customerId, purpose || null]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Email not found' });
    }

    const updatedEmail = {
      id: result.rows[0].id,
      email: result.rows[0].email,
      label: result.rows[0].label,
      purpose: result.rows[0].purpose,
      isActive: result.rows[0].is_active
    };

    res.json(updatedEmail);
  } catch (error) {
    logger.error('Error updating customer email:', error);
    res.status(500).json({ error: 'Failed to update customer email' });
  }
});

// Delete additional email
router.delete('/:customerId/emails/:emailId', async (req, res) => {
  try {
    const { customerId, emailId } = req.params;

    const result = await query(
      'DELETE FROM customer_emails WHERE id = $1 AND customer_id = $2 RETURNING id',
      [emailId, customerId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Email not found' });
    }

    res.json({ message: 'Email deleted successfully' });
  } catch (error) {
    logger.error('Error deleting customer email:', error);
    res.status(500).json({ error: 'Failed to delete customer email' });
  }
});

// Get customer-specific hourly rates
router.get('/:id/hourly-rates', async (req, res) => {
  try {
    const { id } = req.params;

    // Check if customer exists
    const customerResult = await query('SELECT id FROM customers WHERE id = $1', [id]);
    if (customerResult.rows.length === 0) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const result = await query(`
      SELECT id, name, description, rate, tax_rate as "taxRate", is_default as "isDefault", created_at as "createdAt", updated_at as "updatedAt"
      FROM customer_specific_hourly_rates
      WHERE customer_id = $1
      ORDER BY is_default DESC, name ASC
    `, [id]);

    res.json(result.rows);
  } catch (error) {
    logger.error('Error fetching customer hourly rates:', error);
    res.status(500).json({ error: 'Failed to fetch customer hourly rates' });
  }
});

// Create customer-specific hourly rate
router.post('/:id/hourly-rates', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, rate, taxRate, isDefault } = req.body;

    if (!name || rate === undefined || rate === null) {
      return res.status(400).json({ error: 'Name and rate are required' });
    }

    // Check if customer exists
    const customerResult = await query('SELECT id FROM customers WHERE id = $1', [id]);
    if (customerResult.rows.length === 0) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // If this is set as default, unset other defaults for this customer
    if (isDefault) {
      await query('UPDATE customer_specific_hourly_rates SET is_default = FALSE WHERE customer_id = $1 AND is_default = TRUE', [id]);
    }

    const result = await query(`
      INSERT INTO customer_specific_hourly_rates (customer_id, name, description, rate, tax_rate, is_default)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, name, description, rate, tax_rate as "taxRate", is_default as "isDefault", created_at as "createdAt", updated_at as "updatedAt"
    `, [id, name, description || null, parseFloat(rate), taxRate !== undefined && taxRate !== null ? parseFloat(taxRate) : 19, isDefault || false]);

    res.status(201).json(result.rows[0]);
  } catch (error) {
    logger.error('Error creating customer hourly rate:', error);
    res.status(500).json({ error: 'Failed to create customer hourly rate' });
  }
});

// Update customer-specific hourly rate
router.put('/:customerId/hourly-rates/:rateId', async (req, res) => {
  try {
    const { customerId, rateId } = req.params;
    const { name, description, rate, taxRate, isDefault } = req.body;

    if (!name || rate === undefined || rate === null) {
      return res.status(400).json({ error: 'Name and rate are required' });
    }

    // If this is set as default, unset other defaults for this customer
    if (isDefault) {
      await query('UPDATE customer_specific_hourly_rates SET is_default = FALSE WHERE customer_id = $1 AND is_default = TRUE AND id != $2', [customerId, rateId]);
    }

    const result = await query(`
      UPDATE customer_specific_hourly_rates 
      SET name = $1, description = $2, rate = $3, tax_rate = $4, is_default = $5, updated_at = CURRENT_TIMESTAMP
      WHERE id = $6 AND customer_id = $7
      RETURNING id, name, description, rate, tax_rate as "taxRate", is_default as "isDefault", created_at as "createdAt", updated_at as "updatedAt"
    `, [name, description || null, parseFloat(rate), taxRate !== undefined && taxRate !== null ? parseFloat(taxRate) : 19, isDefault || false, rateId, customerId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Customer hourly rate not found' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    logger.error('Error updating customer hourly rate:', error);
    res.status(500).json({ error: 'Failed to update customer hourly rate' });
  }
});

// Delete customer-specific hourly rate
router.delete('/:customerId/hourly-rates/:rateId', async (req, res) => {
  try {
    const { customerId, rateId } = req.params;

    const result = await query(
      'DELETE FROM customer_specific_hourly_rates WHERE id = $1 AND customer_id = $2 RETURNING id',
      [rateId, customerId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Customer hourly rate not found' });
    }

    res.json({ message: 'Customer hourly rate deleted successfully' });
  } catch (error) {
    logger.error('Error deleting customer hourly rate:', error);
    res.status(500).json({ error: 'Failed to delete customer hourly rate' });
  }
});

// Get customer-specific materials
router.get('/:id/materials', async (req, res) => {
  try {
    const { id } = req.params;

    // Check if customer exists
    const customerResult = await query('SELECT id FROM customers WHERE id = $1', [id]);
    if (customerResult.rows.length === 0) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const result = await query(`
      SELECT id, name, description, unit_price as "unitPrice", unit, tax_rate as "taxRate", is_default as "isDefault", created_at as "createdAt", updated_at as "updatedAt"
      FROM customer_specific_materials
      WHERE customer_id = $1
      ORDER BY is_default DESC, name ASC
    `, [id]);

    res.json(result.rows);
  } catch (error) {
    logger.error('Error fetching customer materials:', error);
    res.status(500).json({ error: 'Failed to fetch customer materials' });
  }
});

// Create customer-specific material
router.post('/:id/materials', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, unitPrice, unit, taxRate, isDefault } = req.body;

    if (!name || unitPrice === undefined || unitPrice === null) {
      return res.status(400).json({ error: 'Name and unit price are required' });
    }

    // Check if customer exists
    const customerResult = await query('SELECT id FROM customers WHERE id = $1', [id]);
    if (customerResult.rows.length === 0) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // If this is set as default, unset other defaults for this customer
    if (isDefault) {
      await query('UPDATE customer_specific_materials SET is_default = FALSE WHERE customer_id = $1 AND is_default = TRUE', [id]);
    }

    const result = await query(`
      INSERT INTO customer_specific_materials (customer_id, name, description, unit_price, unit, tax_rate, is_default)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, name, description, unit_price as "unitPrice", unit, tax_rate as "taxRate", is_default as "isDefault", created_at as "createdAt", updated_at as "updatedAt"
    `, [id, name, description || null, parseFloat(unitPrice), unit || 'Stück', taxRate !== undefined && taxRate !== null ? parseFloat(taxRate) : 19, isDefault || false]);

    res.status(201).json(result.rows[0]);
  } catch (error) {
    logger.error('Error creating customer material:', error);
    res.status(500).json({ error: 'Failed to create customer material' });
  }
});

// Update customer-specific material
router.put('/:customerId/materials/:materialId', async (req, res) => {
  try {
    const { customerId, materialId } = req.params;
    const { name, description, unitPrice, unit, taxRate, isDefault } = req.body;

    if (!name || unitPrice === undefined || unitPrice === null) {
      return res.status(400).json({ error: 'Name and unit price are required' });
    }

    // If this is set as default, unset other defaults for this customer
    if (isDefault) {
      await query('UPDATE customer_specific_materials SET is_default = FALSE WHERE customer_id = $1 AND is_default = TRUE AND id != $2', [customerId, materialId]);
    }

    const result = await query(`
      UPDATE customer_specific_materials 
      SET name = $1, description = $2, unit_price = $3, unit = $4, tax_rate = $5, is_default = $6, updated_at = CURRENT_TIMESTAMP
      WHERE id = $7 AND customer_id = $8
      RETURNING id, name, description, unit_price as "unitPrice", unit, tax_rate as "taxRate", is_default as "isDefault", created_at as "createdAt", updated_at as "updatedAt"
    `, [name, description || null, parseFloat(unitPrice), unit || 'Stück', taxRate !== undefined && taxRate !== null ? parseFloat(taxRate) : 19, isDefault || false, materialId, customerId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Customer material not found' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    logger.error('Error updating customer material:', error);
    res.status(500).json({ error: 'Failed to update customer material' });
  }
});

// Delete customer-specific material
router.delete('/:customerId/materials/:materialId', async (req, res) => {
  try {
    const { customerId, materialId } = req.params;

    const result = await query(
      'DELETE FROM customer_specific_materials WHERE id = $1 AND customer_id = $2 RETURNING id',
      [materialId, customerId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Customer material not found' });
    }

    res.json({ message: 'Customer material deleted successfully' });
  } catch (error) {
    logger.error('Error deleting customer material:', error);
    res.status(500).json({ error: 'Failed to delete customer material' });
  }
});

export default router;
