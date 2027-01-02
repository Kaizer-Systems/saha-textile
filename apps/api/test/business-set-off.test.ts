import { ConflictException } from '@nestjs/common';
import { BusinessSetOffService } from '../src/business-set-off/business-set-off.service';
import { AdminBusinessSetOffController } from '../src/business-set-off/business-set-off.controller';
import { SetOffBills } from '../src/business-set-off/set-off-bills';
import { SetOffOrders } from '../src/business-set-off/set-off-orders';
import { describe, expect, it, vi } from 'vitest';
import { dateRulesOver } from './date-rules-memory';
import { NO_OPENINGS } from './no-openings';

/**
 * Set-off between a business's two accounts: the refusals and fallbacks a database run seldom meets (a paper gone between
 * two reads, a payment changed meanwhile, an old set-off's rows). The arithmetic and the races are in
 * business-set-off-replica-set.test.ts and business-set-off-papers-replica-set.test.ts.
 */

const CONTEXT = { session: 's' } as never;
const WHO = { by: 'usr_1', at: '2026-11-20T06:00:00.000Z' };
const ACTOR = { id: 'usr_1' } as never;
const NOW = new Date('2026-11-20T06:00:00.000Z');
const code = async (act: Promise<unknown>): Promise<string> => {
	const error = (await act.then(
		() => null,
		(thrown: unknown) => thrown,
	)) as { getResponse(): { issues: { code: string }[] } } | null;
	return error?.getResponse().issues[0]?.code ?? 'not refused';
};

describe('the set-off routes', () => {
	it('hand each request to the service with who asked', async () => {
		const service = {
			allowedNow: vi.fn(async () => true),
			choices: vi.fn(() => 'choices'),
			record: vi.fn(() => 'recorded'),
			undo: vi.fn(() => 'undone'),
		};
		const routes = new AdminBusinessSetOffController(service as never);
		expect(await routes.switched()).toEqual({ on: true });
		expect(routes.choices('biz_1', { on: '2026-11-20' })).toBe('choices');
		expect(service.choices).toHaveBeenCalledWith('biz_1', '2026-11-20');
		const write = { amountINR: 5 } as never;
		expect(routes.record('biz_1', write)).toBe('recorded');
		expect(service.record).toHaveBeenCalledWith('biz_1', write, expect.objectContaining({ id: null }));
		const undo = { reason: 'Wrong business', on: null };
		expect(routes.undo('biz_1', 'jv_setoff_1', undo)).toBe('undone');
		expect(service.undo).toHaveBeenCalledWith('biz_1', 'jv_setoff_1', undo, expect.objectContaining({ id: null }));
	});
});

const SHARE = { setOffId: 'so_1', number: 'JV/1', date: '2026-11-20', amountINR: 100 };
const UNDONE = { on: '2026-11-21', reason: 'Wrong day', at: WHO.at, by: null, number: 'JV/2' };

function bills(
	papers: { entry?: unknown; expense?: unknown; invoice?: unknown; paid?: unknown[]; openings?: unknown[] } = {},
) {
	const stores = {
		entries: {
			findById: vi.fn(async () => papers.entry ?? null),
			forSupplier: vi.fn(async () => (papers.entry ? [papers.entry] : [])),
			save: vi.fn(async (paper: unknown, _version: number, _context: unknown) => paper),
		},
		expenses: {
			get: vi.fn(async () => papers.expense ?? null),
			list: vi.fn(async () => (papers.expense ? [papers.expense] : [])),
			save: vi.fn(async (paper: unknown, _version: number, _context: unknown) => paper),
		},
		selfInvoices: {
			get: vi.fn(async () => papers.invoice ?? null),
			forSupplier: vi.fn(async () => (papers.invoice ? [papers.invoice] : [])),
			save: vi.fn(async (paper: unknown, _version: number, _context: unknown) => paper),
		},
		vouchers: {
			forSupplier: vi.fn(async () => []),
			forDocument: vi.fn(async () => papers.paid ?? []),
		},
		taxDays: { follow: vi.fn(async () => undefined) },
		filings: { list: vi.fn(async () => []) },
		templates: { ruleSetEntries: vi.fn(async () => []) },
		openingBills: { settle: vi.fn(async () => undefined), unsettle: vi.fn(async () => undefined) },
	};
	const service = new SetOffBills(
		stores.entries as never,
		stores.expenses as never,
		stores.selfInvoices as never,
		stores.vouchers as never,
		stores.taxDays as never,
		stores.filings as never,
		stores.templates as never,
		{ forBusiness: async () => papers.openings ?? [] } as never,
		stores.openingBills as never,
	);
	return { service, ...stores };
}

