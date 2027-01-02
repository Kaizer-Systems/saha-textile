import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	DATA_MIGRATIONS,
	JournalVoucherModel,
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoRoleRepository,
} from '@saha-textile/adapters-db-mongo';
import { AdminUser, AdminUserRoleAssignment, PurchasePost, purchaseWarningKey } from '@saha-textile/contracts';
import { EVERY_PLACE } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { DateRulesController } from '../src/date-rules/date-rules.controller';
import { PurchaseEntriesController } from '../src/purchasing/purchase-entries.controller';
import { addStaff, bootOn, type Books, canRun, gstin, key, refusal, rs, service, shutDown } from './accuracy/boot';
import { checkedBill } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore, supplierOf } from './accuracy/one-store';
import { refusedDay } from './date-rules-memory';

/**
 * A draft keeps the day its goods truly came, and posting judges it (developer, 26 Dec 2026), on the whole API and a real
 * database, by people who hold the starting roles. It is 20 November 2026; two sarees at ₹1,000 with 5% GST (₹50 each
 * half) came ten days ago, and staff may date an entry seven days back. The Store manager writes them truthfully and is
 * refused at Post to stock, by the name of who may; the Accountant posts them, on 10 November.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/draft-days-replica-set.test.ts
 */
const TODAY = '2026-11-20';
const CAME = '2026-11-10';
const STAFF_FROM = '2026-11-13';
const BOOKS_START = '2026-04-01';
const PAN = 'AAACP1234A';

