import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type {
	AgeingSide,
	AuditChip,
	AuditLog,
	AuditReport,
	AuditReportQuery,
	AuditReportRow,
	ExpenseBill,
	LedgerEntry,
	PartyOpening,
	OutstandingAgeing,
	OutstandingAgeingQuery,
	PurchaseEntry,
	SelfInvoice,
} from '@saha-textile/contracts';
import {
	SUPER_ADMIN_ROLE_KEY,
	accountDues,
	ageingBuckets,
	auditCategories,
	istDay,
	auditDetail,
	isBooksAudit,
	supplierRowsAsAt,
	istDayBounds,
	type SupplierRowAsAt,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type BusinessRepository,
	type DateRulesRepository,
	type ExpenseBillRepository,
	type LedgerRepository,
	type PartyOpeningRepository,
	type PaymentVoucherRepository,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type RoleRepository,
	type SelfInvoiceRepository,
	type SupplierPaymentRepository,
} from '@saha-textile/core-domain';

import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BUSINESS_REPOSITORY,
	DATE_RULES_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	LEDGER_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	ROLE_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

const paise = (inr: number) => Math.round(inr * 100);
/** The most audit entries one report reads (narrow the period beyond this). */
const MAX_AUDIT = 10_000;
/** A business account's rows read per page for its ageing. */
const ACCOUNT_PAGE = 1_000;
/** Purchase entries and self-invoices read per page for the creditors' ageing. */
const DOCUMENT_PAGE = 100;
/** Before any book this business could hold, and after any: every posted purchase entry, whatever its bill day. */
const BOOKS_BEGIN = '2000-01-01';
const BOOKS_END = '9999-12-31';

type AgeingParty = { partyId: string; name: string; rows: { dueOn: string; duePaise: number }[] };
const CHIPS: readonly AuditChip[] = ['all', 'edits', 'backdated', 'cancelled', 'unlocks', 'takeovers', 'superAdmin'];

/**
 * Outstanding with ageing (accounts brief U5) and the audit report (U8). V-12 (audit, 12 Dec 2026): ageing is as at
 * any day up to today. A business customer owes what its own account says, the oldest due first (so the report,
 * the business page and the statement show one balance); a supplier is owed what each document the Suppliers ledger
 * carried at the end of that day still owed (core `supplierRowsAsAt`: purchase entries, expense bills, self-invoices,
 * bills still unpaid when the books started, the business account's set-offs), so the creditors schedule as at 31 March adds up to that ledger. The audit report
 * lists every change across the books in a period, by kind, with who made it.
 */
@Injectable()
export class BooksReportsService {
	constructor(
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'list'>,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'list'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween' | 'list'>,
		@Inject(SUPPLIER_PAYMENT_REPOSITORY) private readonly payments: Pick<SupplierPaymentRepository, 'forSupplier'>,
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: Pick<PurchaseReturnRepository, 'forSupplier'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'list'>,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'listActiveForRole'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'list'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forSupplier'>,
		@Inject(PARTY_OPENING_REPOSITORY)
		private readonly openings: Pick<PartyOpeningRepository, 'standingPayables'>,
		@Inject(DATE_RULES_REPOSITORY) private readonly dateRules: Pick<DateRulesRepository, 'get'>,
	) {}

	/** U5: each party's dues by age on `asAt` (today when left out, never after today), largest first. */
	async ageing(side: AgeingSide, query: OutstandingAgeingQuery = {}, now = new Date()): Promise<OutstandingAgeing> {
		const today = istDay(now);
		const asAt = query.asAt ?? today;
		if (asAt > today) throw new BadRequestException(accountsRefusal('ageing_as_at_future'));
		const parties = side === 'customers' ? await this.customerDues(asAt) : await this.supplierDues(asAt);
		const rows = parties
			.map((p) => ({ partyId: p.partyId, name: p.name, ...ageingBuckets(p.rows, asAt) }))
			.filter((r) => r.total > 0)
			.sort((a, b) => b.total - a.total);
		const totals = rows.reduce(
			(sum, r) => ({
				notDue: sum.notDue + r.notDue,
				days1to30: sum.days1to30 + r.days1to30,
				days31to60: sum.days31to60 + r.days31to60,
				days61to90: sum.days61to90 + r.days61to90,
				over90: sum.over90 + r.over90,
				total: sum.total + r.total,
			}),
			{ notDue: 0, days1to30: 0, days31to60: 0, days61to90: 0, over90: 0, total: 0 },
		);
		return { side, asAt, rows, totals };
	}

