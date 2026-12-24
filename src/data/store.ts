import type { Account, Customer, Transaction } from "../domain/types.js";

/**
 * In-memory repository. The interface is deliberately narrow so it can be swapped
 * for a Postgres / core-banking adapter without touching engines or agents.
 */
export interface BankRepository {
  getCustomer(id: string): Customer | undefined;
  getAccount(id: string): Account | undefined;
  accountsForCustomer(customerId: string): Account[];
  transactionsForAccount(accountId: string, sinceMs?: number): Transaction[];
  addTransaction(tx: Transaction): void;
  setAccountStatus(accountId: string, status: Account["status"]): void;
}

export class InMemoryBankRepository implements BankRepository {
  private customers = new Map<string, Customer>();
  private accounts = new Map<string, Account>();
  private transactions = new Map<string, Transaction[]>();

  constructor(seed?: { customers: Customer[]; accounts: Account[]; transactions: Transaction[] }) {
    seed?.customers.forEach((c) => this.customers.set(c.id, c));
    seed?.accounts.forEach((a) => this.accounts.set(a.id, a));
    seed?.transactions.forEach((t) => this.addTransaction(t));
  }

  getCustomer(id: string) {
    return this.customers.get(id);
  }

  getAccount(id: string) {
    return this.accounts.get(id);
  }

  accountsForCustomer(customerId: string) {
    return [...this.accounts.values()].filter((a) => a.customerId === customerId);
  }

  transactionsForAccount(accountId: string, sinceMs?: number) {
    const all = this.transactions.get(accountId) ?? [];
    if (sinceMs === undefined) return [...all];
    return all.filter((t) => Date.parse(t.timestamp) >= sinceMs);
  }

  addTransaction(tx: Transaction) {
    const list = this.transactions.get(tx.accountId) ?? [];
    if (list.some((t) => t.id === tx.id)) return;
    list.push(tx);
    list.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    this.transactions.set(tx.accountId, list);
  }

  setAccountStatus(accountId: string, status: Account["status"]) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error(`Unknown account ${accountId}`);
    acc.status = status;
  }
}
