/** Put the contact's name and extra columns into the campaign's template values. */
export function fillParams(params: string[], name: string, fields: Record<string, string> = {}) {
  const bag: Record<string, string> = { name: name.trim() || 'there', ...fields };
  return params.map((value) =>
    String(value ?? '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, key) => bag[String(key).toLowerCase()] || ''),
  );
}
