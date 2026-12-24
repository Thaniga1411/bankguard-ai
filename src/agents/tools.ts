import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { AuditLog } from "../audit/auditLog.js";
import type { CaseManager } from "../cases/caseManager.js";
import type { BankRepository } from "../data/store.js";
import { CreditApplicationSchema, TransactionSchema } from "../domain/types.js";
import { assessAml, screenName } from "../engines/aml.js";
import { assessCredit } from "../engines/credit.js";
import { assessFraud } from "../engines/fraud.js";
import { redact } from "../security/pii.js";

export interface ToolContext {
  repo: BankRepository;
  cases: CaseManager;
  audit: AuditLog;
  agentName: string;
}

export interface BankTool {
  definition: Anthropic.Beta.BetaTool;
  input: z.ZodTypeAny;
  run: (input: any, ctx: ToolContext) => unknown;
}

const DAY = 86_400_000;

function tool<S extends z.ZodTypeAny>(
  name: string,
  description: string,
  input: S,
  input_schema: Anthropic.Beta.BetaTool.InputSchema,
  run: (input: z.infer<S>, ctx: ToolContext) => unknown,
): BankTool {
  return { definition: { name, description, input_schema, strict: true }, input, run };
}

const str = { type: "string" } as const;
const num = { type: "number" } as const;

