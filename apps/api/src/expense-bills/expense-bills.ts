import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Get,
	Header,
	Inject,
	Injectable,
	Module,
	NotFoundException,
	Optional,
	Param,
	Post,
	Put,
	Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	Id,
	DocumentAttachmentsWrite,
	DocumentUndo,
	ExpenseBillCreditNoteUndo,
	ExpenseBillCreditNoteWrite,
	type ExpenseBillRead,
	ExpenseBillPayWrite,
	ExpenseBillSetOffUndo,
	ExpenseBillSetOffWrite,
	ExpenseBillWrite,
	PrepaidUseWrite,
	SupplierAdvanceWrite,
	PaymentVoucher,
	SelfInvoice,
	type AttachmentLink,
	type ChartOfAccounts,
	type ExpenseBill,
	type ExpenseBillForm,
	type FixedAsset,
	ExpenseBillEditRequest,
	ExpenseBillCancelRequest,
	ExpenseBillListQuery,
	LateDocumentChoice,
	BOOKS_PAISE_MAX,
	OUTSIDE_INDIA_STATE,
	type RcmChoice,
	ReverseChargeRulesQuery,
	type SelfInvoiceRateLine,
} from '@saha-textile/contracts';
import {
	billLeft,
	entryTestedOn,
	ledgersOfRule,
	rcmChoiceOf,
	reverseChargeCovers,
	reverseChargeFallsOn,
	reverseChargePosting,
	type ReverseChargeRule,
	reverseChargeUnanswered,
	selfInvoiceDeadline,
	supplierBillStandsIn,
	underReverseCharge,
	appropriationLedgerIds,
	creditNoteLines,
	expenseBillPosting,
	addDays,
	expenseBillTotals,
	IMPORT_OF_SERVICES,
	importChoiceOf,
	importRateLines,
	remittanceAnswered,
	inRupees,
	inrPerUnitOf,
	istDay,
	lapsedCreditKey,
	bankMoved,
	registrationOfLocation,
	rolesOf,
	roundMoney,
	toPaise,
	VOUCHER_TITLES,
	supplierCreditNotePosting,
	termsOn,
	type CompanyRepository,
	type CurrencyRepository,
	type ExpenseBillRepository,
	type HomeRegistration,
	type LocationRepository,
	type PaymentVoucherRepository,
	type SelfInvoiceRepository,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
	rateNotInForce,
	rateNotInForceWords,
	setOffStanding,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, meets, type AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DateRulesService } from '../date-rules/date-rules.service';
import { billPaidFacts } from '../date-rules/records-books';
import { gstLaw } from '../gst/gst-law-entries';
import { GstLocations } from '../gst/gst-locations';
import { GstModule } from '../gst/gst.module';
import {
	COMPANY_REPOSITORY,
	CURRENCY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerModule } from '../ledger/ledger.module';
import { LedgerService } from '../ledger/ledger.service';
import { billPaymentLines } from '../ledger/paid-before-bill';
import { TdsService } from '../ledger/tds.service';
import { API_TAGS } from '../openapi-tags';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { AssetsModule } from '../assets/assets.module';
import { AssetsService } from '../assets/assets.service';
import { CashModule } from '../cash/cash.module';
import { CashPayments, overLimitFacts } from '../cash/cash-payments';

import { BillRegister, BillRegisterModule } from '../purchasing/bill-register';
import { BillTaxDay } from '../self-invoices/reverse-charge-tax-day';

import { FeeInvoicesController, FeeInvoicesService } from './fee-invoices';
import { SupplierPrepaymentsService, prepaidPut } from './supplier-prepayments';
import { actList, mustWorkAt, seenRows } from '../locations/location-reach.guard';
import { AtPlace, EveryPlaceOnly, PlaceNamed, WithinReach } from '../locations/place.decorator';

const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));

/** What a bill from abroad makes its self-invoice of: the list's rule and its lines, and the store that takes it. */
interface ImportedSupply {
	invoices: Pick<SelfInvoiceRepository, 'insert'>;
	rule: RcmChoice;
	rateLines: SelfInvoiceRateLine[];
}

/**
 * The ledgers a bill's line can be booked to: active expense ledgers open to postings (not control ledgers), leaving out
 * a firm's appropriation ledgers (interest, remuneration and share of profit to partners), which share the profit
 * instead of making it.
 */
/** H3: the Prepaid expenses ledger (CH-COMMON v10), where a recharge billed at once waits until it is used. */
export const prepaidLedgers = (chart: ChartOfAccounts) =>
	chart.ledgers.filter((l) => l.active && rolesOf(l).includes('prepaid_expenses'));
export const expenseLedgers = (chart: ChartOfAccounts) => {
	const shared = appropriationLedgerIds(chart);
	return chart.ledgers.filter((l) => l.active && l.nature === 'expense' && l.handPosting && !shared.has(l.id));
};

/**
 * Purchases › Expense bills (brief 25 EB1, EB2; approved 2026-11-25): a registered supplier's bill for something that
 * isn't stock, saved as a draft, posted once with its EB number (the expense, claimable input tax at the billed
 * location, the supplier owed), cancelled by reversing that voucher. Tax is CGST and SGST when the supplier's GSTIN is
 * in the billed location's State, IGST otherwise. A supplier without a GSTIN can't charge GST. A line with no GST on it
 * that the reverse-charge list may cover (shop rent, an advocate, a goods transporter) is asked about before the bill
 * posts, and one that falls under it makes the self-invoice with the posting, on which we pay the GST (audit A-03; for a
 * supplier registered for GST, whose bill then shows none, NB-09).
 */
