import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import type { AuditLog } from "../audit/auditLog.js";
import type { CaseManager } from "../cases/caseManager.js";
import type { AppConfig } from "../config.js";
import type { BankRepository } from "../data/store.js";
import type { CreditApplication, Transaction } from "../domain/types.js";
import { checkUserInput } from "../security/guardrails.js";
import { redact } from "../security/pii.js";
import { AGENTS, routeQuery, type AgentName } from "./specialists.js";
import { executeTool, TOOLS, type ToolContext } from "./tools.js";

export interface AgentRequest {
  query: string;
  agent?: AgentName; // explicit override of the router
  context?: { transaction?: Transaction; creditApplication?: CreditApplication };
}

export interface ToolCallRecord {
  name: string;
  ok: boolean;
  input: unknown;
  output: unknown;
}

export interface AgentResponse {
  requestId: string;
  agent: AgentName;
  mode: "llm" | "offline";
  answer: string;
  toolCalls: ToolCallRecord[];
  casesOpened: string[];
  stopReason?: string;
  blocked?: { reasons: string[] };
  usage?: { inputTokens: number; outputTokens: number; steps: number };
}

/** The subset of the Anthropic client the orchestrator needs; makes the LLM swappable in tests. */
export type MessagesClient = Pick<Anthropic, "beta">;

const DAY = 86_400_000;

export class Orchestrator {
  private client?: MessagesClient;

  constructor(
    private readonly config: AppConfig,
    private readonly repo: BankRepository,
    private readonly cases: CaseManager,
    private readonly audit: AuditLog,
    client?: MessagesClient,
  ) {
    this.client = client ?? (config.llmEnabled ? new Anthropic({ apiKey: config.anthropicApiKey, maxRetries: 3 }) : undefined);
  }

  get mode(): "llm" | "offline" {
    return this.client ? "llm" : "offline";
  }

  async handle(req: AgentRequest): Promise<AgentResponse> {
    const requestId = randomUUID();
    const agent = req.agent ?? routeQuery(req.query);
    const guard = checkUserInput(req.query);
    this.audit.record("system", "agent.request", { requestId, agent, query: req.query, guard });

    if (!guard.allowed) {
      return {
        requestId,
        agent,
        mode: this.mode,
        answer: "This request was blocked by BankGuard input guardrails and has been logged for review.",
        toolCalls: [],
        casesOpened: [],
        blocked: { reasons: guard.reasons },
      };
    }

    const response = this.client ? await this.runLlmAgent(requestId, agent, req) : this.runOfflineAgent(requestId, agent, req);
    this.audit.record(`agent:${agent}`, "agent.response", {
      requestId,
      mode: response.mode,
      stopReason: response.stopReason,
      tools: response.toolCalls.map((t) => t.name),
      casesOpened: response.casesOpened,
    });
    return response;
  }

