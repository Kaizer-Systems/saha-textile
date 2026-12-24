import type {
	AssetDisposalFigures,
	AssetExtraGst,
	AssetSale,
	AssetSaleNote,
	FixedAsset,
} from '@saha-textile/contracts';

import { parseSeriesNumber } from '../orders/numbering';
import type { Gstr1AssetTax, Gstr1Problem, Gstr1Sale, IssuedPaper } from './gstr1-rules';

/**
 * Fixed assets sold with GST, as the GST returns read them. Pure. An asset's sale is a taxable supply like any other: it
 * goes to GSTR-1's table by its buyer, value and place of supply, and from there to GSTR-3B 3.1(a), the set-off and
 * GSTR-9. Every amount is the one the sale was posted with; nothing is worked out again at a later rate.
 *
 * The return a sale or its credit note belongs to is the one of the month its voucher is dated in (`bookedOn`,
 * `takenBackOn`), so the books and the return always agree; the document keeps its own day, as the invoice shows it.
 *
 * The invoice's number is the one on the asset, whoever gave it. Typed by staff, it belongs to no counted series and
 * stands on a line of its own in table 13. Given by the app, it is in the register of issued numbers under the asset,
 * table 13 reads it there, and it is left out here.
 */

/** A printed number the register of issued numbers holds for the registration. */
export interface HeldNumber {
	series: 'taxInvoice' | 'creditNote';
	number: string;
	day: string;
	/** The asset it was issued to; null for any other paper. */
	assetId: string | null;
}

/** An asset's document as a draft's "what changed since" lists it. */
export interface AssetDocument {
	kind: 'invoice' | 'creditNote';
	number: string;
	issuedAt: string;
	cancelledAt: string | null;
}

export interface AssetSupplies {
	invoices: Gstr1Sale[];
	/** Credit notes against asset sales, each with the sale it takes back. */
	notes: { number: string; date: string; sale: Gstr1Sale }[];
	/** GST payable on a sale beyond the tax its invoice charged (s.18(6)). */
	extraTax: Gstr1AssetTax[];
	/** Table 13's lines of the numbers staff typed. */
	papers: IssuedPaper[];
	problems: Gstr1Problem[];
	documents: AssetDocument[];
}

interface SaleRecord {
	asset: FixedAsset;
	run: number;
	soldOn: string;
	bookedOn: string;
	figures: AssetDisposalFigures;
	sale: AssetSale | null;
	extraGst: AssetExtraGst | null;
	soldAt: string;
	note: AssetSaleNote | null;
	takenBackOn: string | null;
	takenBackAt: string | null;
}

/** Undone inside its own month: the sale left the return, and only its number stays, as cancelled. */
const left = (record: SaleRecord) => record.takenBackOn !== null && record.note === null;

/** An asset's sales with GST under one registration: those taken back and the one that stands. */
function salesOf(asset: FixedAsset, gstRegistrationId: string): SaleRecord[] {
	const back: SaleRecord[] = asset.salesTakenBack
		.filter((sale) => sale.gstRegistrationId === gstRegistrationId)
		.map((sale) => ({ ...sale, asset, takenBackAt: sale.at }));
	const now = asset.disposal;
	if (!now?.figures || !asset.disposedOn || now.gstRegistrationId !== gstRegistrationId) return back;
	return [
		...back,
		{
			asset,
			run: asset.disposalRuns,
			soldOn: asset.disposedOn,
			bookedOn: now.bookedOn,
			figures: now.figures,
			sale: now.sale,
			extraGst: now.extraGst,
			soldAt: now.at,
			note: null,
			takenBackOn: null,
			takenBackAt: null,
		},
	];
}

const rupees = (paise: number) => paise / 100;

/** The sale's invoice as GSTR-1 reads any other: one line, one piece, at the amounts it was posted with. */
function invoiceOf(record: SaleRecord, sale: AssetSale, stateCode: string): Gstr1Sale {
	const { figures, asset } = record;
	const money = {
		taxableINR: rupees(figures.pricePaise),
		cgstINR: rupees(figures.cgstPaise),
		sgstINR: rupees(figures.sgstPaise),
		igstINR: rupees(figures.igstPaise),
	};
	return {
		id: `${asset.id}:${record.run}`,
		number: sale.invoiceNumber.trim(),
		date: record.soldOn,
		status: 'issued',
		buyer: { name: sale.buyerName, gstin: sale.buyerGstin, address: '', stateCode: sale.stateCode },
		placeOfSupply: sale.stateCode,
		interState: sale.stateCode !== stateCode,
		lines: [
			{
				lineId: asset.id,
				sku: asset.tag,
				title: asset.name,
				hsn: sale.hsn,
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: rupees(figures.receivedPaise),
				ratePercent: sale.gstRatePct,
				...money,
				totalINR: rupees(figures.receivedPaise),
			},
		],
		...money,
		totalINR: rupees(figures.receivedPaise),
	};
}

