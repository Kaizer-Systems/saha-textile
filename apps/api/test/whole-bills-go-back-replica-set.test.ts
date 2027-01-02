import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import {
	GstRegistrationWrite,
	type PurchaseEntry,
	type PurchaseReturn,
	PurchaseReturnUndoWrite,
	PurchaseReturnWrite,
} from '@saha-textile/contracts';
import { HSN_RATES, istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CompanyService } from '../src/company/company.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseReturnUndoService } from '../src/purchasing/purchase-return-undo.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import { bootOn, type Books, canRun, gstin, key, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { buy, type TypedBill } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { ONE_STORE_GSTIN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * Suppliers' bills that go back whole, a part at a time, on the whole API and a real replica set: with freight at a rate
 * of its own, to a supplier of another State, by a business under composition, as a claim for pieces that never came,
 * with a return undone and sent again, and two sent at the same moment. In the end the returns are the bill in every
 * column, nothing is owed on it, and no ledger has moved. The sums of the kind are swept in core
 * (`what-a-bill-gives-back.test.ts`).
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/whole-bills-go-back-replica-set.test.ts
 */
const DATABASE = 'saha_textile_whole_bills_go_back_test';
const { tant, banarasi, kurta } = CATALOGUE;
const COLUMNS = ['cgstINR', 'sgstINR', 'igstINR', 'totalINR'] as const;
const sum = (amounts: readonly number[]) => amounts.reduce((total, one) => total + Math.round(one * 100), 0) / 100;
/** The two rates of the dated rule data goods and freight are at: the lowest of a fabric, and the highest. */
const RATES = HSN_RATES.entries.map((entry) => entry['ratePercent'] as number).sort((a, b) => a - b);
const LOW = RATES[0] as number;
const HIGH = RATES.at(-1) as number;

interface Bill {
	of: string;
	from: 'local' | 'delhi';
	lines: TypedBill['lines'];
	freightINR?: number;
	/** What goes back: of each line so many, one return for each row, sent in this order. */
	back: number[][];
	/** All drafts are made before the first is sent. */
	drafted?: true;
	/** This return is undone after it was sent, and made again. */
	undone?: number;
	/** The first two are sent at the same moment. */
	atOnce?: true;
}
const line = (item: { variantId: string }, quantity: number, unitPriceINR: number, over = {}) => ({
	variantId: item.variantId,
	quantity,
	unitPriceINR,
	gstRatePct: LOW,
	...over,
});
const BILLS: Bill[] = [
	{ of: '3 × ₹33.33, piece by piece', from: 'local', lines: [line(tant, 3, 33.33)], back: [[1], [1], [1]] },
	{
		of: '7 × ₹142.87 with freight at a higher rate, in parts',
		from: 'local',
		lines: [line(tant, 7, 142.87)],
		freightINR: 100,
		back: [[2], [1], [3], [1]],
	},
	{
		of: 'two rates and freight, mixed in each return, drafted together',
		from: 'local',
		lines: [line(tant, 4, 249.99), line(kurta, 3, 2_777.77, { gstRatePct: HIGH })],
		freightINR: 333.33,
		back: [
			[1, 1],
			[2, 1],
			[1, 1],
		],
		drafted: true,
	},
	{
		of: 'another State, drafted together',
		from: 'delhi',
		lines: [line(banarasi, 3, 1_234.57)],
		freightINR: 50.5,
		back: [[1], [1], [1]],
		drafted: true,
	},
	{
		of: 'a return undone and sent again',
		from: 'local',
		lines: [line(tant, 3, 99.99)],
		freightINR: 10,
		back: [[1], [1], [1]],
		undone: 1,
	},
	{
		of: 'two sent at the same moment',
		from: 'local',
		lines: [line(banarasi, 3, 999.95)],
		freightINR: 70,
		back: [[1], [1], [1]],
		drafted: true,
		atOnce: true,
	},
	{
		of: 'two pieces that never came, claimed first',
		from: 'local',
		lines: [line(tant, 5, 66.67, { missing: 2 })],
		freightINR: 25,
		back: [[1], [2]],
	},
];

describe.skipIf(!canRun())('suppliers’ bills that go back whole', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let billDate = '2026-12-10';
	let count = 0;
	const suppliers = { local: '', delhi: '' };
	const today = () => istDay(new Date());
	const returns = () => service(app, PurchaseReturnsService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId } = await oneStore(app, '2026-04-01'));
		await addCatalogue();
		const registered = (name: string, pan: string, stateCode: string) =>
			supplierOf(app, name, { kind: 'regular', gstin: gstin(stateCode, pan), pan, stateCode });
		suppliers.local = (await registered('Phulia Weavers', 'AAACP1234A', '19')).id;
		suppliers.delhi = (await registered('Delhi Textiles', 'AAACD1234A', '07')).id;
	}, 180_000);
	afterAll(async () => {
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const drafted = (entry: PurchaseEntry, quantities: readonly number[]) =>
		returns().create(
			PurchaseReturnWrite.parse({
				purchaseEntryId: entry.id,
				locationId: storeId,
				reason: 'damaged_on_arrival',
				lines: entry.lines.flatMap(({ lineId }, at) =>
					quantities[at] ? [{ entryLineId: lineId, quantity: quantities[at] }] : [],
				),
			}),
			OWNER_ID,
			owner,
		);
	const send = ({ id }: Pick<PurchaseReturn, 'id'>) =>
		returns().send(id, { courier: null, docket: null, requestKey: `send-${key()}` }, OWNER_ID, owner);

	const wholeOf = async (bill: Bill): Promise<PurchaseEntry> => {
		const before = await books.trial(today());
		count += 1;
		const { entry } = await buy(app, {
			supplierId: suppliers[bill.from],
			locationId: storeId,
			number: `B-${count}`,
			date: billDate,
			lines: bill.lines,
			...(bill.freightINR ? { freightINR: bill.freightINR, freightGstRatePct: HIGH } : {}),
		});
		const sent = new Map<string, PurchaseReturn>();
		const sendIt = async (draft: PurchaseReturn) => {
			const done = await send(draft);
			sent.set(done.id, done);
			return done;
		};
		// The goods check made the claim for the pieces that never came.
		for (const claim of await returns().forEntry(entry.id)) await sendIt(claim);
		const drafts: PurchaseReturn[] = [];
		if (bill.drafted) for (const quantities of bill.back) drafts.push(await drafted(entry, quantities));
		let from = 0;
		if (bill.atOnce) {
			const pressed = await raceAtOnce(2, (at) => sendIt(drafts[at] as PurchaseReturn));
			expect(pressed.map(({ ok }) => ok)).toEqual([true, true]);
			from = 2;
		}
		for (let at = from; at < bill.back.length; at += 1) {
			const done = await sendIt(drafts[at] ?? (await drafted(entry, bill.back[at] as number[])));
			if (bill.undone !== at) continue;
			await service(app, PurchaseReturnUndoService).undo(
				done.id,
				PurchaseReturnUndoWrite.parse({ how: 'never_left', reason: 'Not collected', version: done.version }),
				owner,
			);
			sent.delete(done.id);
			await sendIt(await drafted(entry, bill.back[at] as number[]));
		}

		const docs = [...sent.values()];
		for (const column of COLUMNS)
			expect([column, sum(docs.map((doc) => doc[column]))]).toEqual([column, entry.totals[column]]);
		// The value before GST holds the freight's, which the bill states apart.
		expect(sum(docs.map((doc) => doc.taxableINR))).toBe(sum([entry.totals.linesINR, entry.totals.freightINR]));
		for (const doc of docs) {
			expect(sum([doc.taxableINR, doc.cgstINR, doc.sgstINR, doc.igstINR])).toBe(doc.totalINR);
			expect(sum(doc.lines.map(({ totalINR }) => totalINR))).toBe(doc.totalINR);
		}
		const kept = await service(app, PurchaseEntriesService).get(entry.id, owner);
		expect(kept.creditedINR).toBe(entry.totals.totalINR);
		// Nothing is in stock, claimed from the GST or owed to the supplier any more.
		const after = await books.trial(today());
		const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
		expect(names.filter((name) => (after[name] ?? 0) !== (before[name] ?? 0))).toEqual([]);
		return entry;
	};

	it.each(BILLS)('$of', async (bill) => {
		const entry = await wholeOf(bill);
		expect(entry.itcClaimable).toBe(true);
	});

	it('under composition, where the GST is part of the cost: the same bills go back whole too', async () => {
		const company = service(app, CompanyService);
		const [registration] = await company.registrations();
		await company.saveRegistration(
			'gst_one',
			GstRegistrationWrite.parse({
				gstin: ONE_STORE_GSTIN,
				legalName: 'Saha Textile (one store)',
				terms: { from: '2026-12-20', kind: 'composition', scheme: 'monthly', compositionRatePercent: 1 },
			}),
			true,
			() => 'gst_one',
			OWNER_ID,
			registration?.updatedAt,
		);
		billDate = '2026-12-21';
		for (const bill of BILLS) expect((await wholeOf(bill)).itcClaimable).toBe(false);
	}, 240_000);
});
