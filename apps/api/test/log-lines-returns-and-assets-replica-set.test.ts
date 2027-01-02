import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoBankRepository,
	MongoFixedAssetRepository,
	MongoGstReturnDraftRepository,
	MongoSupplierRepository,
} from '@saha-textile/adapters-db-mongo';
import { ExpenseBillWrite, GstOpeningWrite, GstReturnDraft } from '@saha-textile/contracts';
import { setOff } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { DeliveryBillsService } from '../src/delivery-bills/delivery-bills.service';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { GstOpeningService } from '../src/gst/gst-opening.service';
import { GstSetOffService } from '../src/gst/gst-set-off.service';
import { type Books, bootOn, canRun, owner, OWNER_ID, rs, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { ONE_STORE_GSTIN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * What stands in the books and the paper it came from are saved in one step, on the whole API and the replica set: a
 * posted bill with its equipment in the asset register, and a GST return with the entries of its set-off. The credit a
 * GSTIN's returns start from is saved with its line in the edit log. Stopped
 * between the two, neither is there, and pressed again both are, once.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_assets_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-returns-and-assets-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_assets_test';
const TODAY = '2026-11-20';
const NONE = { igst: 0, cgst: 0, sgst: 0 };

describe.skipIf(!canRun())('a paper and what it puts in the books', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let gstRegistrationId = '';
	let bankAccountId = '';
	let supplierId = '';
	const bills = () => service(app, ExpenseBillsService);
	const assets = new MongoFixedAssetRepository();
	const drafts = new MongoGstReturnDraftRepository();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T06:00:00.000Z`));
		({ books, storeId, registrationId: gstRegistrationId } = await oneStore(app, '2026-04-01'));
		bankAccountId = (await new MongoBankRepository().list())[0]?.id as string;
		supplierId = (await supplierOf(app, 'Kolkata Computers')).id;
	}, 180_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const laptop = (what: string, taxableINR: number) => ({
		expenseLedgerId: '',
		what,
		taxableINR,
		gstRatePct: 0,
		asset: { categoryKey: 'computers', putToUseOn: '2026-11-04', locationId: null },
	});
	const billOf = (billNumber: string, lines: readonly object[]) =>
		bills().create(
			ExpenseBillWrite.parse({ supplierId, billNumber, billDate: '2026-11-03', locationId: storeId, lines }),
		);
	const tags = async () => (await assets.list()).map(({ tag, name, costINR }) => [tag, name, costINR]);

	it('a bill of two laptops: stopped at the second one’s place in the register, the bill is still a draft', async () => {
		const long = `Laptop for the accounts desk, ${'with its bag and charger, '.repeat(6)}`.trim().slice(0, 200);
		const draft = await billOf('KC/1', [laptop('Laptop A', 40_000), laptop(long, 60_000)]);
		const insert = MongoFixedAssetRepository.prototype.insert;
		let saved = 0;
		vi.spyOn(MongoFixedAssetRepository.prototype, 'insert').mockImplementation(async function (
			this: MongoFixedAssetRepository,
			...args
		) {
			saved += 1;
			if (saved === 2) throw new Error('the server stopped');
			return insert.apply(this, args);
		});
		await expect(bills().post(draft.id, owner)).rejects.toThrow('the server stopped');
		vi.restoreAllMocks();
		expect([await books.trial(TODAY), await tags()]).toEqual([{}, []]);
		expect(await bills().get(draft.id)).toMatchObject({ status: 'draft', number: null, version: draft.version });

		// Pressed again, by three at once: posted once, each laptop once in the register at its cost.
		const runs = await raceAtOnce(3, () => bills().post(draft.id, owner));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		const posted = await bills().get(draft.id);
		expect(await books.trial(TODAY)).toEqual({ Computers: rs(100_000), Suppliers: rs(-100_000) });
		expect(await tags()).toEqual([
			['FA-0001', 'Laptop A', 40_000],
			['FA-0002', long, 60_000],
		]);
		expect(posted.assets?.map(({ tag, line }) => [tag, line])).toEqual([
			['FA-0001', 0],
			['FA-0002', 1],
		]);
		expect((await assets.list())[0]?.reference).toBe(`${posted.number} · Kolkata Computers`);
	});

	it('two bills of equipment posted at the same moment: every asset has a tag of its own', async () => {
		const two = await Promise.all([
			billOf('KC/2', [laptop('Laptop C', 30_000)]),
			billOf('KC/3', [laptop('Laptop D', 30_000)]),
		]);
		const runs = await raceAtOnce(2, (index: number) => bills().post(two[index]?.id as string, owner));
		expect(runs.map((run) => run.ok)).toEqual([true, true]);
		expect((await tags()).map(([tag]) => tag)).toEqual(['FA-0001', 'FA-0002', 'FA-0003', 'FA-0004']);
	});

	it('the files of a bill, and the parcels it is matched to, with their line', async () => {
		const bill = await bills().post(
			(
				await billOf('KC/4', [
					{
						expenseLedgerId: books.ledgerId('Bank charges'),
						what: 'Parcels',
						taxableINR: 500,
						gstRatePct: 0,
					},
				])
			).id,
			owner,
		);
		const attachments = [{ assetId: 'ma_1', name: 'KC-4.pdf' }];
		const { done, line } = await oneWithItsLine('expenseBill.attachments', () =>
			bills().attach(bill.id, { attachments, version: bill.version }, owner),
		);
		expect(done.attachments).toEqual(attachments);
		expect(line).toMatchObject({ entityId: bill.id, metadata: { files: ['KC-4.pdf'] } });

		const suppliers = new MongoSupplierRepository();
		const supplier = await suppliers.findById(supplierId);
		if (!supplier) throw new Error('no supplier');
		await suppliers.save({ ...supplier, deliversParcels: true });
		const parcels = service(app, DeliveryBillsService);
		const first = await oneWithItsLine('expenseBill.parcels.oneSum', () =>
			parcels.mode(bill.id, { mode: 'one_sum', version: null }, OWNER_ID),
		);
		expect(first.done.match).toMatchObject({ mode: 'one_sum', version: 0 });
		const again = await oneWithItsLine('expenseBill.parcels.itemise', () =>
			parcels.mode(bill.id, { mode: 'itemised', version: 0 }, OWNER_ID),
		);
		expect(again.done.match).toMatchObject({ mode: 'itemised', version: 1 });
	});

	it('the credit a GSTIN’s returns start from, by two at once too', async () => {
		const opening = service(app, GstOpeningService);
		const write = (cgst: number, expectedUpdatedAt: string | null) =>
			GstOpeningWrite.parse({
				gstRegistrationId,
				month: '2026-04',
				basis: 'last_return',
				lastPeriod: '2026-03',
				credit: { igst: 0, cgst, sgst: cgst },
				toReclaim: NONE,
				expectedUpdatedAt,
			});
		const { done, line } = await oneWithItsLine('gst.opening.record', () =>
			opening.record(write(4_500, null), owner),
		);
		expect(done.record).toMatchObject({ lastPeriod: '2026-03', credit: { cgst: 4_500 }, by: OWNER_ID });
		expect(line).toMatchObject({
			entityId: gstRegistrationId,
			diffs: [{ field: 'openingCredit', after: { credit: { cgst: 4_500 } } }],
		});
		// Two people with other figures at once: one is kept, and the other is told.
		const kept = async () => (await opening.view({ gstRegistrationId, month: '2026-04' })).record?.credit.cgst;
		const now = Date.now();
		const runs = await raceAtOnce(2, (index: number) =>
			opening.record(write(5_000 + index, done.record?.at ?? null), owner, new Date(now + 1_000 * (index + 1))),
		);
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(runs.find((run) => !run.ok)).toMatchObject({
			error: { response: { message: 'gst_opening_changed' } },
		});
		expect(await kept()).toBe(5_000 + runs.findIndex((run) => run.ok));
	});

	it('a GST return’s set-off, and its undoing: the entries and the return change together', async () => {
		const before = await books.trial(TODAY);
		const draft = await drafts.save(
			GstReturnDraft.parse({
				id: 'gsr_lines',
				gstRegistrationId,
				gstin: ONE_STORE_GSTIN,
				returnType: 'GSTR-3B',
				month: '2026-10',
				status: 'approved',
				summary: [],
				problems: [],
				portal: { gstin: ONE_STORE_GSTIN },
				preparedBy: OWNER_ID,
				preparedAt: `${TODAY}T05:00:00.000Z`,
				// ₹25 of each output tax, ₹9 of each credit used against it: ₹32 in cash.
				setOff: {
					...setOff({ igst: 0, cgst: 2_500, sgst: 2_500 }, { igst: 0, cgst: 900, sgst: 900 }),
					reverseChargeCash: NONE,
				},
				version: 0,
			}),
			null,
		);
		const returns = service(app, GstSetOffService);
		const stopped = async (work: () => Promise<unknown>) => {
			vi.spyOn(MongoGstReturnDraftRepository.prototype, 'save').mockRejectedValueOnce(
				new Error('the server stopped'),
			);
			await expect(work()).rejects.toThrow('the server stopped');
			vi.restoreAllMocks();
		};
		const paid = {
			'Output CGST': rs(25),
			'Output SGST': rs(25),
			'Input CGST': rs(-9),
			'Input SGST': rs(-9),
			'HDFC current account': rs(-32),
		};

		const post = () =>
			returns.post(
				draft.id,
				{ bankAccountId, paidOn: '2026-11-18', challan: 'CPIN26110001', version: draft.version },
				owner,
			);
		await stopped(post);
		expect(await books.trial(TODAY)).toEqual(before);
		expect(await drafts.get(draft.id)).toEqual(draft);
		const runs = await raceAtOnce(2, post);
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(await books.trial(TODAY)).toEqual({ ...before, ...paid });
		const posted = await drafts.get(draft.id);
		expect(posted).toMatchObject({ version: 1, challan: { number: 'CPIN26110001', amountPaise: rs(32) } });
		expect([posted?.setOffVoucherId, posted?.challanVoucherId]).not.toContain(null);

		const undo = () => returns.undo(draft.id, { reason: 'Paid from the wrong bank', version: 1 }, owner);
		await stopped(undo);
		expect(await books.trial(TODAY)).toEqual({ ...before, ...paid });
		expect(await drafts.get(draft.id)).toEqual(posted);
		await undo();
		expect(await books.trial(TODAY)).toEqual(before);
		expect(await drafts.get(draft.id)).toMatchObject({ setOffVoucherId: null, challanVoucherId: null, version: 2 });
	});
});