@Injectable()
export class ExpenseBillsService {
	constructor(
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly bills: ExpenseBillRepository,
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'findById' | 'claimPrepayments'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'listRegistrations'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			| 'post'
			| 'voucherByKey'
			| 'chart'
			| 'attachmentLinks'
			| 'reverseByKey'
			| 'undoHold'
			| 'undoByKeys'
			| 'ensureRoleLedger'
			| 'ledgerName'
		>,
		@Inject(DocumentNumbersService)
		private readonly numbers: Pick<DocumentNumbersService, 'issue' | 'issueMoney' | 'registrationAt'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(PAYMENT_VOUCHER_REPOSITORY)
		private readonly vouchers: Pick<PaymentVoucherRepository, 'insert' | 'forDocument'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** Brief 26 B2: TDS deducted with a payment (rent, professional fees…). */
		@Optional() @Inject(TdsService) private readonly tds: Pick<TdsService, 'prepare'> | null = null,
		/** Brief 26 revision 10, H2: the self-invoice a bill from abroad makes when posted. */
		@Optional()
		@Inject(SELF_INVOICE_REPOSITORY)
		private readonly selfInvoices: Pick<SelfInvoiceRepository, 'insert' | 'get' | 'save'> | null = null,
		/** H2: Settings › Currencies, to fill in a foreign bill's rate. */
		@Optional()
		@Inject(CURRENCY_REPOSITORY)
		private readonly currencies: Pick<CurrencyRepository, 'listAll'> | null = null,
		/** H5: equipment on a bill goes to Accounts › Fixed assets. */
		@Optional()
		@Inject(AssetsService)
		private readonly assets: Pick<
			AssetsService,
			'assetLedgerFor' | 'forBill' | 'addForBill' | 'cancelWithBill'
		> | null = null,
		/**
		 * Owner lock 12 Dec 2026: the GST rates a line can carry are RS-GST rule data, by the supplier's bill date. Not
		 * optional to the API: a missing provider stops the start, so a wiring mistake can never switch the rate check
		 * off without a word. Only a service built by hand can lack it.
		 */
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<
			AccountsTemplatesService,
			'ruleSetEntries' | 'rulesOn' | 'ruleOn'
		> | null = null,
		/** NB-16: the home GST registration, for the one rule that says which registration a location falls under. */
		@Optional()
		@Inject(GstLocations)
		private readonly gstPlaces: Pick<GstLocations, 'home'> | null = null,
		/**
		 * A-28, A-68: the one register of supplier papers, shared with purchase entries, petty cash and claims. Not
		 * optional to the API (a missing provider stops the start); only a service built by hand can lack it, and a
		 * save then refuses instead of skipping the check.
		 */
		@Inject(BillRegister) private readonly billRegister: BillRegister | null = null,
		/**
		 * A-70: the cash a payment leaves, and the income-tax limit on cash to one person in a day. Not optional to the
		 * API (a missing provider stops the start); a service built by hand without it refuses a payment in cash.
		 */
		@Inject(CashPayments) private readonly cashPayments: Pick<CashPayments, 'leaves' | 'answerFor'> | null = null,
		/**
		 * NB-09: the day a reverse-charge bill's tax counts on follows its payments. Not optional to the API (a missing
		 * provider stops the start); a service built by hand without it refuses to pay such a bill.
		 */
		@Inject(BillTaxDay) private readonly billTaxDay: Pick<BillTaxDay, 'follow' | 'inFiledReturn'> | null = null,
		/** The date rules: neither the supplier's bill, its payment nor the day its equipment was first used is after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private get taxDays(): Pick<BillTaxDay, 'follow' | 'inFiledReturn'> {
		if (!this.billTaxDay) throw refuse('self_invoices_unavailable');
		return this.billTaxDay;
	}

	private get register(): BillRegister {
		if (!this.billRegister) throw refuse('bill_register_unavailable');
		return this.billRegister;
	}

	private get cash(): Pick<CashPayments, 'leaves' | 'answerFor'> {
		if (!this.cashPayments) throw refuse('cash_limit_unavailable');
		return this.cashPayments;
	}

	/** The bill as the register names it: by its EB number once posted, as a draft before. */
	private holderOf(bill: Pick<ExpenseBill, 'id' | 'number' | 'billNumber'>) {
		return {
			kind: 'expenseBill' as const,
			id: bill.id,
			parentId: null,
			number: bill.number ?? null,
			paperNumber: bill.billNumber,
		};
	}

	/**
	 * The supplier's paper as the register keys it: an ordinary bill, or their debit note when it is a further bill
	 * on one already posted (the two can share a number without being the same paper).
	 */
	private paperKeys(
		bill: Pick<ExpenseBill, 'supplierId' | 'supplierGstin' | 'billNumber' | 'billDate' | 'againstBillId'>,
	) {
		return this.register.paperKeys({
			paper: bill.againstBillId ? 'debit_note' : 'bill',
			supplierId: bill.supplierId,
			supplierGstin: bill.supplierGstin ?? null,
			number: bill.billNumber,
			date: bill.billDate,
		});
	}

	/** The home GST registration (none in a unit test built by hand: a location then falls under its own link). */
	private async homeRegistration(): Promise<HomeRegistration | null> {
		return (await this.gstPlaces?.home()) ?? null;
	}

	/** B2: a payment's TDS, worked out now and kept with its voucher. */
	private async tdsFor(write: ExpenseBillPayWrite, supplierId: string) {
		if (!write.tds) return null;
		if (!this.tds) throw refuse('tds_unavailable');
		return this.tds.prepare(write.tds, supplierId, write.paidOn);
	}

	list(query: z.infer<typeof ExpenseBillListQuery>): Promise<ExpenseBill[]> {
		return this.bills.list(query);
	}

	async get(id: string): Promise<ExpenseBill> {
		const bill = await this.bills.get(id);
		if (!bill) throw new NotFoundException(accountsRefusal('expense_bill_not_found'));
		return bill;
	}

	/** EB1's choices: active locations with the GSTIN they bill under, and the expense ledgers by name. */
	async form(): Promise<ExpenseBillForm> {
		const [locations, registrations, chart, currencies] = await Promise.all([
			this.locations.list(),
			this.company.listRegistrations(),
			this.ledger.chart(),
			this.currencies ? this.currencies.listAll() : [],
		]);
		const today = istDay(new Date());
		const home = await this.homeRegistration();
		return {
			locations: locations
				.filter((l) => l.active)
				.map((l) => {
					// NB-16: the GSTIN a location bills under is the one rule's (its own link, else the home one).
					const under = registrationOfLocation(l, home);
					const registration = registrations.find((r) => r.id === under) ?? null;
					return {
						id: l.id,
						name: l.name,
						stateCode: l.stateCode,
						gstin: registration?.gstin ?? null,
						composition: registration ? termsOn(registration, today)?.kind === 'composition' : false,
					};
				}),
			ledgers: expenseLedgers(chart)
				.map((l) => ({ id: l.id, name: l.name }))
				.sort((a, b) => a.name.localeCompare(b.name)),
			// H3: offered on every line, for a recharge billed at once (MSG91).
			prepaidLedgerId: prepaidLedgers(chart)[0]?.id ?? null,
			// H2: today's rate of each currency set up (rupees per unit), to fill in a foreign bill's rate.
			currencies: currencies
				.filter((c) => c.code !== 'INR')
				.map((c) => ({ code: c.code, inrPerUnit: inrPerUnitOf(c.rateFromINR) })),
		};
	}

	/**
	 * Audit A-03: the reverse-charge list (RS-RCM) as it stands on a bill's date for the GST registration its location
	 * falls under: none for a location with no registration, and without the entries that leave its kind of taxpayer out.
	 * Each entry comes with the expense ledgers playing its role, and as the self-invoice keeps it. `gstin`: only the
	 * entries that cover a supplier registered under it (NB-09); null, every one.
	 */
	private async reverseChargeList(
		on: string,
		locationId: string,
		gstin: string | null = null,
	): Promise<(ReverseChargeRule & { name: string; choice: RcmChoice })[]> {
		const location = (await this.locations.list()).find((l) => l.id === locationId);
		const under = location ? registrationOfLocation(location, await this.homeRegistration()) : null;
		const registration = (await this.company.listRegistrations()).find((r) => r.id === under);
		const buyer = registration ? (termsOn(registration, on)?.kind ?? null) : null;
		if (!buyer || !this.templates) return [];
		const [hits, chart] = await Promise.all([this.templates.rulesOn('RS-RCM', on), this.ledger.chart()]);
		return hits.flatMap(({ entry, ref }) => {
			const choice = rcmChoiceOf(entry, { code: ref.setCode, version: ref.version });
			if (!choice || !reverseChargeFallsOn(entry, buyer) || !reverseChargeCovers(choice, gstin)) return [];
			const { key, name, code, ratePercent } = choice;
			const plays = ledgersOfRule(entry, chart.ledgers).filter((l) => l.active);
			return [{ key, name, code, ratePercent, ledgerIds: plays.map((l) => l.id), choice }];
		});
	}

	/** The same list for the form, which asks about a line as it is typed. */
	async reverseChargeRules(query: ReverseChargeRulesQuery) {
		const rules = await this.reverseChargeList(query.on, query.locationId);
		return {
			rules: rules.map(({ key, name, code, ratePercent, ledgerIds, choice }) => ({
				key,
				name,
				code,
				ratePercent,
				ledgerIds: [...ledgerIds],
				anySupplier: choice.supplier === 'any',
			})),
		};
	}

	/**
	 * The bill's figures from its lines, after the checks: a known supplier and location; every line on an expense
	 * ledger; no GST from a supplier without a GSTIN but on lines under a reverse-charge rule, at the rule's own rate;
	 * credit claimed only at a location billing under a GSTIN that isn't on composition.
	 */
	private async worked(write: ExpenseBillWrite) {
		const supplier = await this.suppliers.findById(write.supplierId);
		if (!supplier) throw refuse('supplier_unknown');
		// H4: their debit note is a further bill on a posted bill of the same supplier.
		if (write.againstBillId) {
			const first = await this.bills.get(write.againstBillId);
			if (!first || first.status !== 'posted' || first.supplierId !== write.supplierId)
				throw refuse('expense_bill_against_unknown');
		}
		// Only an active location can be billed to, as the form offers.
		const location = (await this.locations.list()).find((l) => l.id === write.locationId && l.active);
		if (!location) throw refuse('location_unknown');
		const chart = await this.ledger.chart();
		// Revision 10, H3: a recharge billed at once goes to Prepaid expenses, used up month by month.
		const ledgers = new Set([...expenseLedgers(chart), ...prepaidLedgers(chart)].map((l) => l.id));
		if (write.lines.some((l) => !l.asset && !ledgers.has(l.expenseLedgerId)))
			throw refuse('expense_bill_not_an_expense');
		// H5: an asset line is booked to its kind's ledger under Fixed assets (made the first time it is needed).
		const booked = await this.assetLedgers(write.lines);
		// Revision 10, H2: a supplier outside India bills in its own currency; its GST is ours under reverse charge.
		const abroad = supplier.abroad ?? null;
		const currency = write.currency ?? abroad?.currency ?? 'INR';
		if (currency !== 'INR' && !abroad) throw refuse('expense_bill_rupees_in_india');
		if (currency !== 'INR' && !write.rateINR)
			throw new BadRequestException(accountsRefusal('expense_bill_rate_needed', { currency }));
		const typed = currency === 'INR' ? booked : inRupees(booked, Number(write.rateINR));
		// A-03, NB-09: an answer on a line counts on a bill from a supplier in India: any line's when it has no GSTIN; when
		// it has one, only under the rules for whoever supplies the service.
		const asksReverseCharge = !abroad && (!supplier.gstin || typed.some((line) => line.reverseCharge));
		const under = asksReverseCharge
			? underReverseCharge(
					typed,
					await this.reverseChargeList(write.billDate, location.id, supplier.gstin),
					!!supplier.gstin,
				)
			: { lines: typed.map((line) => ({ ...line, reverseCharge: null })), rule: null };
		if (typeof under === 'string') throw refuse(under);
		const { lines, rule } = under;
		// A line's rate must be one RS-GST puts in force on the supplier's bill date (core `rateNotInForce`).
		const law = this.templates ? await gstLaw(this.templates) : null;
		const offRate = law
			? lines.map((l) => rateNotInForce(l.gstRatePct, write.billDate, law)).find((problem) => problem !== null)
			: undefined;
		if (offRate)
			throw new BadRequestException(
				codedRefusal('gst_rate_not_in_force', rateNotInForceWords(offRate), 'lines', {
					rate: offRate.rate,
					dayOn: offRate.day,
					rates: offRate.inForce.map((pct) => `${pct}%`).join(', ') || '—',
				}),
			);
		if (lines.some((l) => l.credit === 'claim' && l.gstRatePct > 0)) {
			// NB-16: the registration that claims the credit is the one the location falls under by the one rule.
			const claims = registrationOfLocation(location, await this.homeRegistration());
			const registration = (await this.company.listRegistrations()).find((r) => r.id === claims);
			if (!registration) throw refuse('expense_bill_no_gstin');
			if (termsOn(registration, write.billDate)?.kind === 'composition')
				throw refuse('expense_bill_composition_no_credit');
		}
		// An import of services is always inter-State (IGST).
		// An unregistered supplier's own State decides it for the GST we pay ourselves, as on a self-invoice.
		const from = supplier.gstin?.slice(0, 2) ?? (rule ? supplier.stateCode : null);
		const interState = !!abroad || (!!from && from !== location.stateCode);
		const reverseCharge = !!abroad || !!rule;
		const totals = expenseBillTotals(lines, interState, reverseCharge);
		// B-06: a bill whose total (in rupees, a bill abroad at its rate) the books cannot hold on one entry is refused at
		// Save, never first at posting.
		if (toPaise(totals.totalINR) > BOOKS_PAISE_MAX) throw refuse('expense_bill_too_large');
		return {
			lines,
			supplierName: supplier.shortName || supplier.legalName,
			supplierGstin: supplier.gstin ?? null,
			dueOn: addDays(write.billDate, supplier.paymentTermsDays),
			interState,
			reverseCharge,
			// Copied value: the rule as it stood when the bill was saved, kept on the self-invoice as issued on purpose.
			reverseChargeRule: rule?.choice ?? null,
			...(currency === 'INR'
				? {}
				: {
						currency,
						foreignTotal: roundMoney(lines.reduce((sum, l) => sum + (l.foreignAmount ?? 0), 0)),
					}),
			...totals,
		};
	}

	/**
	 * A draft, saved with its keys in the bill register in one transaction: the same supplier bill cannot also stand
	 * as another expense bill, a purchase entry or a petty cash bill (A-28, A-68). A key another document holds is
	 * refused in words before the write, and by the unique index when two saves race. `alongside` is what the one who makes the
	 * bill saves of it, in the same step: the fee invoice it is the bill of.
	 */
	async create(
		write: ExpenseBillWrite,
		now = new Date(),
		alongside: (bill: ExpenseBill, context: TransactionContext) => Promise<void> = async () => {},
	): Promise<ExpenseBill> {
		const figures = await this.worked(write);
		const at = now.toISOString();
		const draft: ExpenseBill = {
			...write,
			...figures,
			id: `eb_${randomUUID()}`,
			number: null,
			status: 'draft',
			voucherId: null,
			postedAt: null,
			postedBy: null,
			paidINR: 0,
			paymentVouchers: [],
			cancelledAt: null,
			cancelReason: null,
			createdAt: at,
			updatedAt: at,
			version: 0,
		};
		const keys = await this.paperKeys(draft);
		await this.register.refuseIfSeen(keys, null);
		const adding = addingOnce(
			this.transactions,
			'expenseBill',
			async (context) => {
				const saved = await this.bills.save(draft, null, context);
				await this.register.hold(this.holderOf(saved), keys, context, now);
				await alongside(saved, context);
				return saved;
			},
			({ id, billNumber }) => ({ id, number: billNumber }),
		);
		return adding.catch(this.register.rethrow(null));
	}

	private async saved(bill: ExpenseBill, version: number, context?: Parameters<ExpenseBillRepository['save']>[2]) {
		try {
			return await this.bills.save(bill, version, context);
		} catch (error) {
			if (error instanceof Error && error.message === 'expense_bill_changed')
				throw new ConflictException(accountsRefusal('expense_bill_changed'));
			throw error;
		}
	}

	async update(id: string, edit: ExpenseBillEditRequest, now = new Date()): Promise<ExpenseBill> {
		const bill = await this.get(id);
		if (bill.status !== 'draft') throw refuse('expense_bill_not_draft');
		const { version, ...write } = edit;
		const next = { ...bill, ...write, ...(await this.worked(write)), updatedAt: now.toISOString() };
		// A changed supplier, number or date moves the draft's keys in the register, in the save's own transaction.
		const keys = await this.paperKeys(next);
		const holder = this.holderOf(next);
		await this.register.refuseIfSeen(keys, holder);
		return this.transactions
			.withTransaction(async (context) => {
				const saved = await this.saved(next, version, context);
				await this.register.hold(holder, keys, context, now);
				return saved;
			})
			.catch(this.register.rethrow(holder));
	}

	/** H5: each asset line on its kind's ledger; refused when Fixed assets aren't part of this build. */
	private async assetLedgers(lines: readonly ExpenseBillWrite['lines'][number][]) {
		const out = [];
		for (const line of lines) {
			if (!line.asset) {
				out.push(line);
				continue;
			}
			if (!this.assets) throw refuse('expense_bill_assets_unavailable');
			out.push({ ...line, expenseLedgerId: await this.assets.assetLedgerFor(line.asset.categoryKey, null) });
		}
		return out;
	}

	/**
	 * H5: each asset line of a bill as the register will take it: at its cost (the taxable value, with the tax when its
	 * credit is blocked), its purchase coming into the books through the bill. Judged before the bill is posted, so a
	 * line the register refuses leaves the bill a draft.
	 */
	private async equipmentOf(bill: ExpenseBill, principal: AuthenticatedPrincipal | undefined, now: Date) {
		const equipment: {
			line: number;
			save: (number: string, context: TransactionContext) => Promise<FixedAsset>;
		}[] = [];
		const register = this.assets;
		if (!register) return equipment;
		for (const [line, { asset, ...bought }] of bill.lines.entries()) {
			if (!asset) continue;
			if (bought.taxableINR <= 0) throw refuse('expense_bill_asset_no_cost');
			const blocked = bought.credit === 'blocked' ? Math.round(bought.taxableINR * bought.gstRatePct) / 100 : 0;
			const judged = await register.forBill(
				{
					name: bought.what,
					categoryKey: asset.categoryKey,
					locationId: asset.locationId ?? bill.locationId,
					costINR: roundMoney(bought.taxableINR + blocked),
					putToUseOn: asset.putToUseOn,
					inputGst: bought.credit === 'blocked' ? 'blocked' : 'claimed',
				},
				principal,
				now,
			);
			equipment.push({
				line,
				save: (number, context) =>
					register.addForBill(judged, [number, bill.supplierName].filter(Boolean).join(' · '), now, context),
			});
		}
		return equipment;
	}

	/**
	 * EB1 Post: its number, then one voucher dated the bill's day. The late-document rule (core `lateDocumentPlan`)
	 * decides where it goes when that day's month can't take all of it: input tax a filed return has shut waits for
	 * the first unfiled return; a month shut for purchases is refused with the first open day to offer, and posts there
	 * once the person sends that day back (`choice.bookOn`). The bill keeps its own date either way.
	 */
	async post(
		id: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
		/** `dayListed`: its day was typed, and is listed when late, with the fee invoice the bill was made from. */
		choice: LateDocumentChoice & { dayListed?: boolean } = { bookOn: null },
	): Promise<ExpenseBill> {
		const bill = await this.get(id);
		if (bill.status !== 'draft') throw refuse('expense_bill_not_draft');
		const stamp = await checkDay(this.dates, 'expenseBill.billDate', bill.billDate, principal, { now });
		for (const [i, line] of bill.lines.entries())
			if (line.asset)
				await checkDay(this.dates, 'expenseBill.assetPutToUseOn', line.asset.putToUseOn, principal, {
					now,
					path: `lines.${i}.asset.putToUseOn`,
				});
		const by = principal?.userId ?? null;
		await this.reverseChargeAnswered(bill);
		const imported = bill.reverseCharge && !bill.reverseChargeRule ? await this.importRule(bill) : null;
		// Read before the transaction (the years are rule data). A draft saved before the register existed claims its
		// keys here; any other draft holds them already.
		const billKeys = await this.paperKeys(bill);
		const own = { kind: 'expenseBill' as const, id: bill.id };
		await this.register.refuseIfSeen(billKeys, own);
		const equipment = await this.equipmentOf(bill, principal, now);
		const posting = this.transactions.withTransaction(async (context) => {
			const number = await this.numbers.issue(
				'expenseBill',
				{ date: bill.billDate, holder: { kind: 'expenseBill', id: bill.id }, by },
				context,
			);
			const voucher = await this.ledger.post(
				{
					kind: 'document',
					date: bill.billDate,
					narration: `Expense bill ${number} (${bill.billNumber})`,
					source: { type: 'expenseBill', id: bill.id, number },
					idempotencyKey: `expenseBill:${bill.id}`,
					stamp: choice.dayListed ? null : stamp,
					about: { party: bill.supplierName },
					lines: expenseBillPosting({ ...bill, taxOnSelfInvoice: !!bill.reverseChargeRule }),
					// A-22: a lock holder posts a bill into a month closed for staff.
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					...(choice.bookOn ? { late: { bookOn: choice.bookOn } } : {}),
				},
				context,
				by,
			);
			const mayPostWhenClosed = !!principal?.permissions.includes('accounts.lock');
			const selfInvoice = bill.reverseChargeRule
				? await this.reverseChargeSelfInvoice(bill, bill.reverseChargeRule, by, mayPostWhenClosed, now, context)
				: imported
					? await this.importSelfInvoice({ ...bill, number }, imported, voucher.id, by, now, context)
					: null;
			// The register names the bill by its EB number from now (same transaction as the number).
			await this.register.hold(this.holderOf({ ...bill, number }), billKeys, context, now);
			// H5: its equipment joins the asset register with it, or the bill is not posted. One after the other: each tag
			// counts the asset before it.
			const assets: NonNullable<ExpenseBill['assets']> = [];
			for (const { line, save } of equipment) {
				const asset = await save(number, context);
				assets.push({ id: asset.id, tag: asset.tag, line });
			}
			return this.saved(
				{
					...bill,
					number,
					status: 'posted',
					voucherId: voucher.id,
					...(bill.lines.some((line) => line.asset) ? { assets } : {}),
					...(selfInvoice ? { selfInvoiceId: selfInvoice.id, selfInvoiceNumber: selfInvoice.number } : {}),
					postedAt: now.toISOString(),
					postedBy: by,
					updatedAt: now.toISOString(),
				},
				bill.version,
				context,
			);
		});
		return posting.catch(this.register.rethrow(own));
	}

	/**
	 * H3: cancelling a bill, or their credit note on it (`taking`), takes back what it put into Prepaid expenses; refused
	 * when the supplier's uses ("Used this month") would then be more than its recharges hold. Read in the transaction that
	 * takes it back, after the claim every use of the supplier's money takes, so a use at the same moment is counted.
	 */
	private async prepaidStaysCovered(
		bill: ExpenseBill,
		taking: readonly { line: number; taxableINR: number }[] | null,
		context: TransactionContext,
	): Promise<void> {
		const [prepaid] = prepaidLedgers(await this.ledger.chart());
		if (!prepaid) return;
		const before = prepaidPut([bill], prepaid.id);
		const after = taking
			? prepaidPut([{ ...bill, creditNotes: [...(bill.creditNotes ?? []), { lines: taking }] }], prepaid.id)
			: 0;
		if (before - after < 0.005) return;
		await this.suppliers.claimPrepayments(bill.supplierId, context);
		const supplier = await this.suppliers.findById(bill.supplierId);
		const posted = await this.bills.list({ supplierId: bill.supplierId, status: 'posted' });
		const used = (supplier?.prepaidUses ?? []).reduce((sum, use) => sum + use.amountINR, 0);
		if (prepaidPut(posted, prepaid.id) - (before - after) - used < -0.005)
			throw refuse('expense_bill_prepaid_used');
	}

	/**
	 * Cancel: a draft simply; a posted bill by posting the opposite of its voucher, dated the day it is cancelled (as a
	 * voided purchase entry is), in the same transaction. The number is kept and never reused.
	 */
	async cancel(id: string, reason: string, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const bill = await this.get(id);
		if (bill.status === 'cancelled') throw refuse('expense_bill_cancelled');
		// A set-off is undone on the business's page, never by a payment voucher: said in its own words.
		if (setOffStanding(bill.businessSetOffs)) throw refuse('expense_bill_set_off');
		if (bill.paidINR > 0.005) throw refuse('expense_bill_paid');
		// H4: a bill a credit note was recorded on keeps it; it can't be cancelled under it.
		if (bill.creditNotes?.length) throw refuse('expense_bill_has_credit_notes');
		const by = principal?.userId ?? null;
		// A-03: a self-invoice's tax in a return already filed is never taken back out of it; nor is its bill then.
		const taxKey = bill.reverseChargeRule && bill.selfInvoiceId ? `selfInvoice:${bill.selfInvoiceId}` : null;
		if (taxKey && (await this.ledger.undoHold([taxKey], istDay(now), istDay(now))) === 'undo_gst_filed')
			throw refuse('expense_bill_self_invoice_filed');
		// Its tax may count in an earlier month than its voucher's, when the bill was paid first (NB-09).
		if (taxKey && (await this.taxDays.inFiledReturn(bill))) throw refuse('expense_bill_self_invoice_filed');
		return this.transactions.withTransaction(async (context) => {
			// H3: a recharge whose credits were moved out as used can't be taken out from under those uses.
			if (bill.status === 'posted') await this.prepaidStaysCovered(bill, null, context);
			// A-19: the equipment it put in the asset register leaves with it, while nothing is charged or sold; else
			// the bill stays and the refusal names the asset, whose own page corrects it.
			if (bill.assets?.length) {
				if (!this.assets) throw refuse('expense_bill_assets_unavailable');
				const ids = bill.assets.map((asset) => asset.id);
				await this.assets.cancelWithBill(ids, reason, by, now, context);
			}
			// C5-1: the bill's voucher turned round by the ledger's linked reversal, with the voucher that claimed its
			// input tax in a later return when the bill was booked late (the late-document rule).
			await this.ledger.reverseByKey(
				`expenseBill:${bill.id}`,
				{
					date: istDay(now),
					reason: `Cancelled expense bill ${bill.number ?? bill.billNumber}: ${reason}`,
					idempotencyKey: `expenseBill:${bill.id}:cancel`,
				},
				context,
				by,
			);
			// Its credit already written off as time-barred (s.16(4)) went out once by that journal, and once more with the
			// bill's own entry just turned round: the write-off is turned round too.
			const writeOff = lapsedCreditKey('expense', bill.id);
			await this.ledger.reverseByKey(
				writeOff,
				{
					date: istDay(now),
					reason: `Cancelled expense bill ${bill.number ?? bill.billNumber}: ${reason}`,
					idempotencyKey: `${writeOff}:cancel`,
				},
				context,
				by,
			);
			// A-03: the tax its self-invoice booked by itself goes back with it.
			if (taxKey)
				await this.ledger.reverseByKey(
					taxKey,
					{
						date: istDay(now),
						reason: `Cancelled ${bill.selfInvoiceNumber ? `self-invoice ${bill.selfInvoiceNumber}` : `reverse charge on bill ${bill.billNumber}`}: ${reason}`,
						idempotencyKey: `${taxKey}:cancel`,
					},
					context,
					by,
				);
			const at = now.toISOString();
			// H2: the bill's self-invoice goes with it (its posting reversed above: the bill's own, or A-03's).
			const made =
				bill.selfInvoiceId && this.selfInvoices
					? { invoices: this.selfInvoices, invoice: await this.selfInvoices.get(bill.selfInvoiceId, context) }
					: null;
			if (made?.invoice)
				await made.invoices.save(
					{
						...made.invoice,
						status: 'cancelled',
						cancelReason: reason,
						cancelledAt: at,
						cancelledBy: by,
						updatedAt: at,
						updatedBy: by,
					},
					made.invoice.version,
					context,
				);
			// A cancelled bill frees its supplier bill in the register, in the cancel's own transaction.
			await this.register.release({ kind: 'expenseBill', id: bill.id }, context);
			return this.saved(
				{ ...bill, status: 'cancelled', cancelledAt: at, cancelReason: reason, updatedAt: at },
				bill.version,
				context,
			);
		});
	}

	/**
	 * R5-32: the reverse-charge list's entry for a service from outside India, in force on the bill's day, as the
	 * self-invoice keeps it, with one line for each service code and rate on the bill. Refused in words when the list the
	 * company has installed has no such entry that day.
	 */
	private async importRule(bill: ExpenseBill): Promise<ImportedSupply> {
		if (!this.selfInvoices || !this.templates) throw refuse('self_invoices_unavailable');
		const hit = await this.templates.ruleOn('RS-RCM', IMPORT_OF_SERVICES, bill.billDate);
		if (!hit) throw refuse('expense_bill_import_rule_missing');
		const rateLines = importRateLines(bill.lines);
		return {
			invoices: this.selfInvoices,
			rule: importChoiceOf(hit.entry, { code: hit.ref.setCode, version: hit.ref.version }, rateLines),
			rateLines,
		};
	}

	/**
	 * Revision 10, H2: a bill from a supplier outside India is an import of services. Posting it makes the self-invoice
	 * under reverse charge (IGST Act s.5(3)), issued the bill's day with its own number; its posting is the bill's own
	 * voucher, and it is never paid or cancelled by itself.
	 */
	private async importSelfInvoice(
		bill: ExpenseBill & { number: string },
		imported: ImportedSupply,
		voucherId: string,
		by: string | null,
		now: Date,
		context: NonNullable<Parameters<ExpenseBillRepository['save']>[2]>,
	): Promise<SelfInvoice> {
		const supplier = await this.suppliers.findById(bill.supplierId);
		const location = (await this.locations.list()).find((l) => l.id === bill.locationId);
		const invoiceId = `si_${randomUUID()}`;
		// A-02, N4: the self-invoice is made under the GST registration the bill's location falls under by the one
		// location rule (its own, else the home registration), and numbered in that registration's Self-invoice series.
		const gstRegistrationId = await this.numbers.registrationAt(bill.locationId);
		const number = await this.numbers.issue(
			'selfInvoice',
			{ date: bill.billDate, gstRegistrationId, holder: { kind: 'selfInvoice', id: invoiceId }, by },
			context,
		);
		const at = now.toISOString();
		const tax = roundMoney(bill.igstINR + bill.blockedTaxINR);
		const invoice = SelfInvoice.parse({
			id: invoiceId,
			number,
			status: 'issued',
			supplierId: bill.supplierId,
			supplierName: bill.supplierName,
			supplierAddress: supplier ? [supplier.address.line, supplier.address.city].filter(Boolean).join(', ') : '',
			supplierStateCode: supplier?.stateCode ?? OUTSIDE_INDIA_STATE,
			// Copied values: the rule and the lines are kept as issued on purpose.
			rule: imported.rule,
			rateLines: imported.rateLines,
			forMonth: bill.billDate.slice(0, 7),
			receivedOn: bill.billDate,
			date: bill.billDate,
			locationId: bill.locationId,
			// Copied value: the registration is kept as issued on purpose.
			gstRegistrationId,
			placeOfSupply: location?.stateCode ?? '',
			interState: true,
			taxableINR: bill.taxableINR,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: tax,
			taxINR: tax,
			totalINR: roundMoney(bill.taxableINR + tax),
			paidINR: 0,
			paymentVouchers: [],
			late: false,
			journalVoucherId: voucherId,
			importOfServices: true,
			expenseBillId: bill.id,
			cancelReason: null,
			version: 0,
			createdAt: at,
			createdBy: by,
			updatedAt: at,
			updatedBy: by,
			issuedAt: at,
			issuedBy: by,
			cancelledAt: null,
			cancelledBy: null,
		});
		await imported.invoices.insert(invoice, context);
		return invoice;
	}

	/**
	 * Audit A-03, NB-09: a line with no GST on it that the reverse-charge list may cover, on a bill from a supplier in
	 * India, is answered for before the bill posts: the rule it falls under, or that it falls under none and why. A draft
	 * waits unanswered. Of a supplier registered for GST, only the rules for whoever supplies the service ask.
	 */
	private async reverseChargeAnswered(bill: ExpenseBill): Promise<void> {
		const open = bill.lines.some((line) => !line.reverseCharge && !line.gstRatePct && line.taxableINR > 0);
		if (!open || (await this.suppliers.findById(bill.supplierId))?.abroad) return;
		const line = reverseChargeUnanswered(
			bill.lines,
			await this.reverseChargeList(bill.billDate, bill.locationId, bill.supplierGstin),
		);
		if (line)
			throw new BadRequestException(accountsRefusal('expense_bill_reverse_charge_ask', { what: line.what }));
	}

	/**
	 * Audit A-03: the self-invoice of a bill under a reverse-charge rule (s.31(3)(f)), made with the bill's posting. As
	 * one written on Accounts › Self-invoices, it is dated and its tax booked the day it is made, so the tax falls in a
	 * return not filed yet however old the bill is, and it is late once rule 47A's days from the bill's day have passed.
	 * It is made under the GST registration the bill's location falls under (A-02), and paid and cancelled through its bill.
	 * D6.4: where the rule says a registered supplier's own bill stands in for a self-invoice, the record only carries the
	 * tax to the GST returns: it takes no number, names the bill, and is never late.
	 */
	private async reverseChargeSelfInvoice(
		bill: ExpenseBill,
		rule: RcmChoice,
		by: string | null,
		mayPostWhenClosed: boolean,
		now: Date,
		context: NonNullable<Parameters<ExpenseBillRepository['save']>[2]>,
	): Promise<SelfInvoice> {
		if (!this.selfInvoices || !this.templates) throw refuse('self_invoices_unavailable');
		const supplier = await this.suppliers.findById(bill.supplierId);
		const location = (await this.locations.list()).find((l) => l.id === bill.locationId);
		if (!supplier || !location) throw refuse('supplier_unknown');
		const id = `si_${randomUUID()}`;
		const date = istDay(now);
		const gstRegistrationId = await this.numbers.registrationAt(bill.locationId);
		const days = entryTestedOn(await gstLaw(this.templates), 'self_invoice_days', {
			date: 'document_date',
			day: bill.billDate,
		})?.days;
		const dueBy = selfInvoiceDeadline(bill.billDate, days ?? null);
		const billStandsIn = supplierBillStandsIn(rule, bill.supplierGstin);
		const number = billStandsIn
			? null
			: await this.numbers.issue(
					'selfInvoice',
					{ date: now, gstRegistrationId, holder: { kind: 'selfInvoice', id }, by },
					context,
				);
		const paper = number ? `Self-invoice ${number}` : `Reverse charge on bill ${bill.billNumber}`;
		const voucher = await this.ledger.post(
			{
				date,
				narration: `${paper} · ${bill.supplierName} · ${rule.name}`,
				lines: reverseChargePosting(bill),
				source: { type: 'selfInvoice', id, number: number ?? bill.billNumber },
				idempotencyKey: `selfInvoice:${id}`,
				mayPostWhenClosed,
			},
			context,
			by,
		);
		// The value under the rule: a line of the bill that falls under none (an electricity share) is not on it.
		const taxed = bill.lines.filter((line) => line.reverseCharge?.ruleKey);
		const taxable = roundMoney(taxed.reduce((sum, line) => sum + line.taxableINR, 0));
		const tax = roundMoney(bill.cgstINR + bill.sgstINR + bill.igstINR + bill.blockedTaxINR);
		const half = bill.interState ? 0 : roundMoney(tax / 2);
		const at = now.toISOString();
		const invoice = SelfInvoice.parse({
			id,
			number,
			...(billStandsIn ? { supplierBillNumber: bill.billNumber } : {}),
			status: 'issued',
			supplierId: bill.supplierId,
			supplierName: supplier.legalName,
			supplierAddress: [supplier.address.line, supplier.address.city].filter(Boolean).join(', '),
			supplierStateCode: supplier.stateCode,
			// Copied value: the bill's own copy of the GSTIN, kept as issued on purpose.
			...(bill.supplierGstin ? { supplierGstin: bill.supplierGstin } : {}),
			rule,
			forMonth: bill.billDate.slice(0, 7),
			receivedOn: bill.billDate,
			date,
			// C4-1.11: its tax counts in the return of the day it is made.
			taxOn: date,
			locationId: bill.locationId,
			// Copied value: the registration is kept as issued on purpose.
			gstRegistrationId,
			placeOfSupply: location.stateCode,
			interState: bill.interState,
			taxableINR: taxable,
			cgstINR: half,
			sgstINR: half,
			igstINR: bill.interState ? tax : 0,
			taxINR: tax,
			totalINR: roundMoney(taxable + tax),
			paidINR: 0,
			paymentVouchers: [],
			late: !billStandsIn && dueBy !== null && date > dueBy,
			journalVoucherId: voucher.id,
			expenseBillId: bill.id,
			cancelReason: null,
			version: 0,
			createdAt: at,
			createdBy: by,
			updatedAt: at,
			updatedBy: by,
			issuedAt: at,
			issuedBy: by,
			cancelledAt: null,
			cancelledBy: null,
		});
		await this.selfInvoices.insert(invoice, context);
		return invoice;
	}

	/** The payment vouchers that paid a bill, newest last. */
	paymentVouchers(id: string): Promise<PaymentVoucher[]> {
		return this.vouchers.forDocument('expenseBill', id);
	}

	/**
	 * The bank or the cash a payment comes from: the one named, else the only bank ledger, or the ledger playing "cash".
	 */
	async paidFrom(
		write: Pick<ExpenseBillPayWrite, 'mode' | 'paidFromLedgerId'>,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ id: string } | { role: 'cash' }> {
		if (write.mode === 'cash') return this.cash.leaves(write.paidFromLedgerId, principal);
		const bank = bankMoved(await this.ledger.chart(), write.paidFromLedgerId);
		if ('problem' in bank) throw refuse(bank.problem);
		return bank;
	}

	/**
	 * Pay a posted bill, in part or in full, "with the payment voucher purchase bills already use" (EB1): the voucher
	 * (PV) is issued and the supplier debited against the bank or cash, all or nothing, as a self-invoice is paid.
	 */
	async pay(id: string, write: ExpenseBillPayWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const bill = await this.get(id);
		if (bill.status !== 'posted') throw new ConflictException(accountsRefusal('expense_bill_not_posted'));
		if (write.version !== bill.version) throw new ConflictException(accountsRefusal('expense_bill_changed'));
		// Revision 10, H2: a bill from abroad paid in its currency settles at the bill's rate; the rupees charged may differ.
		const foreign =
			write.foreignAmount && bill.currency && bill.currency !== 'INR'
				? { currency: bill.currency, amount: write.foreignAmount }
				: null;
		if (foreign && write.tds)
			throw new BadRequestException(
				accountsRefusal('expense_bill_tds_abroad_waits', { currency: foreign.currency }),
			);
		// F-12 (audit, 12 Dec 2026): every payment to a supplier abroad (whatever currency it is billed in) says how the
		// remittance rules (s.195, rule 37BB) were met: Form 15CA, Form 15CB, or that neither was needed.
		const abroad = (await this.suppliers.findById(bill.supplierId))?.abroad;
		if (abroad && !remittanceAnswered(write.remittance)) throw refuse('expense_bill_remittance_needed');
		const settledINR = foreign ? roundMoney(foreign.amount * Number(bill.rateINR)) : write.amountINR;
		const tds = await this.tdsFor(write, bill.supplierId);
		const tdsINR = tds?.amountINR ?? 0;
		if (settledINR + tdsINR > billLeft(bill) + 0.005) throw refuse('overpayment', { leftINR: billLeft(bill) });
		// Before the bill's own day it is an advance, set against the bill on that day (`billPaymentLines`).
		const stamp = await checkDay(this.dates, 'expenseBillPayment.paidOn', write.paidOn, principal, { now });
		const from = await this.paidFrom(write, principal);
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		return this.transactions.withTransaction(async (context) => {
			// The voucher is a paper of its own, with their name and address of the moment it is made, whatever the bill was
			// entered with: read in this step, which a save of them meets.
			const supplier = await this.suppliers.findById(bill.supplierId, context);
			const payee = supplier?.legalName ?? bill.supplierName;
			// A-70: cash above the day's limit for one person goes on only with an exception, or as paid anyway.
			const cashOverLimit =
				write.mode === 'cash'
					? await this.cash.answerFor(
							{
								day: write.paidOn,
								to: {
									supplierId: bill.supplierId,
									name: payee,
									gstin: bill.supplierGstin ?? null,
								},
								cashINR: write.amountINR,
								pick: write.cashOverLimit,
								by,
								at,
							},
							context,
						)
					: null;
			const voucherId = `pv_${randomUUID()}`;
			// N4: a bill on which we pay the GST ourselves (a bill from abroad) is paid on the GST payment voucher
			// (s.31(3)(g)), in the series of the registration its location falls under; every other bill on a supplier
			// payment, which the company counts.
			const issued = await this.numbers.issueMoney(
				{ money: bill.reverseCharge ? 'reverseChargePayment' : 'supplierBill' },
				{
					// N7: the day it was paid, as typed; core `PAPER_KINDS` says which day dates and numbers the paper.
					date: write.paidOn,
					locationId: bill.locationId,
					holder: { kind: 'paymentVoucher', id: voucherId },
					by,
				},
				context,
			);
			const number = issued.number;
			const posted = await this.ledger.post(
				{
					date: write.paidOn,
					narration: `${VOUCHER_TITLES[issued.paper]} ${number} · ${payee} · ${bill.number ?? bill.billNumber}`,
					...(await billPaymentLines(
						this.ledger,
						{
							key: `expenseBill:${bill.id}`,
							day: bill.billDate,
							called: `${bill.number ?? bill.billNumber} · ${bill.supplierName}`,
						},
						{
							paidOn: write.paidOn,
							amountINR: write.amountINR,
							tdsINR,
							settledINR: foreign ? settledINR : null,
							from,
						},
						bill.locationId,
						context,
						by,
					)),
					source: { type: 'paymentVoucher', id: voucherId, number },
					idempotencyKey: `paymentVoucher:${voucherId}`,
					stamp,
					about: { party: payee },
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					// The late-document rule: the voucher keeps the day the money left; a shut month's entry is booked
					// on the first open day the person accepted.
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
				},
				context,
				by,
			);
			const voucher = PaymentVoucher.parse({
				id: voucherId,
				number,
				// Copied values: the paper and the registration are kept as issued on purpose.
				paper: issued.paper,
				gstRegistrationId: issued.gstRegistrationId,
				date: write.paidOn,
				supplierId: bill.supplierId,
				// Copied values: who was paid and where they are, kept as issued on purpose.
				payeeName: payee,
				payeeAddress: supplier
					? [supplier.address.line, [supplier.address.city, supplier.address.pin].filter(Boolean).join(' ')]
							.filter(Boolean)
							.join(', ')
					: '',
				against: {
					kind: 'expenseBill',
					id: bill.id,
					number: bill.number ?? bill.billNumber,
					detail: bill.lines.map((line) => line.what).join(', '),
				},
				amountINR: write.amountINR,
				mode: write.mode,
				reference: write.reference,
				paidFromLedgerId: 'id' in from ? from.id : null,
				// Copied value: the ledger's name, kept as issued on purpose.
				paidFromName: 'id' in from ? await this.ledger.ledgerName(from.id, context) : null,
				// Copied value: what we pay the Government on the bill, kept as issued on purpose.
				reverseChargeTaxINR: bill.reverseCharge
					? roundMoney(bill.cgstINR + bill.sgstINR + bill.igstINR + bill.blockedTaxINR)
					: null,
				supplierPaymentId: null,
				tdsINR,
				...(foreign
					? {
							foreign: {
								...foreign,
								rateINR: Math.round((write.amountINR / foreign.amount) * 10_000) / 10_000,
							},
							exchangeINR: roundMoney(settledINR - write.amountINR),
						}
					: {}),
				remittance: write.remittance ?? null,
				cashOverLimit,
				journalVoucherId: posted.id,
				locationId: bill.locationId,
				createdAt: at,
				createdBy: by,
			});
			await this.vouchers.insert(voucher, context);
			if (tds) await tds.keep({ type: 'expenseBillPayment', id: voucherId, number }, by, context);
			const saved = await this.saved(
				{
					...bill,
					paidINR: roundMoney(bill.paidINR + settledINR + tdsINR),
					paymentVouchers: [...bill.paymentVouchers, { id: voucher.id, number: voucher.number }],
					updatedAt: at,
				},
				bill.version,
				context,
			);
			if (saved.selfInvoiceId) await this.taxDays.follow(saved, { paidOn: write.paidOn }, { at, by }, context);
			await this.log.append(
				by,
				'paymentVoucher.issue',
				'paymentVoucher',
				voucher.id,
				[],
				{
					number: voucher.number,
					against: saved.number ?? saved.billNumber,
					...overLimitFacts(voucher.cashOverLimit),
				},
				context,
			);
			return { bill: saved, voucher };
		});
	}

	/**
	 * Brief 26 revision 10, H4: the supplier's credit note on a posted bill (failed SMS credits, a discount after the
	 * bill): how much of which lines it takes off, never more than is left of a line. Its voucher is the bill's own posting
	 * for those lines the other way round, so the expense and its input credit go down and so does what we owe (or the
	 * supplier owes us, when the bill was paid). GSTR-3B takes the credit back through 2B's credit note row.
	 */
	async creditNote(
		id: string,
		write: ExpenseBillCreditNoteWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<ExpenseBill> {
		const bill = await this.get(id);
		if (bill.status !== 'posted') throw new ConflictException(accountsRefusal('expense_bill_not_posted'));
		if (write.version !== bill.version) throw new ConflictException(accountsRefusal('expense_bill_changed'));
		if (bill.reverseCharge) throw refuse('expense_bill_note_reverse_charge');
		const stamp = await checkDay(this.dates, 'expenseBillNote.date', write.date, principal, {
			now,
			record: billPaidFacts(bill),
		});
		const lines = creditNoteLines(bill.lines, bill.creditNotes ?? [], write.lines);
		if (typeof lines === 'string') throw refuse(lines);
		const totals = expenseBillTotals(lines, bill.interState);
		const by = principal?.userId ?? null;
		const noteId = `ebcn_${randomUUID()}`;
		// The supplier's credit note is a paper of its own in the register: the same note cannot be recorded twice, on
		// this bill or another, and its number never collides with a bill's.
		const noteHolder = {
			kind: 'expenseBillCreditNote' as const,
			id: noteId,
			parentId: bill.id,
			number: write.number,
			paperNumber: write.number,
		};
		const noteKeys = await this.register.paperKeys({
			paper: 'credit_note',
			supplierId: bill.supplierId,
			supplierGstin: bill.supplierGstin ?? null,
			number: write.number,
			date: write.date,
		});
		await this.register.refuseIfSeen(noteKeys, null);
		const keepNote = async (context: TransactionContext): Promise<ExpenseBill> => {
			// H3: a note on a recharge line takes it back out of Prepaid expenses, never from under what was used.
			await this.prepaidStaysCovered(bill, write.lines, context);
			await this.register.hold(noteHolder, noteKeys, context, now);
			const posted = await this.ledger.post(
				{
					date: write.date,
					narration: `Credit note ${write.number} · ${bill.supplierName} · ${bill.number ?? bill.billNumber}`,
					lines: supplierCreditNotePosting({
						lines,
						locationId: bill.locationId,
						billNumber: bill.number ?? bill.billNumber,
						interState: bill.interState,
					}).map(({ narration: _n, ...line }) => line),
					source: { type: 'expenseBillCreditNote', id: noteId, number: write.number },
					idempotencyKey: `expenseBillCreditNote:${noteId}`,
					stamp,
					about: { party: bill.supplierName },
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				context,
				by,
			);
			const noted = await this.saved(
				{
					...bill,
					creditNotes: [
						...(bill.creditNotes ?? []),
						{
							id: noteId,
							number: write.number,
							date: write.date,
							lines: write.lines,
							...totals,
							journalVoucherId: posted.id,
						},
					],
					creditedINR: roundMoney((bill.creditedINR ?? 0) + totals.totalINR),
					updatedAt: now.toISOString(),
				},
				bill.version,
				context,
			);
			await this.log.append(
				by,
				'expenseBill.creditNote',
				'expenseBill',
				bill.id,
				[],
				{ number: write.number, totalINR: totals.totalINR },
				context,
			);
			return noted;
		};
		const noting = addingOnce(this.transactions, 'expenseBillCreditNote', keepNote, () => ({
			id: noteId,
			number: write.number,
		}));
		return noting.catch(this.register.rethrow(null));
	}

	/**
	 * A-21: a bill as its page reads it. A posted bill booked late says where it sits in the books: the day its entry
	 * is dated when that is not the bill's own date, and the day its input tax was claimed when the tax waited for the
	 * first unfiled return. Read from the vouchers each time, never kept on the bill. Whether the supplier is abroad is
	 * read from its record too, as `pay` reads it, so the page asks for what the payment will be refused without (F-12).
	 */
	async read(id: string): Promise<ExpenseBillRead> {
		const bill = await this.get(id);
		const supplierAbroad = !!(await this.suppliers.findById(bill.supplierId))?.abroad;
		if (bill.status !== 'posted') return { ...bill, booked: null, supplierAbroad };
		const key = `expenseBill:${bill.id}`;
		const voucher = await this.ledger.voucherByKey(key);
		const claim = await this.ledger.voucherByKey(`${key}:claim`);
		const moved = !!voucher && voucher.date !== bill.billDate;
		const claimed = claim && !claim.reversedById ? claim.date : null;
		return {
			...bill,
			booked: voucher && (moved || claimed) ? { on: voucher.date, inputTaxClaimedOn: claimed } : null,
			supplierAbroad,
		};
	}

	/**
	 * NB-01 (owner, 23 Dec 2026): a supplier's credit note recorded wrongly is undone here, never on its voucher's
	 * page. In one transaction its entry is turned round (`reverseByKey`, keyed, so a second run posts nothing) and the
	 * bill is saved over the version read with the note moved from `creditNotes` to `creditNotesUndone` and its total
	 * taken back off what was credited: every reader of the bill's notes (the returns, the 2B match, prepaid use, what
	 * is still owed) then stops counting it. Refused when the note's month's GST return is filed (`undo_gst_filed`: a
	 * filed month never reopens; the supplier's next note or bill corrects it), when dated after today or before the
	 * note's own day.
	 */
	async undoCreditNote(
		id: string,
		noteId: string,
		write: ExpenseBillCreditNoteUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<ExpenseBill> {
		const bill = await this.get(id);
		if (write.version !== bill.version) throw new ConflictException(accountsRefusal('expense_bill_changed'));
		const notes = bill.creditNotes ?? [];
		const note = notes.find((n) => n.id === noteId);
		if (!note) {
			// Undone already (a second press): the bill as it stands.
			if (bill.creditNotesUndone?.some((n) => n.id === noteId)) return bill;
			throw new NotFoundException(accountsRefusal('expense_bill_note_not_found'));
		}
		const on = write.on ?? istDay(now);
		const key = `expenseBillCreditNote:${noteId}`;
		const hold = await this.ledger.undoHold([key], on, istDay(now));
		if (hold) throw refuse(hold);
		const by = principal?.userId ?? null;
		return this.transactions.withTransaction(async (context) => {
			const reversal = await this.ledger.undoByKeys(
				[key],
				{ on, reason: `Credit note ${note.number} undone: ${write.reason}` },
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			);
			// The undone note frees its number in the register, in the undo's own transaction.
			await this.register.release({ kind: 'expenseBillCreditNote', id: noteId }, context);
			const undone = await this.saved(
				{
					...bill,
					creditNotes: notes.filter((n) => n.id !== noteId),
					creditNotesUndone: [
						...(bill.creditNotesUndone ?? []),
						{
							...note,
							undone: {
								on,
								reason: write.reason,
								at: now.toISOString(),
								by,
								voucherId: reversal?.id ?? null,
							},
						},
					],
					creditedINR: Math.max(0, roundMoney((bill.creditedINR ?? 0) - note.totalINR)),
					updatedAt: now.toISOString(),
				},
				bill.version,
				context,
			);
			await this.log.append(
				by,
				'expenseBill.creditNote.undo',
				'expenseBill',
				bill.id,
				[],
				{ number: note.number, totalINR: note.totalINR, reason: write.reason },
				context,
			);
			return undone;
		});
	}

	/** Revision 10, H6: the files kept with a bill, replaced whole; any bill but a cancelled one. */
	async attach(id: string, write: DocumentAttachmentsWrite, principal: AuthenticatedPrincipal | undefined) {
		const bill = await this.get(id);
		if (bill.status === 'cancelled') throw refuse('expense_bill_cancelled');
		if (write.version !== bill.version) throw new ConflictException(accountsRefusal('expense_bill_changed'));
		const next = { ...bill, attachments: write.attachments, updatedAt: new Date().toISOString() };
		const files = write.attachments.map((a) => a.name);
		return this.transactions.withTransaction(async (context) => {
			const saved = await this.saved(next, bill.version, context);
			await this.log.append(
				principal?.userId ?? null,
				'expenseBill.attachments',
				'expenseBill',
				id,
				[],
				{ files },
				context,
			);
			return saved;
		});
	}

	/** H6: the bill's files with links to open them. */
	async attachmentLinks(id: string): Promise<AttachmentLink[]> {
		return this.ledger.attachmentLinks((await this.get(id)).attachments ?? []);
	}
}

@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/expense-bills')
export class ExpenseBillsController {
	constructor(
		private readonly bills: ExpenseBillsService,
		private readonly prepayments: SupplierPrepaymentsService,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	// Users and Roles round 2: whoever may enter expense bills reads them too, at their own locations. Record payments
	// made to suppliers opens it as well, for the bills it may pay and no others.
	@RequirePermissions(['accounts.index', 'expense_bill.create', 'purchase.payment'])
	@ApiOperation({ operationId: 'expenseBills', summary: 'Expense bills (brief 25 EB1)' })
	async list(
		@Query(new ZodValidationPipe(ExpenseBillListQuery)) query: z.infer<typeof ExpenseBillListQuery>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const locationOf = (bill: ExpenseBill) => [bill.locationId];
		// Audit D-09: the bills of the locations the person may see.
		if (meets(['accounts.index', 'expense_bill.create'], principal?.permissions ?? []))
			return seenRows(principal, await this.bills.list(query), locationOf);
		// Someone who only pays reads what can be paid: posted, something still owed, at a location they work at.
		const owed = (await this.bills.list({ ...query, status: 'posted' })).filter((bill) => billLeft(bill) > 0.005);
		const reach = principal?.reach;
		return seenRows(reach && { reach: { see: reach.act, act: reach.act } }, owed, locationOf);
	}

	@WithinReach('act')
	@Get('form')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['accounts.index', 'expense_bill.create'])
	@ApiOperation({ operationId: 'expenseBillForm', summary: 'Locations and expense ledgers for the form' })
	async form(@Principal() principal?: AuthenticatedPrincipal) {
		// A bill is typed for a location the person works at, so the form offers only those.
		const form = await this.bills.form();
		const act = actList(principal);
		return act ? { ...form, locations: form.locations.filter((location) => act.includes(location.id)) } : form;
	}

	@PlaceNamed('act', 'query', 'locationId')
	@Get('reverse-charge-rules')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('expense_bill.create')
	@ApiOperation({
		operationId: 'expenseBillReverseChargeRules',
		summary: 'The services a supplier with no GSTIN may bill on which we pay the GST, on a date at a location',
	})
	reverseChargeRules(@Query(new ZodValidationPipe(ReverseChargeRulesQuery)) query: ReverseChargeRulesQuery) {
		return this.bills.reverseChargeRules(query);
	}

	@AtPlace('expenseBill', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['accounts.index', 'expense_bill.create'])
	@ApiOperation({ operationId: 'expenseBill', summary: 'One expense bill' })
	get(@Param('id') id: string) {
		return this.bills.read(id);
	}

	@PlaceNamed('act', 'body', 'locationId')
	@Post()
	@AddsOnce<ExpenseBillsController>('expenseBill', ({ bills }, { id }) => bills.get(id))
	// Users and Roles round 2: Enter expense bills. Posting stays Post vouchers.
	@RequirePermissions('expense_bill.create')
	@ApiOperation({ operationId: 'expenseBillCreate', summary: 'Save a new expense bill as a draft' })
	create(
		@Body(new ZodValidationPipe(ExpenseBillWrite)) body: ExpenseBillWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		// The bill's own location is checked by its mark; an asset a line puts at another location is checked here.
		mustWorkAt(
			principal,
			body.lines.map((line) => line.asset?.locationId),
		);
		return this.bills.create(body);
	}

	@AtPlace('expenseBill', 'act')
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Put(':id')
	@RequirePermissions('expense_bill.create')
	@ApiOperation({ operationId: 'expenseBillUpdate', summary: 'Change a draft expense bill' })
	update(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ExpenseBillEditRequest)) body: ExpenseBillEditRequest,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		mustWorkAt(
			principal,
			body.lines.map((line) => line.asset?.locationId),
		);
		return this.bills.update(id, body);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/post')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'expenseBillPost', summary: 'Post an expense bill to the books' })
	post(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(LateDocumentChoice.optional())) body: LateDocumentChoice | undefined,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.bills.post(id, principal, new Date(), body ?? { bookOn: null });
	}

	@AtPlace('expenseBill', 'see')
	@Get(':id/payment-vouchers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['accounts.index', 'expense_bill.create'])
	@ApiOperation({ operationId: 'expenseBillPaymentVouchers', summary: 'The payment vouchers that paid a bill' })
	paymentVouchers(@Param('id') id: string) {
		return this.bills.paymentVouchers(id);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/pay')
	@RequirePermissions('purchase.payment')
	@ApiOperation({ operationId: 'expenseBillPay', summary: 'Pay an expense bill; its payment voucher is issued' })
	pay(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ExpenseBillPayWrite)) body: ExpenseBillPayWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.bills.pay(id, body, principal);
	}

	@AtPlace('expenseBill', 'see')
	@Get(':id/attachments')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['accounts.index', 'expense_bill.create'])
	@ApiOperation({ operationId: 'expenseBillAttachments', summary: "The bill's files with links (H6)" })
	attachments(@Param('id') id: string) {
		return this.bills.attachmentLinks(id);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/attachments')
	@RequirePermissions('expense_bill.create')
	@ApiOperation({ operationId: 'expenseBillAttach', summary: 'Keep files with a bill (H6)' })
	attach(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentAttachmentsWrite)) body: DocumentAttachmentsWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.bills.attach(id, body, principal);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/credit-notes')
	@AddsOnce<ExpenseBillsController>('expenseBillCreditNote', ({ bills }, { params }) =>
		bills.get(String(params['id'])),
	)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'expenseBillCreditNote', summary: "Record the supplier's credit note on a bill (H4)" })
	creditNote(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ExpenseBillCreditNoteWrite)) body: ExpenseBillCreditNoteWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.bills.creditNote(id, body, principal);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/credit-notes/:noteId/undo')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'expenseBillCreditNoteUndo',
		summary: "Undo a supplier's credit note recorded wrongly on a bill: its entry is turned round",
	})
	undoCreditNote(
		@Param('id') id: string,
		@Param('noteId', new ZodValidationPipe(Id)) noteId: string,
		@Body(new ZodValidationPipe(ExpenseBillCreditNoteUndo)) body: ExpenseBillCreditNoteUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.bills.undoCreditNote(id, noteId, body, principal);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/set-off')
	@AddsOnce<ExpenseBillsController>('expenseBillSetOff', ({ bills }, { params }) => bills.get(String(params['id'])))
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'expenseBillSetOff', summary: "Set a bill against the supplier's advance (H3)" })
	setOff(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ExpenseBillSetOffWrite)) body: ExpenseBillSetOffWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.prepayments.setOff(id, body, principal);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/set-offs/:entryId/undo')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'expenseBillSetOffUndo',
		summary: 'Undo a set-off against the advance: its entry is turned round and the bill is owed again',
	})
	undoSetOff(
		@Param('id') id: string,
		@Param('entryId', new ZodValidationPipe(Id)) entryId: string,
		@Body(new ZodValidationPipe(ExpenseBillSetOffUndo)) body: ExpenseBillSetOffUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.prepayments.undoSetOff(id, entryId, body, principal);
	}

	@AtPlace('expenseBill', 'act')
	@Post(':id/cancel')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'expenseBillCancel', summary: 'Cancel an expense bill (a posted one is reversed)' })
	cancel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ExpenseBillCancelRequest)) body: z.infer<typeof ExpenseBillCancelRequest>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.bills.cancel(id, body.reason, principal);
	}
}

