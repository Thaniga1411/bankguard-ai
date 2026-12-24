import type { Account, Customer, Transaction } from "../domain/types.js";
import { InMemoryBankRepository } from "./store.js";

/** Synthetic demo data. No real people or accounts. */
export function seedData(now = Date.now()) {
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const DAY = 86_400_000;
  const HOUR = 3_600_000;

  const customers: Customer[] = [
    {
      id: "CUST-1001",
      fullName: "Asha Raman",
      email: "asha.raman@example.com",
      phone: "+1-555-0101",
      dateOfBirth: "1988-04-12",
      country: "US",
      kycStatus: "verified",
      pep: false,
      segment: "retail",
      createdAt: iso(900 * DAY),
    },
    {
      id: "CUST-1002",
      fullName: "Marco Vitale",
      email: "marco.v@example.com",
      phone: "+1-555-0102",
      dateOfBirth: "1975-09-30",
      country: "US",
      kycStatus: "verified",
      pep: true,
      segment: "premium",
      createdAt: iso(2000 * DAY),
    },
    {
      id: "CUST-1003",
      fullName: "Northwind Trading LLC",
      email: "ops@northwind.example.com",
      phone: "+1-555-0103",
      dateOfBirth: "2019-01-01",
      country: "US",
      kycStatus: "pending",
      pep: false,
      segment: "business",
      createdAt: iso(40 * DAY),
    },
  ];

  const accounts: Account[] = [
    { id: "ACC-2001", customerId: "CUST-1001", type: "checking", balance: 8_420.55, currency: "USD", status: "active", homeCountry: "US", knownDevices: ["dev-asha-iphone"], openedAt: iso(900 * DAY) },
    { id: "ACC-2002", customerId: "CUST-1001", type: "credit_card", balance: -1_210.0, currency: "USD", status: "active", homeCountry: "US", knownDevices: ["dev-asha-iphone"], openedAt: iso(600 * DAY) },
    { id: "ACC-2003", customerId: "CUST-1002", type: "checking", balance: 152_300.0, currency: "USD", status: "active", homeCountry: "US", knownDevices: ["dev-marco-mac"], openedAt: iso(2000 * DAY) },
    { id: "ACC-2004", customerId: "CUST-1003", type: "checking", balance: 47_900.0, currency: "USD", status: "active", homeCountry: "US", knownDevices: ["dev-nw-01"], openedAt: iso(40 * DAY) },
  ];

  const transactions: Transaction[] = [];
  // Normal history for Asha: groceries, fuel, subscriptions.
  for (let d = 60; d >= 1; d--) {
    transactions.push({
      id: `TX-A-${d}`,
      accountId: "ACC-2001",
      amount: 25 + ((d * 37) % 90),
      currency: "USD",
      timestamp: iso(d * DAY),
      channel: d % 3 === 0 ? "card_not_present" : "card_present",
      merchantName: d % 3 === 0 ? "StreamFlix" : "FreshMart",
      merchantCategory: d % 3 === 0 ? "5815" : "5411",
      country: "US",
      deviceId: "dev-asha-iphone",
    });
  }
  // Structuring pattern for Northwind: repeated cash-like deposits just under 10k.
  [9_800, 9_650, 9_900, 9_700, 9_850].forEach((amount, i) => {
    transactions.push({
      id: `TX-N-${i}`,
      accountId: "ACC-2004",
      amount,
      currency: "USD",
      timestamp: iso((5 - i) * DAY + 2 * HOUR),
      channel: "ach",
      counterpartyName: "Cash Deposit Branch 14",
      country: "US",
    });
  });
  // Marco: wire history.
  transactions.push({
    id: "TX-M-1",
    accountId: "ACC-2003",
    amount: 25_000,
    currency: "USD",
    timestamp: iso(10 * DAY),
    channel: "wire",
    counterpartyName: "Vitale Family Trust",
    counterpartyCountry: "IT",
    country: "US",
  });

  return { customers, accounts, transactions };
}

export function createSeededRepository(now = Date.now()) {
  return new InMemoryBankRepository(seedData(now));
}
