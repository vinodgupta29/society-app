function normalizeFlatNo(value) {
  return oneLine(value).toUpperCase();
}

/**
 * Reduce a flat number (or a search phrase) to letters and digits only so
 * "a101", "a-101", "a 101" and "A/101" all compare as "A101".
 */
function compactFlat(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function oneLine(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value) {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Accept common Indian mobile formats (+91 98220 12345, 098220-12345, etc.)
 * and return the canonical 10 digit number. Returns '' when nothing usable
 * remains.
 */
function normalizePhone(value) {
  const raw = oneLine(value);
  if (!raw) return '';

  let digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);

  return digits;
}

function formatPhone(value) {
  const digits = normalizePhone(value);
  if (!digits) return '';
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  return `+${digits}`;
}

function phoneHref(value) {
  const digits = normalizePhone(value);
  return digits ? `tel:+91${digits}` : '';
}

function whatsappHref(value) {
  const digits = normalizePhone(value);
  return digits ? `https://wa.me/91${digits}` : '';
}

function isValidMobile(value) {
  return /^[6-9]\d{9}$/.test(normalizePhone(value));
}

function anonymizeMobile(value) {
  const digits = normalizePhone(value);
  if (digits.length !== 10) return '••••••';
  return `${digits.slice(0, 2)}••••••${digits.slice(-2)}`;
}

function normalizeEmail(value) {
  return oneLine(value).toLowerCase();
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254;
}

function isValidDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }

  const today = new Date();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return year >= 1900 && date.getTime() <= todayUtc;
}

module.exports = {
  normalizeFlatNo,
  compactFlat,
  oneLine,
  cleanText,
  normalizePhone,
  formatPhone,
  phoneHref,
  whatsappHref,
  isValidMobile,
  anonymizeMobile,
  normalizeEmail,
  isValidEmail,
  isValidDateOnly,
};
