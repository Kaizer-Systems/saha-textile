import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	Controller,
	ForbiddenException,
	Get,
	Header,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
	Param,
	Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	WorklistAnswer,
	type AttendanceDay,
	type Employee,
	type PermissionCode,
	type WorklistRow,
} from '@saha-textile/contracts';
import {
	istDay,
	minimumWageShortfall,
	namedSkus,
	ruleFor,
	stateRulesFor,
	type AdjustmentRequestRepository,
	type AdminUserRepository,
	type AuditLogRepository,
	type DocumentLockRepository,
	type EmployeeRepository,
	type LocationRepository,
	type LocationUsePort,
	type PayrollRunRepository,
	type ProductRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { TemplateInstallsService } from '../accounts-templates/template-installs.service';
import { ContactChangeNotices } from '../auth/contact-change-notices';
import { Principal } from '../auth/ownership';
import { Audience, ResolvePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	DOCUMENT_LOCK_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	LOCATION_USE,
	PAYROLL_RUN_REPOSITORY,
	PRODUCT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { StuckPhotoWork } from '../media/stuck-photo-work';
import { PageGoLiveService } from '../page-builder/page-go-live.service';
import { CashMovesService } from '../cash/cash-moves.service';
import { MoneyHeldService } from '../admin-orders/money-held.service';
import { PaymentDisputesService } from '../disputes/payment-disputes.service';
import { ClaimsService } from '../cash/claims.service';
import { TransfersService } from '../transfers/transfers.service';
import { AttendanceDaysService } from './attendance-days';
import { isOwnRecord } from './own-record';
import { PayrollRulesService } from './payroll-rules.service';
import { SetupChecksService } from './setup-checks';
import { LedgerService } from '../ledger/ledger.service';
import { PaperBooksService } from '../orders-setup/paper-books.service';
import { SmallSuppliersService } from '../purchasing/small-suppliers.service';
import { HsnRateCheck } from '../catalog/hsn-rate-check.service';
import { listReach } from '../locations/location-reach.guard';
import { LocationsService } from '../locations/locations.service';
import { WithinReach } from '../locations/place.decorator';
import { everyPage } from '../common/every-page';

const paise = (inr: number) => Math.round(inr * 100);

/** A leave or a change asked for: one or more waiting days asked together (one leave request is one row). */
interface Ask {
	first: AttendanceDay;
	last: AttendanceDay;
	days: AttendanceDay[];
	leave: boolean;
	pending: NonNullable<AttendanceDay['pending']>;
}

/**
 * Payfix (T A, bug 7): the waiting days grouped by the request that asked for them: a leave over several days was
 * asked once (one person, one asker, one moment, one type), so it is one row; a change to a day is its own row. L A
 * (section 15): one request may mix whole days and halves, so a request's days are one row whatever each one's part.
 */
export function asksOf(waiting: readonly AttendanceDay[]): Ask[] {
	const groups = new Map<string, AttendanceDay[]>();
	for (const d of [...waiting].sort((a, b) => a.day.localeCompare(b.day))) {
		const p = d.pending as NonNullable<AttendanceDay['pending']>;
		const leave = !!p.leaveKey && (p.status === 'leave' || p.status === 'half');
		const key = leave ? [d.employeeId, p.askedBy, p.askedAt, p.leaveKey].join('|') : d.id;
		groups.set(key, [...(groups.get(key) ?? []), d]);
	}
	return [...groups.values()].map((days) => {
		const first = days[0] as AttendanceDay;
		const pending = first.pending as NonNullable<AttendanceDay['pending']>;
		const leave = !!pending.leaveKey && (pending.status === 'leave' || pending.status === 'half');
		return { first, last: days.at(-1) as AttendanceDay, days, leave, pending };
	});
}

/** The row's words: the person, the first and last day, how many days (a half day as half), the change asked. */
function askParams(a: Ask, name: (id: string) => string): WorklistRow['params'] {
	return {
		name: name(a.first.employeeId),
		day: a.first.day,
		last: a.last.day,
		// L A: a whole day counts 1, a half 0.5, each as it was asked.
		days: a.days.reduce((sum, d) => sum + ((d.pending as Ask['pending']).status === 'half' ? 0.5 : 1), 0),
		// A day nobody marked has no status of its own yet (its record only holds the request): it reads "Not marked".
		// (Marked or set, as attendance-days' isSet reads it; imported here it would load the two files in a circle.)
		from: a.first.inAt || a.first.markedBy || a.first.changedBy ? a.first.status : 'unmarked',
		to: a.pending.status,
		leave: a.pending.leaveKey ?? '',
	};
}

/**
 * The worklist (brief 26 WL1, WL2; approved 2026-11-26): rows worked out from their own places for the signed-in
 * person, each only for those with the permission it needs (within their stores where it has one): attendance
 * changes and leave asked for (✓ ✕ in the row), payslips on a draft with a blocking check, salaries under the State's
 * minimum wage (PE5), opening leave carried above a type's cap, and stock write-offs and counts waiting (Stock ›
 * Approvals, opened there). A row leaves once its item is done; the first to act closes it for all.
 */
@Injectable()
export class WorklistService {
	private readonly logger = new Logger(WorklistService.name);

	constructor(
		@Inject(AttendanceDaysService)
		private readonly attendance: Pick<
			AttendanceDaysService,
			'pending' | 'decide' | 'waitingPenalties' | 'decidePenalty' | 'myRequests' | 'myPenaltyRequests'
		>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list' | 'get' | 'save'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth'>,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY) private readonly stock: Pick<AdjustmentRequestRepository, 'list'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		// Brief 26 N2: transfers to approve and expense claims to decide (optional, so older compositions start).
		@Optional()
		@Inject(TransfersService)
		private readonly transfers: Pick<TransfersService, 'list' | 'decide'> | null = null,
		@Optional() @Inject(ClaimsService) private readonly claims: Pick<ClaimsService, 'list'> | null = null,
		/** Brief 26 B7: the "Setup to finish" tab, for administrators. */
		@Optional() @Inject(SetupChecksService) private readonly setup: Pick<SetupChecksService, 'rows'> | null = null,
		/** Brief 26 B4, B5: cash above a limit, deposits and moves to approve, cash arriving. */
		@Optional()
		@Inject(CashMovesService)
		private readonly cashMoves:
			| (Pick<CashMovesService, 'rows' | 'mine' | 'decide'> & Partial<Pick<CashMovesService, 'bankRows'>>)
			| null = null,
		/** Brief 26 N2: page layouts asked for review or waiting to go live (the Content tab). */
		@Optional()
		@Inject(PageGoLiveService)
		private readonly pages: Pick<PageGoLiveService, 'alerts' | 'waiting' | 'reviewsAskedBy'> | null = null,
		/** Brief 26 N2: a release asked of the person holding a document open (the Access tab). */
		@Optional()
		@Inject(DOCUMENT_LOCK_REPOSITORY)
		private readonly locks: Pick<DocumentLockRepository, 'heldBy'> | null = null,
		/** Wallet brief W20: PayPal disputes to confirm and write-offs to approve (the Accounts tab). */
		@Optional()
		@Inject(PaymentDisputesService)
		private readonly disputes: Pick<PaymentDisputesService, 'worklistRows' | 'answerWriteOff'> | null = null,
		/** Payfix (T A, bug 7): the asker's name for the Asked by column. */
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		/**
		 * RI (owner-approved 12 Dec 2026): law updates waiting for a person, newer chart or report versions to install,
		 * and templates the kind opens that were never installed, for those who may install templates.
		 */
		@Optional()
		@Inject(TemplateInstallsService)
		private readonly templateInstalls: Pick<TemplateInstallsService, 'worklistRows'> | null = null,
		/**
		 * Order to Invoice round 4 (approved 23 Dec 2026): money held for a buyer and orders waiting for a manager (the
		 * Orders tab).
		 */
		@Optional()
		@Inject(MoneyHeldService)
		private readonly moneyHeld: Pick<MoneyHeldService, 'worklistRows'> | null = null,
		/** A-13: items short at a location the person works at (the Stock tab). */
		@Optional() @Inject(LOCATION_USE) private readonly stockAt: Pick<LocationUsePort, 'belowZero'> | null = null,
		@Optional() @Inject(LocationsService) private readonly reach: Pick<LocationsService, 'scope'> | null = null,
		/** IB-3: vouchers whose planned reversal the books have not taken (the Accounts tab). */
		@Optional()
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'reversalsWaiting'> | null = null,
		/** Live products whose HSN gives no GST rate today. Not optional where the app wires it. */
		@Inject(HsnRateCheck) private readonly hsnRates: Pick<HsnRateCheck, 'liveWithoutRate'> | null = null,
		/** Live products whose measurement template is gone. Not optional where the app wires it. */
		@Inject(PRODUCT_REPOSITORY)
		private readonly products: Pick<ProductRepository, 'listLiveWithoutAddonTemplate'> | null = null,
		/** Small suppliers' bills to pay by their last legal day. Not optional where the app wires it. */
		@Inject(SmallSuppliersService)
		private readonly smallSuppliers: Pick<SmallSuppliersService, 'toPaySoon'> | null = null,
		/** Paper invoice books with a leaf missing (the Accounts tab). Not optional where the app wires it. */
		@Inject(PaperBooksService) private readonly paperBooks: Pick<PaperBooksService, 'missing'> | null = null,
		/** Work on photos that failed as often as it is tried (the Content tab). Not optional where the app wires it. */
		@Inject(StuckPhotoWork) private readonly photoWork: Pick<StuckPhotoWork, 'worklistRows'> | null = null,
		/** Customers nobody told of a changed email or phone (the Access tab). Not optional where the app wires it. */
		@Inject(ContactChangeNotices)
		private readonly contactNotices: Pick<ContactChangeNotices, 'worklistRows'> | null = null,
	) {}

	/**
	 * Payfix (T A, bug 7): each row with its asker's name: a login's display name (else its email or username); an
	 * asker kept by name already (a layout's, a stock request's) stays as it is.
	 */
	private async named(rows: WorklistRow[]): Promise<WorklistRow[]> {
		const ids = [...new Set(rows.map((r) => r.askedBy).filter((id): id is string => !!id))];
		const names = new Map<string, string>();
		for (const id of ids) {
			const user = this.admins ? await this.admins.findById(id).catch(() => null) : null;
			names.set(id, user?.displayName || user?.email || user?.username || id);
		}
		return rows.map((r) => (r.askedBy ? { ...r, askedByName: names.get(r.askedBy) as string } : r));
	}

	/** N2: where a page layout opens: its page in the builder. */
	private static layoutOpen(pageType: string, layoutId: string): WorklistRow['open'] {
		return { path: ['/page-builder', pageType, 'layouts', layoutId], query: {} };
	}

	/** N2: layouts asked for review on the pages this person may go live on, and Go Lives waiting for pictures. */
	private async layoutRows(principal: AuthenticatedPrincipal | undefined): Promise<WorklistRow[]> {
		if (!this.pages || !principal) return [];
		const [{ reviews }, waiting] = await Promise.all([
			this.pages.alerts(principal.permissions),
			this.pages.waiting(principal.permissions),
		]);
		return [
			...reviews.map((r): WorklistRow => ({
				id: `layout_review:${r.layoutId}`,
				kind: 'layout_review',
				needs: 'approve',
				area: 'content',
				params: { name: r.layoutName, page: r.pageType, note: r.note },
				askedBy: r.byName,
				since: r.at,
				open: WorklistService.layoutOpen(r.pageType, r.layoutId),
				answerable: false,
			})),
			...waiting.map((w): WorklistRow => ({
				id: `layout_waiting:${w.layoutId}:${w.at}`,
				kind: 'layout_waiting',
				needs: 'check',
				area: 'content',
				params: { name: w.layoutName, page: w.pageType },
				askedBy: w.by,
				since: w.at,
				open: WorklistService.layoutOpen(w.pageType, w.layoutId),
				answerable: false,
			})),
		];
	}

	/** N2: documents this person holds open that someone asked them to let go of (asked after they took them). */
	private async releaseRows(principal: AuthenticatedPrincipal | undefined): Promise<WorklistRow[]> {
		if (!this.locks || !principal) return [];
		const held = await this.locks.heldBy(principal.userId);
		return held.flatMap((lock): WorklistRow[] =>
			lock.releaseAskedAt && lock.releaseAskedAt >= lock.since
				? [
						{
							id: `document_release:${lock.documentType}:${lock.documentId}`,
							kind: 'document_release',
							needs: 'check',
							area: 'access',
							params: { document: lock.documentType, askedBy: lock.releaseAskedBy ?? '' },
							askedBy: lock.releaseAskedBy,
							since: lock.releaseAskedAt,
							// Credit notes are the documents held open today; any other opens the accounts.
							open:
								lock.documentType === 'creditNote'
									? { path: ['/accounts/credit-notes', lock.documentId], query: {} }
									: { path: ['/accounts/overview'], query: {} },
							answerable: false,
						},
					]
				: [],
		);
	}

	/** IB-3: each voucher whose "Reverse on" day has gone by with no reversal, opened to be reversed or put right. */
	private async reversalRows(
		ledger: Pick<LedgerService, 'reversalsWaiting'>,
		principal: AuthenticatedPrincipal | undefined,
		today: string,
	): Promise<WorklistRow[]> {
		const waiting = await ledger.reversalsWaiting(principal, today);
		return waiting.map((v) => ({
			id: `reversal_waiting:${v.id}`,
			kind: 'reversal_waiting',
			needs: 'fix',
			area: 'accounts',
			params: { number: v.number, day: v.day, why: v.why },
			askedBy: null,
			since: v.day,
			open: { path: ['/accounts/vouchers', v.id], query: {} },
			answerable: false,
		}));
	}

	/** A paper invoice book with a leaf nobody entered or marked cancelled: one row for each book, opened on its missing leaves. */
	private async paperLeafRows(
		books: Pick<PaperBooksService, 'missing'>,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<WorklistRow[]> {
		return (await books.missing(principal)).map((book) => ({
			id: `paper_leaf_missing:${book.id}`,
			kind: 'paper_leaf_missing',
			needs: 'fix',
			area: 'accounts',
			params: {
				first: book.firstNumber,
				last: book.lastNumber,
				shop: book.shop,
				count: book.count,
				number: book.first,
			},
			askedBy: null,
			since: book.since,
			open: { path: ['/setting/document-numbering/paper-book', book.id], query: { tab: 'missing' } },
			answerable: false,
		}));
	}

	/** Live products whose HSN gives no GST rate today, opened at the code. A rate can end after a product went live. */
	private async unratedRows(hsnRates: Pick<HsnRateCheck, 'liveWithoutRate'>, now: Date): Promise<WorklistRow[]> {
		const unrated = await hsnRates.liveWithoutRate(WorklistService.SHORT_ROWS, now);
		return unrated.map(({ product, hsn, skus, onVariant }) => ({
			id: `hsn_no_rate:${product.id}`,
			kind: 'hsn_no_rate',
			needs: 'fix',
			area: 'accounts',
			params: { title: product.title.en, sku: namedSkus(skus), hsn },
			askedBy: null,
			since: product.lifecycle.liveAt ?? now.toISOString(),
			open: { path: ['/product/edit', product.id], query: { tab: onVariant ? 'inventory' : 'setup' } },
			answerable: false,
		}));
	}

	/** Live products whose measurement template was deleted, opened at the field that chooses another. */
	private async templateGoneRows(
		products: Pick<ProductRepository, 'listLiveWithoutAddonTemplate'>,
		now: Date,
	): Promise<WorklistRow[]> {
		const gone = await products.listLiveWithoutAddonTemplate(WorklistService.SHORT_ROWS);
		return gone.map((product) => ({
			id: `addon_template_gone:${product.id}`,
			kind: 'addon_template_gone',
			needs: 'fix',
			area: 'content',
			params: { title: product.title.en, sku: product.sku, template: product.addonTemplateCode ?? '' },
			askedBy: null,
			since: product.lifecycle.liveAt ?? now.toISOString(),
			open: { path: ['/product/edit', product.id], query: { tab: 'inventory' } },
			answerable: false,
		}));
	}

	/**
	 * Bills of micro and small suppliers whose last day to be paid by law is near or past, at the locations the person
	 * works at, for whoever may pay a supplier. A bill leaves once it is paid.
	 */
	private async payByLawRows(principal: AuthenticatedPrincipal | undefined, now: Date): Promise<WorklistRow[]> {
		if (!this.smallSuppliers) return [];
		const places = this.reach ? listReach(await this.reach.scope(principal)) : null;
		const bills = await this.smallSuppliers.toPaySoon(places, WorklistService.SHORT_ROWS, now);
		const page: Record<(typeof bills)[number]['kind'], string> = {
			purchaseEntry: '/purchase-entries',
			expenseBill: '/expense-bills',
			selfInvoice: '/accounts/self-invoices',
			// A bill from before the books started is on its supplier's page.
			openingBill: '/suppliers',
		};
		return bills.map((bill) => ({
			id: `pay_by_law:${bill.kind}:${bill.id}`,
			kind: 'pay_by_law',
			needs: 'fix',
			area: 'purchases',
			params: {
				name: bill.supplierName,
				number: bill.billNumber || (bill.number ?? ''),
				amount: bill.leftINR,
				day: bill.on,
				late: bill.daysLate,
			},
			askedBy: null,
			since: bill.acceptedOn,
			open: { path: [page[bill.kind], bill.kind === 'openingBill' ? bill.supplierId : bill.id], query: {} },
			answerable: false,
		}));
	}

	/** N2: a wide period for lists that page by dates. */
	private static readonly SINCE = '2020-01-01';

	/** N2: transfers asked for between locations, waiting for approval. */
	private async transferRows(principal: AuthenticatedPrincipal, today: string): Promise<WorklistRow[]> {
		if (!this.transfers) return [];
		// Work to do, so only where the person works: without the place guard's reach the list keeps to those
		// locations (with it, it would also show the ones they may only look at).
		const { transfers } = this;
		const waiting = await everyPage((page) =>
			transfers.list(
				{ from: WorklistService.SINCE, to: today, chip: 'requested', search: '', ...page },
				{ ...principal, reach: undefined },
			),
		);
		return waiting.map((t) => ({
			id: `transfer_request:${t.id}`,
			kind: 'transfer_request',
			needs: 'approve',
			area: 'stock',
			params: { number: t.number, from: t.fromName, to: t.toName, version: t.version },
			askedBy: t.requestedBy,
			since: t.createdAt,
			open: { path: ['/transfers'], query: { id: t.id } },
			answerable: true,
		}));
	}

	/** The items short at a location, the longest first: this many rows at most. */
	private static readonly SHORT_ROWS = 50;

	/**
	 * A-13: an item with more pieces kept for orders at a location than the location has, at the locations the person
	 * works at: someone counts it, moves stock there or sends an order from elsewhere. Worked out from the stock at each
	 * read, so the row goes the moment the location has enough again; nobody asked for it.
	 */
	private async belowZeroRows(principal: AuthenticatedPrincipal | undefined): Promise<WorklistRow[]> {
		if (!this.stockAt || !this.reach) return [];
		const places = listReach(await this.reach.scope(principal));
		const [rows, locations] = await Promise.all([
			this.stockAt.belowZero(places, WorklistService.SHORT_ROWS),
			this.locations.list(),
		]);
		return rows.map((r) => ({
			id: `stock_below_zero:${r.variantId}:${r.locationId}`,
			kind: 'stock_below_zero',
			needs: 'check',
			area: 'stock',
			params: {
				title: r.title,
				sku: r.sku,
				location: locations.find((l) => l.id === r.locationId)?.name ?? '',
				short: r.short,
				soldBy: r.soldBy,
			},
			askedBy: null,
			since: r.since,
			open: { path: ['/stock/items', r.variantId], query: {} },
			answerable: false,
		}));
	}

	/** N2: staff expense claims waiting for a decision (decided on their page, where the pay-back is chosen). */
	private async claimRows(principal: AuthenticatedPrincipal | undefined, today: string): Promise<WorklistRow[]> {
		if (!this.claims) return [];
		const { claims } = this;
		const waiting = await everyPage((page) =>
			claims.list({ from: WorklistService.SINCE, to: today, chip: 'waiting', search: '', ...page }, principal),
		);
		return waiting.map((c) => ({
			id: `expense_claim:${c.id}`,
			kind: 'expense_claim',
			needs: 'approve',
			area: 'purchases',
			params: { number: c.number, name: c.staffName, amount: c.amountPaise / 100, what: c.whatFor },
			askedBy: c.staffUserId,
			since: c.spentOn,
			open: { path: ['/cash/claims'], query: { id: c.id } },
			answerable: false,
		}));
	}

	async rows(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<WorklistRow[]> {
		// Typed with the registry's codes, so a permission that does not exist no longer compiles (audit IB-2).
		const may = (code: PermissionCode) => !!principal?.permissions.includes(code);
		const people = may('attendance.approve') || may('payroll.edit') ? await this.employees.list() : [];
		const name = (id: string) => people.find((e) => e.id === id)?.name ?? id;
		// What is asked about the reader's own days is for somebody else to answer.
		const own = (id: string) =>
			!!principal &&
			isOwnRecord(
				principal,
				people.find((e) => e.id === id),
			);
		const out: WorklistRow[] = [];
		if (may('attendance.approve'))
			for (const a of asksOf(await this.attendance.pending(principal))) {
				const d = a.first;
				if (own(d.employeeId)) continue;
				out.push({
					id: `${a.leave ? 'leave_asked' : 'attendance_change'}:${d.id}`,
					kind: a.leave ? 'leave_asked' : 'attendance_change',
					needs: 'approve',
					area: 'attendance',
					params: askParams(a, name),
					askedBy: a.pending.askedBy,
					since: a.pending.askedAt,
					open: {
						path: ['/payroll/attendance'],
						query: {
							month: d.day.slice(0, 7),
							locationId: d.locationId,
							employeeId: d.employeeId,
							day: d.day,
						},
					},
					answerable: true,
				});
			}
		if (may('attendance.approve'))
			for (const { record, correction } of await this.attendance.waitingPenalties(principal)) {
				const c = correction.change;
				if (own(record.employeeId)) continue;
				out.push({
					id: `penalty_correction:${record.employeeId}.${record.month}.${correction.id}`,
					kind: 'penalty_correction',
					needs: 'approve',
					area: 'attendance',
					params: {
						name: name(record.employeeId),
						month: record.month,
						change: c.kind,
						days: c.kind === 'cancel' ? 0 : c.days,
						leave: c.kind === 'add' ? (c.leaveKey ?? '') : '',
						reason: c.reason,
					},
					askedBy: correction.askedBy,
					since: correction.askedAt,
					open: {
						path: ['/payroll/attendance'],
						query: {
							month: record.month,
							locationId: record.locationId,
							employeeId: record.employeeId,
							tab: 'penalties',
						},
					},
					answerable: true,
				});
			}
		if (may('payroll.edit')) {
			for (const run of (await this.runs.list()).filter((r) => r.status === 'draft'))
				for (const r of run.rows.filter((x) => x.checks?.some((c) => c.blocking)))
					out.push({
						id: `payslip_blocking:${run.month}_${r.employeeId}`,
						kind: 'payslip_blocking',
						needs: 'fix',
						area: 'payroll',
						params: { name: r.name, month: run.month },
						askedBy: null,
						since: run.updatedAt,
						open: { path: ['/payroll/runs', run.month, 'payslips', r.employeeId, 'edit'], query: {} },
						answerable: false,
					});
			out.push(
				...(await this.peopleRows(
					people.filter((e) => !e.leftOn),
					now,
				)),
			);
		}
		if (may('stock.approve')) {
			for (const a of await everyPage((page) => this.stock.list({ status: 'pending', ...page })))
				out.push({
					id: `stock_approval:${a.id}`,
					kind: 'stock_approval',
					needs: 'approve',
					area: 'stock',
					params: { title: a.title, quantity: a.quantity, kind: a.kind },
					askedBy: a.requestedByName ?? a.requestedBy,
					since: a.requestedAt,
					open: { path: ['/stock/approvals'], query: { id: a.id } },
					answerable: false,
				});
		}
		// Left out when the stock can't be read, never the whole worklist and the bell's count.
		if (may('stock.adjust'))
			out.push(
				...(await this.belowZeroRows(principal).catch((error: unknown) => {
					this.logger.warn(`Stock rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		const today = istDay(now);
		// Audit IB-2: this asked for 'transfer.approve', which no role can hold; deciding a transfer is transfer.manage.
		if (principal && may('transfer.manage')) out.push(...(await this.transferRows(principal, today)));
		if (may('cash.manage')) out.push(...(await this.claimRows(principal, today)));
		if (may('setting.edit') && this.setup) out.push(...(await this.setup.rows(now)));
		if ((may('cash.count') || may('cash.manage')) && this.cashMoves)
			out.push(...(await this.cashMoves.rows(principal, now)));
		// V-10: left out when the books can't be read, never the whole worklist and the bell's count.
		if (may('accounts.post') && this.cashMoves?.bankRows)
			out.push(
				...(await this.cashMoves.bankRows().catch((error: unknown) => {
					this.logger.warn(`Bank rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		if (may('accounts.post') && this.ledger)
			out.push(
				...(await this.reversalRows(this.ledger, principal, today).catch((error: unknown) => {
					this.logger.warn(`Reversal rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		if (may('accounts.post') && this.paperBooks)
			out.push(
				...(await this.paperLeafRows(this.paperBooks, principal).catch((error: unknown) => {
					this.logger.warn(`Paper book rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		if (may('purchase.payment'))
			out.push(
				...(await this.payByLawRows(principal, now).catch((error: unknown) => {
					this.logger.warn(`Small suppliers' rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		if (may('product.edit') && this.hsnRates)
			out.push(
				...(await this.unratedRows(this.hsnRates, now).catch((error: unknown) => {
					this.logger.warn(`Product rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		if (may('product.edit') && this.products)
			out.push(
				...(await this.templateGoneRows(this.products, now).catch((error: unknown) => {
					this.logger.warn(`Measurement template rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		if (may('attachment.edit') && this.photoWork)
			out.push(
				...(await this.photoWork.worklistRows().catch((error: unknown) => {
					this.logger.warn(`Photo work left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		if (may('customer.update') && this.contactNotices)
			out.push(
				...(await this.contactNotices.worklistRows().catch((error: unknown) => {
					this.logger.warn(`Customer rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		out.push(...(await this.layoutRows(principal)), ...(await this.releaseRows(principal)));
		// W20: each row checks its own permission (posting to the books, or a super admin). A dispute read that fails
		// leaves its rows out, never the whole worklist and the bell's count.
		if (this.disputes)
			out.push(
				...(await this.disputes.worklistRows(principal).catch((error: unknown) => {
					this.logger.warn(`Dispute rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		// Round 4: an order read that fails leaves the Orders rows out, never the whole worklist and the bell's count.
		if (this.moneyHeld)
			out.push(
				...(await this.moneyHeld.worklistRows(principal).catch((error: unknown) => {
					this.logger.warn(`Order rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		// RI: a template read that fails leaves its rows out, never the whole worklist.
		if (this.templateInstalls)
			out.push(
				...(await this.templateInstalls.worklistRows(principal).catch((error: unknown) => {
					this.logger.warn(`Template rows left out of the worklist: ${String(error)}`);
					return [];
				})),
			);
		return this.named(out.sort((a, b) => b.since.localeCompare(a.since)));
	}

	/**
	 * N1 "Asked by me": what the signed-in person asked for that still waits on someone else: days changed and leave
	 * asked, penalty corrections, stock write-offs and counts, transfers and expense claims.
	 */
	async mine(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<WorklistRow[]> {
		if (!principal?.userId) return [];
		const me = principal.userId;
		const out: WorklistRow[] = [];
		const waiting = (
			id: string,
			kind: WorklistRow['kind'],
			area: WorklistRow['area'],
			params: WorklistRow['params'],
			since: string,
			open: WorklistRow['open'],
		): WorklistRow => ({ id, kind, needs: 'waiting', area, params, askedBy: me, since, open, answerable: false });
		const people = await this.employees.list();
		const name = (id: string) => people.find((e) => e.id === id)?.name ?? id;
		for (const a of asksOf(await this.attendance.myRequests(principal))) {
			const d = a.first;
			out.push(
				waiting(
					`${a.leave ? 'leave_asked' : 'attendance_change'}:${d.id}`,
					a.leave ? 'leave_asked' : 'attendance_change',
					'attendance',
					askParams(a, name),
					a.pending.askedAt,
					{ path: ['/payroll/attendance'], query: { month: d.day.slice(0, 7), locationId: d.locationId } },
				),
			);
		}
		for (const { record, correction } of await this.attendance.myPenaltyRequests(principal)) {
			const c = correction.change;
			out.push(
				waiting(
					`penalty_correction:${record.employeeId}.${record.month}.${correction.id}`,
					'penalty_correction',
					'attendance',
					{
						name: name(record.employeeId),
						month: record.month,
						change: c.kind,
						days: c.kind === 'cancel' ? 0 : c.days,
						leave: c.kind === 'add' ? (c.leaveKey ?? '') : '',
						reason: c.reason,
					},
					correction.askedAt,
					{
						path: ['/payroll/attendance'],
						query: { month: record.month, locationId: record.locationId, tab: 'penalties' },
					},
				),
			);
		}
		const stock = await everyPage((page) => this.stock.list({ status: 'pending', ...page }));
		for (const a of stock.filter((x) => x.requestedBy === me))
			out.push(
				waiting(
					`stock_approval:${a.id}`,
					'stock_approval',
					'stock',
					{ title: a.title, quantity: a.quantity, kind: a.kind },
					a.requestedAt,
					{ path: ['/stock/approvals'], query: { id: a.id } },
				),
			);
		const today = istDay(now);
		for (const row of await this.transferRows(principal, today))
			if (row.askedBy === me) out.push({ ...row, needs: 'waiting', answerable: false });
		for (const row of await this.claimRows(principal, today))
			if (row.askedBy === me) out.push({ ...row, needs: 'waiting' });
		// Brief 26 B5: deposits and moves this person made, still waiting.
		if (this.cashMoves) out.push(...(await this.cashMoves.mine(principal)));
		// Brief 26 N2: reviews this person asked for, and their Go Lives waiting for pictures.
		if (this.pages) {
			for (const r of await this.pages.reviewsAskedBy(me))
				out.push(
					waiting(
						`layout_review:${r.layoutId}`,
						'layout_review',
						'content',
						{ name: r.layoutName, page: r.pageType, note: '' },
						r.at,
						WorklistService.layoutOpen(r.pageType, r.layoutId),
					),
				);
			for (const w of await this.pages.waiting([], me))
				out.push(
					waiting(
						`layout_waiting:${w.layoutId}:${w.at}`,
						'layout_waiting',
						'content',
						{ name: w.layoutName, page: w.pageType },
						w.at,
						WorklistService.layoutOpen(w.pageType, w.layoutId),
					),
				);
		}
		return this.named(out.sort((a, b) => b.since.localeCompare(a.since)));
	}

	/** PE5 and OB: salaries under the State's minimum wage, and opening leave carried above a type's cap. */
	private async peopleRows(people: readonly Employee[], now: Date): Promise<WorklistRow[]> {
		const today = istDay(now);
		const { states } = await this.rules.forMonth(today.slice(0, 7));
		const stateOf = new Map((await this.locations.list()).map((l) => [l.id, l.stateCode]));
		return people.flatMap((e): WorklistRow[] => {
			const state = stateRulesFor(states, stateOf.get(e.locationId) ?? e.ptState);
			const s = e.structure;
			const short = minimumWageShortfall(
				{
					basic: paise(s.basic),
					da: paise(s.da),
					hra: paise(s.hra),
					special: paise(s.special),
					conveyance: paise(s.conveyance),
					other: paise(s.other),
				},
				e.skillLevel,
				state?.minimumWages,
				today,
			);
			const rows: WorklistRow[] = short
				? [
						{
							id: `salary_below_minimum:${e.id}`,
							kind: 'salary_below_minimum',
							needs: 'fix',
							area: 'payroll',
							params: { name: e.name, short: short / 100 },
							askedBy: null,
							since: e.updatedAt,
							open: { path: ['/payroll/employees'], query: { employeeId: e.id } },
							answerable: false,
						},
					]
				: [];
			for (const o of e.openingLeave ?? []) {
				const type = state?.leaveTypes?.find((t) => t.key === o.typeKey);
				const rule = type ? ruleFor(type, e) : null;
				// Leave that never lapses (maternity) has no cap to pass.
				const cap = rule && rule.validity.kind !== 'never' ? rule.carryMax : null;
				const carried = o.carried ?? 0;
				if (cap === null || carried <= cap || (e.openingLeaveAccepted ?? []).includes(o.typeKey)) continue;
				rows.push({
					id: `opening_leave_over_cap:${e.id}_${o.typeKey}`,
					kind: 'opening_leave_over_cap',
					needs: 'check',
					area: 'payroll',
					params: { name: e.name, leave: o.typeKey, carried, cap },
					askedBy: null,
					since: e.createdAt,
					open: { path: ['/payroll/employees'], query: { employeeId: e.id } },
					// ✓ accepts it; ✕ is put right on the employee's form (the worklist opens it).
					answerable: true,
				});
			}
			return rows;
		});
	}

	/** WL2: opening leave carried above a type's cap, accepted as it is; kept on the person and in the audit log. */
	private async acceptOpening(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		typeKey: string,
		now = new Date(),
	): Promise<{ done: true }> {
		// Users and Roles round 2: accepting opening leave is preparing payroll.
		if (!principal?.permissions.includes('payroll.edit'))
			throw new ForbiddenException(accountsRefusal('forbidden'));
		return this.transactions.withTransaction(async (context) => {
			// Read in the step: of two types accepted at the same moment the second is added to the first.
			const e = await this.employees.get(employeeId, context);
			if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
			const accepted = [...new Set([...(e.openingLeaveAccepted ?? []), typeKey])];
			await this.employees.save(
				{ ...e, openingLeaveAccepted: accepted, updatedAt: now.toISOString() },
				e.version,
				context,
			);
			await this.audit.append(
				{
					id: `aud_${randomUUID()}`,
					actorUserId: principal.userId,
					targetUserId: null,
					audience: 'admin',
					action: 'payroll.opening_leave.accept',
					entityType: 'employee',
					entityId: e.id,
					severity: 'info',
					retentionTier: 'financial_security',
					diffs: [],
					metadata: { typeKey },
					requestId: null,
					ipHash: null,
					userAgentHash: null,
					createdAt: now.toISOString(),
				},
				context,
			);
			return { done: true };
		});
	}

	/** The bell's count. */
	async count(principal: AuthenticatedPrincipal | undefined): Promise<{ count: number }> {
		return { count: (await this.rows(principal)).length };
	}

	/** ✓ or ✕ in a row: only yes-or-no items (attendance changes and leave asked for, by day). */
	async answer(
		principal: AuthenticatedPrincipal | undefined,
		id: string,
		approve: boolean,
		reason = '',
	): Promise<{ done: true }> {
		const [kind, ref] = id.split(':') as [string, string | undefined];
		const at = ref?.lastIndexOf('_') ?? -1;
		if (kind === 'transfer_request' && ref && this.transfers) {
			const t = (await this.rows(principal)).find((r) => r.id === id);
			if (!t) throw new NotFoundException(accountsRefusal('worklist_item_gone'));
			await this.transfers.decide(
				ref,
				{ approve, reason: reason || '', version: Number(t.params['version']) },
				principal,
			);
			return { done: true };
		}
		// Wallet brief W20: ✓ approves a write-off; ✕ declines it with the reason, kept in the order's History.
		if (kind === 'write_off_to_approve' && ref && this.disputes) {
			await this.disputes.answerWriteOff(ref, approve, reason, principal);
			return { done: true };
		}
		// Brief 26 B5: a deposit or a move made by someone else.
		if ((kind === 'cash_deposit' || kind === 'cash_move') && ref && this.cashMoves) {
			await this.cashMoves.decide(ref, approve, reason, principal);
			return { done: true };
		}
		if (kind === 'penalty_correction' && ref) {
			const [employeeId, month, correctionId] = ref.split('.') as [
				string,
				string | undefined,
				string | undefined,
			];
			if (!month || !correctionId) throw new BadRequestException(accountsRefusal('worklist_not_answerable'));
			await this.attendance.decidePenalty(principal, employeeId, month, correctionId, approve);
			return { done: true };
		}
		if (kind === 'opening_leave_over_cap' && ref && at > 0) {
			if (!approve) throw new BadRequestException(accountsRefusal('worklist_correct_on_page'));
			return this.acceptOpening(principal, ref.slice(0, at), ref.slice(at + 1));
		}
		if ((kind !== 'attendance_change' && kind !== 'leave_asked') || !ref || at < 1)
			throw new BadRequestException(accountsRefusal('worklist_not_answerable'));
		// Payfix (T A, bug 7): a leave asked over several days is answered for every day it asked for.
		const ask =
			kind === 'leave_asked'
				? asksOf(await this.attendance.pending(principal)).find((a) => a.first.id === ref)
				: undefined;
		const asked = ask?.days ?? [{ employeeId: ref.slice(0, at), day: ref.slice(at + 1) }];
		// One request has one answer: all its days are answered in one step, or none is and the row stays.
		await this.transactions.withTransaction(async () => {
			for (const d of asked) await this.attendance.decide(principal, d.employeeId, d.day, approve);
		});
		return { done: true };
	}
}

@ApiTags(API_TAGS.staff)
@Audience('admin')
// Each row shows by what the person may do, so the guard works out their full permissions (roles included).
@ResolvePermissions()
@Controller('admin/worklist')
export class WorklistController {
	constructor(private readonly worklist: WorklistService) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'worklist', summary: 'Everything waiting on me (WL1)' })
	rows(@Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.rows(principal);
	}

	@WithinReach('see')
	@Get('count')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'worklistCount', summary: 'How many items wait on me, for the bell (WL1)' })
	count(@Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.count(principal);
	}

	@WithinReach('act')
	@Post(':id/approve')
	@ApiOperation({ operationId: 'worklistApprove', summary: 'Answer a yes-or-no row with ✓ (WL1)' })
	approve(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.answer(principal, id, true);
	}

	@WithinReach('act')
	@Post(':id/reject')
	@ApiOperation({ operationId: 'worklistReject', summary: 'Answer a yes-or-no row with ✕, with a reason (WL1)' })
	reject(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(WorklistAnswer)) body: WorklistAnswer,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.worklist.answer(principal, id, false, body.reason);
	}

	@WithinReach('see')
	@Get('mine')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'worklistMine', summary: 'What I asked for that still waits (N1)' })
	mine(@Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.mine(principal);
	}
}
