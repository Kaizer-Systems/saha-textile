import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PaperReturnMonths } from '@saha-textile/contracts';
import {
	annualFiledOn,
	closedReturns,
	filingMonthOf,
	istDay,
	paperReturnMonths,
	termsOn,
	type CompanyRepository,
	type GstReturnDraftRepository,
	type GstReturnRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { COMPANY_REPOSITORY, GST_RETURN_DRAFT_REPOSITORY, GST_RETURN_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { gstLaw } from './gst-law-entries';
import { GstReturnTurns } from './gst-return-turns';

/**
 * Which returns a sale's paper goes into when it is entered after the return of its own month was closed (core
 * `paperReturnMonths`). The answer is saved on the paper and on its register line in the same transaction and never
 * moves afterwards.
 */
@Injectable()
export class PaperMonths {
	constructor(
		@Inject(GstReturnTurns) private readonly turns: Pick<GstReturnTurns, 'take'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(GST_RETURN_DRAFT_REPOSITORY)
		private readonly drafts: Pick<GstReturnDraftRepository, 'listForRegistration'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	/**
	 * For a paper of `day` entered now under a GSTIN: `{}` when its own month's returns still take it. Called inside the
	 * transaction that issues the paper. It takes the GSTIN's turn first, so no return is closed before that transaction
	 * ends.
	 */
	async monthsFor(
		gstRegistrationId: string,
		day: string,
		context: TransactionContext,
		now = new Date(),
	): Promise<PaperReturnMonths> {
		await this.turns.take(gstRegistrationId, context);
		return (await this.read(gstRegistrationId, day, now)).months;
	}

	/**
	 * The same answer for a screen, before anything is saved, with the day the GSTR-1 of the paper's own month was filed
	 * (null while that return still takes the paper, and when it is only approved here). It takes no turn, so what is
	 * saved in the end is `monthsFor`'s answer, not this one.
	 */
	async preview(
		gstRegistrationId: string,
		day: string,
		now = new Date(),
	): Promise<PaperReturnMonths & { filedOn: string | null }> {
		const { months, filings, scheme } = await this.read(gstRegistrationId, day, now);
		const own = filingMonthOf('GSTR-1', day.slice(0, 7), scheme);
		const filing = filings.find(
			(one) =>
				one.gstRegistrationId === gstRegistrationId &&
				one.returnType === 'GSTR-1' &&
				(one.month === own || one.months.includes(own)),
		);
		return { ...months, filedOn: (months.reportedIn && filing?.filedOn) ?? null };
	}

	/** One read after another, as a session takes one operation at a time. */
	private async read(gstRegistrationId: string, day: string, now: Date) {
		const registration = await this.company.getRegistration(gstRegistrationId);
		if (!registration) throw new NotFoundException(accountsRefusal('gst_registration_unknown'));
		const filings = await this.filings.list();
		const drafts = await this.drafts.listForRegistration(gstRegistrationId);
		const law = await gstLaw(this.templates);
		const terms = (month: string) => termsOn(registration, `${month}-01`);
		const months = paperReturnMonths({
			day,
			today: istDay(now),
			termsOn: terms,
			closed: closedReturns(gstRegistrationId, filings, drafts),
			law,
			annual: annualFiledOn(filings, gstRegistrationId, law),
		});
		return { months, filings, scheme: terms(day.slice(0, 7))?.scheme ?? null };
	}
}
