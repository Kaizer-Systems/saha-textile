import type {
	AuditLog,
	BillParcels,
	DeliveryListColumns,
	FileImport,
	KeptParcelRow,
	Shipment,
} from '@saha-textile/contracts';
import { ofParcel, parcelFact, parcelsBasis, trackingKey } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { CourierBills, PARCELS_AT_ONCE } from '../src/delivery-bills/courier-bills';
import { DeliveryBillsController } from '../src/delivery-bills/delivery-bills.controller';
import { DeliveryBillsModule } from '../src/delivery-bills/delivery-bills.module';
import { DeliveryBillsService } from '../src/delivery-bills/delivery-bills.service';
import { ParcelListsService } from '../src/delivery-bills/parcel-lists.service';
import type { ImportKindHere } from '../src/file-imports/file-imports.service';
import { keptRow, listImport, ParcelRows } from './parcel-rows';
import { inSteps, STEP } from './steps';

/** Split-charge brief DB1–DB3 and MS1 (approved 30 Nov): partners' bills linked to parcels, and month-end shipping. */

const NOW = new Date('2026-11-30T10:00:00.000Z');

const bill = (patch: Record<string, unknown> = {}) => ({
	id: 'eb_1',
	number: 'EB/26-27/000012',
	billNumber: 'DL/HR/2611/004417',
	billDate: '2026-11-30',
	supplierId: 'sup_dl',
	supplierName: 'Delhivery',
	status: 'posted',
	taxableINR: 500,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 90,
	totalINR: 590,
	...patch,
});
const shipment = (n: number, patch: Partial<Shipment> = {}) =>
	({
		id: `shp_${n}`,
		orderId: `ord_${n}`,
		number: `ST-2611-77535${n}/P1`,
		trackingNumber: `TRK${n}`,
		courierName: 'Delhivery Surface',
		shippedOn: '2026-11-28',
		extraDeliveryINR: 0,
		extraBilledBy: null,
		...patch,
	}) as Shipment;
const invoice = (shipmentId: string | null, shippingINR: number, status = 'issued', extraDeliveryINR = 0) => ({
	shipmentId,
	shippingINR,
	extraDeliveryINR,
	status,
	interState: true,
	lines: [{ ratePercent: 12 }],
});

/** A bill's link as it is kept: matched parcel by parcel, no list yet. */
const link = (patch: Partial<BillParcels>): BillParcels => ({
	id: 'bpl_1',
	expenseBillId: 'eb_1',
	supplierId: 'sup_dl',
	month: '2026-11',
	mode: 'itemised',
	listId: null,
	source: null,
	version: 0,
	updatedAt: NOW.toISOString(),
	updatedBy: null,
	...patch,
});

interface Options {
	bills?: Record<string, ReturnType<typeof bill>>;
	posted?: ReturnType<typeof bill>[];
	suppliers?: Record<string, { legalName: string; shortName?: string; deliversParcels: boolean }>;
	links?: BillParcels[];
	rows?: KeptParcelRow[];
	shipments?: Shipment[];
	invoices?: Record<string, ReturnType<typeof invoice>>;
	monthInvoices?: ReturnType<typeof invoice>[][];
	totalInvoices?: number;
	notes?: Array<{
		kind: string;
		taxableINR: number;
		cgstINR: number;
		sgstINR: number;
		igstINR: number;
		lines?: unknown[];
	}>;
	creditNotes?: Array<{ status: string; lines: unknown[] }>;
	ledgers?: Array<{ id: string; systemKey: string | null; roles: string[] }>;
	lines?: Record<string, Array<{ voucherId: string; date: string; debitPaise: number; creditPaise: number }>>;
	vouchers?: Record<string, { source: { type: string } | null }>;
	saveFails?: string;
}

