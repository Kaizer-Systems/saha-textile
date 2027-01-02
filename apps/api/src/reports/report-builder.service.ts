import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Optional,
	NotFoundException,
} from '@nestjs/common';
import {
	VoucherKind,
	type AuditLogEntry,
	type CreditNote,
	type ReportCatalogue,
	type ReportDataset,
	type ReportDefinition,
	type ReportDefinitionEdit,
	type ReportDefinitionWrite,
	type ReportRun,
	type ReportTable,
} from '@saha-textile/contracts';
import {
	AUDIT_REPORT_SHOPPER_ACTIONS,
	AUDIT_REPORT_TEMPLATES,
	firstMomentAfter,
	firstMomentOf,
	indiaClockOf,
	INSIGHT_REPORT_DATASETS,
	istDay,
	monthEnd,
	noteGstINR,
	REPORT_DATASETS,
	resolveRole,
	runReport,
	specProblems,
	todayInIndia,
	type InsightReportDataset,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type CompanyRepository,
	type CreditNoteRepository,
	type GeneralLedgerRepository,
	type OrderPaymentRepository,
	type ReportDefinitionRepository,
	type ReportRow,
	type TaxInvoiceRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { adminNames } from '../common/admin-names';
import { yearStartMonthOf } from '../common/company-year';
import { addingOnce } from '../common/once/adding-once';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	REPORT_DEFINITION_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { InsightsReportSources } from '../insights/insights-report-sources';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';
import { everyPage } from '../common/every-page';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);
/** K9: a payment taken by bank transfer, payment link or the UPI ID on invoices, at no store. */
export const NOT_AT_A_STORE = 'Not at a store';
/** The preview shows this many rows; a run at most `RUN_LIMIT`. */
export const PREVIEW_LIMIT = 50;
export const RUN_LIMIT = 5_000;
/** How many vouchers a period may read before the report is refused (narrow the period). */
const MAX_VOUCHERS = 20_000;
/** Brief 26 AU2: the audit trail, its source and its starting reports are for those who may see the audit trail. */
const AUDIT_PERMISSION = 'audit.index';
const BUILT_IN_PREFIX = 'rpt_audit_';
const mayAudit = (principal: AuthenticatedPrincipal | undefined) => !!principal?.permissions.includes(AUDIT_PERMISSION);

/**
 * Brief 26 N9: whether a sale was live at each record's moment, from the sales started, ended and cancelled in the
 * same trail: a sale ended in the period with no start in it was live from the period's start.
 */
export function saleTimeline(entries: readonly AuditLogEntry[]): (e: AuditLogEntry) => boolean {
	const sorted = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const ends = (a: string) => a === 'event.sale.end' || a === 'event.sale.cancel';
	let live = 0;
	let before = 0;
	for (const e of sorted) {
		if (e.action === 'event.sale.start') live += 1;
		else if (ends(e.action)) {
			if (live > 0) live -= 1;
			else before += 1;
		}
	}
	const liveAt = new Map<string, boolean>();
	live = before;
	for (const e of sorted) {
		if (e.action === 'event.sale.start') live += 1;
		else if (ends(e.action)) live = Math.max(0, live - 1);
		liveAt.set(e.id, live > 0);
	}
	return (e) => liveAt.get(e.id) === true;
}