describe.skipIf(!canRun())('goods that came ten days ago', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let locationId = '';
	let supplierId = '';
	let manager: AuthenticatedPrincipal;
	let accountant: AuthenticatedPrincipal;
	let entryId = '';

	const entries = () => service(app, PurchaseEntriesController);
	/** Somebody at the store with a starting role, by its own rights. */
	const withRole = async (userId: string, name: string, roleKey: string) => {
		const role = await new MongoRoleRepository().findByKey(roleKey);
		if (!role) throw new Error(`no role ${roleKey}`);
		await new MongoAdminUserRoleAssignmentRepository().assign(
			AdminUserRoleAssignment.parse({
				id: `ura_${userId}`,
				userId,
				roleId: role.id,
				assignedAt: new Date().toISOString(),
			}),
		);
		const person = await addStaff(app, userId, name, role.permissions, [locationId]);
		// A role's rights count for a person of its level: these two are of the admin's.
		const users = new MongoAdminUserRepository();
		const user = await users.findById(userId);
		await users.save(AdminUser.parse({ ...user, role: role.baseRole }));
		return person;
	};
	const post = async (who: AuthenticatedPrincipal, requestKey = key()) => {
		const { warnings } = await entries().postPreview(entryId, who);
		const { version } = await entries().get(entryId, who);
		const acceptWarningCodes = warnings.map(purchaseWarningKey);
		return entries().post(entryId, PurchasePost.parse({ acceptWarningCodes, requestKey, version }), who);
	};
	const vouchers = () => JournalVoucherModel.countDocuments({});

	beforeAll(async () => {
		app = await bootOn('saha_textile_s68_draft_days_test');
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T06:00:00.000Z`));
		await DATA_MIGRATIONS.find((row) => row.id === '0043-users-and-roles-roles')?.up();
		({ books, storeId: locationId } = await oneStore(app, BOOKS_START));
		await addCatalogue();
		const weaver = { kind: 'regular', gstin: gstin('19', PAN), pan: PAN } as const;
		supplierId = (await supplierOf(app, 'Phulia Weavers', weaver)).id;
		manager = await withRole('adm_mina', 'Mina', 'store-manager');
		accountant = await withRole('adm_asha', 'Asha', 'accountant');
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('the Store manager’s calendar and the two lines go back to the first day of the books', async () => {
		const reach = { see: EVERY_PLACE, act: EVERY_PLACE };
		const field = 'purchase.goodsReceivedOn' as const;
		const calendar = await service(app, DateRulesController).bounds({ field }, manager, reach);
		expect([calendar.first, calendar.last, calendar.staffBackDays]).toEqual([
			{ on: BOOKS_START, why: 'before_books' },
			{ on: TODAY, why: 'after_today' },
			7,
		]);
		const days = { billDate: CAME, goodsReceivedOn: CAME, supplierId, locationId };
		expect(await entries().twoPlaces(days, manager)).toEqual({
			booksOn: CAME,
			booksOpen: true,
			creditIn: '2026-11',
			filedMonth: null,
		});
		// A day the books don't have, and one still to come, are no day of a draft either.
		expect(await entries().twoPlaces({ ...days, goodsReceivedOn: '2026-03-31' }, manager)).toBeNull();
		expect(await entries().twoPlaces({ ...days, goodsReceivedOn: '2026-11-21' }, manager)).toBeNull();
	});

	it('they save the draft and check its goods, and nothing is in the books yet', async () => {
		const before = await vouchers();
		const lines = [{ variantId: CATALOGUE.tant.variantId, quantity: 2, unitPriceINR: 1_000 }];
		const bill = { supplierId, locationId, number: 'PW/7', date: CAME, lines };
		const checked = await checkedBill(app, bill, manager);
		entryId = checked.id;
		expect([checked.status, checked.goodsReceivedOn, checked.createdBy, checked.totals.totalINR]).toEqual([
			'checked',
			CAME,
			manager.userId,
			2_100,
		]);
		expect(await vouchers()).toBe(before);
	});

	it('posting is refused to them, with the first day they may use and who may post an older one', async () => {
		const before = await vouchers();
		expect(await refusedDay(post(manager))).toEqual({
			code: 'date_past_role_limit',
			path: 'goodsReceivedOn',
			field: 'purchase.goodsReceivedOn',
			sent: CAME,
			first: STAFF_FROM,
			last: TODAY,
		});
		const asked = await post(manager).catch((error: { getResponse: () => unknown }) => error.getResponse());
		// Asha posts purchases and journals but writes no entries; the Owner may do everything.
		expect(asked).toMatchObject({ issues: [{ params: { ask: 'Asha, Owner' } }] });
		expect([(await entries().get(entryId, manager)).status, await vouchers()]).toEqual(['checked', before]);
	});

	it('the Accountant posts it once, on the day the goods came, and the books balance', async () => {
		const requestKey = key();
		const twice = await Promise.allSettled([post(accountant, requestKey), post(accountant, requestKey)]);
		expect(twice.some(({ status }) => status === 'fulfilled')).toBe(true);
		const posted = await entries().get(entryId, accountant);
		expect([posted.status, posted.goodsReceivedOn, posted.postedBy, posted.booked]).toEqual([
			'posted',
			CAME,
			accountant.userId,
			null,
		]);
		expect(posted.twoPlaces).toEqual({ booksOn: CAME, booksOpen: true, creditIn: '2026-11', filedMonth: null });
		const own = await JournalVoucherModel.find({ 'source.id': entryId }).lean().exec();
		expect(own.map(({ date }) => date)).toEqual([CAME]);
		expect(await books.trial('2026-11-09')).toEqual({});
		expect(await books.trial(CAME)).toEqual({
			'Stock in hand': rs(2_000),
			'Input CGST': rs(50),
			'Input SGST': rs(50),
			Suppliers: -rs(2_100),
		});
		expect(await refusal(post(manager))).toBe('entry_already_posted');
	});

	it('goods of the last seven days the Store manager posts themselves', async () => {
		const lines = [{ variantId: CATALOGUE.tant.variantId, quantity: 1, unitPriceINR: 1_000 }];
		const bill = { supplierId, locationId, number: 'PW/8', date: STAFF_FROM, lines };
		entryId = (await checkedBill(app, bill, manager)).id;
		expect((await post(manager)).status).toBe('posted');
		expect((await books.trial(STAFF_FROM))['Suppliers']).toBe(-rs(3_150));
	});
});
