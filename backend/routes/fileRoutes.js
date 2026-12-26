const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { authenticate, requirePermission } = require('../middleware/auth');
const fileController = require('../controllers/fileController');

// Allowlist safe document/media/archive extensions only.
// Explicitly excludes active/scriptable types (.html, .htm, .svg, .js, .xml, .exe, .sh, .ps1, etc.).
const ALLOWED_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt', '.ppt', '.pptx',
  '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.zip', '.json',
]);

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, '..', 'uploads', 'files', String(req.userId));
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const ext = path.extname(file.originalname || '').toLowerCase();
    cb(null, `${unique}${ALLOWED_EXTENSIONS.has(ext) ? ext : ''}`);
  },
});

const fileFilter = (_req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    const err = new Error(`File type "${ext || 'unknown'}" is not allowed.`);
    err.code = 'UNSUPPORTED_FILE_TYPE';
    return cb(err, false);
  }
  return cb(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 100 * 1024 * 1024, files: 20 },
});

const receiveFiles = (req, res, next) => {
  upload.array('files', 20)(req, res, err => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ success: false, message: 'File exceeds 100 MB limit.' });
      }
      const message = err.code === 'UNSUPPORTED_FILE_TYPE' ? err.message : 'Invalid file upload.';
      return res.status(400).json({ success: false, message });
    }
    return next();
  });
};

router.use(authenticate);
router.use(requirePermission('files_manage'));

router.post('/upload', receiveFiles, fileController.uploadFiles);
router.get('/', fileController.listFiles);
router.get('/asin-folders', fileController.listAsinFolders);
router.get('/asin-folders/:asin', fileController.getAsinFiles);
router.get('/:id/download', fileController.downloadFile);
router.patch('/:id/star', fileController.toggleStar);
router.patch('/:id/trash', fileController.trashFile);
router.patch('/:id/rename', fileController.renameFile);
router.delete('/:id', fileController.deleteFile);

module.exports = router;
