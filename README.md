# BankGuard AI

**Agentic banking intelligence: fraud, AML, credit risk and customer agents built on Claude, with guardrails, human-in-the-loop approval and a tamper-evident audit trail.**

![CI](https://github.com/Thaniga1411/bankguard-ai/actions/workflows/ci.yml/badge.svg)
![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

BankGuard AI pairs **deterministic, explainable risk engines** with **LLM agents** that investigate cases, call those engines as tools and write the analyst-facing narrative. The LLM never makes a decision alone. Every score comes from a model you can audit line by line. Every action that changes customer state goes into a review queue for a human, and every step is written to a hash-chained audit log.

---

## Architecture

```
                 ┌───────────────────────────────────────────────────────────┐
  HTTP / CLI ──▶ │  API layer (Fastify)  auth · rate limit · zod validation  │
                 └──────────────┬────────────────────────────────────────────┘
                                ▼
                 ┌───────────────────────────┐
                 │  Input guardrails         │  prompt-injection & size checks
                 └──────────────┬────────────┘
                                ▼
                 ┌───────────────────────────┐
                 │  Orchestrator / Router    │  deterministic, auditable routing
                 └──┬──────────┬─────────┬───┴──────────┐
                    ▼          ▼         ▼              ▼
             ┌──────────┐┌───────────┐┌─────────┐┌──────────────────┐
             │  Fraud   ││ AML &     ││ Credit  ││ Customer         │  Claude agent loops
             │  Agent   ││Compliance ││ Risk    ││ Intelligence     │  (tool allow-list per agent)
             └────┬─────┘└─────┬─────┘└────┬────┘└────────┬─────────┘
                  └────────────┴─────┬─────┴──────────────┘
                                     ▼  strict-schema tools (PII-redacted I/O)
   ┌───────────────┐ ┌──────────────┐ ┌───────────────┐ ┌──────────────────────────┐
   │ Fraud engine  │ │ AML engine   │ │ Credit PD     │ │ propose_action ─▶ Case   │
   │ (explainable  │ │ sanctions,   │ │ scorecard +   │ │ queue (four-eyes human   │
   │  signals)     │ │ structuring) │ │ reason codes  │ │ approval before execution│
   └───────────────┘ └──────────────┘ └───────────────┘ └──────────────────────────┘
                                     │
                                     ▼
                 ┌───────────────────────────────────────────┐
                 │  Hash-chained audit log (SHA-256, JSONL)  │
                 └───────────────────────────────────────────┘
```

### Agents

| Agent | Purpose | Tools |
|---|---|---|
| **Fraud Investigation** | Account takeover, card compromise, anomalous payments | `get_customer_profile`, `get_recent_transactions`, `score_transaction`, `propose_action` |
| **AML & Compliance** | Sanctions screening, structuring, PEP/KYC, SAR recommendations | `get_customer_profile`, `get_recent_transactions`, `run_aml_screening`, `screen_name`, `propose_action` |
| **Credit Risk** | PD scoring, affordability, adverse-action reason codes | `get_customer_profile`, `get_recent_transactions`, `assess_credit`, `propose_action` |
| **Customer Intelligence** | Relationship summaries for RMs and the contact centre | `get_customer_profile`, `get_recent_transactions` |

### Risk engines

- **Fraud:** amount z-score against the account's own baseline, velocity, foreign location, impossible travel, new device, high-risk MCC, odd hours and account-drain checks. Every point of the score maps to a named signal.
- **AML:** Jaro-Winkler fuzzy sanctions screening with name normalisation, structuring detection below the $10k CTR threshold, high-risk jurisdictions, PEP, incomplete KYC, and high volume on a new relationship.
- **Credit:** a transparent logistic PD scorecard covering DTI, utilisation, delinquencies, history length, employment and loan-to-income. It outputs a risk grade, a decision, the maximum affordable amount, an indicative APR, and ECOA/Reg B style reason codes ranked by impact.

---

## Production-grade controls

| Control | Implementation |
|---|---|
| **Human in the loop** | Agents can only *propose* `freeze_account`, `file_sar`, `decline_credit` or `unfreeze_account`. A case is created and nothing is executed until a reviewer approves it. |
| **Four-eyes principle** | The proposer can never approve their own case. Decided cases are immutable. |
| **Tamper-evident audit** | Every request, tool call, proposal and decision is SHA-256 hash-chained. `GET /v1/audit/verify` detects any edit or deletion. |
| **PII minimisation** | Emails, phones, cards, SSNs, IBANs and DOBs are redacted before data reaches the LLM or the audit log. |
| **Least privilege for agents** | Each agent has a tool allow-list, so a tool call outside that list is rejected even if the model asks for it. |
| **Strict tool schemas** | `strict: true` JSON schemas, plus server-side zod re-validation of every tool input. |
| **Prompt-injection defence** | Input pre-filter, system prompts that treat user text as data, and a mutation path that always goes through human review. |
| **Model safety** | Refusal `stop_reason` handling, server-side refusal fallbacks (`fallbacks: "default"`), and a bounded agent loop (`BANKGUARD_MAX_AGENT_STEPS`). |
| **Graceful degradation** | With no API key, a deterministic **offline mode** runs the same tools in fixed plans, so the platform stays usable and testable. |
| **API security** | API-key auth with constant-time comparison, rate limiting, secret redaction in logs, request IDs, and zod validation with 400s. |
| **Container hardening** | Multi-stage build, non-root user, read-only filesystem, `no-new-privileges`, healthcheck. |
| **Fair lending** | The credit agent is instructed never to use protected characteristics, and the scorecard uses only financial features. |

---

## Quick start

```bash
git clone https://github.com/Thaniga1411/bankguard-ai.git
cd bankguard-ai
npm install
cp .env.example .env          # add ANTHROPIC_API_KEY to enable the Claude agents

npm run demo                  # end-to-end walkthrough of 5 scenarios
npm run dev                   # start the API on :8080
npm test                      # 32 tests: engines, security, agent loop, API
```

With Docker:

```bash
docker compose up --build
```

### Example: demo output (offline mode)

```
=== 1. Card-not-present purchase from a new device abroad  [agent: fraud]
- TX-DEMO-1 on ACC-2001: score 97/100 (critical) → decline
    • AMOUNT_EXTREME: Amount is 304.9 std devs above account baseline (70.50)
    • FOREIGN_LOCATION: Transaction country RO differs from home country US
    • NEW_DEVICE: Unrecognised device dev-unknown-77
    • HIGH_RISK_MCC: High-risk merchant category 6051
Cases opened for human review: CASE-f2b728a9 (not executed).

=== 2. AML review of a new business customer  [agent: compliance]
- CUST-1003: AML score 80/100 (critical); SAR recommended: yes
    • STRUCTURING: 5 transactions just below the $10,000 reporting threshold in 7 days
```

---

## API

Every `/v1` route needs the `x-api-key` header, with keys taken from `BANKGUARD_API_KEYS`.

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Liveness |
| `GET` | `/ready` | Readiness, mode (`llm`/`offline`), model, audit chain status |
| `POST` | `/v1/agent/query` | Ask the agent platform (auto-routed, or set `agent`) |
| `POST` | `/v1/fraud/score` | Score a transaction |
| `POST` | `/v1/aml/screen` | AML screening for a customer |
| `POST` | `/v1/credit/assess` | Score a credit application |
| `GET` | `/v1/cases?status=pending_review` | Human review queue |
| `POST` | `/v1/cases/:id/decision` | Approve or reject a case (`{approve, reviewer, note}`) |
| `GET` | `/v1/audit?limit=100` | Recent audit entries |
| `GET` | `/v1/audit/verify` | Verify the audit hash chain |

```bash
curl -s localhost:8080/v1/agent/query \
  -H "x-api-key: dev-key-change-me" -H "content-type: application/json" \
  -d '{"query":"Run an AML review on CUST-1003, possible structuring"}'

curl -s localhost:8080/v1/cases/CASE-xxxx/decision \
  -H "x-api-key: dev-key-change-me" -H "content-type: application/json" \
  -d '{"approve":true,"reviewer":"bsa-officer-1","note":"Confirmed structuring"}'
```

---

## Configuration

| Variable | Default | Description |
|---|---|---|
| `ANTHROPIC_API_KEY` | *(empty)* | Turns on the Claude agents. If empty, offline mode is used. |
| `BANKGUARD_MODEL` | `claude-opus-5-5` | Model used by all agents |
| `BANKGUARD_EFFORT` | `medium` | `low` / `medium` / `high` / `xhigh` / `max` |
| `BANKGUARD_MAX_AGENT_STEPS` | `8` | Upper bound on agent loop iterations |
| `BANKGUARD_API_KEYS` | `dev-key-change-me` | Comma-separated API keys. If empty, auth is off (dev only). |
| `AUDIT_LOG_PATH` | *(empty)* | Persist the audit chain as JSON lines |
| `PORT` / `HOST` / `LOG_LEVEL` | `8080` / `0.0.0.0` / `info` | Server settings |

---

## Project structure

```
src/
├── agents/        orchestrator (Claude agent loop + offline planner), specialists, tools
├── api/           Fastify server, auth, validation, routes
├── audit/         hash-chained audit log
├── cases/         human-in-the-loop case manager (four-eyes)
├── data/          repository interface, in-memory store, synthetic seed data
├── domain/        zod schemas and domain types
├── engines/       fraud, AML, credit risk engines
├── security/      PII redaction, input guardrails
├── cli/demo.ts    end-to-end scenario walkthrough
└── index.ts       server entrypoint with graceful shutdown
tests/             vitest suites, including a mocked-Claude agent-loop test
```

## Roadmap to a bank deployment

- Swap `InMemoryBankRepository` for a core-banking or Postgres adapter (the interface is already isolated).
- Load real OFAC, UN and EU lists from a screening provider and calibrate thresholds on labelled alerts.
- Fit and validate the credit scorecard on portfolio data under your model-risk policy (SR 11-7).
- Write the audit chain to WORM storage and anchor periodic chain heads externally.
- Replace API keys with OIDC/mTLS and role-based access (analyst, approver, auditor).
- Add OpenTelemetry tracing and an evaluation suite for agent answers.

## Disclaimer

All customers, accounts, transactions and watchlist entries are synthetic. The thresholds and coefficients are for illustration only. This is a reference implementation and is not certified for regulatory use without independent validation.

## License

MIT © Thaniga1411
