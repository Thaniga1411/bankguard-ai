/**
 * PII minimisation applied to anything that leaves the trust boundary (LLM prompts, logs).
 * Identifiers like CUST-/ACC-/TX- are internal references and are intentionally kept.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[EMAIL]"],
  [/\b(?:\d[ -]?){13,19}\b/g, "[CARD]"],
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[SSN]"],
  [/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, "[IBAN]"],
  [/\+?\d{1,3}[-. ]?\(?\d{3}\)?[-. ]?\d{3,4}[-. ]?\d{4}\b/g, "[PHONE]"],
];

export function redactText(text: string): string {
  return PATTERNS.reduce((acc, [re, label]) => acc.replace(re, label), text);
}

const SENSITIVE_KEYS = new Set(["email", "phone", "dateOfBirth", "ssn", "cardNumber", "iban", "address"]);

/** Deep-redacts an object: sensitive keys are masked, string values are pattern-scrubbed. */
export function redact<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map((v) => redact(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEYS.has(k) ? "[REDACTED]" : redact(v);
    }
    return out as T;
  }
  return value;
}
