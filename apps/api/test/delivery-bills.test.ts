import type { AuditLog, BillParcels, DeliveryListColumns, Shipment } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { DeliveryBillsController } from '../src/delivery-bills/delivery-bills.controller';
import { DeliveryBillsModule } from '../src/delivery-bills/delivery-bills.module';
import { DeliveryBillsService } from '../src/delivery-bills/delivery-bills.service';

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

interface Options {
	bills?: Record<string, ReturnType<typeof bill>>;
	posted?: ReturnType<typeof bill>[];
	suppliers?: Record<string, { legalName: string; shortName?: string; deliversParcels: boolean }>;
	links?: BillParcels[];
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
	const saved: Array<[BillParcels, number | null]> = [];
	/** The step each save was part of, the links' and their line's, in order. */
	const steps: unknown[] = [];
	const columns: DeliveryListColumns[] = [];
	const audit: AuditLog[] = [];
	const supplierReads: string[] = [];
	const shipped: Array<[string, string]> = [];
	const read: Array<[string, string, string]> = [];
	const voucherReads: string[] = [];
	const all = options.shipments ?? [shipment(1), shipment(2)];
	const service = new DeliveryBillsService(
		{
			forBill: async (id: string) => links.get(id) ?? null,
			save: async (link: BillParcels, version: number | null, context?: unknown) => {
				steps.push(context);
				if (options.saveFails) throw new Error(options.saveFails);
				saved.push([link, version]);
				links.set(link.expenseBillId, link);
				return link;
			},
			listForMonths: async (months: readonly string[]) =>
				[...links.values()].filter((link) => months.includes(link.month)),
			listCovering: async (ids: readonly string[]) =>
				[...links.values()].filter((link) =>
					link.rows.some((row) => row.shipmentId && ids.includes(row.shipmentId)),
				),
			columnsFor: async (supplierId: string) => columns.find((c) => c.supplierId === supplierId) ?? null,
			saveColumns: async (c: DeliveryListColumns) => void columns.push(c),
		},
		{
			get: async (id: string) => (options.bills ?? { eb_1: bill() })[id] ?? null,
			list: async () => options.posted ?? [],
		} as never,
		{
			findById: async (id: string) => {
				supplierReads.push(id);
				return (
					(options.suppliers ?? { sup_dl: { legalName: 'Delhivery Ltd', deliversParcels: true } })[id] ?? null
				);
			},
		} as never,
		{
			findByTrackingNumbers: async (numbers: readonly string[]) =>
				all.filter((s) => numbers.some((n) => n.toUpperCase() === s.trackingNumber)),
			listShippedBetween: async (from: string, to: string) => {
				shipped.push([from, to]);
				return all;
			},
			findByIds: async (ids: readonly string[]) => all.filter((s) => ids.includes(s.id)),
		},
		{
			findByShipment: async (id: string) => options.invoices?.[id] ?? null,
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
		{ append: async (row: AuditLog, context?: unknown) => (steps.push(context), audit.push(row), row) },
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
		{ withTransaction: async <T>(work: (context: object) => Promise<T>) => work({ session: 'tx' }) },
	);
	return { service, saved, steps, columns, audit, supplierReads, shipped, links, read, voucherReads };
}

const upload = (rows: Array<{ trackingNumber: string; amountINR: number }>, version: number | null = null) => ({
	fileName: 'delhivery-nov.csv',
	columns: { tracking: 'AWB', amount: 'Freight' },
	rows,
	version,
});

describe('a delivery partner’s bill linked to parcels (DB1, DB2)', () => {
	it('shows the bill, whether its partner delivers our parcels, and nothing linked yet', async () => {
		const view = await setup().service.view('eb_1');
		expect(view).toMatchObject({
			bill: { id: 'eb_1', billNumber: 'DL/HR/2611/004417', gstINR: 90, deliversParcels: true },
			match: null,
			totals: { rows: 0, differenceINR: 0 },
			columns: null,
		});
		expect((await setup({ suppliers: {} }).service.view('eb_1')).bill.deliversParcels).toBe(false);
		await expect(setup().service.view('eb_x')).rejects.toMatchObject({
			response: { issues: [{ code: 'expense_bill_not_found' }] },
		});
	});

	it('links only a posted bill of a partner that delivers our parcels', async () => {
		await expect(
			setup({ bills: { eb_1: bill({ status: 'draft' }) } }).service.upload('eb_1', upload([]), null),
		).rejects.toThrow('bill_parcels_bill_not_posted');
		await expect(
			setup({ suppliers: { sup_dl: { legalName: 'DL', deliversParcels: false } } }).service.mode(
				'eb_1',
				{ mode: 'one_sum', version: null },
				null,
			),
		).rejects.toThrow('bill_parcels_not_delivery_partner');
	});

	it('matches the uploaded list by tracking number, remembers its headings, and logs the change', async () => {
		const made = setup({
			invoices: { shp_1: invoice('shp_1', 112), shp_2: invoice('shp_2', 224, 'cancelled') },
		});
		const view = await made.service.upload(
			'eb_1',
			upload([
				{ trackingNumber: 'trk1', amountINR: 168 },
				{ trackingNumber: 'TRK2', amountINR: 212 },
				{ trackingNumber: 'RTO-9', amountINR: 240 },
			]),
			'adm_1',
			NOW,
		);
		expect(view.match?.rows.map((row) => [row.shipmentId, row.amountINR, row.chargedINR])).toEqual([
			['shp_1', 168, 100],
			['shp_2', 212, null],
			[null, 240, null],
		]);
		expect(view.match).toMatchObject({
			mode: 'itemised',
			month: '2026-11',
			version: 0,
			source: { fileName: 'delhivery-nov.csv', rowCount: 3 },
			updatedBy: 'adm_1',
		});
		expect(view.totals).toMatchObject({ rows: 3, matched: 2, open: 1, rowsINR: 620, differenceINR: 120 });
		expect(made.columns).toEqual([
			{ supplierId: 'sup_dl', tracking: 'AWB', amount: 'Freight', updatedAt: NOW.toISOString() },
		]);
		expect(view.columns).toMatchObject({ tracking: 'AWB' });
		expect(made.audit[0]).toMatchObject({
			action: 'expenseBill.parcels.upload',
			entityType: 'expenseBill',
			entityId: 'eb_1',
			retentionTier: 'books',
			actorUserId: 'adm_1',
			metadata: { mode: 'itemised', rows: 3, matched: 2, withReason: 0, repeated: 0 },
		});
		// The links and their line in the edit log are one step.
		expect(made.steps).toEqual([{ session: 'tx' }, { session: 'tx' }]);
		// Read before this change: a stale version is refused.
		await expect(
			made.service.upload('eb_1', upload([{ trackingNumber: 'TRK1', amountINR: 1 }], null), null),
		).rejects.toThrow('bill_parcels_changed');
	});

	it('gives a reason to a row that matches nothing, keeps it on a new upload, and refuses a row it doesn’t know', async () => {
		const made = setup();
		await made.service.upload('eb_1', upload([{ trackingNumber: 'RTO-9', amountINR: 240 }]), null, NOW);
		await expect(
			made.service.reason(
				'eb_1',
				{ trackingNumber: 'NONE', reason: 'return_to_us', note: null, version: 0 },
				null,
			),
		).rejects.toThrow('bill_parcels_row_unknown');
		const given = await made.service.reason(
			'eb_1',
			{ trackingNumber: 'RTO-9', reason: 'return_to_us', note: null, version: 0 },
			'adm_1',
			NOW,
		);
		expect(given.match?.rows[0]).toMatchObject({ reason: 'return_to_us' });
		const again = await made.service.upload(
			'eb_1',
			upload([{ trackingNumber: 'rto-9', amountINR: 250 }], 1),
			null,
			NOW,
		);
		expect(again.match?.rows[0]).toMatchObject({ amountINR: 250, reason: 'return_to_us' });
		expect(made.audit.map((row) => row.action)).toEqual([
			'expenseBill.parcels.upload',
			'expenseBill.parcels.reason',
			'expenseBill.parcels.upload',
		]);
		// No link yet, or one kept as one sum: there is no row to give a reason to.
		await expect(
			setup().service.reason('eb_1', { trackingNumber: 'X', reason: null, note: null, version: 0 }, null),
		).rejects.toThrow('bill_parcels_row_unknown');
	});

	it('names a parcel charged for on two bills on both of them, until one says what its charge is for (audit A-53)', async () => {
		const bills: Record<string, ReturnType<typeof bill>> = {
			eb_1: bill(),
			eb_2: bill({ id: 'eb_2', number: 'EB/26-27/000013', billNumber: 'DL/2' }),
		};
		const made = setup({ bills, posted: Object.values(bills) });
		await made.service.upload('eb_1', upload([{ trackingNumber: 'TRK1', amountINR: 168 }]), null, NOW);
		const second = await made.service.pick(
			'eb_2',
			{ parcels: [{ shipmentId: 'shp_1', amountINR: 40.5 }], version: null },
			null,
			NOW,
		);
		const onFirst = { row: 0, expenseBillId: 'eb_1', number: 'EB/26-27/000012', billNumber: 'DL/HR/2611/004417' };
		expect(second.repeats).toEqual([onFirst]);
		expect(second.totals).toMatchObject({ matched: 0, repeated: 1, open: 0 });
		expect((await made.service.view('eb_1')).repeats).toMatchObject([{ row: 0, expenseBillId: 'eb_2' }]);
		// The month adds both charges to what the parcel cost, and counts each bill's repeat.
		const month = await made.service.month('2026-11');
		expect(month.parcels.find((each) => each.shipmentId === 'shp_1')?.onBillINR).toBe(208.5);
		expect(month.bills.map((each) => [each.matched, each.repeated])).toEqual([
			[0, 1],
			[0, 1],
		]);
		// A reason on one of the two settles both; the parcel's only plain charge takes no reason.
		const tracking = second.match?.rows[0]?.trackingNumber as string;
		const why = { trackingNumber: tracking, reason: 'weight_difference' as const, note: null };
		await made.service.reason('eb_2', { ...why, row: 0, version: 0 }, null, NOW);
		expect((await made.service.view('eb_1')).totals).toMatchObject({ matched: 1, repeated: 0 });
		await expect(made.service.reason('eb_1', { ...why, row: 0, version: 0 }, null)).rejects.toThrow(
			'bill_parcels_row_unknown',
		);
		// A cancelled bill charges for nothing: its parcels are free again, and its charge leaves the parcel's cost.
		bills.eb_2 = bill({ id: 'eb_2', status: 'cancelled' });
		const after = await made.service.month('2026-11');
		expect(after.parcels.find((each) => each.shipmentId === 'shp_1')?.onBillINR).toBe(168);
	});

	it('names a parcel charged for twice on one bill on both rows, with no other bill to point at', async () => {
		const { service } = setup();
		const view = await service.upload(
			'eb_1',
			upload([
				{ trackingNumber: 'TRK1', amountINR: 168 },
				{ trackingNumber: 'TRK2', amountINR: 90 },
				{ trackingNumber: 'TRK1', amountINR: 40 },
			]),
			null,
			NOW,
		);
		const here = { expenseBillId: null, number: null, billNumber: null };
		expect(view.repeats).toEqual([
			{ row: 0, ...here },
			{ row: 2, ...here },
		]);
		expect(view.totals).toMatchObject({ matched: 1, repeated: 2 });
	});

	it('adds parcels picked by hand, keeps the list it came from, and refuses a parcel it can’t find', async () => {
		const made = setup({ invoices: { shp_2: invoice('shp_2', 112) } });
		const first = await made.service.pick(
			'eb_1',
			{ parcels: [{ shipmentId: 'shp_2', amountINR: 90 }], version: null },
			null,
			NOW,
		);
		expect(first.match).toMatchObject({
			source: null,
			rows: [{ shipmentId: 'shp_2', matchedBy: 'hand', chargedINR: 100 }],
		});
		await made.service.upload('eb_1', upload([{ trackingNumber: 'TRK1', amountINR: 168 }], 0), null, NOW);
		const second = await made.service.pick(
			'eb_1',
			{ parcels: [{ shipmentId: 'shp_2', amountINR: 95 }], version: 1 },
			null,
			NOW,
		);
		expect(second.match?.source).toEqual({ fileName: 'delhivery-nov.csv', rowCount: 1 });
		expect(second.match?.rows.map((row) => [row.shipmentId, row.amountINR])).toEqual([
			['shp_1', 168],
			['shp_2', 95],
		]);
		await expect(
			made.service.pick('eb_1', { parcels: [{ shipmentId: 'shp_x', amountINR: 1 }], version: 2 }, null),
		).rejects.toThrow('bill_parcels_parcel_unknown');
	});

	it('keeps a bill as one sum, dropping its rows, and goes back to matching parcels', async () => {
		const made = setup();
		await made.service.upload('eb_1', upload([{ trackingNumber: 'TRK1', amountINR: 168 }]), null, NOW);
		const oneSum = await made.service.mode('eb_1', { mode: 'one_sum', version: 0 }, 'adm_1', NOW);
		expect(oneSum.match).toMatchObject({ mode: 'one_sum', rows: [], source: null, version: 1 });
		expect(oneSum.totals).toMatchObject({ rows: 0, differenceINR: 0 });
		// From one sum, a pick or an upload starts from no rows.
		const picked = await made.service.pick(
			'eb_1',
			{ parcels: [{ shipmentId: 'shp_1', amountINR: 168 }], version: 1 },
			null,
			NOW,
		);
		expect(picked.match?.rows).toHaveLength(1);
		await made.service.mode('eb_1', { mode: 'one_sum', version: 2 }, null, NOW);
		const listed = await made.service.upload(
			'eb_1',
			upload([{ trackingNumber: 'TRK2', amountINR: 1 }], 3),
			null,
			NOW,
		);
		expect(listed.match?.rows.map((row) => row.shipmentId)).toEqual(['shp_2']);
		const back = await made.service.mode('eb_1', { mode: 'itemised', version: 4 }, null, NOW);
		expect(back.match).toMatchObject({ mode: 'itemised', rows: [] });
		expect(made.audit.map((row) => row.action)).toContain('expenseBill.parcels.itemise');
		expect(made.audit.map((row) => row.action)).toContain('expenseBill.parcels.oneSum');
	});

	it('says a save someone else made first, and lets any other failure through', async () => {
		await expect(
			setup({ saveFails: 'bill_parcels_changed' }).service.mode('eb_1', { mode: 'one_sum', version: null }, null),
		).rejects.toThrow('bill_parcels_changed');
		await expect(
			setup({ saveFails: 'disk full' }).service.mode('eb_1', { mode: 'one_sum', version: null }, null),
		).rejects.toThrow('disk full');
	});

	it('offers parcels sent in the bill’s month and the one before that no bill lists yet', async () => {
		const listed: BillParcels = {
			id: 'bpl_9',
			expenseBillId: 'eb_9',
			supplierId: 'sup_dl',
			month: '2026-11',
			mode: 'itemised',
			source: null,
			rows: [{ trackingNumber: 'TRK2', amountINR: 1, shipmentId: 'shp_2' } as never],
			version: 0,
			updatedAt: NOW.toISOString(),
			updatedBy: null,
		};
		const made = setup({
			links: [listed],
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
	const link = (patch: Partial<BillParcels>): BillParcels => ({
		id: 'bpl_1',
		expenseBillId: 'eb_1',
		supplierId: 'sup_dl',
		month: '2026-11',
		mode: 'itemised',
		source: null,
		rows: [],
		version: 0,
		updatedAt: NOW.toISOString(),
		updatedBy: null,
		...patch,
	});
	const row = (patch: Record<string, unknown>) =>
		({
			trackingNumber: 'X',
			amountINR: 0,
			shipmentId: null,
			orderId: null,
			parcelNumber: null,
			sentOn: null,
			chargedINR: null,
			reason: null,
			note: null,
			matchedBy: null,
			...patch,
		}) as never;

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
				link({
					rows: [
						row({ shipmentId: 'shp_1', amountINR: 168 }),
						row({ trackingNumber: 'R1', reason: 'return_to_us', amountINR: 240 }),
						row({ trackingNumber: 'R2', reason: 'return_to_us', amountINR: 60 }),
						row({ trackingNumber: 'W1', reason: 'weight_difference', amountINR: 32 }),
						row({ trackingNumber: 'O1', amountINR: 0 }),
					],
				}),
				link({ id: 'bpl_2', expenseBillId: 'eb_2', supplierId: 'sup_dhl', mode: 'one_sum' }),
				// A December bill listing a November parcel, from a supplier no longer on file.
				link({
					id: 'bpl_3',
					expenseBillId: 'eb_9',
					supplierId: 'sup_gone',
					month: '2026-12',
					rows: [row({ shipmentId: 'shp_5', amountINR: 70 })],
				}),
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
			links: [link({ rows: [row({ shipmentId: 'shp_1', amountINR: 168 })] })],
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
			upload: vi.fn(async () => 'upload'),
			pick: vi.fn(async () => 'pick'),
			reason: vi.fn(async () => 'reason'),
			mode: vi.fn(async () => 'mode'),
			month: vi.fn(async () => 'month'),
		};
		const routes = new DeliveryBillsController(service as never);
		const who = { userId: 'adm_1' } as never;
		expect(await routes.view('eb_1')).toBe('view');
		expect(await routes.candidates('eb_1')).toBe('candidates');
		expect(await routes.upload('eb_1', {} as never, who)).toBe('upload');
		expect(await routes.pick('eb_1', {} as never)).toBe('pick');
		expect(await routes.reason('eb_1', {} as never, who)).toBe('reason');
		expect(await routes.mode('eb_1', {} as never)).toBe('mode');
		expect(await routes.month({ month: '2026-11' })).toBe('month');
		expect(service.upload).toHaveBeenCalledWith('eb_1', {}, 'adm_1');
		expect(service.pick).toHaveBeenCalledWith('eb_1', {}, null);
		expect(service.month).toHaveBeenCalledWith('2026-11');
		// Without a signed-in person (never on a guarded route, but typed so): no actor.
		await routes.upload('eb_1', {} as never);
		await routes.reason('eb_1', {} as never);
		await routes.pick('eb_1', {} as never, who);
		await routes.mode('eb_1', {} as never, who);
		expect(service.upload).toHaveBeenLastCalledWith('eb_1', {}, null);
		expect(service.reason).toHaveBeenLastCalledWith('eb_1', {}, null);
		expect(service.mode).toHaveBeenLastCalledWith('eb_1', {}, 'adm_1');
	});

	it('are served by the delivery bills module', () => {
		expect(Reflect.getMetadata('controllers', DeliveryBillsModule)).toEqual([DeliveryBillsController]);
		expect(Reflect.getMetadata('providers', DeliveryBillsModule)).toEqual([DeliveryBillsService]);
	});
});