/** Rule 46(b): letters, digits, "-" and "/", within its length, and a serial number, so at least one digit. */
const canBeNumber = (number: string, maxLength: number) =>
	number.length <= maxLength && /^[A-Za-z0-9/-]+$/.test(number) && /\d/.test(number);
const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/** One numbered paper of an asset's sale: its invoice, or the credit note it was taken back with. */
interface Paper {
	series: HeldNumber['series'];
	record: SaleRecord;
	number: string;
	day: string;
}
const invoicePaper = (record: SaleRecord): Paper[] =>
	record.sale ? [{ series: 'taxInvoice', record, number: record.sale.invoiceNumber.trim(), day: record.soldOn }] : [];
const notePaper = (record: SaleRecord): Paper[] =>
	record.note ? [{ series: 'creditNote', record, number: record.note.number.trim(), day: record.note.date }] : [];

/** Every numbered paper of an asset's sales that stands: a sale that left its return has none. */
const standingPapers = (records: readonly SaleRecord[]) => ({
	taxInvoice: records.filter((record) => !left(record)).flatMap(invoicePaper),
	creditNote: records.flatMap(notePaper),
});

/** Two papers with one number in one GST financial year, upper and lower case alike. */
const alike =
	(paper: { number: string; day: string }, yearOf: (day: string) => string) =>
	(other: { number: string; day: string }): boolean =>
		same(other.number, paper.number) && yearOf(other.day) === yearOf(paper.day);

/**
 * Why a number typed for a sale's invoice or for its credit note can't stand, asked before anything is posted: one GSTR-1
 * can't take, one with the prefix of the app's own series (the app would give it to another paper later), or one another
 * paper of the year already has. Null when it can.
 */
export function typedNumberProblem(input: {
	paper: Omit<HeldNumber, 'assetId'>;
	/** Every asset with a sale under the registration. */
	assets: readonly FixedAsset[];
	gstRegistrationId: string;
	/** The register's lines for the number. */
	held: readonly HeldNumber[];
	/** The prefix the app's own series prints. */
	ownPrefix: string;
	/** The longest number the numbering of GST documents allows (`GST_NUMBER_MAX_LENGTH`). */
	maxNumberLength: number;
	yearOf: (day: string) => string;
}): 'asset_number_shape' | 'asset_number_own_series' | 'asset_number_repeated' | null {
	const { paper, yearOf } = input;
	const number = paper.number.trim();
	if (!canBeNumber(number, input.maxNumberLength)) return 'asset_number_shape';
	if (parseSeriesNumber(number.toUpperCase())?.prefix === input.ownPrefix) return 'asset_number_own_series';
	const standing = standingPapers(input.assets.flatMap((asset) => salesOf(asset, input.gstRegistrationId)));
	const taken = [...standing[paper.series], ...input.held.filter((line) => line.series === paper.series)];
	return taken.some(alike({ number, day: paper.day }, yearOf)) ? 'asset_number_repeated' : null;
}

/** The numbers on asset sales and their notes booked between two days: what to look for in the register. */
export function assetNumbers(
	assets: readonly FixedAsset[],
	gstRegistrationId: string,
	from: string,
	to: string,
): Pick<HeldNumber, 'series' | 'number'>[] {
	const records = assets.flatMap((asset) => salesOf(asset, gstRegistrationId));
	const inPeriod = (day: string | null) => day !== null && day >= from && day <= to;
	return [
		...records.filter((record) => inPeriod(record.bookedOn)).flatMap(invoicePaper),
		...records.filter((record) => inPeriod(record.takenBackOn)).flatMap(notePaper),
	]
		.filter((paper) => paper.number)
		.map(({ series, number }) => ({ series, number }));
}

