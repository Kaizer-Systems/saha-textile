import { DocumentNumberingSettings, type NumberedDocumentType } from '@saha-textile/contracts';
import { COMPANY_NUMBER_SCOPE, seriesFormatProblems } from '@saha-textile/core-domain';

import { COLLECTION_NAMES } from '../collection-names';
import { GstRegistrationModel } from '../models/company.model';
import { SiteSettingModel } from '../models/index';
import { IssuedNumberModel } from '../models/issued-number.model';
import { SequenceModel } from '../models/purchasing.model';
import {
	REFUND_VOUCHER_NUMBER_KEY,
	REFUND_VOUCHER_OLD_NUMBER_INDEX,
	RefundVoucherModel,
} from '../models/returns.model';
import {
	HAS_NUMBER,
	OLD_NUMBER_INDEX,
	PaymentVoucherModel,
	REGISTRATION_NUMBER_KEY,
	SelfInvoiceModel,
} from '../models/self-invoices.model';
import { counterId } from '../repositories/purchasing.repository';
import { registrationOfPlaces } from './issued-numbers-fill';

/**
 * Migration 0049 (numbering review, 23 Dec 2026, chunk N4; audit A-02). A receipt voucher, a refund voucher, a payment
 * voucher under reverse charge and a self-invoice are GST papers of one GST registration, and each registration now
 * counts its own series of each; the company counted one series of each until now. This one step moves what is saved:
 *
 * 1. **The registration on each paper.** A refund voucher and a payment voucher made before keep the GST registration
 *    they were issued under: a payment of a self-invoice takes that self-invoice's; every other paper the one its place
 *    falls under by the rule numbering itself uses (its own, else the home registration). A payment voucher is also
 *    marked as issued on the Payment voucher paper (every payment took that paper before the split), and the voucher of
 *    a stock bill's payment, which had no place, takes its bill's. Copied values: kept as issued on purpose; no number,
 *    date or amount is touched.
 * 2. **One number per registration.** The unique rule on `number` alone (which would refuse a second registration's
 *    number 1) is replaced on refund vouchers, payment vouchers and self-invoices by one number per GST registration.
 *    The new index is built first and the old one dropped by name after, so no moment is without a rule. Receipts keep
 *    no index of their own (one business receipt's number is copied on purpose onto every order payment it settles):
 *    the register of issued numbers guards them.
 * 3. **Each registration's counter starts above the shared one.** For every year the company's counter of a moved
 *    series has counted in, each registration's counter of that series and year is raised to it (and to the highest
 *    number the register holds for the company, if the counter fell behind its papers), so no number of that year is
 *    printed again under any registration, with one registration as with several. A counter is only ever raised.
 * 4. **A list for a person.** Issued self-invoices whose GST registration is not the one their location falls under
 *    (made before a self-invoice had to name where the service was received, audit A-02), and whether the two new
 *    series (money receipt MR, supplier payment SP) clash with a prefix someone chose. Nothing in the list is changed:
 *    an issued self-invoice is never edited and a filed month never touched.
 *
 * Safe to run twice: a paper that has its registration, an index already there and a counter already raised are left
 * alone, and the list only reads.
 */

/** The series each GST registration counts for itself since N4, which the company counted before. */
export const SERIES_MOVED_TO_REGISTRATIONS: readonly NumberedDocumentType[] = [
	'receipt',
	'refundVoucher',
	'paymentVoucher',
	'selfInvoice',
];

/** MongoDB's answers for "no such index" and "no such collection": nothing to drop on a database that never had it. */
const NOTHING_TO_DROP: ReadonlySet<number> = new Set([26, 27]);

type Row = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** A collection as far as dropping one index goes. */
interface IndexedCollection {
	indexes(): Promise<Array<{ name?: string }>>;
	dropIndex(name: string): Promise<unknown>;
}

/**
 * Drops an index by name and answers 1, or 0 when it is not there. The index is looked for first: some servers answer
 * a drop of a missing index without an error, so the drop's own answer cannot say whether anything was dropped.
 */
