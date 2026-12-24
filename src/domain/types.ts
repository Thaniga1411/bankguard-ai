import { z } from "zod";

export const ChannelSchema = z.enum(["card_present", "card_not_present", "wire", "ach", "atm", "p2p"]);

export const TransactionSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  amount: z.number().positive(),
  currency: z.string().length(3).default("USD"),
  timestamp: z.string().datetime(),
  channel: ChannelSchema,
  merchantName: z.string().optional(),
  merchantCategory: z.string().optional(),
  country: z.string().length(2),
  deviceId: z.string().optional(),
  counterpartyName: z.string().optional(),
  counterpartyCountry: z.string().length(2).optional(),
});
export type Transaction = z.infer<typeof TransactionSchema>;

export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface Customer {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  dateOfBirth: string;
  country: string;
  kycStatus: "verified" | "pending" | "failed";
  pep: boolean;
  segment: "retail" | "premium" | "business";
  createdAt: string;
}

export interface Account {
  id: string;
  customerId: string;
  type: "checking" | "savings" | "credit_card";
  balance: number;
  currency: string;
  status: "active" | "frozen" | "closed";
  homeCountry: string;
  knownDevices: string[];
  openedAt: string;
}

export const CreditApplicationSchema = z.object({
  customerId: z.string().min(1),
  requestedAmount: z.number().positive(),
  termMonths: z.number().int().min(3).max(360),
  annualIncome: z.number().nonnegative(),
  monthlyDebtPayments: z.number().nonnegative(),
  creditUtilization: z.number().min(0).max(1.5),
  delinquenciesLast24m: z.number().int().nonnegative(),
  creditHistoryYears: z.number().nonnegative(),
  employmentYears: z.number().nonnegative(),
  purpose: z.enum(["personal", "auto", "home", "business", "education", "debt_consolidation"]),
});
export type CreditApplication = z.infer<typeof CreditApplicationSchema>;

export interface RiskSignal {
  code: string;
  description: string;
  weight: number;
}
