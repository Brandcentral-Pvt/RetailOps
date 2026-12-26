const { sql, getPool, generateId } = require('../database/db');
const path = require('path');
const fs = require('fs');

const UPLOADS_ROOT = path.resolve(__dirname, '..', 'uploads');
const FILES_ROOT = path.resolve(UPLOADS_ROOT, 'files');

const fmtSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

function isInsideDir(candidate, root) {
  const resolved = path.resolve(candidate);
  return resolved.startsWith(root + path.sep);
}

function presentFile(f) {
  const size = Number(f.FileSize) || 0;
  return {
    id: f.Id,
    _id: f.Id,
    owner: f.UploadedBy,
    originalName: f.OriginalName || f.FileName || '',
    storedName: f.FileName,
    mimeType: f.MimeType,
    size,
    sizeLabel: fmtSize(size),
    folder: f.Folder || '',
    starred: Boolean(f.Starred),
    trashed: Boolean(f.Trashed),
    createdAt: f.CreatedAt,
    trashedAt: f.TrashedAt || null,
    url: `/api/files/${encodeURIComponent(f.Id)}/download`,
  };
}

exports.uploadFiles = async (req, res) => {
  const uploaded = Array.isArray(req.files) ? req.files : [];
  try {
    if (uploaded.length === 0) {
      return res.status(400).json({ success: false, message: 'No files uploaded' });
    }
    const folder = (req.body.folder || '').trim();
    const userId = req.user.Id || req.user._id;
    const pool = await getPool();
    const savedFiles = [];

    for (const f of uploaded) {
      const fileId = generateId();
      const relativePath = path.posix.join('uploads', 'files', String(userId), f.filename);

      await pool.request()
        .input('Id', sql.VarChar, fileId)
        .input('FileName', sql.NVarChar, f.filename)
        .input('OriginalName', sql.NVarChar, f.originalname)
        .input('FilePath', sql.NVarChar, relativePath)
        .input('FileSize', sql.BigInt, f.size)
        .input('MimeType', sql.NVarChar, f.mimetype)
        .input('UploadedBy', sql.VarChar, userId)
        .input('Folder', sql.NVarChar, folder || null)
        .input('Starred', sql.Bit, 0)
        .input('Trashed', sql.Bit, 0)
        .input('StorageProvider', sql.NVarChar, 'local')
        .query(`
          INSERT INTO Files (Id, FileName, OriginalName, FilePath, FileSize, MimeType, UploadedBy, Folder, Starred, Trashed, StorageProvider, CreatedAt)
          VALUES (@Id, @FileName, @OriginalName, @FilePath, @FileSize, @MimeType, @UploadedBy, @Folder, @Starred, @Trashed, @StorageProvider, dbo.GetEnvDate())
        `);

      savedFiles.push(presentFile({
        Id: fileId,
        FileName: f.filename,
        OriginalName: f.originalname,
        MimeType: f.mimetype,
        FileSize: f.size,
        UploadedBy: userId,
        Folder: folder,
        Starred: 0,
        Trashed: 0,
        CreatedAt: new Date(),
      }));
    }

    res.status(201).json({ success: true, files: savedFiles });
  } catch (error) {
    // Clean up any disk files if DB insertion fails.
    for (const f of uploaded) {
      if (f.path) fs.promises.unlink(f.path).catch(() => {});
    }
    console.error('uploadFiles error:', error.message);
    res.status(500).json({ success: false, message: 'Upload failed' });
  }
};

exports.listFiles = async (req, res) => {
  try {
    const userId = req.user.Id || req.user._id;
    const { folder = '', starred, trashed = 'false' } = req.query;
    const pool = await getPool();

    let whereClause = 'WHERE UploadedBy = @userId AND Trashed = @trashed';
    const request = pool.request()
      .input('userId', sql.VarChar, userId)
      .input('trashed', sql.Bit, trashed === 'true' ? 1 : 0);

    if (folder) {
      whereClause += ' AND Folder = @folder';
      request.input('folder', sql.NVarChar, folder);
    }
    if (starred === 'true') {
      whereClause += ' AND Starred = 1';
    }

    const filesResult = await request.query(`
      SELECT Id, FileName, OriginalName, MimeType, FileSize, UploadedBy, Folder, Starred, Trashed, CreatedAt, TrashedAt
      FROM Files ${whereClause}
      ORDER BY CreatedAt DESC
    `);

    const usageResult = await pool.request()
      .input('userId', sql.VarChar, userId)
      .input('trashed', sql.Bit, 0)
      .query(`
        SELECT SUM(CAST(FileSize AS BIGINT)) AS usedBytes FROM Files
        WHERE UploadedBy = @userId AND Trashed = @trashed
      `);
    const usedBytes = Number(usageResult.recordset[0]?.usedBytes) || 0;
    const limitBytes = 5 * 1024 * 1024 * 1024;

    res.json({
      success: true,
      files: filesResult.recordset.map(presentFile),
      storage: {
        usedBytes,
        usedLabel: fmtSize(usedBytes),
        limitBytes,
        limitLabel: '5 GB',
        percent: Math.round((usedBytes / limitBytes) * 100),
      },
    });
  } catch (error) {
    console.error('listFiles error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to load files' });
  }
};

exports.downloadFile = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.Id || req.user._id;
    const pool = await getPool();

    const fileResult = await pool.request()
      .input('id', sql.VarChar, id)
      .input('userId', sql.VarChar, userId)
      .query('SELECT Id, OriginalName, FilePath, MimeType FROM Files WHERE Id = @id AND UploadedBy = @userId');

    if (fileResult.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    const file = fileResult.recordset[0];
    const normalizedRel = String(file.FilePath || '').replace(/\\/g, '/');
    const diskPath = path.resolve(__dirname, '..', normalizedRel);
    if (!isInsideDir(diskPath, FILES_ROOT)) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    try {
      await fs.promises.access(diskPath, fs.constants.R_OK);
    } catch {
      return res.status(404).json({ success: false, message: 'File missing on disk' });
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.download(diskPath, file.OriginalName || 'download');
  } catch (error) {
    console.error('downloadFile error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to download file' });
  }
};

