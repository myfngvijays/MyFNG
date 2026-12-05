/** Placeholder plates saved when the customer has not given a number yet. */
const PLACEHOLDER_PLATES = new Set(['NA', 'N/A', 'N.A', 'N.A.', 'PENDING', 'NONE', 'NULL', 'UNDEFINED', 'TBD', '-', '—']);

export function isPlaceholderVehicleNumber(value: unknown): boolean {
  const v = String(value ?? '').trim().toUpperCase();
  return !v || PLACEHOLDER_PLATES.has(v);
}

/** Vehicle number for display / form fields: placeholders like "NA" become blank. */
export function cleanVehicleNumber(value: unknown): string {
  return isPlaceholderVehicleNumber(value) ? '' : String(value ?? '').trim();
}