function setup(options: Options = {}) {
	const links = new Map((options.links ?? []).map((link) => [link.expenseBillId, link]));
	const rows = new ParcelRows(links);
	rows.rows = [...(options.rows ?? [])];
	const imports = new Map<string, FileImport>();
	/** The step each save was part of, the links' and their line's, in order. */
	const steps: unknown[] = [];
	const columns: DeliveryListColumns[] = [];
	const audit: AuditLog[] = [];
	const supplierReads: string[] = [];
	const shipped: Array<[string, string]> = [];
	const read: Array<[string, string, string]> = [];
	const voucherReads: string[] = [];
	const all = options.shipments ?? [shipment(1), shipment(2)];
	const linkStore = {
		forBill: async (id: string) => links.get(id) ?? null,
		save: async (link: BillParcels, _version: number | null, context?: unknown) => {
			steps.push(context);
			if (options.saveFails) throw new Error(options.saveFails);
			links.set(link.expenseBillId, link);
			return link;
		},
		columnsFor: async (supplierId: string) => columns.find((c) => c.supplierId === supplierId) ?? null,
		saveColumns: async (c: DeliveryListColumns) => void columns.push(c),
	};
	const bills = {
		get: async (id: string) => (options.bills ?? { eb_1: bill() })[id] ?? null,
		list: async () => options.posted ?? [],
	} as never;
	const suppliers = {
		findById: async (id: string) => {
			supplierReads.push(id);
			return (options.suppliers ?? { sup_dl: { legalName: 'Delhivery Ltd', deliversParcels: true } })[id] ?? null;
		},
	} as never;
	const audits = {
		append: async (row: AuditLog, context?: unknown) => (steps.push(context), audit.push(row), row),
	};
	const importStore = {
		find: async (id: string) => imports.get(id) ?? null,
		underWay: async () => [...imports.values()].find(({ endedAt }) => !endedAt) ?? null,
		change: async (id: string, from: { run: number }, to: Partial<FileImport>) => {
			const before = imports.get(id);
			if (!before || before.run !== from.run) return null;
			const after = { ...before, ...to };
			imports.set(id, after);
			return after;
		},
	};
	const invoicesOf = (ids: readonly string[]) => ids.flatMap((id) => options.invoices?.[id] ?? []);
	const courierBills = new CourierBills(bills, suppliers, linkStore, rows);
	const kinds: ImportKindHere[] = [];
	const files = {
		onLastStep: (kind: ImportKindHere) => void kinds.push(kind),
		start: vi.fn(async (_asked: unknown) => 'begun'),
	};
	const lists = new ParcelListsService(files as never, courierBills, linkStore, rows, importStore, audits);
	lists.onModuleInit();
	const [kind] = kinds as [ImportKindHere];
	const service = new DeliveryBillsService(
		linkStore,
		rows,
		importStore,
		courierBills,
		lists,
		bills,
		suppliers,
		{
			listShippedBetween: async (from: string, to: string) => {
				shipped.push([from, to]);
				return all;
			},
			findByIds: async (ids: readonly string[]) => all.filter((s) => ids.includes(s.id)),
		},
		{
			findByShipments: async (ids: readonly string[]) => invoicesOf(ids),
			list: async ({ page }: { page: number }) => ({
				items: options.monthInvoices?.[page - 1] ?? [],
				total: options.totalInvoices ?? 0,
			}),
		} as never,
		{
			listForGstin: async (gstin: string, _from: string, _to: string, also?: { commercial: true }) =>
				gstin === '19AAPFU0939F1ZV' && also?.commercial ? (options.notes ?? []) : [],
		} as never,
		{
			listRegistrations: async () => [{ gstin: '19AAPFU0939F1ZV' }, { gstin: '27AAPFU0939F1ZX' }],
			getProfile: async () => null,
		} as never,
		audits,
		{
			listForGstin: async (gstin: string, _from: string, _to: string, also?: { commercial: true }) =>
				gstin === '19AAPFU0939F1ZV' && also?.commercial ? (options.creditNotes ?? []) : [],
		} as never,
		{
			chart: async () => ({ groups: [], ledgers: options.ledgers ?? [] }),
			statementLines: async (ledgerId: string, from: string, to: string) => {
				read.push([ledgerId, from, to]);
				return options.lines?.[ledgerId] ?? [];
			},
			getVoucher: async (id: string) => {
				voucherReads.push(id);
				return options.vouchers?.[id] ?? null;
			},
		} as never,
		inSteps,
	);

	/**
	 * A partner's list as the worker leaves it, each row matched by its tracking number, and then its last step. How the worker
	 * reads and matches one is core's own test (`parcel-list-import.test.ts`).
	 */
	async function bring(
		listed: readonly { trackingNumber: string; amountINR: number }[],
		over: Partial<FileImport> = {},
	) {
		const expenseBillId = over.placeId ?? 'eb_1';
		const basis = parcelsBasis(links.get(expenseBillId) ?? null);
		const file = listImport({ id: `imp_${imports.size + 1}`, rows: listed.length, basis, ...over });
		imports.set(file.id, file);
		await rows.add(
			listed.map(({ trackingNumber, amountINR }, at) => {
				const key = trackingKey(trackingNumber);
				const parcel = all.find((one) => one.trackingNumber === key);
				return keptRow({
					...ofParcel(parcel ? parcelFact(parcel, invoicesOf([parcel.id]) as never) : null),
					id: `${file.id}:${at + 1}`,
					expenseBillId,
					listId: file.id,
					place: at + 1,
					time: listed.slice(0, at + 1).filter((one) => trackingKey(one.trackingNumber) === key).length,
					trackingNumber,
					amountPaise: Math.round(amountINR * 100),
					matchedBy: parcel ? 'tracking' : null,
				});
			}),
		);
		const trouble = await kind.count(file, STEP);
		if (!trouble) imports.set(file.id, { ...file, state: 'brought_in', endedAt: NOW.toISOString() });
		return trouble;
	}
	const made = { service, lists, kind, files, bring, rows, links, imports, steps, columns, audit };
	return { ...made, supplierReads, shipped, read, voucherReads };
}

