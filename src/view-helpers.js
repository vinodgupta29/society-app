const { BLOOD_GROUPS } = require('./constants');
const { formatPhone, phoneHref, whatsappHref } = require('./normalize');

const DATE_FORMAT = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const LONG_DATE_FORMAT = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function parseDateOnly(value) {
  if (!value) return null;
  const [year, month, day] = String(value).split('-').map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value, { long = false } = {}) {
  if (!value) return '';
  const text = String(value);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? parseDateOnly(text) : new Date(text);
  if (!date || Number.isNaN(date.getTime())) return '';
  return (long ? LONG_DATE_FORMAT : DATE_FORMAT).format(date);
}

function ageFromDob(dob) {
  const date = parseDateOnly(dob);
  if (!date) return null;
  const today = new Date();
  let age = today.getUTCFullYear() - date.getUTCFullYear();
  const monthDiff = today.getUTCMonth() - date.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getUTCDate() < date.getUTCDate())) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

function splitSalutation(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(Mr\.?|Mrs\.?|Ms\.?|Dr\.?|Shri\.?|Smt\.?|Late\.?|Sr\.?)\s*(.+)$/i);
  if (!match) return { salutation: '', name: raw };
  const token = match[1].replace(/\.$/, '').toLowerCase();
  const map = {
    mr: 'Mr.',
    mrs: 'Mrs.',
    ms: 'Ms.',
    dr: 'Dr.',
    shri: 'Shri',
    smt: 'Smt.',
    late: 'Late',
    sr: 'Sr.',
  };
  return {
    salutation: map[token] || match[1],
    name: match[2].trim(),
  };
}

function formatMemberName(member) {
  if (!member) return '';
  const primary = [member.salutation, member.name].filter(Boolean).join(' ').trim();
  if (!member.joint_owner_name) return primary;
  const secondary = [member.joint_owner_salutation, member.joint_owner_name]
    .filter(Boolean)
    .join(' ')
    .trim();
  return secondary ? `${primary} / ${secondary}` : primary;
}

function initials(name) {
  const primaryPart = String(name || '').split('/')[0];
  const cleaned = primaryPart
    .replace(/^(dr|mr|mrs|ms|shri|smt|sr|late)\.?\s*/i, '')
    .replace(/\b(dr|mr|mrs|ms|shri|smt|sr|late)\.?\b/gi, ' ')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'M';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

function toneFor(key) {
  const text = String(key ?? 'member');
  let sum = 0;
  for (let i = 0; i < text.length; i += 1) sum = (sum + text.charCodeAt(i)) % 5;
  return sum;
}

function photoUrl(filename) {
  if (!filename) return null;
  return `/uploads/${encodeURIComponent(String(filename))}`;
}

function buildQuery(params, overrides = {}) {
  const merged = { ...params, ...overrides };
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(merged)) {
    if (value === null || value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

function paginationItems(page, totalPages) {
  if (totalPages <= 1) return [1];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const pages = new Set([1, totalPages, page - 1, page, page + 1]);
  const sorted = [...pages].filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b);
  const items = [];
  sorted.forEach((number, index) => {
    if (index > 0 && number - sorted[index - 1] > 1) items.push('ellipsis');
    items.push(number);
  });
  return items;
}

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${Number(count) === 1 ? singular : plural}`;
}

function formatFlatDisplay(flatNo) {
  const raw = String(flatNo || '').trim().toUpperCase();
  if (!raw) return '';
  const match = raw.match(/^([AB])[\s\-/]*(\d[A-Z0-9]*)$/i);
  if (match) return `${match[1].toUpperCase()}-${match[2].toUpperCase()}`;
  return raw;
}

function flatUserId(flatNo) {
  return String(flatNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function splitFlatNo(flatNo) {
  const raw = String(flatNo || '').trim().toUpperCase();
  const match = raw.match(/^([AB])[\s\-/]*(.+)$/i);
  if (match) return { wing: match[1].toUpperCase(), flatNumber: match[2].trim() };
  return { wing: '', flatNumber: raw };
}

function occupancyLabel(selfOccupied) {
  return selfOccupied ? 'Owner' : 'Tenant';
}

function formatFileSize(bytes) {
  const size = Math.max(0, Number(bytes) || 0);
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function fileTypeLabel(mimeType) {
  const labels = {
    'application/pdf': 'PDF',
    'image/jpeg': 'JPG',
    'image/png': 'PNG',
    'image/webp': 'WEBP',
  };
  return labels[String(mimeType || '').toLowerCase()] || 'FILE';
}

function publicBloodGroups() {
  return BLOOD_GROUPS;
}

module.exports = {
  formatDate,
  formatPhone,
  phoneHref,
  whatsappHref,
  ageFromDob,
  initials,
  splitSalutation,
  formatMemberName,
  toneFor,
  photoUrl,
  buildQuery,
  paginationItems,
  pluralize,
  formatFlatDisplay,
  flatUserId,
  splitFlatNo,
  occupancyLabel,
  formatFileSize,
  fileTypeLabel,
  publicBloodGroups,
};