export const TOOLS: Record<string, BankTool> = {
  get_customer_profile: tool(
    "get_customer_profile",
    "Fetch a customer's KYC profile and their accounts. Contact details are redacted.",
    z.object({ customer_id: z.string() }),
    { type: "object", properties: { customer_id: str }, required: ["customer_id"], additionalProperties: false },
    ({ customer_id }, { repo }) => {
      const customer = repo.getCustomer(customer_id);
      if (!customer) return { error: `Customer ${customer_id} not found` };
      return redact({ customer, accounts: repo.accountsForCustomer(customer_id) });
    },
  ),

  get_recent_transactions: tool(
    "get_recent_transactions",
    "List an account's transactions for the last N days (max 90), newest last.",
    z.object({ account_id: z.string(), days: z.number().min(1).max(90) }),
    {
      type: "object",
      properties: { account_id: str, days: { type: "integer", description: "1-90" } },
      required: ["account_id", "days"],
      additionalProperties: false,
    },
    ({ account_id, days }, { repo }) => {
      if (!repo.getAccount(account_id)) return { error: `Account ${account_id} not found` };
      const txs = repo.transactionsForAccount(account_id, Date.now() - days * DAY);
      return { count: txs.length, transactions: txs.slice(-50) };
    },
  ),

  score_transaction: tool(
    "score_transaction",
    "Run the explainable fraud engine on a transaction against the account's history. Returns score 0-100, level, recommended action and the signals behind it.",
    TransactionSchema,
    {
      type: "object",
      properties: {
        id: str,
        accountId: str,
        amount: num,
        currency: str,
        timestamp: { type: "string", description: "ISO-8601" },
        channel: { type: "string", enum: ["card_present", "card_not_present", "wire", "ach", "atm", "p2p"] },
        merchantName: str,
        merchantCategory: { type: "string", description: "4-digit MCC" },
        country: { type: "string", description: "ISO-3166 alpha-2" },
        deviceId: str,
        counterpartyName: str,
        counterpartyCountry: str,
      },
      required: ["id", "accountId", "amount", "currency", "timestamp", "channel", "country"],
      additionalProperties: false,
    },
    (tx, { repo }) => {
      const account = repo.getAccount(tx.accountId);
      if (!account) return { error: `Account ${tx.accountId} not found` };
      return assessFraud(tx, account, repo.transactionsForAccount(tx.accountId, Date.now() - 90 * DAY));
    },
  ),

  run_aml_screening: tool(
    "run_aml_screening",
    "Run AML/CFT screening for a customer: sanctions screening of the customer and counterparties, structuring detection, high-risk jurisdictions, PEP and KYC checks over the last 30 days.",
    z.object({ customer_id: z.string() }),
    { type: "object", properties: { customer_id: str }, required: ["customer_id"], additionalProperties: false },
    ({ customer_id }, { repo }) => {
      const customer = repo.getCustomer(customer_id);
      if (!customer) return { error: `Customer ${customer_id} not found` };
      const txs = repo.accountsForCustomer(customer_id).flatMap((a) => repo.transactionsForAccount(a.id));
      return assessAml(customer, txs);
    },
  ),

  screen_name: tool(
    "screen_name",
    "Fuzzy-screen a person or entity name against the sanctions watchlist.",
    z.object({ name: z.string() }),
    { type: "object", properties: { name: str }, required: ["name"], additionalProperties: false },
    ({ name }) => ({ name, hits: screenName(name, 0.85) }),
  ),

  assess_credit: tool(
    "assess_credit",
    "Score a credit application with the transparent PD scorecard. Returns probability of default, grade, decision, affordability and adverse-action reason codes.",
    CreditApplicationSchema,
    {
      type: "object",
      properties: {
        customerId: str,
        requestedAmount: num,
        termMonths: { type: "integer" },
        annualIncome: num,
        monthlyDebtPayments: num,
        creditUtilization: { type: "number", description: "0-1.5, revolving balance / limit" },
        delinquenciesLast24m: { type: "integer" },
        creditHistoryYears: num,
        employmentYears: num,
        purpose: { type: "string", enum: ["personal", "auto", "home", "business", "education", "debt_consolidation"] },
      },
      required: [
        "customerId", "requestedAmount", "termMonths", "annualIncome", "monthlyDebtPayments",
        "creditUtilization", "delinquenciesLast24m", "creditHistoryYears", "employmentYears", "purpose",
      ],
      additionalProperties: false,
    },
    (app) => assessCredit(app),
  ),

  propose_action: tool(
    "propose_action",
    "Propose a high-impact action (freeze_account, unfreeze_account, file_sar, decline_credit). This never executes the action: it opens a case that a human analyst must approve. Always include a concise, evidence-based rationale.",
    z.object({
      action: z.enum(["freeze_account", "unfreeze_account", "file_sar", "decline_credit"]),
      target_id: z.string(),
      rationale: z.string().min(10),
    }),
    {
      type: "object",
      properties: {
        action: { type: "string", enum: ["freeze_account", "unfreeze_account", "file_sar", "decline_credit"] },
        target_id: { type: "string", description: "Account id for freeze/unfreeze, customer id for SAR/credit" },
        rationale: str,
      },
      required: ["action", "target_id", "rationale"],
      additionalProperties: false,
    },
    ({ action, target_id, rationale }, { cases, agentName, repo }) => {
      const isAccountAction = action === "freeze_account" || action === "unfreeze_account";
      if (isAccountAction && !repo.getAccount(target_id)) return { error: `Account ${target_id} not found` };
      if (!isAccountAction && !repo.getCustomer(target_id)) return { error: `Customer ${target_id} not found` };
      const c = cases.propose({ action, targetId: target_id, rationale, proposedBy: `agent:${agentName}` });
      return { caseId: c.id, status: c.status, note: "Queued for human review. The action has NOT been executed." };
    },
  ),
};

/** Validates input, runs the tool, records an audit entry. Never throws. */
export async function executeTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<{ ok: boolean; output: unknown }> {
  const t = TOOLS[name];
  if (!t) return { ok: false, output: { error: `Unknown tool ${name}` } };
  const parsed = t.input.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, output: { error: "Invalid tool input", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) } };
  }
  try {
    const output = await t.run(parsed.data, ctx);
    ctx.audit.record(`agent:${ctx.agentName}`, `tool.${name}`, { input: parsed.data });
    const failed = typeof output === "object" && output !== null && "error" in output;
    return { ok: !failed, output };
  } catch (err) {
    return { ok: false, output: { error: err instanceof Error ? err.message : String(err) } };
  }
}