/** Purchases › Expense bills (brief 25 EB). */
/**
 * Brief 26 revision 10, H3: a supplier's money paid before their bills, on the supplier page: the advances held, "Pay
 * in advance", the prepaid recharges and "Used this month".
 */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/suppliers')
export class SupplierPrepaymentsController {
	constructor(
		private readonly prepayments: SupplierPrepaymentsService,
		private readonly bills: ExpenseBillsService,
	) {}

	@EveryPlaceOnly('see')
	@Get(':id/prepayments')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'supplierPrepayments', summary: 'Advances held and prepaid recharges (H3)' })
	view(@Param('id') id: string) {
		return this.prepayments.view(id);
	}

	@EveryPlaceOnly('act')
	@Post(':id/advances')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'supplierPayAdvance', summary: 'Pay a supplier before their bill (H3)' })
	async advance(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SupplierAdvanceWrite)) body: SupplierAdvanceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.prepayments.payAdvance(id, body, await this.bills.paidFrom(body, principal), principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/prepaid-use')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'supplierPrepaidUse', summary: 'Used this month of a prepaid recharge (H3)' })
	useUp(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PrepaidUseWrite)) body: PrepaidUseWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.prepayments.useUp(id, body, principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/prepaid-use/:useId/undo')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'supplierPrepaidUseUndo',
		summary: 'Undo a use of a prepaid recharge: its entry is turned round and the recharge is prepaid again',
	})
	undoUse(
		@Param('id') id: string,
		@Param('useId', new ZodValidationPipe(Id)) useId: string,
		@Body(new ZodValidationPipe(DocumentUndo)) body: DocumentUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.prepayments.undoUse(id, useId, body, principal);
	}
}

@Module({
	// The GST rates a bill line can carry come from RS-GST (owner lock 12 Dec 2026).
	imports: [
		LedgerModule,
		OrdersSetupModule,
		AssetsModule,
		AccountsTemplatesModule,
		GstModule,
		BillRegisterModule,
		CashModule,
		DateRulesModule,
	],
	controllers: [ExpenseBillsController, SupplierPrepaymentsController, FeeInvoicesController],
	providers: [BillTaxDay, ExpenseBillsService, SupplierPrepaymentsService, FeeInvoicesService],
	exports: [SupplierPrepaymentsService],
})
export class ExpenseBillsModule {}
