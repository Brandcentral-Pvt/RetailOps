'use strict';

/** Errors the Sale Cost Margin API reports to the client with their own status. */
class SaleCostError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'SaleCostError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const badRequest = (message, code = 'bad_request', details) => new SaleCostError(400, code, message, details);
const forbidden = (message, code = 'forbidden') => new SaleCostError(403, code, message);
const notFound = (message, code = 'not_found') => new SaleCostError(404, code, message);
const conflict = (message, code = 'conflict') => new SaleCostError(409, code, message);

/** LIKE pattern for a "contains" search with the user's wildcards escaped (use with ESCAPE '\'). */
const containsPattern = value => `%${String(value).replace(/[\\%_[]/g, ch => `\\${ch}`)}%`;

/** Normalise paging input. */
function paging({ page, limit } = {}, { defaultLimit = 50, maxLimit = 500 } = {}) {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeLimit = Math.min(maxLimit, Math.max(1, Number.parseInt(limit, 10) || defaultLimit));
  return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

const pageInfo = ({ page, limit }, total) => ({ page, limit, total, totalPages: Math.ceil(total / limit) });

/** ORDER BY fragment from a whitelist of { apiField: 'sql expression' }. */
function orderBy(sortBy, sortOrder, allowed, fallback) {
  const column = allowed[sortBy] || allowed[fallback];
  const direction = String(sortOrder || '').toLowerCase().startsWith('asc') ? 'ASC' : 'DESC';
  return `${column} ${direction}`;
}

const isUniqueViolation = error => error && (error.number === 2627 || error.number === 2601);

module.exports = {
  SaleCostError, badRequest, forbidden, notFound, conflict,
  containsPattern, paging, pageInfo, orderBy, isUniqueViolation,
};