async function dropByName(collection: IndexedCollection, name: string): Promise<number> {
	try {
		if (!(await collection.indexes()).some((index) => index.name === name)) return 0;
		await collection.dropIndex(name);
		return 1;
	} catch (error) {
		if (!NOTHING_TO_DROP.has((error as { code?: number }).code ?? 0)) throw error;
		return 0;
	}
}

/**
 * Step 3 by itself: raises each registration's counter of the moved series to the company's, year by year. Answers how
 * many counters it raised.
 */
export async function seedRegistrationCounters(registrationIds: readonly string[]): Promise<number> {
	let raised = 0;
	for (const series of SERIES_MOVED_TO_REGISTRATIONS) {
		// The company's counters of this series: `doc:receipt:2026-27`, `doc:receipt:all`.
		const prefix = counterId({ series, scope: COMPANY_NUMBER_SCOPE, year: '' });
		const shared = await SequenceModel.find({ _id: { $regex: `^${prefix}[^@]*$` } })
			.lean<Array<{ _id: string; seq: number }>>()
			.exec();
		const years = new Map(shared.map((counter) => [counter._id.slice(prefix.length), counter.seq]));
		// A year the register holds numbers of with no counter left is counted too.
		for (const year of await IssuedNumberModel.distinct('year', { series, scope: COMPANY_NUMBER_SCOPE }).exec())
			if (!years.has(year)) years.set(year, 0);
		for (const [year, seq] of years) {
			const highest = await IssuedNumberModel.findOne({ series, scope: COMPANY_NUMBER_SCOPE, year })
				.sort({ count: -1 })
				.lean<{ count: number }>()
				.exec();
			const from = Math.max(seq, highest?.count ?? 0);
			if (from <= 0) continue;
			for (const scope of registrationIds) {
				// `$max` only ever raises, and inserts the counter when it is not there: run twice, or beside a copy that is
				// issuing, it ends on the same number.
				const result = await SequenceModel.updateOne(
					{ _id: counterId({ series, scope, year }) },
					{ $max: { seq: from } },
					{ upsert: true },
				).exec();
				raised += result.modifiedCount + result.upsertedCount;
			}
		}
	}
	return raised;
}