describe('a delivery partner’s bill linked to parcels (DB1, DB2)', () => {
	it('shows the bill, whether its partner delivers our parcels, and nothing linked yet', async () => {
		const view = await setup().service.view('eb_1');
		expect(view).toMatchObject({
			bill: { id: 'eb_1', billNumber: 'DL/HR/2611/004417', gstINR: 90, deliversParcels: true },
			match: null,
			rows: [],
			totals: { rows: 0, differenceINR: 0 },
			repeats: [],
			columns: null,
			importing: null,
		});
		expect((await setup({ suppliers: {} }).service.view('eb_1')).bill.deliversParcels).toBe(false);
		await expect(setup().service.view('eb_x')).rejects.toMatchObject({
			response: { issues: [{ code: 'expense_bill_not_found' }] },
		});
	});

	it('links only a posted bill of a partner that delivers our parcels', async () => {
		const list = { name: 'delhivery-nov.csv', bytes: 90, sameness: 's' };
		const draft = setup({ bills: { eb_1: bill({ status: 'draft' }) } });
		await expect(draft.lists.start('eb_1', list, null)).rejects.toThrow('bill_parcels_bill_not_posted');
		expect(draft.files.start).not.toHaveBeenCalled();
		await expect(
			setup({ suppliers: { sup_dl: { legalName: 'DL', deliversParcels: false } } }).service.mode(
				'eb_1',
				{ mode: 'one_sum', version: null },
				null,
			),
		).rejects.toThrow('bill_parcels_not_delivery_partner');
		const { lists, files } = setup();
		expect(await lists.start('eb_1', list, 'adm_1')).toBe('begun');
		expect(files.start).toHaveBeenCalledWith({ kind: 'parcels', placeId: 'eb_1', ...list, by: 'adm_1' });
	});

	it('counts a partner’s list from its last step on, remembers its headings, and logs the change', async () => {
		const made = setup({
			invoices: { shp_1: invoice('shp_1', 112), shp_2: invoice('shp_2', 224, 'cancelled') },
		});
		const listed = [
			{ trackingNumber: 'trk1', amountINR: 168 },
			{ trackingNumber: 'TRK2', amountINR: 212 },
			{ trackingNumber: 'RTO-9', amountINR: 240 },
		];
		expect(await made.bring(listed)).toBeNull();
		const view = await made.service.view('eb_1');
		expect(view.rows.map((row) => [row.id, row.shipmentId, row.amountINR, row.chargedINR])).toEqual([
			['imp_1:1', 'shp_1', 168, 100],
			['imp_1:2', 'shp_2', 212, null],
			['imp_1:3', null, 240, null],
		]);
		expect(view.match).toMatchObject({
			mode: 'itemised',
			month: '2026-11',
			listId: 'imp_1',
			version: 0,
			source: { fileName: 'delhivery-nov.csv', rowCount: 3 },
			updatedBy: 'adm_1',
		});
		// ₹168 + ₹212 + ₹240 = ₹620 against the bill's ₹500.
		expect(view.totals).toMatchObject({ rows: 3, matched: 2, open: 1, rowsINR: 620, differenceINR: 120 });
		expect(made.columns).toMatchObject([{ supplierId: 'sup_dl', tracking: 'AWB', amount: 'Freight' }]);
		expect(view.columns).toMatchObject({ tracking: 'AWB' });
		expect(made.audit).toMatchObject([
			{
				action: 'expenseBill.parcels.upload',
				entityType: 'expenseBill',
				entityId: 'eb_1',
				retentionTier: 'books',
				actorUserId: 'adm_1',
				metadata: {
					mode: 'itemised',
					fileName: 'delhivery-nov.csv',
					rows: 3,
					importId: 'imp_1',
					listBefore: null,
				},
			},
		]);
		// The link and its line in the edit log are one step.
		expect(made.steps).toEqual([STEP, STEP]);
	});

	it('refuses a list’s last step when the bill, or what its rows were matched against, is no more what it was', async () => {
		const listed = [{ trackingNumber: 'TRK1', amountINR: 1 }];
		const bills = { eb_1: bill() };
		const made = setup({ bills });
		await made.service.mode('eb_1', { mode: 'itemised', version: null }, null, NOW);
		expect(await made.bring(listed, { basis: 'none yet' })).toMatchObject({ code: 'bill_parcels_changed' });
		bills.eb_1 = bill({ status: 'cancelled' });
		expect(await made.bring(listed)).toMatchObject({ code: 'bill_parcels_bill_not_posted' });
		expect(made.links.get('eb_1')).toMatchObject({ version: 0, listId: null });
		expect(made.audit).toHaveLength(1);
		// One that counts isn't taken back by itself: another list, or "Keep as one sum", takes its place.
		expect(await made.kind.uncount(listImport(), null, STEP)).toMatchObject({ code: 'bill_parcels_bring_another' });
		expect(made.kind).toMatchObject({ kind: 'parcels', permission: 'expense_bill.create' });
	});

	it('puts a new list in the place of the one before it, whose rows the worker then takes away', async () => {
		const made = setup();
		await made.bring([{ trackingNumber: 'TRK1', amountINR: 168 }]);
		const head = { ...listImport().head, heading: ['', 'Freight'] } as FileImport['head'];
		expect(await made.bring([{ trackingNumber: 'TRK2', amountINR: 90 }], { head })).toBeNull();
		const view = await made.service.view('eb_1');
		expect(view.match).toMatchObject({ listId: 'imp_2', version: 1 });
		expect(view.rows.map((row) => row.shipmentId)).toEqual(['shp_2']);
		expect(made.imports.get('imp_1')).toMatchObject({ state: 'undone', run: 10, tidied: false });
		// A heading without a name couldn't be found again in the next list.
		expect(made.columns).toHaveLength(1);
	});

	it('takes the rows of a list away at once that came in before lists were files of their own', async () => {
		const made = setup({
			links: [link({ listId: 'bpl_1:list' })],
			rows: [keptRow({ listId: 'bpl_1:list' }), keptRow({ id: 'by_hand', shipmentId: 'shp_2', place: 9 })],
		});
		await made.bring([{ trackingNumber: 'TRK1', amountINR: 168 }]);
		expect(made.rows.rows.map(({ id }) => id)).toEqual(['by_hand', 'imp_1:1']);
	});

	it('gives a reason to all rows of a number that match nothing, or to the one row that has no number', async () => {
		const made = setup();
		await made.bring([
			{ trackingNumber: 'RTO-9', amountINR: 240 },
			{ trackingNumber: 'rto9', amountINR: 10 },
			{ trackingNumber: '', amountINR: 5 },
			{ trackingNumber: '-', amountINR: 6 },
			{ trackingNumber: 'TRK1', amountINR: 7 },
		]);
		const give = (row: string, version: number, reason: 'return_to_us' | 'other' | null, note: string | null) =>
			made.service.reason('eb_1', { row, reason, note, version }, 'adm_1', NOW);
		const reasons = (view: Awaited<ReturnType<typeof give>>) => view.rows.map((row) => [row.reason, row.note]);
		const none = [null, null];
		expect(reasons(await give('imp_1:1', 0, 'return_to_us', 'not kept'))).toEqual([
			['return_to_us', null],
			['return_to_us', null],
			none,
			none,
			none,
		]);
		expect(reasons(await give('imp_1:4', 1, 'other', 'a fine'))).toEqual([
			['return_to_us', null],
			['return_to_us', null],
			none,
			['other', 'a fine'],
			none,
		]);
		const last = await give('imp_1:2', 2, null, null);
		expect(reasons(last)).toEqual([none, none, none, ['other', 'a fine'], none]);
		expect(last.match?.version).toBe(3);
		expect(last.totals).toMatchObject({ rows: 5, matched: 1, withReason: 1, open: 3 });
		expect(made.audit.at(-1)).toMatchObject({
			action: 'expenseBill.parcels.reason',
			metadata: {
				mode: 'itemised',
				trackingNumber: 'rto9',
				// Both rows of that number, which match no parcel.
				rows: 2,
				reasonBefore: 'return_to_us',
				reason: null,
				note: null,
			},
		});
		expect(made.audit.at(-2)).toMatchObject({
			metadata: { rows: 1, reasonBefore: null, reason: 'other', note: 'a fine' },
		});
		// A row it doesn't know, a parcel's only charge, and what somebody else changed meanwhile.
		await expect(give('imp_9:1', 3, 'return_to_us', null)).rejects.toThrow('bill_parcels_row_unknown');
		await expect(give('imp_1:5', 3, 'return_to_us', null)).rejects.toThrow('bill_parcels_row_unknown');
		await expect(give('imp_1:1', 2, 'return_to_us', null)).rejects.toThrow('bill_parcels_changed');
	});

	it('has no row to give a reason to on a bill kept as one sum', async () => {
		const made = setup({ links: [link({ mode: 'one_sum' })], rows: [keptRow()] });
		await expect(
			made.service.reason('eb_1', { row: 'row_X', reason: null, note: null, version: 0 }, null),
		).rejects.toThrow('bill_parcels_row_unknown');
	});

	it('names a parcel charged for on two bills on both of them, until one says what its charge is for (audit A-53)', async () => {
		const bills: Record<string, ReturnType<typeof bill>> = {
			eb_1: bill(),
			eb_2: bill({ id: 'eb_2', number: 'EB/26-27/000013', billNumber: 'DL/2' }),
		};
		const made = setup({ bills, posted: Object.values(bills) });
		await made.bring([{ trackingNumber: 'TRK1', amountINR: 168 }]);
		const second = await made.service.pick(
			'eb_2',
			{ parcels: [{ shipmentId: 'shp_1', amountINR: 40.5 }], version: null },
			null,
			NOW,
		);
		const [onSecond] = second.rows;
		const row = String(onSecond?.id);
		const first = { expenseBillId: 'eb_1', number: 'EB/26-27/000012', billNumber: 'DL/HR/2611/004417' };
		expect(second.repeats).toEqual([{ row, ...first }]);
		expect(second.totals).toMatchObject({ matched: 0, repeated: 1, open: 0 });
		expect((await made.service.view('eb_1')).repeats).toMatchObject([{ row: 'imp_1:1', expenseBillId: 'eb_2' }]);
		// The month adds both charges to what the parcel cost, and counts each bill's repeat: ₹168 + ₹40.50.
		const month = await made.service.month('2026-11');
		expect(month.parcels.find((each) => each.shipmentId === 'shp_1')?.onBillINR).toBe(208.5);
		expect(month.bills.map((each) => [each.matched, each.repeated])).toEqual([
			[0, 1],
			[0, 1],
		]);
		// A reason on one of the two settles both; the parcel's only plain charge takes no reason.
		const why = { reason: 'weight_difference' as const, note: null };
		const settled = await made.service.reason('eb_2', { ...why, row, version: 0 }, null, NOW);
		expect(settled.rows).toMatchObject([{ reason: 'weight_difference' }]);
		expect((await made.service.view('eb_1')).totals).toMatchObject({ matched: 1, repeated: 0 });
		await expect(made.service.reason('eb_1', { ...why, row: 'imp_1:1', version: 0 }, null)).rejects.toThrow(
			'bill_parcels_row_unknown',
		);
		// A reason once given can be taken off again, also where its row is the only one of the two that has one.
		const plain = await made.service.reason('eb_2', { row, reason: null, note: null, version: 1 }, null, NOW);
		expect(plain.totals).toMatchObject({ matched: 0, repeated: 1 });
		// A cancelled bill charges for nothing: its parcels are free again, and its charge leaves the parcel's cost.
		bills.eb_2 = bill({ id: 'eb_2', status: 'cancelled' });
		const after = await made.service.month('2026-11');
		expect(after.parcels.find((each) => each.shipmentId === 'shp_1')?.onBillINR).toBe(168);
		// Looked at itself, it still shows what it charged for.
		expect((await made.service.view('eb_2')).repeats).toMatchObject([{ row, expenseBillId: 'eb_1' }]);
	});

	it('points at the earliest of several other bills, whichever was matched first', async () => {
		const dated = (id: string, billDate: string) => bill({ id, number: `no_${id}`, billDate });
		const made = setup({
			bills: {
				eb_1: dated('eb_1', '2026-12-05'),
				eb_2: dated('eb_2', '2026-11-20'),
				eb_3: dated('eb_3', '2026-11-20'),
				eb_4: dated('eb_4', '2026-12-31'),
			},
		});
		const parcels = [{ shipmentId: 'shp_1', amountINR: 10 }];
		for (const id of ['eb_1', 'eb_3', 'eb_2', 'eb_4'])
			await made.service.pick(id, { parcels, version: null }, null);
		const other = async (id: string) =>
			(await made.service.view(id)).repeats.map(({ expenseBillId }) => expenseBillId);
		// Of two of one day, the first by its id.
		expect(await other('eb_4')).toEqual(['eb_2']);
		expect(await other('eb_1')).toEqual(['eb_2']);
		expect(await other('eb_2')).toEqual(['eb_3']);
	});

	it('names a parcel charged for twice on one bill on both rows, with no other bill to point at', async () => {
		const { service, bring } = setup();
		await bring([
			{ trackingNumber: 'TRK1', amountINR: 168 },
			{ trackingNumber: 'TRK2', amountINR: 90 },
			{ trackingNumber: 'TRK1', amountINR: 40 },
		]);
		const view = await service.view('eb_1');
		const here = { expenseBillId: null, number: null, billNumber: null };
		expect(view.repeats).toEqual([
			{ row: 'imp_1:1', ...here },
			{ row: 'imp_1:3', ...here },
		]);
		expect(view.totals).toMatchObject({ matched: 1, repeated: 2 });
	});

	it.each([PARCELS_AT_ONCE, PARCELS_AT_ONCE + 1])(
		'shows a list of %i rows 50 at a time, and counts over all of them which are charged for again',
		async (count) => {
			const shipments = Array.from({ length: count }, (_, at) => shipment(at + 1));
			const bills = { eb_1: bill(), eb_2: bill({ id: 'eb_2', billNumber: 'DL/2' }) };
			const made = setup({ bills, shipments });
			await made.bring(shipments.map(({ trackingNumber }) => ({ trackingNumber, amountINR: 0.5 })));
			const last = `shp_${count}`;
			const parcels = ['shp_1', last].map((shipmentId) => ({ shipmentId, amountINR: 1 }));
			await made.service.pick('eb_2', { parcels, version: null }, null, NOW);
			const pages = Math.ceil(count / 50);
			const view = await made.service.view('eb_1', pages);
			expect(view.rows).toHaveLength(count - (pages - 1) * 50);
			// The first parcel is charged for again too, but its row is on another page.
			expect(view.repeats).toMatchObject([{ row: `imp_1:${count}`, expenseBillId: 'eb_2' }]);
			expect(view.totals).toMatchObject({ rows: count, matched: count - 2, repeated: 2, open: 0 });
			expect(view.totals.rowsINR).toBe(count / 2);
			expect((await made.service.view('eb_1', pages + 1)).rows).toEqual([]);
		},
	);

	it('reads again what it shows when another list took the place of this one meanwhile', async () => {
		const made = setup();
		await made.bring([{ trackingNumber: 'TRK1', amountINR: 168 }]);
		const pageOf = made.rows.page.bind(made.rows);
		const asked = vi.spyOn(made.rows, 'page').mockImplementationOnce(async (of, query) => {
			const before = await pageOf(of, query);
			await made.bring([{ trackingNumber: 'TRK2', amountINR: 90 }]);
			return before;
		});
		const view = await made.service.view('eb_1');
		expect(view.match).toMatchObject({ listId: 'imp_2', version: 1 });
		expect(view.rows.map((row) => row.shipmentId)).toEqual(['shp_2']);
		expect(view.totals.rowsINR).toBe(90);
		expect(asked).toHaveBeenCalledTimes(2);
	});

	it('shows the list that is being brought in, without what its rows are matched against', async () => {
		const made = setup();
		made.imports.set('imp_7', listImport({ id: 'imp_7', state: 'reading' }));
		const { importing } = await made.service.view('eb_1');
		expect(importing).toMatchObject({ id: 'imp_7', state: 'reading', file: { name: 'delhivery-nov.csv' } });
		expect(JSON.stringify(importing)).not.toMatch(/basis|etag/);
	});

	it('adds parcels picked by hand, keeps the list it came from, and refuses a parcel it can’t find', async () => {
		const made = setup({ invoices: { shp_2: invoice('shp_2', 112) } });
		const first = await made.service.pick(
			'eb_1',
			{ parcels: [{ shipmentId: 'shp_2', amountINR: 90 }], version: null },
			null,
			NOW,
		);
		expect(first.match).toMatchObject({ source: null, listId: null });
		expect(first.rows).toMatchObject([{ shipmentId: 'shp_2', matchedBy: 'hand', chargedINR: 100 }]);
		await made.bring([{ trackingNumber: 'TRK1', amountINR: 168 }]);
		const second = await made.service.pick(
			'eb_1',
			{ parcels: [{ shipmentId: 'shp_2', amountINR: 95 }], version: 1 },
			null,
			NOW,
		);
		expect(second.match?.source).toEqual({ fileName: 'delhivery-nov.csv', rowCount: 1 });
		expect(second.rows.map((row) => [row.shipmentId, row.amountINR])).toEqual([
			['shp_1', 168],
			['shp_2', 95],
		]);
		await expect(
			made.service.pick('eb_1', { parcels: [{ shipmentId: 'shp_x', amountINR: 1 }], version: 2 }, null),
		).rejects.toThrow('bill_parcels_parcel_unknown');
		// A list that has the parcel itself takes the place of what was picked.
		await made.bring([{ trackingNumber: 'TRK2', amountINR: 99 }]);
		expect((await made.service.view('eb_1')).rows).toMatchObject([{ id: 'imp_2:1', amountINR: 99 }]);
	});

	it('keeps a bill as one sum, dropping its rows, and goes back to matching parcels', async () => {
		const made = setup();
		await made.bring([{ trackingNumber: 'TRK1', amountINR: 168 }]);
		await made.service.pick('eb_1', { parcels: [{ shipmentId: 'shp_2', amountINR: 1 }], version: 0 }, null, NOW);
		const oneSum = await made.service.mode('eb_1', { mode: 'one_sum', version: 1 }, 'adm_1', NOW);
		expect(oneSum.match).toMatchObject({ mode: 'one_sum', listId: null, source: null, version: 2 });
		expect(oneSum.rows).toEqual([]);
		expect(oneSum.totals).toMatchObject({ rows: 0, differenceINR: 0 });
		expect(made.imports.get('imp_1')?.state).toBe('undone');
		// From one sum, a pick or a list starts from no rows.
		const picked = await made.service.pick(
			'eb_1',
			{ parcels: [{ shipmentId: 'shp_1', amountINR: 168 }], version: 2 },
			null,
			NOW,
		);
		expect(picked.rows).toHaveLength(1);
		await made.service.mode('eb_1', { mode: 'one_sum', version: 3 }, null, NOW);
		await made.bring([{ trackingNumber: 'TRK2', amountINR: 1 }]);
		expect((await made.service.view('eb_1')).rows.map((row) => row.shipmentId)).toEqual(['shp_2']);
		const back = await made.service.mode('eb_1', { mode: 'itemised', version: 5 }, null, NOW);
		expect(back).toMatchObject({ match: { mode: 'itemised' }, rows: [] });
		// Each line says what was changed: the parcels picked and what they were charged, the list that took another's place.
		const listBefore = 'delhivery-nov.csv';
		expect(made.audit.map(({ action, metadata }) => [action, metadata])).toMatchObject([
			['expenseBill.parcels.upload', { mode: 'itemised', rows: 1, listBefore: null }],
			['expenseBill.parcels.pick', { mode: 'itemised', parcels: 1, amountINR: 1 }],
			['expenseBill.parcels.oneSum', { mode: 'one_sum', listBefore }],
			['expenseBill.parcels.pick', { mode: 'itemised', parcels: 1, amountINR: 168 }],
			['expenseBill.parcels.oneSum', { mode: 'one_sum', listBefore: null }],
			['expenseBill.parcels.upload', { mode: 'itemised', rows: 1, listBefore: null }],
			['expenseBill.parcels.itemise', { mode: 'itemised', listBefore }],
		]);
	});

	it('says a save someone else made first, and lets any other failure through', async () => {
		const made = setup({ links: [link({})] });
		await expect(made.service.mode('eb_1', { mode: 'one_sum', version: null }, null)).rejects.toMatchObject({
			status: 409,
			message: 'bill_parcels_changed',
		});
		expect(made.steps).toEqual([]);
		await expect(
			setup({ saveFails: 'disk full' }).service.mode('eb_1', { mode: 'one_sum', version: null }, null),
		).rejects.toThrow('disk full');
		// A release step has yet to move what the release before saved: refused in the same words.
		await expect(
			setup({ saveFails: 'bill_parcels_changed' }).service.mode('eb_1', { mode: 'one_sum', version: null }, null),
		).rejects.toMatchObject({ status: 409, message: 'bill_parcels_changed' });
	});

	it('offers parcels sent in the bill’s month and the one before that no bill lists yet', async () => {
		const made = setup({
			links: [link({ id: 'bpl_9', expenseBillId: 'eb_9' })],
			rows: [keptRow({ expenseBillId: 'eb_9', shipmentId: 'shp_2' })],
			bills: { eb_1: bill(), eb_9: bill({ id: 'eb_9' }) },
			invoices: { shp_1: invoice('shp_1', 112) },
		});
		expect(await made.service.candidates('eb_1')).toEqual([
			{
				shipmentId: 'shp_1',
				orderId: 'ord_1',
				parcelNumber: 'ST-2611-775351/P1',
				trackingNumber: 'TRK1',
				courierName: 'Delhivery Surface',
				sentOn: '2026-11-28',
				chargedINR: 100,
			},
		]);
		expect(made.shipped).toEqual([['2026-10-01', '2026-11-30']]);
		const january = setup({ bills: { eb_1: bill({ billDate: '2027-01-05' }) } });
		await january.service.candidates('eb_1');
		expect(january.shipped).toEqual([['2026-12-01', '2027-01-31']]);
	});
});