/** AU2: the starting audit reports as saved reports, for this month (a moving period), never edited or deleted. */
export function auditTemplates(now: Date): ReportDefinition[] {
	const today = istDay(now);
	const month = today.slice(0, 7);
	return AUDIT_REPORT_TEMPLATES.map((t) => ({
		id: `${BUILT_IN_PREFIX}${t.code.slice(3).toLowerCase()}`,
		name: `${t.code} · ${t.name}`,
		folder:
			t.kind === 'business'
				? 'Audit: for this business'
				: t.kind === 'any'
					? 'Audit: for any business'
					: 'Audit: software usage',
		spec: {
			dataset: 'auditLines',
			columns: [...t.columns],
			filters: t.filters.map((f) => ({ ...f, values: [...f.values] })),
			match: 'all',
			groups: [],
			groupBy: [...t.groupBy],
			totals: [...t.totals],
			sort: t.sort,
			// Business Insights B3: the starting reports add up, with no date groups and no Columns field.
			aggregates: {},
			buckets: {},
			pivot: null,
		},
		periodPreset: 'this_month',
		from: `${month}-01`,
		to: monthEnd(month),
		openTo: 'all',
		roleIds: [],
		createdBy: null,
		createdByName: 'Saha Textile',
		createdAt: '2026-11-26T00:00:00.000Z',
		updatedAt: '2026-11-26T00:00:00.000Z',
		version: 0,
	}));
}

/** A credit note in a report: a commercial one is a kind of its own, so it can be told apart and left out. */
const noteKind = (note: Pick<CreditNote, 'commercial'>): string =>
	note.commercial ? 'commercialCreditNote' : 'creditNote';

/** The GST a document or its line adds (or takes off, `sign` -1): none on a commercial credit note. */
const taxOf = (money: Pick<CreditNote, 'cgstINR' | 'sgstINR' | 'igstINR'>, sign: number, commercial: boolean) => {
	const gst = noteGstINR({ ...money, commercial });
	return {
		cgst: sign * paise(gst.cgstINR),
		sgst: sign * paise(gst.sgstINR),
		igst: sign * paise(gst.igstINR),
		tax: sign * paise(gst.taxINR),
	};
};

/**
 * The custom report builder (accounts brief V1, V2). Rows of the chosen data are read for the period, only at the
 * locations the person may see, and worked into the table by core `runReport`. Saved reports keep the choices; who may
 * open one is its maker, chosen roles, or everyone who may see the figures.
 */
@Injectable()
export class ReportBuilderService {
	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'listVouchers' | 'chart' | 'getVoucher'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'listRegistrations' | 'getProfile'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForGstin'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly creditNotes: Pick<CreditNoteRepository, 'listForGstin'>,
		@Inject(REPORT_DEFINITION_REPOSITORY) private readonly definitions: ReportDefinitionRepository,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'listActiveForUser'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(LocationsService) private readonly locations: Pick<LocationsService, 'list'>,
		// Brief 26 AU2: the audit trail as a source (optional, so an older composition still starts).
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'list'> | null = null,
		// Business Insights B3: order lines, orders, customers, returns, stock, purchases and shipments.
		@Inject(InsightsReportSources)
		private readonly insightSources: Pick<InsightsReportSources, 'rows'> | null = null,
		// Revision 11 (K9): payments by location, method and machine (optional, so an older composition still starts).
		@Optional()
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'listMarkedReceived'> | null = null,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/** V1 "Report on" and "Columns": each kind of data and its fields. */
	catalogue(): ReportCatalogue {
		return Object.fromEntries(
			Object.entries(REPORT_DATASETS).map(([key, fields]) => [
				key,
				fields.map((f) => ({ key: f.key, type: f.type, summable: f.summable })),
			]),
		) as ReportCatalogue;
	}

	/** Location ids and names the person may see. */
	private async visible(principal: AuthenticatedPrincipal | undefined): Promise<Map<string, string>> {
		return new Map((await this.locations.list(principal)).map((l) => [l.id, l.name]));
	}

