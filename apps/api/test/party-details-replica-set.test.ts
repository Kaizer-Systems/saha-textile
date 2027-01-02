import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogListQuery,
	BusinessAddressWrite,
	type BusinessWrite,
	type DetailChange,
	Order,
	PartyOpeningPayWrite,
	PartyOpeningWrite,
	type PurchaseOrder,
	PurchaseOrderWrite,
	SelfInvoiceWrite,
	type Supplier,
	SupplierAdvanceWrite,
	SupplierPaymentWrite,
	SupplierWrite,
} from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	DetailPapersPort,
	NumberAllocatorPort,
	PurchaseOrderRepository,
	SupplierRepository,
} from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BusinessAddressesService } from '../src/admin-orders/business-addresses.service';
import { AuditLogsService } from '../src/admin/audit-logs.service';
import { DetailChangesService } from '../src/details/detail-changes.service';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import {
	AUDIT_LOG_REPOSITORY,
	DETAIL_PAPERS,
	NUMBER_ALLOCATOR,
	PURCHASE_ORDER_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../src/infra/tokens';
import { PartyOpeningsService } from '../src/party-openings/party-openings.service';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, canRun, gstin, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { meanwhile } from './accuracy/meanwhile';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A business or a supplier that changes its name, GSTIN or address, on the whole API and the replica set ("When a detail
 * changes", approved 31 Dec 2026, pictures 6, 7 and 13): the record, its open orders, its drafts and the line in the edit
 * log are one step; a second press and somebody else's save change nothing twice.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_party_details_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/party-details-replica-set.test.ts
 */
const DATABASE = 'saha_textile_party_details_test';
const TODAY = '2026-11-20';
const NEW = 'Nila Traders LLP';
const PLACE = { line: '9 Example Lane', city: 'Patna', pin: '800001' };

describe.skipIf(!canRun())('a party whose details changed', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let partyId: string;

	beforeAll(async () => {
		// The browser tests' small country files: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
	}, 240_000);
	beforeEach(async () => {
		shop.today(TODAY);
		partyId = await shop.business({}, null);
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const change = (more: Partial<DetailChange> = {}): DetailChange => ({
		...{ kind: 'day', on: TODAY, reason: '', take: [], leave: [], putRight: [], sendAgain: [] },
		...more,
	});
	const lines = async (action: string) => {
		const { items } = await service(app, AuditLogsService).list(
			AuditLogListQuery.parse({ action, entityId: partyId }),
		);
		return items.map(({ metadata }) => metadata);
	};
	/** An order without an invoice, billed to the business's registered address, which is in the shop's own State. */
	const openOrder = async () => {
		const { legalName, gstin: number } = await shop.businesses.get(partyId);
		const address = {
			...{ fullName: legalName, line1: '10 Sample Street', city: 'Kolkata', state: 'West Bengal' },
			...{ gstStateCode: '19', postalCode: '700016', country: 'India', countryCode: 'IN' },
		};
		const id = `ord_${key().slice(0, 8)}`;
		await shop.orders.create(
			Order.parse({
				...{ id, orderNumber: `ST-${id}`, currency: 'INR', lines: [], status: 'placed', channel: 'admin' },
				...{ subtotalINR: 100, subtotalPaid: 100, totalINR: 100, totalPaid: 100, placedWith: 'manual' },
				shipsFromLocationId: shop.storeId,
				buyer: { kind: 'business', businessId: partyId, name: legalName, gstin: number },
				addresses: { billing: address, delivery: address },
			}),
			null,
		);
		return id;
	};
	const business = async (more: object) => {
		const saved = await shop.businesses.get(partyId);
		const { customer } = saved.roles;
		return {
			...saved,
			...{ legalName: NEW, sellsToUs: true, customer, supplier: saved.supplier, change: null },
			...more,
		} as unknown as BusinessWrite;
	};
	const suppliers = () => service(app, SuppliersService);
	const saveBusiness = (write: BusinessWrite) => shop.businesses.update(partyId, write, OWNER_ID, true, true);
	const both = async (one: () => Promise<unknown>) => {
		const done = await Promise.allSettled([one(), one()]);
		const lost = done.find((each): each is PromiseRejectedResult => each.status === 'rejected');
		return [
			done.filter((each) => each.status === 'fulfilled').length,
			await refusal(Promise.reject(lost?.reason as Error)),
		];
	};

	describe('a business with open orders', () => {
		it('gives the ticked orders its new details once, however often Save is pressed', async () => {
			const [taken, left] = [await openOrder(), await openOrder()];
			const pan = 'AABFN9001K';
			const moved = { gstin: gstin('10', pan), pan, stateCode: '10', registeredAddress: PLACE };
			expect(await refusal(saveBusiness(await business(moved)))).toBe('detail_change_needed');
			const view = await service(app, DetailChangesService).view(
				{ kind: 'business', id: partyId },
				{ on: TODAY, stateCode: '10' },
				owner,
				new Date(),
			);
			expect(view.work).toHaveLength(2);
			expect(view.work.every((row) => row.igst)).toBe(true);
			const write = await business({ ...moved, change: change({ take: [taken] }) });
			expect(await both(() => saveBusiness(write))).toEqual([1, 'stale_revision']);
			const order = await shop.orderNow(taken);
			expect(order.buyer).toMatchObject({ name: NEW, gstin: moved.gstin });
			expect(order.addresses?.billing).toMatchObject({ line1: PLACE.line, gstStateCode: '10' });
			expect(order.buyerBefore).toHaveLength(1);
			expect(await shop.orderNow(left)).toMatchObject({
				buyer: { name: expect.stringMatching(/^Nila Traders \d/) },
			});
			const saved = await shop.businesses.get(partyId);
			expect(saved.details?.map(({ legalName }) => legalName)).toEqual([expect.any(String), NEW]);
			expect(await lines('business.update')).toMatchObject([{ change: 'day', on: TODAY, took: [`ST-${taken}`] }]);
		});

		it('leaves the business and its orders as they were when the save stops before its line in the edit log', async () => {
			const taken = await openOrder();
			const before = [await shop.businesses.get(partyId), await shop.orderNow(taken)];
			const log = app.get<AuditLogRepository>(AUDIT_LOG_REPOSITORY, { strict: false });
			const write = await business({ change: change({ take: [taken] }) });
			vi.spyOn(log, 'append').mockRejectedValueOnce(new Error('the server stopped'));
			await expect(saveBusiness(write)).rejects.toThrow('the server stopped');
			expect([await shop.businesses.get(partyId), await shop.orderNow(taken)]).toEqual(before);
			expect(await lines('business.update')).toEqual([]);
		});

		it('leaves an order that got its invoice while the window was open', async () => {
			const taken = await openOrder();
			const write = await business({ change: change({ take: [taken] }) });
			const papers = app.get<DetailPapersPort>(DETAIL_PAPERS, { strict: false });
			const before = await shop.orderNow(taken);
			meanwhile(papers, 'openWork', 'before', () =>
				shop.orders.update({ ...before, status: 'cancelled' }, before.revision ?? 0),
			);
			await saveBusiness(write);
			expect(await shop.orderNow(taken)).toMatchObject({ status: 'cancelled', buyer: before.buyer });
		});

		it('sends the messages about its open orders to its new contact, whatever was ticked', async () => {
			const id = await openOrder();
			const { legalName } = await shop.businesses.get(partyId);
			const mobile = { countryCallingCode: '91', number: '9830012345' };
			const contacts = [{ name: 'Nila', email: 'nila@example.com', mobile, isAccounts: true }];
			await saveBusiness(await business({ legalName, contacts }));
			expect((await shop.orderNow(id)).buyer).toMatchObject({ email: 'nila@example.com', mobile });
		});
	});

	describe('a party whose first paper goes out while its form is being saved', () => {
		const papers = () => app.get<DetailPapersPort>(DETAIL_PAPERS, { strict: false });
		/** What makes their first paper: the payment voucher of a bill of theirs. */
		const billed = async () => {
			const { id } = await shop.bill(partyId, 1_000, '2026-11-02');
			return () => shop.payBill(id, 500, TODAY);
		};
		/** The form as opened now, with a new name typed on it; what comes back presses Save. */
		const FORMS: Record<string, () => Promise<() => Promise<unknown>>> = {
			'the business’s form': async () => {
				const write = await business({});
				return () => saveBusiness(write);
			},
			'the supplier’s form': async () => {
				const from = await suppliers().get(partyId);
				const write = SupplierWrite.parse({ ...from, legalName: NEW, change: null });
				return () => suppliers().update(partyId, write, OWNER_ID);
			},
		};
		const RUNS = { before: 1, after: 2 };

		for (const [form, opened] of Object.entries(FORMS)) {
			for (const when of ['before', 'after'] as const)
				it(`is asked about from ${form} when it goes out just ${when} the papers are looked up`, async () => {
					const pay = await billed();
					const press = await opened();
					const { legalName } = await shop.businesses.get(partyId);
					const asked = meanwhile(papers(), 'carried', when, pay);
					expect(await refusal(press())).toBe('detail_change_needed');
					expect(asked.calls()).toBe(RUNS[when]);
					expect((await shop.businesses.get(partyId)).legalName).toBe(legalName);
				});

			it(`is refused from ${form} over what somebody saved since, before anything is asked`, async () => {
				await (
					await billed()
				)();
				const press = await opened();
				const { legalName } = await shop.businesses.get(partyId);
				const other = await business({ legalName, notes: 'Pays by cheque' });
				meanwhile(papers(), 'carried', 'before', () => saveBusiness(other));
				expect(await refusal(press())).toBe('stale_revision');
				expect(await shop.businesses.get(partyId)).toMatchObject({ legalName, notes: 'Pays by cheque' });
			});
		}
	});

	describe('a paper made while the details of its party are being saved', () => {
		const MOVED = { line: '9 Example Lane', city: 'Kolkata', pin: '700016' };
		const THERE = '9 Example Lane, Kolkata 700016';
		const paid = { paidOn: TODAY, mode: 'bank_transfer' as const, reference: 'UTR 1' };
		const numbers = () => app.get<NumberAllocatorPort>(NUMBER_ALLOCATOR, { strict: false });
		/** Their new name and address, saved whole when the paper's step first calls this. */
		const movesAt = async <Store extends object>(store: Store, method: keyof Store & string) => {
			const write = await business({ registeredAddress: MOVED });
			meanwhile(store, method, 'before', () => saveBusiness(write));
		};

		it('is an expense bill’s voucher with their new name and address', async () => {
			const { id } = await shop.bill(partyId, 1_000, '2026-11-02');
			await movesAt(numbers(), 'issue');
			const { voucher } = await shop.payBill(id, 500, TODAY);
			expect(voucher).toMatchObject({ payeeName: NEW, payeeAddress: THERE });
		});

		it('is found with its bill and its supplier when they were renamed between the bill and the payment', async () => {
			const bill = await shop.bill(partyId, 1_000, '2026-11-02');
			await saveBusiness(await business({ registeredAddress: MOVED }));
			const { voucher } = await shop.payBill(bill.id, 500, TODAY);
			expect(voucher).toMatchObject({ payeeName: NEW, payeeAddress: THERE });
			expect(await shop.billNow(bill.id)).toMatchObject({ supplierName: bill.supplierName, paidINR: 500 });
			expect(bill.supplierName).not.toBe(NEW);
			const ofBill = await service(app, ExpenseBillsService).paymentVouchers(bill.id);
			const { statement, owedINR } = await suppliers().summary(partyId);
			const paidRow = statement.find((row) => row.documentNumber === voucher.number);
			expect([ofBill.map(({ id }) => id), paidRow?.paidOrCreditedINR, owedINR]).toEqual([[voucher.id], 500, 680]);
		});

		it('is a stock bill’s voucher with their new name and address, and the purchase entry keeps its own', async () => {
			const { entry } = await buy(app, {
				...{
					supplierId: partyId,
					locationId: shop.storeId,
					number: `P/${key().slice(0, 8)}`,
					date: '2026-11-02',
				},
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 100 }],
			});
			await movesAt(numbers(), 'issue');
			const write = SupplierPaymentWrite.parse({ ...paid, amountINR: 350 });
			const done = await service(app, SelfInvoicesService).payPurchaseEntry(entry.id, write, owner);
			expect(done.voucher).toMatchObject({ payeeName: NEW, payeeAddress: THERE });
			expect(done.entry.supplierName).toBe(entry.supplierName);
			expect(entry.supplierName).not.toBe(NEW);
		});

		it('is an advance’s voucher with their new name and address', async () => {
			await movesAt(app.get<SupplierRepository>(SUPPLIER_REPOSITORY, { strict: false }), 'claimPrepayments');
			const write = SupplierAdvanceWrite.parse({ ...paid, amountINR: 300, requestKey: key() });
			const made = service(app, SupplierPrepaymentsService).payAdvance(
				partyId,
				write,
				{ id: shop.bankId },
				owner,
			);
			expect(await made).toMatchObject({ payeeName: NEW, payeeAddress: THERE });
		});

		it('is the voucher of a bill from before the books with their new name and address', async () => {
			const openings = service(app, PartyOpeningsService);
			const old = { number: 'OLD/1', date: '2026-02-10', dueOn: '2026-02-25', amountINR: 1_000 };
			const bill = await openings.add(
				partyId,
				PartyOpeningWrite.parse({ requestKey: key(), side: 'payable', kind: 'bill', ...old }),
				owner,
			);
			await movesAt(numbers(), 'issue');
			const write = PartyOpeningPayWrite.parse({ ...paid, amountINR: 400, version: bill.version });
			const { opening, voucher } = await openings.pay(partyId, bill.id, write, owner);
			expect(voucher).toMatchObject({ payeeName: NEW, payeeAddress: THERE });
			expect(opening.partyName).toBe(bill.partyName);
		});

		it('is a self-invoice with their new name and address, though its draft was saved with the old ones', async () => {
			partyId = await shop.business({ kind: 'unregistered', gstin: null }, null);
			const invoices = service(app, SelfInvoicesService);
			const draft = await invoices.create(
				SelfInvoiceWrite.parse({
					...{ supplierId: partyId, ruleKey: 'shop_rent', forMonth: '2026-11', receivedOn: '2026-11-05' },
					...{ taxableINR: 2_000, locationId: shop.storeId },
				}),
				owner,
			);
			await movesAt(numbers(), 'issue');
			const issued = await invoices.issue(draft.id, draft.version, owner);
			expect(issued).toMatchObject({ supplierName: NEW, supplierAddress: THERE });
		});
	});

	describe('two people who have the same business open', () => {
		const book = () => service(app, BusinessAddressesService);
		const godown = (revision: number | undefined) => ({
			...{
				fullName: 'Nila',
				line1: '4 Godown Lane',
				city: 'Kolkata',
				state: 'West Bengal',
				subdivisionCode: 'WB',
			},
			...{ postalCode: '700016', countryCode: 'IN', mobile: { countryCallingCode: '91', number: '9830012345' } },
			...{ label: 'Godown', isDefault: false, revision },
		});
		/** What a refused save leaves alone: the record with its dated details, and the edit log. */
		const now = async () => [await shop.businesses.get(partyId), await lines('business.update')];

		it('refuses the second one’s address, and then their Save, so the old name does not come back', async () => {
			const open = await shop.businesses.get(partyId);
			const first = await business({ change: change() });
			// The second one's form has the old name on it, and no answer about a change: to them nothing changed.
			const second = await business({ legalName: open.legalName, notes: 'Pays by cheque' });
			const kept = await book().add(partyId, BusinessAddressWrite.parse(godown(open.revision)), OWNER_ID);
			const [{ id: addressId = '' } = {}] = kept.addresses;
			const renamed = await saveBusiness({ ...first, revision: kept.revision });
			expect(renamed.details?.map(({ legalName }) => legalName)).toEqual([open.legalName, NEW]);
			const before = await now();
			const stale = kept.revision;
			for (const press of [
				() => book().add(partyId, BusinessAddressWrite.parse(godown(stale)), OWNER_ID),
				() => book().replace(partyId, addressId, BusinessAddressWrite.parse(godown(stale)), OWNER_ID),
				() => book().remove(partyId, addressId, stale, OWNER_ID),
				() => saveBusiness({ ...second, revision: stale }),
			])
				expect(await refusal(press())).toBe('stale_revision');
			expect(await now()).toEqual(before);
		});

		it('keeps one of two addresses saved at the same moment, with one line in the edit log', async () => {
			const { revision, addresses } = await shop.businesses.get(partyId);
			const typed = BusinessAddressWrite.parse(godown(revision));
			expect(await both(() => book().add(partyId, typed, OWNER_ID))).toEqual([1, 'stale_revision']);
			const saved = await shop.businesses.get(partyId);
			expect([saved.addresses.length, saved.revision]).toEqual([addresses.length + 1, revision + 1]);
			expect(await lines('business.update')).toHaveLength(1);
			const [{ id: addressId = '' } = {}] = saved.addresses;
			expect(await both(() => book().remove(partyId, addressId, saved.revision, OWNER_ID))).toEqual([
				1,
				'stale_revision',
			]);
		});

		it('leaves the address as it was when the save stops before its line in the edit log', async () => {
			const before = await now();
			const log = app.get<AuditLogRepository>(AUDIT_LOG_REPOSITORY, { strict: false });
			vi.spyOn(log, 'append').mockRejectedValueOnce(new Error('the server stopped'));
			const { revision } = await shop.businesses.get(partyId);
			const typed = BusinessAddressWrite.parse(godown(revision));
			await expect(book().add(partyId, typed, OWNER_ID)).rejects.toThrow('the server stopped');
			expect(await now()).toEqual(before);
		});
	});

	describe('a supplier with purchase orders', () => {
		const orders = () => service(app, PurchaseOrdersService);
		const draft = () =>
			orders().create(
				PurchaseOrderWrite.parse({
					supplierId: partyId,
					expectedBy: '2026-12-01',
					deliverToLocationId: shop.storeId,
					lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 6, agreedPriceINR: 100, gstRatePct: 5 }],
				}),
				OWNER_ID,
				owner,
			);
		const send = (id: string) => orders().send(id, { via: 'pdf' } as never, OWNER_ID);
		const now = (id: string) =>
			app
				.get<PurchaseOrderRepository>(PURCHASE_ORDER_REPOSITORY, { strict: false })
				.findById(id) as Promise<PurchaseOrder>;
		const typed = (from: Supplier, more: object = {}) =>
			SupplierWrite.parse({ ...from, legalName: NEW, change: change(), ...more });

		it('gives ticked drafts the new details, and the others go out with the ones from before', async () => {
			const old = (await suppliers().get(partyId)).legalName;
			const [taken, left, sent] = [await draft(), await draft(), await send((await draft()).id)];
			const write = typed(await suppliers().get(partyId), {
				change: change({ take: [taken.id], leave: [left.id], sendAgain: [sent.id] }),
			});
			expect(await both(() => suppliers().update(partyId, write, OWNER_ID))).toEqual([1, 'stale_revision']);
			expect((await send(taken.id)).supplierOnPaper).toMatchObject({ legalName: NEW });
			expect((await send(left.id)).supplierOnPaper).toMatchObject({ legalName: old, copied: 'beforeChange' });
			// The one they already have says what it said until it goes out again.
			expect(await now(sent.id)).toMatchObject({ supplierOnPaper: { legalName: old }, sendNewDetails: true });
			expect(await send(sent.id)).toMatchObject({ supplierOnPaper: { legalName: NEW }, sendNewDetails: false });
			expect(await lines('purchase.supplier.update')).toMatchObject([
				{ change: 'day', took: [taken.number], kept: [left.number], toSendAgain: [sent.number] },
			]);
		});

		it('is not saved over somebody else’s newer one, and the refusal names them', async () => {
			const read = await suppliers().get(partyId);
			await saveBusiness(await business({ legalName: read.legalName, notes: 'Pays by cheque' }));
			const refused = await suppliers()
				.update(partyId, typed(read), OWNER_ID)
				.catch((error: { response: object }) => error.response);
			expect(refused).toMatchObject({
				issues: [
					{ code: 'stale_revision', params: { changedByYou: 1, changedAt: expect.stringContaining(TODAY) } },
				],
			});
			expect((await suppliers().get(partyId)).legalName).toBe(read.legalName);
		});

		it('keeps the name the first of two people gave, with no dated change for the second', async () => {
			const open = await suppliers().get(partyId);
			const first = await suppliers().update(partyId, typed(open), OWNER_ID);
			expect(first.details?.map(({ legalName }) => legalName)).toEqual([open.legalName, NEW]);
			// The second form still has the old name, and its person only changed the notes.
			const second = typed(open, { legalName: open.legalName, notes: 'Pays by cheque', change: null });
			expect(await refusal(suppliers().update(partyId, second, OWNER_ID))).toBe('stale_revision');
			// Not even with an answer of their own about what the older copy would change back.
			const back = typed(open, { legalName: open.legalName });
			expect(await refusal(suppliers().update(partyId, back, OWNER_ID))).toBe('stale_revision');
			expect(await suppliers().get(partyId)).toEqual(first);
			expect(await lines('purchase.supplier.update')).toHaveLength(1);
		});

		it('leaves the supplier and its drafts as they were when the save stops between its writes', async () => {
			const { id } = await draft();
			const before = [await suppliers().get(partyId), await now(id)];
			const log = app.get<AuditLogRepository>(AUDIT_LOG_REPOSITORY, { strict: false });
			const write = typed(await suppliers().get(partyId), { change: change({ take: [id] }) });
			vi.spyOn(log, 'append').mockRejectedValueOnce(new Error('the server stopped'));
			await expect(suppliers().update(partyId, write, OWNER_ID)).rejects.toThrow('the server stopped');
			expect([await suppliers().get(partyId), await now(id)]).toEqual(before);
		});

		it('leaves a draft that was sent while the window was open', async () => {
			const { id } = await draft();
			const old = (await suppliers().get(partyId)).legalName;
			const write = typed(await suppliers().get(partyId), { change: change({ take: [id] }) });
			meanwhile(app.get<DetailPapersPort>(DETAIL_PAPERS, { strict: false }), 'carried', 'before', () => send(id));
			expect(await suppliers().update(partyId, write, OWNER_ID)).toMatchObject({ legalName: NEW });
			expect(await now(id)).toMatchObject({ status: 'sent', supplierOnPaper: { legalName: old } });
		});
	});
});
