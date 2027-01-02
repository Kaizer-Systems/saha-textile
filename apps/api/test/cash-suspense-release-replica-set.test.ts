import { JournalVoucherModel, MongoCashRepository } from '@saha-textile/adapters-db-mongo';
import { CashCountWrite, CashSettingsWrite, CashSettleWrite, OpenSheetWrite } from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CashService } from '../src/cash/cash.service';
import { bootOn, canRun, count, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { oneStore } from './accuracy/one-store';

/**
 * Unexplained cash let go to other income once its days are up, on the real books: two runs at the same moment (the timed
 * job and the button, or two copies), a stop between the entry and the sheet, and one sheet that can't go beside one that
 * can. Each excess goes once, with its entry and its sheet saved together.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_cash_release_test pnpm --filter @saha-textile/api exec vitest run test/cash-suspense-release-replica-set.test.ts
 */
const DATABASE = 'saha_textile_cash_release_test';

describe.skipIf(!canRun())('unexplained cash let go to other income', () => {
	let app: NestFastifyApplication;
	/** The two tills' sheets of the case, each closed with ₹500 nobody can explain. */
	let sheetIds: string[] = [];
	let month = 5;

	beforeAll(async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T06:00:00.000Z') });
		app = await bootOn(DATABASE);
		const { storeId } = await oneStore(app, '2026-04-01');
		cash().onModuleInit();
		const { settings } = await cash().settingsView();
		const { denominations, rules, updatedAt: expectedUpdatedAt } = settings;
		const boxes = ['Till one', 'Till two'].map((name) => ({
			name,
			locationId: storeId,
			kind: 'day_sheet',
			floatPaise: 0,
			countedBy: 'cashier',
			reviewedBy: 'location_manager',
		}));
		const write = CashSettingsWrite.parse({ boxes, denominations, rules, expectedUpdatedAt });
		await cash().saveSettings(write, OWNER_ID);
	}, 180_000);
	/** Each case has a month of its own: the excess is found on its first day, and its days are up a good month later. */
	beforeEach(async () => {
		month += 1;
		vi.setSystemTime(new Date(`2026-0${month}-01T06:00:00.000Z`));
		sheetIds = [];
		for (const box of (await cash().settingsView()).boxes) {
			// The cash of the case before stays in the till, and is counted with this one's.
			const inBox = (await cash().bookOf(box)) / 100;
			const { sheet } = await cash().open(OpenSheetWrite.parse({ boxId: box.id, count: count(inBox) }), owner);
			for (let time = 0; time < 2; time += 1)
				await cash().count(sheet.id, CashCountWrite.parse(count(inBox + 500)), owner);
			await cash().submitDifference(sheet.id, owner);
			const { version } = (await cash().view(sheet.id, owner)).sheet;
			const write = CashSettleWrite.parse({ how: 'excess_suspense', note: 'Unknown', version });
			await cash().settle(sheet.id, write, owner);
			sheetIds.push(sheet.id);
		}
		vi.setSystemTime(new Date(`2026-0${month + 1}-15T06:00:00.000Z`));
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await shutDown(app);
		vi.useRealTimers();
	});

	const cash = () => service(app, CashService);
	/** Of each sheet of the case: how many entries let its excess go, and whether the sheet keeps that very entry. */
	const gone = async () => {
		const found: { entries: number; kept: boolean }[] = [];
		for (const id of sheetIds) {
			const entries = await JournalVoucherModel.find({
				'source.type': 'cashSuspenseRelease',
				'source.id': id,
			}).lean<{ _id: string }[]>();
			const { sheet } = await cash().view(id, owner);
			found.push({
				entries: entries.length,
				kept: !!entries[0] && sheet.settlement?.releaseVoucherId === String(entries[0]._id),
			});
		}
		return found;
	};
	const once = { entries: 1, kept: true };
	const waits = { entries: 0, kept: false };

	it('goes once when two runs start at the same moment', async () => {
		const answers = await Promise.all([cash().releaseSuspense(), cash().releaseSuspense()]);
		expect(answers.flatMap(({ failed }) => failed)).toEqual([]);
		expect(answers.reduce((sum, { released }) => sum + released, 0)).toBe(2);
		expect(await gone()).toEqual([once, once]);
	});

	it('finds nothing left when another run lets it go while this one is in its step', async () => {
		let other: unknown;
		meanwhile(MongoCashRepository.prototype, 'sheet', 'after', async () => {
			other = await cash().releaseSuspense();
		});
		expect(await cash().releaseSuspense()).toEqual({ released: 0, failed: [] });
		expect(other).toEqual({ released: 2, failed: [] });
		expect(await gone()).toEqual([once, once]);
	});

	it('leaves no entry when it stops before the sheet is saved, lets the other sheet go, and takes the first the next time', async () => {
		vi.spyOn(MongoCashRepository.prototype, 'saveSheet').mockRejectedValueOnce(new Error('the server stopped'));
		expect(await cash().releaseSuspense()).toEqual({
			released: 1,
			failed: [expect.stringMatching(/^Till (one|two), 2026-08-01: the server stopped$/)],
		});
		expect(await gone()).toEqual(expect.arrayContaining([once, waits]));
		expect(await cash().releaseSuspense()).toEqual({ released: 1, failed: [] });
		expect(await gone()).toEqual([once, once]);
	});
});
