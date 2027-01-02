import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	type GstRegistration,
	GstRegistrationWrite,
	LocationUpdate,
	ShopDetailsWrite,
	SupplierWrite,
} from '@saha-textile/contracts';
import {
	AuditLogModel,
	GstRegistrationModel,
	MongoShopDetailsRepository,
	MongoSupplierRepository,
	ShopDetailsModel,
} from '@saha-textile/adapters-db-mongo';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CompanyService } from '../src/company/company.service';
import { LocationsService } from '../src/locations/locations.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { bootOn, canRun, gstin, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { nothingOfItStays, oneWithItsLine } from './accuracy/line-with-step';
import { meanwhile } from './accuracy/meanwhile';
import { ONE_STORE_GSTIN, ONE_STORE_PAN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * Each detail of the business is typed in one place ("When a detail changes", approved 31 Dec 2026, picture 10), on the
 * whole API and the replica set: what Shop details shows follows the company, the home registration and the principal
 * place at once; the phone and the email typed there, and a registration that moves the home State with every supplier's
 * tax type, are each one step, sent twice, stopped half way and with somebody else's save beside it.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_one_place_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/one-place-replica-set.test.ts
 */
const DATABASE = 'saha_textile_one_place_test';
const MOVED = gstin('27', ONE_STORE_PAN);

describe.skipIf(!canRun())('each detail of the business in one place', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId: string;
	let supplierId: string;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId } = await oneStore(app, '2026-04-01'));
		const regular = { kind: 'regular', gstin: gstin('19', 'AABFT5002K'), pan: 'AABFT5002K' };
		supplierId = (await supplierOf(app, 'Tant Weavers', regular)).id;
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	const view = () => service(app, ShopDetailsService).view(true);
	const typeContact = async (phone: string, over: object = {}) => {
		const { updatedAt } = await view();
		const body = ShopDetailsWrite.parse({ phone, expectedUpdatedAt: updatedAt, ...over });
		return () => service(app, ShopDetailsService).update(body, OWNER_ID, { canEdit: true });
	};
	const home = async () =>
		(await service(app, CompanyService).registrations()).find(({ id }) => id === 'gst_one') as GstRegistration;
	/** The home registration saved under another GSTIN, from the copy it has now. */
	const underGstin = async (value: string) => {
		const held = await home();
		const write = GstRegistrationWrite.parse({
			...held,
			...{ gstin: value, terms: held.terms[0] },
		});
		return () =>
			service(app, CompanyService).saveRegistration(
				held.id,
				write,
				true,
				() => held.id,
				OWNER_ID,
				held.updatedAt,
			);
	};
	const taxType = async () => (await service(app, SuppliersService).get(supplierId)).taxType;

	it('shows the store’s new address at once, without a save of its own', async () => {
		expect(await view()).toMatchObject({
			...{ legalName: 'Saha Textile (one store)', gstin: ONE_STORE_GSTIN, missing: [] },
			...{ address: '2 Hatibagan Road', registrationId: 'gst_one', locationId: storeId },
		});
		const locations = service(app, LocationsService);
		const held = (await locations.list(owner)).find(({ id }) => id === storeId);
		const moved = LocationUpdate.parse({
			...held,
			...{ address: '9 College Street', pin: '700073', expectedUpdatedAt: held?.updatedAt },
		});
		await locations.update(storeId, moved, OWNER_ID);
		expect(await view()).toMatchObject({ address: '9 College Street', pin: '700073', updatedAt: null });
	});

	describe('the phone and the email typed on Shop details', () => {
		it('are saved with their line in one step, and over the copy that was read', async () => {
			const first = await typeContact('033 4000 0000');
			const late = await typeContact('033 4111 1111');
			await oneWithItsLine('shop_details.update', first);
			expect(await refusal(late())).toBe('stale_version');
			expect(await view()).toMatchObject({ phone: '033 4000 0000', email: '' });
		});

		it('are saved once when sent twice at the same moment', async () => {
			const save = await typeContact('033 4222 2222');
			const had = await AuditLogModel.countDocuments({ action: 'shop_details.update' });
			const sent = await raceAtOnce(2, save);
			expect(sent.filter(({ ok }) => ok)).toHaveLength(1);
			expect(await AuditLogModel.countDocuments({ action: 'shop_details.update' })).toBe(had + 1);
		});

		it('leave what a registration saved in the same moment wrote beside them', async () => {
			const save = await typeContact('033 4333 3333');
			const move = await underGstin(MOVED);
			meanwhile(MongoShopDetailsRepository.prototype, 'save', 'before', move);
			await save();
			expect(await view()).toMatchObject({ phone: '033 4333 3333', gstin: MOVED, homeStateCode: '27' });
			expect(await ShopDetailsModel.findById('shop').lean()).toMatchObject({ registrationId: 'gst_one' });
			await (
				await underGstin(ONE_STORE_GSTIN)
			)();
			expect(await taxType()).toBe('intra_state');
		});
	});

	describe('the home registration under a GSTIN of another State', () => {
		it('is not begun when the server stops at a supplier or at the line', async () => {
			const move = await underGstin(MOVED);
			await nothingOfItStays([MongoSupplierRepository.prototype, 'save'], move);
			await oneWithItsLine('shop_details.suppliers_retaxed', move);
			expect(await view()).toMatchObject({ gstin: MOVED, homeStateCode: '27', registrationId: 'gst_one' });
			expect(await taxType()).toBe('inter_state');
		});

		it('moves each supplier once when sent twice at the same moment', async () => {
			const back = await underGstin(ONE_STORE_GSTIN);
			const had = await AuditLogModel.countDocuments({ action: 'shop_details.suppliers_retaxed' });
			const sent = await raceAtOnce(2, back);
			expect(sent.filter(({ ok }) => ok)).toHaveLength(1);
			expect(await AuditLogModel.countDocuments({ action: 'shop_details.suppliers_retaxed' })).toBe(had + 1);
			expect(await taxType()).toBe('intra_state');
		});

		it('keeps what somebody else saved of the supplier in that moment', async () => {
			const suppliers = service(app, SuppliersService);
			const held = await suppliers.get(supplierId);
			const change = SupplierWrite.parse({ ...held, paymentTermsDays: 45 });
			meanwhile(MongoSupplierRepository.prototype, 'list', 'after', () =>
				suppliers.update(supplierId, change, OWNER_ID),
			);
			await (
				await underGstin(MOVED)
			)();
			expect(await suppliers.get(supplierId)).toMatchObject({ paymentTermsDays: 45, taxType: 'inter_state' });
		});
	});

	// Last: from here the company has no registration but the one added here.
	it('the first registration, added twice at the same moment, is the home one once', async () => {
		await GstRegistrationModel.deleteMany({});
		await ShopDetailsModel.deleteMany({});
		const write = GstRegistrationWrite.parse({
			gstin: ONE_STORE_GSTIN,
			terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
		});
		const sent = await raceAtOnce(2, (at) =>
			service(app, CompanyService).saveRegistration(null, write, true, () => `gst_first_${at}`, OWNER_ID),
		);
		expect(sent.filter(({ ok }) => ok)).toHaveLength(1);
		const rows = await service(app, CompanyService).registrations();
		expect(rows).toHaveLength(1);
		expect(await view()).toMatchObject({ registrationId: rows[0]?.id, homeStateCode: '19' });
		expect(await taxType()).toBe('intra_state');
	});
});
