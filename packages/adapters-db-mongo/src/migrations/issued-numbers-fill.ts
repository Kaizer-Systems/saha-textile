import {
	DocumentNumberingSettings,
	type IssuedNumber,
	type NumberHolder,
	type NumberSeries,
	type NumberedDocumentType,
	type OrderNumberFormat,
} from '@saha-textile/contracts';
import {
	COMPANY_NUMBER_SCOPE,
	istDay,
	orderSeriesKey,
	orderYearOf,
	parseSeriesNumber,
	registrationOfLocation,
	seriesKey,
	seriesScope,
	seriesYearOf,
	yearNamedBy,
	type NumberingYears,
} from '@saha-textile/core-domain';

import { COLLECTION_NAMES } from '../collection-names';
import { SiteSettingModel } from '../models/index';
import { IssuedNumberModel, issuedNumberId } from '../models/issued-number.model';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoLocationRepository } from '../repositories/location.repository';
import { MongoShopDetailsRepository, numberingYears } from '../repositories/purchasing.repository';

/**
 * Migration 0039 (numbering review, 23 Dec 2026, chunk N1): fills the register of issued numbers (`issuedNumbers`)
 * from every paper numbered before the register existed, and lists any number it finds on two papers. It reads each
 * store that keeps a number and writes one line per number (`source: 'found'`); it changes no paper, no counter and no
 * existing line. From then on the allocator writes each line itself, and never issues at or below the highest count
 * a series holds here, so a series carries on above its papers even where its counter is behind them.
 *
 * - The series is read from the number's own prefix (Settings › Document numbering), the count from its digits and
 *   the year from the year printed in it (the century from the paper's date); a count that never restarts is in `all`.
 *   Text that is not a series number (typed by hand, imported) is passed over.
 * - The scope is the GST registration the paper belongs to, for a series registrations count: the one kept on the
 *   paper, else the one its place falls under by the rule numbering itself uses (its own, else the home registration).
 * - A receipt number copied on purpose onto each order payment a business receipt settles is one number: the business
 *   account's entry holds it. Later versions of a journal voucher share its number: the first holds it.
 *
 * Safe to run twice: a line already there is left as it is, and the answer says so.
 */

/** A number as a store keeps it. */
interface Found {
	number: string;
	holder: NumberHolder;
	/** The paper's date or the moment it was made, whichever the store keeps. */
	at: string | null;
	by: string | null;
	/** The registration kept on the paper, or the one its place falls under; null when neither is known. */
	gstRegistrationId: string | null;
}

/** A number found on two papers, or a count two numbers claim. */
export interface NumberFoundTwice {
	series: NumberSeries;
	scope: string;
	number: string;
	holders: NumberHolder[];
}

export interface IssuedNumbersFill {
	written: number;
	alreadyThere: number;
	notSeriesNumbers: number;
	twice: NumberFoundTwice[];
}

type Row = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const firstText = (row: Row, fields: readonly string[]): string | null =>
	fields.map((field) => text(row[field])).find((value) => value !== null) ?? null;
const WHEN = ['date', 'issuedAt', 'postedAt', 'sentAt', 'recordedAt', 'at', 'startedAt', 'createdAt', 'updatedAt'];
const WHO = ['issuedBy', 'postedBy', 'sentBy', 'recordedBy', 'by', 'startedBy', 'createdBy', 'updatedBy'];

/** Every row of a collection, one at a time, with only the fields asked for. */
async function* rowsOf(collection: string, filter: Row, fields: readonly string[]): AsyncGenerator<Row> {
	const projection = Object.fromEntries([...fields, ...WHEN, ...WHO].map((field) => [field, 1]));
	const cursor = IssuedNumberModel.db.collection(collection).find(filter, { projection });
	for await (const row of cursor) yield row as Row;
}

const found = (row: Row, kind: string, number: string, gstRegistrationId: string | null = null): Found => ({
	number,
	holder: { kind, id: String(row['_id']) },
	at: firstText(row, WHEN),
	by: firstText(row, WHO),
	gstRegistrationId,
});

