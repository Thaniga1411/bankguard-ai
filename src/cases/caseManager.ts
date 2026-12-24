import { randomUUID } from "node:crypto";
import type { AuditLog } from "../audit/auditLog.js";
import type { BankRepository } from "../data/store.js";

export type CaseStatus = "pending_review" | "approved" | "rejected";

export interface Case {
  id: string;
  action: "freeze_account" | "unfreeze_account" | "file_sar" | "decline_credit";
  targetId: string;
  rationale: string;
  proposedBy: string;
  status: CaseStatus;
  createdAt: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
}

/** Human-in-the-loop queue: agents propose, analysts dispose. */
export class CaseManager {
  private cases = new Map<string, Case>();

  constructor(
    private readonly repo: BankRepository,
    private readonly audit: AuditLog,
  ) {}

  propose(input: Pick<Case, "action" | "targetId" | "rationale" | "proposedBy">): Case {
    const existing = [...this.cases.values()].find(
      (c) => c.status === "pending_review" && c.action === input.action && c.targetId === input.targetId,
    );
    if (existing) return existing;
    const c: Case = { ...input, id: `CASE-${randomUUID().slice(0, 8)}`, status: "pending_review", createdAt: new Date().toISOString() };
    this.cases.set(c.id, c);
    this.audit.record(input.proposedBy, "case.proposed", c);
    return c;
  }

  get(id: string) {
    return this.cases.get(id);
  }

  list(status?: CaseStatus) {
    return [...this.cases.values()].filter((c) => !status || c.status === status);
  }

  decide(id: string, approve: boolean, reviewer: string, note?: string): Case {
    const c = this.cases.get(id);
    if (!c) throw new Error(`Unknown case ${id}`);
    if (c.status !== "pending_review") throw new Error(`Case ${id} already ${c.status}`);
    if (c.proposedBy === reviewer) throw new Error("Four-eyes principle: proposer cannot approve their own case");

    c.status = approve ? "approved" : "rejected";
    c.decidedBy = reviewer;
    c.decidedAt = new Date().toISOString();
    c.decisionNote = note;

    if (approve) {
      if (c.action === "freeze_account") this.repo.setAccountStatus(c.targetId, "frozen");
      if (c.action === "unfreeze_account") this.repo.setAccountStatus(c.targetId, "active");
      // file_sar / decline_credit hand off to downstream regulatory-filing / LOS systems.
    }
    this.audit.record(reviewer, approve ? "case.approved" : "case.rejected", c);
    return c;
  }
}
