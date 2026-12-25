const path = require('node:path');
// Generated financial exports and user-uploaded files must be delivered only
// through authenticated endpoints, never the public static /uploads server
// (prevents unauthenticated access and same-origin stored XSS via .html/.svg).
function privateExportFiles(req, res, next) {
  let decoded;
  try { decoded = decodeURIComponent(req.path); }
  catch (_) { return res.sendStatus(400); }
  const normalized = path.posix.normalize('/' + decoded.replace(/\\/g, '/')).toLowerCase();
  if (
    normalized === '/exports' || normalized.startsWith('/exports/') ||
    normalized === '/files' || normalized.startsWith('/files/')
  ) {
    return res.sendStatus(404);
  }
  return next();
}
module.exports = privateExportFiles;
