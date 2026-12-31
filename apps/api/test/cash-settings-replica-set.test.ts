import { MongoCashRepository } from '@saha-textile/adapters-db-mongo';
import { type CashBoxWrite, CashSettingsWrite, LocationWrite, OpenSheetWrite } from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CashService } from '../src/cash/cash.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { bootOn, canRun, count, owner, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('cash_problem_');

/**
 * Settings › Cash boxes on the real books, saved whole or not at all: a Save that is refused or stops on its way leaves
 * no box and no changed name behind, and the next press makes each box, and its ledger, once.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_cash_settings_test pnpm --filter @saha-textile/api exec vitest run test/cash-settings-replica-set.test.ts
 */
const DATABASE = 'saha_textile_cash_settings_test';

describe.skipIf(!canRun())('cash boxes saved together', () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let otherId = '';

	beforeAll(async () => {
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
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => shutDown(app));

	const cash = () => service(app, CashService);
	const box = (name: string, over: Partial<CashBoxWrite> = {}) => ({
		name,
		locationId: storeId,
		kind: 'day_sheet',
		floatPaise: 0,
		countedBy: 'cashier',
		reviewedBy: 'location_manager',
		...over,
	});
	/** The page's Save: the boxes there are, as they stand or changed, then the new ones. */
	const save = async (boxes: unknown[]) => {
		const { settings } = await cash().settingsView();
		return cash().saveSettings(
			CashSettingsWrite.parse({ boxes, denominations: settings.denominations, rules: settings.rules }),
			OWNER_ID,
		);
	};
	const names = async () => (await cash().settingsView()).boxes.map(({ name }) => name);
	/** The ledgers of the chart whose name begins so, and whether each is a box's own. */
	const ledgers = async (name: string) => {
		const used = new Set((await cash().settingsView()).boxes.map(({ ledgerId }) => ledgerId));
		const { ledgers: all } = await service(app, LedgerService).chart();
		return all.filter((ledger) => ledger.name.startsWith(name)).map(({ id }) => used.has(id));
	};

	it('saves no box when a later one is refused, and each once at the next press', async () => {
		const refused = [box('Counter till'), box('Small cash', { locationId: 'loc_gone' })];
		expect(await refusal(save(refused))).toBe('location_unknown');
		const between = await names();
		await save([box('Counter till'), box('Small cash')]);
		expect([between, await names()]).toEqual([[], ['Counter till', 'Small cash']]);
		expect([await ledgers('Counter till'), await ledgers('Small cash')]).toEqual([[true], [true]]);
	});

	it('saves nothing when it stops at its end, and uses the ledgers it left at the next press', async () => {
		const { boxes } = await cash().settingsView();
		const write = [...boxes.map((row) => ({ ...row, name: `${row.name} 2` })), box('Weekend till')];
		vi.spyOn(MongoCashRepository.prototype, 'saveSettings').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(save(write)).rejects.toThrow('the server stopped');
		const between = [await names(), await ledgers('Counter till 2')];
		await save(write);
		expect([between, await names()]).toEqual([
			[boxes.map(({ name }) => name), []],
			[...boxes.map(({ name }) => `${name} 2`), 'Weekend till'],
		]);
		expect([await ledgers('Counter till'), await ledgers('Weekend till')]).toEqual([[true], [true]]);
	});

	it('refuses to move a box whose sheet is open, and saves nothing else with it', async () => {
		const { boxes } = await cash().settingsView();
		const till = boxes.find(({ name }) => name.startsWith('Counter till'));
		await cash().open(OpenSheetWrite.parse({ boxId: till?.id, count: count(0) }), owner);
		const moved = boxes.map((row) => (row.id === till?.id ? { ...row, locationId: otherId } : row));
		expect(await refusal(save([box('Fair till'), ...moved]))).toBe('cash_box_has_open_sheet');
		expect(await names()).toEqual(boxes.map(({ name }) => name));
	});
});
