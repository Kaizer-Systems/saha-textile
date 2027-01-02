import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	DATA_MIGRATIONS,
	MongoAdminOrderRepository,
	MongoLedgerRepository,
	OrderModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BusinessWrite,
	type ExpenseBill,
	ExpenseBillPayWrite,
	ExpenseBillWrite,
	type LedgerEntry,
	MoneyLandingWrite,
	OpenOrderClose,
	Order,
	type SetOffSetting,
	SetOffWrite,
} from '@saha-textile/contracts';
import { rolesOf } from '@saha-textile/core-domain';
import { expect, vi } from 'vitest';

import { OpenOrdersService } from '../../src/admin-orders/open-orders.service';
import { BusinessSetOffService } from '../../src/business-set-off/business-set-off.service';
import { CompanyService } from '../../src/company/company.service';
import { ExpenseBillsService } from '../../src/expense-bills/expense-bills';
import { InvoicesService } from '../../src/invoicing/invoices.service';
import { LedgerService } from '../../src/ledger/ledger.service';
import { MoneyLandingService } from '../../src/ledger/money-landing';
import { BusinessesService } from '../../src/orders-setup/businesses.service';
import { PurchaseEntriesService } from '../../src/purchasing/purchase-entries.service';
import { SupplierDues } from '../../src/purchasing/supplier-dues';
import { SuppliersService } from '../../src/purchasing/suppliers.service';
import { BooksReportsService } from '../../src/reports/books-reports.service';
import { ShippingAdminService } from '../../src/shipping/shipping-admin.service';
import { gstin, key, OWNER_ID, owner, rs, service } from './boot';
import { oneStore } from './one-store';

export const ACTOR = { id: OWNER_ID, name: 'Owner', mayPostWhenClosed: true };

const address = {
	fullName: 'Nila Traders',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	stateCode: '19',
	postalCode: '700016',
	country: 'IN',
};

/**
 * A company whose books are set up and businesses that both buy from it and sell to it, for the set-off suites: real
 * orders on account with their tax invoices on one side, real expense bills on the other, and one comparison of
 * everything that must agree after each step.
 */
export class TwoAccounts {
	readonly ledger = new MongoLedgerRepository();
	readonly orders = new MongoAdminOrderRepository();
	storeId = '';
	bankId = '';
	private pans = 0;

	constructor(readonly app: NestFastifyApplication) {}

	async setUp(startsOn: string, today: string, kind: 'proprietorship' | 'partnership' = 'partnership') {
		// The RETAIL zone, which every business belongs to until it is given another.
		await DATA_MIGRATIONS.find((row) => row.id.startsWith('0010'))?.up();
		this.today(today);
		const made = await oneStore(this.app, startsOn, kind);
		this.storeId = made.storeId;
		this.bankId = made.bankId;
		await this.switches({ tax_invoices: true, business_accounts: true });
		await service(this.app, MoneyLandingService).save(
			MoneyLandingWrite.parse({
				receivedByBank: made.bankId,
				paidByBank: made.bankId,
				expectedUpdatedAt: null,
			}),
			OWNER_ID,
		);
		// Delivery is not under test: every parcel goes free.
		vi.spyOn(service(this.app, ShippingAdminService), 'tryCart').mockResolvedValue({
			status: 'priced',
			zone: 'domestic',
			amountINR: 0,
			groups: [],
			lines: [],
		} as never);
	}

