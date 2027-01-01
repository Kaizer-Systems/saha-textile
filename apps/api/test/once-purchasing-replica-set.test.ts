import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoMailboxAccessRepository,
	MongoMailboxOutboxRepository,
	MongoMailboxRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminUser,
	AdminUserRoleAssignment,
	Mailbox,
	type PurchaseEntry,
	type PurchaseOrder,
	PurchaseReturnWrite,
	type StockTransfer,
} from '@saha-textile/contracts';
import type { MailboxPort, MailboxTokenStore } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { DOCUMENT_RENDERER, MAILBOX_PORT, MAILBOX_TOKEN_STORE } from '../src/infra/tokens';
import { InboxService } from '../src/mailboxes/inbox.service';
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
	/** The Gmail drafts there are, and the messages that went. */
	const drafts = new Set<string>();
	const sent: string[] = [];
	/** What Gmail says to the next message; it takes it when nothing is set. */
	let refusal: number | null = null;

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
		for (const copy of copies) {
			const gmail = copy.get<MailboxPort>(MAILBOX_PORT, { strict: false });
			vi.spyOn(gmail, 'createDraft').mockImplementation(async () => {
				const draftId = `draft_${next()}`;
				drafts.add(draftId);
				return { draftId, version: '1', threadId: null };
			});
			vi.spyOn(gmail, 'deleteDraft').mockImplementation(async (_credentials, id) => void drafts.delete(id));
			vi.spyOn(gmail, 'sendDraft').mockImplementation(async (_credentials, id) => {
				if (refusal) throw Object.assign(new Error('Gmail said no'), { status: refusal });
				if (!drafts.delete(id)) return null;
				sent.push(id);
				return { id: `gm_${id}`, threadId: `th_${id}` };
			});
			vi.spyOn(gmail, 'findByMessageId').mockResolvedValue(null);
			vi.spyOn(gmail, 'getDraft').mockImplementation(async (_credentials, id) =>
				drafts.has(id) ? ({ draftId: id } as never) : null,
			);
			vi.spyOn(copy.get<MailboxTokenStore>(MAILBOX_TOKEN_STORE, { strict: false }), 'get').mockResolvedValue(
				'r1',
			);
			vi.spyOn(copy.get(DOCUMENT_RENDERER, { strict: false }), 'renderPdf').mockResolvedValue(
				new Uint8Array([1, 2]),
			);
		}
		await new MongoMailboxRepository().save(
			Mailbox.parse({
				id: 'mbx_care',
				address: 'care@sahatextile.com',
				status: 'connected',
				sendAs: [{ address: 'care@sahatextile.com', displayName: 'Saha Textile' }],
			}),
		);
		await new MongoMailboxAccessRepository().replaceForMailbox(
			'mbx_care',
			[{ mailboxId: 'mbx_care', adminUserId: OWNER_ID, rights: ['read', 'send'] }],
			0,
		);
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

	/** A draft order, ready to be sent. */
	const order = async () => {
		const made = await ask(copies[0], person, {
			url: '/admin/purchase-orders',
			headers: formKey(),
			body: {
				supplierId,
				expectedBy: '2026-12-01',
				deliverToLocationId: warehouse,
				lines: [{ variantId: tant.variantId, quantity: next(), agreedPriceINR: 100, gstRatePct: 5 }],
			},
		});
		return made.body as PurchaseOrder;
	};
	const byMail = {
		via: 'email',
		mailboxId: 'mbx_care',
		from: 'care@sahatextile.com',
		to: ['weavers@bishnupur.test'],
		subject: '',
		message: 'Please confirm.',
	};
	const sending = async () => ({ url: `/admin/purchase-orders/${(await order()).id}/send`, body: byMail });
	const orderNow = async (id: string) =>
		(await ask(copies[0], person, { method: 'GET', url: `/admin/purchase-orders/${id}` })).body as PurchaseOrder;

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
				route: 'POST /admin/purchase-orders/:id/send',
				make: sending,
				changed: (save) => ({ ...save, body: { ...body(save), message: 'Please hurry.' } }),
				refused: (save) => ({ ...save, body: { ...body(save), to: [] } }),
			},
			{
				// Downloaded to be sent another way: marked sent, no mail.
				route: 'POST /admin/purchase-orders/:id/send',
				make: async () => ({
					...(await sending()),
					body: { via: 'pdf', to: [], subject: '', message: '' },
				}),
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

	describe('a purchase order sent by email', () => {
		const rows = () => getMongoose().connection.collection('mailboxOutbox');
		const history = async (id: string) =>
			(await getMongoose().connection.collection('auditLogs').find({ entityId: id }).toArray()).map(
				({ action }) => String(action),
			);
		/** The mail the order says it was sent with. */
		const mailOf = (id: string) => rows().findOne({ 'meta.order.id': id });
		const send = (copy: 0 | 1, save: { url: string; body: unknown }, headers: Record<string, string>) =>
			ask(copies[copy], person, { ...save, headers });
		const minutesOn = (minutes: number) => new Date(Date.now() + minutes * 60_000);

		it('goes once for a press that reached two copies, and leaves no draft behind', async () => {
			const [save, key] = [await sending(), formKey()];
			const [went, left] = [sent.length, drafts.size];
			await raceAtOnce(2, (copy) => send(copy as 0 | 1, save, key));
			await send(1, save, key);
			expect(sent.length).toBe(went + 1);
			expect(drafts.size).toBe(left);
		});

		it('goes once when two people send the order at the same moment: the second is told it changed', async () => {
			const save = await sending();
			const [went, left] = [sent.length, drafts.size];
			const both = await raceAtOnce(2, (copy) => send(copy as 0 | 1, save, formKey()));
			const answers = both.map((run) => (run.ok ? run.value : Promise.reject(run.error as Error)));
			const refused = (await Promise.all(answers)).filter(({ refusal: said }) => said);
			// One after the other is a second sending, as the button offers it; at once only one of them is saved.
			expect(sent.length).toBe(went + 2 - refused.length);
			expect(drafts.size).toBe(left);
		});

		it('saves nothing and sends nothing when the mail can’t be kept', async () => {
			const save = await sending();
			const id = String(save.url.split('/')[3]);
			const [went, left, before] = [sent.length, drafts.size, await history(id)];
			vi.spyOn(MongoMailboxOutboxRepository.prototype, 'create').mockRejectedValueOnce(new Error('db down'));
			const key = formKey();
			expect((await send(0, save, key)).status).toBe(500);
			expect(await orderNow(id)).toMatchObject({ status: 'draft', sentAt: null });
			expect(await history(id)).toEqual(before);
			expect([sent.length, drafts.size]).toEqual([went, left]);
			expect((await send(1, save, key)).refusal).toBeNull();
			expect(sent.length).toBe(went + 1);
		});

		it('is a draft again when the mailbox refuses the mail, and the same form can send it', async () => {
			const save = await sending();
			const id = String(save.url.split('/')[3]);
			const [key, went, left] = [formKey(), sent.length, drafts.size];
			refusal = 400;
			const answer = await send(0, save, key);
			refusal = null;
			expect(answer).toMatchObject({ status: 502, refusal: { code: 'gmail_refused' } });
			expect(await orderNow(id)).toMatchObject({ status: 'draft', sentAt: null, sentBy: null });
			expect(await mailOf(id)).toMatchObject({ status: 'failed' });
			expect((await history(id)).slice(-2).sort()).toEqual([
				'purchase.order.send',
				'purchase.order.send_refused',
			]);
			expect([sent.length, drafts.size]).toEqual([went, left]);
			expect((await send(1, save, key)).refusal).toBeNull();
			expect(await orderNow(id)).toMatchObject({ status: 'sent', sentVia: 'email' });
			expect(sent.length).toBe(went + 1);
		});

		it('is sent by the other copy, once, when this one stopped right after the save', async () => {
			const save = await sending();
			const id = String(save.url.split('/')[3]);
			const [key, went] = [formKey(), sent.length];
			vi.spyOn(service(copies[0], InboxService), 'sendKept').mockRejectedValueOnce(new Error('stopped'));
			expect((await send(0, save, key)).status).toBe(500);
			expect(await orderNow(id)).toMatchObject({ status: 'sent' });
			expect(sent.length).toBe(went);
			// Sent again meanwhile, the form is answered with the order as it stands.
			expect(await send(1, save, key)).toMatchObject({ refusal: null, body: { id, status: 'sent' } });
			const other = service(copies[1], InboxService);
			for (const minutes of [1, 3, 4, 5]) await other.dispatchDue(minutesOn(minutes));
			expect(await mailOf(id)).toMatchObject({ status: 'sent' });
			expect(sent.length).toBe(went + 1);
		});

		it('stays as it is when it changed before its mail was given up', async () => {
			const save = await sending();
			const id = String(save.url.split('/')[3]);
			refusal = 429;
			expect((await send(0, save, formKey())).refusal).toBeNull();
			const cancelled = await ask(copies[0], person, {
				url: `/admin/purchase-orders/${id}/cancel`,
				body: { reason: 'Not needed' },
				headers: formKey(),
			});
			expect(cancelled.refusal).toBeNull();
			for (const minutes of [1, 2, 3]) await service(copies[1], InboxService).dispatchDue(minutesOn(minutes));
			refusal = null;
			expect(await mailOf(id)).toMatchObject({ status: 'failed' });
			expect(await orderNow(id)).toMatchObject({ status: 'cancelled', sentVia: 'email' });
			expect(await history(id)).toContain('purchase.order.send_refused');
		});
	});

	it('sends back no more than came when two forms are sent at the same moment', async () => {
		const came = await receiveStock(
			copies[0],
			await sendStock(copies[0], {
				from: warehouse,
				to: shop,
				lines: [{ variantId: tant.variantId, quantity: 3 }],
			}),
		);
		const answers = await raceAtOnce(2, (at) =>
			ask(copies[at as 0 | 1], person, {
				url: `/admin/transfers/${came.id}/back`,
				body: { lines: [{ lineId: came.lines[0]?.lineId, quantity: 2 }], note: `From form ${at}` },
				headers: formKey(),
			}),
		);
		const said = answers.map((run) => (run.ok ? (run.value.refusal?.code?.split(':')[0] ?? null) : run.error));
		expect(said.toSorted()).toEqual(['transfer_back_too_many', null]);
		const now = await service(copies[0], TransfersService).get(came.id);
		expect(now.sentBackBy).toHaveLength(1);
		expect(
			await getMongoose().connection.collection('stockTransfers').countDocuments({ 'backOf.id': came.id }),
		).toBe(1);
	});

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
