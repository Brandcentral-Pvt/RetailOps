const isBlank = value => value === null || value === undefined || value === '';

const moneyFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 1234.5 -> "₹1,234.50"; other currencies are shown with their code. */
export function formatMoney(value, currency = 'INR') {
  if (isBlank(value) || Number.isNaN(Number(value))) return '-';
  const amount = moneyFormat.format(Number(value));
  return !currency || currency === 'INR' ? `₹${amount}` : `${currency} ${amount}`;
}

export function formatPercent(value) {
  if (isBlank(value) || Number.isNaN(Number(value))) return '-';
  return `${Number(value).toFixed(2)}%`;
}

export function formatSignedMoney(value, currency) {
  if (isBlank(value) || Number.isNaN(Number(value))) return '-';
  const number = Number(value);
  return `${number > 0 ? '+' : number < 0 ? '-' : ''}${formatMoney(Math.abs(number), currency)}`;
}

/** Calendar date without time-zone shifting (API dates are date-only or UTC midnight). */
export function formatDate(value) {
  if (isBlank(value)) return '-';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : String(value);
}

export function formatDateTime(value) {
  if (isBlank(value)) return '-';
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value));
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}` : String(value);
}

export const textOrDash = value => (isBlank(value) ? '-' : value);
