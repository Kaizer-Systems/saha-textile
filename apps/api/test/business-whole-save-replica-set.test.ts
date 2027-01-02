import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel, getMongoose, MongoBusinessRepository, SupplierModel } from '@saha-textile/adapters-db-mongo';
import { type Business, Order } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { canRun, gstin, key, OWNER_ID, service, shutDown } from './accuracy/boot';
import { clerk } from './accuracy/clerk';
import { oneWithItsLine } from './accuracy/line-with-step';
import { type Answer, ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';
import { TwoAccounts } from './accuracy/two-accounts';
import { BusinessesService } from '../src/orders-setup/businesses.service';

/**
 * The business form is one save, on two copies of the API over one database: the business, the addresses typed with a new
 * one, its standing and its set-off setting are there with the line in the edit log for each, or nothing is.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_business_whole_test -- pnpm --filter @saha-textile/api exec vitest run test/business-whole-save-replica-set.test.ts
 */
const DATABASE = 'saha_textile_business_whole_test';
const BUSINESSES = '/admin/businesses';
const TODAY = '2026-11-20';
const AGREEMENT = {
	mode: 'agreement',
	reference: 'STS/1',
	signedOn: '2026-04-01',
	validUntil: null,
	mediaId: 'med_1',
} as const;
const BLOCKED = { standing: 'blocked', reason: 'Two bills late' } as const;
const SHOP = {
	label: 'Shop',
	fullName: 'Nandini Pal',
	line1: '12 Market Road',
	city: 'Kolkata',
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700016',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};
const GODOWN = { ...SHOP, label: 'Godown', line1: '3 Canal Side Road', isDefault: true };

describe.skipIf(!canRun())('a business saved whole from its form', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let shop: TwoAccounts;
	let made = 0;

	beforeAll(async () => {
		// The browser tests' small country files: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(copies[0]);
		await shop.setUp('2026-04-01', TODAY);
		await shop.switches({ business_set_off: true });
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	beforeEach(() => shop.today(TODAY));
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	/** The form as it is sent, every box of a business that buys from us and sells to us. */
	const form = (more: object = {}) => {
		made += 1;
		const pan = `AABFW${1000 + made}K`;
		return {
			legalName: `Nandini Boutique ${made}`,
			businessType: 'other',
			kind: 'regular',
			gstin: gstin('19', pan),
			pan,
			stateCode: '19',
			registeredAddress: { line: '41 Gariahat Road', city: 'Kolkata', pin: '700029' },
			sellsToUs: true,
			supplier: { paymentTermsDays: 15, usesItemCodes: false },
			customer: { zoneId: 'zone_retail', creditLimitINR: 50_000, creditDays: 30 },
			...more,
		};
	};
	const WHOLE = { addresses: [SHOP, GODOWN], standing: BLOCKED, setOff: AGREEMENT };
	const withMore = (body: unknown, more: object) => ({ ...(body as object), ...more });
	const create = (copy: number, body: object, headers = formKey(), who = person) =>
		ask(copies[copy as 0 | 1], who, { url: BUSINESSES, body, headers });
	const update = (copy: number, id: string, body: object, who = person) =>
		ask(copies[copy as 0 | 1], who, { method: 'PUT', url: `${BUSINESSES}/${id}`, body });
	const saved = ({ status, refusal, body }: Answer): Business => {
		expect({ status: Math.floor(status / 100), refusal }).toEqual({ status: 2, refusal: null });
		return body as Business;
	};
	const told = ({ status, refusal }: Answer) => [status, refusal?.code ?? null];
	const now = async (id: string) => (await new MongoBusinessRepository().findById(id)) as Business;
	/** What the edit log says was done to a business, oldest first. */
	const lines = async (id: string) =>
		(await AuditLogModel.find({ entityId: id }).sort({ createdAt: 1, _id: 1 }).lean().exec())
			.map(({ action }) => action)
			.sort();
	/** How many businesses carry the name (kept with the suppliers), and how many lines the edit log has of any business. */
	const standing = async (legalName: string) => [
		await SupplierModel.countDocuments({ legalName }),
		await AuditLogModel.countDocuments({ action: /^business\./ }),
	];

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/businesses',
				make: () => ({ url: BUSINESSES, body: form(WHOLE) }),
				changed: (save) => ({ ...save, body: withMore(save.body, { addresses: [SHOP] }) }),
				// Refused for its last part: an agreement signed after today.
				refused: (save) => ({
					...save,
					body: withMore(save.body, { setOff: { ...AGREEMENT, signedOn: '2026-11-21' } }),
				}),
			},
		],
	);

	it('saves a new business with its addresses, standing and agreement, each with its line', async () => {
		const { id } = saved(await create(0, form(WHOLE)));
		const business = await now(id);
		expect(business).toMatchObject({
			roles: { customer: { standing: 'blocked', standingReason: 'Two bills late', standingBy: OWNER_ID } },
			setOff: AGREEMENT,
		});
		expect(business.addresses.map(({ label, isDefault }) => [label, isDefault])).toEqual([
			['Shop', false],
			['Godown', true],
		]);
		expect(await lines(id)).toEqual([
			'business.create',
			'business.setoff_setting',
			'business.standing',
			'business.update',
			'business.update',
		]);
	});

	it('leaves nothing of a new business behind, wherever it stops or is refused', async () => {
		const [body, sent] = [form(WHOLE), formKey()];
		const before = await standing(body.legalName);
		expect(before[0]).toBe(0);
		const write = MongoBusinessRepository.prototype.save;
		// The server stops at the business, at its standing, and at its set-off setting.
		for (const done of [0, 1, 2]) {
			const stopped = vi.spyOn(MongoBusinessRepository.prototype, 'save');
			for (let at = 0; at < done; at += 1) stopped.mockImplementationOnce(write);
			stopped.mockRejectedValueOnce(new Error('the server stopped'));
			expect((await create(0, body, sent)).status).toBe(500);
			expect(stopped).toHaveBeenCalledTimes(done + 1);
			stopped.mockRestore();
			expect(await standing(body.legalName)).toEqual(before);
		}
		const wrong = [
			[400, 'pin_state_mismatch', { addresses: [SHOP, { ...GODOWN, postalCode: '110001' }] }],
			[409, 'not_a_customer', { customer: null }],
			[400, 'date_after_today', { setOff: { ...AGREEMENT, signedOn: '2026-11-21' } }],
		] as const;
		for (const [status, code, part] of wrong) {
			expect(told(await create(1, { ...body, ...part }, sent))).toEqual([status, code]);
			expect(await standing(body.legalName)).toEqual(before);
		}
		// Pressed again with everything right, it is saved once.
		const { id } = saved(await create(1, body, sent));
		expect(saved(await create(0, body, sent)).id).toBe(id);
		expect(await standing(body.legalName)).toEqual([1, (before[1] as number) + 5]);
	});

	describe('a business that is there', () => {
		const opened = async () => {
			const body = form();
			const { id, revision } = saved(await create(0, body));
			return { id, body: { ...body, revision } };
		};

		it('takes its name, standing and agreement together, or none of them', async () => {
			const { id, body } = await opened();
			const before = await now(id);
			const next = { ...body, tradeName: 'Nandini', standing: BLOCKED, setOff: AGREEMENT };
			const write = MongoBusinessRepository.prototype.save;
			for (const done of [0, 1, 2]) {
				const stopped = vi.spyOn(MongoBusinessRepository.prototype, 'save');
				for (let at = 0; at < done; at += 1) stopped.mockImplementationOnce(write);
				stopped.mockRejectedValueOnce(new Error('the server stopped'));
				expect((await update(0, id, next)).status).toBe(500);
				stopped.mockRestore();
				expect([await now(id), await lines(id)]).toEqual([before, ['business.create']]);
			}
			const refused = await update(1, id, { ...next, setOff: { ...AGREEMENT, signedOn: '2026-11-21' } });
			expect(told(refused)).toEqual([400, 'date_after_today']);
			expect(await now(id)).toEqual(before);
			saved(await update(1, id, next));
			expect(await now(id)).toMatchObject({
				tradeName: 'Nandini',
				roles: { customer: { standing: 'blocked' } },
				setOff: AGREEMENT,
			});
			expect(await lines(id)).toEqual([
				'business.create',
				'business.setoff_setting',
				'business.standing',
				'business.update',
			]);
		});

		it('is changed with the line of its last part, or not at all', async () => {
			const { id } = await opened();
			const { revision, details: _rows, ...is } = await now(id);
			const { customer } = is.roles;
			const write = { ...is, sellsToUs: true, customer, standing: BLOCKED, setOff: AGREEMENT, revision } as never;
			const { done, line } = await oneWithItsLine('business.setoff_setting', () =>
				service(copies[0], BusinessesService).update(id, write, OWNER_ID, true, true),
			);
			expect(done).toMatchObject({ setOff: AGREEMENT, revision: (revision as number) + 3 });
			expect([line.entityId, line.metadata]).toEqual([id, { mode: 'agreement' }]);
		});

		it('is saved once of two presses at the same moment, each part once', async () => {
			for (let round = 0; round < 5; round += 1) {
				const { id, body } = await opened();
				const next = { ...body, standing: BLOCKED, setOff: AGREEMENT };
				const both = await raceAtOnce(2, (copy) => update(copy, id, next));
				const answers = both.map((run) => (run.ok ? run.value : Promise.reject(run.error as Error)));
				expect((await Promise.all(answers)).map(told).sort()).toEqual([
					[200, null],
					[409, 'stale_revision'],
				]);
				expect(await lines(id)).toEqual([
					'business.create',
					'business.setoff_setting',
					'business.standing',
					'business.update',
				]);
			}
		});

		it('refuses an older copy first, then asks what happens to open papers, then saves all of it', async () => {
			const { id, body: older } = await opened();
			const { revision } = saved(await update(0, id, { ...older, tradeName: 'Nandini' }));
			const body = { ...older, tradeName: 'Nandini', revision };
			const address = {
				...{ fullName: body.legalName, line1: '10 Sample Street', city: 'Kolkata', state: 'West Bengal' },
				...{ gstStateCode: '19', postalCode: '700016', country: 'India', countryCode: 'IN' },
			};
			const orderId = `ord_${key().slice(0, 8)}`;
			await shop.orders.create(
				Order.parse({
					...{ id: orderId, orderNumber: `ST-${orderId}`, currency: 'INR', lines: [], status: 'placed' },
					...{ subtotalINR: 100, subtotalPaid: 100, totalINR: 100, totalPaid: 100, placedWith: 'manual' },
					...{ channel: 'admin', shipsFromLocationId: shop.storeId },
					buyer: { kind: 'business', businessId: id, name: body.legalName, gstin: body.gstin },
					addresses: { billing: address, delivery: address },
				}),
				null,
			);
			const [before, had] = [await now(id), await lines(id)];
			const next = { ...body, legalName: `${body.legalName} LLP`, standing: BLOCKED, setOff: AGREEMENT };
			const wrong = { ...next, revision: older.revision, setOff: { ...AGREEMENT, signedOn: '2026-11-21' } };
			expect(told(await update(0, id, wrong))).toEqual([409, 'stale_revision']);
			expect(told(await update(0, id, next))).toEqual([409, 'detail_change_needed']);
			expect([await now(id), await lines(id)]).toEqual([before, had]);
			const change = {
				kind: 'day',
				on: TODAY,
				reason: '',
				take: [orderId],
				leave: [],
				putRight: [],
				sendAgain: [],
			};
			saved(await update(1, id, { ...next, change }));
			expect(await now(id)).toMatchObject({
				legalName: next.legalName,
				roles: { customer: { standing: 'blocked' } },
				setOff: AGREEMENT,
			});
			expect((await shop.orderNow(orderId)).buyer).toMatchObject({ name: next.legalName });
		});
	});

	it('takes each part only from someone who may save it by itself, and then saves nothing of the press', async () => {
		const usual = ['business.index', 'business.create', 'business.edit', 'business.credit'];
		const keeper = await clerk(copies[0], 'adm_keeper', usual, [shop.storeId]);
		const whole = await clerk(
			copies[0],
			'adm_whole',
			[...usual, 'business.hold', 'business.settle'],
			[shop.storeId],
		);
		const { id, revision, ...is } = saved(await create(0, form({ addresses: [SHOP] }), formKey(), keeper));
		const body = { ...form(), legalName: is.legalName, gstin: is.gstin, pan: is.pan, revision };
		const before = await now(id);
		for (const part of [{ standing: BLOCKED }, { setOff: AGREEMENT }]) {
			const fresh = form(part);
			const had = await standing(fresh.legalName);
			expect((await create(0, fresh, formKey(), keeper)).status).toBe(403);
			expect(await standing(fresh.legalName)).toEqual(had);
			expect((await update(0, id, { ...body, ...part }, keeper)).status).toBe(403);
			expect(await now(id)).toEqual(before);
		}
		saved(await update(0, id, { ...body, standing: BLOCKED, setOff: AGREEMENT }, whole));
	});
});
