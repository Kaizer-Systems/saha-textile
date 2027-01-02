import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
	EntryAgainstCount,
	Product,
	PurchaseEntry,
	PurchaseEntryBooked,
	PurchaseEntryRead,
	PurchaseEntryListQuery,
	PurchaseEntryListResponse,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	PurchasePost,
	PurchaseStep,
	PurchaseReturn,
	PurchaseTwoPlacesQuery,
	PurchaseVoid,
	PurchaseWarning,
	SupplierPayment,
	SupplierPaymentWrite,
	TdsOnPayment,
	PurchaseDifference,
	PurchaseDifferenceQuery,
	ProductVariant,
} from '@saha-textile/contracts';
import {
	EITHER_RATE_NOTE,
	type EntryMathResult,
	type InventoryCostLayerRepository,
	type PaymentVoucherRepository,
	type ProductRepository,
	type ProductVariantRepository,
	type PurchaseEntryRepository,
	type PurchaseOrderRepository,
	type PurchaseReturnRepository,
	roundMoney,
	type SearchOutboxRepository,
	StaleVersionError,
	type StockMovementPort,
	StockMovementRefusedError,
	type StockReadRepository,
	type SupplierItemCodeRepository,
	type SupplierPaymentRepository,
	type SupplierRepository,
	addDays,
	computeReturnTotals,
	describeUnits,
	entryPiecesLeft,
	entryOutstanding,
	entryPaymentStatus,
	formatQuantity,
	formatRupees,
	goodsCheckProblems,
	purchaseOrderStatusOf,
	samePersonProblem,
	supplierOnPaper,
	voidBlockers,
	linesNeedingReason,
	supplierItemName,
	rateNotInForce,
	rateNotInForceWords,
	type TransactionContext,
	setOffStanding,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CashPayments, overLimitFacts } from '../cash/cash-payments';
