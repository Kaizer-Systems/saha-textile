import { MongoCashRepository } from '@saha-textile/adapters-db-mongo';
import { CashSettingsWrite, LocationWrite, OpenSheetWrite } from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CashService } from '../src/cash/cash.service';
import { LocationsService } from '../src/locations/locations.service';
import { bootOn, canRun, count, owner, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { oneStore } from './accuracy/one-store';

/**
 * A cash sheet opened at the very moment its box moves to another location, on the real books. The other person's step
 * starts in the middle of the first; where one has to wait for the other it does, and is judged on what the first left.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_cash_moment_test pnpm --filter @saha-textile/api exec vitest run test/cash-sheet-moment-replica-set.test.ts
 */
const DATABASE = 'saha_textile_cash_moment_test';

describe.skipIf(!canRun())('a cash sheet opened while its box moves', () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let otherId = '';
	let boxId = '';

	beforeAll(async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-09T06:00:00.000Z') });
		app = await bootOn(DATABASE);
		({ storeId } = await oneStore(app, '2026-04-01'));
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
		const { denominations, rules } = settings;
		return cash().saveSettings(CashSettingsWrite.parse({ boxes: change(boxes), denominations, rules }), OWNER_ID);
	}
	const move = () =>
		save((rows) =>
			rows.map((row) => ({ ...row, ...('id' in row && row.id === boxId && { locationId: otherId }) })),
		);
	const open = () => cash().open(OpenSheetWrite.parse({ boxId, count: count(0) }), owner);
	/** Starts the other person's step in the middle of this one. It may have to wait: this one goes on after half a second. */
	const inTheMiddleOf = (method: 'box' | 'openSheet' | 'sheetOn', work: () => Promise<unknown>) => {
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
});
