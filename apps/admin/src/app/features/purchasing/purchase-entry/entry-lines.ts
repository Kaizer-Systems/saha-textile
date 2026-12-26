import {
	billRateFor,
	booksClosedProblem,
	computePurchaseEntry,
	entryDateWarnings,
	type EntryMathResult,
	type PurchaseTaxType,
} from '@saha-textile/core-domain/purchasing';

import { parseRupees } from '../shared/payment-popup';
import { parseQuantity } from '../shared/variant-grid';

import type {
	InventorySettings,
	PurchaseEntry,
	PurchaseEntryLine,
	PurchaseEntryLineWrite,
	PurchaseEntryWrite,
	PurchaseItemOption,
	PurchaseWarning,
	TaxRuleEntry,
} from '@saha-textile/contracts';

/**
 * Owner lock 12 Dec 2026: the GST rates a bill line can carry come from the API (RS-GST, by the supplier's bill date:
 * `GET /admin/accounts/gst/rates?on=`); the admin keeps no list of its own. A rate a line already holds stays in the
 * choices, so a saved bill whose rate is no longer offered never shows blank.
 */
export function rateChoices(inForce: readonly number[] | undefined, held: readonly (number | null)[]): number[] {
	const kept = held.flatMap((rate) => (rate === null ? [] : [rate]));
	return [...new Set([...(inForce ?? []), ...kept])].sort((a, b) => a - b);
}

/**
 * Owner lock 12 Dec 2026: a new line's GST rate is the one RS-HSN-RATES gives its HSN (or SAC) on the bill's date at its
 * price before GST, worked out as the API's B12 check works it out (`GET /admin/accounts/gst/hsn-rates?on=`); null —
 * a blank rate the person picks — while the HSN, the price, the date or an entry for them is missing.
 */
export function defaultRate(
	hsnRates: readonly TaxRuleEntry[],
	hsn: string | null,
	priceINR: number | null,
	pricesIncludeGst: boolean,
	billDate: string,
): number | null {
	if (priceINR === null || !billDate) return null;
	const before = billRateFor(hsn, priceINR, false, 0, billDate, hsnRates);
	if (before === null || !pricesIncludeGst) return before;
	return billRateFor(hsn, priceINR, true, before, billDate, hsnRates);
}

/** Lines still without a rate take the default (`defaultRate`) once it can be worked out; the same array if none can. */
export function withDefaultRates(
	lines: readonly EntryFormLine[],
	hsnRates: readonly TaxRuleEntry[],
	billDate: string,
	pricesIncludeGst: boolean,
): readonly EntryFormLine[] {
	let changed = false;
	const next = lines.map((line) => {
		if (line.gstRatePct !== null) return line;
		const price = line.freeOnBill ? 0 : parseRupees(line.price);
		const rate = defaultRate(hsnRates, line.productHsn, price, pricesIncludeGst, billDate);
		if (rate === null) return line;
		changed = true;
		return { ...line, gstRatePct: rate };
	});
	return changed ? next : lines;
}

/** One bill line as the entry form holds it while typing (p06). */
export interface EntryFormLine {
	/** A local key: lines added on this screen have no id until saved. */
	key: string;
	lineId?: string;
	variantId: string;
	productId: string;
	sku: string;
	title: string;
	optionsLabel: string;
	soldBy: 'piece' | 'metre';
	imageUrl: string | null;
	supplierItemCode: string | null;
	productHsn: string | null;
	sellingPriceINR: number;
	lastCostINR: number | null;
	/** The entry the last price came from, named in the price warning (p06). */
	lastEntryNumber: string | null;
	disabled: boolean;
	/** Null: no rate yet (owner lock 12 Dec 2026: none in code); the line is not ready until one is picked or found. */
	gstRatePct: number | null;
	hsnOnBill: string;
	/** Brief 26 B12: the line as the supplier billed it, and why it differs from our product. */
	descriptionOnBill?: string;
	differReason?: string;
	quantity: string;
	price: string;
	freeOnBill: boolean;
	purchaseOrderLineId: string | null;
	notOrdered: boolean;
	/** From the purchase order (po04b): ordered and already received. */
	ordered: number | null;
	alreadyReceived: number | null;
}

let counter = 0;
export const newKey = () => `l${Date.now().toString(36)}${(counter += 1)}`;

const units = (value: number, soldBy: 'piece' | 'metre') =>
	soldBy === 'metre' ? (value / 10).toFixed(1) : String(value);

export function lineFromItem(
	option: PurchaseItemOption,
	quantity: number | null,
	price: number | null,
	gstRatePct: number | null = null,
): EntryFormLine {
	return {
		key: newKey(),
		variantId: option.variantId,
		productId: option.productId,
		sku: option.sku,
		title: option.title,
		optionsLabel: option.optionsLabel,
		soldBy: option.soldBy,
		imageUrl: option.imageUrl,
		supplierItemCode: option.supplierItemCode,
		productHsn: option.hsnCode,
		sellingPriceINR: option.sellingPriceINR,
		lastCostINR: option.lastCostINR,
		lastEntryNumber: option.lastEntryNumber,
		disabled: option.disabled,
		gstRatePct,
		hsnOnBill: option.hsnCode ?? '',
		quantity: quantity === null ? '' : units(quantity, option.soldBy),
		price: price !== null ? String(price) : option.lastCostINR !== null ? String(option.lastCostINR) : '',
		freeOnBill: false,
		purchaseOrderLineId: null,
		notOrdered: false,
		ordered: null,
		alreadyReceived: null,
	};
}

