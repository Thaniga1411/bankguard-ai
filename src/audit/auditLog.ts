import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { redact } from "../security/pii.js";

export interface AuditEntry {
  id: string;
  seq: number;
  timestamp: string;
  actor: string; // "agent:fraud", "user:analyst-7", "system"
  action: string;
  details: unknown;
  prevHash: string;
  hash: string;
}

const GENESIS = "0".repeat(64);

function hashEntry(e: Omit<AuditEntry, "hash">) {
  return createHash("sha256")
    .update(JSON.stringify([e.id, e.seq, e.timestamp, e.actor, e.action, e.details, e.prevHash]))
    .digest("hex");
}

/**
 * Append-only, hash-chained audit trail. Any edit or deletion of a past entry breaks the
 * chain, which `verify()` detects. Details are PII-redacted before they are stored.
 */
export class AuditLog {
  private entries: AuditEntry[] = [];

  constructor(private readonly filePath?: string) {}

  record(actor: string, action: string, details: unknown): AuditEntry {
    const prev = this.entries.at(-1);
    const base = {
      id: randomUUID(),
      seq: this.entries.length,
      timestamp: new Date().toISOString(),
      actor,
      action,
      details: redact(details),
      prevHash: prev?.hash ?? GENESIS,
    };
    const entry: AuditEntry = { ...base, hash: hashEntry(base) };
    this.entries.push(entry);
    if (this.filePath) appendFileSync(this.filePath, JSON.stringify(entry) + "\n");
    return entry;
  }

  list(limit = 100): AuditEntry[] {
    return this.entries.slice(-limit);
  }

  verify(): { valid: boolean; brokenAt?: number; length: number } {
    let prevHash = GENESIS;
    for (const [i, e] of this.entries.entries()) {
      const { hash, ...rest } = e;
      if (e.prevHash !== prevHash || hashEntry(rest) !== hash) return { valid: false, brokenAt: i, length: this.entries.length };
      prevHash = hash;
    }
    return { valid: true, length: this.entries.length };
  }

  /** Test hook to simulate tampering. */
  _unsafeEntries() {
    return this.entries;
  }
}
