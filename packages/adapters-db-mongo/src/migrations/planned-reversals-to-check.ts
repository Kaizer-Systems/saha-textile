import type { JournalLine, JournalVoucher } from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';

import { JournalVoucherModel } from '../models/ledger.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { MongoGeneralLedgerRepository } from '../repositories/ledger.repository';

/** What an entry leaves on each ledger at each location, debits less credits. */
function effect(lines: readonly Pick<JournalLine, 'ledgerId' | 'locationId' | 'debitPaise' | 'creditPaise'>[]) {
	const left = new Map<string, number>();
	for (const line of lines) {
		const at = `${line.ledgerId}@${line.locationId}`;
		left.set(at, (left.get(at) ?? 0) + line.debitPaise - line.creditPaise);
	}
	return left;
}

/** The number of an entry typed by hand since that undoes this voucher to the rupee; null when there is none. */
async function undoneByHand(voucher: JournalVoucher): Promise<string | null> {
	const since = await JournalVoucherModel.find({
		totalPaise: voucher.totalPaise,
		date: { $gte: voucher.date },
		source: null,
		reversalOfId: null,
	})
		.sort({ date: 1, number: 1 })
		.lean<AggregateDoc[]>()
		.exec();
	const due = effect(voucher.lines);
	const opposite = since.find((doc) => {
		const other = effect(doc.lines as JournalLine[]);
		return other.size === due.size && [...due].every(([at, paise]) => other.get(at) === -paise);
	});
	return opposite ? String(opposite.number) : null;
}

/**
 * Migration 0098 (audit IB-3). A voucher may name the day it reverses itself ("Reverse on"), and nothing posted that
 * reversal; the timed job "Planned reversals" does now, and on its first round it reverses every voucher whose day has
 * gone by. This step names those vouchers before it runs, and says of each whether somebody typed the opposite entry by
 * hand meanwhile: there the job's reversal would undo it a second time, and a person reverses the entry typed by hand.
 *
 * It changes nothing: no voucher, ledger or month.
 *
 * Safe to run twice: it only reads.
 */
export async function listPlannedReversalsNotMade(now = new Date()): Promise<string> {
	const due = await new MongoGeneralLedgerRepository().dueReversals(istDay(now));
	if (!due.length) return 'no voucher waits for a planned reversal';
	const waiting: string[] = [];
	const typed: string[] = [];
	for (const voucher of due) {
		const name = `${voucher.number} (to reverse on ${voucher.reverseOn})`;
		const other = await undoneByHand(voucher);
		if (other) typed.push(`${name} by ${other}`);
		else waiting.push(name);
	}
	return [
		waiting.length
			? `the timed job "Planned reversals" reverses these on its next round: ${waiting.join('; ')}`
			: '',
		typed.length
			? `FOR A PERSON: these look undone by hand already: ${typed.join('; ')}. The job reverses them too, so reverse the entry typed by hand (Accounts › Vouchers)`
			: '',
		'Nothing was changed',
	]
		.filter(Boolean)
		.join('. ');
}