describe('the bills of a set-off', () => {
	it('reads a bill with no due day as due on its own, and a self-invoice with no bill number of theirs', async () => {
		const { service } = bills({
			expense: {
				id: 'eb_1',
				number: 'EB/1',
				billNumber: 'X',
				billDate: '2026-11-02',
				dueOn: null,
				status: 'posted',
				totalINR: 118,
				taxableINR: 100,
				payableINR: 118,
				paidINR: 0,
				locationId: 'loc_1',
			},
			invoice: {
				id: 'si_1',
				number: 'SI/1',
				status: 'issued',
				date: '2026-11-01',
				taxableINR: 50,
				paidINR: 0,
				locationId: null,
			},
		});
		const { bills: open, advanceINR } = await service.open('biz_1', '2026-11-20');
		expect(open.map(({ id, dueOn, billNumber }) => [id, dueOn, billNumber])).toEqual([
			['si_1', '2026-11-01', ''],
			['eb_1', '2026-11-02', 'X'],
		]);
		expect(advanceINR).toBe(0);
	});

	it('leaves a bill in another currency to its payment, and one dated after the day for a later day', async () => {
		const bill = {
			id: 'eb_1',
			number: 'EB/1',
			billNumber: 'X',
			billDate: '2026-11-02',
			dueOn: '2026-12-02',
			status: 'posted',
			totalINR: 118,
			taxableINR: 118,
			payableINR: 118,
			paidINR: 0,
			locationId: 'loc_1',
		};
		const abroad = await bills({ expense: { ...bill, currency: 'USD' } }).service.open('biz_1', '2026-11-20');
		expect(abroad.leftOut).toEqual([{ id: 'eb_1', number: 'EB/1', why: 'currency' }]);
		const early = await bills({ expense: { ...bill, currency: 'INR' } }).service.open('biz_1', '2026-11-01');
		expect(early.leftOut).toEqual([{ id: 'eb_1', number: 'EB/1', why: 'after_day' }]);
		// Goods that came before the supplier's bill: owed from the bill's day, when the entry is in the books.
		const entry = {
			id: 'pe_1',
			number: 'PE/1',
			billNumber: 'Y',
			billDate: '2026-11-10',
			goodsReceivedOn: '2026-11-05',
			dueOn: '2026-12-10',
			status: 'posted',
			paidINR: 0,
			creditedINR: 0,
			locationId: 'loc_1',
			totals: { totalINR: 50, taxableINR: 50 },
		};
		const goods = await bills({ entry }).service.open('biz_1', '2026-11-20');
		expect(goods.bills.map(({ date }) => date)).toEqual(['2026-11-10']);
	});

	it('refuses a paper gone, never issued, or holding none of the set-off, and saves nothing', async () => {
		const none = bills();
		for (const kind of ['purchaseEntry', 'expenseBill', 'selfInvoice'] as const)
			expect(await code(none.service.settle(kind, 'x', SHARE, WHO, CONTEXT))).toBe('setoff_paper_changed');
		const draft = bills({ invoice: { id: 'si_1', date: null } });
		expect(await code(draft.service.settle('selfInvoice', 'si_1', SHARE, WHO, CONTEXT))).toBe(
			'setoff_paper_changed',
		);
		const other = bills({ entry: { id: 'pe_1', paidINR: 100, version: 2 } });
		expect(await code(other.service.undo('purchaseEntry', 'pe_1', 'so_1', UNDONE, WHO, CONTEXT))).toBe(
			'setoff_paper_changed',
		);
		for (const store of [none.entries, none.expenses, none.selfInvoices, draft.selfInvoices, other.entries])
			expect(store.save).not.toHaveBeenCalled();
	});

	it('refuses a bill somebody else saved at the same moment, and passes a fault of the store on', async () => {
		const settled = (error: Error) => {
			const { service, expenses } = bills({ expense: { id: 'eb_1', paidINR: 0, version: 2 } });
			expenses.save.mockRejectedValue(error);
			return service.settle('expenseBill', 'eb_1', SHARE, WHO, CONTEXT);
		};
		expect(await code(settled(new Error('expense_bill_changed')))).toBe('setoff_paper_changed');
		const fault = new Error('the disk is full');
		await expect(settled(fault)).rejects.toBe(fault);
	});

	it('dates a self-invoice’s tax by its payments that stand: the set-off undone, and a cancelled voucher, no more', async () => {
		const invoice = {
			id: 'si_1',
			date: '2026-11-01',
			gstRegistrationId: 'reg_1',
			taxableINR: 500,
			paidINR: 300,
			version: 7,
			businessSetOffs: [SHARE, { ...SHARE, setOffId: 'so_2', number: 'JV/3', date: '2026-11-19' }],
		};
		const { service, selfInvoices } = bills({
			invoice,
			paid: [
				{ status: 'paid', date: '2026-11-15' },
				{ status: 'cancelled', date: '2026-11-02' },
			],
		});
		await service.undo('selfInvoice', 'si_1', 'so_1', UNDONE, WHO, CONTEXT);
		expect(selfInvoices.save).toHaveBeenCalledWith(
			expect.objectContaining({ paidINR: 200, taxOn: '2026-11-01', updatedBy: 'usr_1' }),
			7,
			CONTEXT,
		);
		const first = bills({ invoice: { ...invoice, businessSetOffs: undefined, paidINR: 0, taxOn: '2026-11-03' } });
		await first.service.settle('selfInvoice', 'si_1', SHARE, WHO, CONTEXT);
		expect(first.selfInvoices.save.mock.calls[0]?.[0]).toMatchObject({ paidINR: 100, businessSetOffs: [SHARE] });
	});
});

