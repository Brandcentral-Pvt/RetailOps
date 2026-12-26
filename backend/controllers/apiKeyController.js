const { sql, getPool, generateId } = require('../database/db');
const SystemLogService = require('../services/SystemLogService');

const SAFE_COLUMNS = `
  a.Id, a.Name, a.ServiceId, a.Category, a.Description,
  a.OwnerId, a.IsActive, a.CreatedAt, a.UpdatedAt,
  u.FirstName + ' ' + u.LastName AS CreatedByName
`;

function maskSecret(val) {
  if (!val) return '';
  if (val.length > 8) {
    return val.slice(0, 4) + '•'.repeat(Math.max(6, val.length - 8)) + val.slice(-4);
  }
  return '•'.repeat(val.length);
}

/**
 * Present an API key row WITHOUT ever exposing raw `Value`.
 * Includes camelCase fields expected by ApiKeysPage.jsx while masking secret value.
 */
function presentKey(row) {
  return {
    id: row.Id,
    _id: row.Id,
    name: row.Name,
    serviceId: row.ServiceId,
    category: row.Category,
    description: row.Description,
    isActive: Boolean(row.IsActive),
    value: maskSecret(row.Value),
    createdBy: row.OwnerId,
    createdByName: row.CreatedByName || null,
    createdAt: row.CreatedAt,
    updatedAt: row.UpdatedAt,
  };
}

/**
 * Get all API keys (masked values only — raw `Value` is never returned).
 */
exports.getKeys = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT ${SAFE_COLUMNS}, a.Value
      FROM ApiKeys a
      LEFT JOIN Users u ON a.OwnerId = u.Id
      ORDER BY a.CreatedAt DESC
    `);

    res.json({ success: true, data: result.recordset.map(presentKey) });
  } catch (error) {
    console.error('Get API Keys Error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

/**
 * Create a new API key
 */
exports.createKey = async (req, res) => {
  try {
    const { name, serviceId, value, category, description } = req.body || {};
    if (!String(name || '').trim() || !String(serviceId || '').trim() || !String(value || '').trim()) {
      return res.status(400).json({ success: false, message: 'Name, Service ID, and Key Value are required' });
    }
    const userId = req.user.Id || req.user._id;
    const pool = await getPool();
    const id = generateId();

    await pool.request()
      .input('Id', sql.VarChar, id)
      .input('Name', sql.NVarChar, String(name).trim())
      .input('ServiceId', sql.NVarChar, String(serviceId).trim())
      .input('Value', sql.NVarChar, String(value))
      .input('Category', sql.NVarChar, category || 'Other')
      .input('Description', sql.NVarChar, description || '')
      .input('OwnerId', sql.VarChar, userId)
      .input('IsActive', sql.Bit, 1)
      .query(`
        INSERT INTO ApiKeys (Id, Name, ServiceId, Value, Category, Description, OwnerId, IsActive, CreatedAt, UpdatedAt)
        VALUES (@Id, @Name, @ServiceId, @Value, @Category, @Description, @OwnerId, @IsActive, dbo.GetEnvDate(), dbo.GetEnvDate())
      `);

    const result = await pool.request()
      .input('id', sql.VarChar, id)
      .query(`
        SELECT ${SAFE_COLUMNS}, a.Value
        FROM ApiKeys a
        LEFT JOIN Users u ON a.OwnerId = u.Id
        WHERE a.Id = @id
      `);

    res.status(201).json({ success: true, data: presentKey(result.recordset[0]) });
  } catch (error) {
    if (error.message.includes('UNIQUE') || error.message.includes('duplicate')) {
      return res.status(400).json({ success: false, message: 'Service ID must be unique' });
    }
    console.error('Create API Key Error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

/**
 * Update an API key
 */
exports.updateKey = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, serviceId, value, category, description, isActive } = req.body || {};
    const pool = await getPool();

    const updates = [];
    const request = pool.request();
    let idx = 0;

    if (name !== undefined) {
      if (!String(name).trim()) return res.status(400).json({ success: false, message: 'Name cannot be empty' });
      updates.push(`Name = @p${idx++}`);
      request.input(`p${idx - 1}`, sql.NVarChar, String(name).trim());
    }
    if (serviceId !== undefined) {
      if (!String(serviceId).trim()) return res.status(400).json({ success: false, message: 'Service ID cannot be empty' });
      updates.push(`ServiceId = @p${idx++}`);
      request.input(`p${idx - 1}`, sql.NVarChar, String(serviceId).trim());
    }
    if (value !== undefined && String(value) !== '') {
      updates.push(`Value = @p${idx++}`);
      request.input(`p${idx - 1}`, sql.NVarChar, String(value));
    }
    if (category !== undefined) {
      updates.push(`Category = @p${idx++}`);
      request.input(`p${idx - 1}`, sql.NVarChar, category || 'Other');
    }
    if (description !== undefined) {
      updates.push(`Description = @p${idx++}`);
      request.input(`p${idx - 1}`, sql.NVarChar, description || '');
    }
    if (isActive !== undefined) {
      updates.push(`IsActive = @p${idx++}`);
      request.input(`p${idx - 1}`, sql.Bit, isActive ? 1 : 0);
    }

    if (updates.length === 0) {
      return res.status(400).json({ success: false, message: 'No updates provided' });
    }

    updates.push(`UpdatedAt = dbo.GetEnvDate()`);

    request.input('id', sql.VarChar, id);
    const result = await request.query(`
      UPDATE ApiKeys SET ${updates.join(', ')} WHERE Id = @id;
      SELECT ${SAFE_COLUMNS}, a.Value
      FROM ApiKeys a
      LEFT JOIN Users u ON a.OwnerId = u.Id
      WHERE a.Id = @id
    `);

    if (result.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Key not found' });
    }

    res.json({ success: true, data: presentKey(result.recordset[0]) });
  } catch (error) {
    if (error.message.includes('UNIQUE') || error.message.includes('duplicate')) {
      return res.status(400).json({ success: false, message: 'Service ID must be unique' });
    }
    console.error('Update API Key Error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

/**
 * Delete an API key
 */
exports.deleteKey = async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();

    const result = await pool.request()
      .input('id', sql.VarChar, id)
      .query('DELETE FROM ApiKeys WHERE Id = @id; SELECT @@ROWCOUNT as deleted');

    const records = result.recordsets && result.recordsets.length > 1
      ? result.recordsets[1]
      : result.recordset;

    if (!records || records[0]?.deleted === 0) {
      return res.status(404).json({ success: false, message: 'Key not found' });
    }

    res.json({ success: true, message: 'Key deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

/**
 * Reveal an API key value (explicitly audited, never logged with secret value).
 */
exports.revealKey = async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();

    const result = await pool.request()
      .input('id', sql.VarChar, id)
      .query('SELECT Id, Name, ServiceId, Value FROM ApiKeys WHERE Id = @id');

    if (result.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Key not found' });
    }

    const row = result.recordset[0];
    await SystemLogService.log({
      type: 'READ',
      entityType: 'SYSTEM',
      entityId: row.Id,
      entityTitle: 'API Key Revealed',
      user: req.user || req.userId || null,
      description: `Revealed API key "${row.Name}" (${row.ServiceId})`,
      metadata: {
        serviceId: row.ServiceId,
        ip: req.ip || req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress,
      },
    });

    res.json({ success: true, value: row.Value });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
};
