import { MongoCashRepository } from '@saha-textile/adapters-db-mongo';
import { CashBox, CashCountWrite, CashSettingsWrite, LocationWrite, OpenSheetWrite } from '@saha-textile/contracts';
import type { TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CashAccess, CashService } from '../src/cash/cash.service';
import { TRANSACTION_MANAGER } from '../src/infra/tokens';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { bootOn, canRun, count, owner, OWNER_ID, refusal, rs, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { oneStore } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('cash_problem_');

/**
 * A cash sheet opened, counted or closed at the very moment something else happens to its box, on the real books: the box
 * moves to another location, cash comes in, or an entry is reversed. The other person's step starts in the middle of the
 * first; where one has to wait for the other it does, and is judged on what the first left.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_cash_moment_test pnpm --filter @saha-textile/api exec vitest run test/cash-sheet-moment-replica-set.test.ts
 */
const DATABASE = 'saha_textile_cash_moment_test';

describe.skipIf(!canRun())('a cash sheet, and what happens to its box at that moment', () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let otherId = '';
	let boxId = '';
	let bankId = '';

	beforeAll(async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-09T06:00:00.000Z') });
		app = await bootOn(DATABASE);
		({ storeId, bankId } = await oneStore(app, '2026-04-01'));
		// Started as the running app starts it: a voucher then writes its line on the box's sheet.
		cash().onModuleInit();
		const other = LocationWrite.parse({
			name: 'Second store',
			shortCode: 'TWO',
			store: true,
			address: '5 Rashbehari Avenue',
			pin: '700019',
			stateCode: '19',
			city: 'Kolkata',
		});
		otherId = (await service(app, LocationsService).create(other, OWNER_ID)).id;
	}, 180_000);
	/** Each case has a box, and a day, of its own. */
	let day = 9;
	beforeEach(async () => {
		vi.setSystemTime(new Date(`2026-06-${++day}T06:00:00.000Z`));
		const { boxes } = await save((rows) => [
			...rows,
			{
				name: `Till ${day}`,
				locationId: storeId,
				kind: 'day_sheet',
				floatPaise: 0,
				countedBy: 'cashier',
				reviewedBy: 'location_manager',
			},
		]);
		boxId = boxes.find(({ name }) => name === `Till ${day}`)?.id ?? '';
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await shutDown(app);
		vi.useRealTimers();
	});

	const cash = () => service(app, CashService);
	/** Settings › Cash boxes › Save, with the rows changed. */
	async function save(change: (rows: object[]) => object[]) {
		const { settings, boxes } = await cash().settingsView();
		const { updatedAt: expectedUpdatedAt, ...kept } = settings;
		const write = CashSettingsWrite.parse({ ...kept, boxes: change(boxes), expectedUpdatedAt });
		return cash().saveSettings(write, OWNER_ID);
	}
	const move = () =>
		save((rows) =>
			rows.map((row) => ({ ...row, ...('id' in row && row.id === boxId && { locationId: otherId }) })),
		);
	const open = () => cash().open(OpenSheetWrite.parse({ boxId, count: count(0) }), owner);
	const inStep = (work: (context: TransactionContext) => Promise<unknown>) =>
		app.get<TransactionManagerPort>(TRANSACTION_MANAGER, { strict: false }).withTransaction(work);
	/** An entry of the day between the bank and the box: cash in, or out of it with a minus. */
	const entry = (box: CashBox | undefined, rupees: number, id: string) => ({
		date: `2026-06-${day}`,
		kind: 'contra' as const,
		narration: rupees > 0 ? 'Cash from the bank' : 'Cash to the bank',
		lines: [
			{
				ledger: { id: box?.ledgerId ?? '' },
				...(rupees > 0 ? { debitPaise: rs(rupees) } : { creditPaise: rs(-rupees) }),
				locationId: storeId,
			},
			{
				ledger: { id: bankId },
				...(rupees > 0 ? { creditPaise: rs(rupees) } : { debitPaise: rs(-rupees) }),
				locationId: storeId,
			},
		],
		source: { type: 'bankLine' as const, id, number: id },
		idempotencyKey: `bankLine:${id}`,
	});
	const theBox = async () => (await cash().settingsView()).boxes.find(({ id }) => id === boxId);
	const post = (posting: ReturnType<typeof entry>, context: TransactionContext) =>
		service(app, LedgerService).post(posting, context, OWNER_ID);
	/** ₹500 taken out of the bank into the box. */
	const cashIn = async () => {
		const box = await theBox();
		await inStep((context) => post(entry(box, 500, `bl_${day}`), context));
	};
	/** The same ₹500 turned round. */
	const cashBack = () =>
		inStep((context) =>
			service(app, LedgerService).reverseByKey(
				`bankLine:bl_${day}`,
				{ date: `2026-06-${day}`, reason: 'Typed twice', idempotencyKey: `undo:bl_${day}` },
				context,
				OWNER_ID,
			),
		);
	/** Counted in the afternoon; the sheet was opened in the morning. */
	const counted = (id: string, rupees: number) => {
		vi.setSystemTime(new Date(`2026-06-${day}T12:00:00.000Z`));
		return cash().count(id, CashCountWrite.parse(count(rupees)), owner);
	};
	/** The sheet's lines, and whether they add up to what it says should be in the box: now, or when it was closed. */
	const onSheet = async (id: string) => {
		const { sheet, rows, expectedPaise } = await cash().view(id, owner);
		const lines = rows.flatMap(({ inPaise, outPaise }) =>
			inPaise || outPaise ? [(inPaise ?? 0) - (outPaise ?? 0)] : [],
		);
		return { status: sheet.status, lines, addsUp: lines.reduce((sum, line) => sum + line, 0) === expectedPaise };
	};
	/** Starts the other person's step in the middle of this one. It may have to wait: this one goes on after half a second. */
	const inTheMiddleOf = (method: 'box' | 'openSheet' | 'sheetOn' | 'sheet', work: () => Promise<unknown>) => {
		let begun: Promise<unknown> = Promise.resolve();
		meanwhile(MongoCashRepository.prototype, method, 'after', () => {
			begun = work();
			return Promise.race([begun, new Promise((goOn) => setTimeout(goOn, 500))]);
		});
		return () => begun;
	};

	it('opens the sheet at the location the box has just moved to', async () => {
		const other = inTheMiddleOf('box', move);
		const { sheet, box } = await open();
		await other();
		expect([sheet.locationId, box.locationId]).toEqual([otherId, otherId]);
	});

	it('opens the sheet at the new location when the box is being moved', async () => {
		const other = inTheMiddleOf('openSheet', open);
		await move();
		await other();
		const { sheet, box } = await cash().today(boxId, owner);
		expect([sheet?.sheet.locationId, box.locationId]).toEqual([otherId, otherId]);
	});

	it('refuses to move the box when its sheet is just being opened', async () => {
		const other = inTheMiddleOf('sheetOn', move);
		const { sheet } = await open();
		expect(await refusal(other())).toBe('cash_box_has_open_sheet');
		const { box } = await cash().today(boxId, owner);
		expect([sheet.locationId, box.locationId]).toEqual([storeId, storeId]);
	});

	it('has the cash that came in while it was opened', async () => {
		const other = inTheMiddleOf('sheetOn', cashIn);
		const { sheet } = await open();
		await other();
		expect(await onSheet(sheet.id)).toEqual({ status: 'open', lines: [rs(500)], addsUp: true });
	});

	it('is counted again when cash came in during the count', async () => {
		const { sheet } = await open();
		const other = inTheMiddleOf('sheet', cashIn);
		const answer = await counted(sheet.id, 0);
		await other();
		expect(answer.result).toBe('count_again');
		expect(await onSheet(sheet.id)).toEqual({ status: 'open', lines: [rs(500)], addsUp: true });
		expect((await counted(sheet.id, 500)).result).toBe('closed');
	});

	it('is counted again when an entry was reversed during the count', async () => {
		const { sheet } = await open();
		await cashIn();
		const other = inTheMiddleOf('sheet', cashBack);
		const answer = await counted(sheet.id, 500);
		await other();
		expect(answer.result).toBe('count_again');
		expect(await onSheet(sheet.id)).toEqual({ status: 'open', lines: [rs(500), -rs(500)], addsUp: true });
	});

	it('is not closed with a difference that an entry made at that moment explains', async () => {
		const { sheet } = await open();
		await counted(sheet.id, 500);
		await counted(sheet.id, 500);
		const other = inTheMiddleOf('sheet', cashIn);
		expect(await refusal(cash().submitDifference(sheet.id, owner))).toBe('cash_count_matches');
		await other();
		expect(await onSheet(sheet.id)).toEqual({ status: 'open', lines: [rs(500)], addsUp: true });
	});

	it('takes cash in and pays cash out at the same moment, each of them once', async () => {
		const { sheet } = await open();
		await cashIn();
		const box = CashBox.parse(await theBox());
		const access = { manager: true } as CashAccess;
		// A payment takes the box's turn first and the month's with its entry; cash that comes in, the other way round.
		const steps = [1, 2, 3, 4].flatMap((nth) => [
			() => inStep((context) => post(entry(box, 100, `in_${day}_${nth}`), context)),
			() =>
				inStep(async (context) => {
					await cash().takeFromBox(box, rs(50), access, context);
					await post(entry(box, -50, `out_${day}_${nth}`), context);
				}),
		]);
		await Promise.all(steps.map((step) => step()));
		const { lines, addsUp } = await onSheet(sheet.id);
		expect([lines.sort((a, b) => a - b), addsUp]).toEqual([
			[...Array(4).fill(-rs(50)), ...Array(4).fill(rs(100)), rs(500)],
			true,
		]);
		expect(await cash().bookOf(box)).toBe(rs(700));
	});
});