	private async ledgerLines(from: string, to: string, places: Map<string, string>): Promise<ReportRow[]> {
		const chart = await this.books.chart();
		const ledgers = new Map(chart.ledgers.map((l) => [l.id, l]));
		const groups = new Map(chart.groups.map((g) => [g.id, g.name]));
		const rows: ReportRow[] = [];
		let read = 0;
		for (let page = 1; ; page += 1) {
			const found = await this.books.listVouchers({
				from,
				to,
				kinds: VoucherKind.options,
				search: '',
				page,
				pageSize: 500,
			});
			read += found.items.length;
			if (found.total > MAX_VOUCHERS) throw refuse('report_too_large');
			for (const voucher of found.items)
				for (const line of voucher.source?.type === 'yearClose' ? [] : voucher.lines) {
					if (!places.has(line.locationId)) continue;
					const ledger = ledgers.get(line.ledgerId);
					rows.push({
						date: voucher.date,
						month: voucher.date.slice(0, 7),
						voucher: voucher.number,
						voucherKind: voucher.kind,
						source: voucher.source?.type ?? '',
						ledger: ledger?.name ?? line.ledgerId,
						group: ledger ? (groups.get(ledger.groupId) ?? '') : '',
						location: places.get(line.locationId) as string,
						narration: line.narration || voucher.narration,
						debit: line.debitPaise,
						credit: line.creditPaise,
						net: line.debitPaise - line.creditPaise,
					});
				}
			if (read >= found.total || !found.items.length) break;
		}
		return rows;
	}

	/**
	 * Issued tax invoices (not cancelled) and issued credit notes of every GSTIN in the period, at visible locations. The
	 * commercial notes are among them, as their own kind of document, with no GST taken off (date rules, QG).
	 */
	private async documents(from: string, to: string, places: Map<string, string>) {
		const registrations = await this.company.listRegistrations();
		const lists = await Promise.all(
			registrations.map(async (r) => ({
				invoices: await this.invoices.listForGstin(r.gstin, from, to),
				notes: await this.creditNotes.listForGstin(r.gstin, from, to, { commercial: true }),
			})),
		);
		return {
			invoices: lists
				.flatMap((l) => l.invoices)
				.filter((i) => i.status !== 'cancelled' && places.has(i.locationId)),
			notes: lists.flatMap((l) => l.notes).filter((n) => n.status === 'issued' && places.has(n.locationId)),
		};
	}

	private async invoiceLines(from: string, to: string, places: Map<string, string>): Promise<ReportRow[]> {
		const { invoices, notes } = await this.documents(from, to, places);
		const docs = [
			...invoices.map((doc) => ({ doc, kind: 'invoice', number: doc.number, sign: 1, commercial: false })),
			...notes.map((doc) => ({
				doc,
				kind: noteKind(doc),
				number: doc.number ?? '',
				sign: -1,
				commercial: doc.commercial,
			})),
		];
		return docs.flatMap(({ doc, kind, number, sign, commercial }) =>
			doc.lines.map((line) => ({
				date: doc.date,
				month: doc.date.slice(0, 7),
				document: number,
				documentKind: kind,
				gstin: doc.gstin,
				location: places.get(doc.locationId) as string,
				buyer: doc.buyer.name,
				buyerGstin: doc.buyer.gstin ?? '',
				state: doc.buyer.stateCode,
				product: line.title,
				sku: line.sku,
				hsn: line.hsn,
				unit: line.unit,
				quantity: sign * line.quantity,
				ratePercent: line.ratePercent,
				taxable: sign * paise(line.taxableINR),
				...taxOf(line, sign, commercial),
				total: sign * paise(line.totalINR),
			})),
		);
	}