function orders(
	over: { payment?: unknown; voided?: unknown; invoices?: unknown[]; order?: unknown; due?: number } = {},
) {
	const stores = {
		open: { listOpenOnAccount: vi.fn(async () => [{ orderId: 'ord_1', dueOn: '2026-12-20' }]) },
		invoices: {
			listForOrder: vi.fn(async () => over.invoices ?? []),
			reopenCredit: vi.fn(async () => undefined),
		},
		payments: {
			findById: vi.fn(async () => over.payment ?? null),
			voidPayment: vi.fn(async () => over.voided ?? null),
		},
		orders: {
			get: vi.fn(async () => over.order ?? { id: 'ord_1', orderNumber: 'ST-1', currency: 'INR', revision: 3 }),
			moneyOf: vi.fn(async () => ({ money: { dueINR: over.due ?? 100, worthINR: 100 } })),
			settleFromReceipt: vi.fn(async () => undefined),
			settle: vi.fn(async () => undefined),
		},
	};
	const service = new SetOffOrders(
		stores.open as never,
		stores.invoices as never,
		stores.payments as never,
		stores.orders as never,
		NO_OPENINGS,
	);
	return { service, ...stores };
}
const ORDER_SHARE = { orderId: 'ord_1', orderNumber: 'ST-1', paymentId: 'pay_1', amountINR: 100 };

