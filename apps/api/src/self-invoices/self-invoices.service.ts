import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type DocumentAttachmentsWrite,
	PaymentVoucher,
	SelfInvoice,
	type PaymentVoucherCancel,
	type PaymentVoucherListQuery,
	type RcmChoice,
	type SelfInvoiceCancel,
	type SelfInvoiceForm,
	type SelfInvoiceIssueNew,
	type SelfInvoiceListQuery,
	type SelfInvoicePayWrite,
	type SelfInvoiceWrite,
	type SupplierPaymentWrite,
	filingMonths,
	type ExpenseBill,
} from '@saha-textile/contracts';
import {
	addDays,
	type CompanyRepository,
	type ExpenseBillRepository,
	type GstReturnRepository,
	GST_LAW_SET,
	entryTestedOn,
	istDay,
	bankMoved,
	type LocationRepository,
	oppositePosting,
	type PartyOpeningRepository,
	type PaymentVoucherRepository,
	paymentVoucherCancelProblems,
	type PeriodLockRepository,
	periodStateOf,
	reverseChargeCovers,
	selfInvoiceName,
	supplierBillStandsIn,
	roundMoney,
	selfInvoiceCancelProblems,
	selfInvoiceDeadline,
	sameSupplySelfInvoice,
	selfInvoicePosting,
	selfInvoiceProblems,
	type SelfInvoiceRepository,
	setOffStanding,
	standingSetOffs,
	selfInvoiceTax,
	type SupplierRepository,
	supplierPaymentPosting,
	type TransactionContext,
	VOUCHER_TITLES,
	type TransactionManagerPort,
	voucherSettledINR,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { suppliedMonthFacts, supplyPaidFacts } from '../date-rules/records-books';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { mayPostWhenClosed } from '../ledger/may-post';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { OpeningBills } from '../party-openings/opening-bills';
import { SupplierAdvances } from '../purchasing/supplier-advances';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CashPayments, overLimitFacts } from '../cash/cash-payments';
import {
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GST_RETURN_REPOSITORY,
	LOCATION_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { TdsService } from '../ledger/tds.service';
import { LocationsService } from '../locations/locations.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { PurchaseEntriesService } from '../purchasing/purchase-entries.service';
import { everyPage } from '../common/every-page';
import { changedMeanwhile, followBillPayments, taxDayOf } from './reverse-charge-tax-day';

const actorOf = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;
const addressOf = (supplier: { address: { line: string; city: string; pin: string } }) =>
	[supplier.address.line, [supplier.address.city, supplier.address.pin].filter(Boolean).join(' ')]
		.filter(Boolean)
		.join(', ');

/**
 * Reverse charge (accounts brief D, Rules 47A and 52; on roles and the RS-RCM rule set, accounts templates AT-D8).
 * A self-invoice is a draft until issued: issuing numbers it (SI/) and posts the expense and input tax against the
 * supplier and the reverse-charge tax payable. Paying the supplier issues a payment voucher (PV/) and posts it. Every
 * payment to a supplier gets a paper (decision D5): a purchase entry's payment is recorded by the purchases page's
 * own step, unchanged, and then given its own.
 *
 * Numbering review, 23 Dec 2026 (N4): a self-invoice (s.31(3)(f)) and the payment voucher of a payment under reverse
 * charge (s.31(3)(g), rule 52) are GST papers, each numbered in the series of the GST registration the self-invoice
 * is made under. A payment of a stock bill is not a GST paper: it takes a supplier payment number (SP/), which the
 * company counts. Which is which is one table, core `MONEY_PAPERS`.
 */
@Injectable()
export class SelfInvoicesService {
	constructor(
		@Inject(SELF_INVOICE_REPOSITORY) private readonly invoices: SelfInvoiceRepository,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: PaymentVoucherRepository,
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'findById' | 'list' | 'claimPrepayments'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration'>,
		@Inject(LOCATION_REPOSITORY) private readonly locationRepo: Pick<LocationRepository, 'list'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly numbers: DocumentNumbersService,
		private readonly ledger: LedgerService,
		private readonly locations: LocationsService,
		private readonly templates: AccountsTemplatesService,
		private readonly log: EditLogService,
		private readonly purchases: PurchaseEntriesService,
		@Inject(PERIOD_LOCK_REPOSITORY) private readonly periods: Pick<PeriodLockRepository, 'list'>,
		@Inject(EXPENSE_BILL_REPOSITORY)
		private readonly expenseBills: Pick<ExpenseBillRepository, 'get' | 'save' | 'list'>,
		@Inject(SupplierAdvances) private readonly paidAhead: Pick<SupplierAdvances, 'of'>,
		@Inject(OpeningBills) private readonly openingBills: Pick<OpeningBills, 'unpay'>,
		@Inject(PARTY_OPENING_REPOSITORY) private readonly openings: Pick<PartyOpeningRepository, 'forBusiness'>,
		/** Brief 26 B2: TDS deducted with a payment. */
		@Optional() @Inject(TdsService) private readonly tds: Pick<TdsService, 'prepare' | 'reverse'> | null = null,
		/**
		 * A-70: the cash a payment leaves, and the income-tax limit on cash to one person in a day. Not optional to the
		 * API (a missing provider stops the start); a service built by hand without it refuses a payment in cash.
		 */
		@Inject(CashPayments) private readonly cashPayments: Pick<CashPayments, 'leaves' | 'answerFor'> | null = null,
		/** The date rules: a payment is never dated after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private get cash(): Pick<CashPayments, 'leaves' | 'answerFor'> {
		if (!this.cashPayments) throw new BadRequestException(accountsRefusal('cash_limit_unavailable'));
		return this.cashPayments;
	}

	/** B2: a payment's TDS, worked out now and kept with its voucher. */
	private async tdsFor(write: SelfInvoicePayWrite, supplierId: string) {
		if (!write.tds) return null;
		if (!this.tds) throw new BadRequestException(accountsRefusal('tds_unavailable'));
		return this.tds.prepare(write.tds, supplierId, write.paidOn);
	}

	async get(id: string): Promise<SelfInvoice> {
		const invoice = await this.invoices.get(id);
		if (!invoice) throw new NotFoundException(accountsRefusal('self_invoice_not_found'));
		return invoice;
	}

	/** Revision 10, H6: the files kept with a self-invoice, replaced whole (a cancelled one keeps its own). */
	async attach(id: string, write: DocumentAttachmentsWrite, principal: AuthenticatedPrincipal | undefined) {
		const invoice = await this.get(id);
		if (invoice.status === 'cancelled') throw new ConflictException(accountsRefusal('self_invoice_cancelled'));
		const actor = actorOf(principal);
		const next = {
			...invoice,
			attachments: write.attachments,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		};
		const said = { files: write.attachments.map((a) => a.name) };
		return this.tx.withTransaction(async (context) => {
			const saved = await this.saveOrConflict(next, write.version, context);
			await this.log.append(actor, 'selfInvoice.attachments', 'selfInvoice', id, [], said, context);
			return saved;
		});
	}

	/** H6: its files with links to open them. */
	async attachmentLinks(id: string) {
		return this.ledger.attachmentLinks((await this.get(id)).attachments ?? []);
	}

	async paymentVoucher(id: string): Promise<PaymentVoucher> {
		const voucher = await this.vouchers.get(id);
		if (!voucher) throw new NotFoundException(accountsRefusal('payment_voucher_not_found'));
		return voucher;
	}

	/**
	 * Rule 47A's days for a supply received on a day: RS-GST `self_invoice_days` in force then (owner lock, 12 Dec 2026),
	 * with the day that entry starts; null when no limit is in force.
	 */
	private async rule47A(): Promise<(receivedOn: string) => { days: number; from: string } | null> {
		const entries = await this.templates.ruleSetEntries(GST_LAW_SET);
		return (receivedOn) => {
			const entry = entryTestedOn(entries, 'self_invoice_days', { date: 'document_date', day: receivedOn });
			return entry?.days ? { days: entry.days, from: entry.from } : null;
		};
	}

	/** Audit C4-1.11: the day a self-invoice's tax counts on in the GST returns, from the days it was paid on. */
	private taxDay(
		invoice: Pick<SelfInvoice, 'gstRegistrationId'> & { date: string; taxOn: string },
		paidOn: readonly string[],
	): Promise<string> {
		return taxDayOf({ templates: this.templates, filings: this.filings }, invoice, paidOn);
	}

	/** The days a self-invoice's standing payments and set-offs settled it on, one payment left out when it is being cancelled. */
	private async paidDays(invoice: SelfInvoice, without: string | null = null): Promise<string[]> {
		const paid = (await this.vouchers.forDocument('selfInvoice', invoice.id)).filter(
			(v) => v.status === 'paid' && v.id !== without,
		);
		return [...paid.map((v) => v.date), ...standingSetOffs(invoice.businessSetOffs).map(({ on }) => on)];
	}

	/**
	 * A7: self-invoices by the day received, each with Rule 47A's last day (`dueBy`); "Due soon" are drafts received
	 * inside the days in force today, and never before the limit began.
	 */
	async list(query: SelfInvoiceListQuery, now = new Date(), locationIds: readonly string[] | null = null) {
		const today = istDay(now);
		const ruleOf = await this.rule47A();
		const rule = ruleOf(today);
		const window = rule ? addDays(today, -rule.days) : null;
		const dueSoonFrom = rule && window ? (window > rule.from ? window : rule.from) : addDays(today, 1);
		const found = await this.invoices.list({ ...query, dueSoonFrom, locationIds });
		return {
			...found,
			items: found.items.map((invoice) => ({
				...invoice,
				dueBy: selfInvoiceDeadline(invoice.receivedOn, ruleOf(invoice.receivedOn)?.days ?? null),
			})),
		};
	}

	/** A6: every payment to a supplier. */
	listPaymentVouchers(query: PaymentVoucherListQuery, locationIds: readonly string[] | null = null) {
		return this.vouchers.list({ ...query, locationIds });
	}

	paymentVouchersFor(kind: PaymentVoucher['against']['kind'], id: string): Promise<PaymentVoucher[]> {
		return this.vouchers.forDocument(kind, id);
	}

	/**
	 * Where a self-invoice is made ("Received at"): the location that received the service or goods, which the request
	 * names and which must be one the person works at; for rent, the building's own location. Its GST registration is
	 * the one that location falls under by the one location rule (`GstLocations.registrationIdAt`: its own, else the
	 * home registration), the rule sales, purchases and transfers follow, so its State decides the tax and its
	 * Self-invoice series the number. Reverse charge falls on a registered buyer, so a company with no registration
	 * can't make one. Never the header pill's location, nor the first one with a GSTIN (audit A-02): with no location
	 * named, a person who works at exactly one location with a GSTIN of its own is at that one (there is nothing to
	 * choose); anyone else is asked. `strict` (a new self-invoice): a location must be named, whatever the person's
	 * locations.
	 */
	private async where(
		principal: AuthenticatedPrincipal | undefined,
		locationId: string | null | undefined,
		strict = false,
	) {
		const scope = await this.locations.scope(principal);
		const locations = (await this.locationRepo.list()).filter((l) => l.active);
		const works = locations.filter((l) => scope.all || scope.ids.includes(l.id));
		const withGstin = works.filter((l) => l.gstRegistrationId);
		const only = !strict && withGstin.length === 1 ? withGstin[0] : undefined;
		const named = locationId ? locations.find((l) => l.id === locationId) : only;
		if (!locationId && !named)
			throw new BadRequestException(
				codedRefusal('location_needed', 'Choose the location this self-invoice is made at.', 'locationId'),
			);
		if (!named) throw new ConflictException(accountsRefusal('self_invoice_needs_a_location'));
		if (!works.some((l) => l.id === named.id))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const registrationId = await this.numbers.registrationAt(named.id);
		const registration = registrationId ? await this.company.getRegistration(registrationId) : null;
		if (!registration) throw new ConflictException(accountsRefusal('self_invoice_needs_a_gstin'));
		return { locationId: named.id, gstRegistrationId: registration.id, state: registration.gstin.slice(0, 2) };
	}

	/**
	 * D2's choices: the suppliers, and the reverse-charge list for the day received. A supplier registered for GST is
	 * offered only while the list holds a service it takes a self-invoice for (whoever supplies it, and no bill of its
	 * own standing in), and then only for those: the form reads `registered` and each choice's `supplier`.
	 */
	async form(
		receivedOn: string,
		principal: AuthenticatedPrincipal | undefined,
		locationId: string | null = null,
	): Promise<SelfInvoiceForm> {
		const [{ state }, suppliers, choices, ruleOf] = await Promise.all([
			this.where(principal, locationId),
			everyPage((page) => this.suppliers.list({ filter: 'all', ...page }, new Map())),
			this.templates.rcmChoices(receivedOn),
			this.rule47A(),
		]);
		const offered = (gstin: string | null) =>
			!gstin || choices.some((c) => reverseChargeCovers(c, gstin) && !supplierBillStandsIn(c, gstin));
		return {
			suppliers: suppliers
				.filter((s) => s.active && offered(s.gstin))
				.map((s) => ({
					id: s.id,
					name: s.legalName,
					// Where the supply is from, as the self-invoice is worked: a registered supplier's GSTIN says its State.
					stateCode: s.gstin?.slice(0, 2) ?? s.stateCode,
					...(s.gstin ? { registered: true } : {}),
				})),
			choices,
			placeOfSupply: state,
			dueBy: selfInvoiceDeadline(receivedOn, ruleOf(receivedOn)?.days ?? null),
		};
	}

	/**
	 * What a self-invoice says of its supplier, by their record as it stands, and the tax its State decides. Copied values:
	 * a draft takes them at every save and once more in the step that issues it; from then on they are kept as issued on
	 * purpose.
	 */
	private async suppliedBy(
		{ supplierId, taxableINR }: Pick<SelfInvoice, 'supplierId' | 'taxableINR'>,
		choice: RcmChoice | null,
		state: string,
		context?: TransactionContext,
	) {
		const supplier = await this.suppliers.findById(supplierId, context);
		if (!supplier) throw new NotFoundException(accountsRefusal('supplier_not_found'));
		const [problem] = selfInvoiceProblems({ supplierGstin: supplier.gstin, choice });
		if (problem || !choice) throw new BadRequestException(accountsRefusal(String(problem)));
		// A registered supplier supplies from the State of its GSTIN; any other from its own.
		const interState = (supplier.gstin?.slice(0, 2) ?? supplier.stateCode) !== state;
		return {
			supplierName: supplier.legalName,
			supplierAddress: addressOf(supplier),
			supplierStateCode: supplier.stateCode,
			...(supplier.gstin ? { supplierGstin: supplier.gstin } : {}),
			rule: choice,
			interState,
			...selfInvoiceTax(taxableINR, choice.ratePercent, interState),
		};
	}

	/** A draft from the form: checked, with the rule copied and the tax worked out. */
	private async build(
		write: SelfInvoiceWrite,
		base: SelfInvoice | null,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<SelfInvoice> {
		// A new one names its location; a draft keeps its own unless the save names another the person works at.
		const where = await this.where(principal, write.locationId ?? base?.locationId, !base);
		const choice = (await this.templates.rcmChoices(write.receivedOn)).find((c) => c.key === write.ruleKey) ?? null;
		const supplied = await this.suppliedBy(write, choice, where.state);
		const at = now.toISOString();
		const actor = actorOf(principal);
		return SelfInvoice.parse({
			id: base?.id ?? `si_${randomUUID()}`,
			number: null,
			status: 'draft',
			supplierId: write.supplierId,
			...supplied,
			forMonth: write.forMonth,
			receivedOn: write.receivedOn,
			date: null,
			locationId: where.locationId,
			gstRegistrationId: where.gstRegistrationId,
			placeOfSupply: where.state,
			taxableINR: write.taxableINR,
			paidINR: 0,
			paymentVouchers: [],
			late: false,
			journalVoucherId: null,
			cancelReason: null,
			version: base?.version ?? 0,
			createdAt: base?.createdAt ?? at,
			createdBy: base?.createdBy ?? actor,
			updatedAt: at,
			updatedBy: actor,
			issuedAt: null,
			issuedBy: null,
			cancelledAt: null,
			cancelledBy: null,
		});
	}

	async create(write: SelfInvoiceWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const draft = await this.build(write, null, principal, now);
		return addingOnce(
			this.tx,
			'selfInvoice',
			(context) => this.keepDraft(draft, context),
			({ id }) => ({ id }),
		);
	}

	/** A new draft, with its line in the edit log. */
	private async keepDraft(draft: SelfInvoice, context: TransactionContext): Promise<SelfInvoice> {
		await this.invoices.insert(draft, context);
		const said = { supplier: draft.supplierName, what: draft.rule.name };
		await this.log.append(draft.createdBy, 'selfInvoice.create', 'selfInvoice', draft.id, [], said, context);
		return draft;
	}

	/** "Issue" on a new one: made and issued in one step, so one that can't be issued leaves no draft and takes no number. */
	async createIssued(write: SelfInvoiceIssueNew, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const draft = await this.build(write, null, principal, now);
		const issue = await this.readyToIssue(draft, principal, now, write.sameMonthReason ?? null);
		return addingOnce(
			this.tx,
			'selfInvoice',
			async (context) => {
				await this.keepDraft(draft, context);
				return this.issueIn(draft, issue, context);
			},
			({ id, number }) => ({ id, number }),
		);
	}

	private async draft(id: string, version: number | null): Promise<SelfInvoice> {
		const invoice = await this.get(id);
		if (invoice.status !== 'draft') throw new ConflictException(accountsRefusal('self_invoice_not_draft'));
		if (version !== null && version !== invoice.version)
			throw new ConflictException(accountsRefusal('self_invoice_changed'));
		return invoice;
	}

	private async saveOrConflict(
		invoice: SelfInvoice,
		expected: number,
		context: TransactionContext,
	): Promise<SelfInvoice> {
		return this.invoices.save(invoice, expected, context).catch(changedMeanwhile);
	}

	async save(id: string, write: SelfInvoiceWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const before = await this.draft(id, write.version);
		const next = await this.build(write, before, principal, now);
		const fields: [string, (invoice: SelfInvoice) => unknown][] = [
			['supplier', (invoice) => invoice.supplierName],
			['what', (invoice) => invoice.rule.name],
			['forMonth', (invoice) => invoice.forMonth],
			['receivedOn', (invoice) => invoice.receivedOn],
			['taxable', (invoice) => invoice.taxableINR],
		];
		const diffs = fields
			.filter(([, read]) => read(before) !== read(next))
			.map(([field, read]) => ({ field, before: read(before), after: read(next) }));
		return this.tx.withTransaction(async (context) => {
			const saved = await this.saveOrConflict(next, before.version, context);
			await this.log.append(actorOf(principal), 'selfInvoice.save', 'selfInvoice', id, diffs, {}, context);
			return saved;
		});
	}

	async remove(id: string, principal: AuthenticatedPrincipal | undefined): Promise<void> {
		await this.draft(id, null);
		await this.tx.withTransaction(async (context) => {
			if (!(await this.invoices.removeDraft(id, context)))
				throw new ConflictException(accountsRefusal('self_invoice_not_draft'));
			await this.log.append(actorOf(principal), 'selfInvoice.delete', 'selfInvoice', id, [], {}, context);
		});
	}

	/**
	 * D2 Issue: the SI number, the posting (through roles) and the 30-day flag, all or nothing. Another issued one of the
	 * same supplier, rule and month is a warning: refused with its number until the person says why this is a supply of
	 * its own (`sameMonthReason`), which the edit log keeps. The supplier's details are those of this moment, whatever the
	 * draft was saved with.
	 */
	async issue(
		id: string,
		version: number,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
		sameMonthReason: string | null = null,
	) {
		const draft = await this.draft(id, version);
		const issue = await this.readyToIssue(draft, principal, now, sameMonthReason);
		return this.tx.withTransaction((context) => this.issueIn(draft, issue, context));
	}

	/** What a draft is issued with: its days checked by their rules, and its last day by rule 47A. */
	private async readyToIssue(
		draft: SelfInvoice,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
		sameMonthReason: string | null,
	) {
		const stamp = await checkDay(this.dates, 'selfInvoice.receivedOn', draft.receivedOn, principal, { now });
		await checkDay(this.dates, 'selfInvoice.forMonth', draft.forMonth, principal, {
			now,
			record: suppliedMonthFacts(draft.receivedOn),
		});
		// Rule 47A by the day the supply was received (RS-GST); no limit in force: never late.
		const dueBy = selfInvoiceDeadline(draft.receivedOn, (await this.rule47A())(draft.receivedOn)?.days ?? null);
		return { principal, now, sameMonthReason, stamp, dueBy };
	}

	/** Issues a draft in the step given: refused by any part of it, nothing of the step is kept. */
	private async issueIn(
		opened: SelfInvoice,
		issue: Awaited<ReturnType<SelfInvoicesService['readyToIssue']>>,
		context: TransactionContext,
	): Promise<SelfInvoice> {
		const { principal, now, sameMonthReason, stamp, dueBy } = issue;
		const { id, supplierGstin: _saved, ...kept } = opened;
		const draft: SelfInvoice = {
			...kept,
			id,
			...(await this.suppliedBy(opened, opened.rule, opened.placeOfSupply, context)),
		};
		const actor = actorOf(principal);
		const date = istDay(now);
		// Read in this step: of two issued at once, the journal's next number is taken by one, and the other runs
		// again and finds the first.
		const same = sameSupplySelfInvoice(draft, await this.invoices.forSupplier(draft.supplierId, context));
		if (same && !sameMonthReason)
			throw new ConflictException(
				accountsRefusal('self_invoice_same_month', {
					number: String(selfInvoiceName(same)),
					month: draft.forMonth,
				}),
			);
		// s.31(3)(f): counted by the GST registration the self-invoice is made under (kept on the draft).
		const number = await this.numbers.issue(
			'selfInvoice',
			{
				date: now,
				gstRegistrationId: draft.gstRegistrationId,
				holder: { kind: 'selfInvoice', id },
				by: actor,
			},
			context,
		);
		const posted = await this.ledger.post(
			{
				date,
				narration: `Self-invoice ${number} · ${draft.supplierName} · ${draft.rule.name}`,
				lines: selfInvoicePosting(draft).map((row) => ({
					ledger: { role: row.role },
					locationId: draft.locationId,
					debitPaise: row.debitPaise,
					creditPaise: row.creditPaise,
				})),
				source: { type: 'selfInvoice', id, number },
				idempotencyKey: `selfInvoice:${id}`,
				mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				stamp,
				about: { party: draft.supplierName },
			},
			context,
			actor,
		);
		const next: SelfInvoice = {
			...draft,
			number,
			status: 'issued',
			date,
			// Audit C4-1.11: its tax counts in the return of its own day, until a payment made before it says otherwise.
			taxOn: date,
			late: dueBy !== null && date > dueBy,
			journalVoucherId: posted.id,
			updatedAt: now.toISOString(),
			updatedBy: actor,
			issuedAt: now.toISOString(),
			issuedBy: actor,
		};
		const issued = await this.saveOrConflict(next, draft.version, context);
		await this.log.append(
			actor,
			'selfInvoice.issue',
			'selfInvoice',
			id,
			[],
			{
				number: issued.number,
				late: issued.late,
				...(same ? { besides: selfInvoiceName(same), reason: sameMonthReason } : {}),
			},
			context,
		);
		return issued;
	}

	/** Paid from: the cash named, or the cash ledger, for cash; else the bank ledger chosen, or the only one the books have. */
	private async paidFrom(
		write: Pick<SelfInvoicePayWrite, 'mode' | 'paidFromLedgerId'>,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ id: string } | { role: 'cash' }> {
		if (write.mode === 'cash') return this.cash.leaves(write.paidFromLedgerId, principal);
		const bank = bankMoved(await this.ledger.chart(), write.paidFromLedgerId);
		if ('problem' in bank) throw new BadRequestException(accountsRefusal(bank.problem));
		return bank;
	}

	/** D3: pay the supplier; the payment voucher (PV/) is issued with it and both post, all or nothing. */
	async pay(id: string, write: SelfInvoicePayWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const invoice = await this.get(id);
		if (invoice.status !== 'issued') throw new ConflictException(accountsRefusal('self_invoice_not_issued'));
		// Revision 10, H2: a bill from abroad's self-invoice is paid and cancelled through its bill.
		if (invoice.expenseBillId) throw new ConflictException(accountsRefusal('self_invoice_from_bill'));
		if (write.version !== invoice.version) throw new ConflictException(accountsRefusal('self_invoice_changed'));
		const tds = await this.tdsFor(write, invoice.supplierId);
		const tdsINR = tds?.amountINR ?? 0;
		if (write.amountINR + tdsINR > invoice.taxableINR - invoice.paidINR + 0.005)
			throw new BadRequestException(
				accountsRefusal('overpayment', { leftINR: roundMoney(invoice.taxableINR - invoice.paidINR) }),
			);
		// Audit C4-1.11: the payment keeps the day the money left, before the self-invoice too.
		const stamp = await checkDay(this.dates, 'selfInvoicePayment.paidOn', write.paidOn, principal, {
			record: supplyPaidFacts(invoice),
			now,
		});
		const issuedOn = invoice.date as string;
		const from = await this.paidFrom(write, principal);
		const actor = actorOf(principal);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			// A-70: cash above the day's limit for one person goes on only with an exception, or as paid anyway.
			const cashOverLimit =
				write.mode === 'cash'
					? await this.cash.answerFor(
							{
								day: write.paidOn,
								to: { supplierId: invoice.supplierId, name: invoice.supplierName },
								cashINR: write.amountINR,
								pick: write.cashOverLimit,
								by: actor,
								at,
							},
							context,
						)
					: null;
			const voucherId = `pv_${randomUUID()}`;
			// A payment under reverse charge: the GST payment voucher (s.31(3)(g)), in the series of the self-invoice's
			// own registration.
			const issued = await this.numbers.issueMoney(
				{ money: 'reverseChargePayment' },
				{
					// N7: the day it was paid, as typed; core `PAPER_KINDS` says which day dates and numbers the paper.
					date: write.paidOn,
					gstRegistrationId: invoice.gstRegistrationId,
					holder: { kind: 'paymentVoucher', id: voucherId },
					by: actor,
				},
				context,
			);
			const number = issued.number;
			const posted = await this.ledger.post(
				{
					date: write.paidOn,
					narration: `${VOUCHER_TITLES[issued.paper]} ${number} · ${invoice.supplierName} · ${invoice.number}`,
					lines: supplierPaymentPosting(write.amountINR, from, tdsINR).map((line) => ({
						...line,
						locationId: invoice.locationId,
					})),
					source: { type: 'paymentVoucher', id: voucherId, number },
					idempotencyKey: `paymentVoucher:${voucherId}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					stamp,
					about: { party: invoice.supplierName },
					// The late-document rule: the voucher keeps the day the money left; a shut month's entry is booked
					// on the first open day the person accepted.
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
				},
				context,
				actor,
			);
			const voucher = PaymentVoucher.parse({
				id: voucherId,
				number,
				// Copied values: the paper and the registration are kept as issued on purpose.
				paper: issued.paper,
				gstRegistrationId: issued.gstRegistrationId,
				date: write.paidOn,
				supplierId: invoice.supplierId,
				payeeName: invoice.supplierName,
				payeeAddress: invoice.supplierAddress,
				against: { kind: 'selfInvoice', id: invoice.id, number: invoice.number, detail: invoice.rule.name },
				amountINR: write.amountINR,
				mode: write.mode,
				reference: write.reference,
				paidFromLedgerId: 'id' in from ? from.id : null,
				// Copied value: the ledger's name, kept as issued on purpose.
				paidFromName: 'id' in from ? await this.ledger.ledgerName(from.id, context) : null,
				reverseChargeTaxINR: invoice.taxINR,
				supplierPaymentId: null,
				tdsINR,
				cashOverLimit,
				journalVoucherId: posted.id,
				locationId: invoice.locationId,
				createdAt: at,
				createdBy: actor,
			});
			await this.vouchers.insert(voucher, context);
			if (tds) await tds.keep({ type: 'selfInvoicePayment', id: voucherId, number }, actor, context);
			const paidINR = roundMoney(invoice.paidINR + write.amountINR + tdsINR);
			// Copied value: the day follows the payments in this same transaction, until the return holding it is filed.
			const taxOn = await this.taxDay({ ...invoice, date: issuedOn, taxOn: invoice.taxOn ?? issuedOn }, [
				...(await this.paidDays(invoice)),
				write.paidOn,
			]);
			const saved = await this.saveOrConflict(
				{
					...invoice,
					paidINR,
					taxOn,
					paymentVouchers: [...invoice.paymentVouchers, { id: voucher.id, number: voucher.number }],
					updatedAt: at,
					updatedBy: actor,
				},
				invoice.version,
				context,
			);
			await this.log.append(
				actor,
				'selfInvoice.pay',
				'selfInvoice',
				id,
				[{ field: 'paidINR', before: invoice.paidINR, after: saved.paidINR }],
				{},
				context,
			);
			await this.log.append(
				actor,
				'paymentVoucher.issue',
				'paymentVoucher',
				voucher.id,
				[],
				{ number: voucher.number, against: invoice.number, ...overLimitFacts(voucher.cashOverLimit) },
				context,
			);
			return { invoice: saved, voucher };
		});
	}

	/** Who may cancel, and why not (super admin, issued, unpaid, month not filed). */
	async cancelProblems(invoice: SelfInvoice, principal: AuthenticatedPrincipal | undefined): Promise<string[]> {
		// Its own month (its entry in the books), and the month whose return holds its tax.
		const months = [invoice.date ?? invoice.receivedOn, invoice.taxOn ?? invoice.date ?? invoice.receivedOn].map(
			(day) => day.slice(0, 7),
		);
		const [superAdmin, filings] = await Promise.all([this.ledger.isSuperAdmin(principal), this.filings.list()]);
		const monthFiled = filings.some(
			(f) =>
				f.gstRegistrationId === invoice.gstRegistrationId &&
				filingMonths(f).some((month) => months.includes(month)),
		);
		return [
			...(invoice.expenseBillId ? ['self_invoice_from_bill'] : []),
			...(setOffStanding(invoice.businessSetOffs) ? ['self_invoice_set_off'] : []),
			...selfInvoiceCancelProblems(invoice, { superAdmin, monthFiled }),
		];
	}

	/** A super admin cancels an unpaid issued self-invoice while its month isn't filed; its posting is reversed. */
	async cancel(
		id: string,
		write: SelfInvoiceCancel,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	) {
		const invoice = await this.get(id);
		if (write.version !== invoice.version) throw new ConflictException(accountsRefusal('self_invoice_changed'));
		const [problem] = await this.cancelProblems(invoice, principal);
		const actor = actorOf(principal);
		if (problem) {
			await this.log.append(actor, 'selfInvoice.cancel_refused', 'selfInvoice', id, [], { why: problem });
			throw new ConflictException(accountsRefusal(problem));
		}
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			await this.ledger.post(
				{
					date: istDay(now),
					narration: `Cancelled self-invoice ${invoice.number} · ${write.reason}`,
					lines: oppositePosting(selfInvoicePosting(invoice)).map((row) => ({
						ledger: { role: row.role },
						locationId: invoice.locationId,
						debitPaise: row.debitPaise,
						creditPaise: row.creditPaise,
					})),
					source: { type: 'selfInvoice', id, number: invoice.number },
					idempotencyKey: `selfInvoice:${id}:cancel`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				context,
				actor,
			);
			const cancelled = await this.saveOrConflict(
				{
					...invoice,
					status: 'cancelled',
					cancelReason: write.reason,
					updatedAt: at,
					updatedBy: actor,
					cancelledAt: at,
					cancelledBy: actor,
				},
				invoice.version,
				context,
			);
			await this.log.append(
				actor,
				'selfInvoice.cancel',
				'selfInvoice',
				id,
				[{ field: 'status', before: 'issued', after: 'cancelled' }],
				{ reason: write.reason },
				context,
			);
			return cancelled;
		});
	}

	/**
	 * D4 (decision D5): a purchase entry's payment, recorded by the purchases page's own step, and its paper, issued
	 * in that step's own transaction (numbering review, 23 Dec 2026): either both are saved or neither, so a payment
	 * is never left without its paper and a double click that loses the entry's version makes no paper. Purchase bills
	 * don't post to the books, so neither does it. N4: a payment of a stock bill is not under reverse charge, so the
	 * paper is a supplier payment (SP/), counted for the company, at the entry's own location.
	 */
	async payPurchaseEntry(
		entryId: string,
		write: SupplierPaymentWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	) {
		const actor = actorOf(principal);
		const papers: PaymentVoucher[] = [];
		// The payment's paper, issued in the payment's own transaction.
		const issuePaper: NonNullable<Parameters<PurchaseEntriesService['recordPayment']>[3]> = async (
			payment,
			entry,
			context,
		) => {
			// Their name and address of the moment the voucher is made, whatever the entry was made with.
			const supplier = await this.suppliers.findById(entry.supplierId, context);
			const voucherId = `pv_${randomUUID()}`;
			const issued = await this.numbers.issueMoney(
				{ money: 'supplierBill' },
				{
					// N7: the day it was paid, as the payment keeps it; core `PAPER_KINDS` says which day dates the paper.
					date: payment.paidOn,
					locationId: entry.locationId ?? null,
					holder: { kind: 'paymentVoucher', id: voucherId },
					by: actor,
				},
				context,
			);
			const made = PaymentVoucher.parse({
				id: voucherId,
				number: issued.number,
				// Copied values: the paper and the registration are kept as issued on purpose.
				paper: issued.paper,
				gstRegistrationId: issued.gstRegistrationId,
				date: payment.paidOn,
				supplierId: entry.supplierId,
				payeeName: supplier?.legalName ?? entry.supplierName,
				payeeAddress: supplier ? addressOf(supplier) : '',
				against: { kind: 'purchaseEntry', id: entry.id, number: entry.number },
				amountINR: payment.amountINR,
				mode: payment.mode,
				reference: payment.reference,
				// Copied values: the ledger it left, by its name of today, and the answer above the limit, kept as issued on purpose.
				paidFromLedgerId: payment.paidFromLedgerId ?? null,
				paidFromName: await this.ledger.ledgerName(payment.paidFromLedgerId, context),
				cashOverLimit: payment.cashOverLimit ?? null,
				reverseChargeTaxINR: null,
				supplierPaymentId: payment.id,
				tdsINR: payment.tdsINR,
				journalVoucherId: null,
				// The entry's own location (where its goods were received), so the paper has a place.
				locationId: entry.locationId ?? null,
				createdAt: now.toISOString(),
				createdBy: actor,
			});
			await this.vouchers.insert(made, context);
			await this.log.append(
				actor,
				'paymentVoucher.issue',
				'paymentVoucher',
				made.id,
				[],
				{ number: made.number, against: entry.number },
				context,
			);
			// The transaction may be run again after a passing fault: the paper of the run that is kept is the last one.
			papers.push(made);
		};
		const paid = await this.purchases.recordPayment(entryId, write, actor, issuePaper, {
			principal,
			// The late-document rule: the right to post into a month closed for staff is the person's, from the session.
			mayPostWhenClosed: mayPostWhenClosed(principal),
		});
		const voucher = papers.at(-1);
		if (!voucher) throw new ConflictException(accountsRefusal('payment_not_recorded'));
		return { entry: paid, voucher };
	}

	/** A purchase entry's payment and its paper, as they are now. */
	async paidPurchaseEntry(entryId: string, paymentId: string, principal: AuthenticatedPrincipal | undefined) {
		const [entry, papers] = await Promise.all([
			this.purchases.get(entryId, principal),
			this.paymentVouchersFor('purchaseEntry', entryId),
		]);
		return { entry, voucher: papers.find((paper) => paper.supplierPaymentId === paymentId) };
	}

	/**
	 * Cancel a payment voucher (brief table: while its month is open for its cash or bank part; the bill is owed again;
	 * a reversing voucher). A self-invoice's payment is reversed in the books here; a purchase entry's by the purchases
	 * page's own reversal, which cancels this voucher in the same transaction (R5-07).
	 */
	async cancelPaymentVoucher(
		id: string,
		write: PaymentVoucherCancel,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PaymentVoucher> {
		const voucher = await this.paymentVoucher(id);
		const [superAdmin, locks] = await Promise.all([this.ledger.isSuperAdmin(principal), this.periods.list()]);
		const part = voucher.mode === 'cash' ? 'cash' : 'bank';
		const monthLocked = periodStateOf(locks, voucher.date.slice(0, 7), part) !== 'open';
		const [problem] = [
			...paymentVoucherCancelProblems(voucher, { superAdmin, monthLocked }),
			...(await this.advanceUsed(voucher)),
		];
		const actor = actorOf(principal);
		if (problem) {
			await this.log.append(actor, 'paymentVoucher.cancel_refused', 'paymentVoucher', id, [], { why: problem });
			throw new ConflictException(accountsRefusal(problem));
		}
		const at = now.toISOString();
		const cancelled: PaymentVoucher = {
			...voucher,
			status: 'cancelled',
			cancelledAt: at,
			cancelledBy: actor,
			cancelReason: write.reason,
		};
		// The edit log's line, saved in the transaction that cancels the voucher: both are kept, or neither is.
		const logged = (context: TransactionContext) =>
			this.log.append(
				actor,
				'paymentVoucher.cancel',
				'paymentVoucher',
				id,
				[{ field: 'status', before: 'paid', after: 'cancelled' }],
				{ reason: write.reason },
				context,
			);
		const done =
			voucher.against.kind === 'purchaseEntry'
				? await this.purchases
						.reversePayment(
							voucher.against.id,
							voucher.supplierPaymentId as string,
							write.reason,
							actor,
							logged,
						)
						.then(() => this.paymentVoucher(id))
				: await this.tx.withTransaction(async (context) => {
						// An advance a bill was set against at the same moment stays: asked again once this transaction
						// has the supplier's money paid ahead to itself.
						if (voucher.against.kind === 'supplierAdvance') {
							await this.suppliers.claimPrepayments(voucher.supplierId, context);
							const [used] = await this.advanceUsed(voucher);
							if (used) throw new ConflictException(accountsRefusal(used));
						}
						const invoice =
							voucher.against.kind === 'selfInvoice' ? await this.get(voucher.against.id) : null;
						// MC-08, C5-1 (audit, 23 Dec 2026): the payment's own voucher is turned round line for line by the
						// ledger's linked reversal, never worked out again from the amount: a payment abroad takes its
						// exchange line back with it, the pair is linked, and it can't be reversed a second time.
						const posted = await this.ledger.reverseByKey(
							`paymentVoucher:${id}`,
							{
								date: istDay(now),
								reason: `Cancelled ${VOUCHER_TITLES[voucher.paper ?? 'paymentVoucher'].toLowerCase()} ${voucher.number} · ${write.reason}`,
								idempotencyKey: `paymentVoucher:${id}:cancel`,
							},
							context,
							actor,
						);
						const next = { ...cancelled, reversalVoucherId: posted?.id ?? null };
						await this.vouchers.cancel(next, context).catch(changedMeanwhile);
						await logged(context);
						// B2: its TDS leaves with it.
						await this.tds?.reverse(
							invoice ? 'selfInvoicePayment' : 'expenseBillPayment',
							id,
							{ at, by: actor, reason: write.reason },
							context,
						);
						if (voucher.against.kind === 'supplierAdvance') return next;
						if (voucher.against.kind === 'openingBill') {
							await this.openingBills.unpay(voucher, at, context);
							return next;
						}
						if (!invoice) {
							await this.unpayExpenseBill(voucher, at, actor, context);
							return next;
						}
						await this.saveOrConflict(
							{
								...invoice,
								paidINR: roundMoney(invoice.paidINR - voucher.amountINR - voucher.tdsINR),
								// The day its tax counts on follows the payments left, in this same transaction.
								...(invoice.date
									? {
											taxOn: await this.taxDay(
												{
													...invoice,
													date: invoice.date,
													taxOn: invoice.taxOn ?? invoice.date,
												},
												await this.paidDays(invoice, id),
											),
										}
									: {}),
								paymentVouchers: invoice.paymentVouchers.filter((pv) => pv.id !== id),
								updatedAt: at,
								updatedBy: actor,
							},
							invoice.version,
							context,
						);
						return next;
					});
		return done;
	}

	/** H3: an advance can be cancelled only while nothing of it was set against a bill. */
	private async advanceUsed(voucher: PaymentVoucher): Promise<string[]> {
		if (voucher.against.kind !== 'supplierAdvance') return [];
		const { heldINR } = await this.paidAhead.of(voucher.supplierId);
		return heldINR < voucher.amountINR ? ['payment_voucher_advance_used'] : [];
	}

	/** Brief 25 EB: an expense bill's payment voucher cancelled, so the bill is owed all it settled again. */
	private async unpayExpenseBill(
		voucher: PaymentVoucher,
		at: string,
		by: string | null,
		context: TransactionContext,
	): Promise<void> {
		const bill = await this.expenseBills.get(voucher.against.id);
		if (!bill) throw new NotFoundException(accountsRefusal('expense_bill_not_found'));
		let saved: ExpenseBill;
		try {
			saved = await this.expenseBills.save(
				{
					...bill,
					paidINR: roundMoney(bill.paidINR - voucherSettledINR(voucher)),
					paymentVouchers: bill.paymentVouchers.filter((pv) => pv.id !== voucher.id),
					updatedAt: at,
				},
				bill.version,
				context,
			);
		} catch (error) {
			if (error instanceof Error && error.message === 'expense_bill_changed')
				throw new ConflictException(accountsRefusal('expense_bill_changed'));
			throw error;
		}
		// NB-09: under reverse charge, the day its tax counts on follows the payments left, in this same transaction.
		await followBillPayments(
			{
				templates: this.templates,
				filings: this.filings,
				invoices: this.invoices,
				vouchers: this.vouchers,
				bills: this.expenseBills,
				openings: this.openings,
			},
			saved,
			{ without: voucher.id },
			{ at, by },
			context,
		);
	}

	/** Q11: every print is in the document's log. */
	async printed(type: 'selfInvoice' | 'paymentVoucher', id: string, actorId: string | null): Promise<void> {
		await this.log.append(actorId, `${type}.print`, type, id, [], { format: 'pdf' });
	}
}