export async function countVouchersPerRegistration(): Promise<string> {
	const placed = await registrationOfPlaces();
	const db = IssuedNumberModel.db;

	// 1a. Refund vouchers: the registration of the place their order ships from.
	let refunds = 0;
	const shipsFrom = new Map<string, unknown>();
	const orders = db.collection(COLLECTION_NAMES.Order);
	for await (const voucher of RefundVoucherModel.collection.find(
		{ gstRegistrationId: { $exists: false } },
		{ projection: { orderId: 1 } },
	)) {
		const orderId = String((voucher as Row)['orderId'] ?? '');
		if (!shipsFrom.has(orderId)) {
			const order = await orders.findOne({ _id: orderId as never }, { projection: { shipsFromLocationId: 1 } });
			shipsFrom.set(orderId, order?.['shipsFromLocationId'] ?? null);
		}
		refunds += (
			await RefundVoucherModel.collection.updateOne(
				{ _id: voucher._id, gstRegistrationId: { $exists: false } },
				{ $set: { gstRegistrationId: placed(shipsFrom.get(orderId)) } },
			)
		).modifiedCount;
	}

	// 1b. Payment vouchers: a self-invoice's own registration, else the registration of their place (a stock bill's
	// payment had none: its bill's place).
	let payments = 0;
	const entries = db.collection(COLLECTION_NAMES.PurchaseInvoice);
	for await (const row of PaymentVoucherModel.collection.find(
		{ gstRegistrationId: { $exists: false } },
		{ projection: { against: 1, locationId: 1 } },
	)) {
		const voucher = row as Row;
		const against = (voucher['against'] ?? {}) as { kind?: unknown; id?: unknown };
		let locationId = text(voucher['locationId']);
		const set: Row = { paper: 'paymentVoucher' };
		if (!locationId && against.kind === 'purchaseEntry') {
			const entry = await entries.findOne({ _id: against.id as never }, { projection: { locationId: 1 } });
			locationId = text(entry?.['locationId']);
			if (locationId) set['locationId'] = locationId;
		}
		const invoice =
			against.kind === 'selfInvoice'
				? await SelfInvoiceModel.collection.findOne(
						{ _id: against.id as never },
						{ projection: { gstRegistrationId: 1 } },
					)
				: null;
		set['gstRegistrationId'] = text(invoice?.['gstRegistrationId']) ?? placed(locationId);
		payments += (
			await PaymentVoucherModel.collection.updateOne(
				{ _id: voucher['_id'] as never, gstRegistrationId: { $exists: false } },
				{ $set: set },
			)
		).modifiedCount;
	}

	// 2. One number per registration: the new rule first, then the old one out by name.
	await RefundVoucherModel.collection.createIndex(REFUND_VOUCHER_NUMBER_KEY, { unique: true });
	await PaymentVoucherModel.collection.createIndex(REGISTRATION_NUMBER_KEY, { unique: true });
	await SelfInvoiceModel.collection.createIndex(REGISTRATION_NUMBER_KEY, {
		unique: true,
		partialFilterExpression: HAS_NUMBER,
	});
	const dropped =
		(await dropByName(RefundVoucherModel.collection, REFUND_VOUCHER_OLD_NUMBER_INDEX)) +
		(await dropByName(PaymentVoucherModel.collection, OLD_NUMBER_INDEX)) +
		(await dropByName(SelfInvoiceModel.collection, OLD_NUMBER_INDEX));

	// 3. Each registration's counter starts above the company's.
	const registrations = (await GstRegistrationModel.find({}).select('_id').lean<Array<{ _id: string }>>().exec()).map(
		(registration) => String(registration._id),
	);
	const raised = await seedRegistrationCounters(registrations);

	// 4. For a person to look at; nothing here is changed.
	const elsewhere: string[] = [];
	for await (const row of SelfInvoiceModel.collection.find(
		{ status: 'issued', ...HAS_NUMBER },
		{ projection: { number: 1, locationId: 1, gstRegistrationId: 1 } },
	)) {
		const invoice = row as Row;
		if ((text(invoice['gstRegistrationId']) ?? null) !== placed(invoice['locationId']))
			elsewhere.push(String(invoice['number']));
	}
	const stored = await SiteSettingModel.findById('orders.numbering').lean<{ value?: unknown }>().exec();
	const settings = stored ? DocumentNumberingSettings.safeParse(stored.value) : null;
	const clashes = settings?.success
		? (['moneyReceipt', 'supplierPayment'] as const).filter(
				(type) => seriesFormatProblems(type, settings.data.series[type], settings.data, null).length > 0,
			)
		: [];

	const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	return [
		`${count(refunds, 'refund voucher')} and ${count(payments, 'payment voucher')} given the GST registration they were issued under`,
		`one number per registration on refund vouchers, payment vouchers and self-invoices (${dropped} old ${dropped === 1 ? 'index' : 'indexes'} dropped)`,
		`${count(raised, 'registration counter')} raised to the company's`,
		elsewhere.length
			? `${count(elsewhere.length, 'issued self-invoice')} under a registration other than their location's, for a person to look at: ${elsewhere.slice(0, 20).join(', ')}${elsewhere.length > 20 ? ', …' : ''}`
			: 'every issued self-invoice is under its location’s registration',
		...(clashes.length
			? [
					`the new series ${clashes.join(' and ')} clash with a prefix already chosen: change it in Settings › Document numbering before its first number`,
				]
			: []),
		...(settings && !settings.success ? ['the saved numbering settings cannot be read'] : []),
	].join('; ');
}