	/** One row per document, with its cost of goods from its posting (a credit note's cost comes back). */
	private async invoiceRows(from: string, to: string, places: Map<string, string>): Promise<ReportRow[]> {
		const { invoices, notes } = await this.documents(from, to, places);
		const chart = await this.books.chart();
		let cogs: string | null = null;
		try {
			cogs = resolveRole(chart.ledgers, 'cost_of_goods_sold').id;
		} catch {
			cogs = null;
		}
		const costOf = async (voucherId: string | null) => {
			if (!cogs || !voucherId) return 0;
			const voucher = await this.books.getVoucher(voucherId);
			return (voucher?.lines ?? [])
				.filter((l) => l.ledgerId === cogs)
				.reduce((sum, l) => sum + l.debitPaise - l.creditPaise, 0);
		};
		const docs = [
			...invoices.map((doc) => ({
				doc,
				kind: 'invoice',
				number: doc.number,
				sign: 1,
				order: doc.orderNumber,
				commercial: false,
			})),
			...notes.map((doc) => ({
				doc,
				kind: noteKind(doc),
				number: doc.number ?? '',
				sign: -1,
				order: '',
				commercial: doc.commercial,
			})),
		];
		return Promise.all(
			docs.map(async ({ doc, kind, number, sign, order, commercial }) => {
				const taxable = sign * paise(doc.taxableINR);
				const cost = await costOf(doc.voucherId);
				return {
					date: doc.date,
					month: doc.date.slice(0, 7),
					document: number,
					documentKind: kind,
					gstin: doc.gstin,
					location: places.get(doc.locationId) as string,
					buyer: doc.buyer.name,
					buyerGstin: doc.buyer.gstin ?? '',
					state: doc.buyer.stateCode,
					order,
					taxable,
					tax: taxOf(doc, sign, commercial).tax,
					total: sign * paise(doc.totalINR),
					cost,
					margin: taxable - cost,
				};
			}),
		);
	}

	private rows(dataset: ReportDataset, from: string, to: string, places: Map<string, string>) {
		if (dataset === 'payments') return this.paymentRows(from, to, places);
		if (dataset === 'ledgerLines') return this.ledgerLines(from, to, places);
		if (dataset === 'invoiceLines') return this.invoiceLines(from, to, places);
		if (dataset === 'auditLines') return this.auditLines(from, to);
		return this.invoiceRows(from, to, places);
	}

	/**
	 * Revision 11 (K9): payments marked against a payment method and received in the period, by where they were taken
	 * (a store the person may see, or not at a store), method and machine or QR code; amounts in paise.
	 */
	private async paymentRows(from: string, to: string, places: Map<string, string>): Promise<ReportRow[]> {
		const found = (await this.payments?.listMarkedReceived(from, to)) ?? [];
		const rows: ReportRow[] = [];
		for (const payment of found) {
			const place = payment.placeLocationId ?? null;
			if (place && !places.has(place)) continue;
			const day = payment.receivedOn as string;
			rows.push({
				date: day,
				month: day.slice(0, 7),
				location: place ? (payment.placeName ?? (places.get(place) as string)) : NOT_AT_A_STORE,
				method: payment.methodName?.en ?? payment.method,
				instrument: payment.instrumentName ?? '',
				reference: payment.reference ?? '',
				payments: 1,
				amount: paise(payment.amountINR),
			});
		}
		return rows;
	}

	/**
	 * Brief 26 AU2: the admin's audit records in the period (up to 5,000, newest first), one row per field changed,
	 * India's date and time, the module (the action's first part), and a numeric change's size in %. Of what shoppers
	 * do it holds only the refused tries to prove an account is theirs (`AUDIT_REPORT_SHOPPER_ACTIONS`).
	 */
	private async auditLines(from: string, to: string): Promise<ReportRow[]> {
		const { audit } = this;
		if (!audit) return [];
		const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
		const names = new Map<string, string>();
		const entries: AuditLogEntry[] = [];
		const wanted = [
			{ audience: 'admin' as const },
			...AUDIT_REPORT_SHOPPER_ACTIONS.map((action) => ({ audience: 'storefront' as const, action })),
		];
		for (const which of wanted)
			entries.push(
				...(await everyPage((page) =>
					audit.list({ ...which, from: firstMomentOf(from), to: firstMomentAfter(to), ...page }),
				)),
			);
		const saleLive = saleTimeline(entries);
		const rows: ReportRow[] = [];
		for (const e of entries) {
			const day = istDay(e.createdAt);
			const time = indiaClockOf(e.createdAt);
			const text = (key: string) => (typeof e.metadata[key] === 'string' ? (e.metadata[key] as string) : '');
			const askedBy = text('askedBy');
			const weekday = days[new Date(day).getUTCDay()] as string;
			const hour = Number(time.slice(0, 2));
			const base = {
				date: day,
				month: day.slice(0, 7),
				time,
				weekday,
				who: await this.nameOf(e.actorUserId, names),
				module: e.action.split('.')[0] as string,
				action: e.action,
				record: `${e.entityType ?? ''} ${e.entityId ?? ''}`.trim(),
				reason: text('reason'),
				changes: 1,
				// Brief 26 N9-N11.
				askedBy: await this.nameOf(askedBy || null, names),
				device: text('device'),
				network: text('networkMark'),
				method: text('method'),
				oddHours: hour < 7 || hour >= 21 || weekday === 'Sun' ? 'yes' : 'no',
				selfApproved: askedBy && askedBy === e.actorUserId ? 'yes' : 'no',
				saleLive: saleLive(e) ? 'yes' : 'no',
			};
			const diffs = e.diffs.length ? e.diffs : [{ field: '', before: undefined, after: undefined }];
			for (const d of diffs) {
				const before = typeof d.before === 'number' ? d.before : null;
				const after = typeof d.after === 'number' ? d.after : null;
				rows.push({
					...base,
					field: d.field,
					before: d.before === undefined || d.before === null ? '' : String(d.before),
					after: d.after === undefined || d.after === null ? '' : String(d.after),
					changePercent:
						before !== null && after !== null && before !== 0
							? Math.round(((after - before) / before) * 1000) / 10
							: null,
				});
			}
		}
		return rows;
	}