	/** V-12: every business account's rows up to the end of `asAt`, its dues the oldest first. */
	private async customerDues(asAt: string): Promise<AgeingParty[]> {
		const parties: AgeingParty[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.businesses.list({ role: 'all', page, pageSize: 100 });
			for (const b of found.items) {
				const rows = accountDues(
					(await this.accountRows(b.id, 'receivable', asAt)).map((row) => ({
						dueOn: row.dueOn ?? istDay(row.at),
						amountPaise: paise(row.amountINR),
					})),
				);
				if (rows.length) parties.push({ partyId: b.id, name: b.tradeName || b.legalName, rows });
			}
			if (page * 100 >= found.total || !found.items.length) break;
		}
		return parties;
	}

	private async accountRows(
		businessId: string,
		side: 'receivable' | 'payable',
		asAt: string,
	): Promise<LedgerEntry[]> {
		const rows: LedgerEntry[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.accounts.list(businessId, side, {
				to: asAt,
				page,
				pageSize: ACCOUNT_PAGE,
			});
			rows.push(...found.rows);
			if (page * ACCOUNT_PAGE >= found.total) return rows;
		}
	}

	/**
	 * V-12 (review P5): every supplier with a purchase entry, an expense bill, a self-invoice or an opening bill, aged on
	 * what each document still owed at the end of `asAt`; a bill paid beyond what it owed and a set-off settle the oldest
	 * dues first.
	 */
	private async supplierDues(asAt: string): Promise<AgeingParty[]> {
		return (await this.suppliersAsAt(asAt)).map(({ rows, ...party }) => ({ ...party, rows: accountDues(rows) }));
	}

	/** What each supplier was owed at the end of `asAt`, paper by paper (core `supplierRowsAsAt`). */
	async suppliersAsAt(asAt: string): Promise<{ partyId: string; name: string; rows: SupplierRowAsAt[] }[]> {
		const [posted, voided, bills, invoices, openingBills] = await Promise.all([
			this.entries.postedBetween(BOOKS_BEGIN, BOOKS_END),
			this.voidedEntries(asAt),
			this.expenseBills.list({ to: asAt }),
			this.issuedSelfInvoices(asAt),
			this.openings.standingPayables(),
		]);
		type Held = {
			name: string;
			entries: PurchaseEntry[];
			expenseBills: ExpenseBill[];
			selfInvoices: SelfInvoice[];
			openings: PartyOpening[];
		};
		const bySupplier = new Map<string, Held>();
		const held = (supplierId: string, name: string): Held => {
			const found = bySupplier.get(supplierId) ?? {
				name,
				entries: [],
				expenseBills: [],
				selfInvoices: [],
				openings: [],
			};
			bySupplier.set(supplierId, found);
			return found;
		};
		for (const e of [...posted, ...voided]) held(e.supplierId, e.supplierName).entries.push(e);
		for (const b of bills) held(b.supplierId, b.supplierName).expenseBills.push(b);
		for (const i of invoices) held(i.supplierId, i.supplierName).selfInvoices.push(i);
		for (const o of openingBills) held(o.businessId, o.partyName).openings.push(o);
		const parties: { partyId: string; name: string; rows: SupplierRowAsAt[] }[] = [];
		for (const [supplierId, documents] of bySupplier) {
			const [payments, returns, vouchers, accountRows] = await Promise.all([
				this.payments.forSupplier(supplierId),
				this.returns.forSupplier(supplierId),
				this.vouchers.forSupplier(supplierId),
				this.accountRows(supplierId, 'payable', asAt),
			]);
			const rows = supplierRowsAsAt({ ...documents, payments, returns, vouchers, accountRows }, asAt);
			parties.push({ partyId: supplierId, name: documents.name, rows });
		}
		return parties;
	}

