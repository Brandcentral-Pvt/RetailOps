const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Seller SQL datetime fields contain the database business clock. Their JSON
// serializer can append Z without changing those recorded calendar fields.
// Preserve the fields for display instead of shifting them to the browser's
// timezone. This helper is deliberately not an instant/timezone converter.
export function recordedSellerTimestampParts(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?(?:Z|([+-])(\d{2}):(\d{2}))?$/);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , offsetHour, offsetMinute] = match;
  const [year, month, day, hour, minute, second] = [yearText, monthText, dayText, hourText, minuteText, secondText || '0'].map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > monthDays[month - 1] || hour > 23 || minute > 59 || second > 59) return null;
  if (offsetHour !== undefined && (Number(offsetHour) > 14 || Number(offsetMinute) > 59 || (Number(offsetHour) === 14 && Number(offsetMinute) !== 0))) return null;
  return { date: `${dayText} ${MONTHS[month - 1]} ${yearText}`, time: `${hourText}:${minuteText}` };
}

export function formatRecordedSellerTimestamp(value, fallback = 'Not recorded') {
  const parts = recordedSellerTimestampParts(value);
  return parts ? `${parts.date}, ${parts.time}` : fallback;
}