export function lineFromEntry(line: PurchaseEntryLine): EntryFormLine {
	return {
		key: line.lineId,
		lineId: line.lineId,
		variantId: line.variantId,
		productId: line.productId,
		sku: line.sku,
		title: line.title,
		optionsLabel: line.optionsLabel,
		soldBy: line.soldBy,
		imageUrl: line.imageUrl,
		supplierItemCode: line.supplierItemCode,
		productHsn: line.productHsn,
		sellingPriceINR: line.sellingPriceINR,
		lastCostINR: line.lastCostINR,
		lastEntryNumber: null,
		disabled: false,
		gstRatePct: line.gstRatePct,
		hsnOnBill: line.hsnOnBill ?? '',
		descriptionOnBill: line.descriptionOnBill ?? '',
		differReason: line.differReason ?? '',
		quantity: units(line.quantity, line.soldBy),
		price: String(line.unitPriceINR),
		freeOnBill: line.freeOnBill,
		purchaseOrderLineId: line.purchaseOrderLineId,
		notOrdered: line.notOrdered,
		ordered: null,
		alreadyReceived: null,
	};
}

/** The line as the API takes it; null when it is not complete yet. */
export function lineWrite(line: EntryFormLine): PurchaseEntryLineWrite | null {
	const quantity = parseQuantity(line.quantity, line.soldBy);
	const price = line.freeOnBill ? 0 : parseRupees(line.price);
	if (!quantity || !('units' in quantity) || quantity.units <= 0 || price === null || line.gstRatePct === null)
		return null;
	return {
		...(line.lineId ? { lineId: line.lineId } : {}),
		variantId: line.variantId,
		quantity: quantity.units,
		unitPriceINR: price,
		freeOnBill: line.freeOnBill,
		hsnOnBill: line.hsnOnBill.trim() || null,
		gstRatePct: line.gstRatePct,
		supplierItemCode: line.supplierItemCode,
		purchaseOrderLineId: line.purchaseOrderLineId,
		descriptionOnBill: line.descriptionOnBill?.trim() || null,
		differReason: line.differReason?.trim() || null,
	};
}

/** What is wrong with one line as typed (a translation key), or null. */
export function lineProblem(line: EntryFormLine): string | null {
	const quantity = parseQuantity(line.quantity, line.soldBy);
	if (!quantity) return 'qty_required';
	if ('problem' in quantity) return quantity.problem;
	if (quantity.units <= 0) return 'qty_required';
	if (!line.freeOnBill && parseRupees(line.price) === null) return 'payment_amount_invalid';
	if (line.hsnOnBill.trim() && !/^(\d{4}|\d{6}|\d{8})$/.test(line.hsnOnBill.trim())) return 'hsn_digits';
	if (line.gstRatePct === null) return 'rate_is_required';
	return null;
}

export interface EntryHeader {
	taxType: PurchaseTaxType;
	itcClaimable: boolean;
	pricesIncludeGst: boolean;
	freight: string;
	freightGstRatePct: number;
	roundOff: string;
	printedTotal: string;
	/** The supplier's bill date and RS-HSN-RATES' entries in force on it (empty until read): our product's rate (B12). */
	billDate: string;
	hsnRates: readonly TaxRuleEntry[];
}

/** The bill worked out in the browser with the API's own arithmetic (p06), so margins and warnings show while typing. */
export function previewEntry(
	header: EntryHeader,
	lines: readonly EntryFormLine[],
	settings: Pick<InventorySettings, 'priceChangeWarnPct' | 'marginFloorPct'>,
): EntryMathResult {
	const ready = lines.filter((line) => lineProblem(line) === null);
	return computePurchaseEntry({
		taxType: header.taxType,
		pricesIncludeGst: header.pricesIncludeGst,
		freightINR: parseRupees(header.freight) ?? 0,
		freightGstRatePct: header.freightGstRatePct,
		roundOffINR: Number(header.roundOff) || 0,
		printedTotalINR: header.printedTotal.trim() ? parseRupees(header.printedTotal) : null,
		itcClaimable: header.itcClaimable,
		priceChangeWarnPct: settings.priceChangeWarnPct,
		marginFloorPct: settings.marginFloorPct,
		lines: ready.map((line) => {
			const write = lineWrite(line) as PurchaseEntryLineWrite;
			return {
				lineId: line.key,
				soldBy: line.soldBy,
				quantity: write.quantity,
				unitPriceINR: write.unitPriceINR,
				freeOnBill: line.freeOnBill,
				gstRatePct: write.gstRatePct,
				sellingPriceINR: line.sellingPriceINR,
				lastPriceINR: line.lastCostINR,
				hsnOnBill: write.hsnOnBill,
				productHsn: line.productHsn,
				// Brief 26 B12: the rate this bill should carry, worked out as the API's Post works it out.
				productRatePct: billRateFor(
					line.productHsn,
					write.unitPriceINR,
					header.pricesIncludeGst,
					write.gstRatePct,
					header.billDate,
					header.hsnRates,
				),
				disabled: line.disabled,
				notOrdered: line.notOrdered,
			};
		}),
	});
}