	/** Voided purchase entries: one voided after `asAt` was still owed that day. */
	private async voidedEntries(asAt: string): Promise<PurchaseEntry[]> {
		const out: PurchaseEntry[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.entries.list({ filter: 'void', page, pageSize: DOCUMENT_PAGE, today: asAt });
			out.push(...found.items);
			if (page * DOCUMENT_PAGE >= found.total || !found.items.length) return out;
		}
	}

	/** Self-invoices received by `asAt` (one issued that day was received by then), every status. */
	private async issuedSelfInvoices(asAt: string): Promise<SelfInvoice[]> {
		const out: SelfInvoice[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.selfInvoices.list({
				from: BOOKS_BEGIN,
				to: asAt,
				search: '',
				filter: 'all',
				page,
				pageSize: DOCUMENT_PAGE,
				dueSoonFrom: asAt,
			});
			out.push(...found.items);
			if (page * DOCUMENT_PAGE >= found.total || !found.items.length) return out;
		}
	}

	/** The users holding the super admin role now. */
	private async superAdmins(): Promise<Set<string>> {
		const role = await this.roles.findByKey(SUPER_ADMIN_ROLE_KEY);
		if (!role) return new Set();
		return new Set((await this.assignments.listActiveForRole(role.id)).map((a) => a.userId));
	}

	/**
	 * Every change to the books in a period, as the audit report's rows (unsorted), and whether that is all of them:
	 * the audit log is read up to `MAX_AUDIT` entries of the period, so `complete` is false when the period holds more.
	 * A caller that must hand over the whole period (the edit log export) refuses rather than hand over a part.
	 */
	async auditRows(period: { from: string; to: string }): Promise<{ rows: AuditReportRow[]; complete: boolean }> {
		const [from, to] = istDayBounds(period.from, period.to);
		// By id: an entry written while the log is read moves the others down, and one of them comes on two pages.
		const entries = new Map<string, AuditLog>();
		let complete = true;
		for (let page = 1; ; page += 1) {
			const found = await this.audit.list({
				from,
				to,
				page,
				pageSize: 200,
			});
			for (const entry of found.items.filter(isBooksAudit)) entries.set(entry.id, entry);
			if (page * 200 >= found.total || !found.items.length) break;
			if (page * 200 >= MAX_AUDIT) {
				complete = false;
				break;
			}
		}
		const supers = await this.superAdmins();
		const { lateAfterDays } = await this.dateRules.get();
		const names = new Map<string, string>();
		const nameOf = async (id: string | null) => {
			if (!id) return '';
			if (!names.has(id)) {
				const user = await this.admins.findById(id).catch(() => null);
				names.set(id, user?.displayName || user?.email || user?.username || id);
			}
			return names.get(id) as string;
		};
		const rows: AuditReportRow[] = [];
		for (const e of entries.values()) {
			rows.push({
				id: e.id,
				at: e.createdAt,
				who: await nameOf(e.actorUserId),
				action: e.action,
				entityType: e.entityType,
				entityId: e.entityId,
				detail: auditDetail(e),
				categories: auditCategories(e, supers, lateAfterDays),
			});
		}
		return { rows, complete };
	}

	/** U8: the books' changes in the period, by chip, searched, one page at a time; counts per chip. */
	async auditReport(query: AuditReportQuery): Promise<AuditReport> {
		const { rows, complete } = await this.auditRows(query);
		const words = query.q?.toLowerCase();
		const searched = words
			? rows.filter((r) =>
					[r.who, r.action, r.entityId ?? '', r.detail].some((text) => text.toLowerCase().includes(words)),
				)
			: rows;
		const counts = Object.fromEntries(
			CHIPS.map((chip) => [
				chip,
				chip === 'all' ? searched.length : searched.filter((r) => r.categories.includes(chip)).length,
			]),
		) as AuditReport['counts'];
		const chosen =
			query.chip === 'all' ? searched : searched.filter((r) => r.categories.includes(query.chip as never));
		const sorted = [...chosen].sort((a, b) => b.at.localeCompare(a.at));
		const start = (query.page - 1) * query.pageSize;
		return { rows: sorted.slice(start, start + query.pageSize), total: sorted.length, counts, complete };
	}
}