describe('month-end shipping: charged against paid (MS1)', () => {
	const row = (trackingNumber: string, amountINR: number, over: Partial<KeptParcelRow> = {}) =>
		keptRow({ id: `row_${trackingNumber}`, trackingNumber, amountPaise: amountINR * 100, ...over });

	it('adds the month’s delivery charged and its GST against partners’ bills, by partner and by parcel', async () => {
		const made = setup({
			bills: { eb_1: bill(), eb_9: bill({ id: 'eb_9', supplierId: 'sup_gone', billDate: '2026-12-31' }) },
			monthInvoices: [
				[invoice('shp_1', 112), invoice(null, 224), invoice('shp_3', 56, 'cancelled')],
				[invoice('shp_4', 0), invoice('shp_2', 168, 'issued', 150)],
			],
			totalInvoices: 5,
			notes: [
				{ kind: 'extra_charge', taxableINR: 150, cgstINR: 9, sgstINR: 9, igstINR: 0 },
				{ kind: 'undoes_credit_note', taxableINR: 999, cgstINR: 0, sgstINR: 0, igstINR: 0, lines: [] },
			],
			posted: [
				bill(),
				bill({
					id: 'eb_2',
					billNumber: 'DHL/IN/2611/88321',
					supplierId: 'sup_dhl',
					supplierName: 'DHL Express',
					taxableINR: 300,
					igstINR: 54,
				}),
				bill({ id: 'eb_3', supplierId: 'sup_rent', supplierName: 'Landlord', taxableINR: 9_000 }),
				bill({ id: 'eb_4', billNumber: 'DL/2', taxableINR: 100, igstINR: 18 }),
			],
			suppliers: {
				sup_dl: { legalName: 'Delhivery Ltd', shortName: 'Delhivery', deliversParcels: true },
				sup_dhl: { legalName: 'DHL Express', deliversParcels: true },
				sup_rent: { legalName: 'Landlord', deliversParcels: false },
			},
			links: [
				link({}),
				link({ id: 'bpl_2', expenseBillId: 'eb_2', supplierId: 'sup_dhl', mode: 'one_sum' }),
				// A December bill listing a November parcel, from a supplier no longer on file.
				link({ id: 'bpl_3', expenseBillId: 'eb_9', supplierId: 'sup_gone', month: '2026-12' }),
			],
			rows: [
				row('P1', 168, { shipmentId: 'shp_1' }),
				row('R1', 240, { reason: 'return_to_us' }),
				row('R2', 60, { reason: 'return_to_us' }),
				row('W1', 32, { reason: 'weight_difference' }),
				row('O1', 0),
				row('P5', 70, { shipmentId: 'shp_5', expenseBillId: 'eb_9' }),
			],
			shipments: [
				shipment(1, { extraDeliveryINR: 150 }),
				shipment(2, { courierName: 'DHL' }),
				shipment(3, { courierName: 'DTDC' }),
				shipment(4, { number: 'ODD-NUMBER', extraDeliveryINR: 80 }),
				shipment(5, { extraDeliveryINR: 50, extraBilledBy: { kind: 'taxInvoice', id: 'inv_9' } }),
			],
		});
		const view = await made.service.month('2026-11');
		// Invoices: ₹112 + ₹224 + ₹168 at 12% → ₹450 + ₹54; the cancelled one left out. Debit note extra ₹150 + ₹18.
		expect(view.charged).toEqual({ taxableINR: 600, gstINR: 72 });
		// Delhivery ₹500 + ₹90 and ₹100 + ₹18, DHL ₹300 + ₹54; the landlord isn't a delivery partner.
		expect(view.paid).toEqual({ taxableINR: 900, gstINR: 162 });
		expect(view.netINR).toBe(300);
		expect(made.supplierReads.filter((id) => id === 'sup_dl')).toHaveLength(1);
		expect(view.bills.map((b) => [b.billNumber, b.mode, b.rows, b.matched, b.withReason])).toEqual([
			['DL/HR/2611/004417', 'itemised', 5, 1, 3],
			['DHL/IN/2611/88321', 'one_sum', 0, 0, 0],
			['DL/2', 'not_matched', 0, 0, 0],
		]);
		expect(view.byReason).toEqual([
			{ reason: 'return_to_us', rows: 2, amountINR: 300 },
			{ reason: 'weight_difference', rows: 1, amountINR: 32 },
		]);
		expect(
			view.parcels.map((p) => [
				p.parcelNumber,
				p.sentOn,
				p.partner,
				p.chargedINR,
				p.split,
				p.onBillINR,
				p.oneSum,
			]),
		).toEqual([
			['ST-2611-775351/P1', '2026-11-28', 'Delhivery', 100, null, 168, false],
			['ST-2611-775351/P2', null, null, 150, 'due', null, false],
			['ST-2611-775352/P1', '2026-11-28', 'DHL', 150, 'billed', null, true],
			['ST-2611-775353/P1', '2026-11-28', 'DTDC', null, null, null, false],
			['ODD-NUMBER', '2026-11-28', 'Delhivery Surface', 0, null, null, false],
			['ODD-NUMBER/P2', null, null, 80, 'due', null, false],
			['ST-2611-775355/P1', '2026-11-28', '', null, null, 70, false],
		]);
		// Parcels 3 and 4: sent in November, on no bill.
		expect(view.unbilled).toBe(2);
	});

	it('names a partner with no short name by its legal name', async () => {
		const view = await setup({
			suppliers: { sup_dl: { legalName: 'Delhivery Ltd', deliversParcels: true } },
			links: [link({})],
			rows: [row('P1', 168, { shipmentId: 'shp_1' })],
			shipments: [shipment(1)],
		}).service.month('2026-11');
		expect(view.parcels[0]?.partner).toBe('Delhivery Ltd');
	});

	it('stops reading invoices when a page comes back empty', async () => {
		const view = await setup({
			monthInvoices: [[invoice('shp_1', 112)]],
			totalInvoices: 9,
			shipments: [],
		}).service.month('2026-11');
		expect(view.charged.taxableINR).toBe(100);
		expect(view).toMatchObject({ bills: [], parcels: [], unbilled: 0, byReason: [], otherINR: 0 });
	});

	it('takes delivery given back on credit notes off what was charged, and puts back what a debit note undid', async () => {
		const delivery = (taxableINR: number, igstINR: number) => ({
			delivery: true,
			taxableINR,
			cgstINR: 0,
			sgstINR: 0,
			igstINR,
		});
		const goods = { delivery: false, taxableINR: 5_000, cgstINR: 0, sgstINR: 0, igstINR: 600 };
		const view = await setup({
			monthInvoices: [[invoice('shp_1', 224)]],
			totalInvoices: 1,
			creditNotes: [
				{ status: 'issued', lines: [goods, delivery(100, 12)] },
				{ status: 'cancelled', lines: [delivery(50, 6)] },
				{ status: 'issued', lines: [goods] },
			],
			notes: [
				{
					kind: 'undoes_credit_note',
					taxableINR: 0,
					cgstINR: 0,
					sgstINR: 0,
					igstINR: 0,
					lines: [delivery(40, 4.8)],
				},
			],
			shipments: [],
		}).service.month('2026-11');
		// ₹224 at 12% = ₹200 + ₹24; less ₹100 + ₹12 given back; plus ₹40 + ₹4.80 put back.
		expect(view.charged).toEqual({ taxableINR: 140, gstINR: 16.8 });
	});

	it('counts delivery given back on a commercial note, whose GST stays charged, and the same of the note undoing it', async () => {
		const delivery = { delivery: true, taxableINR: 100, cgstINR: 6, sgstINR: 6, igstINR: 0 };
		const undoing = { kind: 'undoes_credit_note', taxableINR: 0, cgstINR: 0, sgstINR: 0, igstINR: 0 };
		const month = async (also: object) =>
			(
				await setup({
					monthInvoices: [[invoice('shp_1', 224)]],
					totalInvoices: 1,
					shipments: [],
					...also,
				}).service.month('2026-11')
			).charged;
		const given = { status: 'issued', commercial: true, lines: [delivery] };
		// ₹200 + ₹24 charged; ₹100 of it given back after the last day to lower GST.
		expect(await month({ creditNotes: [given] })).toEqual({ taxableINR: 100, gstINR: 24 });
		const undone = { ...undoing, commercial: true, lines: [delivery] };
		expect(await month({ creditNotes: [given], notes: [undone] })).toEqual({ taxableINR: 200, gstINR: 24 });
	});

	it('nets partners’ credit notes off their bills, and counts courier charges on no bill so paid agrees with the books', async () => {
		const creditNote = (date: string, taxableINR: number, igstINR: number, journalVoucherId: string) => ({
			id: `cn_${journalVoucherId}`,
			number: 'CN-1',
			date,
			lines: [{ line: 0, taxableINR }],
			taxableINR,
			cgstINR: 0,
			sgstINR: 0,
			igstINR,
			blockedTaxINR: 0,
			totalINR: taxableINR + igstINR,
			journalVoucherId,
		});
		const made = setup({
			posted: [
				bill({
					voucherId: 'jv_bill',
					creditNotes: [
						creditNote('2026-11-29', 100, 18, 'jv_cn'),
						creditNote('2026-12-03', 50, 9, 'jv_late'),
					],
				}),
				// A bill not yet given a voucher counts its own figures, and nothing of it in the books.
				bill({ id: 'eb_2', billNumber: 'DL/3', taxableINR: 60, igstINR: 10.8, voucherId: null }),
			],
			ledgers: [
				{ id: 'led_courier_charges', systemKey: 'courier_charges', roles: [] },
				{ id: 'led_courier_postage', systemKey: 'courier_postage', roles: [] },
				{ id: 'led_shiprocket', systemKey: null, roles: ['courier_charges'] },
				{ id: 'led_rent', systemKey: 'rent', roles: [] },
			],
			lines: {
				led_courier_charges: [
					{ voucherId: 'jv_bill', date: '2026-11-30', debitPaise: 50_000, creditPaise: 0 },
					{ voucherId: 'jv_cn', date: '2026-11-29', debitPaise: 0, creditPaise: 10_000 },
					// Kept back from a cash-on-delivery payout, and a credit note on an October bill.
					{ voucherId: 'jv_settlement', date: '2026-11-12', debitPaise: 18_500, creditPaise: 0 },
					{ voucherId: 'jv_october_cn', date: '2026-11-15', debitPaise: 0, creditPaise: 2_000 },
				],
				led_courier_postage: [{ voucherId: 'jv_petty', date: '2026-11-03', debitPaise: 4_000, creditPaise: 0 }],
			},
			shipments: [],
		});
		const view = await made.service.month('2026-11');
		// Bills: ₹500 − ₹100 (the December note waits for December) and ₹60; books outside them: ₹185 − ₹20 + ₹40.
		expect(view.bills.map((b) => [b.billNumber, b.taxableINR, b.gstINR])).toEqual([
			['DL/HR/2611/004417', 400, 72],
			['DL/3', 60, 10.8],
		]);
		expect(view.otherINR).toBe(205);
		expect(view.paid).toEqual({ taxableINR: 665, gstINR: 82.8 });
		expect(made.read).toEqual([
			['led_courier_charges', '2026-11-01', '2026-11-30'],
			['led_courier_postage', '2026-11-01', '2026-11-30'],
			['led_shiprocket', '2026-11-01', '2026-11-30'],
		]);
		expect(made.voucherReads).toEqual([]);
	});

	it('takes each row from what its bill put on the courier ledgers: no double count, blocked tax in (accounts read)', async () => {
		const made = setup({
			posted: [
				// A prepaid partner's recharge: its line went to Prepaid expenses, so nothing of it is a courier charge.
				bill({
					id: 'eb_r',
					billNumber: 'SR/RECHARGE',
					taxableINR: 10_000,
					igstINR: 1_800,
					voucherId: 'jv_recharge',
				}),
				// Tax it can't claim is part of the cost: ₹500 + ₹90 blocked on the courier ledger.
				bill({ id: 'eb_b', billNumber: 'DL/BLOCKED', taxableINR: 500, igstINR: 0, voucherId: 'jv_blocked' }),
			],
			ledgers: [{ id: 'led_courier_charges', systemKey: 'courier_charges', roles: [] }],
			lines: {
				led_courier_charges: [
					{ voucherId: 'jv_blocked', date: '2026-11-30', debitPaise: 59_000, creditPaise: 0 },
					// What the prepaid partner used this month: Dr Courier charges, Cr Prepaid expenses.
					{ voucherId: 'jv_used', date: '2026-11-30', debitPaise: 600_000, creditPaise: 0 },
				],
			},
			shipments: [],
		});
		const view = await made.service.month('2026-11');
		expect(view.bills.map((b) => [b.billNumber, b.taxableINR, b.gstINR])).toEqual([
			['SR/RECHARGE', 0, 1_800],
			['DL/BLOCKED', 590, 0],
		]);
		expect(view.otherINR).toBe(6_000);
		// Paid = the courier ledgers' month exactly: ₹590 + ₹6,000.
		expect(view.paid.taxableINR).toBe(6_590);
	});

	it('leaves the year-closing entry of 31 March out of March’s courier charges', async () => {
		const made = setup({
			ledgers: [{ id: 'led_courier_charges', systemKey: 'courier_charges', roles: [] }],
			lines: {
				led_courier_charges: [
					{ voucherId: 'jv_cod', date: '2027-03-31', debitPaise: 30_000, creditPaise: 0 },
					{ voucherId: 'jv_close', date: '2027-03-31', debitPaise: 0, creditPaise: 900_000 },
					{ voucherId: 'jv_gone', date: '2027-03-31', debitPaise: 1_000, creditPaise: 0 },
				],
			},
			vouchers: { jv_cod: { source: null }, jv_close: { source: { type: 'yearClose' } } },
			shipments: [],
		});
		const view = await made.service.month('2027-03');
		expect(view.otherINR).toBe(310);
		expect(made.voucherReads).toEqual(['jv_cod', 'jv_close', 'jv_gone']);
	});
});