	today(day: string) {
		vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));
	}

	/** Time passes between two steps, as it does between two screens. */
	minute() {
		vi.setSystemTime(new Date(Date.now() + 60_000));
	}

	switches(next: Record<string, boolean>) {
		return service(this.app, CompanyService)
			.saveFeatures(next, OWNER_ID, true, null)
			.catch(async () => {
				const saved = await service(this.app, CompanyService).features();
				return service(this.app, CompanyService).saveFeatures(next, OWNER_ID, true, saved.updatedAt);
			});
	}

	get setOffs() {
		return service(this.app, BusinessSetOffService);
	}

	get businesses() {
		return service(this.app, BusinessesService);
	}

	/** A business that buys and sells, registered in West Bengal, under an agreement signed when the books began. */
	async business(over: Record<string, unknown> = {}, agreement: object | null = { signedOn: '2026-04-01' }) {
		this.pans += 1;
		const made = await this.businesses.create(
			BusinessWrite.parse({
				legalName: `Nila Traders ${this.pans}`,
				businessType: 'other',
				kind: 'regular',
				gstin: gstin('19', `AABFN${String(1000 + this.pans)}K`),
				pan: `AABFN${String(1000 + this.pans)}K`,
				stateCode: '19',
				registeredAddress: { line: '10 Sample Street', city: 'Kolkata', pin: '700016' },
				sellsToUs: true,
				supplier: { paymentTermsDays: 15, usesItemCodes: false },
				customer: { zoneId: 'zone_retail', creditLimitINR: 500_000, creditDays: 30 },
				...over,
			}),
			OWNER_ID,
			true,
			true,
		);
		if (agreement)
			await this.businesses.setSetOff(
				made.id,
				{
					mode: 'agreement',
					revision: made.revision,
					reference: 'Letter 1',
					validUntil: null,
					mediaId: 'med_1',
					signedOn: '',
					...agreement,
				},
				OWNER_ID,
			);
		return made.id;
	}

	/** The business's set-off setting, over the business as it stands. */
	async setOffWith(id: string, setting: SetOffSetting) {
		const { revision } = await this.businesses.get(id);
		return this.businesses.setSetOff(id, { ...setting, revision }, OWNER_ID);
	}

	/** Their expense bill: `taxable` before GST of 18%, posted on its day. */
	async bill(supplierId: string, taxableINR: number, billDate: string, over: Record<string, unknown> = {}) {
		this.minute();
		const bills = service(this.app, ExpenseBillsService);
		const chart = await service(this.app, LedgerService).chart();
		const ledgerId = (name: string) => chart.ledgers.find((ledger) => ledger.name === name)?.id;
		const { line, ...rest } = over as { line?: Record<string, unknown> };
		const draft = await bills.create(
			ExpenseBillWrite.parse({
				supplierId,
				billNumber: `B/${key().slice(0, 8)}`,
				billDate,
				locationId: this.storeId,
				lines: [
					{
						expenseLedgerId: ledgerId('Repairs and maintenance') ?? ledgerId('Rent'),
						what: 'Loom repairs',
						taxableINR,
						gstRatePct: 18,
						...line,
					},
				],
				...rest,
			}),
		);
		return bills.post(draft.id, owner);
	}

	billNow(id: string): Promise<ExpenseBill> {
		return service(this.app, ExpenseBillsService).get(id);
	}

	/** What a bill still owes, as its own page works it out. */
	async left(id: string): Promise<number> {
		const bill = await this.billNow(id);
		return Math.round((bill.totalINR - bill.paidINR - (bill.creditedINR ?? 0)) * 100) / 100;
	}

	async payBill(id: string, amountINR: number, paidOn: string, over: Record<string, unknown> = {}) {
		this.minute();
		const bill = await this.billNow(id);
		return service(this.app, ExpenseBillsService).pay(
			id,
			ExpenseBillPayWrite.parse({
				amountINR,
				paidOn,
				mode: 'bank_transfer',
				reference: `UTR ${key().slice(0, 6)}`,
				version: bill.version,
				...over,
			}),
			owner,
		);
	}

	/** An order of one saree at a price GST is inside, on account, with its tax invoice when `invoiced`. */
	async order(id: string, businessId: string, priceINR: number, invoiced = true) {
		this.minute();
		const placedAt = new Date().toISOString();
		await this.orders.create(
			Order.parse({
				id,
				orderNumber: `ST-${id}`,
				currency: 'INR',
				lines: [
					{
						lineId: `${id}_1`,
						productId: 'p_1',
						variationId: 'v_1',
						title: { en: 'Tant Saree' },
						sku: 'ST-1',
						quantity: 1,
						unitPriceINR: priceINR,
						unitPricePaid: priceINR,
						lineTotalINR: priceINR,
						lineTotalPaid: priceINR,
						held: true,
						fromLocationId: this.storeId,
						tax: { hsn: '520852' },
					},
				],
				subtotalINR: priceINR,
				subtotalPaid: priceINR,
				totalINR: priceINR,
				totalPaid: priceINR,
				status: 'open',
				paymentStatus: 'unpaid',
				placedWith: 'keepOpen',
				channel: 'admin',
				shipsFromLocationId: this.storeId,
				buyer: { kind: 'business', businessId, name: 'Nila Traders' },
				addresses: { billing: address, delivery: address },
				createdAt: placedAt,
			}),
			null,
		);
		this.minute();
		await service(this.app, OpenOrdersService).close(
			id,
			OpenOrderClose.parse({ then: 'toAccount', revision: (await this.orderNow(id)).revision }),
			ACTOR,
		);
		if (invoiced) await this.invoice(id);
	}

	/** Packed, as the packing bench leaves it. */
	async packed(id: string) {
		this.minute();
		await OrderModel.updateOne({ _id: id }, { $set: { status: 'packed' } });
	}

	async invoice(id: string) {
		await this.packed(id);
		await service(this.app, InvoicesService).issueBeforeDispatch(await this.orderNow(id), OWNER_ID);
	}

	async orderNow(id: string): Promise<Order> {
		return (await this.orders.findById(id)) as Order;
	}

	async due(id: string): Promise<number | undefined> {
		return (await this.orderNow(id)).balance?.dueINR;
	}

	write(amountINR: number, over: Record<string, unknown> = {}): SetOffWrite {
		return SetOffWrite.parse({
			requestKey: key(),
			amountINR,
			basis: { kind: 'standingAgreement' },
			note: 'Agreed on the phone',
			...over,
		});
	}

	async record(id: string, amountINR: number, over: Record<string, unknown> = {}): Promise<LedgerEntry> {
		this.minute();
		const [row] = await this.setOffs.record(id, this.write(amountINR, over), ACTOR);
		return row as LedgerEntry;
	}

	async undo(id: string, row: LedgerEntry, on: string | null = null) {
		this.minute();
		return this.setOffs.undo(id, row.documentId, { reason: 'Entered on the wrong papers', on }, ACTOR);
	}

	/** Every ledger's balance today by its role or name, debit positive, in paise; and that they come to nothing. */
	async trial(day: string): Promise<Record<string, number>> {
		const books = service(this.app, LedgerService);
		const { ledgers } = await books.chart();
		const balances = Object.entries(await books.balances(day, owner)).filter(([, paise]) => paise !== 0);
		expect(balances.reduce((sum, [, paise]) => sum + paise, 0)).toBe(0);
		return Object.fromEntries(
			balances.map(([id, paise]) => {
				const ledger = ledgers.find((row) => row.id === id);
				return [(ledger && rolesOf(ledger)[0]) ?? ledger?.name ?? id, paise];
			}),
		);
	}

	/**
	 * Everything that must agree, after any step, for these businesses together: the trial balance comes to nothing;
	 * Sundry debtors is what their accounts hold (orders not invoiced yet are a hold, not a debt) and Sundry creditors what
	 * their bills still owe; the business page, its two statements, the supplier's page, statement and row in the
	 * suppliers list, the tile of Purchase entries and the aged lists all say the same. Returns what each owes and is owed.
	 */
	async agree(ids: readonly string[], day: string, notInvoicedINR = 0) {
		const trial = await this.trial(day);
		const reports = service(this.app, BooksReportsService);
		const [customers, suppliers] = [await reports.ageing('customers'), await reports.ageing('suppliers')];
		const open = await service(this.app, SupplierDues).open();
		const listed = await service(this.app, SuppliersService).list({
			filter: 'all',
			page: 1,
			pageSize: 200,
		} as never);
		const { tiles } = await service(this.app, PurchaseEntriesService).list({ filter: 'all', page: 1 } as never);
		expect(rs(tiles.owedINR)).toBe(suppliers.totals.total);
		const of: Record<string, { owesUs: number; weOwe: number }> = {};
		let owesUs = 0;
		let weOwe = 0;
		for (const id of ids) {
			const receivable = await this.businesses.receivableINR(id);
			const payable = await this.businesses.payableINR(id);
			of[id] = { owesUs: receivable, weOwe: payable };
			owesUs += receivable;
			weOwe += payable;
			const query = { page: 1, pageSize: 200 } as const;
			expect((await this.businesses.statement(id, { side: 'receivable', ...query })).closingINR).toBe(receivable);
			expect((await this.businesses.statement(id, { side: 'payable', ...query })).closingINR).toBe(payable);
			const summary = await service(this.app, SuppliersService).summary(id);
			expect(summary.owedINR).toBe(payable);
			expect(summary.statement.at(-1)?.balanceINR ?? 0).toBe(payable);
			expect(listed.items.find((row) => row.id === id)?.owedINR).toBe(Math.max(0, payable));
			expect(open.bySupplier.get(id) ?? 0).toBe(payable);
			expect(customers.rows.find((row) => row.partyId === id)?.total ?? 0).toBe(rs(Math.max(0, receivable)));
			expect(suppliers.rows.find((row) => row.partyId === id)?.total ?? 0).toBe(rs(Math.max(0, payable)));
		}
		expect(trial['debtors_control'] ?? 0).toBe(rs(owesUs - notInvoicedINR));
		expect(trial['creditors_control'] ?? 0).toBe(0 - rs(weOwe));
		return of;
	}
}