describe('the orders of a set-off', () => {
	it('leaves out an order with nothing invoiced, naming none, and takes the order’s own due day for an old invoice', async () => {
		const plain = await orders().service.unpaid('biz_1', '2026-11-20');
		expect(plain).toEqual({ orders: [], leftOut: [], notInvoicedINR: 100 });
		const invoiced = await orders({
			invoices: [
				{ id: 'inv_2', number: 'INV/2', status: 'issued', date: '2026-11-03', totalINR: 40 },
				{ id: 'inv_1', number: 'INV/1', status: 'issued', date: '2026-11-02', totalINR: 60 },
				{ id: 'inv_0', number: 'INV/0', status: 'cancelled', date: '2026-11-01', totalINR: 60 },
			],
		}).service.unpaid('biz_1', '2026-11-20');
		expect(invoiced.orders).toEqual([
			{
				orderId: 'ord_1',
				orderNumber: 'ST-1',
				invoiceNumbers: ['INV/1', 'INV/2'],
				date: '2026-11-02',
				dueOn: '2026-12-20',
				leftINR: 100,
			},
		]);
		// Two of one day stand in the order of their numbers.
		const sameDay = await orders({
			invoices: ['INV/8', 'INV/7'].map((number) => ({
				id: number,
				number,
				status: 'issued',
				date: '2026-11-02',
				totalINR: 50,
			})),
		}).service.unpaid('biz_1', '2026-11-20');
		expect(sameDay.orders[0]?.invoiceNumbers).toEqual(['INV/7', 'INV/8']);
	});

	it('leaves an order in another currency to its payment, and one invoiced after the day for a later day', async () => {
		const abroad = await orders({
			order: { id: 'ord_1', orderNumber: 'ST-1', currency: 'USD', revision: 1 },
			invoices: [{ id: 'inv_1', number: 'INV/1', status: 'issued', date: '2026-11-02', totalINR: 100 }],
		}).service.unpaid('biz_1', '2026-11-20');
		expect(abroad).toMatchObject({ orders: [], leftOut: [{ id: 'ord_1', number: 'ST-1', why: 'currency' }] });
		const later = await orders({
			invoices: [{ id: 'inv_1', number: 'INV/1', status: 'issued', date: '2026-11-21', totalINR: 100 }],
		}).service.unpaid('biz_1', '2026-11-20');
		expect(later.leftOut).toEqual([{ id: 'ord_1', number: 'ST-1', why: 'after_day' }]);
	});

	it('refuses an undo whose payment is gone, was undone or went back out, and allows one that stands', async () => {
		const why = async (payment: unknown) => {
			const refusal = await orders({ payment }).service.undoRefusal([ORDER_SHARE]);
			return (refusal?.getResponse() as { issues: { code: string; params?: unknown }[] } | undefined)?.issues[0];
		};
		expect(await why(null)).toMatchObject({
			code: 'setoff_payment_not_received',
			params: { order: 'ST-1' },
		});
		expect(await orders().service.undoRefusal([])).toBeNull();
	});

	it('refuses an undo when the payment changed meanwhile, and touches neither order nor invoice', async () => {
		const undo = { on: '2026-11-21', reason: 'Wrong day', voucherId: 'jv_2' };
		const changed = orders();
		expect(await code(changed.service.undo(ORDER_SHARE, undo, ACTOR, CONTEXT, NOW))).toBe('setoff_payment_changed');
		expect([changed.orders.settle.mock.calls, changed.invoices.reopenCredit.mock.calls]).toEqual([[], []]);
		const done = orders({ voided: { id: 'pay_1' } });
		await done.service.undo(ORDER_SHARE, undo, ACTOR, CONTEXT, NOW);
		expect(done.orders.settle).toHaveBeenCalledTimes(1);
		expect(done.invoices.reopenCredit).toHaveBeenCalledWith('ord_1', CONTEXT);
	});
});

const ROW = {
	id: 'led_jv_setoff_k1_receivable',
	businessId: 'biz_1',
	side: 'receivable',
	kind: 'setOff',
	amountINR: -100,
	documentType: 'journal',
	documentId: 'jv_setoff_k1',
	documentNumber: 'JV/1',
	note: 'Agreed',
	agreement: null,
	at: '2026-11-20T06:00:00.000Z',
	by: 'usr_1',
};