import { checkDay } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { sellable } from '../infra/back-in-stock-movement';
import {
	INVENTORY_COST_LAYER_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SEARCH_OUTBOX,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
	SUPPLIER_ITEM_CODE_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../infra/tokens';
import { BooksPostingService } from '../ledger/books-posting';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { TdsService } from '../ledger/tds.service';
import { LedgerService, claimKey } from '../ledger/ledger.service';
import { PurchaseEntryBuilder, warningKey } from './purchase-entry-builder';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { gstLaw } from '../gst/gst-law-entries';
import { BillRegister } from './bill-register';
import { LateReceipts, type ReceivedItem } from './late-receipts';
import {
	PurchasingSupport,
	actorOf,
	canSeeCost,
	missing,
	notAllowed,
	problemIssue,
	refusalIssue,
	refuse,
	refuseAll,
	refuseProblem,
} from './purchasing-support';
import { PurchaseLocations } from './purchase-locations';
import { PurchaseTwoPlacesReader } from './purchase-two-places';
import { SupplierBills } from './supplier-bills';
import { SupplierDues } from './supplier-dues';

/** Mongo's duplicate-key code: the unique index on supplier, bill number and financial year caught a race. */
const isDuplicateKey = (error: unknown): boolean =>
	typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

/** The cost a stock unit carries, from the line arithmetic (per piece, or per tenth of a metre). */
const perStockUnit = (math: EntryMathResult, lineId: string): number =>
	math.lines.find((line) => line.lineId === lineId)?.unitCostPerStockUnitINR ?? 0;

/** Margin figures say how much profit there is, so they go only to people who see cost (P8). */
function redactWarning(warning: PurchaseWarning): PurchaseWarning {
	if (warning.code !== 'margin_floor') return warning;
	return { ...warning, detail: 'Margin is under your floor.', values: {} };
}

export function entryView(entry: PurchaseEntry, seeCost: boolean): PurchaseEntry {
	if (seeCost) return entry;
	return {
		...entry,
		lines: entry.lines.map((line) => ({ ...line, unitCostINR: null, marginPct: null })),
		totals: { ...entry.totals, costIntoStockINR: null },
		warnings: entry.warnings.map(redactWarning),
		acceptedWarnings: entry.acceptedWarnings.map(redactWarning),
		...(entry.againstCounts
			? { againstCounts: entry.againstCounts.map((row) => ({ ...row, gainINR: null })) }
			: {}),
	};
}

/** The good units of a bill, item by item: an item on several lines is one, with each line's cost layer. */
function receivedItems(
	lines: readonly (Pick<PurchaseEntry['lines'][number], 'variantId' | 'productId' | 'sku' | 'soldBy'> & {
		accepted: number | null;
		layer: { layerId: string; unitCostINR: number } | null;
	})[],
): ReceivedItem[] {
	const items = new Map<string, ReceivedItem>();
	for (const { variantId, productId, sku, soldBy, accepted, layer } of lines) {
		if (!accepted) continue;
		const item = items.get(variantId) ?? { variantId, productId, sku, soldBy, units: 0, layers: [] };
		item.units += accepted;
		if (layer) item.layers.push({ ...layer, units: accepted });
		items.set(variantId, item);
	}
	return [...items.values()];
}

/** What a posting brings in of one product: its units, and the product as it was when they can bring it back in stock. */
interface Arriving {
	productId: string;
	units: number;
	back: Product | null;
}

/** The good pieces of a bill, product by product: what its posting counts as received, and its void takes off again. */
function acceptedByProduct(lines: readonly Pick<PurchaseEntry['lines'][number], 'productId' | 'accepted'>[]) {
	const units = new Map<string, number>();
	for (const { productId, accepted } of lines) units.set(productId, (units.get(productId) ?? 0) + (accepted ?? 0));
	return units;
}

/**
 * Purchase entries: a supplier's bill from typing to stock (p01–p13). Nothing touches stock until
 * Posted; posting writes stock, FIFO cost layers, the payable, order receipts, return drafts and
 * the audit sentence in one transaction (brief: automation, posting).
 */
@Injectable()
export class PurchaseEntriesService {
	constructor(
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: PurchaseEntryRepository,
		@Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: PurchaseReturnRepository,
		@Inject(SUPPLIER_PAYMENT_REPOSITORY) private readonly payments: SupplierPaymentRepository,
		@Inject(SUPPLIER_ITEM_CODE_REPOSITORY) private readonly itemCodes: SupplierItemCodeRepository,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		@Inject(STOCK_MOVEMENT) private readonly movement: StockMovementPort,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY) private readonly layers: InventoryCostLayerRepository,
		@Inject(DocumentNumbersService)
		private readonly numbers: Pick<DocumentNumbersService, 'issue' | 'preview'>,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		private readonly builder: PurchaseEntryBuilder,
		private readonly support: PurchasingSupport,
		private readonly books: BooksPostingService,
		/** MC-03: the supplier's bills with the same number, by financial year. */
		private readonly bills: SupplierBills,
		@Optional() @Inject(SEARCH_OUTBOX) private readonly searchOutbox: SearchOutboxRepository | null = null,
		/** Brief 26 B2: TDS deducted with a payment. */
		@Optional() @Inject(TdsService) private readonly tds: Pick<TdsService, 'prepare' | 'reverse'> | null = null,
		/**
		 * Owner lock 12 Dec 2026: the GST rates a line can carry are RS-GST rule data, by the supplier's bill date. Not
		 * optional to the API: a missing provider stops the start, so a wiring mistake can never switch the rate check
		 * off without a word. Only a service built by hand can lack it.
		 */
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		/**
		 * A-28, A-68: the one register of supplier papers, shared with expense bills, petty cash and claims. Not
		 * optional to the API (a missing provider stops the start); only a service built by hand can lack it, and a
		 * save then refuses instead of skipping the check.
		 */
		@Inject(BillRegister) private readonly billRegister: BillRegister | null = null,
		/** A-21: the entry's vouchers, read for where a late entry was booked (a service built by hand shows none). */
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'voucherByKey'> | null = null,
		/**
		 * C-04: the supplier as the entry is posted, kept on it for its goods receipt. Not optional to the API (a
		 * missing provider stops the start); only a service built by hand can lack it, and posting then refuses.
		 */
		@Inject(SUPPLIER_REPOSITORY) private readonly supplierStore: Pick<SupplierRepository, 'findById'> | null = null,
		/**
		 * A-70: the cash a payment leaves, and the income-tax limit on cash to one person in a day. Not optional to the
		 * API (a missing provider stops the start); a service built by hand without it refuses a payment in cash.
		 */
		@Inject(CashPayments) private readonly cashPayments: Pick<CashPayments, 'leaves' | 'answerFor'> | null = null,
		/** The words of a void its place can't cover: how many are there now. A service built by hand says it without. */
		@Inject(PurchaseLocations)
		private readonly places: Pick<PurchaseLocations, 'shortHere' | 'defaultId'> | null = null,
		/**
		 * R5-07: the paper of a payment, cancelled with the payment. Not optional to the API (a missing provider stops
		 * the start); a service built by hand without it refuses to reverse a payment.
		 */
		@Inject(PAYMENT_VOUCHER_REPOSITORY)
		private readonly paymentVouchers: Pick<PaymentVoucherRepository, 'forDocument' | 'cancel'> | null = null,
		/**
		 * What we owe suppliers, for the list's tiles. Not optional to the API (a missing provider stops the start); a
		 * service built by hand without it refuses the list.
		 */
		@Inject(SupplierDues) private readonly supplierDues: Pick<SupplierDues, 'open'> | null = null,
		/** The date rules: neither a supplier's bill nor its payment is dated after today, and no list looks past it. */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'check' | 'checkRange'> | null = null,
		/** A bill's day in the books and its credit's return, read only: a service built by hand shows neither. */
		@Inject(PurchaseTwoPlacesReader)
		private readonly bothPlaces: Pick<PurchaseTwoPlacesReader, 'before' | 'after'> | null = null,
		/**
		 * The stock counts that had a late bill's goods already. Not optional to the API (a missing provider stops the
		 * start): without it the same pieces would stand in stock twice. A service built by hand without it asks no count.
		 */
		@Inject(LateReceipts)
		private readonly late: Pick<LateReceipts, 'met' | 'take' | 'post' | 'standing' | 'giveBack'> | null = null,
		/** What the shop can sell of a product, for its back-in-stock day. A service built by hand without it writes none. */
		@Inject(PRODUCT_VARIANT_REPOSITORY)
		private readonly variants: Pick<ProductVariantRepository, 'listForProduct' | 'listInStep'> | null = null,
	) {}

	/** What the shop can sell of a product: the figure `BackInStockMovement` judges a stock move by. */
	private async onTheShop(variants: Promise<ProductVariant[]> | undefined): Promise<number> {
		return sellable((await variants) ?? []);
	}

	/**
	 * The product before goods come in, when they can bring it back in stock: the shop has none of it to sell, it isn't
	 * made to order, and these aren't the first units it ever received (those aren't "back").
	 */
	private async mayComeBack(productId: string): Promise<Product | null> {
		if ((await this.onTheShop(this.variants?.listForProduct(productId, 'admin'))) > 0) return null;
		const product = await this.products.findById(productId, 'admin');
		return product && !product.madeToOrder && product.lifetimeUnitsReceived > 0 ? product : null;
	}

	private get dues(): Pick<SupplierDues, 'open'> {
		if (!this.supplierDues) throw refuse('supplier_dues_unavailable', 'What suppliers are owed is not available.');
		return this.supplierDues;
	}

	private get cash(): Pick<CashPayments, 'leaves' | 'answerFor'> {
		if (!this.cashPayments) throw refuse('cash_limit_unavailable', 'A payment in cash cannot be checked here.');
		return this.cashPayments;
	}

	private get suppliers(): Pick<SupplierRepository, 'findById'> {
		if (!this.supplierStore) throw refuse('supplier_store_unavailable', 'Suppliers are not available.');
		return this.supplierStore;
	}

	private get register(): BillRegister {
		if (!this.billRegister) throw refuse('bill_register_unavailable', 'The bill register is not available.');
		return this.billRegister;
	}

	/**
	 * A line, or the freight, whose GST rate RS-GST does not put in force on the supplier's bill date (their time of
	 * supply) is refused, with the rate, the date and the rates that would work (core `rateNotInForce`).
	 */
	private async refuseRatesNotInForce(entry: PurchaseEntry): Promise<void> {
		if (!this.templates) return;
		const law = await gstLaw(this.templates);
		// Owner lock (12 Dec 2026): the freight's rate too; the contract keeps only a technical bound.
		const rates = [
			// By its place on the bill, as the builder names a line: a new line has no id the form knows.
			...entry.lines.map((line, index) => ({ ratePct: line.gstRatePct, on: String(index) })),
			{ ratePct: entry.freightGstRatePct, on: 'freight' },
		];
		const issues = rates.flatMap(({ ratePct, on }) => {
			const problem = rateNotInForce(ratePct, entry.billDate, law);
			return problem
				? [
						refusalIssue('gst_rate_not_in_force', rateNotInForceWords(problem), on, {
							rate: ratePct,
							dayOn: entry.billDate,
							rates: problem.inForce.map((pct) => `${pct}%`).join(', ') || '—',
						}),
					]
				: [];
		});
		if (issues.length) throw refuseAll(issues);
	}

	private async load(id: string, context?: TransactionContext): Promise<PurchaseEntry> {
		const entry = await this.entries.findById(id, context);
		if (!entry) throw missing('Purchase entry');
		return entry;
	}

	async get(id: string, principal: AuthenticatedPrincipal | undefined): Promise<PurchaseEntryRead> {
		const entry = await this.load(id);
		const postedOn = await this.postedOn(entry);
		return {
			...entryView(entry, canSeeCost(principal)),
			booked: await this.bookedLate(entry, postedOn),
			twoPlaces: postedOn && this.bothPlaces ? await this.bothPlaces.after(entry, postedOn, principal) : null,
		};
	}

	/** Where a bill of these days would go, said while it is entered. */
	async twoPlaces(query: PurchaseTwoPlacesQuery, principal: AuthenticatedPrincipal | undefined) {
		return this.bothPlaces ? this.bothPlaces.before(query, principal) : null;
	}

	/** The day a posted entry's voucher is dated; null for a draft or a void one, and one posted before the books. */
	private async postedOn(entry: PurchaseEntry): Promise<string | null> {
		if (entry.status !== 'posted' || !this.ledger) return null;
		return (await this.ledger.voucherByKey(`purchaseEntry:${entry.id}`))?.date ?? null;
	}

	/**
	 * A-21: where a posted entry booked late sits in the books, read from its vouchers each time and never kept on the
	 * entry: the day its entry in the books is dated when that is not the day the goods were received (its month was
	 * shut), and the day its input tax was claimed when the tax waited for the first unfiled return.
	 */
	private async bookedLate(entry: PurchaseEntry, postedOn: string | null): Promise<PurchaseEntryBooked | null> {
		if (!postedOn || !this.ledger) return null;
		const claim = await this.ledger.voucherByKey(claimKey(`purchaseEntry:${entry.id}`));
		const claimed = claim && !claim.reversedById ? claim.date : null;
		return postedOn !== entry.goodsReceivedOn || claimed ? { on: postedOn, inputTaxClaimedOn: claimed } : null;
	}

	private async stale(entry: PurchaseEntry, version: number | undefined): Promise<void> {
		if (version === undefined || version === entry.version) return;
		throw await this.support.staleConflict(
			new StaleVersionError('purchase_entry', entry.id, {
				version: entry.version,
				updatedAt: entry.updatedAt,
				updatedBy: entry.updatedBy ?? null,
			}),
		);
	}

	/**
	 * P07 + MC-03 (CGST rule 46(b)): one supplier, one bill number in a financial year, however it is typed; the second
	 * in the same year is refused with a link. The same number in another year is only a warning (the builder's).
	 */
	private async refuseDuplicate(entry: PurchaseEntry): Promise<void> {
		const { sameYear: same } = await this.bills.seen(entry);
		if (same) {
			throw refuse(
				same.number ? 'duplicate_bill' : 'duplicate_bill_draft',
				`${entry.supplierName} bill ${same.billNumber} is already entered${same.number ? ` as ${same.number}` : ' as a draft'}.`,
				same.id,
				{
					supplier: entry.supplierName,
					bill: same.billNumber,
					...(same.number ? { number: same.number } : {}),
				},
			);
		}
	}

	/** The entry as the bill register names it: by its PE number once posted, as a draft before. */
	private holderOf(entry: PurchaseEntry) {
		return {
			kind: 'purchaseEntry' as const,
			id: entry.id,
			parentId: null,
			number: entry.number ?? null,
			paperNumber: entry.billNumber,
		};
	}

	/** The supplier's bill as the register keys it: the supplier, its GSTIN as the entry keeps it, number and date. */
	private billKeys(entry: PurchaseEntry): Promise<string[]> {
		return this.register.paperKeys({
			paper: 'bill',
			supplierId: entry.supplierId,
			supplierGstin: entry.supplierGstin,
			number: entry.billNumber,
			date: entry.billDate,
		});
	}

	/**
	 * A draft's save (`expected` null: a new one). The entry and its keys in the bill register are written in one
	 * transaction, so the same bill cannot also stand as an expense bill or a petty cash bill (A-28, A-68): a key
	 * another document holds is refused in words before the write, and by the unique index when two saves race. A draft
	 * holds its keys (as it always held its bill number against another entry); a changed number or date moves them. The
	 * step's line in the entry's activity is written in that transaction too.
	 */
	private async saveVersioned(
		entry: PurchaseEntry,
		expected: number | null,
		line: { actor: string | null; action: string; text: string },
	): Promise<PurchaseEntry> {
		const holder = this.holderOf(entry);
		const keys = await this.billKeys(entry);
		await this.register.refuseIfSeen(keys, holder);
		const save = async (context: TransactionContext): Promise<number> => {
			const saved = await this.entries.save(entry, expected, context);
			await this.register.hold(holder, keys, context);
			await this.support.record({ ...line, entityType: 'purchase_entry', entityId: entry.id }, context);
			return saved;
		};
		try {
			const version = await this.register.guarded(holder, () =>
				this.support.guardStale(() =>
					expected === null
						? this.support.adding('purchaseEntry', save, () => entry)
						: this.support.inTransaction(save),
				),
			);
			return { ...entry, version };
		} catch (error) {
			if (isDuplicateKey(error)) await this.refuseDuplicate(entry);
			throw error;
		}
	}

	async create(write: PurchaseEntryWrite, principal: AuthenticatedPrincipal | undefined): Promise<PurchaseEntry> {
		const actor = actorOf(principal);
		await this.refuseStepRole(actor, 'draft');
		// An empty draft is fine: the header is often typed before the parcel is opened.
		const { entry } = await this.builder.build(write, null, actor, principal);
		await this.refuseRatesNotInForce(entry);
		await this.refuseDuplicate(entry);
		const saved = await this.saveVersioned({ ...entry, status: 'draft' }, null, {
			actor,
			action: 'purchase.entry.create',
			text: `${await this.support.nameOf(actor)} made a draft for ${entry.supplierName}, bill ${entry.billNumber}${entry.lines.length ? `: ${entry.lines.length} lines, ${describeUnits(entry.lines.map((line) => ({ units: line.quantity, soldBy: line.soldBy })))}` : ''}.`,
		});
		return entryView(saved, canSeeCost(principal));
	}

	async update(
		id: string,
		write: PurchaseEntryWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<PurchaseEntry> {
		const actor = actorOf(principal);
		const existing = await this.load(id);
		if (existing.status !== 'draft' && existing.status !== 'checked') {
			throw refuse(
				'entry_locked',
				'A posted or voided entry is locked: fix it with a purchase return or an adjustment.',
			);
		}
		await this.stale(existing, write.version);
		await this.refuseStepRole(actor, 'draft');
		const { entry } = await this.builder.build(write, existing, actor, principal);
		await this.refuseRatesNotInForce(entry);
		// A changed item or quantity undoes the goods check: the parcel must be counted again.
		const checkStands = entry.lines.every((line) => line.accepted !== null) && entry.lines.length > 0;
		const next: PurchaseEntry =
			existing.status === 'checked' && !checkStands
				? { ...entry, status: 'draft', checkedBy: null, checkedAt: null }
				: entry;
		await this.refuseDuplicate(next);
		const linesChanged =
			JSON.stringify(existing.lines.map((line) => [line.variantId, line.quantity, line.unitPriceINR])) !==
			JSON.stringify(next.lines.map((line) => [line.variantId, line.quantity, line.unitPriceINR]));
		const saved = await this.saveVersioned(next, existing.version, {
			actor,
			action: 'purchase.entry.update',
			text: linesChanged
				? `${await this.support.nameOf(actor)} changed the lines: ${next.lines.length} lines, ${describeUnits(next.lines.map((line) => ({ units: line.quantity, soldBy: line.soldBy })))}${next.freightINR ? `. Freight ${formatRupees(next.freightINR)} shared by value` : ''}.${existing.status === 'checked' && next.status === 'draft' ? ' The goods check must be done again.' : ''}`
				: `${await this.support.nameOf(actor)} changed the bill details.`,
		});
		return entryView(saved, canSeeCost(principal));
	}

	private async refuseStepRole(actor: string | null, step: PurchaseStep): Promise<void> {
		const problem = await this.support.stepRoleProblem(actor, step);
		if (problem) throw notAllowed(problem.code, problem.detail, null, problem.values);
	}

	async remove(id: string, actor: string | null): Promise<void> {
		const name = await this.support.nameOf(actor);
		// The draft and its keys in the bill register go together, so the bill can be entered again. Read in the step: one
		// posted at this moment keeps both, or its bill could be entered twice.
		await this.support.inTransaction(async (context) => {
			const entry = await this.load(id, context);
			if (entry.status !== 'draft' && entry.status !== 'checked')
				throw refuse(
					'entry_delete_draft_only',
					'Only a draft can be deleted. A posted entry is voided instead.',
				);
			const text = `${name} deleted the draft for ${entry.supplierName}, bill ${entry.billNumber}.`;
			await this.entries.remove(id, context);
			await this.register.release({ kind: 'purchaseEntry', id }, context);
			await this.support.record(
				{ actor, action: 'purchase.entry.delete', entityType: 'purchase_entry', entityId: id, text },
				context,
			);
		});
	}

	/** p08/g01: good + damaged + missing per line; the bill total must match first. */
	async checkGoods(id: string, body: PurchaseGoodsCheck, principal: AuthenticatedPrincipal | undefined) {
		const actor = actorOf(principal);
		const entry = await this.load(id);
		if (entry.status !== 'draft' && entry.status !== 'checked') {
			throw refuse('entry_already_posted', 'This entry is already posted or voided.');
		}
		await this.stale(entry, body.version);
		if (entry.lines.length === 0) throw refuse('entry_no_lines', 'Add the bill lines before checking the goods.');
		if (entry.totals.printedTotalINR === null) {
			throw refuse('printed_total_missing', 'Type the bill total as printed first.', 'printedTotalINR');
		}
		if (!entry.totals.matchesPrinted) {
			throw refuse(
				'total_mismatch',
				`The lines come to ${formatRupees(entry.totals.totalINR)}; the bill says ${formatRupees(entry.totals.printedTotalINR)} (${formatRupees(Math.abs(entry.totals.differenceINR))} apart).`,
				'printedTotalINR',
				{
					linesINR: entry.totals.totalINR,
					printedINR: entry.totals.printedTotalINR,
					apartINR: Math.abs(entry.totals.differenceINR),
				},
			);
		}
		const settings = await this.support.settings();
		await this.refuseStepRole(actor, 'check');
		const person = samePersonProblem({
			required: settings.stepRules.checkByDifferentPerson,
			actorId: actor,
			previousActorId: entry.createdBy,
			step: 'check',
		});
		if (person) throw refuseProblem(person);
		const problems = goodsCheckProblems(
			entry.lines.map((line) => ({ lineId: line.lineId, quantity: line.quantity, soldBy: line.soldBy })),
			body.lines,
		);
		if (problems.length) throw refuseAll(problems.map((problem) => problemIssue(problem)));

		const byLine = new Map(body.lines.map((row) => [row.lineId, row]));
		const lines = entry.lines.map((line) => {
			// goodsCheckProblems refused the check unless every line has its row, so the row always applies.
			const row = Object.assign({ ...line }, byLine.get(line.lineId));
			return {
				...line,
				accepted: row.accepted,
				damaged: row.damaged,
				missing: row.missing,
				damageReason: row.damaged > 0 ? row.damageReason : null,
				damageNote: row.damaged > 0 ? row.damageNote : null,
				damagePhotoAssetIds: row.damaged > 0 ? row.damagePhotoAssetIds : [],
			};
		});
		const now = new Date().toISOString();
		const units = (pick: (line: (typeof lines)[number]) => number) =>
			describeUnits(lines.map((line) => ({ units: pick(line), soldBy: line.soldBy })));
		const problemsText = lines
			.filter((line) => line.damaged > 0 || line.missing > 0)
			.map((line) =>
				[
					line.damaged > 0
						? `${formatQuantity(line.damaged, line.soldBy)} damaged (${line.sku}${line.damageNote ? `, "${line.damageNote}"` : ''}${line.damagePhotoAssetIds.length ? `, ${line.damagePhotoAssetIds.length} photo${line.damagePhotoAssetIds.length === 1 ? '' : 's'}` : ''})`
						: '',
					line.missing > 0 ? `${formatQuantity(line.missing, line.soldBy)} missing (${line.sku})` : '',
				]
					.filter(Boolean)
					.join(', '),
			)
			.join(', ');
		const saved = await this.saveVersioned(
			{ ...entry, lines, status: 'checked', checkedBy: actor, checkedAt: now, updatedAt: now, updatedBy: actor },
			entry.version,
			{
				actor,
				action: 'purchase.entry.goods_check',
				text: `${await this.support.nameOf(actor)} checked goods on the draft for ${entry.supplierName} ${entry.billNumber}: ${units((line) => line.accepted)} good${problemsText ? `, ${problemsText}` : ', none damaged, none missing'}.`,
			},
		);
		return entryView(saved, canSeeCost(principal));
	}

	/**
	 * p09: exactly what posting will change, before it does. `counted`: the person's answer for goods that came on the
	 * day of a stock count; null before they are asked.
	 */
	async postPreview(id: string, principal: AuthenticatedPrincipal | undefined, counted: boolean | null = null) {
		const entry = await this.load(id);
		const built = await this.builder.build(
			PurchaseEntryBuilder.writeOf(entry),
			entry,
			actorOf(principal),
			principal,
		);
		const accepted = entry.lines.flatMap((line) => (line.accepted ? [{ line, units: line.accepted }] : []));
		const cost = accepted.reduce(
			(sum, { line, units }) => sum + Math.round(perStockUnit(built.math, line.lineId) * units * 100),
			0,
		);
		return {
			numberPreview: await this.numbers.preview('purchaseEntry', { date: this.support.today() }),
			intoStock: describeUnits(entry.lines.map((line) => ({ units: line.accepted ?? 0, soldBy: line.soldBy }))),
			skus: new Set(accepted.map(({ line }) => line.variantId)).size,
			damaged: describeUnits(entry.lines.map((line) => ({ units: line.damaged, soldBy: line.soldBy }))),
			missing: describeUnits(entry.lines.map((line) => ({ units: line.missing, soldBy: line.soldBy }))),
			hasDamaged: entry.lines.some((line) => line.damaged > 0),
			hasMissing: entry.lines.some((line) => line.missing > 0),
			costIntoStockINR: canSeeCost(principal) ? cost / 100 : null,
			itcClaimable: entry.itcClaimable,
			dueOn: entry.dueOn,
			paymentTermsDays: Math.max(
				0,
				Math.round((Date.parse(entry.dueOn) - Date.parse(entry.billDate)) / 86_400_000),
			),
			warnings: canSeeCost(principal) ? built.entry.warnings : built.entry.warnings.map(redactWarning),
			totalINR: entry.totals.totalINR,
			counts:
				(await this.late?.met(
					{
						items: receivedItems(entry.lines.map((line) => ({ ...line, layer: null }))),
						receivedOn: entry.goodsReceivedOn,
						locationId: entry.locationId,
					},
					counted,
					canSeeCost(principal),
				)) ?? [],
		};
	}

	/** Damaged pieces go back to the supplier, missing ones become a claim (p08): both as drafts. */
	private goodsCheckDrafts(
		entry: PurchaseEntry,
		math: EntryMathResult,
		number: string,
		actor: string | null,
	): PurchaseReturn[] {
		const now = new Date().toISOString();
		const draft = (
			kind: 'return_goods' | 'short_supply',
			reason: PurchaseReturn['reason'],
			picks: Array<{ line: PurchaseEntry['lines'][number]; quantity: number }>,
		): PurchaseReturn => {
			const totals = computeReturnTotals(
				entry.taxType,
				picks.map(({ line, quantity }) => ({
					quantity,
					unitCostPerStockUnitINR: perStockUnit(math, line.lineId),
					gstRatePct: line.gstRatePct,
				})),
			);
			return {
				id: `pr_${randomUUID()}`,
				number: null,
				kind,
				status: 'draft',
				origin: 'goods_check',
				purchaseEntryId: entry.id,
				purchaseEntryNumber: number,
				supplierId: entry.supplierId,
				supplierName: entry.supplierName,
				// §1: the pieces kept out at the goods check are where the entry was received.
				locationId: entry.locationId,
				taxType: entry.taxType,
				reason,
				noteToSupplier:
					picks
						.map(({ line }) => line.damageNote)
						.filter(Boolean)
						.join('; ') || null,
				photoAssetIds: picks.flatMap(({ line }) => line.damagePhotoAssetIds),
				lines: picks.map(({ line, quantity }, index) => ({
					// computeReturnTotals gives one row per pick, in order.
					...Object.assign({ taxableINR: 0, taxINR: 0, totalINR: 0 }, totals.lines[index]),
					lineId: `prl_${randomUUID()}`,
					entryLineId: line.lineId,
					productId: line.productId,
					variantId: line.variantId,
					sku: line.sku,
					title: line.title,
					optionsLabel: line.optionsLabel,
					soldBy: line.soldBy,
					imageUrl: line.imageUrl,
					quantity,
					unitCostINR: perStockUnit(math, line.lineId),
					gstRatePct: line.gstRatePct,
				})),
				taxableINR: totals.taxableINR,
				cgstINR: totals.cgstINR,
				sgstINR: totals.sgstINR,
				igstINR: totals.igstINR,
				totalINR: totals.totalINR,
				challanNumber: null,
				courier: null,
				docket: null,
				sentAt: null,
				sentBy: null,
				settlements: [],
				settledINR: 0,
				settledAt: null,
				settledBy: null,
				holdId: null,
				createdBy: actor,
				createdAt: now,
				updatedAt: now,
				updatedBy: actor,
				version: 1,
			};
		};
		const drafts: PurchaseReturn[] = [];
		const damaged = entry.lines.filter((line) => line.damaged > 0);
		// One draft per reason the goods check gave, so the debit note says why.
		for (const reason of ['damaged_on_arrival', 'wrong_item', 'other'] as const) {
			const picks = damaged
				.filter((line) => (line.damageReason ?? 'other') === reason)
				.map((line) => ({ line, quantity: line.damaged }));
			if (picks.length) drafts.push(draft('return_goods', reason, picks));
		}
		const missingLines = entry.lines
			.filter((line) => line.missing > 0)
			.map((line) => ({ line, quantity: line.missing }));
		if (missingLines.length) drafts.push(draft('short_supply', 'short_supplied', missingLines));
		return drafts;
	}

	/**
	 * p09/x03: posts the checked entry. Idempotent per request key: pressing again after a dropped
	 * line returns the posted entry instead of posting twice.
	 */
	async post(id: string, body: PurchasePost, principal: AuthenticatedPrincipal | undefined) {
		const actor = actorOf(principal);
		const entry = await this.load(id);
		const claimedKey = (entry as PurchaseEntry & { postRequestKey?: string | null }).postRequestKey ?? null;
		if (entry.status === 'posted' && claimedKey === body.requestKey) return entryView(entry, canSeeCost(principal));
		if (entry.status !== 'checked') {
			throw entry.status === 'draft'
				? refuse('post_needs_check', 'Check the goods before posting.')
				: refuse('entry_already_posted', 'This entry is already posted or voided.');
		}
		await this.stale(entry, body.version);
		const built = await this.builder.build(PurchaseEntryBuilder.writeOf(entry), entry, actor, principal);
		const settings = built.settings;
		await this.refuseStepRole(actor, 'post');
		const person = samePersonProblem({
			required: settings.stepRules.postByDifferentPerson,
			actorId: actor,
			previousActorId: entry.checkedBy,
			step: 'post',
		});
		if (person) throw refuseProblem(person);
		await checkDay(this.dates, 'purchase.billDate', entry.billDate, principal);
		const stamp = await checkDay(this.dates, 'purchase.goodsReceivedOn', entry.goodsReceivedOn, principal);
		// Warnings never block, but posting needs whoever posts to have seen every current one.
		const accepted = new Set(body.acceptWarningCodes);
		const unseen = built.entry.warnings.filter((warning) => !accepted.has(warningKey(warning)));
		if (unseen.length) {
			throw refuseAll(
				unseen.map((warning) =>
					refusalIssue(
						'warnings_changed',
						canSeeCost(principal) ? warning.detail : redactWarning(warning).detail,
						warning.lineId,
					),
				),
			);
		}
		// The rebuilt lines carry today's prices and warnings and keep the goods check (nothing changed).
		const lines = built.entry.lines.flatMap((line) =>
			line.accepted === null ? [] : [{ ...line, accepted: line.accepted }],
		);
		if (lines.length !== built.entry.lines.length)
			throw refuse('goods_check_missing_line', 'Every line must be counted.');
		// Brief 26 B12: a bill whose HSN or GST rate differs from our product's posts once each such line has a reason.
		const unexplained = linesNeedingReason(lines);
		if (unexplained.length)
			throw refuse(
				'differs_needs_reason',
				'Give the reason on each line whose HSN or rate differs from our product.',
			);

		// One row per product on the entry. The back-in-stock badge of one that was sold out starts (14-day rule).
		const arriving: Arriving[] = [];
		for (const [productId, units] of acceptedByProduct(lines))
			arriving.push({ productId, units, back: await this.mayComeBack(productId) });

		const today = this.support.today();
		const now = new Date().toISOString();
		const receivedAt =
			entry.goodsReceivedOn === today ? now : new Date(`${entry.goodsReceivedOn}T12:00:00+05:30`).toISOString();

		// Read before the transaction (the years are rule data): the keys the posted entry holds in the bill register.
		const billKeys = await this.billKeys(entry);
		await this.register.refuseIfSeen(billKeys, { kind: 'purchaseEntry', id: entry.id });
		const posted = await this.support
			.inTransaction(async (context) => {
				if ((await this.entries.claimRequestKey(body.requestKey, entry.id, context)) === 'seen') {
					throw refuse('post_in_progress', 'This entry is being posted already. Reload in a moment.');
				}
				// Our own PE number, in the year of the day the entry is posted (the supplier's bill keeps its own).
				const number = await this.numbers.issue(
					'purchaseEntry',
					{ date: today, holder: { kind: 'purchaseEntry', id: entry.id }, by: actorOf(principal) },
					context,
				);
				const postedLines: Array<(typeof lines)[number]> = [];
				for (const line of lines) {
					const units = line.accepted;
					let costLayerId: string | null = null;
					if (units > 0) {
						costLayerId = `lay_${randomUUID()}`;
						await this.layers.createLayer(
							{
								id: costLayerId,
								variantId: line.variantId,
								purchaseInvoiceId: entry.id,
								sourceType: 'purchase_invoice',
								sourceLineId: line.lineId,
								sourceNumber: number,
								unitCostINR: perStockUnit(built.math, line.lineId),
								quantityReceived: units,
								quantityRemaining: units,
								receivedAt,
								// §1: the pieces and their cost sit where the goods came in.
								locationId: built.entry.locationId,
								// Audit R-04: the rate the input tax was claimed at, so a loss takes back exactly that.
								inputTaxRatePct: built.entry.itcClaimable ? line.gstRatePct : 0,
							},
							context,
							// Audit V-11: the books take the goods in on the day they were received, so stock value does too.
							entry.goodsReceivedOn,
						);
						await this.movement.move(
							{
								variantId: line.variantId,
								productId: line.productId,
								quantityDelta: units,
								heldDelta: 0,
								source: 'purchase_invoice',
								reasonCode: null,
								note: null,
								referenceType: 'purchase_entry',
								referenceId: entry.id,
								referenceNumber: number,
								actorUserId: actor,
								approverUserId: null,
								at: now,
								on: entry.goodsReceivedOn,
								locationId: built.entry.locationId,
							},
							context,
						);
					}
					if (line.supplierItemCode)
						await this.itemCodes.remember(entry.supplierId, line.supplierItemCode, line.variantId, context);
					// B12: the supplier's own wording is remembered too, so their next bill fills in by itself.
					if (line.descriptionOnBill)
						await this.itemCodes.remember(
							entry.supplierId,
							supplierItemName(line.descriptionOnBill),
							line.variantId,
							context,
						);
					postedLines.push({ ...line, costLayerId });
				}

				if (built.order) {
					// A-51: the order is read again in this transaction. One cancelled or closed short since the draft was
					// made waits for no goods, so the entry is not posted against it (nothing read before is trusted here).
					const order = await this.orders.findById(built.order.id, context);
					if (!order || (order.status !== 'sent' && order.status !== 'part_received')) {
						throw refuse(
							'order_not_open',
							`${built.order.number} is not waiting for goods: it was cancelled or closed short. Take it off this entry, then post.`,
							'purchaseOrderId',
							{ number: built.order.number },
						);
					}
					const arrived = new Map<string, number>();
					for (const line of postedLines) {
						if (line.purchaseOrderLineId)
							arrived.set(
								line.purchaseOrderLineId,
								(arrived.get(line.purchaseOrderLineId) ?? 0) + line.quantity,
							);
					}
					const orderLines = order.lines.map((line) => {
						const quantity = arrived.get(line.lineId) ?? 0;
						return quantity
							? {
									...line,
									receivedQuantity: line.receivedQuantity + quantity,
									receivedOn: [...(line.receivedOn ?? []), { entryId: entry.id, number, quantity }],
								}
							: line;
					});
					const status = purchaseOrderStatusOf({ current: order.status, lines: orderLines });
					await this.orders.save(
						{
							...order,
							lines: orderLines,
							status,
							linkedEntryIds: [...new Set([...order.linkedEntryIds, entry.id])],
							late: false,
							updatedAt: now,
							updatedBy: actor,
						},
						order.version,
						context,
					);
				}

				// Counted in the step that brings the units in, so the count and the stock are never one without the other.
				for (const { productId, units } of arriving) await this.products.addReceived(productId, units, context);

				const drafts = this.goodsCheckDrafts({ ...built.entry, lines: postedLines }, built.math, number, actor);
				for (const draft of drafts) await this.returns.save(draft, null, context);

				// Goods that came before a stock count that has been posted: what it found over is these pieces, so they
				// are counted once; what it didn't see goes on the list to count again.
				const acting = {
					actor,
					at: now,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				};
				const settled = await this.late?.take(
					{
						items: receivedItems(
							postedLines.map(({ costLayerId, ...line }) => ({
								...line,
								layer: costLayerId
									? { layerId: costLayerId, unitCostINR: perStockUnit(built.math, line.lineId) }
									: null,
							})),
						),
						receivedOn: entry.goodsReceivedOn,
						locationId: built.entry.locationId,
					},
					{ id: entry.id, number },
					body.counted ?? null,
					acting,
					context,
				);
				const { taken, again, said } = settled ?? { taken: [], again: [], said: '' };

				// C-04: the supplier as the entry is posted, read in this transaction. Copied value: kept as issued on
				// purpose; the goods receipt prints it from now on, whatever the supplier record says later.
				const supplier = await this.suppliers.findById(entry.supplierId, context);
				const next: PurchaseEntry = {
					...built.entry,
					supplierOnPaper: supplier ? supplierOnPaper(supplier, 'atIssue') : null,
					lines: postedLines,
					status: 'posted',
					number,
					paymentStatus: 'unpaid',
					paidINR: 0,
					creditedINR: 0,
					acceptedWarnings: built.entry.warnings,
					checkedBy: entry.checkedBy,
					checkedAt: entry.checkedAt,
					postedBy: actor,
					postedAt: now,
					returnDraftIds: drafts.map((draft) => draft.id),
					...(taken.length ? { againstCounts: taken.map(({ row }) => row) } : {}),
					...(again.length ? { countAgain: again } : {}),
					updatedAt: now,
					updatedBy: actor,
				};
				const version = await this.entries.save(next, entry.version, context);
				// The bill register names the entry by its PE number from now (same transaction as the number).
				await this.register.hold(this.holderOf(next), billKeys, context);
				// Stock and input tax against the supplier, in this same transaction (Postings and Convert brief P1).
				// The late-document rule: a lock holder posts into a month closed for staff; a shut month is booked on the
				// first open day the poster accepted, the entry and its stock keeping their true dates.
				const booked = await this.books.purchaseEntryPosted(next, context, actor, {
					mayPostWhenClosed: acting.mayPostWhenClosed,
					bookOn: body.bookOn,
					stamp,
				});
				await this.late?.post(taken, { id: entry.id, number }, acting, context);
				await this.cameBack(arriving, now, context);

				const intoStock = describeUnits(
					postedLines.map((line) => ({ units: line.accepted, soldBy: line.soldBy })),
				);
				const skus = new Set(postedLines.filter((line) => line.accepted > 0).map((line) => line.variantId))
					.size;
				const accepted = next.acceptedWarnings;
				const tax =
					entry.taxType === 'inter_state'
						? `IGST ${formatRupees(next.totals.igstINR)}`
						: entry.taxType === 'intra_state'
							? `CGST ${formatRupees(next.totals.cgstINR)}, SGST ${formatRupees(next.totals.sgstINR)}`
							: 'no GST (no input credit)';
				await this.support.record(
					{
						actor,
						action: 'purchase.entry.post',
						entityType: 'purchase_entry',
						entityId: entry.id,
						text: `${await this.support.nameOf(actor)} posted ${number} from ${entry.supplierName} (bill ${entry.billNumber}): ${intoStock} across ${skus} SKU${skus === 1 ? '' : 's'}, cost ${formatRupees(next.totals.costIntoStockINR ?? 0)}, ${tax}.${accepted.length ? ` Accepted ${accepted.length} warning${accepted.length === 1 ? '' : 's'}: ${accepted.map((warning) => `${warning.lineId ? `${postedLines.find((line) => line.lineId === warning.lineId)?.sku ?? ''} ` : ''}${warning.detail}`).join('; ')}` : ''}${drafts.length ? ` Made ${drafts.length} return draft${drafts.length === 1 ? '' : 's'} for the supplier.` : ''}${said}`,
						// The day keyed stands in its entry's own line; here only while the books take none.
						facts: stamped({ number, units: intoStock, skus }, booked ? null : stamp),
					},
					context,
				);
				return { ...next, version };
			})
			.catch(async (error: unknown) => {
				// The bill taken by another document between the check above and the write: the same refusal in words.
				await this.register.explain(error, { kind: 'purchaseEntry', id: entry.id });
				if (error instanceof StockMovementRefusedError) {
					throw refuse('stock_moved_meanwhile', 'Stock changed while posting. Reload and post again.');
				}
				if (isDuplicateKey(error))
					throw refuse('post_in_progress', 'This entry is being posted already. Reload in a moment.');
				throw error;
			});

		return entryView(posted, canSeeCost(principal));
	}

	/**
	 * Back-in-stock dates and the request to read the products for the search again, in the step that brings the goods in.
	 * A date is judged as `BackInStockMovement` judges it: goods at a place whose stock stays off the website start none.
	 * `at` is the moment the entry's own moves are made, so a date one of them started is the same.
	 */
	private async cameBack(arriving: readonly Arriving[], at: string, context: TransactionContext): Promise<void> {
		for (const { productId, back } of arriving)
			if (back && (await this.onTheShop(this.variants?.listInStep(productId, context))) > 0)
				await this.products.change(back, { ...back, backInStockAt: at }, { context });
		await this.searchOutbox?.request(
			arriving.map((row) => row.productId),
			new Date(),
		);
	}

	/**
	 * p12: void only while every piece is still on the shelf the entry received it at, untouched, and nothing is paid or
	 * sent back. Pieces transferred away and back are there again; pieces at another location come back first, since the
	 * void takes the entry's value off the place that received it.
	 */
	async void(id: string, body: PurchaseVoid, actor: string | null) {
		const entry = await this.load(id);
		if (entry.status !== 'posted')
			throw refuse('void_posted_only', 'Only a posted entry can be voided; a draft is deleted.');
		const setOff = setOffStanding(entry.businessSetOffs);
		if (setOff)
			throw refuse(
				'void_set_off',
				`Set-off ${setOff} settles part of this entry. Undo the set-off on the business’s page first.`,
				null,
				{ number: setOff },
			);
		const withCounts: EntryAgainstCount[] | Promise<EntryAgainstCount[]> = this.late?.standing(entry) ?? [];
		const [ownLayers, returns, payments, home, tookOff] = await Promise.all([
			this.stock.layersForEntry(id),
			this.returns.forEntry(id),
			this.payments.forEntry(id),
			this.places?.defaultId() ?? null,
			withCounts,
		]);
		// Pieces of a stock count sold before this bill came stand off its layers; the void puts them back on the count's.
		const swapped = new Map<string, number>();
		for (const { layerId, units } of tookOff.flatMap((row) => row.swapped))
			swapped.set(layerId, (swapped.get(layerId) ?? 0) + units);
		const layerRows = ownLayers.map((layer) => ({
			...layer,
			quantityRemaining: layer.quantityRemaining + (swapped.get(layer.id) ?? 0),
		}));
		if (returns.some((doc) => doc.writeOff))
			throw refuse(
				'void_return_written_off',
				'Pieces of this entry the supplier would not take back are written off. Undo that on the return first.',
			);
		const goneBack = new Map<string, number>();
		for (const doc of returns) {
			// B7-ED5: a cancelled return's pieces are back, so they count as never gone.
			if (doc.status === 'draft' || doc.status === 'cancelled') continue;
			if (doc.kind !== 'return_goods' || doc.origin === 'goods_check') continue;
			for (const line of doc.lines)
				goneBack.set(line.entryLineId, (goneBack.get(line.entryLineId) ?? 0) + line.quantity);
		}
		const lineBy = new Map(entry.lines.map((line) => [line.lineId, line]));
		const verdict = voidBlockers({
			status: entry.status,
			layers: layerRows
				.filter((layer) => layer.sourceType === 'purchase_invoice')
				.map((layer) => {
					const lineId = layer.entryLineId ?? '';
					const returned = goneBack.get(lineId) ?? 0;
					// An early layer that names no line stands for itself.
					const left = lineId
						? entryPiecesLeft(layerRows, lineId, { here: layer.locationId ?? home, home })
						: { here: layer.quantityRemaining, elsewhere: 0 };
					const line = lineBy.get(lineId) ?? { sku: layer.variantId, soldBy: 'piece' as const };
					return {
						sku: line.sku,
						soldBy: line.soldBy,
						received: layer.quantityReceived,
						remaining: left.here,
						returned,
						elsewhere: left.elsewhere,
						sold: Math.max(0, layer.quantityReceived - left.here - left.elsewhere - returned),
						documents: [],
					};
				}),
			reservedBySku: {},
			activePayments: payments.filter((payment) => !payment.reversedAt).length,
			sentReturns: returns.filter((doc) => doc.status !== 'draft' && doc.status !== 'cancelled').length,
		});
		// A reason means blocked (voidBlockers gives none only when the entry can be voided).
		if (verdict.reason) {
			if (verdict.reason === 'stock_moved' && verdict.lines.length) {
				throw refuseAll(
					verdict.lines.map(({ sku, soldBy, ...units }) => {
						const parts = [
							['sold', units.soldUnits],
							['in a paid checkout', units.reservedUnits],
							['returned', units.returnedUnits],
							['at another location', units.elsewhereUnits],
						] as const;
						return refusalIssue(
							'void_stock_moved',
							parts
								.filter(([, count]) => count > 0)
								.map(([label, count]) => `${label} ${formatQuantity(count, soldBy)}`)
								.join(', '),
							sku,
							{
								soldBy,
								soldQty: units.soldUnits,
								reservedQty: units.reservedUnits,
								returnedQty: units.returnedUnits,
								elsewhereQty: units.elsewhereUnits,
							},
						);
					}),
				);
			}
			const reasons: Record<NonNullable<typeof verdict.reason>, string> = {
				stock_moved: 'Some of its pieces have left stock, so taking them back out would leave the shop short.',
				returns: 'A return from it has been sent to the supplier.',
				payments: 'Payments are recorded against it: reverse them first.',
				wrong_status: 'Only a posted entry can be voided.',
			};
			throw refuse(`void_${verdict.reason}`, reasons[verdict.reason]);
		}

		const now = new Date().toISOString();
		return this.support
			.inTransaction(async (context) => {
				await this.late?.giveBack(tookOff, entry, { actor, at: now }, context);
				for (const layer of layerRows) {
					if (layer.quantityRemaining <= 0) continue;
					const line = lineBy.get(layer.entryLineId ?? '');
					await this.movement.consumeLayer(layer.id, layer.quantityRemaining, context);
					await this.movement.move(
						{
							variantId: layer.variantId,
							productId: line?.productId ?? '',
							quantityDelta: -layer.quantityRemaining,
							heldDelta: 0,
							source: 'purchase_invoice',
							reasonCode: null,
							note: `Void: ${body.reason}`,
							referenceType: 'purchase_entry',
							referenceId: entry.id,
							referenceNumber: entry.number,
							actorUserId: actor,
							approverUserId: null,
							at: now,
							// §1: the pieces leave where they sit (where the entry received them), and are free there.
							locationId: layer.locationId ?? entry.locationId,
							guardLocation: true,
						},
						context,
					);
				}
				if (entry.purchaseOrderId) {
					const order = await this.orders.findById(entry.purchaseOrderId, context);
					if (order) {
						const took = new Map<string, number>();
						for (const line of entry.lines) {
							if (line.purchaseOrderLineId)
								took.set(
									line.purchaseOrderLineId,
									(took.get(line.purchaseOrderLineId) ?? 0) + line.quantity,
								);
						}
						const orderLines = order.lines.map((line) => ({
							...line,
							receivedQuantity: Math.max(0, line.receivedQuantity - (took.get(line.lineId) ?? 0)),
							receivedOn: (line.receivedOn ?? []).filter((row) => row.entryId !== entry.id),
						}));
						const reopened =
							order.status === 'received' || order.status === 'part_received' ? 'sent' : order.status;
						await this.orders.save(
							{
								...order,
								lines: orderLines,
								status: purchaseOrderStatusOf({ current: reopened, lines: orderLines }),
								linkedEntryIds: order.linkedEntryIds.filter((entryId) => entryId !== entry.id),
								updatedAt: now,
								updatedBy: actor,
							},
							order.version,
							context,
						);
					}
				}
				const next: PurchaseEntry = {
					...entry,
					status: 'void',
					voidedBy: actor,
					voidedAt: now,
					voidReason: body.reason,
					// What a stock count has back is no longer this bill's; a count reversed meanwhile had nothing to take back.
					...(entry.againstCounts
						? { againstCounts: entry.againstCounts.filter((row) => !tookOff.includes(row)) }
						: {}),
					updatedAt: now,
					updatedBy: actor,
				};
				const version = await this.entries.save(next, entry.version, context);
				// The goods check's return drafts go with it: nothing was sent.
				for (const doc of returns.filter((row) => row.status === 'draft'))
					await this.returns.remove(doc.id, context);
				// A voided entry frees its bill in the register, in the void's own transaction: the bill can be entered again.
				await this.register.release({ kind: 'purchaseEntry', id: entry.id }, context);
				await this.books.purchaseEntryVoided(next, context, actor);
				// The bill entered again counts them anew: without this, one piece would pass for the second it ever received.
				for (const [productId, units] of acceptedByProduct(entry.lines))
					await this.products.addReceived(productId, -units, context);
				const skus = new Set(layerRows.map((layer) => layer.variantId)).size;
				const units = describeUnits(
					layerRows.map((layer) => ({
						units: layer.quantityRemaining,
						soldBy: lineBy.get(layer.entryLineId ?? '')?.soldBy ?? 'piece',
					})),
				);
				await this.support.record(
					{
						actor,
						action: 'purchase.entry.void',
						entityType: 'purchase_entry',
						entityId: entry.id,
						text: `${await this.support.nameOf(actor)} voided ${entry.number ?? 'the entry'} (${entry.supplierName}, ${entry.billNumber}): stock −${units} across ${skus} SKU${skus === 1 ? '' : 's'}. Reason: "${body.reason}"`,
					},
					context,
				);
				await this.searchOutbox?.request([...new Set(entry.lines.map((line) => line.productId))], new Date());
				return { ...next, version };
			})
			.catch(async (error: unknown) => {
				if (error instanceof StockMovementRefusedError) {
					const line = entry.lines.find((row) => row.variantId === error.variantId);
					const short = await this.places?.shortHere(error, line);
					throw (
						short ??
						refuse(
							'void_held',
							'Some of these pieces are held or have moved since. Release them first, then void.',
						)
					);
				}
				throw error;
			});
	}

	/* ------------------------------------------------------------------ payments (p11) */

	async paymentsFor(id: string): Promise<SupplierPayment[]> {
		await this.load(id);
		return this.payments.forEntry(id);
	}

	/**
	 * Records a payment of a posted entry. `withPayment` is work the caller needs done in the payment's own
	 * transaction, given the payment as saved and the entry it pays: the payment's paper is issued there (numbering
	 * review, 23 Dec 2026: the payment and its paper were two steps, so a paper that failed left a payment with none).
	 * If it fails, the payment is not saved either. `how.mayPostWhenClosed` is the person's right, read from the session,
	 * to post into a month closed for staff; `write.bookOn` the first open day they accepted when the payment's month is
	 * shut (the late-document rule: the payment keeps its own day, only its entry in the books moves).
	 */
	async recordPayment(
		id: string,
		write: SupplierPaymentWrite,
		actor: string | null,
		withPayment?: (payment: SupplierPayment, entry: PurchaseEntry, context: TransactionContext) => Promise<void>,
		how: {
			mayPostWhenClosed?: boolean;
			/** Who pays: a cash box is paid from only by someone who works at its location. */
			principal?: AuthenticatedPrincipal | undefined;
		} = {},
	): Promise<PurchaseEntry> {
		const entry = await this.load(id);
		if (entry.status !== 'posted') throw refuse('pay_posted_only', 'Payments are recorded against a posted entry.');
		const left = entryOutstanding(entry);
		// Brief 26 B2: TDS deducted settles the bill with what is paid.
		const tds = write.tds ? await this.tdsFor(write.tds, entry.supplierId, write.paidOn) : null;
		const tdsINR = tds?.amountINR ?? 0;
		if (write.amountINR + tdsINR > left + 0.005) {
			throw refuse(
				'overpayment',
				`Only ${formatRupees(Math.max(0, left))} is left to pay on this bill.`,
				'amountINR',
				{ leftINR: Math.max(0, left) },
			);
		}
		const stamp = await checkDay(this.dates, 'purchasePayment.paidOn', write.paidOn, how.principal);
		const settings = await this.support.settings();
		await this.refuseStepRole(actor, 'payment');
		const person = samePersonProblem({
			required: settings.stepRules.paymentByDifferentPerson,
			actorId: actor,
			previousActorId: entry.postedBy,
			step: 'payment',
		});
		if (person) throw refuseProblem(person);
		const cashFrom = write.mode === 'cash' ? await this.cash.leaves(write.paidFromLedgerId, how.principal) : null;
		const paidFromLedgerId = cashFrom
			? 'id' in cashFrom
				? cashFrom.id
				: null
			: await this.books.supplierBank(write.paidFromLedgerId);
		const now = new Date().toISOString();
		const recorded: SupplierPayment = {
			id: `pay_${randomUUID()}`,
			supplierId: entry.supplierId,
			purchaseEntryId: entry.id,
			amountINR: write.amountINR,
			paidOn: write.paidOn,
			mode: write.mode,
			reference: write.reference,
			proofAssetId: write.proofAssetId,
			createdBy: actor,
			createdAt: now,
			reversedAt: null,
			reversedBy: null,
			reverseReason: null,
			tdsINR,
			...(paidFromLedgerId ? { paidFromLedgerId } : {}),
		};
		const pay = async (context: TransactionContext): Promise<PurchaseEntry> => {
			// A-70: cash above the day's limit for one person goes on only with an exception, or as paid anyway.
			const cashOverLimit = cashFrom
				? await this.cash.answerFor(
						{
							day: write.paidOn,
							to: { supplierId: entry.supplierId, name: entry.supplierName },
							cashINR: write.amountINR,
							pick: write.cashOverLimit,
							by: actor,
							at: now,
						},
						context,
					)
				: null;
			const payment: SupplierPayment = cashOverLimit ? { ...recorded, cashOverLimit } : recorded;
			await this.payments.save(payment, context);
			// A posted entry always has its number.
			if (tds)
				await tds.keep(
					{ type: 'supplierPayment', id: payment.id, number: String(entry.number) },
					actor,
					context,
				);
			const booked = await this.books.supplierPaid(payment, entry, context, actor, {
				mayPostWhenClosed: !!how.mayPostWhenClosed,
				bookOn: write.bookOn ?? null,
				stamp,
			});
			const paidINR = roundMoney(entry.paidINR + write.amountINR + tdsINR);
			const next: PurchaseEntry = { ...entry, paidINR, updatedAt: now, updatedBy: actor };
			next.paymentStatus = entryPaymentStatus(next);
			const version = await this.entries.save(next, entry.version, context);
			const modes: Record<SupplierPayment['mode'], string> = {
				bank_transfer: 'bank transfer',
				upi: 'UPI',
				cheque: 'cheque',
				cash: 'cash',
			};
			await this.support.record(
				{
					actor,
					action: 'purchase.payment.record',
					entityType: 'purchase_entry',
					entityId: entry.id,
					text: `${await this.support.nameOf(actor)} recorded ${formatRupees(write.amountINR)} paid to ${entry.supplierName} for ${entry.number} by ${modes[write.mode]}${write.reference ? `, ref ${write.reference}` : ''}.`,
					facts: stamped(
						{ paymentId: payment.id, ...overLimitFacts(payment.cashOverLimit) },
						booked ? null : stamp,
					),
				},
				context,
			);
			await withPayment?.(payment, entry, context);
			return { ...next, version };
		};
		return this.support.guardStale(() => this.support.adding('supplierPayment', pay, () => ({ id: recorded.id })));
	}

	/** B2: the TDS on a payment, worked out now and kept in the payment's own transaction. */
	private async tdsFor(write: TdsOnPayment, supplierId: string, day: string) {
		if (!this.tds) throw refuse('tds_unavailable', 'TDS can’t be deducted here.');
		return this.tds.prepare(write, supplierId, day);
	}

	/**
	 * A payment reversed: its entry in the books turned round, its TDS taken back, the bill owed again, and the voucher
	 * issued with it cancelled, all in one transaction. The voucher's own page cancels it through here, so the two
	 * never part whichever page it starts from. Pressed twice, the second finds the bill changed or the payment reversed.
	 */
	async reversePayment(
		id: string,
		paymentId: string,
		reason: string,
		actor: string | null,
		/** What the caller saves with the reversal, in its transaction (the edit log's line of a voucher cancelled). */
		alongside?: (context: TransactionContext) => Promise<void>,
	): Promise<PurchaseEntry> {
		const entry = await this.load(id);
		const payment = await this.payments.findById(paymentId);
		if (!payment || payment.purchaseEntryId !== id) throw missing('Payment');
		if (payment.reversedAt) throw refuse('already_reversed', 'This payment is already reversed.');
		const now = new Date().toISOString();
		return this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				const reversed = { ...payment, reversedAt: now, reversedBy: actor, reverseReason: reason };
				await this.payments.save(reversed, context);
				const turned = await this.books.supplierPaymentReversed(reversed, context, actor);
				await this.tds?.reverse('supplierPayment', payment.id, { at: now, by: actor, reason }, context);
				await this.cancelPaperOf(reversed, turned?.id ?? null, context);
				const paidINR = Math.max(0, roundMoney(entry.paidINR - payment.amountINR - payment.tdsINR));
				const next: PurchaseEntry = { ...entry, paidINR, updatedAt: now, updatedBy: actor };
				next.paymentStatus = entryPaymentStatus(next);
				const version = await this.entries.save(next, entry.version, context);
				await this.support.record(
					{
						actor,
						action: 'purchase.payment.reverse',
						entityType: 'purchase_entry',
						entityId: entry.id,
						text: `${await this.support.nameOf(actor)} reversed the ${formatRupees(payment.amountINR)} payment of ${payment.paidOn} on ${entry.number}: "${reason}"`,
					},
					context,
				);
				await alongside?.(context);
				return { ...next, version };
			}),
		);
	}

	/** The voucher issued with a payment, cancelled as the payment is reversed; a payment recorded without one has none. */
	private async cancelPaperOf(
		payment: SupplierPayment,
		reversalVoucherId: string | null,
		context: TransactionContext,
	): Promise<void> {
		if (!this.paymentVouchers)
			throw refuse('payment_vouchers_unavailable', 'The payment’s voucher cannot be cancelled here.');
		const paper = (await this.paymentVouchers.forDocument('purchaseEntry', payment.purchaseEntryId)).find(
			(voucher) => voucher.supplierPaymentId === payment.id && voucher.status !== 'cancelled',
		);
		if (!paper) return;
		await this.paymentVouchers.cancel(
			{
				...paper,
				status: 'cancelled',
				cancelledAt: payment.reversedAt,
				cancelledBy: payment.reversedBy,
				cancelReason: payment.reverseReason,
				reversalVoucherId,
			},
			context,
		);
	}

	/* ------------------------------------------------------------------ list and activity */

	/**
	 * Brief 26 B12: the CA's list: posted lines whose HSN or GST rate differs from our product's, with the reason, and
	 * garments billed in the band where either rate is arguable (B8.11).
	 */
	async differences(query: PurchaseDifferenceQuery): Promise<PurchaseDifference[]> {
		const billed = 'purchaseDifference.billedOn' as const;
		await this.dates?.checkRange({ from: billed, to: billed }, query, {
			person: null,
			paths: { from: 'from', to: 'to' },
		});
		const posted = await this.entries.postedBetween(query.from, query.to);
		return posted.flatMap((entry) =>
			entry.lines
				.filter(
					(line) =>
						(!!line.hsnOnBill && !!line.productHsn && line.hsnOnBill !== line.productHsn) ||
						(typeof line.productRatePct === 'number' &&
							line.gstRatePct > 0 &&
							line.gstRatePct !== line.productRatePct) ||
						// B8.11: a garment in the band where either rate is arguable, accepted as billed, noted for the CA.
						line.differReason === EITHER_RATE_NOTE,
				)
				.map((line) => ({
					entryId: entry.id,
					entryNumber: String(entry.number),
					supplierName: entry.supplierName,
					billNumber: entry.billNumber,
					billDate: entry.billDate,
					lineId: line.lineId,
					title: line.title,
					descriptionOnBill: line.descriptionOnBill ?? null,
					hsnOnBill: line.hsnOnBill,
					rateOnBill: line.gstRatePct,
					productHsn: line.productHsn,
					productRatePct: line.productRatePct ?? null,
					differReason: line.differReason ?? null,
				})),
		);
	}

	/**
	 * `reach`: the locations the reader works for, null for every location (V-19). The list and its tiles keep the
	 * entries received at those locations, and those with no location. What we owe suppliers, and what of it falls due in
	 * 7 days, counts every bill of theirs (expense bills and self-invoices too), as the suppliers list does.
	 */
	async list(
		query: PurchaseEntryListQuery,
		reach: readonly string[] | null = null,
	): Promise<PurchaseEntryListResponse> {
		const today = this.support.today();
		const monthStart = `${today.slice(0, 7)}-01`;
		const reached = (entry: PurchaseEntry) => !reach || !entry.locationId || reach.includes(entry.locationId);
		const [page, open, monthly, everything] = await Promise.all([
			this.entries.list({ ...query, today, reach }),
			this.dues.open(reach),
			this.entries.postedBetween(monthStart, today).then((rows) => rows.filter(reached)),
			// The tiles count the whole book in reach, whatever the list is filtered to.
			this.entries.list({ filter: 'all', page: 1, pageSize: 1, today, reach }),
		]);
		const owed = open.papers.filter((paper) => paper.leftINR > 0);
		const soon = owed
			.filter((paper) => paper.dueOn <= addDays(today, 7))
			.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
		const sum = (values: number[]) => Math.round(values.reduce((total, value) => total + value * 100, 0)) / 100;
		return {
			items: page.items.map((entry) => ({
				id: entry.id,
				number: entry.number,
				status: entry.status,
				paymentStatus: entry.paymentStatus,
				supplierId: entry.supplierId,
				supplierName: entry.supplierName,
				billNumber: entry.billNumber,
				billDate: entry.billDate,
				dueOn: entry.dueOn,
				paidINR: entry.paidINR,
				createdAt: entry.createdAt,
				pieces: entry.lines
					.filter((line) => line.soldBy === 'piece')
					.reduce((total, line) => total + line.quantity, 0),
				taxableINR: entry.totals.taxableINR,
				totalINR: entry.totals.totalINR,
				leftINR: entry.status === 'posted' ? Math.max(0, entryOutstanding(entry)) : 0,
			})),
			total: page.total,
			counts: page.counts,
			tiles: {
				boughtThisMonthINR: sum(monthly.map((entry) => entry.totals.totalINR)),
				postedThisMonth: monthly.length,
				piecesThisMonth: monthly.reduce((total, entry) => total + entry.totals.pieces, 0),
				// One who owes us back is not netted against what the others are owed.
				owedINR: sum([...open.bySupplier.values()].filter((left) => left > 0)),
				owedBills: owed.length,
				dueIn7DaysINR: sum(soon.map((paper) => paper.leftINR)),
				dueIn7DaysNext: soon[0] ? { supplierName: soon[0].supplierName, dueOn: soon[0].dueOn } : null,
				drafts: (everything.counts['draft'] ?? 0) + (everything.counts['checked'] ?? 0),
			},
		};
	}

	async activity(id: string) {
		const entry = await this.load(id);
		return this.support.activity('purchase_entry', [entry.id]);
	}
}