	/** AU1: the person's name for the audit source (display name, else username, else email, else their id). */
	private async nameOf(id: string | null, names: Map<string, string>): Promise<string> {
		if (!id) return '';
		const known = names.get(id);
		if (known !== undefined) return known;
		const user = await this.admins.findById(id).catch(() => null);
		const name = user?.displayName || user?.username || user?.email || id;
		names.set(id, name);
		return name;
	}

	/** B3: a source read from Business Insights; refused when Insights is not part of this composition. */
	private insightRows(
		dataset: InsightReportDataset,
		from: string,
		to: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<ReportRow[]> {
		if (!this.insightSources) throw new ForbiddenException(accountsRefusal('report_source_not_allowed'));
		return this.insightSources.rows(dataset, from, to, principal);
	}

	/** V1 preview, or a run: the table for the spec over the period. */
	async run(run: ReportRun, principal: AuthenticatedPrincipal | undefined): Promise<ReportTable> {
		if (run.from > run.to) throw refuse('report_period_backwards');
		if (run.spec.dataset === 'auditLines' && !mayAudit(principal))
			throw new ForbiddenException(accountsRefusal('report_audit_not_allowed'));
		const problems = specProblems(run.spec.dataset, run.spec);
		if (problems.length) throw refuse(problems[0] as string);
		const dataset = run.spec.dataset;
		const rows = (INSIGHT_REPORT_DATASETS as readonly string[]).includes(dataset)
			? await this.insightRows(dataset as InsightReportDataset, run.from, run.to, principal)
			: await this.rows(dataset, run.from, run.to, await this.visible(principal));
		// Brief 26 N9: "in the last N days", this month and last month count from India's today.
		const today = todayInIndia();
		// Owner lock (12 Dec 2026): quarter and financial-year groups follow the company's books year (Settings › Company).
		const yearStartMonth = yearStartMonthOf(await this.company.getProfile());
		return runReport(
			run.spec.dataset,
			rows,
			run.spec,
			run.preview ? PREVIEW_LIMIT : RUN_LIMIT,
			today,
			yearStartMonth,
		);
	}

	/** Whether a person may open a saved report: its maker, a holder of one of its roles, or anyone when open to all. */
	private async mayOpen(
		definition: ReportDefinition,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<boolean> {
		if (!principal) return false;
		if (definition.openTo === 'all' || definition.createdBy === principal.userId) return true;
		if (definition.openTo !== 'roles') return false;
		const mine = new Set((await this.assignments.listActiveForUser(principal.userId)).map((a) => a.roleId));
		return definition.roleIds.some((id) => mine.has(id));
	}

	/** U1 "Saved by you" and the folders: the saved reports this person may open. */
	async list(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<ReportDefinition[]> {
		const all = await this.definitions.list();
		const open = await Promise.all(all.map((d) => this.mayOpen(d, principal)));
		const mine = all.filter((_, i) => open[i]);
		return [...(mayAudit(principal) ? auditTemplates(now) : []), ...(await this.named(mine))];
	}

	async get(id: string, principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<ReportDefinition> {
		if (id.startsWith(BUILT_IN_PREFIX)) {
			const template = auditTemplates(now).find((t) => t.id === id);
			if (!template) throw new NotFoundException(accountsRefusal('report_definition_not_found'));
			if (!mayAudit(principal)) throw new ForbiddenException(accountsRefusal('report_audit_not_allowed'));
			return template;
		}
		const definition = await this.definitions.get(id);
		if (!definition) throw new NotFoundException(accountsRefusal('report_definition_not_found'));
		if (!(await this.mayOpen(definition, principal)))
			throw new ForbiddenException(accountsRefusal('report_definition_not_yours'));
		const [shown] = await this.named([definition]);
		return shown as ReportDefinition;
	}

	/**
	 * Saved reports with the name their maker has now. Copied value: the name kept with each is the one of the day it was
	 * made, and stands only when the account is gone.
	 */
	private async named(definitions: readonly ReportDefinition[]): Promise<ReportDefinition[]> {
		const names = await adminNames(
			this.admins,
			definitions.map((row) => row.createdBy),
		);
		return definitions.map((row) => ({
			...row,
			createdByName: names.get(row.createdBy ?? '') ?? row.createdByName,
		}));
	}

	private checkSpec(write: ReportDefinitionWrite) {
		const problems = specProblems(write.spec.dataset, write.spec);
		if (problems.length) throw refuse(problems[0] as string);
		if (write.openTo === 'roles' && !write.roleIds.length) throw refuse('report_roles_needed');
	}

	/** V2 Save as template. */
	async create(
		write: ReportDefinitionWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<ReportDefinition> {
		this.checkSpec(write);
		const user = principal ? await this.admins.findById(principal.userId).catch(() => null) : null;
		const definition: ReportDefinition = {
			...write,
			id: `rpt_${randomUUID()}`,
			createdBy: principal?.userId ?? null,
			createdByName: user?.displayName || user?.email || user?.username || principal?.userId || '',
			createdAt: now.toISOString(),
			updatedAt: now.toISOString(),
			version: 0,
		};
		return addingOnce(
			this.transactions,
			'savedReport',
			async (context) => {
				await this.definitions.insert(definition, context);
				return definition;
			},
			({ id }) => ({ id }),
		);
	}

	/** Only its maker changes or deletes a saved report. */
	private async own(id: string, principal: AuthenticatedPrincipal | undefined): Promise<ReportDefinition> {
		if (id.startsWith(BUILT_IN_PREFIX)) throw new ForbiddenException(accountsRefusal('report_definition_built_in'));
		const definition = await this.definitions.get(id);
		if (!definition) throw new NotFoundException(accountsRefusal('report_definition_not_found'));
		if (!principal || definition.createdBy !== principal.userId)
			throw new ForbiddenException(accountsRefusal('report_definition_not_yours'));
		return definition;
	}

	async update(
		id: string,
		write: ReportDefinitionEdit,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<ReportDefinition> {
		const current = await this.own(id, principal);
		const { version, ...fields } = write;
		this.checkSpec(fields);
		const next = { ...current, ...fields, updatedAt: now.toISOString() };
		try {
			const [saved] = await this.named([await this.definitions.save(next, version)]);
			return saved as ReportDefinition;
		} catch (error) {
			if (error instanceof Error && error.message === 'report_definition_changed')
				throw new ConflictException(accountsRefusal('report_definition_changed'));
			throw error;
		}
	}

	async remove(id: string, principal: AuthenticatedPrincipal | undefined): Promise<void> {
		await this.own(id, principal);
		await this.definitions.remove(id);
	}
}