/** Date checks the screen shows before saving: books closed (refused) and odd dates (warned), as translation keys. */
export function dateNotes(input: {
	billDate: string;
	goodsReceivedOn: string;
	today: string;
	booksClosedUpTo: string | null;
}): { refusal: { key: string; params: Record<string, string> } | null; warnings: string[] } {
	const closed = booksClosedProblem([input.billDate, input.goodsReceivedOn].filter(Boolean), input.booksClosedUpTo);
	const warnings =
		input.billDate && input.goodsReceivedOn
			? entryDateWarnings({
					billDate: input.billDate,
					goodsReceivedOn: input.goodsReceivedOn,
					today: input.today,
				})
			: [];
	return {
		// Never-run fallback removed: the books can only be closed when they have a closing date.
		refusal: closed ? { key: 'books_closed_up_to', params: { date: input.booksClosedUpTo as string } } : null,
		warnings: warnings.map((warning) =>
			warning.code === 'bill_in_future' ? 'bill_dated_in_future' : 'goods_long_before_bill',
		),
	};
}

export function entryWrite(input: {
	supplierId: string;
	purchaseOrderId: string | null;
	billNumber: string;
	billDate: string;
	goodsReceivedOn: string;
	/** §1 Received at. */
	locationId: string;
	header: EntryHeader;
	billAttachmentAssetId: string | null;
	lines: readonly EntryFormLine[];
	version?: number;
}): PurchaseEntryWrite {
	return {
		supplierId: input.supplierId,
		purchaseOrderId: input.purchaseOrderId,
		billNumber: input.billNumber.trim(),
		billDate: input.billDate,
		goodsReceivedOn: input.goodsReceivedOn,
		locationId: input.locationId || null,
		pricesIncludeGst: input.header.pricesIncludeGst,
		freightINR: parseRupees(input.header.freight) ?? 0,
		freightGstRatePct: input.header.freightGstRatePct,
		roundOffINR: Math.max(-10, Math.min(10, Number(input.header.roundOff) || 0)),
		printedTotalINR: input.header.printedTotal.trim() ? parseRupees(input.header.printedTotal) : null,
		billAttachmentAssetId: input.billAttachmentAssetId,
		lines: input.lines.map(lineWrite).filter((line): line is PurchaseEntryLineWrite => line !== null),
		...(input.version !== undefined ? { version: input.version } : {}),
	};
}

/** Lines the API sent back after saving keep the screen's own keys, so open inputs stay put. */
export function mergeSaved(entry: PurchaseEntry, previous: readonly EntryFormLine[]): EntryFormLine[] {
	return entry.lines.map((line, index) => {
		const fresh = lineFromEntry(line);
		const before = previous.find((row) => row.lineId === line.lineId) ?? previous[index];
		return before
			? { ...fresh, key: before.key, imageUrl: fresh.imageUrl ?? before.imageUrl, disabled: before.disabled }
			: fresh;
	});
}

/** A warning in the reader's words, from its code and the values the arithmetic gave it (p06). */
export function warningText(
	warning: Pick<PurchaseWarning, 'code' | 'values'>,
	t: (key: string, params?: Record<string, unknown>) => string,
	money: (value: number) => string,
	lastEntry: string | null = null,
): string {
	const v = warning.values;
	switch (warning.code) {
		case 'price_jump':
			return t(lastEntry ? 'warn_price_jump_entry' : 'warn_price_jump', {
				pct: v['risePct'],
				price: money(Number(v['lastPriceINR'] ?? 0)),
				entry: lastEntry,
			});
		case 'margin_floor':
			return t('warn_margin_floor', {
				margin: v['marginPct'],
				floor: v['floorPct'],
				price: money(Number(v['sellingPriceINR'] ?? 0)),
			});
		case 'hsn_mismatch':
			return t('warn_hsn_mismatch', { bill: v['hsnOnBill'], product: v['productHsn'] });
		// Brief 26 B12: the bill's GST rate differs from our product's.
		case 'rate_mismatch':
			return t('warn_rate_mismatch', { bill: v['rateOnBill'], product: v['productRatePct'] });
		case 'lookalike_bill':
			return t('warn_lookalike_bill', { bill: v['billNumber'] });
		// MC-03: the same bill number in another financial year (allowed, but a mistyped year looks just like it).
		case 'bill_seen_other_year':
			return v['number']
				? t('warn_bill_seen_other_year', {
						bill: v['billNumber'],
						year: v['financialYear'],
						number: v['number'],
					})
				: t('warn_bill_seen_other_year_draft', { bill: v['billNumber'], year: v['financialYear'] });
		default:
			return t(`warn_${warning.code}`);
	}
}
