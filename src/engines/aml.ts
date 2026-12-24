import type { Customer, RiskLevel, RiskSignal, Transaction } from "../domain/types.js";
import { levelFromScore } from "./fraud.js";

/** Illustrative watchlist. Production deployments load OFAC/UN/EU lists from a screening provider. */
export const SANCTIONS_LIST = [
  { name: "Viktor Petrovich Kalashnik", program: "DEMO-SDN" },
  { name: "Golden Crescent Exports", program: "DEMO-SDN" },
  { name: "Orion Maritime Holdings", program: "DEMO-SSI" },
];

/** Illustrative high-risk jurisdictions (FATF-style grey/black list placeholder). */
export const HIGH_RISK_JURISDICTIONS = new Set(["KP", "IR", "MM"]);

export const CTR_THRESHOLD = 10_000;
const DAY = 86_400_000;

export function normalizeName(name: string) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\b(llc|ltd|inc|co|corp|plc|sa|gmbh)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Jaro-Winkler similarity in [0,1]. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aM = new Array<boolean>(a.length).fill(false);
  const bM = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (bM[j] || a[i] !== b[j]) continue;
      aM[i] = bM[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aM[i]) continue;
    while (!bM[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

export interface SanctionsHit {
  listedName: string;
  program: string;
  similarity: number;
}

export function screenName(name: string, threshold = 0.9): SanctionsHit[] {
  const n = normalizeName(name);
  return SANCTIONS_LIST.map((e) => ({ listedName: e.name, program: e.program, similarity: jaroWinkler(n, normalizeName(e.name)) }))
    .filter((h) => h.similarity >= threshold)
    .sort((x, y) => y.similarity - x.similarity);
}

export interface AmlAssessment {
  customerId: string;
  score: number;
  level: RiskLevel;
  signals: RiskSignal[];
  sanctionsHits: SanctionsHit[];
  sarRecommended: boolean;
  ctrRequired: boolean;
}

export function assessAml(customer: Customer, transactions: Transaction[], now = Date.now()): AmlAssessment {
  const signals: RiskSignal[] = [];
  const recent = transactions.filter((t) => now - Date.parse(t.timestamp) <= 30 * DAY);

  // Sanctions screening on the customer and every counterparty.
  const sanctionsHits = [
    ...screenName(customer.fullName),
    ...recent.flatMap((t) => (t.counterpartyName ? screenName(t.counterpartyName) : [])),
  ];
  if (sanctionsHits.length) {
    signals.push({ code: "SANCTIONS_MATCH", description: `Potential sanctions match: ${sanctionsHits.map((h) => h.listedName).join(", ")}`, weight: 100 });
  }

  // Structuring: >=3 transactions between 80% and 100% of the CTR threshold within 7 days.
  const nearThreshold = recent.filter(
    (t) => t.amount >= CTR_THRESHOLD * 0.8 && t.amount < CTR_THRESHOLD && now - Date.parse(t.timestamp) <= 7 * DAY,
  );
  if (nearThreshold.length >= 3) {
    signals.push({
      code: "STRUCTURING",
      description: `${nearThreshold.length} transactions just below the $${CTR_THRESHOLD.toLocaleString()} reporting threshold in 7 days`,
      weight: 45,
    });
  }

  const ctrRequired = recent.some((t) => t.amount >= CTR_THRESHOLD && (t.channel === "atm" || t.counterpartyName?.toLowerCase().includes("cash")));

  const highRiskCountries = new Set(
    recent.flatMap((t) => [t.country, t.counterpartyCountry]).filter((c): c is string => !!c && HIGH_RISK_JURISDICTIONS.has(c)),
  );
  if (highRiskCountries.size) {
    signals.push({ code: "HIGH_RISK_JURISDICTION", description: `Activity involving ${[...highRiskCountries].join(", ")}`, weight: 30 });
  }

  if (customer.pep) signals.push({ code: "PEP", description: "Customer is a politically exposed person", weight: 15 });
  if (customer.kycStatus !== "verified") signals.push({ code: "KYC_INCOMPLETE", description: `KYC status: ${customer.kycStatus}`, weight: 15 });

  const accountAgeDays = (now - Date.parse(customer.createdAt)) / DAY;
  const volume = recent.reduce((a, t) => a + t.amount, 0);
  if (accountAgeDays < 90 && volume > 25_000) {
    signals.push({ code: "NEW_RELATIONSHIP_HIGH_VOLUME", description: `$${volume.toFixed(0)} moved in 30d on a ${accountAgeDays.toFixed(0)}-day-old relationship`, weight: 20 });
  }

  const score = Math.min(100, signals.reduce((a, s) => a + s.weight, 0));
  const level = levelFromScore(score);
  return {
    customerId: customer.id,
    score,
    level,
    signals,
    sanctionsHits,
    sarRecommended: sanctionsHits.length > 0 || level === "high" || level === "critical",
    ctrRequired,
  };
}