/** The registration a place's papers are numbered under: its own, else the home registration (null with none). */
export async function registrationOfPlaces(): Promise<(locationId: unknown) => string | null> {
	const company = new MongoCompanyRepository();
	const [locations, shop] = await Promise.all([
		new MongoLocationRepository().list(),
		new MongoShopDetailsRepository().get(),
	]);
	const gstin = shop?.gstin?.trim();
	const registration = gstin ? await company.findRegistrationByGstin(gstin) : null;
	const home = registration ? { id: registration.id, stateCode: registration.stateCode } : null;
	return (locationId) => {
		const location = locations.find((row) => row.id === locationId);
		return (location ? registrationOfLocation(location, home) : null) ?? home?.id ?? null;
	};
}

/** Every number the stores keep, store by store. */
async function* everyNumber(): AsyncGenerator<Found> {
	const placed = await registrationOfPlaces();
	const registrations = await new MongoCompanyRepository().listRegistrations();
	const byGstin = (gstin: unknown): string | null => registrations.find((row) => row.gstin === gstin)?.id ?? null;
	const has = (field: string): Row => ({ [field]: { $type: 'string', $ne: '' } });

	// Papers that keep their own number and, where a registration counts them, their registration.
	const plain: ReadonlyArray<[collection: string, kind: string, field?: string]> = [
		[COLLECTION_NAMES.TaxInvoice, 'taxInvoice'],
		[COLLECTION_NAMES.CreditNote, 'creditNote'],
		[COLLECTION_NAMES.DebitNote, 'debitNote'],
		[COLLECTION_NAMES.RefundVoucher, 'refundVoucher'],
		[COLLECTION_NAMES.PaymentVoucher, 'paymentVoucher'],
		[COLLECTION_NAMES.SelfInvoice, 'selfInvoice'],
		[COLLECTION_NAMES.PurchaseOrder, 'purchaseOrder'],
		[COLLECTION_NAMES.PurchaseInvoice, 'purchaseEntry'],
		[COLLECTION_NAMES.StockCount, 'stockCount'],
		[COLLECTION_NAMES.OpeningStock, 'openingStock'],
		[COLLECTION_NAMES.StockAdjustment, 'stockAdjustment'],
		[COLLECTION_NAMES.ExpenseBill, 'expenseBill'],
		[COLLECTION_NAMES.PettyExpense, 'pettyExpense'],
		[COLLECTION_NAMES.ExpenseClaim, 'expenseClaim'],
		[COLLECTION_NAMES.GovCorrection, 'govCorrection'],
		[COLLECTION_NAMES.StockOutNote, 'stockOutNote'],
	];
	for (const [collection, kind] of plain) {
		for await (const row of rowsOf(collection, has('number'), ['number', 'gstRegistrationId'])) {
			yield found(row, kind, row['number'] as string, text(row['gstRegistrationId']));
		}
	}

	// A journal voucher's later versions share its number: the first version holds it.
	for await (const row of rowsOf(COLLECTION_NAMES.JournalVoucher, has('number'), ['number', 'firstVersionId'])) {
		const first = text(row['firstVersionId']);
		yield {
			...found(row, 'journal', row['number'] as string),
			...(first ? { holder: { kind: 'journal', id: first } } : {}),
		};
	}

	// A transfer keeps three numbers: its own, its challan (the sending place's registration) and, between two
	// GSTINs, the sender's tax invoice.
	for await (const row of rowsOf(COLLECTION_NAMES.StockTransfer, has('number'), [
		'number',
		'challanNumber',
		'branchInvoice',
		'fromLocationId',
	])) {
		yield found(row, 'transfer', row['number'] as string);
		const challan = text(row['challanNumber']);
		if (challan) yield found(row, 'transfer', challan, placed(row['fromLocationId']));
		const invoice = row['branchInvoice'] as { number?: unknown; fromGstin?: unknown } | null | undefined;
		const invoiceNumber = text(invoice?.number);
		if (invoiceNumber) yield found(row, 'transfer', invoiceNumber, byGstin(invoice?.fromGstin));
	}

	// A purchase return keeps its note's number and, when goods travel, its challan's; both under the registration
	// of the place the goods leave from.
	for await (const row of rowsOf(COLLECTION_NAMES.PurchaseReturn, {}, ['number', 'challanNumber', 'locationId'])) {
		for (const number of [text(row['number']), text(row['challanNumber'])]) {
			if (number) yield found(row, 'purchaseReturn', number, placed(row['locationId']));
		}
	}

	// A parcel's challans sit in its own list, each for one tax invoice, whose registration issues it.
	const invoices = IssuedNumberModel.db.collection(COLLECTION_NAMES.TaxInvoice);
	for await (const row of rowsOf(COLLECTION_NAMES.Shipment, { 'challans.0': { $exists: true } }, ['challans'])) {
		for (const challan of row['challans'] as Array<{
			id?: unknown;
			number?: unknown;
			date?: unknown;
			invoiceId?: unknown;
		}>) {
			const number = text(challan.number);
			if (!number) continue;
			const invoice = await invoices.findOne(
				{ _id: challan.invoiceId as never },
				{ projection: { gstRegistrationId: 1 } },
			);
			yield {
				...found(row, 'parcelChallan', number, text(invoice?.['gstRegistrationId'])),
				holder: { kind: 'parcelChallan', id: text(challan.id) ?? String(row['_id']) },
				at: text(challan.date) ?? firstText(row, WHEN),
			};
		}
	}

	// Receipts: an order payment's own; a business receipt's, held by the business account's entry (the payments it
	// settles on account carry copies, which are not read); a dispute's recoveries.
	const ownReceipt = { ...has('receiptNumber'), method: { $nin: ['onAccount', 'setOff'] } };
	for await (const row of rowsOf(COLLECTION_NAMES.Payment, ownReceipt, ['receiptNumber'])) {
		yield found(row, 'payment', row['receiptNumber'] as string);
	}
	for await (const row of rowsOf(COLLECTION_NAMES.LedgerEntry, { kind: 'receipt', ...has('documentNumber') }, [
		'documentNumber',
	])) {
		yield found(row, 'businessReceipt', row['documentNumber'] as string);
	}
	for await (const row of rowsOf(COLLECTION_NAMES.PaymentDispute, { 'recoveries.0': { $exists: true } }, [
		'recoveries',
	])) {
		const recoveries = row['recoveries'] as Array<{ receiptNumber?: unknown; at?: unknown; by?: unknown }>;
		for (const [index, recovery] of recoveries.entries()) {
			const number = text(recovery.receiptNumber);
			if (!number) continue;
			yield {
				number,
				holder: { kind: 'disputeRecovery', id: `${String(row['_id'])}:${index + 1}` },
				at: text(recovery.at),
				by: text(recovery.by),
				gstRegistrationId: null,
			};
		}
	}

	// Payslips are numbered in their run's rows.
	for await (const row of rowsOf(COLLECTION_NAMES.PayrollRun, { 'rows.payslipNo': { $type: 'string' } }, [
		'rows.payslipNo',
		'rows.employeeId',
		'paidOn',
	])) {
		for (const slip of row['rows'] as Array<{ payslipNo?: unknown; employeeId?: unknown }>) {
			const number = text(slip.payslipNo);
			if (!number) continue;
			yield {
				...found(row, 'payslip', number),
				holder: { kind: 'payslip', id: `${String(row['_id'])}:${text(slip.employeeId) ?? number}` },
				at: text(row['paidOn']) ?? firstText(row, WHEN),
			};
		}
	}
}

