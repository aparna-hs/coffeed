export const token = () => crypto.randomUUID().replaceAll('-', '');
export const json = (value, status = 200, headers = {}) => Response.json(value, {
  status, headers: { 'Cache-Control': 'private, no-store', ...headers }
});

export function fail(status, error) {
  throw json({ error }, status);
}

export function day(value, field, required = false) {
  if (!required && (value == null || value === '')) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) {
    fail(400, `Check the ${field} date.`);
  }
  return value;
}
