import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminUser,
	AdminUserRoleAssignment,
	type PurchaseEntry,
	PurchaseReturnWrite,
	type StockTransfer,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import { TransfersService } from '../src/transfers/transfers.service';
import { addStaff, Books, canRun, gstin, key, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, receiveStock, sendStock } from './accuracy/moving';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * Suppliers, purchases, stock counts and transfers: each save adds one record, however often its form is sent and to
 * whichever copy of the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_purchasing_test -- pnpm --filter @saha-textile/api exec vitest run test/once-purchasing-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_purchasing_test';
const TODAY = '2026-11-20';
const { tant, kurta } = CATALOGUE;

describe.skipIf(!canRun())('saves of the purchase and stock pages', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let supplierId = '';
	let warehouse = '';
	let shop = '';
	let bankId = '';
	let entry: PurchaseEntry;
	let made = 0;
	const next = () => (made += 1);

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		const [here] = copies;
		vi.useFakeTimers({ toFake: ['Date'] });
		const company = new TwoAccounts(here);
		await company.setUp('2026-04-01', TODAY);
		warehouse = company.storeId;
		await addCatalogue();
		shop = await addPlace(here, 'Gariahat shop', 'GRH');
		supplierId = await company.business({}, null);
		({ entry } = await buy(here, {
			supplierId,
			locationId: warehouse,
			number: 'P/1',
			date: '2026-11-02',
			lines: [
				{ variantId: tant.variantId, quantity: 400, unitPriceINR: 100 },
				{ variantId: kurta.variantId, quantity: 100, unitPriceINR: 100 },
			],
		}));
		const books = new Books(here);
		await books.load();
		bankId = books.ledgerNamed('HDFC current account')?.id ?? '';
		person = await signIn(here, OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const bill = () => ({
		supplierId,
		billNumber: `B/${next()}`,
		billDate: '2026-11-10',
		goodsReceivedOn: '2026-11-10',
		locationId: warehouse,
		lines: [{ variantId: tant.variantId, quantity: 3, unitPriceINR: 100, gstRatePct: 5 }],
	});
	const payment = () => ({
		amountINR: 10,
		paidOn: '2026-11-12',
		mode: 'bank_transfer',
		reference: `UTR${next()}`,
	});
	const pieces = (quantity = 1) => [{ variantId: kurta.variantId, quantity }];
	const body = (save: { body?: unknown }) => save.body as Record<string, unknown>;

	/** A return of ten pieces sent back to the supplier, its money still open. */
	let sentReturn = '';
	const returnToSettle = async () => {
		if (sentReturn) return sentReturn;
		const returns = service(copies[0], PurchaseReturnsService);
		const draft = await returns.create(
			PurchaseReturnWrite.parse({
				purchaseEntryId: entry.id,
				locationId: warehouse,
				reason: 'quality_after_accepting',
				lines: [{ entryLineId: entry.lines[0]?.lineId, quantity: 10 }],
			}),
			OWNER_ID,
			owner,
		);
		await returns.send(
			draft.id,
			{ courier: '', docket: '', requestKey: `send-${key()}` } as never,
			OWNER_ID,
			owner,
		);
		return (sentReturn = draft.id);
	};

	/** Fifty kurtas brought to the shop, and there to be sent back. */
	let brought: StockTransfer | null = null;
	const atTheShop = async () =>
		(brought ??= await receiveStock(
			copies[0],
			await sendStock(copies[0], { from: warehouse, to: shop, lines: pieces(50) }),
		));

	/** Twenty kurtas lost on the way, claimed from the carrier. */
	let lost = '';
	const claimed = async () => {
		if (!lost) {
			const gone = await sendStock(copies[0], { from: warehouse, to: shop, lines: pieces(20) });
			lost = (await receiveStock(copies[0], gone, { arrived: 0, short: 'carrier_claim' })).id;
		}
		return service(copies[0], TransfersService).get(lost);
	};

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/suppliers',
				make: () => {
					const n = next();
					return {
						url: '/admin/suppliers',
						body: {
							legalName: `Shantipur Weavers ${n}`,
							shortName: `SPW ${n}`,
							kind: 'regular',
							gstin: gstin('19', `AAAFS${1000 + n}B`),
							stateCode: '19',
							address: { line: 'Shantipur', city: 'Nadia', pin: '741404' },
							paymentTermsDays: 30,
						},
					};
				},
				changed: (save) => ({ ...save, body: { ...body(save), legalName: 'Santipur Weavers' } }),
				// The last letter of the GSTIN typed wrong.
				refused: (save) => ({
					...save,
					body: { ...body(save), gstin: `${String(body(save)['gstin']).slice(0, -1)}!` },
				}),
			},
			{
				// A weaver without a GSTIN: nothing but the form's key tells a second press from a second weaver.
				route: 'POST /admin/suppliers',
				make: () => {
					const n = next();
					return {
						url: '/admin/suppliers',
						body: {
							legalName: `Phulia Weaver ${n}`,
							shortName: `PHW ${n}`,
							kind: 'unregistered',
							gstin: null,
							stateCode: '19',
							address: { line: 'Phulia', city: 'Nadia', pin: '741402' },
							paymentTermsDays: 15,
						},
					};
				},
				changed: (save) => ({ ...save, body: { ...body(save), legalName: 'Fulia Weaver' } }),
			},
			{
				route: 'POST /admin/purchase-orders',
				make: () => ({
					url: '/admin/purchase-orders',
					body: {
						supplierId,
						expectedBy: '2026-12-01',
						deliverToLocationId: warehouse,
						lines: [{ variantId: tant.variantId, quantity: next(), agreedPriceINR: 100, gstRatePct: 5 }],
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), expectedBy: '2026-12-02' } }),
				refused: (save) => ({ ...save, body: { ...body(save), supplierId: 'sup_unknown' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/purchase-orders/:id/copy',
				make: async () => {
					const orders = await ask(copies[0], person, { method: 'GET', url: '/admin/purchase-orders' });
					const [order] = (orders.body as { items: { id: string }[] }).items;
					return { url: `/admin/purchase-orders/${order?.id}/copy` };
				},
			},
			{
				route: 'POST /admin/stock-reports/reorder/orders',
				make: () => ({
					url: '/admin/stock-reports/reorder/orders',
					body: { lines: [{ variantId: tant.variantId, quantity: next(), supplierId }] },
				}),
				changed: (save) => ({
					...save,
					body: { lines: [{ variantId: tant.variantId, quantity: 999, supplierId }] },
				}),
				numbered: true,
			},
			{
				route: 'POST /admin/purchases/entries',
				make: () => ({ url: '/admin/purchases/entries', body: bill() }),
				changed: (save) => ({ ...save, body: { ...body(save), billDate: '2026-11-09' } }),
				refused: (save) => ({ ...save, body: { ...body(save), supplierId: 'sup_unknown' } }),
			},
			{
				route: 'POST /admin/purchases/entries/:id/payments',
				make: () => ({ url: `/admin/purchases/entries/${entry.id}/payments`, body: payment() }),
				changed: (save) => ({ ...save, body: { ...body(save), amountINR: 11 } }),
			},
			{
				route: 'POST /admin/purchases/entries/:id/pay-with-voucher',
				make: () => ({ url: `/admin/purchases/entries/${entry.id}/pay-with-voucher`, body: payment() }),
				changed: (save) => ({ ...save, body: { ...body(save), amountINR: 11 } }),
			},
			{
				route: 'POST /admin/purchases/items/draft-product',
				make: () => ({
					url: '/admin/purchases/items/draft-product',
					body: {
						name: `Khadi stole ${next()}`,
						categoryId: 'cat_acc_sarees',
						sellingPriceINR: 1_000,
						supplierId,
						skuPrefix: 'KHD-',
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), sellingPriceINR: 1_200 } }),
				refused: (save) => ({ ...save, body: { ...body(save), mrpINR: 10 } }),
				numbered: true,
			},
			{
				route: 'POST /admin/purchase-returns',
				make: () => ({
					url: '/admin/purchase-returns',
					body: {
						purchaseEntryId: entry.id,
						locationId: warehouse,
						reason: 'quality_after_accepting',
						noteToSupplier: `Loose weave ${next()}`,
						lines: [{ entryLineId: entry.lines[0]?.lineId, quantity: 1 }],
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), noteToSupplier: 'Torn' } }),
			},
			{
				route: 'POST /admin/purchase-returns/:id/settle',
				make: async () => ({
					url: `/admin/purchase-returns/${await returnToSettle()}/settle`,
					body: { how: 'written_off', reference: `W${next()}`, date: TODAY, amountINR: 5 },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), amountINR: 6 } }),
			},
			{
				route: 'POST /admin/stock-counts',
				make: () => ({
					url: '/admin/stock-counts',
					body: {
						scope: { kind: 'skus', categoryIds: [], variantIds: [tant.variantId] },
						locationId: warehouse,
						blind: true,
						counterIds: [],
						label: `Tant ${next()}`,
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), blind: false } }),
				numbered: true,
			},
			{
				route: 'POST /admin/transfers',
				make: () => ({
					url: '/admin/transfers',
					body: { fromLocationId: warehouse, toLocationId: shop, lines: pieces(), note: `Asked ${next()}` },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), lines: pieces(2) } }),
				refused: (save) => ({ ...save, body: { ...body(save), fromLocationId: shop } }),
				numbered: true,
			},
			{
				route: 'POST /admin/transfers/send',
				make: () => ({
					url: '/admin/transfers/send',
					body: { fromLocationId: warehouse, toLocationId: shop, lines: pieces(), note: `Sent ${next()}` },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), lines: pieces(2) } }),
				numbered: true,
			},
			{
				route: 'POST /admin/transfers/:id/back',
				make: async () => {
					const { id, lines } = await atTheShop();
					return {
						url: `/admin/transfers/${id}/back`,
						body: { lines: [{ lineId: lines[0]?.lineId, quantity: 1 }], note: `Back ${next()}` },
					};
				},
				changed: (save) => ({ ...save, body: { ...body(save), note: 'Not sold' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/transfers/:id/claim/paid',
				make: async () => {
					const { id, version } = await claimed();
					return {
						url: `/admin/transfers/${id}/claim/paid`,
						body: {
							amountINR: 5,
							receivedOn: TODAY,
							ledgerId: bankId,
							reference: `UTR-${1000 + next()}`,
							version,
						},
					};
				},
				changed: (save) => ({ ...save, body: { ...body(save), amountINR: 6 } }),
			},
		],
	);

	it('is another save for each new opening of the form, with the same contents or not', async () => {
		const save = {
			url: '/admin/purchase-orders',
			body: {
				supplierId,
				expectedBy: '2026-12-01',
				deliverToLocationId: warehouse,
				lines: [{ variantId: tant.variantId, quantity: 7, agreedPriceINR: 100, gstRatePct: 5 }],
			},
		};
		const [first, second] = [
			await ask(copies[0], person, { ...save, headers: formKey() }),
			await ask(copies[0], person, { ...save, headers: formKey() }),
		];
		expect((second.body as { id: string }).id).not.toBe((first.body as { id: string }).id);
	});

	it('answers the second try by the rights the person has by then', async () => {
		const who = 'adm_clerk';
		await addStaff(copies[0], who, 'Clerk', [], [warehouse]);
		// A role counts for someone of its own level.
		await new MongoAdminUserRepository().save(
			AdminUser.parse({
				id: who,
				email: 'clerk@example.test',
				displayName: 'Clerk',
				role: 'admin',
				status: 'active',
			}),
		);
		const roles = new MongoAdminUserRoleAssignmentRepository();
		const [administrator] = await roles.listActiveForUser(OWNER_ID);
		const role = AdminUserRoleAssignment.parse({
			id: 'ura_clerk',
			userId: who,
			roleId: administrator?.roleId,
			assignedAt: new Date().toISOString(),
		});
		await roles.assign(role);
		const clerk = await signIn(copies[0], who);
		const save = { url: '/admin/purchases/entries', body: bill(), headers: formKey() };
		const first = await ask(copies[0], clerk, save);
		expect(first.refusal).toBeNull();
		expect((await ask(copies[1], clerk, save)).body).toMatchObject({ id: (first.body as { id: string }).id });
		await getMongoose().connection.collection('adminUserRoleAssignments').deleteMany({ userId: who });
		const after = await ask(copies[1], clerk, save);
		expect(after.status).toBe(403);
		expect(JSON.stringify(after.body)).not.toContain((first.body as { id: string }).id);
		// The record itself is there, for whoever may see it.
		const { id } = first.body as { id: string };
		expect((await service(copies[0], PurchaseEntriesService).get(id, owner)).id).toBe(id);
	});
});