/** The register line a found number becomes, or null for text that is not a number of any series. */
function lineOf(one: Found, settings: DocumentNumberingSettings, years: NumberingYears): IssuedNumber | null {
	const parsed = parseSeriesNumber(one.number);
	const type = parsed
		? (Object.entries(settings.series) as Array<[NumberedDocumentType, { prefix: string }]>).find(
				([, format]) => format.prefix === parsed.prefix,
			)?.[0]
		: undefined;
	if (!parsed || !type) return null;
	if (!one.at) return null;
	const day = istDay(one.at);
	// The year printed in the number; with none printed, the year of the paper's date by the series' own rule.
	const year = parsed.year ? yearNamedBy(parsed.year, day) : seriesYearOf(type, day, years);
	if (!year) return null;
	return {
		...seriesKey(type, settings.series[type], seriesScope(type, one.gstRegistrationId), year),
		count: parsed.count,
		number: one.number,
		day: null,
		holder: one.holder,
		issuedBy: one.by,
		// A store that keeps only the paper's day gives the line that day's first moment.
		issuedAt: one.at.length > day.length ? one.at : `${day}T00:00:00.000Z`,
		source: 'found',
	};
}

/** An order number that counts, read back with the format that printed it; null for any other text. */
function orderLineOf(row: Row, format: OrderNumberFormat, years: NumberingYears): IssuedNumber | null {
	const number = text(row['orderNumber']);
	const at = firstText(row, ['placedAt', ...WHEN]);
	if (!number || !at) return null;
	const day = istDay(at);
	const parsed = format.kind === 'financialYearSequence' ? parseSeriesNumber(number) : null;
	const running =
		format.kind === 'runningNumber' && new RegExp(`^${format.prefix}\\d+$`).test(number)
			? Number(number.slice(format.prefix.length)) - format.start + 1
			: 0;
	const count = parsed && parsed.prefix === format.prefix ? parsed.count : running;
	const key = orderSeriesKey(format, parsed?.year ? yearNamedBy(parsed.year, day) : orderYearOf(day, years));
	if (!key || count < 1) return null;
	return {
		...key,
		count,
		number,
		day: null,
		holder: { kind: 'order', id: String(row['_id']) },
		issuedBy: null,
		issuedAt: at,
		source: 'found',
	};
}