function service(
	over: {
		rows?: unknown[];
		reversal?: unknown;
		bills?: unknown[];
		orders?: unknown[];
		worked?: ReadonlyMap<string, number>;
		/** None for a service built by hand: the API always has them. */
	} = {},
) {
	const parts = {
		businesses: {
			get: vi.fn(async () => ({
				id: 'biz_1',
				legalName: 'Roy Textiles LLP',
				abroad: null,
				setOff: { mode: 'agreement', signedOn: '2026-01-01', validUntil: null },
			})),
			setOffOpen: vi.fn(async () => true),
		},
		bills: {
			open: vi.fn(async () => ({ bills: over.bills ?? [], leftOut: [], netINR: 100, advanceINR: 0 })),
			settle: vi.fn(async () => undefined),
			undo: vi.fn(async () => undefined),
		},
		orders: {
			unpaid: vi.fn(async () => ({ orders: over.orders ?? [], leftOut: [], notInvoicedINR: 0 })),
			settle: vi.fn(async (order: object, amountINR: number) => ({ ...order, paymentId: 'pay_1', amountINR })),
			undoRefusal: vi.fn(async () => null),
			undo: vi.fn(async () => undefined),
		},
		numbers: { issue: vi.fn(async () => 'JV/9') },
		books: {
			post: vi.fn(async (_entry: { lines: unknown[] }, _context: unknown, _by: unknown) => ({
				id: 'jv_1',
				number: 'JV/1',
			})),
			undoHold: vi.fn(async () => null),
			undoByKeys: vi.fn(async () => over.reversal ?? null),
			ensureRoleLedger: vi.fn(async () => 'led_tds_receivable'),
		},
		tds: {
			prepare: vi.fn(async () => null),
			reverse: vi.fn(async () => undefined),
			workedOn: vi.fn(async (_id: string) => over.worked ?? new Map<string, number>()),
		},
		deducted: {
			insertReceivable: vi.fn(async (_row: unknown) => undefined),
			reverseReceivables: vi.fn(async () => undefined),
		},
		templates: { booksSetUp: vi.fn(async () => true) },
		accounts: {
			append: vi.fn(async (row: unknown) => row),
			balance: vi.fn(async () => 100),
			forDocument: vi.fn(async () => over.rows ?? []),
			findReversalOf: vi.fn(async () => null),
		},
		company: { getFeatures: vi.fn(async () => null) },
		locations: {
			list: vi.fn(async () => [
				{
					id: 'loc_1',
					active: true,
					warehouse: true,
					shipsOnline: true,
					createdAt: '2026-01-01T00:00:00.000Z',
				},
			]),
		},
		turns: { takeTurns: vi.fn(async () => undefined) },
		transactions: { withTransaction: vi.fn(async (run: (context: unknown) => unknown) => run(CONTEXT)) },
		audit: { append: vi.fn(async () => undefined), record: vi.fn(async () => undefined) },
		dates: dateRulesOver(),
	};
	const made = new BusinessSetOffService(
		...(Object.values(parts) as unknown as ConstructorParameters<typeof BusinessSetOffService>),
	);
	return { made, ...parts };
}
const WRITE = {
	requestKey: 'k1',
	amountINR: 100,
	basis: { kind: 'standingAgreement' },
	note: 'Agreed',
	bills: [],
	orders: [],
	tds: null,
} as never;
const NOBODY = { id: null } as never;

