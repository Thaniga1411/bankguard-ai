import type { CreditApplication, RiskSignal } from "../domain/types.js";

export interface CreditDecision {
  customerId: string;
  probabilityOfDefault: number; // 0..1
  riskGrade: "A" | "B" | "C" | "D" | "E";
  decision: "approve" | "approve_with_conditions" | "refer_to_underwriter" | "decline";
  debtToIncome: number;
  maxRecommendedAmount: number;
  indicativeApr: number;
  reasonCodes: RiskSignal[]; // adverse-action reasons (ECOA / Reg B style)
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Transparent logistic scorecard. Coefficients are illustrative and should be replaced by a
 * model fitted and validated on the institution's own portfolio.
 */
export function assessCredit(app: CreditApplication): CreditDecision {
  const monthlyIncome = app.annualIncome / 12;
  const rate = 0.11 / 12;
  const newPayment = (app.requestedAmount * rate) / (1 - (1 + rate) ** -app.termMonths);
  const dti = monthlyIncome > 0 ? (app.monthlyDebtPayments + newPayment) / monthlyIncome : 10;

  const reasons: RiskSignal[] = [];
  let logit = -3.2;

  const dtiTerm = 4.0 * Math.max(0, dti - 0.2);
  logit += dtiTerm;
  if (dti > 0.43) reasons.push({ code: "HIGH_DTI", description: `Debt-to-income ${(dti * 100).toFixed(0)}% exceeds 43%`, weight: dtiTerm });

  const utilTerm = 2.2 * Math.max(0, app.creditUtilization - 0.3);
  logit += utilTerm;
  if (app.creditUtilization > 0.5) reasons.push({ code: "HIGH_UTILIZATION", description: `Revolving utilisation ${(app.creditUtilization * 100).toFixed(0)}%`, weight: utilTerm });

  const delqTerm = 0.75 * app.delinquenciesLast24m;
  logit += delqTerm;
  if (app.delinquenciesLast24m > 0) reasons.push({ code: "RECENT_DELINQUENCY", description: `${app.delinquenciesLast24m} delinquencies in last 24 months`, weight: delqTerm });

  const histTerm = -0.12 * Math.min(app.creditHistoryYears, 15);
  logit += histTerm;
  if (app.creditHistoryYears < 2) reasons.push({ code: "SHORT_HISTORY", description: "Credit history shorter than 2 years", weight: 0.5 });

  logit += -0.08 * Math.min(app.employmentYears, 10);
  if (app.employmentYears < 1) reasons.push({ code: "SHORT_EMPLOYMENT", description: "Less than 1 year in current employment", weight: 0.3 });

  if (app.requestedAmount > app.annualIncome * 0.8) {
    logit += 0.6;
    reasons.push({ code: "AMOUNT_TO_INCOME", description: "Requested amount exceeds 80% of annual income", weight: 0.6 });
  }

  const pd = Number(sigmoid(logit).toFixed(4));
  const riskGrade = pd < 0.03 ? "A" : pd < 0.07 ? "B" : pd < 0.15 ? "C" : pd < 0.3 ? "D" : "E";
  const decision =
    riskGrade === "A" || riskGrade === "B"
      ? "approve"
      : riskGrade === "C"
        ? "approve_with_conditions"
        : riskGrade === "D"
          ? "refer_to_underwriter"
          : "decline";

  // Size the max affordable loan so that DTI stays at or below 40%.
  const affordablePayment = Math.max(0, monthlyIncome * 0.4 - app.monthlyDebtPayments);
  const maxRecommendedAmount = Math.round((affordablePayment * (1 - (1 + rate) ** -app.termMonths)) / rate);
  const indicativeApr = Number((0.065 + pd * 0.6).toFixed(4));

  reasons.sort((a, b) => b.weight - a.weight);
  return {
    customerId: app.customerId,
    probabilityOfDefault: pd,
    riskGrade,
    decision,
    debtToIncome: Number(dti.toFixed(4)),
    maxRecommendedAmount,
    indicativeApr,
    reasonCodes: reasons,
  };
}
