/**
 * Template interpolation primitives — the single copies of the token lookup
 * and {{token}} interpolation rules. Used by the notification rules engine and
 * (via @honocube/api) the email template renderer.
 *
 * (RFC 0003 Phase 1.5 — one util instead of a copy per feature.)
 */

/**
 * Safely resolves a dot-delimited property path on an object
 * (e.g. "customer.name" or "items.0.sku"). The path "this" resolves to the
 * object itself.
 */
export function getNestedValue(obj: any, path: string): any {
  if (obj === undefined || obj === null || !path) return undefined;
  if (path === "this") return obj;
  if (path in obj) return obj[path];

  const parts = path.split(".");
  let current = obj;
  for (const part of parts) {
    if (current === undefined || current === null) return undefined;
    current = current[part];
  }
  return current;
}

/**
 * Interpolates template strings containing {{token}} or {{nested.token}} with values from data object.
 * Example:
 * interpolateTemplate("Order #{{id}} for ${{total}}", { id: 101, total: 250 })
 * -> "Order #101 for $250"
 */
export function interpolateTemplate(template: string, data: Record<string, any> = {}): string {
  if (!template) return "";

  // Prepare context supporting root, data, record, and meta aliases
  const context: Record<string, any> = {
    ...data,
    record: data.data || data.record || data,
    event: data,
  };

  return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_match, token) => {
    // 1. Direct or nested lookup in data
    let val = getNestedValue(data, token);
    if (val !== undefined && val !== null) {
      return String(val);
    }

    // 2. Lookup in record/data child
    val = getNestedValue(context.record, token);
    if (val !== undefined && val !== null) {
      return String(val);
    }

    // 3. Fallback to empty string
    return "";
  });
}
