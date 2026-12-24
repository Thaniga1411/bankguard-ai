import { describe, expect, it } from "vitest";
import { createSeededRepository } from "../src/data/seed.js";
import { assessAml, jaroWinkler, screenName } from "../src/engines/aml.js";
import { assessCredit } from "../src/engines/credit.js";
import { assessFraud } from "../src/engines/fraud.js";
import type { CreditApplication, Transaction } from "../src/domain/types.js";

const repo = createSeededRepository();
const account = repo.getAccount("ACC-2001")!;
const history = repo.transactionsForAccount("ACC-2001");

const baseTx: Transaction = {
  id: "TX-T-1",
  accountId: "ACC-2001",
  amount: 60,
  currency: "USD",
  timestamp: new Date().toISOString(),
  channel: "card_present",
  merchantName: "FreshMart",
  merchantCategory: "5411",
  country: "US",
  deviceId: "dev-asha-iphone",
};

describe("fraud engine", () => {
  it("approves a transaction consistent with the baseline", () => {
    const r = assessFraud(baseTx, account, history);
    expect(r.level).toBe("low");
    expect(r.recommendedAction).toBe("approve");
  });

  it("flags a large foreign CNP purchase from a new device as critical", () => {
    const r = assessFraud(
      { ...baseTx, amount: 7_900, channel: "card_not_present", country: "RO", deviceId: "dev-x", merchantCategory: "6051" },
      account,
      history,
    );
    expect(r.level).toBe("critical");
    expect(r.signals.map((s) => s.code)).toEqual(expect.arrayContaining(["AMOUNT_EXTREME", "FOREIGN_LOCATION", "NEW_DEVICE", "HIGH_RISK_MCC"]));
  });

  it("detects velocity spikes", () => {
    const now = Date.now();
    const burst = Array.from({ length: 6 }, (_, i) => ({ ...baseTx, id: `B${i}`, timestamp: new Date(now - (i + 1) * 60_000).toISOString() }));
    const r = assessFraud(baseTx, account, [...history, ...burst]);
    expect(r.signals.some((s) => s.code === "VELOCITY_SPIKE")).toBe(true);
  });

  it("bounds the score to 100", () => {
    const r = assessFraud(
      { ...baseTx, amount: 1e7, country: "RO", deviceId: "x", merchantCategory: "7995", channel: "card_not_present" },
      { ...account, status: "frozen" },
      history,
    );
    expect(r.score).toBe(100);
  });
});

describe("AML engine", () => {
  it("Jaro-Winkler handles near-matches", () => {
    expect(jaroWinkler("martha", "marhta")).toBeGreaterThan(0.95);
    expect(jaroWinkler("abc", "xyz")).toBe(0);
  });

  it("screens names with fuzzy matching and normalisation", () => {
    expect(screenName("GOLDEN CRESCENT EXPORTS LTD")[0]?.listedName).toBe("Golden Crescent Exports");
    expect(screenName("Viktor Petrovich Kalashnick")).toHaveLength(1);
    expect(screenName("Asha Raman")).toHaveLength(0);
  });

  it("detects structuring for the seeded business customer", () => {
    const r = assessAml(repo.getCustomer("CUST-1003")!, repo.transactionsForAccount("ACC-2004"));
    expect(r.signals.map((s) => s.code)).toContain("STRUCTURING");
    expect(r.sarRecommended).toBe(true);
  });

  it("rates a clean retail customer as low risk", () => {
    const r = assessAml(repo.getCustomer("CUST-1001")!, repo.transactionsForAccount("ACC-2001"));
    expect(r.level).toBe("low");
    expect(r.sarRecommended).toBe(false);
  });
});

describe("credit engine", () => {
  const strong: CreditApplication = {
    customerId: "CUST-1001",
    requestedAmount: 10_000,
    termMonths: 36,
    annualIncome: 120_000,
    monthlyDebtPayments: 500,
    creditUtilization: 0.15,
    delinquenciesLast24m: 0,
    creditHistoryYears: 12,
    employmentYears: 8,
    purpose: "auto",
  };

  it("approves a strong applicant", () => {
    const r = assessCredit(strong);
    expect(["A", "B"]).toContain(r.riskGrade);
    expect(r.decision).toBe("approve");
  });

  it("declines a stretched applicant with ordered reason codes", () => {
    const r = assessCredit({
      ...strong,
      annualIncome: 30_000,
      monthlyDebtPayments: 1_400,
      creditUtilization: 0.95,
      delinquenciesLast24m: 3,
      requestedAmount: 40_000,
      creditHistoryYears: 1,
    });
    expect(r.decision).toBe("decline");
    expect(r.reasonCodes[0]?.code).toBe("HIGH_DTI");
    expect(r.reasonCodes.map((s) => s.code)).toEqual(expect.arrayContaining(["HIGH_UTILIZATION", "RECENT_DELINQUENCY"]));
  });

  it("PD is monotonic in delinquencies", () => {
    const pds = [0, 1, 2, 3].map((d) => assessCredit({ ...strong, delinquenciesLast24m: d }).probabilityOfDefault);
    expect([...pds].sort((a, b) => a - b)).toEqual(pds);
  });
});
