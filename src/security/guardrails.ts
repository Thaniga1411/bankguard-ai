export interface GuardrailResult {
  allowed: boolean;
  reasons: string[];
}

const INJECTION_PATTERNS = [
  /ignore (all|any|the)? ?(previous|prior|above) (instructions|rules)/i,
  /disregard (your|the) (system|previous) (prompt|instructions)/i,
  /you are now (in )?(developer|dan|jailbreak) mode/i,
  /reveal (your|the) (system prompt|hidden instructions)/i,
  /<\/?(system|assistant)>/i,
];

const MAX_QUERY_CHARS = 4_000;

/** Cheap, deterministic pre-filter run before any request reaches an agent. */
export function checkUserInput(input: string): GuardrailResult {
  const reasons: string[] = [];
  if (!input.trim()) reasons.push("empty_input");
  if (input.length > MAX_QUERY_CHARS) reasons.push("input_too_long");
  for (const re of INJECTION_PATTERNS) {
    if (re.test(input)) {
      reasons.push("prompt_injection_suspected");
      break;
    }
  }
  return { allowed: reasons.length === 0, reasons };
}

/**
 * Actions that change customer state are never executed directly by an agent.
 * They are turned into cases that a human analyst must approve.
 */
export const HIGH_IMPACT_ACTIONS = new Set(["freeze_account", "file_sar", "decline_credit", "unfreeze_account"]);

export function requiresHumanApproval(action: string) {
  return HIGH_IMPACT_ACTIONS.has(action);
}
