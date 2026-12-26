import { booksFactsOf, proposeBooksStart } from '@saha-textile/core-domain';

import { MongoBooksImportRepository } from '../repositories/books-import.repository';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoGeneralLedgerRepository } from '../repositories/ledger.repository';

/**
 * Migration 0096. Opening balances brought in from another program sit on the day before the books start. A company
 * that brought them in with no books start day set was given the first day of that day's own month instead, a month
 * early (balances of 31 March gave 1 March, not 1 April), and the right day could not be set afterwards. The day is
 * worked out rightly now, and can be moved. This step compares the day set with the start day typed on the import that
 * stands, or with the day the books themselves give, and names a day that differs for a person to correct on Settings ›
 * Company. The first GSTR-3B, the year close and every date rule read that day.
 *
 * It changes nothing: a day somebody may have set on purpose is never moved by itself.
 *
 * Safe to run twice: it only reads.
 */
export async function compareBooksStartWithImport(): Promise<string> {
	const profile = await new MongoCompanyRepository().getProfile();
	const set = profile?.booksStartOn;
	if (!set) return 'no books start day is set yet: Settings › Company asks for it';
	const confirmed = profile.booksStartConfirmedAt ? '' : ', which nobody has confirmed';
	const [standing] = (await new MongoBooksImportRepository().list()).filter((entry) => !entry.undoneAt);
	if (standing && standing.startOn !== set)
		return `FOR A PERSON: Settings › Company says the books start on ${set}${confirmed}, but the opening balances were brought in for books starting on ${standing.startOn}. Set the right day there. Nothing was changed`;
	const { proposed, basis } = proposeBooksStart(booksFactsOf(await new MongoGeneralLedgerRepository().postedDays()));
	if (!standing && confirmed && basis === 'opening_balances' && proposed && proposed !== set)
		return `FOR A PERSON: Settings › Company says the books start on ${set}${confirmed}; the opening balances give ${proposed}. Set the right day there. Nothing was changed`;
	return `the books start on ${set}${confirmed}, as the opening balances have it`;
}
