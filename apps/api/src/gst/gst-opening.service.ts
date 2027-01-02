import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { GstOpeningCredit, GstOpeningQuery, GstOpeningView, GstOpeningWrite } from '@saha-textile/contracts';
import {
	StaleVersionError,
	quarterOf,
	schemeOn,
	type AdminUserRepository,
	type CompanyRepository,
	type GstReturnDraftRepository,
	type GstReturnRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { beforeReturnFacts } from '../date-rules/records-books';
import {
	ADMIN_USER_REPOSITORY,
	COMPANY_REPOSITORY,
	GST_RETURN_DRAFT_REPOSITORY,
	GST_RETURN_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { OpeningGstCredit } from './opening-gst-credit';

/**
 * Audit V-01: where a GSTIN's electronic credit ledger stood when its returns moved into the app, recorded once from the
 * portal by a person and kept with the registration. The GSTIN's first GSTR-3B here starts from it; once that return is
 * approved it can't change, as later returns carry on from what that one carried forward.
 */
@Injectable()
export class GstOpeningService {
	constructor(
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration' | 'saveRegistration'>,
		@Inject(GST_RETURN_DRAFT_REPOSITORY)
		private readonly drafts: Pick<GstReturnDraftRepository, 'listForRegistration'>,
		@Inject(OpeningGstCredit) private readonly opening: Pick<OpeningGstCredit, 'forMonth'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** The date rules: the last return filed elsewhere is for a month that is over. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private async registration(id: string) {
		const registration = await this.company.getRegistration(id);
		if (!registration) throw new NotFoundException(accountsRefusal('gst_registration_unknown'));
		return registration;
	}

	/** The GSTIN's GSTR-3Bs approved here, and those marked filed whose figures are kept, as the next one reads them. */
	private async approved(gstRegistrationId: string): Promise<string[]> {
		const filed = new Set(
			(await this.filings.list())
				.filter((f) => f.gstRegistrationId === gstRegistrationId && f.returnType === 'GSTR-3B')
				.map((f) => f.month),
		);
		return (await this.drafts.listForRegistration(gstRegistrationId))
			.filter(
				(d) =>
					d.returnType === 'GSTR-3B' &&
					(d.status === 'approved' || d.status === 'filed' || (d.setOff !== null && filed.has(d.month))),
			)
			.map((d) => d.month);
	}

	async view(query: GstOpeningQuery): Promise<GstOpeningView> {
		const registration = await this.registration(query.gstRegistrationId);
		const months =
			schemeOn(registration, query.month) === 'qrmp' ? quarterOf(query.month).months : ([query.month] as const);
		const approved = await this.approved(registration.id);
		let books: Awaited<ReturnType<OpeningGstCredit['forMonth']>>;
		for (const month of months) books ??= await this.opening.forMonth(registration.id, month);
		return {
			first: !approved.some((month) => month < query.month),
			books: books?.credit ?? null,
			booksOn: books?.on ?? null,
			record: registration.openingCredit ?? null,
			used: approved.length > 0,
		};
	}

	/** Records it with its log line, over the record the pop-up was filled from and the registration as read. */
	async record(
		write: GstOpeningWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GstOpeningView> {
		const registration = await this.registration(write.gstRegistrationId);
		if ((await this.approved(registration.id)).length)
			throw new BadRequestException(accountsRefusal('gst_opening_used'));
		if ((registration.openingCredit?.at ?? null) !== write.expectedUpdatedAt)
			throw new ConflictException(accountsRefusal('gst_opening_changed'));
		if (write.basis === 'last_return' && write.lastPeriod)
			await checkDay(this.dates, 'gstOpening.lastPeriod', write.lastPeriod, principal, {
				now,
				record: beforeReturnFacts(write.month),
				path: 'lastPeriod',
			});
		const by = principal?.userId ?? null;
		const user = by ? await this.admins.findById(by).catch(() => null) : null;
		const at = now.toISOString();
		const record: GstOpeningCredit = {
			basis: write.basis,
			lastPeriod: write.basis === 'last_return' ? write.lastPeriod : null,
			credit: write.credit,
			toReclaim: write.toReclaim,
			by,
			byName: user?.displayName || user?.email || user?.username || by || '',
			at,
		};
		const figures = (one: GstOpeningCredit | undefined) =>
			one ? { basis: one.basis, lastPeriod: one.lastPeriod, credit: one.credit, toReclaim: one.toReclaim } : null;
		const diffs = [{ field: 'openingCredit', before: figures(registration.openingCredit), after: figures(record) }];
		try {
			await this.transactions.withTransaction(async (context) => {
				await this.company.saveRegistration(
					{ ...registration, openingCredit: record, updatedAt: at },
					registration.updatedAt,
					context,
				);
				await this.log.append(by, 'gst.opening.record', 'gstRegistration', registration.id, diffs, {}, context);
			});
		} catch (error) {
			if (error instanceof StaleVersionError) throw new ConflictException(accountsRefusal('gst_opening_changed'));
			throw error;
		}
		return this.view({ gstRegistrationId: registration.id, month: write.month });
	}
}
