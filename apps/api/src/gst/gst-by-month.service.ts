import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { GstMonthQuery, GstMonthRow } from '@saha-textile/contracts';
import {
	gstByMonth,
	monthsBetween,
	rolesOf,
	type GeneralLedgerRepository,
	type GstHead,
	type GstReturnDraftRepository,
	type StatementLine,
	type PlaceSet,
} from '@saha-textile/core-domain';

import { BooksViewDays } from '../date-rules/books-view-days';
import { GENERAL_LEDGER_REPOSITORY, GST_RETURN_DRAFT_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { GstLocations } from './gst-locations';
import { Gstr2bService } from './gstr2b.service';

/**
 * Brief 26 B11: Accounts › GST › Input and output tax by month, for one GSTIN: read from its locations' GST ledgers in
 * the books, the set-off journals and challans its GSTR-3B drafts posted told apart, and each month's GSTR-2B credit
 * beside the input credit taken.
 */
@Injectable()
export class GstByMonthService {
	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'chart' | 'statementLines' | 'balanceBefore'>,
		/** Audit V-02: a GSTIN's locations by the one location→registration rule (`GstLocations`). */
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'under'>,
		@Inject(GST_RETURN_DRAFT_REPOSITORY)
		private readonly drafts: Pick<GstReturnDraftRepository, 'listForRegistration'>,
		@Inject(Gstr2bService) private readonly twoB: Pick<Gstr2bService, 'view'>,
		/** The months a report on the books may cover. */
		@Inject(BooksViewDays) private readonly viewed: Pick<BooksViewDays, 'checkRange'> | null = null,
	) {}

	async months(query: GstMonthQuery): Promise<GstMonthRow[]> {
		await this.viewed?.checkRange(query, 'booksView.month');
		const here = [...(await this.places.under(query.gstRegistrationId)).here];
		// No location bills under the GSTIN: nothing to read.
		if (!here.length) throw new BadRequestException(accountsRefusal('gst_registration_no_location'));
		const locationIds: PlaceSet = { every: false, ids: here };
		const months = monthsBetween(query.from, query.to);
		const from = `${query.from}-01`;
		const to = `${query.to}-31`;
		const [chart, drafts] = await Promise.all([
			this.books.chart(),
			this.drafts.listForRegistration(query.gstRegistrationId),
		]);
		const ledgerOf = (key: string) => chart.ledgers.find((l) => rolesOf(l).includes(key));
		const read = async (key: string): Promise<StatementLine[]> => {
			const ledger = ledgerOf(key);
			return ledger ? this.books.statementLines(ledger.id, from, to, locationIds) : [];
		};
		const byHead = async (side: 'output' | 'input'): Promise<Record<GstHead, StatementLine[]>> => {
			const [cgst, sgst, igst] = await Promise.all([
				read(`${side}_cgst`),
				read(`${side}_sgst`),
				read(`${side}_igst`),
			]);
			return { cgst, sgst, igst };
		};
		const opening = async (h: GstHead) => {
			const ledger = ledgerOf(`input_${h}`);
			return ledger ? this.books.balanceBefore(ledger.id, from, locationIds) : 0;
		};
		const [output, input, cgst, sgst, igst] = await Promise.all([
			byHead('output'),
			byHead('input'),
			opening('cgst'),
			opening('sgst'),
			opening('igst'),
		]);
		const setOff = new Set(
			drafts.flatMap((d) => [d.setOffVoucherId, d.challanVoucherId]).filter((id): id is string => !!id),
		);
		const in2b: Record<string, Record<GstHead, number> | null> = {};
		for (const month of months) {
			const view = await this.twoB.view({ gstRegistrationId: query.gstRegistrationId, month, chip: 'all' });
			in2b[month] = view.importId ? view.claim : null;
		}
		return gstByMonth({ months, output, input, setOff, inputOpening: { cgst, sgst, igst }, in2b });
	}
}