exports.toggleStar = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.Id || req.user._id;
    const pool = await getPool();

    const result = await pool.request()
      .input('id', sql.VarChar, id)
      .input('userId', sql.VarChar, userId)
      .query(`
        UPDATE Files SET Starred = ~Starred WHERE Id = @id AND UploadedBy = @userId;
        SELECT Starred FROM Files WHERE Id = @id AND UploadedBy = @userId;
      `);

    if (result.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    res.json({ success: true, starred: Boolean(result.recordset[0].Starred) });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to update file' });
  }
};

exports.trashFile = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.Id || req.user._id;
    const pool = await getPool();

    const result = await pool.request()
      .input('id', sql.VarChar, id)
      .input('userId', sql.VarChar, userId)
      .query(`
        UPDATE Files
        SET Trashed = ~Trashed,
            TrashedAt = CASE WHEN Trashed = 1 THEN NULL ELSE dbo.GetEnvDate() END
        WHERE Id = @id AND UploadedBy = @userId;
        SELECT Trashed FROM Files WHERE Id = @id AND UploadedBy = @userId;
      `);

    if (result.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    res.json({ success: true, trashed: Boolean(result.recordset[0].Trashed) });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to update file' });
  }
};

exports.deleteFile = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.Id || req.user._id;
    const pool = await getPool();

    const fileResult = await pool.request()
      .input('id', sql.VarChar, id)
      .input('userId', sql.VarChar, userId)
      .query('SELECT Id, FilePath FROM Files WHERE Id = @id AND UploadedBy = @userId');

    if (fileResult.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    const file = fileResult.recordset[0];
    const normalizedRel = String(file.FilePath || '').replace(/\\/g, '/');
    const diskPath = path.resolve(__dirname, '..', normalizedRel);
    if (isInsideDir(diskPath, FILES_ROOT)) {
      await fs.promises.unlink(diskPath).catch(() => {});
    }

    await pool.request()
      .input('id', sql.VarChar, id)
      .input('userId', sql.VarChar, userId)
      .query('DELETE FROM Files WHERE Id = @id AND UploadedBy = @userId');

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to delete file' });
  }
};

exports.renameFile = async (req, res) => {
  try {
    const { id } = req.params;
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ success: false, message: 'Name required' });

    const userId = req.user.Id || req.user._id;
    const pool = await getPool();

    const result = await pool.request()
      .input('id', sql.VarChar, id)
      .input('userId', sql.VarChar, userId)
      .input('name', sql.NVarChar, name)
      .query(`
        UPDATE Files
        SET OriginalName = @name
        WHERE Id = @id AND UploadedBy = @userId;
        SELECT Id, FileName, OriginalName, MimeType, FileSize, UploadedBy, Folder, Starred, Trashed, CreatedAt, TrashedAt
        FROM Files WHERE Id = @id AND UploadedBy = @userId;
      `);

    if (result.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    res.json({ success: true, file: presentFile(result.recordset[0]) });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to rename file' });
  }
};

exports.listAsinFolders = async (req, res) => {
  try {
    const baseDir = path.join(UPLOADS_ROOT, 'asin_images');
    try {
      await fs.promises.access(baseDir);
    } catch {
      return res.json({ success: true, folders: [] });
    }

    const items = await fs.promises.readdir(baseDir, { withFileTypes: true });
    const folders = [];
    for (const item of items) {
      if (!item.isDirectory()) continue;
      const folderPath = path.join(baseDir, item.name);
      const files = (await fs.promises.readdir(folderPath)).filter(f => !f.startsWith('.'));
      folders.push({
        id: item.name,
        name: item.name,
        originalName: item.name,
        type: 'folder',
        count: files.length,
        thumbnail: files.length > 0 ? `/uploads/asin_images/${encodeURIComponent(item.name)}/${encodeURIComponent(files[0])}` : null,
      });
    }

    res.json({ success: true, folders });
  } catch (error) {
    console.error('listAsinFolders error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to list ASIN folders' });
  }
};

const ASIN_REGEX = /^[A-Z0-9]{10}$/;

exports.getAsinFiles = async (req, res) => {
  try {
    const { asin } = req.params;
    if (!ASIN_REGEX.test(asin)) {
      return res.status(400).json({ success: false, message: 'Invalid ASIN format' });
    }
    const asinImagesRoot = path.resolve(UPLOADS_ROOT, 'asin_images');
    const baseDir = path.resolve(asinImagesRoot, asin);
    if (!isInsideDir(baseDir, asinImagesRoot)) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    let entries;
    try {
      entries = (await fs.promises.readdir(baseDir)).filter(f => !f.startsWith('.'));
    } catch {
      return res.status(404).json({ success: false, message: 'ASIN folder not found' });
    }

    const files = [];
    for (const f of entries) {
      const stats = await fs.promises.stat(path.join(baseDir, f));
      files.push({
        id: `${asin}_${f}`,
        _id: `${asin}_${f}`,
        originalName: f,
        size: stats.size,
        sizeLabel: fmtSize(stats.size),
        mimeType: 'image/png',
        url: `/uploads/asin_images/${encodeURIComponent(asin)}/${encodeURIComponent(f)}`,
        createdAt: stats.birthtime,
        type: 'image',
      });
    }

    res.json({ success: true, files });
  } catch (error) {
    console.error('getAsinFiles error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to load ASIN files' });
  }
};
