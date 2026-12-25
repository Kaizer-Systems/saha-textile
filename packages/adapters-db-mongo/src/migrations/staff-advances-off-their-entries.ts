import type { JournalVoucher, PayrollAdvance } from '@saha-textile/contracts';
import { rolesOf, wasGiven } from '@saha-textile/core-domain';

import { MongoGeneralLedgerRepository } from '../repositories/ledger.repository';
import { MongoPayrollAdvanceRepository } from '../repositories/payroll.repository';

import { rupees } from './advances-read-wrongly';

/**
 * Migration 0139 (26 Dec 2026). An advance's entry could be reversed or edited on Accounts › Vouchers, which left the
 * person's record as it was: payroll went on taking back money the books no longer said was given. An advance is undone
 * on Payroll › Advances and loans now, record and books together, and its entry is refused there on its own.
 *
 * Every advance that stands and whose entry was reversed, or stands at another amount, is named for a person by the
 * entry's number, day and amount, never by whose it is. What is right depends on why the entry was changed and on what
 * payroll has taken since, so nothing is changed here. Safe to run twice: it only reads.
 */

/** How many advances the answer names. */
const NAMED = 10;

/** What an entry put on the ledgers that hold staff advances. */
function givenOn(voucher: JournalVoucher, ledgers: ReadonlySet<string>): number {
	return voucher.lines
		.filter((line) => ledgers.has(line.ledgerId))
		.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
}

const entry = (voucher: JournalVoucher, advance: PayrollAdvance) =>
	`${voucher.number} of ${advance.givenOn}, ${rupees(advance.amountPaise)}`;

const named = (rows: readonly string[]) =>
	`${rows.slice(0, NAMED).join('; ')}${rows.length > NAMED ? `; and ${rows.length - NAMED} more` : ''}`;

export async function listAdvancesOffTheirEntries(): Promise<string> {
	const books = new MongoGeneralLedgerRepository();
	const ledgers = new Set(
		(await books.chart()).ledgers.filter((ledger) => rolesOf(ledger).includes('staff_advance')).map(({ id }) => id),
	);
	const reversed: string[] = [];
	const changed: string[] = [];
	for (const advance of await new MongoPayrollAdvanceRepository().list()) {
		if (advance.undone || !wasGiven(advance)) continue;
		const standing = (await books.versionsOf(advance.voucherId)).find((version) => !version.supersededById);
		if (!standing) continue;
		const paise = givenOn(standing, ledgers);
		if (standing.reversedById) reversed.push(entry(standing, advance));
		else if (paise !== advance.amountPaise) changed.push(`${entry(standing, advance)}, now ${rupees(paise)}`);
	}
	if (!reversed.length && !changed.length) return 'every staff advance stands as its entry says';
	return [
		'FOR A PERSON: these staff advances no longer say what their entries in the books say, so payroll may take back money the books do not hold',
		...(reversed.length
			? [
					`reversed on the voucher page: ${named(reversed)}. If the advance was never given, undo it on Payroll › Advances and loans; if it was, give it to the books again with a journal`,
				]
			: []),
		...(changed.length
			? [
					`changed on the voucher page: ${named(changed)}. Correct “Advance still owed” on Payroll › Employees by the difference`,
				]
			: []),
		'Nothing was changed',
	].join('. ');
}
