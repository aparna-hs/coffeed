export const validClicks = n => Number.isInteger(n) && n >= 0 && n <= 499;

export function parseGrind(text) {
  const raw = text.trim();
  if (!raw) return null;
  const parts = raw.split('.');
  const value = parts.length === 1 ? raw : parts.join('').padEnd(3, '0');
  if (!/^\d{1,3}$/.test(value) || (parts.length > 1 && !/^\d\.\d(?:\.?\d)?$/.test(raw))) return NaN;
  return validClicks(Number(value)) ? Number(value) : NaN;
}

export const setting = clicks => String(clicks).padStart(3, '0').split('').join('.');

export function predictedGrind(coffee, target) {
  const prediction = coffee.purchases.at(-1).enrichment?.prediction;
  if (!prediction || coffee.finished || coffee.clicks != null || coffee.history.length) return null;
  return prediction.dose === target.dose && prediction.yieldGrams === target.yieldGrams ? prediction : null;
}
