import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type {
	AgeingSide,
	AuditChip,
	AuditReport,
	AuditReportQuery,
	AuditReportRow,
	LedgerEntry,
	OutstandingAgeing,
	OutstandingAgeingQuery,
	PurchaseEntry,
} from '@saha-textile/contracts';
import {
	SUPER_ADMIN_ROLE_KEY,
	accountDues,
	ageingBuckets,
	auditCategories,
	billOwedAsAt,
	istDay,
	isBooksAudit,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type BusinessRepository,
	type LedgerRepository,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type RoleRepository,
	type SupplierPaymentRepository,
} from '@saha-textile/core-domain';

import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BUSINESS_REPOSITORY,
	LEDGER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	ROLE_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

const paise = (inr: number) => Math.round(inr * 100);
/** The most audit entries one report reads (narrow the period beyond this). */
const MAX_AUDIT = 10_000;
/** A business account's rows read per page for its ageing. */
const ACCOUNT_PAGE = 1_000;
/** Before any book this business could hold: every posted bill up to the day aged on. */
const BOOKS_BEGIN = '2000-01-01';

type AgeingParty = { partyId: string; name: string; rows: { dueOn: string; duePaise: number }[] };
const CHIPS: readonly AuditChip[] = ['all', 'edits', 'backdated', 'cancelled', 'unlocks', 'takeovers', 'superAdmin'];

/** IST midnight of a day, as an instant. */
const istStart = (day: string) => new Date(Date.parse(`${day}T00:00:00+05:30`)).toISOString();
const istEnd = (day: string) => new Date(Date.parse(`${day}T23:59:59.999+05:30`)).toISOString();

/**
 * Outstanding with ageing (accounts brief U5) and the audit report (U8). V-12 (audit, 12 Dec 2026): ageing is as at
 * any day up to today. A business customer owes what its own account says, the oldest due first (so the report,
 * the business page and the statement show one balance); a supplier is owed what each posted bill still owed at the
 * end of that day. The audit report lists every change across the books in a period, by kind, with who made it.
 */
@Injectable()
export class BooksReportsService {
	constructor(
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'list'>,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'list'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween'>,
		@Inject(SUPPLIER_PAYMENT_REPOSITORY) private readonly payments: Pick<SupplierPaymentRepository, 'forSupplier'>,
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: Pick<PurchaseReturnRepository, 'forSupplier'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'list'>,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'listActiveForRole'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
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
					(await this.accountRows(b.id, asAt)).map((row) => ({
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

	private async accountRows(businessId: string, asAt: string): Promise<LedgerEntry[]> {
		const rows: LedgerEntry[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.accounts.list(businessId, 'receivable', {
				to: asAt,
				page,
				pageSize: ACCOUNT_PAGE,
			});
			rows.push(...found.rows);
			if (page * ACCOUNT_PAGE >= found.total) return rows;
		}
	}

	/** V-12: each bill posted by `asAt`, less what was paid and credited on it by the end of that day. */
	private async supplierDues(asAt: string): Promise<AgeingParty[]> {
		const bySupplier = new Map<string, { name: string; bills: PurchaseEntry[] }>();
		for (const e of await this.entries.postedBetween(BOOKS_BEGIN, asAt)) {
			const party = bySupplier.get(e.supplierId) ?? { name: e.supplierName, bills: [] };
			party.bills.push(e);
			bySupplier.set(e.supplierId, party);
		}
		const parties: AgeingParty[] = [];
		for (const [supplierId, { name, bills }] of bySupplier) {
			const [payments, returns] = await Promise.all([
				this.payments.forSupplier(supplierId),
				this.returns.forSupplier(supplierId),
			]);
			const rows = bills.map((bill) => ({
				dueOn: bill.dueOn,
				duePaise: billOwedAsAt(
					{ totalPaise: paise(bill.totals.totalINR) },
					payments
						.filter((p) => p.purchaseEntryId === bill.id)
						.map((p) => ({
							paidOn: p.paidOn,
							amountPaise: paise(p.amountINR) + paise(p.tdsINR),
							reversedOn: p.reversedAt ? istDay(p.reversedAt) : null,
						})),
					returns
						.filter((r) => r.purchaseEntryId === bill.id && r.status !== 'draft')
						.map((r) => ({
							sentOn: r.sentAt ? istDay(r.sentAt) : null,
							totalPaise: paise(r.totalINR),
							givenBack: r.settlements
								.filter((g) => g.how === 'refund' || g.how === 'written_off')
								.map((g) => ({ on: g.date, amountPaise: paise(g.amountINR) })),
						})),
					asAt,
				),
			}));
			parties.push({ partyId: supplierId, name, rows });
		}
		return parties;
	}

	/** The users holding the super admin role now. */
	private async superAdmins(): Promise<Set<string>> {
		const role = await this.roles.findByKey(SUPER_ADMIN_ROLE_KEY);
		if (!role) return new Set();
		return new Set((await this.assignments.listActiveForRole(role.id)).map((a) => a.userId));
	}

	/** U8: the books' changes in the period, by chip, searched, one page at a time; counts per chip. */
	async auditReport(query: AuditReportQuery): Promise<AuditReport> {
		const entries = [];
		for (let page = 1; ; page += 1) {
			const found = await this.audit.list({
				from: istStart(query.from),
				to: istEnd(query.to),
				page,
				pageSize: 200,
			});
			entries.push(...found.items.filter(isBooksAudit));
			if (page * 200 >= found.total || !found.items.length || page * 200 >= MAX_AUDIT) break;
		}
		const supers = await this.superAdmins();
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
		for (const e of entries) {
			const reason = typeof e.metadata['reason'] === 'string' ? ` · ${e.metadata['reason']}` : '';
			rows.push({
				id: e.id,
				at: e.createdAt,
				who: await nameOf(e.actorUserId),
				action: e.action,
				entityType: e.entityType,
				entityId: e.entityId,
				detail:
					e.diffs
						.map((d) => `${d.field}: ${String(d.before ?? '—')} → ${String(d.after ?? '—')}`)
						.join('; ') + reason,
				categories: auditCategories(e, supers),
			});
		}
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
		return { rows: sorted.slice(start, start + query.pageSize), total: sorted.length, counts };
	}
}
