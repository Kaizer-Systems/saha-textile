import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { JournalVoucherModel, PeriodLockModel } from '@saha-textile/adapters-db-mongo';
import {
	InventorySettingsWrite,
	PeriodLockWrite,
	type PurchaseEntry,
	PurchaseVoid,
	purchaseWarningKey,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { LedgerService } from '../src/ledger/ledger.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { InventorySettingsController } from '../src/purchasing/stock.controller';
import { bootOn, canRun, key, owner, OWNER_ID, principal, refusal, service, shutDown } from './accuracy/boot';
import { buy, checkedBill } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * "Books closed up to" on Settings › Purchases and stock sets the month locks of Accounts › Periods and locks, on the
 * whole API and a real database. The books began on 1 April 2026 and it is 3 December: closed up to 30 November, a bill
 * of 28 November is still written down as it is and goes into the books on 1 December.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/closed-up-to-replica-set.test.ts
 */
const TODAY = '2026-12-03';
const LATE = '2026-11-28';

describe.skipIf(!canRun())('books closed up to, on the month locks', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let supplierId = '';
	let november: PurchaseEntry;

	beforeAll(async () => {
		app = await bootOn('saha_textile_closed_up_to_test');
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', '2026-11-20');
		await addCatalogue();
		supplierId = await shop.business({}, null);
		november = (await buy(app, bill('N-1', '2026-11-18'))).entry;
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	const bill = (number: string, date: string) => ({
		supplierId,
		locationId: shop.storeId,
		number,
		date,
		lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 4, unitPriceINR: 1_000 }],
	});
	const entries = () => service(app, PurchaseEntriesService);
	const settings = () => service(app, InventorySettingsController);
	const administrator = { ...owner, administrator: true };
	const shown = () => settings().get(administrator);
	/** The page's save, as it stands when read, with what is changed on it. */
	const save = async (over: Record<string, unknown>, by = administrator) => {
		const { stepRoleLabels: _labels, canChangeSteps: _may, updatedAt, booksClosedUpTo, ...rest } = await shown();
		return settings().save(
			InventorySettingsWrite.parse({
				...rest,
				booksClosedUpTo,
				booksClosedSeen: booksClosedUpTo,
				expectedUpdatedAt: updatedAt,
				...over,
			}),
			by,
		);
	};
	const locked = async () =>
		(await PeriodLockModel.find({ state: 'locked' }).lean()).map(({ month, part }) => `${month} ${part}`).sort();
	const months = (last: number) =>
		Array.from({ length: last - 3 }, (_, at) => `2026-${String(at + 4).padStart(2, '0')}`).flatMap((month) => [
			`${month} purchases`,
			`${month} stock`,
		]);
	const post = async (id: string, bookOn?: string) =>
		entries().post(
			id,
			{
				acceptWarningCodes: (await entries().postPreview(id, owner)).warnings.map(purchaseWarningKey),
				requestKey: `post-${key()}`,
				bookOn,
			},
			owner,
		);
	const vouchersOf = async (id: string) =>
		(await JournalVoucherModel.find({ 'source.id': id }).lean())
			.map(({ date, ownDate }) => [date, ownDate ?? null])
			.sort();

	it('locks purchases and stock from the start of the books, and says so on both pages', async () => {
		expect((await shown()).booksClosedUpTo).toBeNull();
		expect((await save({ booksClosedUpTo: '2026-10-31' })).booksClosedUpTo).toBe('2026-10-31');
		expect(await locked()).toEqual(months(10));
		// A month locked on Accounts › Periods and locks moves the day of the box.
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-11'],
				parts: ['purchases', 'stock'],
				state: 'locked',
				reason: 'November closed',
			}),
			owner,
		);
		expect((await shown()).booksClosedUpTo).toBe('2026-11-30');
		expect(await locked()).toEqual(months(11));
	});

	it('takes a draft of 28 November as it is, and posts it on the first open day once that is accepted', async () => {
		const typed = await checkedBill(app, bill('N-2', LATE));
		expect(typed).toMatchObject({ status: 'checked', billDate: LATE, goodsReceivedOn: LATE });
		const before = await shop.trial(TODAY);
		expect(await refusal(post(typed.id))).toContain('period_locked');
		expect(await shop.trial(TODAY)).toEqual(before);
		const posted = await post(typed.id, '2026-12-01');
		expect(posted).toMatchObject({ status: 'posted', goodsReceivedOn: LATE });
		expect(await vouchersOf(typed.id)).toEqual([['2026-12-01', LATE]]);
		// November's own figures stay as they were closed.
		expect(await shop.trial('2026-11-30')).toEqual(before);
	});

	it('takes a draft with goods to come, and refuses to post it until their day', async () => {
		const typed = await checkedBill(app, { ...bill('D-1', TODAY), goodsReceivedOn: '2026-12-04' });
		expect(typed.goodsReceivedOn).toBe('2026-12-04');
		expect(await refusal(post(typed.id))).toBe('received_in_future');
		shop.today('2026-12-04');
		expect((await post(typed.id)).status).toBe('posted');
	});

	it('voids a bill of a closed month by an entry of today', async () => {
		const at30 = await shop.trial('2026-11-30');
		await entries().void(november.id, PurchaseVoid.parse({ reason: 'Billed to the wrong shop' }), OWNER_ID);
		expect((await vouchersOf(november.id)).map(([date]) => date)).toEqual(['2026-11-18', TODAY]);
		expect(await shop.trial('2026-11-30')).toEqual(at30);
		await shop.trial(TODAY);
	});

	it('saves the page and its locks together or not at all', async () => {
		const { heldReminderDays } = await shown();
		const other = heldReminderDays + 9;
		// The page still showed 31 October: its other figure is not saved either.
		expect(
			await refusal(
				save({ booksClosedSeen: '2026-10-31', booksClosedUpTo: '2026-09-30', heldReminderDays: other }),
			),
		).toBe('period_lock_changed');
		expect(await shown()).toMatchObject({ booksClosedUpTo: '2026-11-30', heldReminderDays });
		// Someone who may edit the settings, and isn't the Administrator, changes the figure and never the day.
		const staff = { ...principal('adm_staff_closed', ['setting.edit']), administrator: false };
		expect(await refusal(save({ booksClosedUpTo: null }, staff))).toBe('books_closed_super_admin');
		expect((await save({ heldReminderDays: other }, staff)).heldReminderDays).toBe(other);
		expect(await locked()).toEqual(months(11));
	});

	it('opens the months after an earlier day until midnight, once for two pages saving at the same moment', async () => {
		const read = await shown();
		const { stepRoleLabels: _labels, canChangeSteps: _may, updatedAt, booksClosedUpTo, ...rest } = read;
		const answers = await raceAtOnce(2, (at) =>
			settings().save(
				InventorySettingsWrite.parse({
					...rest,
					booksClosedSeen: booksClosedUpTo,
					booksClosedUpTo: at === 0 ? '2026-09-30' : '2026-08-31',
					expectedUpdatedAt: updatedAt,
				}),
				administrator,
			),
		);
		expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
		const day = (await shown()).booksClosedUpTo;
		expect(await locked()).toEqual(months(day === '2026-09-30' ? 9 : 8));
		shop.today('2026-12-04');
		expect((await shown()).booksClosedUpTo).toBe('2026-11-30');
	});
});