describe('the routes (DB1, DB2, MS1)', () => {
	it('pass the signed-in person and the query on', async () => {
		const service = {
			view: vi.fn(async () => 'view'),
			candidates: vi.fn(async () => 'candidates'),
			pick: vi.fn(async () => 'pick'),
			reason: vi.fn(async () => 'reason'),
			mode: vi.fn(async () => 'mode'),
			month: vi.fn(async () => 'month'),
		};
		const lists = { start: vi.fn(async () => 'begun') };
		const routes = new DeliveryBillsController(service as never, lists as never);
		const who = { userId: 'adm_1' } as never;
		expect(await routes.view('eb_1', { page: 3 })).toBe('view');
		expect(await routes.candidates('eb_1')).toBe('candidates');
		expect(await routes.import('eb_1', {} as never, who)).toBe('begun');
		expect(await routes.pick('eb_1', {} as never)).toBe('pick');
		expect(await routes.reason('eb_1', {} as never, who)).toBe('reason');
		expect(await routes.mode('eb_1', {} as never)).toBe('mode');
		expect(await routes.month({ month: '2026-11' })).toBe('month');
		expect(service.view).toHaveBeenCalledWith('eb_1', 3);
		expect(lists.start).toHaveBeenCalledWith('eb_1', {}, 'adm_1');
		expect(service.pick).toHaveBeenCalledWith('eb_1', {}, null);
		expect(service.month).toHaveBeenCalledWith('2026-11');
		// Without a signed-in person (never on a guarded route, but typed so): no actor.
		await routes.import('eb_1', {} as never);
		await routes.reason('eb_1', {} as never);
		await routes.pick('eb_1', {} as never, who);
		await routes.mode('eb_1', {} as never, who);
		expect(lists.start).toHaveBeenLastCalledWith('eb_1', {}, null);
		expect(service.reason).toHaveBeenLastCalledWith('eb_1', {}, null);
		expect(service.mode).toHaveBeenLastCalledWith('eb_1', {}, 'adm_1');
	});

	it('are served by the delivery bills module', () => {
		expect(Reflect.getMetadata('controllers', DeliveryBillsModule)).toEqual([DeliveryBillsController]);
		expect(Reflect.getMetadata('providers', DeliveryBillsModule)).toEqual([
			CourierBills,
			ParcelListsService,
			DeliveryBillsService,
		]);
	});
});