describe('recording and undoing a set-off', () => {
	it('offers TDS on what of a bill no earlier payment had TDS worked on, never below nothing', async () => {
		const bill = (id: string, leftINR: number, leftBeforeGstINR: number) => ({
			kind: 'expenseBill',
			id,
			leftINR,
			leftBeforeGstINR,
			beforeGstINR: 100_000,
			locationId: 'loc_1',
		});
		const { made, tds } = service({
			bills: [
				// ₹1,18,000 each: untouched; ₹42,000 paid with TDS on the whole; ₹47,200 paid with TDS on its own share.
				bill('eb_new', 118_000, 100_000),
				bill('eb_whole', 76_000, 64_406.78),
				bill('eb_share', 70_800, 60_000),
				// Lowered by a credit note after TDS was worked on the whole of it.
				{ ...bill('eb_lowered', 23_600, 20_000), beforeGstINR: 80_000 },
			],
			worked: new Map([
				['eb_whole', 100_000],
				['eb_share', 40_000],
				['eb_lowered', 100_000],
			]),
		});
		const { bills: offered } = await made.choices('biz_1', '2026-11-20', NOW);
		expect(offered.map(({ id, leftBeforeGstINR }) => [id, leftBeforeGstINR])).toEqual([
			['eb_new', 100_000],
			['eb_whole', 0],
			['eb_share', 60_000],
			['eb_lowered', 0],
		]);
		// The shop's own place and the whole paper stay on the server.
		expect(offered[0]).not.toHaveProperty('beforeGstINR');
		expect(offered[0]).not.toHaveProperty('locationId');
		expect(tds.workedOn).toHaveBeenCalledWith('biz_1');
	});

	it('is today’s when no day is sent, at the bill’s location or the company’s own, by the system when nobody is named', async () => {
		const bill = {
			kind: 'selfInvoice',
			id: 'si_1',
			number: 'SI/1',
			billNumber: '',
			date: '2026-11-01',
			dueOn: '2026-11-01',
			leftINR: 100,
			leftBeforeGstINR: 100,
			beforeGstINR: 100,
			locationId: null,
		};
		const order = {
			orderId: 'ord_1',
			orderNumber: 'ST-1',
			invoiceNumbers: ['INV/1'],
			date: '2026-11-02',
			dueOn: null,
			leftINR: 100,
		};
		const {
			made,
			books,
			bills: kept,
		} = service({
			bills: [bill],
			orders: [order, { ...order, orderId: 'ord_2', orderNumber: 'ST-2', date: '2026-11-03' }],
		});
		expect(await made.choices('biz_1', undefined, NOW)).toMatchObject({ on: '2026-11-20', mostINR: 100 });
		const [row] = await made.record('biz_1', WRITE, NOBODY, NOW);
		expect(row).toMatchObject({
			by: 'system',
			agreement: null,
			setOff: {
				on: '2026-11-20',
				voucherId: 'jv_1',
				// The oldest order takes all of it.
				orders: [{ orderId: 'ord_1', amountINR: 100 }],
			},
		});
		expect(books.post.mock.calls[0]?.[0].lines).toEqual([
			expect.objectContaining({ locationId: 'loc_1', narration: 'Roy Textiles LLP' }),
			expect.objectContaining({ locationId: 'loc_1', narration: 'Roy Textiles LLP' }),
		]);
		expect(kept.settle).toHaveBeenCalledTimes(1);
	});

	it('answers the same press with the set-off it made, and refuses other figures under its key', async () => {
		const { made, books } = service({ rows: [{ ...ROW, documentNumber: null }] });
		expect(await made.record('biz_1', WRITE, ACTOR, NOW)).toHaveLength(1);
		expect(await code(made.record('biz_1', { ...(WRITE as object), amountINR: 50 } as never, ACTOR, NOW))).toBe(
			'setoff_already_recorded',
		);
		expect(books.post).not.toHaveBeenCalled();
	});

	it('answers it with its papers picked as they were, whatever their order', async () => {
		const setOff = {
			voucherId: 'jv_1',
			on: '2026-11-20',
			tdsINR: 0,
			bills: [
				{ kind: 'purchaseEntry', id: 'pe_1', number: 'PE/1', amountINR: 60 },
				{ kind: 'expenseBill', id: 'eb_1', number: 'EB/1', amountINR: 40 },
			],
			orders: [ORDER_SHARE],
		};
		const { made } = service({ rows: [{ ...ROW, setOff }] });
		const again = (over: object) =>
			made.record('biz_1', { ...(WRITE as object), on: '2026-11-20', ...over } as never, ACTOR, NOW);
		const picked = [
			{ kind: 'expenseBill', id: 'eb_1', amountINR: 40 },
			{ kind: 'purchaseEntry', id: 'pe_1', amountINR: 60 },
		];
		expect(await again({ bills: picked, orders: [{ orderId: 'ord_1', amountINR: 100 }] })).toHaveLength(1);
		expect(await code(again({ bills: picked.slice(1) }))).toBe('setoff_already_recorded');
		expect(await code(again({ on: '2026-11-19' }))).toBe('setoff_already_recorded');
	});

	it('answers it with the TDS they deducted as it was, and refuses another figure of it', async () => {
		const setOff = {
			voucherId: 'jv_1',
			on: '2026-11-20',
			tdsINR: 0,
			tdsDeducted: { amountINR: 2, section: '194C' },
			bills: [{ kind: 'purchaseEntry', id: 'pe_1', number: 'PE/1', amountINR: 98 }],
			orders: [ORDER_SHARE],
		};
		// Set off 98 and 2 of TDS they deducted: their order is settled by 100.
		const { made } = service({ rows: [{ ...ROW, setOff }] });
		const again = (amountINR: number, tdsINR: number) =>
			made.record(
				'biz_1',
				{ ...(WRITE as object), amountINR, tdsDeducted: { amountINR: tdsINR, section: '194C' } } as never,
				ACTOR,
				NOW,
			);
		expect(await again(98, 2)).toHaveLength(1);
		const other = await again(97, 3).catch((error: ConflictException) => error.getResponse());
		expect(other).toMatchObject({ issues: [{ code: 'setoff_already_recorded', params: { amountINR: 98 } }] });
	});

	it('is made on a day up to today, under an agreement signed by that day', async () => {
		const own = (signedOn: string) => ({
			...(WRITE as object),
			basis: { kind: 'oneOff', reference: 'Letter 7', signedOn, mediaId: 'med_1' },
		});
		const refused = (write: object) => code(service().made.record('biz_1', write as never, ACTOR, NOW));
		expect(await refused({ ...(WRITE as object), on: '2026-11-21' })).toBe('setoff_on_after_today');
		expect(await refused({ ...own('2026-11-19'), on: '2026-11-18' })).toBe('date_after_event');
		// Signed that very day: what is refused next is that nothing was picked.
		expect(await refused({ ...own('2026-11-18'), on: '2026-11-18' })).not.toMatch(/^(date|setoff_on)_/);
	});

	it('refuses while the books are not set up, or have nowhere to post it', async () => {
		const early = service();
		early.templates.booksSetUp.mockResolvedValue(false);
		expect(await code(early.made.record('biz_1', WRITE, ACTOR, NOW))).toBe('setoff_books_not_set_up');
		const nowhere = service();
		nowhere.locations.list.mockResolvedValue([]);
		expect(await code(nowhere.made.record('biz_1', WRITE, ACTOR, NOW))).toBe('books_need_a_location');
		expect(nowhere.transactions.withTransaction).not.toHaveBeenCalled();
	});

	it('refuses an undo when a refund has reached what it paid on an order', async () => {
		const setOff = { voucherId: 'jv_1', on: '2026-11-20', tdsINR: 0, bills: [], orders: [ORDER_SHARE] };
		const { made, orders: kept, books } = service({ rows: [{ ...ROW, setOff }] });
		const refusal = new ConflictException({ issues: [{ code: 'setoff_payment_refunded' }] });
		kept.undoRefusal.mockResolvedValue(refusal as never);
		const act = made.undo('biz_1', ROW.documentId, { reason: 'Wrong business', on: null }, ACTOR, NOW);
		expect(await code(act)).toBe('setoff_payment_refunded');
		expect(books.undoByKeys).not.toHaveBeenCalled();
	});

	it('refuses an undo while the books hold its entry, and writes nothing', async () => {
		const { made, books, accounts, transactions } = service({ rows: [ROW] });
		books.undoHold.mockResolvedValue('undo_bank_matched' as never);
		const act = made.undo('biz_1', ROW.documentId, { reason: 'Wrong business', on: null }, ACTOR, NOW);
		expect(await code(act)).toBe('undo_bank_matched');
		expect(transactions.withTransaction).not.toHaveBeenCalled();
		expect(accounts.append).not.toHaveBeenCalled();
	});

	it('undoes one on a day from its own to today, and keeps in the edit log how late the undo was keyed', async () => {
		const setOff = { voucherId: 'jv_1', on: '2026-11-10', tdsINR: 0, bills: [], orders: [], openings: [] };
		const { made, books, audit } = service({
			rows: [{ ...ROW, setOff }],
			reversal: { id: 'jv_2', number: 'JV/2' },
		});
		const undo = (on: string | null, actor = ACTOR) =>
			made.undo('biz_1', ROW.documentId, { reason: 'Wrong business', on }, actor, NOW);
		expect(await code(undo('2026-11-09'))).toBe('date_before_event');
		expect(await code(undo('2026-11-21'))).toBe('date_after_today');
		// Staff who don't post by hand may date it seven days back.
		const staff = { id: 'usr_2', dates: { userId: 'usr_2', accountant: false, mayPostWhenClosed: false } } as never;
		expect(await code(undo('2026-11-12', staff))).toBe('date_past_role_limit');
		expect([books.undoByKeys.mock.calls.length, audit.append.mock.calls.length]).toEqual([0, 0]);
		await undo('2026-11-12');
		// The reversing entry's line in the log says the day, how late it was keyed and with whom; the set-off's own row
		// doesn't say it again, or Accounts › Keyed late would list it twice.
		expect((books.undoByKeys.mock.calls as unknown[][])[0]?.[1]).toMatchObject({
			on: '2026-11-12',
			stamp: { date: '2026-11-12', keyedLate: 8, kind: 'journals' },
			party: 'Roy Textiles LLP',
		});
		const undone = { documentId: ROW.documentId, number: 'JV/2', reason: 'Wrong business', date: '2026-11-12' };
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'business.setoff_reversed', metadata: undone }),
			// In the undo's own transaction.
			CONTEXT,
		);
	});

	it('gives each order its payment back with the reversing entry, on the day of the undo', async () => {
		const setOff = {
			voucherId: 'jv_1',
			on: '2026-11-10',
			tdsINR: 0,
			bills: [],
			orders: [ORDER_SHARE],
			openings: [],
		};
		const { made, orders: kept } = service({
			rows: [{ ...ROW, setOff }],
			reversal: { id: 'jv_2', number: 'JV/2' },
		});
		await made.undo('biz_1', ROW.documentId, { reason: 'Wrong business', on: '2026-11-12' }, ACTOR, NOW);
		expect(kept.undo).toHaveBeenCalledExactlyOnceWith(
			ORDER_SHARE,
			{ on: '2026-11-12', reason: 'Wrong business', voucherId: 'jv_2' },
			ACTOR,
			CONTEXT,
			NOW,
		);
	});

	it('takes back the TDS it deducted, saying when, by whom and why, for a quarter whose return was filed', async () => {
		const setOff = { voucherId: 'jv_1', on: '2026-11-10', tdsINR: 500, bills: [], orders: [], openings: [] };
		const { made, tds } = service({ rows: [{ ...ROW, setOff }], reversal: { id: 'jv_2', number: 'JV/2' } });
		await made.undo('biz_1', ROW.documentId, { reason: 'Wrong business', on: null }, ACTOR, NOW);
		expect(tds.reverse).toHaveBeenCalledExactlyOnceWith(
			'businessSetOff',
			ROW.documentId,
			{ at: NOW.toISOString(), by: 'usr_1', reason: 'Wrong business' },
			CONTEXT,
		);
	});

	it('undoes one from before the books under a number of its own, dated today and by the system', async () => {
		const legacy = [ROW, { ...ROW, id: 'led_2', side: 'payable' }];
		const { made, books, accounts, numbers, audit } = service({ rows: legacy });
		const undone = await made.undo('biz_1', ROW.documentId, { reason: 'Wrong business', on: null }, NOBODY, NOW);
		expect(undone.map((row) => [row.side, row.amountINR, row.documentNumber, row.by])).toEqual([
			['receivable', 100, 'JV/9', 'system'],
			['payable', 100, 'JV/9', 'system'],
		]);
		expect([numbers.issue.mock.calls.length, books.undoByKeys.mock.calls.length]).toEqual([1, 0]);
		expect(accounts.append).toHaveBeenCalledTimes(2);
		// Nothing of it is in the books, so its own row says the day.
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ metadata: expect.objectContaining({ date: '2026-11-20', keyedLate: 0 }) }),
			CONTEXT,
		);
	});
});
