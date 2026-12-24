import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.js";
import { loadConfig } from "../src/config.js";

const config = { ...loadConfig({}), apiKeys: ["test-key"], logLevel: "silent" as const, llmEnabled: false };
const { app } = await buildApp(config);
const auth = { "x-api-key": "test-key" };
afterAll(() => app.close());

describe("HTTP API", () => {
  it("keeps /health public and requires an API key for /v1", async () => {
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/v1/cases" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/v1/cases", headers: { "x-api-key": "wrong" } })).statusCode).toBe(401);
  });

  it("validates fraud scoring payloads", async () => {
    const bad = await app.inject({ method: "POST", url: "/v1/fraud/score", headers: auth, payload: { transaction: { id: "x" } } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({
      method: "POST",
      url: "/v1/fraud/score",
      headers: auth,
      payload: {
        transaction: {
          id: "TX-API",
          accountId: "ACC-2001",
          amount: 50,
          currency: "USD",
          timestamp: new Date().toISOString(),
          channel: "card_present",
          country: "US",
          deviceId: "dev-asha-iphone",
        },
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().level).toBe("low");
  });

  it("runs the agent, case, approval and audit flow", async () => {
    const q = await app.inject({ method: "POST", url: "/v1/agent/query", headers: auth, payload: { query: "AML screening for CUST-1003" } });
    const caseId = q.json().casesOpened[0];
    expect(caseId).toBeTruthy();

    const pending = await app.inject({ method: "GET", url: "/v1/cases?status=pending_review", headers: auth });
    expect(pending.json().cases.map((c: { id: string }) => c.id)).toContain(caseId);

    const decision = { approve: true, reviewer: "bsa-officer" };
    const decided = await app.inject({ method: "POST", url: `/v1/cases/${caseId}/decision`, headers: auth, payload: decision });
    expect(decided.json().status).toBe("approved");
    const again = await app.inject({ method: "POST", url: `/v1/cases/${caseId}/decision`, headers: auth, payload: decision });
    expect(again.statusCode).toBe(409);

    const verify = await app.inject({ method: "GET", url: "/v1/audit/verify", headers: auth });
    expect(verify.json().valid).toBe(true);
  });

  it("returns 404 for unknown customers", async () => {
    const r = await app.inject({ method: "POST", url: "/v1/aml/screen", headers: auth, payload: { customerId: "CUST-0000" } });
    expect(r.statusCode).toBe(404);
  });
});
