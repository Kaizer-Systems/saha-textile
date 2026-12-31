import { Body, ConflictException, Controller, Get, Header, Inject, Injectable, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	OldDaySignOffWrite,
	type JournalVoucher,
	type OldDayKind,
	type OldDayRow,
	type OldDaySignOff,
} from '@saha-textile/contracts';
import {
	daysToCheck,
	gstFiledFor,
	istDay,
	monthOf,
	OLD_DAY_SOURCES,
	oldDayRows,
	type CompanyRepository,
	type ExpenseBillRepository,
	type GeneralLedgerRepository,
	type GstReturnRepository,
	type OldDayBooks,
	type OldDayRepository,
	type PurchaseEntryRepository,
	type TdsRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GST_RETURN_REPOSITORY,
	OLD_DAY_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	TDS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { EveryPlaceOnly } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { accountsRefusal } from './accounts-refusal';
import { EditLogService } from './edit-log';
import { filedGstMonths } from './filed-gst';
import { LedgerService } from './ledger.service';

/** What each paper's edit log is kept under; an entry of the books is a `journalVoucher`. */
const LOGGED: Partial<Record<OldDayKind, string>> = {
	purchase: 'purchase_entry',
	expense: 'expenseBill',
	tdsChallan: 'tdsChallan',
	gstFiling: 'gstReturn',
};

/**
 * "Days to put right" (approved 26 December 2026): what was saved before the date rules on a day they refuse. It is read
 * from the entries each time, so an entry put right leaves it by itself. One in a month whose GST return is filed can't
 * be undone and is signed off with a reason; nothing here changes an entry.
 */
@Injectable()
export class OldDaysService {
	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<
			GeneralLedgerRepository,
			'voucherDays' | 'standingOn' | 'vouchersOfSource' | 'getVoucher'
		>,
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly purchases: Pick<PurchaseEntryRepository, 'postedDays' | 'postedOn'>,
		@Inject(EXPENSE_BILL_REPOSITORY)
		private readonly expenses: Pick<ExpenseBillRepository, 'postedDays' | 'postedOn'>,
		@Inject(TDS_REPOSITORY) private readonly tds: Pick<TdsRepository, 'challans'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly gstReturns: Pick<GstReturnRepository, 'list'>,
		@Inject(OLD_DAY_REPOSITORY) private readonly store: OldDayRepository,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart' | 'nameOf'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	/** Every entry still on such a day, and those signed off, newest day first. */
	async list(now = new Date()): Promise<OldDayRow[]> {
		const books: OldDayBooks = {
			booksStartOn: (await this.company.getProfile())?.booksStartOn ?? null,
			today: istDay(now),
		};
		const [voucherDays, purchaseDays, expenseDays, challans, filings, signOffs] = await Promise.all([
			this.books.voucherDays(),
			this.purchases.postedDays(),
			this.expenses.postedDays(),
			this.tds.challans(),
			this.gstReturns.list(),
			this.store.signOffs(),
		]);
		const [vouchers, purchases, expenses] = await Promise.all([
			this.books.standingOn(daysToCheck(voucherDays, books)),
			this.purchases.postedOn(daysToCheck(purchaseDays, books)),
			this.expenses.postedOn(daysToCheck(expenseDays, books)),
		]);
		const filed = filedGstMonths(filings);
		const ledgers = new Map((await this.ledger.chart()).ledgers.map((ledger) => [ledger.id, ledger]));
		const held = ({ lines, date, source }: JournalVoucher) =>
			gstFiledFor(lines, ledgers, monthOf(date), filed, source?.type);
		return oldDayRows({ vouchers, purchases, expenses, challans, filings, signOffs }, books, async (kind, id) => {
			const shut = (await this.vouchersOf(kind, id)).find(
				(voucher) => !voucher.reversedById && !voucher.reversalOfId && held(voucher),
			);
			return shut ? monthOf(shut.date) : null;
		});
	}

	/** The vouchers of a listed row: those its paper posted, or the voucher itself. */
	private async vouchersOf(kind: OldDayKind, id: string): Promise<JournalVoucher[]> {
		const source = OLD_DAY_SOURCES[kind];
		if (source) return this.books.vouchersOfSource(source, id);
		const voucher = await this.books.getVoucher(id);
		return voucher ? [voucher] : [];
	}

	/**
	 * Signs an entry off: it stays as it is and leaves the list, with who said so, when and why. Only one that can't be
	 * undone; signed once, so of two people at once the first one's reason stands. Answers the list as it then is.
	 */
	async signOff(
		write: OldDaySignOffWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<OldDayRow[]> {
		const rows = await this.list(now);
		const row = rows.find((one) => one.id === write.id);
		if (!row) throw new ConflictException(accountsRefusal('old_day_not_listed'));
		if (row.signed) return rows;
		if (!row.signOff) throw new ConflictException(accountsRefusal('old_day_can_be_undone'));
		const by = principal?.userId ?? null;
		const { id, kind, recordId, number, day, why } = row;
		const signOff: OldDaySignOff = {
			id,
			kind,
			recordId,
			number,
			day,
			why,
			reason: write.reason,
			by,
			byName: by ? await this.ledger.nameOf(by) : '',
			at: now.toISOString(),
		};
		const said = { number, day, why, reason: write.reason };
		await this.transactions.withTransaction(async (context) => {
			if (!(await this.store.sign(signOff, context))) return;
			const signed = LOGGED[kind] ?? 'journalVoucher';
			await this.log.append(by, 'accounts.old_day.signed_off', signed, recordId, [], said, context);
		});
		return this.list(now);
	}
}

/** Accounts › Vouchers › Days to put right. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/old-days')
export class OldDaysController {
	constructor(private readonly oldDays: OldDaysService) {}

	@EveryPlaceOnly('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'listOldDays', summary: 'Entries saved on a day the date rules refuse, newest first' })
	list() {
		return this.oldDays.list();
	}

	// Whoever may shut a month says that an entry of a filed one stays as it is.
	@EveryPlaceOnly('act')
	@Post('sign-off')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'signOffOldDay',
		summary: 'Sign off, with a reason, an entry that can’t be undone because its month’s GST return is filed',
	})
	signOff(
		@Body(new ZodValidationPipe(OldDaySignOffWrite)) body: OldDaySignOffWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.oldDays.signOff(body, principal);
	}
}
