export const token = () => crypto.randomUUID().replaceAll('-', '');
export const digest = key => crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));

export function acceptedPrint(printed,draft) {
  if (printed) return JSON.parse(printed);
  // Before purchase_print, automatic labels kept only the accepted submission receipt.
  const receipt = JSON.parse(draft)?.receipt;
  return receipt ? JSON.parse(receipt).coffee : null;
}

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
