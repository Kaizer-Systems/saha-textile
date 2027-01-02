import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoPurchaseReturnRepository,
	MongoSearchOutboxRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	type PurchaseEntry,
	type PurchaseReturn,
	PurchaseReturnUndoWrite,
	PurchaseReturnUpdate,
	PurchaseReturnWrite,
	PurchaseReturnWriteOffWrite,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseReturnUndoService } from '../src/purchasing/purchase-return-undo.service';
import { PurchaseReturnWriteOffService } from '../src/purchasing/purchase-return-write-off.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import {
	bootOn,
	type Books,
	canRun,
	gstin,
	key,
	OWNER_ID,
	owner,
	refusal,
	rs,
	service,
	shutDown,
} from './accuracy/boot';
import { type Bought, buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { nothingOfItStays } from './accuracy/line-with-step';
import { oneStore, supplierOf } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * Pieces the goods check kept out (damaged, or never came) have two ends: the return is sent, or the supplier will not
 * take them back and their cost is written off. Until one of the two, their cost stands in Stock in hand with no pieces
 * behind it, so the draft can't be deleted or emptied. Sarees of ₹1,000 at 5% GST, from a supplier of the same State and
 * of another.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s35_refused_test pnpm --filter @saha-textile/api exec vitest run --fsModuleCache=false test/goods-check-returns-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s35_refused_test';
const { tant, banarasi, kurta } = CATALOGUE;
const LOSS = 'Stock lost, damaged and written off';

describe.skipIf(!canRun())('pieces the goods check kept out', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	const suppliers = { local: '', delhi: '' };
	/** Today in India, where the books are kept: before 05:30 it is still yesterday in UTC. */
	const today = () => istDay(new Date());
	const returns = () => service(app, PurchaseReturnsService);
	const writeOffs = () => service(app, PurchaseReturnWriteOffService);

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
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const bought = async (
		number: string,
		from: keyof typeof suppliers,
		line: Omit<Bought, 'unitPriceINR'>,
	): Promise<{ entry: PurchaseEntry; draft: PurchaseReturn }> => {
		const { entry } = await buy(app, {
			supplierId: suppliers[from],
			locationId: storeId,
			number,
			date: '2026-12-10',
			lines: [{ unitPriceINR: 1_000, ...line }],
		});
		const { items } = await returns().list({ filter: 'draft', page: 1, pageSize: 50 });
		return { entry, draft: items.find((doc) => doc.purchaseEntryId === entry.id) as PurchaseReturn };
	};
	const body = (doc: PurchaseReturn) =>
		PurchaseReturnWriteOffWrite.parse({ reason: 'They refused to take them', version: doc.version });
	const edit = (doc: PurchaseReturn, over: Record<string, unknown>) =>
		returns().update(
			doc.id,
			PurchaseReturnUpdate.parse({
				purchaseEntryId: doc.purchaseEntryId,
				locationId: doc.locationId,
				kind: doc.kind,
				reason: doc.reason,
				lines: doc.lines.map(({ entryLineId, quantity }) => ({ entryLineId, quantity })),
				version: doc.version,
				...over,
			}),
			OWNER_ID,
			owner,
		);
	const voidEntry = (entry: PurchaseEntry) =>
		service(app, PurchaseEntriesService).void(entry.id, { reason: 'Typed twice by mistake' }, OWNER_ID);
	/** What each ledger of a purchase moved by, in paise, leaving out the ones that stayed. */
	const moved = async (work: () => Promise<unknown>): Promise<Record<string, number>> => {
		const before = await books.trial(today());
		await work();
		const after = await books.trial(today());
		const names = new Set([...Object.keys(before), ...Object.keys(after)]);
		return Object.fromEntries(
			[...names].map((name) => [name, (after[name] ?? 0) - (before[name] ?? 0)] as const).filter(([, by]) => by),
		);
	};

	it('stay on the draft the check made: no other lines or place, and no delete', async () => {
		const { draft } = await bought('PW-1', 'local', { variantId: tant.variantId, quantity: 10, good: 8 });
		expect(draft).toMatchObject({ origin: 'goods_check', kind: 'return_goods', taxableINR: 2_000 });
		const [line] = draft.lines;
		expect(await refusal(edit(draft, { lines: [{ entryLineId: line?.entryLineId as string, quantity: 1 }] }))).toBe(
			'goods_check_lines_fixed',
		);
		expect(await refusal(edit(draft, { reason: 'short_supplied' }))).toBe('return_pieces_arrived');
		expect(await refusal(returns().remove(draft.id, OWNER_ID))).toBe('goods_check_return_stays');
		const saved = await edit(draft, { reason: 'wrong_item', noteToSupplier: 'Two of another design' });
		expect(saved).toMatchObject({
			reason: 'wrong_item',
			noteToSupplier: 'Two of another design',
			lines: draft.lines,
			totalINR: draft.totalINR,
		});
	}, 60_000);

	it('written off: their cost to Stock loss and their CGST and SGST taken back, once for two presses; and undone', async () => {
		const { entry, draft } = await bought('PW-2', 'local', {
			variantId: banarasi.variantId,
			quantity: 10,
			good: 8,
		});
		expect(await writeOffs().checks(draft.id, true)).toMatchObject({
			booksOpen: true,
			allowed: true,
			valueINR: 2_000,
			inputTaxINR: 100,
			entries: [],
		});
		const written = {
			'Stock in hand': -rs(2_000),
			[LOSS]: rs(2_100),
			'Input CGST': -rs(50),
			'Input SGST': -rs(50),
		};
		expect(
			await moved(async () => {
				const presses = await Promise.allSettled(
					[1, 2].map(() => writeOffs().writeOff(draft.id, body(draft), owner)),
				);
				expect(presses.filter((press) => press.status === 'fulfilled')).toHaveLength(1);
			}),
		).toEqual(written);
		const off = await returns().get(draft.id);
		expect(off).toMatchObject({ status: 'cancelled', writeOff: { valueINR: 2_000, inputTaxINR: 100 } });
		expect(off.writeOff?.voucherNumbers).toHaveLength(2);
		// GSTR-3B lists input tax taken back by its source.
		expect(
			await getMongoose()
				.connection.collection('journalVouchers')
				.countDocuments({ 'source.id': draft.id, 'source.type': 'purchaseItcReversal', 'source.number': null }),
		).toBe(1);
		// The supplier is still owed the whole bill, and the bill can't be voided from under the write-off.
		const kept = await service(app, PurchaseEntriesService).get(entry.id, owner);
		expect(kept).toMatchObject({ creditedINR: 0, status: 'posted' });
		expect(await refusal(voidEntry(entry))).toBe('void_return_written_off');
		expect(await refusal(writeOffs().writeOff(draft.id, body(off), owner))).toBe('return_already_written_off');

		const back = Object.fromEntries(Object.entries(written).map(([name, by]) => [name, -by]));
		expect(await moved(() => writeOffs().undo(draft.id, body(off), owner))).toEqual(back);
		const again = await returns().get(draft.id);
		expect(again).toMatchObject({ status: 'draft', writeOff: null });
		// Written off a second time, it posts entries of its own.
		expect(await moved(() => writeOffs().writeOff(draft.id, body(again), owner))).toEqual(written);
	}, 90_000);

	it('of another State give their IGST back as IGST, and missing pieces stay claimed when written off', async () => {
		const { entry, draft } = await bought('DT-1', 'delhi', { variantId: kurta.variantId, quantity: 5, missing: 2 });
		expect(draft).toMatchObject({ origin: 'goods_check', kind: 'short_supply' });
		expect(await moved(() => writeOffs().writeOff(draft.id, body(draft), owner))).toEqual({
			'Stock in hand': -rs(2_000),
			[LOSS]: rs(2_100),
			'Input IGST': -rs(100),
		});
		const [line] = await returns().returnable(entry.id, 'short_supply', null, null, storeId);
		expect(line).toMatchObject({ freeToReturn: 0 });
	}, 60_000);

	it('of a return sent and then cancelled can still be written off, and undoing that leaves it cancelled', async () => {
		const { draft } = await bought('PW-3', 'local', { variantId: tant.variantId, quantity: 4, good: 3 });
		const sent = await returns().send(
			draft.id,
			{ courier: null, docket: null, requestKey: `send-${key()}` },
			OWNER_ID,
			owner,
		);
		expect(await refusal(writeOffs().writeOff(sent.id, body(sent), owner))).toBe('return_write_off_not_allowed');
		const cancelled = await service(app, PurchaseReturnUndoService).undo(
			sent.id,
			PurchaseReturnUndoWrite.parse({ how: 'never_left', reason: 'Not collected', version: sent.version }),
			owner,
		);
		const off = await writeOffs().writeOff(cancelled.id, body(cancelled), owner);
		expect(off).toMatchObject({ status: 'cancelled', number: sent.number, writeOff: { valueINR: 1_000 } });
		const undone = await writeOffs().undo(off.id, body(off), owner);
		expect(undone).toMatchObject({
			status: 'cancelled',
			writeOff: null,
			cancellation: { reason: 'Not collected' },
		});
	}, 90_000);

	it('are named when a return typed by hand would take good pieces too, until the person has seen it (F-10)', async () => {
		const { entry, draft } = await bought('PW-4', 'local', { variantId: tant.variantId, quantity: 6, good: 5 });
		const byHand = (acceptedCheckReturnIds: string[]) =>
			returns().create(
				PurchaseReturnWrite.parse({
					purchaseEntryId: entry.id,
					locationId: storeId,
					reason: 'damaged_on_arrival',
					lines: [{ entryLineId: entry.lines[0]?.lineId, quantity: 1 }],
					acceptedCheckReturnIds,
				}),
				OWNER_ID,
				owner,
			);
		expect(await refusal(byHand([]))).toBe('goods_check_return_open');
		const typed = await byHand([draft.id]);
		const sent = await returns().send(
			typed.id,
			{ courier: null, docket: null, requestKey: `send-${key()}` },
			OWNER_ID,
			owner,
		);
		expect(sent.status).toBe('sent');
	}, 60_000);

	it('leave with a void of their entry or stay with it, and the shop’s search is asked for in each stock step', async () => {
		const { entry, draft } = await bought('PW-5', 'local', { variantId: kurta.variantId, quantity: 6, good: 5 });
		/** The server stops as the step asks for the shop's search entry: the stock itself doesn't move either. */
		const askedInside = (step: () => Promise<unknown>) =>
			nothingOfItStays([MongoSearchOutboxRepository.prototype, 'requestStockMoved'], step);
		const typed = await returns().create(
			PurchaseReturnWrite.parse({
				purchaseEntryId: entry.id,
				locationId: storeId,
				reason: 'damaged_on_arrival',
				lines: [{ entryLineId: entry.lines[0]?.lineId, quantity: 1 }],
				acceptedCheckReturnIds: [draft.id],
			}),
			OWNER_ID,
			owner,
		);
		const send = () =>
			returns().send(typed.id, { courier: null, docket: null, requestKey: `send-${key()}` }, OWNER_ID, owner);
		await askedInside(send);
		const sent = await send();
		const undo = () =>
			service(app, PurchaseReturnUndoService).undo(
				sent.id,
				PurchaseReturnUndoWrite.parse({ how: 'never_left', reason: 'Not collected', version: sent.version }),
				owner,
			);
		await askedInside(undo);
		await undo();

		// The entry is voided with its draft or not at all.
		await askedInside(() => voidEntry(entry));
		await nothingOfItStays([MongoPurchaseReturnRepository.prototype, 'remove'], () => voidEntry(entry));
		expect(await returns().get(draft.id)).toMatchObject({ status: 'draft' });
		expect(await voidEntry(entry)).toMatchObject({ status: 'void' });
		expect(await refusal(returns().get(draft.id))).toBe('purchase_return_not_found');
	}, 90_000);
});
