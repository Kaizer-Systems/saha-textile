import type { BankImport, BankLayout, BankLine, BankLineQuery, MatchRule } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Bank statements (accounts brief BA4–BA7): saved layouts, imported lines, and each import. */
export interface BankStatementRepository {
	layouts(context?: TransactionContext): Promise<BankLayout[]>;
	saveLayout(layout: BankLayout, context?: TransactionContext): Promise<void>;
	insertLines(lines: readonly BankLine[], context?: TransactionContext): Promise<void>;
	insertImport(entry: BankImport, context?: TransactionContext): Promise<void>;
	lines(
		bankAccountId: string,
		query: BankLineQuery,
	): Promise<{ items: BankLine[]; total: number; counts: Record<string, number> }>;
	/** Per account: the last statement day and the lines still to match (BA1). */
	summary(): Promise<Record<string, { lastDate: string | null; toMatch: number }>>;
	/** BA10: the rules saved (the app's own ones only once changed), in the order they are tried in. */
	rules(context?: TransactionContext): Promise<MatchRule[]>;
	saveRule(rule: MatchRule, context?: TransactionContext): Promise<void>;
	line(id: string, context?: TransactionContext): Promise<BankLine | null>;
	saveLine(line: BankLine, context?: TransactionContext): Promise<void>;
	/**
	 * V-15: a statement line taken out (imported by mistake); the books never held it. Only while it isn't matched:
	 * false, and nothing is taken out, when somebody matched it meanwhile or it is gone already.
	 */
	removeLine(id: string, context?: TransactionContext): Promise<boolean>;
	/**
	 * Every line of the account in the period, however many there are, oldest first (BA7 works them all): a list cut
	 * short would leave the newest lines out of what is reconciled. `open`: only the lines not accepted yet.
	 */
	inPeriod(bankAccountId: string, from: string, to: string, open?: boolean): Promise<BankLine[]>;
	/** BA9: the account's statement lines to a day, added up: money in less money out, and the entries accepted ones hold. */
	statementTo(bankAccountId: string, day: string): Promise<{ netPaise: number; clearedIds: Set<string> }>;
	/** The account's first statement line, where reconciling starts (BA9). */
	earliestLine(bankAccountId: string): Promise<BankLine | null>;
	importById(id: string): Promise<BankImport | null>;
	/** Entries already held by the account's lines in these states, so no other line is offered them. */
	heldVoucherIds(bankAccountId: string, statuses: readonly BankLine['status'][]): Promise<Set<string>>;
	/**
	 * Whether another accepted line of the same account holds one of these entries, read in the caller's transaction.
	 * Asked after `claimForBankLine` took the entries, so two lines never end up with one entry.
	 */
	heldByAnother(
		line: Pick<BankLine, 'id' | 'bankAccountId'>,
		voucherIds: readonly string[],
		context: TransactionContext,
	): Promise<boolean>;
	/** Brief 26 revision 8 (E3): the day of the accepted bank line that holds each of these entries, for those matched. */
	acceptedDays(voucherIds: readonly string[]): Promise<Map<string, string>>;
	/** Copy-check fix 7: the accepted lines, on any account, whose match holds this entry (read in the transaction). */
	linesHolding(voucherId: string, context?: TransactionContext): Promise<BankLine[]>;
}
