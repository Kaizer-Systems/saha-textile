import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
	type InventorySettings,
	type PurchaseEntry,
	type PurchaseEntryLine,
	type PurchaseEntryWrite,
	type PurchaseOrder,
	type PurchaseWarning,
	type Supplier,
	BOOKS_PAISE_MAX,
	BOOKS_INR_MAX,
	purchaseWarningKey,
} from '@saha-textile/contracts';
import {
	type EntryMathLine,
	type EntryMathResult,
	type PurchaseEntryRepository,
	type PurchaseOrderRepository,
	type StockItemFacts,
	type StockReadRepository,
	type SupplierRepository,
	billRateFor,
	EITHER_RATE_NOTE,
	eitherRateArguable,
	booksClosedProblem,
	computePurchaseEntry,
	entryDateWarnings,
	entryDueOn,
	formatQuantity,
	formatRupees,
	purchaseTaxType,
	toPaise,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';

import {
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	STOCK_READ_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../infra/tokens';
import { hsnRates } from '../gst/gst-law-entries';
import { blockedReason } from './purchase-items.service';
import { PurchaseLocations } from './purchase-locations';
import { PurchasingSupport, missing, refuse, refuseProblem } from './purchasing-support';
import { SupplierBills } from './supplier-bills';

export interface BuiltEntry {
	entry: PurchaseEntry;
	math: EntryMathResult;
	facts: Map<string, StockItemFacts>;
	supplier: Supplier;
	order: PurchaseOrder | null;
	settings: InventorySettings;
}

/** A warning's identity: posting compares the ones shown with the ones accepted (one rule with the admin, F-09). */
export const warningKey = purchaseWarningKey;

/**
 * Turns what the form sends into a whole purchase entry: the supplier's tax, every line's GST,
 * freight share, cost into stock and margin, the bill total check and every warning (p02–p07).
 * Nothing here writes; the service decides what to save.
 */
@Injectable()
export class PurchaseEntryBuilder {
	constructor(
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
		@Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: PurchaseEntryRepository,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		private readonly support: PurchasingSupport,
		/** Received at (§1, 2026-12-07): where the goods came in, and the GST registration that receives them. */
		@Inject(PurchaseLocations) private readonly places: PurchaseLocations,
		/** MC-03: the supplier's same bill number in another financial year. */
		private readonly bills: SupplierBills,
		/** Owner lock 12 Dec 2026: our product's rate on the bill (B12) is RS-HSN-RATES' on the bill's date. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	/** `principal`: the person saving or posting it; Received at must be one of their locations. */
	async build(
		write: PurchaseEntryWrite,
		existing: PurchaseEntry | null,
		actor: string | null,
		principal: AuthenticatedPrincipal | null | undefined = null,
	): Promise<BuiltEntry> {
		const [supplier, settings] = await Promise.all([
			this.suppliers.findById(write.supplierId),
			this.support.settings(),
		]);
		if (!supplier) throw missing('Supplier');
		if (!supplier.active && existing?.supplierId !== supplier.id) {
			throw refuse(
				'supplier_inactive',
				`${supplier.legalName} is inactive. Make it active to enter new bills.`,
				'supplierId',
				{ supplier: supplier.legalName },
			);
		}
		const today = this.support.today();
		const closed = booksClosedProblem([write.billDate, write.goodsReceivedOn], settings.booksClosedUpTo);
		if (closed) throw refuseProblem(closed, 'billDate');
		if (write.goodsReceivedOn > today) {
			throw refuse('received_in_future', 'Goods cannot be received on a day still to come.', 'goodsReceivedOn');
		}

		const order = write.purchaseOrderId ? await this.orders.findById(write.purchaseOrderId) : null;
		if (write.purchaseOrderId && !order) throw missing('Purchase order');
		if (order) {
			if (order.supplierId !== supplier.id) {
				throw refuse(
					'order_other_supplier',
					`${order.number} is for ${order.supplierName}.`,
					'purchaseOrderId',
					{ number: order.number, supplier: order.supplierName },
				);
			}
			const keepsLink = existing?.purchaseOrderId === order.id;
			if (!keepsLink && order.status !== 'sent' && order.status !== 'part_received') {
				throw refuse('order_not_open', `${order.number} is not waiting for goods.`, 'purchaseOrderId', {
					number: order.number,
				});
			}
		}

		// §1 Received at: as chosen, else the order's Deliver to; one of the person's locations that hold stock.
		const placeId = write.locationId ?? order?.deliverToLocationId ?? null;
		if (!placeId) throw refuse('received_at_required', 'Pick where the goods came in.', 'locationId');
		const place = await this.places.place(placeId, principal, 'locationId');
		// The bill's GST follows the receiving location's own registration (Agartala: Tripura), else the company's: the
		// supplier's tax type against the shop GSTIN's State, which waits for that GSTIN rather than assuming one (MC-05).
		const ownState = await this.places.ownState(place);
		if (ownState === null) await this.support.requireHomeState();
		const taxType =
			ownState === null ? supplier.taxType : purchaseTaxType(supplier.kind, supplier.stateCode, ownState);

		const variantIds = [...new Set(write.lines.map((line) => line.variantId))];
		const [facts, last, rates] = await Promise.all([
			this.stock.items(variantIds),
			this.entries.lastPurchases(variantIds, existing?.id ?? null),
			hsnRates(this.templates),
		]);
		write.lines.forEach((line, index) => {
			const fact = facts.get(line.variantId);
			if (!fact)
				throw refuse('line_item_gone', `Line ${index + 1}: this item no longer exists.`, String(index), {
					line: index + 1,
				});
			const blocked = blockedReason(fact);
			if (blocked === 'bundle') {
				throw refuse(
					'item_is_bundle',
					`${fact.sku} is a bundle: bundles have no stock of their own; enter their contents.`,
					String(index),
					{ sku: fact.sku },
				);
			}
			if (blocked === 'discontinued') {
				throw refuse('item_discontinued', `${fact.sku} is discontinued and cannot take stock.`, String(index), {
					sku: fact.sku,
				});
			}
			if (!fact.tracked) {
				throw refuse(
					'untracked_item',
					`${fact.sku} does not keep stock, so it cannot be bought in.`,
					String(index),
					{ sku: fact.sku },
				);
			}
		});

		// Purchase order lines (po04b): a line names its order line, or matches one by item.
		const orderLines = new Map((order?.lines ?? []).map((line) => [line.lineId, line]));
		const previousLines = new Map((existing?.lines ?? []).map((line) => [line.lineId, line]));
		const prepared = write.lines.map((line, index) => {
			let orderLine = line.purchaseOrderLineId ? (orderLines.get(line.purchaseOrderLineId) ?? null) : null;
			if (line.purchaseOrderLineId && (!orderLine || orderLine.variantId !== line.variantId)) {
				throw refuse('order_line_mismatch', 'That line is not on the purchase order.', String(index));
			}
			if (!orderLine && order)
				orderLine = order.lines.find((candidate) => candidate.variantId === line.variantId) ?? null;
			const lineId = line.lineId && previousLines.has(line.lineId) ? line.lineId : `pel_${randomUUID()}`;
			return { write: line, lineId, orderLine };
		});

		// G2: a buyer under composition takes no input credit; the GST stays in the stock's cost. The GSTIN that
		// receives the goods decides (§1).
		const itcClaimable =
			supplier.kind === 'regular' && !(await this.places.underComposition(place, write.billDate));
		const math = computePurchaseEntry({
			taxType,
			pricesIncludeGst: write.pricesIncludeGst,
			freightINR: write.freightINR,
			freightGstRatePct: write.freightGstRatePct,
			roundOffINR: write.roundOffINR,
			printedTotalINR: write.printedTotalINR,
			itcClaimable,
			priceChangeWarnPct: settings.priceChangeWarnPct,
			marginFloorPct: settings.marginFloorPct,
			lines: prepared.map(({ write: line, lineId, orderLine }) => {
				const fact = facts.get(line.variantId) as StockItemFacts;
				return {
					lineId,
					soldBy: fact.soldBy,
					quantity: line.quantity,
					unitPriceINR: line.unitPriceINR,
					freeOnBill: line.freeOnBill,
					gstRatePct: taxType === 'none' ? 0 : line.gstRatePct,
					sellingPriceINR: fact.sellingPriceINR,
					lastPriceINR: last.get(line.variantId)?.unitPriceExGstINR ?? null,
					hsnOnBill: line.hsnOnBill,
					productHsn: fact.hsnCode,
					productRatePct: billRateFor(
						fact.hsnCode,
						line.unitPriceINR,
						write.pricesIncludeGst,
						line.gstRatePct,
						write.billDate,
						rates,
					),
					disabled: fact.productStatus === 'disabled',
					notOrdered: Boolean(order) && !orderLine,
				};
			}),
		});
		// B-06: a bill whose total the books cannot hold on one entry is refused at Save, never first at posting. Each
		// line's quantity and price are bounded by the write's own contract, so the total is exact when it is read.
		if (toPaise(math.totals.totalINR) > BOOKS_PAISE_MAX)
			throw refuse(
				'bill_too_large',
				`This bill comes to more than the books hold on one entry (${formatRupees(BOOKS_INR_MAX)}). Check its quantities and prices.`,
				'lines',
				{ limitINR: BOOKS_INR_MAX },
			);

		const warnings: PurchaseWarning[] = math.warnings.map((warning) => ({ ...warning }));
		// More received than ordered: allowed, and the extra reads as "not ordered" (edge cases list).
		const takenFromOrderLine = new Map<string, number>();
		for (const { write: line, lineId, orderLine } of prepared) {
			if (!orderLine) continue;
			const taken = (takenFromOrderLine.get(orderLine.lineId) ?? 0) + line.quantity;
			takenFromOrderLine.set(orderLine.lineId, taken);
			const stillToCome = Math.max(0, orderLine.quantity - orderLine.receivedQuantity);
			if (taken > stillToCome) {
				const fact = facts.get(line.variantId) as StockItemFacts;
				warnings.push({
					code: 'not_ordered',
					lineId,
					detail: `${formatQuantity(taken - stillToCome, fact.soldBy)} more than the order still expects.`,
					values: { extra: taken - stillToCome },
				});
			}
		}
		for (const warning of entryDateWarnings({
			billDate: write.billDate,
			goodsReceivedOn: write.goodsReceivedOn,
			today,
		})) {
			warnings.push({ code: warning.code, lineId: null, detail: warning.detail, values: {} });
		}
		const lookalike = await this.entries.findLookalike(
			supplier.id,
			write.billDate,
			math.totals.totalINR,
			existing?.id ?? null,
		);
		if (lookalike && lookalike.billNumber !== write.billNumber) {
			warnings.push({
				code: 'lookalike_bill',
				lineId: null,
				detail: `${supplier.legalName} has another bill of the same total on the same day: ${lookalike.billNumber}${lookalike.number ? ` (${lookalike.number})` : ''}.`,
				values: { entryId: lookalike.id, billNumber: lookalike.billNumber },
			});
		}
		// MC-03 (rule 46(b)): the same number in another financial year is allowed (the service refuses one in this
		// year), but a bill typed with the wrong year looks just like it, so whoever posts sees it.
		const { otherYear } = await this.bills.seen({
			id: existing?.id ?? null,
			supplierId: supplier.id,
			billNumber: write.billNumber,
			billDate: write.billDate,
		});
		if (otherYear) {
			const { bill, year } = otherYear;
			warnings.push({
				code: 'bill_seen_other_year',
				lineId: null,
				detail: `${supplier.legalName} bill ${bill.billNumber} was also entered in ${year.label}${bill.number ? ` as ${bill.number}` : ' as a draft'}. Suppliers may number their bills from 1 again each financial year: check this is a new bill.`,
				values: {
					entryId: bill.id,
					billNumber: bill.billNumber,
					number: bill.number,
					financialYear: year.label,
				},
			});
		}

		const images = await this.support.thumbnails([...facts.values()].map((fact) => fact.galleryAssetId));
		const lines: PurchaseEntryLine[] = prepared.map(({ write: line, lineId, orderLine }, index) => {
			const fact = facts.get(line.variantId) as StockItemFacts;
			// The math answers one line for each line it was given, in order.
			const lineMath = math.lines[index] as EntryMathLine;
			const before = previousLines.get(lineId);
			// The goods check stands only while the line still says the same item and quantity.
			const checkStands = before && before.variantId === line.variantId && before.quantity === line.quantity;
			return {
				lineId,
				productId: fact.productId,
				variantId: fact.variantId,
				sku: fact.sku,
				title: fact.title['en'] ?? fact.sku,
				optionsLabel: fact.optionsLabel,
				soldBy: fact.soldBy,
				imageUrl: fact.galleryAssetId ? (images.get(fact.galleryAssetId) ?? null) : null,
				supplierItemCode: line.supplierItemCode,
				hsnOnBill: line.hsnOnBill,
				productHsn: fact.hsnCode,
				gstRatePct: taxType === 'none' ? 0 : line.gstRatePct,
				// Brief 26 B12: the line as billed, our product's own rate, and why they differ.
				descriptionOnBill: line.descriptionOnBill,
				productRatePct: billRateFor(
					fact.hsnCode,
					line.unitPriceINR,
					write.pricesIncludeGst,
					line.gstRatePct,
					write.billDate,
					rates,
				),
				// B8.11: a garment in the band where either rate is arguable reaches the CA's list with a note.
				differReason:
					!line.differReason?.trim() &&
					eitherRateArguable(
						fact.hsnCode,
						line.unitPriceINR,
						write.pricesIncludeGst,
						line.gstRatePct,
						write.billDate,
						rates,
					)
						? EITHER_RATE_NOTE
						: line.differReason,
				quantity: line.quantity,
				unitPriceINR: line.unitPriceINR,
				freeOnBill: line.freeOnBill,
				purchaseOrderLineId: orderLine?.lineId ?? null,
				notOrdered: Boolean(order) && !orderLine,
				accepted: checkStands ? before.accepted : null,
				damaged: checkStands ? before.damaged : 0,
				missing: checkStands ? before.missing : 0,
				damageReason: checkStands ? before.damageReason : null,
				damageNote: checkStands ? before.damageNote : null,
				damagePhotoAssetIds: checkStands ? before.damagePhotoAssetIds : [],
				taxableINR: lineMath.taxableINR,
				taxINR: lineMath.taxINR,
				lineTotalINR: lineMath.lineTotalINR,
				freightShareINR: lineMath.freightShareINR,
				unitPriceExGstINR: lineMath.unitPriceExGstINR,
				unitCostINR: lineMath.unitCostINR,
				sellingPriceINR: fact.sellingPriceINR,
				marginPct: lineMath.marginPct,
				lastCostINR: last.get(line.variantId)?.unitPriceExGstINR ?? null,
				costLayerId: null,
			};
		});

		const now = new Date().toISOString();
		const entry: PurchaseEntry = {
			id: existing?.id ?? `pe_${randomUUID()}`,
			number: null,
			status: existing?.status ?? 'draft',
			paymentStatus: 'unpaid',
			supplierId: supplier.id,
			supplierName: supplier.legalName,
			supplierGstin: supplier.gstin,
			supplierStateCode: supplier.stateCode,
			supplierKind: supplier.kind,
			taxType,
			purchaseOrderId: order?.id ?? null,
			purchaseOrderNumber: order?.number ?? null,
			billNumber: write.billNumber,
			billDate: write.billDate,
			goodsReceivedOn: write.goodsReceivedOn,
			locationId: place.id,
			pricesIncludeGst: write.pricesIncludeGst,
			freightINR: write.freightINR,
			freightGstRatePct: taxType === 'none' ? 0 : write.freightGstRatePct,
			roundOffINR: write.roundOffINR,
			billAttachment: await this.support.attachment(write.billAttachmentAssetId),
			lines,
			totals: math.totals,
			warnings,
			acceptedWarnings: [],
			itcClaimable,
			dueOn: entryDueOn(write.billDate, supplier.paymentTermsDays),
			paidINR: 0,
			creditedINR: 0,
			createdBy: existing?.createdBy ?? actor,
			checkedBy: existing?.checkedBy ?? null,
			checkedAt: existing?.checkedAt ?? null,
			postedBy: null,
			postedAt: null,
			voidedBy: null,
			voidedAt: null,
			voidReason: null,
			returnDraftIds: [],
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
			updatedBy: actor,
			version: existing?.version ?? 1,
		};
		return { entry, math, facts, supplier, order, settings };
	}

	/** The write that rebuilds an entry as it stands (posting re-checks prices and warnings). */
	static writeOf(entry: PurchaseEntry): PurchaseEntryWrite {
		return {
			supplierId: entry.supplierId,
			purchaseOrderId: entry.purchaseOrderId,
			billNumber: entry.billNumber,
			billDate: entry.billDate,
			goodsReceivedOn: entry.goodsReceivedOn,
			locationId: entry.locationId ?? null,
			pricesIncludeGst: entry.pricesIncludeGst,
			freightINR: entry.freightINR,
			freightGstRatePct: entry.freightGstRatePct,
			roundOffINR: entry.roundOffINR,
			printedTotalINR: entry.totals.printedTotalINR,
			billAttachmentAssetId: entry.billAttachment?.assetId ?? null,
			lines: entry.lines.map((line) => ({
				lineId: line.lineId,
				variantId: line.variantId,
				quantity: line.quantity,
				unitPriceINR: line.unitPriceINR,
				freeOnBill: line.freeOnBill,
				hsnOnBill: line.hsnOnBill,
				gstRatePct: line.gstRatePct,
				supplierItemCode: line.supplierItemCode,
				purchaseOrderLineId: line.purchaseOrderLineId,
				descriptionOnBill: line.descriptionOnBill,
				differReason: line.differReason,
			})),
			version: entry.version,
		};
	}
}
