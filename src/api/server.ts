import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { Orchestrator, type MessagesClient } from "../agents/orchestrator.js";
import { AuditLog } from "../audit/auditLog.js";
import { CaseManager } from "../cases/caseManager.js";
import type { AppConfig } from "../config.js";
import { createSeededRepository } from "../data/seed.js";
import type { BankRepository } from "../data/store.js";
import { CreditApplicationSchema, TransactionSchema } from "../domain/types.js";
import { assessAml } from "../engines/aml.js";
import { assessCredit } from "../engines/credit.js";
import { assessFraud } from "../engines/fraud.js";

const AgentQuerySchema = z.object({
  query: z.string().min(1).max(4000),
  agent: z.enum(["fraud", "compliance", "credit", "customer_service"]).optional(),
  context: z
    .object({ transaction: TransactionSchema.optional(), creditApplication: CreditApplicationSchema.optional() })
    .optional(),
});
const DecisionSchema = z.object({ approve: z.boolean(), reviewer: z.string().min(1), note: z.string().optional() });

export interface AppDeps {
  repo?: BankRepository;
  audit?: AuditLog;
  llmClient?: MessagesClient;
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export async function buildApp(config: AppConfig, deps: AppDeps = {}) {
  const repo = deps.repo ?? createSeededRepository();
  const audit = deps.audit ?? new AuditLog(config.auditLogPath || undefined);
  const cases = new CaseManager(repo, audit);
  const orchestrator = new Orchestrator(config, repo, cases, audit, deps.llmClient);

  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: ["req.headers.authorization", 'req.headers["x-api-key"]'],
    },
    genReqId: (req) => (req.headers["x-request-id"] as string) || crypto.randomUUID(),
  });

  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith("/v1/") || config.apiKeys.length === 0) return;
    const key = req.headers["x-api-key"];
    if (typeof key !== "string" || !config.apiKeys.some((k) => safeEqual(k, key))) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof z.ZodError) {
      return reply.code(400).send({ error: "validation_error", issues: err.issues });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? "internal_error" : (err as Error).message });
  });

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/ready", async () => ({ status: "ready", mode: orchestrator.mode, model: config.model, audit: audit.verify() }));

  app.post("/v1/fraud/score", async (req, reply) => {
    const tx = TransactionSchema.parse((req.body as { transaction?: unknown })?.transaction ?? req.body);
    const account = repo.getAccount(tx.accountId);
    if (!account) return reply.code(404).send({ error: `account ${tx.accountId} not found` });
    const result = assessFraud(tx, account, repo.transactionsForAccount(tx.accountId));
    audit.record("api", "fraud.score", { transactionId: tx.id, score: result.score, level: result.level });
    return result;
  });

  app.post("/v1/aml/screen", async (req, reply) => {
    const { customerId } = z.object({ customerId: z.string() }).parse(req.body);
    const customer = repo.getCustomer(customerId);
    if (!customer) return reply.code(404).send({ error: `customer ${customerId} not found` });
    const txs = repo.accountsForCustomer(customerId).flatMap((a) => repo.transactionsForAccount(a.id));
    const result = assessAml(customer, txs);
    audit.record("api", "aml.screen", { customerId, score: result.score, level: result.level });
    return result;
  });

  app.post("/v1/credit/assess", async (req) => {
    const application = CreditApplicationSchema.parse((req.body as { application?: unknown })?.application ?? req.body);
    const result = assessCredit(application);
    audit.record("api", "credit.assess", { customerId: application.customerId, grade: result.riskGrade, decision: result.decision });
    return result;
  });

  app.post("/v1/agent/query", async (req) => orchestrator.handle(AgentQuerySchema.parse(req.body)));

  app.get("/v1/cases", async (req) => {
    const { status } = z.object({ status: z.enum(["pending_review", "approved", "rejected"]).optional() }).parse(req.query);
    return { cases: cases.list(status) };
  });

  app.post("/v1/cases/:id/decision", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = DecisionSchema.parse(req.body);
    if (!cases.get(id)) return reply.code(404).send({ error: `case ${id} not found` });
    try {
      return cases.decide(id, body.approve, `user:${body.reviewer}`, body.note);
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
  });

  app.get("/v1/audit", async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(1000).default(100) }).parse(req.query);
    return { entries: audit.list(limit) };
  });
  app.get("/v1/audit/verify", async () => audit.verify());

  return { app, repo, audit, cases, orchestrator };
}