export function assetSupplies(input: {
	/** Every asset with a sale under the registration, in any period: a number is repeated against all of them. */
	assets: readonly FixedAsset[];
	gstRegistrationId: string;
	/** The registration's State. */
	stateCode: string;
	/** The return's first and last days. */
	from: string;
	to: string;
	/** The register's lines for `assetNumbers`. */
	held: readonly HeldNumber[];
	/** The longest number the numbering of GST documents allows (`GST_NUMBER_MAX_LENGTH`). */
	maxNumberLength: number;
	/** The GST financial year of a day: a number is unique within one. */
	yearOf: (day: string) => string;
}): AssetSupplies {
	const { stateCode, from, to, yearOf } = input;
	const records = input.assets.flatMap((asset) => salesOf(asset, input.gstRegistrationId));
	const inPeriod = (day: string | null) => day !== null && day >= from && day <= to;
	const sold = records.filter((record) => inPeriod(record.bookedOn));
	const noted = records.filter((record) => record.note && inPeriod(record.takenBackOn));
	const out: AssetSupplies = { invoices: [], notes: [], extraTax: [], papers: [], problems: [], documents: [] };
	const problem = (table: Gstr1Problem['table'], code: Gstr1Problem['problem'], document: string) =>
		out.problems.push({ table, problem: code, document });

	for (const record of sold) {
		const { asset, sale, extraGst } = record;
		out.documents.push({
			kind: 'invoice',
			number: sale?.invoiceNumber.trim() || asset.tag,
			issuedAt: record.soldAt,
			cancelledAt: left(record) ? record.takenBackAt : null,
		});
		if (left(record)) continue;
		if (!sale) {
			// GST in the books with no invoice behind it: there is nothing to report it on.
			problem('13', 'asset_number_missing', asset.tag);
			continue;
		}
		out.invoices.push(invoiceOf(record, sale, stateCode));
		const paise = (inr: number | undefined) => Math.round((inr ?? 0) * 100);
		const [igst, cgst, sgst] = [extraGst?.igstINR, extraGst?.cgstINR, extraGst?.sgstINR].map(paise) as [
			number,
			number,
			number,
		];
		const at = { rate: sale.gstRatePct, hsn: sale.hsn };
		if (cgst || sgst) out.extraTax.push({ ...at, interState: false, pos: stateCode, igst: 0, cgst, sgst });
		if (igst) {
			// Table 7 has no line for IGST inside the seller's own State.
			if (sale.stateCode === stateCode) problem('7', 'asset_extra_tax_head', asset.tag);
			out.extraTax.push({ ...at, interState: true, pos: sale.stateCode, igst, cgst: 0, sgst: 0 });
		}
	}
	for (const record of noted) {
		const { sale, note, takenBackAt } = record;
		if (!sale || !note || !takenBackAt) continue;
		const number = note.number.trim();
		out.notes.push({ number, date: note.date, sale: invoiceOf(record, sale, stateCode) });
		out.documents.push({ kind: 'creditNote', number, issuedAt: takenBackAt, cancelledAt: null });
	}

	const standing = standingPapers(records);
	for (const { series, number, day, record } of [...sold.flatMap(invoicePaper), ...noted.flatMap(notePaper)]) {
		const cancelled = series === 'taxInvoice' && left(record);
		const sameNumber = alike({ number, day }, yearOf);
		const others = standing[series].filter((other) => other.record !== record && sameNumber(other));
		const held = input.held.filter((line) => line.series === series && sameNumber(line));
		// A sale undone and entered again on the same paper is one paper.
		if (cancelled && others.length) continue;
		if (number && !held.some((line) => line.assetId === record.asset.id))
			out.papers.push({ series, year: '', count: 0, number, day, cancelled, typed: true });
		if (cancelled) continue;
		const named = `${number} (${record.asset.tag})`;
		if (!number) problem('13', 'asset_number_missing', record.asset.tag);
		else if (!canBeNumber(number, input.maxNumberLength)) problem('13', 'asset_number_shape', named);
		else if (others.length || held.some((line) => line.assetId !== record.asset.id))
			problem('13', 'asset_number_repeated', named);
	}
	return out;
}

/**
 * Whether a number the app gave an asset's sale is a cancelled paper: the sale it was given to was undone inside its own
 * month and none stands under that number now.
 */
export function assetNumberCancelled(asset: FixedAsset, number: string): boolean {
	const stands =
		(!!asset.disposal?.sale && same(asset.disposal.sale.invoiceNumber, number)) ||
		asset.salesTakenBack.some(
			({ note, sale }) => !!note && (same(note.number, number) || (!!sale && same(sale.invoiceNumber, number))),
		);
	return !stands;
}
