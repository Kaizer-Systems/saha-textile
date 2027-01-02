import { firstValueFrom } from 'rxjs';

import type { LedgerGateway } from '@core/accounts/ledger.gateway';
import type { ChartOfAccounts, Ledger, PersonChart } from '@saha-textile/contracts';

const CASH_OR_BANK = ['cash_in_hand', 'bank_accounts', 'bank_od'];
const BANK = ['bank_accounts', 'bank_od'];
const CASH = ['cash_in_hand'];

/** Active ledgers whose group, or a group above it, has one of these system keys. */
function ledgersUnder(chart: ChartOfAccounts | undefined, keys: readonly string[]): Ledger[] {
	if (!chart) return [];
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const isUnder = (groupId: string | null): boolean => {
		const group = groupId ? groups.get(groupId) : undefined;
		if (!group) return false;
		return keys.includes(group.systemKey ?? '') || isUnder(group.parentId);
	};
	return chart.ledgers.filter((l) => l.active && isUnder(l.groupId));
}

/** Money can be paid out of these: active ledgers whose group, or a group above it, is cash in hand or a bank. */
export function cashAndBankLedgers(chart: ChartOfAccounts | undefined): Ledger[] {
	return ledgersUnder(chart, CASH_OR_BANK);
}

/** A bank transfer, UPI or cheque is paid from one of these (D3's "Paid from" when the books have several). */
export function bankLedgers(chart: ChartOfAccounts | undefined): Ledger[] {
	return ledgersUnder(chart, BANK);
}

/** Cash is paid from one of these: the Cash ledger and each store's cash box ("Paid from" when the books have several). */
export function cashLedgers(chart: ChartOfAccounts | undefined): Ledger[] {
	return ledgersUnder(chart, CASH);
}

/**
 * The accounts this person may pay money back from, cash and bank apart: a cash box of a location they don't work at is
 * left out, as the server refuses it on save (R4-18). `cashElsewhere`: every cash ledger of the books is such a box.
 * Money that comes in may go to any of them, so those pop-ups list `cashAndBankLedgers`.
 */
export function ledgersToPayFrom(chart: PersonChart | undefined): {
	payFrom: Ledger[];
	cash: Ledger[];
	bank: Ledger[];
	cashElsewhere: boolean;
} {
	const others = chart?.othersCashBoxes ?? [];
	const payFrom = cashAndBankLedgers(chart).filter((ledger) => !others.includes(ledger.id));
	const bank = bankLedgers(chart);
	const cash = payFrom.filter((ledger) => !bank.includes(ledger));
	return { payFrom, cash, bank, cashElsewhere: !cash.length && cashLedgers(chart).length > 0 };
}

/**
 * Who may read the accounts money is paid from, as `GET /admin/accounts/chart` asks: See the books, or a permission
 * whose own form lists them (See payroll, Record payments made to suppliers, Settle purchase returns, Give money back).
 */
const READERS: readonly string[] = [
	'accounts.index',
	'payroll.index',
	'purchase.payment',
	'purchase_return.settle',
	'refund.action',
];
export const mayReadPayingLedgers = (held: readonly string[]): boolean => READERS.some((code) => held.includes(code));

/** The name of each account money is paid from, by its id; empty for a person who may not read them, or when the read fails. */
export async function payingLedgerNames(
	gateway: Pick<LedgerGateway, 'chart'>,
	held: readonly string[],
): Promise<Readonly<Record<string, string>>> {
	if (!mayReadPayingLedgers(held)) return {};
	const chart = await firstValueFrom(gateway.chart()).catch(() => undefined);
	return Object.fromEntries((chart?.ledgers ?? []).map((ledger) => [ledger.id, ledger.name]));
}

/** Why a pop-up has no account to pay from: the person may not read them, the read failed, or the books have none. */
export type NoLedgers = 'not_allowed' | 'failed' | 'none';
/** The same for cash, which may also be only in cash boxes of locations the person doesn't work at. */
export type NoCash = NoLedgers | 'none_here';
/** What a pop-up says for each. */
export const NO_LEDGERS_WORDS: Readonly<Record<NoCash, string>> = {
	not_allowed: 'rf_ledgers_not_allowed',
	failed: 'rf_ledgers_failed',
	none: 'rf_ledgers_none',
	none_here: 'cash_problem_cash_box_none_here',
};

/**
 * The accounts money is given back from, for every pop-up that gives it back: cash ledgers for cash, bank and overdraft
 * ledgers for the other ways, `payFrom` for both, and what to say where a way has none (`NO_LEDGERS_WORDS`): `why`, and
 * `whyCash` for cash. Someone who may not read them is told so without asking the server. `all`: every cash and bank
 * ledger, for money that comes in.
 */
export async function readPayingLedgers(
	gateway: Pick<LedgerGateway, 'chart'>,
	held: readonly string[],
): Promise<{
	all: Ledger[];
	payFrom: Ledger[];
	cash: Ledger[];
	bank: Ledger[];
	why: NoLedgers;
	whyCash: NoCash;
}> {
	if (!mayReadPayingLedgers(held))
		return { all: [], payFrom: [], cash: [], bank: [], why: 'not_allowed', whyCash: 'not_allowed' };
	const chart = await firstValueFrom(gateway.chart()).catch(() => undefined);
	const { cashElsewhere, ...own } = ledgersToPayFrom(chart);
	const why = chart ? 'none' : 'failed';
	return { all: cashAndBankLedgers(chart), ...own, why, whyCash: cashElsewhere ? 'none_here' : why };
}