const sameHolder = (a: NumberHolder | null, b: NumberHolder | null): boolean =>
	!a || !b || (a.kind === b.kind && a.id === b.id);

/** Writes one line if it is not there, and says what it met: nothing existing is ever changed. */
async function keep(line: IssuedNumber, fill: IssuedNumbersFill): Promise<void> {
	const id = issuedNumberId(line);
	const twice = (holders: Array<NumberHolder | null>): void => {
		const { series, scope, number } = line;
		fill.twice.push({ series, scope, number, holders: holders.filter((holder) => holder !== null) });
	};
	try {
		const written = await IssuedNumberModel.updateOne({ _id: id }, { $setOnInsert: line }, { upsert: true }).exec();
		if (written.upsertedCount === 1) {
			fill.written += 1;
			return;
		}
	} catch (error) {
		if ((error as { code?: number }).code !== 11000) throw error;
		// Another number already holds this count of the series: two numbers, one count.
		const { series, scope, year, count } = line;
		const other = await IssuedNumberModel.findOne({ series, scope, year, count }).lean().exec();
		twice([other?.holder ?? null, line.holder]);
		return;
	}
	const there = await IssuedNumberModel.findById(id).lean().exec();
	const held = there?.holder ?? null;
	if (sameHolder(held, line.holder)) fill.alreadyThere += 1;
	else twice([held, line.holder]);
}

/** Reads every store and fills the register; the full answer, for a caller that wants the list of repeats. */
export async function fillIssuedNumbers(): Promise<IssuedNumbersFill> {
	const fill: IssuedNumbersFill = { written: 0, alreadyThere: 0, notSeriesNumbers: 0, twice: [] };
	const stored = await SiteSettingModel.findById('orders.numbering').lean<{ value?: unknown }>().exec();
	const settings = DocumentNumberingSettings.safeParse(stored?.value);
	// With no readable formats there is no telling which series a number belongs to: nothing is written.
	if (!settings.success) return fill;
	await IssuedNumberModel.createIndexes();
	const years = await numberingYears();
	for await (const one of everyNumber()) {
		const line = lineOf(one, settings.data, years);
		if (line) await keep(line, fill);
		else fill.notSeriesNumbers += 1;
	}
	const order = settings.data.order;
	if (order.kind === 'financialYearSequence' || order.kind === 'runningNumber') {
		for await (const row of rowsOf(COLLECTION_NAMES.Order, {}, ['orderNumber', 'placedAt'])) {
			const line = orderLineOf(row, order, years);
			if (line) await keep(line, fill);
			else fill.notSeriesNumbers += 1;
		}
	}
	return fill;
}

const SHOWN = 20;

export async function fillRegisterOfIssuedNumbers(): Promise<string> {
	const fill = await fillIssuedNumbers();
	const named = fill.twice.slice(0, SHOWN).map((row) => {
		const where = row.scope === COMPANY_NUMBER_SCOPE ? '' : ` under ${row.scope}`;
		return `${row.number}${where} (${row.holders.map((holder) => `${holder.kind} ${holder.id}`).join(', ')})`;
	});
	return [
		`${fill.written} number${fill.written === 1 ? '' : 's'} written to the register`,
		`${fill.alreadyThere} already there`,
		`${fill.notSeriesNumbers} not a series number, passed over`,
		fill.twice.length
			? `FOUND TWICE, nothing changed: ${named.join('; ')}${fill.twice.length > SHOWN ? `; and ${fill.twice.length - SHOWN} more` : ''}`
			: 'no number found twice',
	].join('; ');
}