  /** Claude-driven agent loop with tool use, strict schemas, adaptive thinking and refusal fallbacks. */
  private async runLlmAgent(requestId: string, agentName: AgentName, req: AgentRequest): Promise<AgentResponse> {
    const spec = AGENTS[agentName];
    const ctx: ToolContext = { repo: this.repo, cases: this.cases, audit: this.audit, agentName };
    const tools = spec.tools.map((n) => TOOLS[n]!.definition);
    const toolCalls: ToolCallRecord[] = [];
    const casesOpened: string[] = [];
    let inputTokens = 0;
    let outputTokens = 0;

    const userText = req.context
      ? `${req.query}\n\n<request_context>\n${JSON.stringify(redact(req.context), null, 2)}\n</request_context>`
      : req.query;
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: userText }];

    for (let step = 1; step <= this.config.maxAgentSteps; step++) {
      const res = await this.client!.beta.messages.create({
        model: this.config.model,
        max_tokens: 16000,
        system: [{ type: "text", text: spec.system, cache_control: { type: "ephemeral" } }],
        tools,
        messages,
        thinking: { type: "adaptive" },
        output_config: { effort: this.config.effort },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      inputTokens += res.usage.input_tokens;
      outputTokens += res.usage.output_tokens;
      const usage = { inputTokens, outputTokens, steps: step };
      const text = res.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      const base = { requestId, agent: agentName, mode: "llm" as const, toolCalls, casesOpened, usage, stopReason: res.stop_reason ?? undefined };

      if (res.stop_reason === "refusal") {
        return { ...base, answer: "The model declined this request. It has been logged; please escalate to a human analyst." };
      }
      if (res.stop_reason === "pause_turn") {
        messages.push({ role: "assistant", content: res.content });
        continue;
      }
      if (res.stop_reason !== "tool_use") {
        const truncated = res.stop_reason === "max_tokens" ? "\n\n[Response truncated at max_tokens]" : "";
        return { ...base, answer: (text || "No answer produced.") + truncated };
      }

      messages.push({ role: "assistant", content: res.content });
      const toolUses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      const results = await Promise.all(
        toolUses.map(async (tu): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          const allowed = spec.tools.includes(tu.name);
          const { ok, output } = allowed
            ? await executeTool(tu.name, tu.input, ctx)
            : { ok: false, output: { error: `Tool ${tu.name} is not permitted for the ${spec.title}` } };
          toolCalls.push({ name: tu.name, ok, input: tu.input, output });
          if (ok && tu.name === "propose_action") casesOpened.push((output as { caseId: string }).caseId);
          return { type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(output), is_error: !ok };
        }),
      );
      messages.push({ role: "user", content: results });
    }

    return {
      requestId,
      agent: agentName,
      mode: "llm",
      answer: `Stopped after ${this.config.maxAgentSteps} steps without a final answer. Partial tool results are attached.`,
      toolCalls,
      casesOpened,
      stopReason: "max_steps",
      usage: { inputTokens, outputTokens, steps: this.config.maxAgentSteps },
    };
  }

  /**
   * Deterministic fallback used when no API key is configured or the LLM is unavailable.
   * Runs the same tools in a fixed plan so the platform stays useful (and testable) offline.
   */
  private runOfflineAgent(requestId: string, agentName: AgentName, req: AgentRequest): AgentResponse {
    const ctx: ToolContext = { repo: this.repo, cases: this.cases, audit: this.audit, agentName };
    const toolCalls: ToolCallRecord[] = [];
    const casesOpened: string[] = [];
    const lines: string[] = [];

    const call = (name: string, input: unknown) => {
      const t = TOOLS[name]!;
      const parsed = t.input.safeParse(input);
      const output = parsed.success ? t.run(parsed.data, ctx) : { error: parsed.error.message };
      const ok = parsed.success && !(typeof output === "object" && output !== null && "error" in output);
      if (ok) this.audit.record(`agent:${agentName}`, `tool.${name}`, { input });
      toolCalls.push({ name, ok, input, output });
      if (ok && name === "propose_action") casesOpened.push((output as { caseId: string }).caseId);
      return output as any;
    };

    const customerIds = new Set(req.query.match(/CUST-\d+/gi)?.map((s) => s.toUpperCase()) ?? []);
    const accountIds = new Set(req.query.match(/ACC-\d+/gi)?.map((s) => s.toUpperCase()) ?? []);
    if (req.context?.transaction) accountIds.add(req.context.transaction.accountId);
    if (req.context?.creditApplication) customerIds.add(req.context.creditApplication.customerId);
    for (const a of accountIds) {
      const owner = this.repo.getAccount(a)?.customerId;
      if (owner) customerIds.add(owner);
    }
    for (const c of customerIds) this.repo.accountsForCustomer(c).forEach((a) => accountIds.add(a.id));

    if (!customerIds.size && !accountIds.size && !req.context) {
      return {
        requestId,
        agent: agentName,
        mode: "offline",
        answer: "Offline mode needs a customer (CUST-xxxx) or account (ACC-xxxx) id, or a transaction / credit application in `context`.",
        toolCalls,
        casesOpened,
      };
    }

    lines.push(`${AGENTS[agentName].title} — deterministic analysis (offline mode)`);

    if (agentName === "fraud") {
      const targets: Transaction[] = req.context?.transaction
        ? [req.context.transaction]
        : [...accountIds].flatMap((a) => this.repo.transactionsForAccount(a).slice(-1));
      for (const tx of targets) {
        const r = call("score_transaction", tx);
        if (r.error) {
          lines.push(`- ${tx.id}: ${r.error}`);
          continue;
        }
        lines.push(`- ${tx.id} on ${tx.accountId}: score ${r.score}/100 (${r.level}) → ${r.recommendedAction}`);
        r.signals.forEach((s: { code: string; description: string }) => lines.push(`    • ${s.code}: ${s.description}`));
        if (r.level === "critical" || r.level === "high") {
          call("propose_action", {
            action: "freeze_account",
            target_id: tx.accountId,
            rationale: `Fraud score ${r.score} (${r.level}); signals: ${r.signals.map((s: { code: string }) => s.code).join(", ")}`,
          });
        }
      }
    }

    if (agentName === "compliance") {
      for (const c of customerIds) {
        const r = call("run_aml_screening", { customer_id: c });
        if (r.error) continue;
        lines.push(`- ${c}: AML score ${r.score}/100 (${r.level}); SAR recommended: ${r.sarRecommended ? "yes" : "no"}; CTR required: ${r.ctrRequired ? "yes" : "no"}`);
        r.signals.forEach((s: { code: string; description: string }) => lines.push(`    • ${s.code}: ${s.description}`));
        if (r.sarRecommended) {
          call("propose_action", { action: "file_sar", target_id: c, rationale: `AML screening ${r.level}: ${r.signals.map((s: { code: string }) => s.code).join(", ")}` });
        }
      }
    }

    if (agentName === "credit") {
      const app = req.context?.creditApplication;
      if (!app) {
        lines.push("- No credit application supplied in `context.creditApplication`.");
      } else {
        const r = call("assess_credit", app);
        if (!r.error) {
          lines.push(`- ${app.customerId}: PD ${(r.probabilityOfDefault * 100).toFixed(2)}%, grade ${r.riskGrade}, decision ${r.decision}`);
          lines.push(`    DTI ${(r.debtToIncome * 100).toFixed(1)}%, max affordable ${r.maxRecommendedAmount}, indicative APR ${(r.indicativeApr * 100).toFixed(2)}%`);
          r.reasonCodes.forEach((s: { code: string; description: string }) => lines.push(`    • ${s.code}: ${s.description}`));
          if (r.decision === "decline") {
            call("propose_action", { action: "decline_credit", target_id: app.customerId, rationale: `Grade ${r.riskGrade}, PD ${r.probabilityOfDefault}` });
          }
        }
      }
    }

    if (agentName === "customer_service") {
      for (const c of customerIds) {
        const p = call("get_customer_profile", { customer_id: c });
        if (p.error) continue;
        lines.push(`- ${p.customer.id} (${p.customer.segment}, KYC ${p.customer.kycStatus})`);
        for (const a of p.accounts) {
          const txs = this.repo.transactionsForAccount(a.id, Date.now() - 30 * DAY);
          const spend = txs.reduce((s, t) => s + t.amount, 0);
          lines.push(`    ${a.id} ${a.type} [${a.status}] balance ${a.balance.toFixed(2)} ${a.currency}; ${txs.length} tx / ${spend.toFixed(2)} in 30d`);
        }
      }
    }

    if (casesOpened.length) lines.push(`Cases opened for human review: ${casesOpened.join(", ")} (not executed).`);
    return { requestId, agent: agentName, mode: "offline", answer: lines.join("\n"), toolCalls, casesOpened };
  }
}
