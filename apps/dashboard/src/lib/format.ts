export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function utcTitle(value: string | null | undefined): string {
  return value ? new Date(value).toISOString() : '';
}

export function safeJson(value: unknown, maxBytes = 32_000): { text: string; truncated: boolean } {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  return text.length > maxBytes
    ? { text: `${text.slice(0, maxBytes)}\n… truncated for safety`, truncated: true }
    : { text, truncated: false };
}

export function statusLabel(status: string): string {
  return status.toLowerCase().replaceAll('_', ' ');
}
