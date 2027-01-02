import type { GstRegistration, GstReturnDraft, GstReturnFiling, IssuedNumber } from '@saha-textile/contracts';
import {
	annualFiledOn,
	closedReturns,
	filingMonthOf,
	GST_LAW_SET,
	GST_YEAR_SET,
	gstReturnTurn,
	istDay,
	paperReturnMonths,
	termsOn,
	type TransactionContext,
} from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import { IssuedNumberModel } from '../models/issued-number.model';
import { MongoCashRepository } from '../repositories/cash.repository';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoGstReturnDraftRepository } from '../repositories/gst-draft.repository';
import { MongoGstReturnRepository } from '../repositories/ledger.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';
import { newestRules } from './reverse-charge-bills-to-check';

const NAMED = 50;

type Line = Pick<IssuedNumber, 'number' | 'issuedAt'> & { _id: string; day: string };

/** Whether a number was given after the GSTR-1 of its paper's own month took its figures: so that return misses it. */
function missedBy(
	line: Line,
	month: string,
	filings: readonly GstReturnFiling[],
	drafts: readonly GstReturnDraft[],
): boolean {
	return (
		// Worked out here: the figures are those of the approval.
		drafts.some(
			(d) => d.returnType === 'GSTR-1' && d.month === month && !!d.approvedAt && line.issuedAt > d.approvedAt,
		) ||
		// Filed outside: nothing keyed on a later day than the filing can be in it.
		filings.some(
			(f) =>
				f.returnType === 'GSTR-1' &&
				(f.month === month || f.months.includes(month)) &&
				istDay(line.issuedAt) > f.filedOn,
		)
	);
}

/** One GSTIN's challans, in one transaction that holds its turn: no return of it is closed meanwhile. */
async function reportOf(
	registration: GstRegistration,
	law: Awaited<ReturnType<typeof newestRules>>,
	today: string,
	context: TransactionContext,
): Promise<{ later: string[]; none: string[] }> {
	const session = sessionFrom(context) as ClientSession;
	await new MongoCashRepository().takeTurns([gstReturnTurn(registration.id)], null, context);
	const filings = (await new MongoGstReturnRepository().list()).filter(
		(filing) => filing.gstRegistrationId === registration.id,
	);
	const drafts = await new MongoGstReturnDraftRepository().listForRegistration(registration.id);
	const terms = (month: string) => termsOn(registration, `${month}-01`);
	const lines = await IssuedNumberModel.find({
		series: 'deliveryChallan',
		scope: registration.id,
		reportedIn: null,
		day: { $ne: null },
	})
		.sort({ year: 1, count: 1 })
		.session(session)
		.lean<Line[]>()
		.exec();
	const later: string[] = [];
	const none: string[] = [];
	for (const line of lines) {
		const own = line.day.slice(0, 7);
		const registered = terms(own);
		if (!registered) continue;
		const { reportedIn } = paperReturnMonths({
			day: line.day,
			today,
			termsOn: terms,
			closed: closedReturns(registration.id, filings, drafts),
			law,
			annual: annualFiledOn(filings, registration.id, law),
		});
		if (!reportedIn || !missedBy(line, filingMonthOf('GSTR-1', own, registered.scheme), filings, drafts)) continue;
		// Copy check: kept as issued on purpose, as the line of a challan entered late today is
		// (`ParcelChallansService`): a filing taken back afterwards never moves it.
		await IssuedNumberModel.updateOne(
			{ _id: line._id, reportedIn: null },
			{ $set: { reportedIn } },
			{ session },
		).exec();
		if (reportedIn === 'none') none.push(`${line.number} (${line.day})`);
		else later.push(`${line.number} (${line.day}) in ${reportedIn}`);
	}
	return { later, none };
}

/**
 * Migration 0148 (26 Dec 2026). A parcel's delivery challan is dated the day the parcel left and takes its number when
 * Shipped is keyed. Table 13 of GSTR-1 counted it by that day alone, so a parcel keyed after its month's GSTR-1 was
 * closed was in a table already filed and in no later one: its challan was reported nowhere. A challan is told its
 * return as it is issued now (`PaperMonths`). This step tells the ones issued before: each goes into the first GSTR-1
 * of its GSTIN that is still open, or into none when the last day for a paper entered late has passed. It is the way of
 * a paper bill entered late (developer, 26 Dec 2026: the paper keeps its day, the return takes it in the first open
 * month); no law text is read for it.
 *
 * No challan, number, parcel, order, voucher or month changes, and a challan a filed return did list is left as it is.
 * No return is rewritten: one approved or filed keeps its figures, and a draft that gets a challan keeps the figures it was
 * prepared with, says that the books moved when it is opened, and isn't checked or approved until it is prepared again.
 *
 * Safe to run twice, and beside a return being closed: a challan told its return is left alone, and each GSTIN is
 * worked out while its returns can't be closed.
 */
export async function reportChallansInNoReturn(now = new Date()): Promise<string> {
	const law = [...(await newestRules(GST_LAW_SET, now)), ...(await newestRules(GST_YEAR_SET, now))];
	const later: string[] = [];
	const none: string[] = [];
	for (const registration of await new MongoCompanyRepository().listRegistrations()) {
		const told = await new MongoTransactionManager().withTransaction((context) =>
			reportOf(registration, law, istDay(now), context),
		);
		later.push(...told.later);
		none.push(...told.none);
	}
	if (!later.length && !none.length) return 'no delivery challan is missing from a GSTR-1';
	return [
		later.length
			? `${later.length} delivery ${later.length === 1 ? 'challan' : 'challans'} entered after the GSTR-1 of the month was closed, now in table 13 of a later one: ${listed(later)}`
			: '',
		none.length
			? `FOR THE ACCOUNTANT: ${none.length} delivery ${none.length === 1 ? 'challan' : 'challans'} no GSTR-1 takes any more, for the last day for a paper entered late has passed: ${listed(none)}`
			: '',
	]
		.filter(Boolean)
		.join('. ');
}

const listed = (names: readonly string[]): string =>
	`${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? `, and ${names.length - NAMED} more` : ''}`;
