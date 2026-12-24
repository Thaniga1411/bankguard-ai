import type { Account, RiskLevel, RiskSignal, Transaction } from "../domain/types.js";

export interface FraudAssessment {
  transactionId: string;
  score: number; // 0..100
  level: RiskLevel;
  recommendedAction: "approve" | "step_up_auth" | "hold_for_review" | "decline";
  signals: RiskSignal[];
}

const HIGH_RISK_MCC = new Set(["4829", "6051", "7995", "5967", "6211"]); // money transfer, crypto/quasi-cash, gambling, direct marketing, securities
const HOUR = 3_600_000;

function mean(xs: number[]) {
  return xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1);
}

function stdDev(xs: number[]) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

export function levelFromScore(score: number): RiskLevel {
  if (score >= 80) return "critical";
  if (score >= 55) return "high";
  if (score >= 30) return "medium";
  return "low";
}

/**
 * Explainable fraud scoring. Every point of the score traces back to a named signal,
 * which is what model-risk and audit teams need (SR 11-7 style explainability).
 */
export function assessFraud(tx: Transaction, account: Account, history: Transaction[]): FraudAssessment {
  const signals: RiskSignal[] = [];
  const prior = history.filter((h) => h.id !== tx.id && Date.parse(h.timestamp) < Date.parse(tx.timestamp));
  const amounts = prior.map((h) => h.amount);

  // 1. Amount anomaly vs. the account's own baseline.
  if (amounts.length >= 5) {
    const m = mean(amounts);
    const sd = stdDev(amounts) || m * 0.25 || 1;
    const z = (tx.amount - m) / sd;
    if (z > 6) signals.push({ code: "AMOUNT_EXTREME", description: `Amount is ${z.toFixed(1)} std devs above account baseline (${m.toFixed(2)})`, weight: 35 });
    else if (z > 3) signals.push({ code: "AMOUNT_ANOMALY", description: `Amount is ${z.toFixed(1)} std devs above account baseline`, weight: 20 });
  } else if (tx.amount > 5_000) {
    signals.push({ code: "THIN_HISTORY_LARGE_AMOUNT", description: "Large amount on account with little history", weight: 15 });
  }

  // 2. Velocity: number of transactions in the past hour.
  const txTime = Date.parse(tx.timestamp);
  const lastHour = prior.filter((h) => txTime - Date.parse(h.timestamp) <= HOUR);
  if (lastHour.length >= 5) signals.push({ code: "VELOCITY_SPIKE", description: `${lastHour.length} transactions in the previous hour`, weight: 20 });

  // 3. Geography.
  if (tx.country !== account.homeCountry) {
    signals.push({ code: "FOREIGN_LOCATION", description: `Transaction country ${tx.country} differs from home country ${account.homeCountry}`, weight: 12 });
    const lastDomestic = [...prior].reverse().find((h) => h.country === account.homeCountry);
    if (lastDomestic && txTime - Date.parse(lastDomestic.timestamp) < 2 * HOUR && tx.channel === "card_present") {
      signals.push({ code: "IMPOSSIBLE_TRAVEL", description: "Card-present abroad within 2h of a domestic transaction", weight: 30 });
    }
  }

  // 4. Device.
  if (tx.deviceId && !account.knownDevices.includes(tx.deviceId)) {
    signals.push({ code: "NEW_DEVICE", description: `Unrecognised device ${tx.deviceId}`, weight: 15 });
  }

  // 5. Merchant category & channel.
  if (tx.merchantCategory && HIGH_RISK_MCC.has(tx.merchantCategory)) {
    signals.push({ code: "HIGH_RISK_MCC", description: `High-risk merchant category ${tx.merchantCategory}`, weight: 12 });
  }
  if (tx.channel === "card_not_present" && tx.deviceId && !account.knownDevices.includes(tx.deviceId)) {
    signals.push({ code: "CNP_NEW_DEVICE", description: "Card-not-present from an unknown device", weight: 8 });
  }

  // 6. Night-time (UTC 01:00-05:00) high value.
  const hour = new Date(tx.timestamp).getUTCHours();
  if (hour >= 1 && hour < 5 && tx.amount > 1_000) {
    signals.push({ code: "ODD_HOURS", description: "High-value transaction during unusual hours", weight: 6 });
  }

  // 7. Draining the account.
  if (account.type !== "credit_card" && account.balance > 0 && tx.amount >= account.balance * 0.9) {
    signals.push({ code: "ACCOUNT_DRAIN", description: "Transaction would drain >=90% of available balance", weight: 15 });
  }

  if (account.status !== "active") {
    signals.push({ code: "ACCOUNT_NOT_ACTIVE", description: `Account status is ${account.status}`, weight: 100 });
  }

  const score = Math.min(100, signals.reduce((a, s) => a + s.weight, 0));
  const level = levelFromScore(score);
  const recommendedAction =
    level === "critical" ? "decline" : level === "high" ? "hold_for_review" : level === "medium" ? "step_up_auth" : "approve";

  return { transactionId: tx.id, score, level, recommendedAction, signals };
}
