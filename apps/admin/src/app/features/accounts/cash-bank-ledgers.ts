import { firstValueFrom } from 'rxjs';

import type { LedgerGateway } from '@core/accounts/ledger.gateway';
import type { ChartOfAccounts, Ledger } from '@saha-textile/contracts';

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
 * Who may read the accounts money is paid from, as `GET /admin/accounts/chart` asks: See the books, or a permission
 * whose own pay form lists them (See payroll, Record payments made to suppliers, Give money back).
 */
const READERS: readonly string[] = ['accounts.index', 'payroll.index', 'purchase.payment', 'refund.action'];
export const mayReadPayingLedgers = (held: readonly string[]): boolean => READERS.some((code) => held.includes(code));

/** Why a pop-up has no account to pay from: the person may not read them, the read failed, or the books have none. */
export type NoLedgers = 'not_allowed' | 'failed' | 'none';

/**
 * The accounts money is given back from, for every pop-up that gives it back: cash ledgers for cash, bank and overdraft
 * ledgers for the other ways, and what to say (`rf_ledgers_<why>`) where a way has none. Someone who may not read them
 * is told so without asking the server.
 */
export async function readPayingLedgers(
	gateway: Pick<LedgerGateway, 'chart'>,
	held: readonly string[],
): Promise<{ all: Ledger[]; cash: Ledger[]; bank: Ledger[]; why: NoLedgers }> {
	if (!mayReadPayingLedgers(held)) return { all: [], cash: [], bank: [], why: 'not_allowed' };
	const chart = await firstValueFrom(gateway.chart()).catch(() => undefined);
	const all = cashAndBankLedgers(chart);
	const bank = bankLedgers(chart);
	return { all, cash: all.filter((ledger) => !bank.includes(ledger)), bank, why: chart ? 'none' : 'failed' };
}
