import { StaleVersionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import type { PurchaseLocations } from '../src/purchasing/purchase-locations';
import { dayChecks, dayRefusal } from './day-checks';
import { AGARTALA, MAIN, purchasePlaces } from './purchase-places-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

const TODAY = '2026-11-24';

const fact = (over: Record<string, unknown> = {}) => ({
	variantId: 'v1',
	productId: 'p1',
	sku: 'SAR-1',
	title: { en: 'Baluchari saree' },
	optionsLabel: 'maroon',
	soldBy: 'piece',
	productType: 'simple',
	productStatus: 'published',
	...over,
});

const line = (over: Record<string, unknown> = {}) => ({
	lineId: 'pol_1',
	productId: 'p1',
	variantId: 'v1',
	sku: 'SAR-1',
	title: 'Baluchari saree',
	optionsLabel: 'maroon',
	soldBy: 'piece',
	supplierItemCode: 'BL-22',
	quantity: 4,
	agreedPriceINR: 1000,
	gstRatePct: 5,
	lastCostINR: null,
	receivedQuantity: 0,
	receivedOn: [],
	backorderLineIds: ['bo_1'],
	...over,
});

const order = (over: Record<string, unknown> = {}) => ({
	id: 'po_1',
	number: 'PO/26-27/000001',
	status: 'draft',
	supplierId: 'sup_1',
	supplierName: 'Bishnupur Weavers',
	expectedBy: '2026-12-01',
	deliverTo: 'Main shop',
	deliverToLocationId: 'loc_main',
	noteToSupplier: null,
	internalNote: null,
	lines: [line()],
	orderedValueINR: 4000,
	estimatedGstINR: 200,
	sentAt: null,
	sentVia: null,
	sentBy: null,
	shopSnapshot: null,
	closedAt: null,
	closedReason: null,
	linkedEntryIds: [],
	late: false,
	createdBy: null,
	createdAt: '2026-11-20T05:00:00.000Z',
	updatedAt: '2026-11-20T05:00:00.000Z',
	updatedBy: null,
	version: 3,
	...over,
});

const supplier = (over: Record<string, unknown> = {}) => ({
	id: 'sup_1',
	legalName: 'Bishnupur Weavers',
	active: true,
	taxType: 'regular',
	gstin: null,
	stateCode: '19',
	stateName: 'West Bengal',
	address: { line: '', city: '', pin: '' },
	phone: null,
	email: null,
	...over,
});

const write = (over: Record<string, unknown> = {}) => ({
	supplierId: 'sup_1',
	expectedBy: '2026-12-10',
	deliverToLocationId: 'loc_main',
	noteToSupplier: null,
	internalNote: null,
	lines: [{ variantId: 'v1', quantity: 2, agreedPriceINR: 1000, gstRatePct: 5 }],
	...over,
});

interface Parts {
	found?: unknown;
	supplierFound?: unknown;
	facts?: Map<string, unknown>;
	inbox?: unknown;
	renderer?: unknown;
	places?: PurchaseLocations;
	formats?: unknown;
	settings?: Record<string, unknown>;
	saveError?: unknown;
	/** The entries that still wait on the order (none). */
	waiting?: { billNumber: string }[];
}

const STEP = { session: 'tx' };

function build(parts: Parts = {}) {
	const keptAs: string[] = [];
	const orders = {
		findById: vi.fn(async () => ('found' in parts ? parts.found : order())),
		list: vi.fn(async () => ({ items: [order({ status: 'sent', expectedBy: '2026-11-01' })], total: 1 })),
		save: vi.fn(async (_next: unknown, version: number | null) => {
			if (parts.saveError) throw parts.saveError;
			return (version ?? 0) + 1;
		}),
		remove: vi.fn(async () => undefined),
	};
	const support = {
		today: () => TODAY,
		settings: async () => ({
			numberFormats: { purchaseOrder: 'PO/{fy}/{seq6}' },
			defaultDeliverTo: '',
			...parts.settings,
		}),
		record: vi.fn(async () => undefined),
		nameOf: async () => 'Rina',
		guardStale: async <T>(work: () => Promise<T>) => work(),
		// An order's number is taken in the transaction that saves it.
		inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work(STEP),
		adding: async <T>(
			_kind: string,
			work: (context: unknown) => Promise<T>,
			added: (made: T) => { id: string },
		) => {
			const made = await work(STEP);
			keptAs.push(added(made).id);
			return made;
		},
		shopDetails: async () => ({ legalName: 'Saha Textile', gstin: null, address: 'Kolkata' }),
		activity: vi.fn(async () => [{ id: 'a1' }]),
	};
	const document = {
		brandFacts: async () => ({ shopName: 'Saha Textile', logoUrl: null }),
		render: vi.fn(async () => ({ html: '<p>po</p>' })),
	};
	const service = new PurchaseOrdersService(
		orders as never,
		{
			lastPurchases: async () => new Map([['v1', { unitPriceExGstINR: 950 }]]),
			waitingOnOrder: async () => parts.waiting ?? [],
		} as never,
		{ findById: async () => ('supplierFound' in parts ? parts.supplierFound : supplier()) } as never,
		{ codesFor: async () => new Map([['v2', 'CODE-2']]) } as never,
		{ items: async () => parts.facts ?? new Map([['v1', fact()]]) } as never,
		// The number allocator's answer for the order being made.
		{ issue: async () => 'PO/26-27/000007' } as never,
		document as never,
		support as never,
		parts.places ?? purchasePlaces(),
		(parts.inbox ?? null) as never,
		(parts.renderer ?? null) as never,
		(parts.formats ?? null) as never,
		undefined,
		dayChecks({ now: `${TODAY}T06:00:00.000Z` }),
	);
	return { service, orders, support, document, keptAs };
}

/** The mailbox of an order's email: the mail made ready, kept in the order's step, then sent. */
function mailbox() {
	const drop = vi.fn(async () => undefined);
	const item = { id: 'outbox_1' };
	return {
		drop,
		item,
		onNotMailed: vi.fn((_tell: (order: unknown, context: unknown) => Promise<void>) => undefined),
		readyMail: vi.fn(async () => ({ item, drop })),
		keepMail: vi.fn(async () => item),
		sendKept: vi.fn(async () => undefined),
	};
}

describe('purchase orders: reading', () => {
	it('lists orders with whether each is late, and reads one', async () => {
		const { service } = build();
		const page = await service.list({ page: 1, pageSize: 20 } as never);
		expect(page.items[0]?.late).toBe(true);
		expect((await service.get('po_1')).late).toBe(false);
	});

	it('says an order it can’t find is missing', async () => {
		const { service } = build({ found: null });
		await expect(service.get('po_x')).rejects.toThrow('Purchase order not found');
	});

	it('reads an order’s activity', async () => {
		const { service, support } = build();
		expect(await service.activity('po_1')).toEqual([{ id: 'a1' }]);
		expect(support.activity).toHaveBeenCalledWith('purchase_order', ['po_1']);
	});
});

describe('purchase orders: making one', () => {
	it('refuses a missing supplier, an inactive one and a day already past', async () => {
		await expect(build({ supplierFound: null }).service.create(write() as never, 'adm_1')).rejects.toThrow(
			'Supplier not found',
		);
		await expect(
			build({ supplierFound: supplier({ active: false }) }).service.create(write() as never, 'adm_1'),
		).rejects.toMatchObject({ response: { message: 'supplier_inactive' } });
		await expect(
			build().service.create(write({ expectedBy: '2026-11-23' }) as never, 'adm_1'),
		).rejects.toMatchObject(dayRefusal('expected_in_past'));
	});

	it('refuses lines for items that are gone, bundles and discontinued items', async () => {
		await expect(build({ facts: new Map() }).service.create(write() as never, 'adm_1')).rejects.toMatchObject({
			response: { message: 'line_item_gone', issues: [{ path: ['line_item_gone', '0'], params: { line: 1 } }] },
		});
		await expect(
			build({ facts: new Map([['v1', fact({ productType: 'bundle' })]]) }).service.create(write() as never, null),
		).rejects.toMatchObject({
			response: { issues: [{ message: 'SAR-1 is a bundle and has no stock of its own.' }] },
		});
		await expect(
			build({ facts: new Map([['v1', fact({ productStatus: 'discontinued' })]]) }).service.create(
				write() as never,
				null,
			),
		).rejects.toMatchObject({ response: { issues: [{ message: 'SAR-1 is discontinued.' }] } });
	});

	it('numbers a new order, takes codes and last prices, and leaves GST out for a supplier without GST', async () => {
		const { service } = build({
			supplierFound: supplier({ taxType: 'none' }),
			facts: new Map([
				['v1', fact()],
				['v2', fact({ variantId: 'v2', sku: 'FAB-1', title: {}, soldBy: 'metre' })],
			]),
		});
		const made = await service.create(
			write({
				lines: [
					{ variantId: 'v1', quantity: 2, agreedPriceINR: 1000, gstRatePct: 5, supplierItemCode: 'MINE' },
					{ variantId: 'v2', quantity: 25, agreedPriceINR: 300, gstRatePct: 5 },
				],
			}) as never,
			'adm_1',
		);
		expect(made.number).toBe('PO/26-27/000007');
		expect(
			made.lines.map((row) => [row.title, row.supplierItemCode, row.lastCostINR, row.backorderLineIds]),
		).toEqual([
			['Baluchari saree', 'MINE', 950, []],
			['FAB-1', 'CODE-2', null, []],
		]);
		expect(made).toMatchObject({ orderedValueINR: 2750, estimatedGstINR: 0 });
	});
});

describe('purchase orders: changing a draft', () => {
	it('refuses an order that is not a draft or a new supplier', async () => {
		await expect(
			build({ found: order({ status: 'sent' }) }).service.update('po_1', write() as never, 'adm_1'),
		).rejects.toMatchObject({ response: { message: 'order_change_draft_only' } });
		await expect(
			build().service.update('po_1', write({ supplierId: 'sup_2' }) as never, 'adm_1'),
		).rejects.toMatchObject({ response: { message: 'supplier_fixed' } });
	});

	it('keeps a line’s id, what it received and its backorders; saves at the form’s version or the order’s', async () => {
		const { service, orders } = build({ supplierFound: null });
		const saved = await service.update(
			'po_1',
			write({
				lines: [{ lineId: 'pol_1', variantId: 'v1', quantity: 6, agreedPriceINR: 1000, gstRatePct: 5 }],
			}) as never,
			'adm_1',
		);
		expect(saved.lines[0]).toMatchObject({ lineId: 'pol_1', backorderLineIds: ['bo_1'] });
		// The supplier was deleted meanwhile: GST is still estimated.
		expect(saved.estimatedGstINR).toBe(300);
		expect(orders.save).toHaveBeenLastCalledWith(expect.anything(), 3);
		const atForm = await service.update('po_1', write({ version: 9 }) as never, 'adm_1');
		expect(atForm.version).toBe(10);
		expect(atForm.lines[0]?.lineId).toMatch(/^pol_/);
		expect(atForm.lines[0]?.lineId).not.toBe('pol_1');
	});

	it('takes the backorders the form sends', async () => {
		const saved = await build().service.update(
			'po_1',
			write({
				lines: [
					{
						lineId: 'pol_1',
						variantId: 'v1',
						quantity: 6,
						agreedPriceINR: 1,
						gstRatePct: 5,
						backorderLineIds: ['bo_9'],
					},
				],
			}) as never,
			null,
		);
		expect(saved.lines[0]?.backorderLineIds).toEqual(['bo_9']);
	});
});

describe('purchase orders: delete, copy, receive, close and cancel', () => {
	it('deletes only a draft', async () => {
		await expect(build({ found: order({ status: 'sent' }) }).service.remove('po_1', null)).rejects.toMatchObject({
			response: { message: 'order_delete_draft_only' },
		});
		const { service, orders, support } = build();
		await service.remove('po_1', 'adm_1');
		expect(orders.remove).toHaveBeenCalledWith('po_1', STEP);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({ text: 'Rina deleted draft order PO/26-27/000001 for Bishnupur Weavers.' }),
			STEP,
		);
	});

	it('copies an order as a new draft needed as many days after today, without its backorders', async () => {
		const made = await build().service.copy('po_1', 'adm_1');
		// Made 20 Nov, needed 1 Dec: 11 days, so the copy is needed 5 Dec.
		expect(made.expectedBy).toBe('2026-12-05');
		expect(made.lines[0]?.backorderLineIds).toEqual([]);
		const sameDay = await build({ found: order({ expectedBy: '2026-11-20' }) }).service.copy('po_1', null);
		expect(sameDay.expectedBy).toBe('2026-11-25');
	});

	it('fills a goods entry with what is still to come, only for an order waiting for goods', async () => {
		await expect(build().service.receiveDraft('po_1')).rejects.toMatchObject({
			response: { message: 'order_not_open' },
		});
		const draft = await build({
			found: order({
				status: 'part_received',
				lines: [line({ receivedQuantity: 1 }), line({ lineId: 'pol_2', receivedQuantity: 4 })],
			}),
		}).service.receiveDraft('po_1');
		expect(draft.lines).toEqual([expect.objectContaining({ quantity: 3, purchaseOrderLineId: 'pol_1' })]);
		const sent = await build({ found: order({ status: 'sent' }) }).service.receiveDraft('po_1');
		expect(sent.lines).toHaveLength(1);
	});

	it('closes short only an order waiting for goods', async () => {
		await expect(build().service.closeShort('po_1', 'gone', null)).rejects.toMatchObject({
			response: { message: 'order_short_open_only' },
		});
		const closed = await build({
			found: order({ status: 'sent', lines: [line({ receivedQuantity: 6 })] }),
		}).service.closeShort('po_1', 'Loom broke', 'adm_1');
		expect(closed).toMatchObject({ status: 'closed_short', closedReason: 'Loom broke', version: 4 });
		const part = await build({ found: order({ status: 'part_received' }) }).service.closeShort('po_1', 'x', null);
		expect(part.status).toBe('closed_short');
	});

	it('cancels only before anything arrived and only an open order', async () => {
		await expect(
			build({ found: order({ lines: [line({ receivedQuantity: 1 })] }) }).service.cancel('po_1', 'x', null),
		).rejects.toMatchObject({ response: { message: 'order_part_received' } });
		await expect(
			build({ found: order({ linkedEntryIds: ['pe_1'] }) }).service.cancel('po_1', 'x', null),
		).rejects.toMatchObject({ response: { message: 'order_part_received' } });
		for (const status of ['cancelled', 'closed_short', 'received'])
			await expect(build({ found: order({ status }) }).service.cancel('po_1', 'x', null)).rejects.toMatchObject({
				response: { message: 'order_already_closed' },
			});
		const cancelled = await build().service.cancel('po_1', 'Not needed', 'adm_1');
		expect(cancelled).toMatchObject({ status: 'cancelled', closedReason: 'Not needed' });
	});

	it('refuses to send with no price agreed, naming the item, and an order the books could not hold', async () => {
		await expect(
			build({ found: order({ lines: [line({ agreedPriceINR: null })] }) }).service.send(
				'po_1',
				{ via: 'pdf' } as never,
				null,
			),
		).rejects.toMatchObject({
			response: { issues: [{ path: ['agreed_price_missing', 'lines'], params: { sku: 'SAR-1' } }] },
		});
		await expect(
			build().service.create(
				write({
					lines: [{ variantId: 'v1', quantity: 1_000_000, agreedPriceINR: 99_999_999, gstRatePct: 5 }],
				}) as never,
				null,
			),
		).rejects.toMatchObject({
			response: { issues: [{ path: ['order_too_large', 'lines'], params: { limitINR: expect.any(Number) } }] },
		});
	});

	it('neither closes nor cancels while a purchase entry still waits on it, and names the bills', async () => {
		const waiting = [{ billNumber: 'BW/88' }, { billNumber: 'BW/91' }];
		const said = (action: string) => ({
			response: {
				message: 'order_has_waiting_entries',
				issues: [
					expect.objectContaining({
						message: expect.stringMatching(
							new RegExp(`\\(bill BW/88, BW/91\\).*before you ${action} the order`),
						),
					}),
				],
			},
		});
		const { service } = build({ found: order({ status: 'sent' }), waiting });
		await expect(service.closeShort('po_1', 'gone', null)).rejects.toMatchObject(said('close'));
		await expect(service.cancel('po_1', 'gone', null)).rejects.toMatchObject(said('cancel'));
		// The filter keeps a value of at most 120 characters: a long list ends in dots, so the screen can still name it.
		const long = build({
			found: order({ status: 'sent' }),
			waiting: Array.from({ length: 20 }, (_, at) => ({ billNumber: `BW/2026/${at}` })),
		});
		const named = await long.service.cancel('po_1', 'gone', null).catch((e: { getResponse(): unknown }) => e);
		const bills = (named as { getResponse(): { issues: { params: { bills: string } }[] } }).getResponse().issues[0]
			?.params.bills;
		expect(bills).toMatch(/^BW\/2026\/0, BW\/2026\/1, .*…$/);
		expect(bills).toHaveLength(120);
	});

	it('turns a stale save into the conflict the support makes', async () => {
		const stale = new StaleVersionError('purchase_order', 'po_1', {
			version: 4,
			updatedAt: '2026-11-24T10:00:00.000Z',
			updatedBy: 'adm_2',
		} as never);
		const { service } = build({ found: order({ status: 'sent' }), saveError: stale });
		await expect(service.closeShort('po_1', 'x', null)).rejects.toBe(stale);
	});
});

describe('purchase orders: the PDF', () => {
	it('refuses on a server without a renderer', async () => {
		await expect(build().service.pdf('po_1')).rejects.toMatchObject({ response: { message: 'pdf_unavailable' } });
	});

	it('uses the vendor template on a server without document formats', async () => {
		const renderer = { renderPdf: vi.fn(async () => new Uint8Array([1])) };
		const { service, document } = build({ renderer });
		expect(await service.pdf('po_1')).toEqual({ fileName: 'PO-26-27-000001.pdf', data: new Uint8Array([1]) });
		expect(document.render).toHaveBeenCalled();
	});

	it('prints our side as the Deliver-to location: a draft as today, a sent order as when it went (locations brief §9b)', async () => {
		const formats = {
			sellerOf: vi.fn(async () => ({ name: 'Saha Textile', lines: ['Madhyamgram'] })),
			seller: vi.fn(async () => ({ name: 'Saha Textile', lines: ['Kolkata'] })),
			renderActive: vi.fn(async () => new Uint8Array([2])),
		};
		const renderer = { renderPdf: vi.fn() };
		const draft = build({ renderer, formats });
		await draft.service.pdf('po_1');
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'purchaseOrder',
			id: null,
			locationId: 'loc_main',
			issuedAt: null,
		});
		expect(formats.renderActive).toHaveBeenLastCalledWith(
			'purchaseOrder',
			expect.objectContaining({ seller: { name: 'Saha Textile', lines: ['Madhyamgram'] } }),
		);
		const sentAt = '2026-11-20T05:00:00.000Z';
		await build({ renderer, formats, found: order({ status: 'sent', sentAt }) }).service.pdf('po_1');
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'purchaseOrder',
			id: 'po_1',
			locationId: 'loc_main',
			issuedAt: sentAt,
		});
		expect(formats.seller).not.toHaveBeenCalled();
	});

	it('keeps an order sent before §9b without a location on the shop details it went out with, else today’s', async () => {
		const formats = {
			sellerOf: vi.fn(),
			seller: vi.fn(async () => ({ name: 'Saha Textile', lines: ['Kolkata'] })),
			renderActive: vi.fn(async () => new Uint8Array([2])),
		};
		const renderer = { renderPdf: vi.fn() };
		const snapshot = {
			legalName: 'Saha Textile Pvt Ltd',
			tradeName: 'Saha Textile',
			addressLines: ['1 Lake Road', 'Kolkata'],
			gstin: '19AAACB1234F1Z5',
			phone: '9830000000',
			email: null,
		};
		const old = (over: Record<string, unknown>) =>
			order({ status: 'sent', deliverToLocationId: null, shopSnapshot: snapshot, ...over });
		await build({ renderer, formats, found: old({}) }).service.pdf('po_1');
		expect(formats.renderActive).toHaveBeenLastCalledWith(
			'purchaseOrder',
			expect.objectContaining({
				seller: {
					name: 'Saha Textile Pvt Ltd',
					lines: ['Saha Textile', '1 Lake Road', 'Kolkata', 'GSTIN 19AAACB1234F1Z5', '9830000000'],
				},
			}),
		);
		await build({
			renderer,
			formats,
			found: old({ shopSnapshot: { ...snapshot, tradeName: '', gstin: null, phone: null } }),
		}).service.pdf('po_1');
		expect(formats.renderActive).toHaveBeenLastCalledWith(
			'purchaseOrder',
			expect.objectContaining({ seller: { name: 'Saha Textile Pvt Ltd', lines: ['1 Lake Road', 'Kolkata'] } }),
		);
		// No location and nothing kept: today's shop details.
		await build({ renderer, formats, found: old({ shopSnapshot: null }) }).service.pdf('po_1');
		expect(formats.seller).toHaveBeenCalledWith({ name: 'Saha Textile', lines: [] });
		expect(formats.sellerOf).not.toHaveBeenCalled();
	});
});

describe('purchase orders: sending', () => {
	const email = (over: Record<string, unknown> = {}) => ({
		via: 'email',
		mailboxId: 'mbx_1',
		from: 'orders@saha-textile.test',
		to: ['weavers@bishnupur.test'],
		subject: '',
		message: 'Please confirm.',
		...over,
	});

	it('refuses a closed order and an order without lines', async () => {
		await expect(
			build({ found: order({ status: 'part_received' }) }).service.send('po_1', { via: 'manual' } as never, null),
		).rejects.toMatchObject({ response: { message: 'order_resend_closed' } });
		await expect(
			build({ found: order({ lines: [] }) }).service.send('po_1', { via: 'manual' } as never, null),
		).rejects.toMatchObject({ response: { message: 'order_no_lines' } });
	});

	it('marks an order sent by hand, snapshotting the shop details once', async () => {
		const { service, support, keptAs } = build();
		const sent = await service.send('po_1', { via: 'manual' } as never, 'adm_1');
		expect(sent).toMatchObject({
			status: 'sent',
			sentVia: 'manual',
			shopSnapshot: expect.objectContaining({ legalName: 'Saha Textile' }),
		});
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({ text: expect.stringContaining('marked PO/26-27/000001 sent') }),
			STEP,
		);
		expect(keptAs).toEqual(['po_1']);
		const snapshot = { legalName: 'Kept' };
		const again = await build({ found: order({ status: 'sent', shopSnapshot: snapshot }) }).service.send(
			'po_1',
			{ via: 'manual' } as never,
			null,
		);
		expect(again.shopSnapshot).toBe(snapshot);
	});

	it('refuses email without mailboxes, a mailbox, a sender, a recipient or a signed-in person', async () => {
		await expect(build().service.send('po_1', email() as never, 'adm_1')).rejects.toMatchObject({
			response: { message: 'mailbox_unavailable' },
		});
		const service = build({ inbox: mailbox() }).service;
		await expect(service.send('po_1', email({ mailboxId: '' }) as never, 'adm_1')).rejects.toMatchObject({
			response: { message: 'mailbox_required' },
		});
		await expect(service.send('po_1', email({ from: '' }) as never, 'adm_1')).rejects.toMatchObject({
			response: { message: 'mailbox_required' },
		});
		await expect(service.send('po_1', email({ to: [] }) as never, 'adm_1')).rejects.toMatchObject({
			response: { message: 'recipient_required' },
		});
		await expect(service.send('po_1', email() as never, null)).rejects.toMatchObject({
			response: { message: 'mail_needs_sign_in', issues: [{ message: 'Sign in again to send mail.' }] },
		});
	});

	const renderer = { renderPdf: vi.fn(async () => new Uint8Array([1, 2])) };

	it('emails the PDF with the order’s subject or the one typed, after the order is saved', async () => {
		const inbox = mailbox();
		const { service, support, orders, keptAs } = build({ inbox, renderer });
		const sent = await service.send('po_1', email() as never, 'adm_1');
		expect(sent).toMatchObject({ status: 'sent', sentVia: 'email', sentBy: 'adm_1', version: 4 });
		expect(inbox.readyMail).toHaveBeenCalledWith(
			'adm_1',
			'mbx_1',
			expect.objectContaining({
				subject: 'Purchase order PO/26-27/000001',
				attachments: [{ filename: 'PO-26-27-000001.pdf', mimeType: 'application/pdf', data: 'AQI=' }],
			}),
		);
		// One step: the order, its line in the history and the mail that waits. It goes when that is saved.
		expect(orders.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'sent' }), 3, STEP);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({
				text: 'Rina emailed PO/26-27/000001 to Bishnupur Weavers (weavers@bishnupur.test) from orders@saha-textile.test with the PDF.',
			}),
			STEP,
		);
		expect(inbox.keepMail).toHaveBeenCalledWith(inbox.item, { id: 'po_1', version: 4, before: null }, STEP);
		expect(keptAs).toEqual(['outbox_1']);
		expect(inbox.sendKept).toHaveBeenCalledExactlyOnceWith(inbox.item, inbox.drop);
		expect(inbox.sendKept.mock.invocationCallOrder[0]).toBeGreaterThan(
			support.record.mock.invocationCallOrder[0] as number,
		);
		expect(inbox.drop).not.toHaveBeenCalled();

		const lastTime = { sentAt: '2026-11-21T05:00:00.000Z', sentVia: 'pdf', sentBy: 'adm_2' };
		await build({ inbox, renderer, found: order({ status: 'sent', ...lastTime }) }).service.send(
			'po_1',
			email({ subject: 'Our order' }) as never,
			'adm_1',
		);
		expect(inbox.readyMail).toHaveBeenLastCalledWith(
			'adm_1',
			'mbx_1',
			expect.objectContaining({ subject: 'Our order' }),
		);
		expect(inbox.keepMail).toHaveBeenLastCalledWith(inbox.item, { id: 'po_1', version: 4, before: lastTime }, STEP);
	});

	it('sends nothing when the order can’t be saved, and leaves no draft in the mailbox', async () => {
		const inbox = mailbox();
		const { service } = build({ inbox, renderer, saveError: new Error('db down') });
		await expect(service.send('po_1', email() as never, 'adm_1')).rejects.toThrow('db down');
		expect(inbox.sendKept).not.toHaveBeenCalled();
		expect(inbox.drop).toHaveBeenCalledTimes(1);
		// Marked sent by hand there is no mail to take away.
		const byHand = build({ saveError: new Error('db down') }).service;
		await expect(byHand.send('po_1', { via: 'pdf' } as never, 'adm_1')).rejects.toThrow('db down');
	});

	it('says why the mailbox refused the mail', async () => {
		const inbox = mailbox();
		const why = new Error('gmail_refused');
		inbox.sendKept.mockRejectedValue(why);
		const { service } = build({ inbox, renderer });
		await expect(service.send('po_1', email() as never, 'adm_1')).rejects.toBe(why);
	});

	describe('a mail that can’t go after the order was saved', () => {
		const sentNow = {
			status: 'sent',
			sentAt: '2026-11-24T05:00:00.000Z',
			sentVia: 'email',
			sentBy: 'adm_1',
			shopSnapshot: { legalName: 'Saha Textile' },
			supplierOnPaper: { name: 'Bishnupur Weavers' },
			version: 4,
		};
		/** What the order does when its mailbox gives the mail up. */
		const givenUp = async (found: unknown, before: unknown = null) => {
			const inbox = mailbox();
			const { orders, support } = build({ inbox, found });
			const [tell] = inbox.onNotMailed.mock.calls[0] ?? [];
			await tell?.({ id: 'po_1', version: 4, before }, STEP);
			return { orders, support };
		};

		it('makes an order sent for the first time a draft again', async () => {
			const { orders, support } = await givenUp(order(sentNow));
			expect(orders.save).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					status: 'draft',
					sentAt: null,
					sentVia: null,
					sentBy: null,
					shopSnapshot: null,
					supplierOnPaper: null,
				}),
				4,
				STEP,
			);
			expect(support.record).toHaveBeenCalledExactlyOnceWith(
				{
					actor: 'adm_1',
					action: 'purchase.order.send_refused',
					entityType: 'purchase_order',
					entityId: 'po_1',
					text: 'The email with PO/26-27/000001 for Bishnupur Weavers could not be sent. The order is a draft again.',
				},
				STEP,
			);
		});

		it('gives an order sent before its last sending back', async () => {
			const before = { sentAt: '2026-11-21T05:00:00.000Z', sentVia: 'pdf', sentBy: 'adm_2' };
			const { orders, support } = await givenUp(order(sentNow), before);
			expect(orders.save).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ ...sentNow, ...before, updatedAt: expect.any(String) }),
				4,
				STEP,
			);
			expect(support.record).toHaveBeenCalledWith(
				expect.objectContaining({
					text: 'The email with PO/26-27/000001 for Bishnupur Weavers could not be sent.',
				}),
				STEP,
			);
		});

		it('leaves an order changed meanwhile as it is, and says it in the history', async () => {
			const { orders, support } = await givenUp(order({ ...sentNow, status: 'part_received', version: 5 }));
			expect(orders.save).not.toHaveBeenCalled();
			expect(support.record).toHaveBeenCalledTimes(1);
		});

		it('has nothing to say of an order that is gone', async () => {
			const { orders, support } = await givenUp(null);
			expect(orders.save).not.toHaveBeenCalled();
			expect(support.record).not.toHaveBeenCalled();
		});
	});
});

describe('purchase orders: drafts from the reorder list', () => {
	const group = [
		{ supplierId: 'sup_1', lines: [{ variantId: 'v1', quantity: 2, agreedPriceINR: 1, gstRatePct: 5 }] },
	];

	const places = purchasePlaces({ locations: [MAIN, AGARTALA] });

	it('delivers to the default deliver-to location, two weeks out', async () => {
		const [made] = await build({
			places,
			settings: { defaultDeliverToLocationId: 'loc_aga' },
		}).service.draftsFromReorder(group as never, null);
		expect(made).toMatchObject({
			deliverToLocationId: 'loc_aga',
			deliverTo: 'Agartala store\nColonel Chowmuhani, Agartala, Tripura 799001',
			expectedBy: '2026-12-08',
		});
	});

	it('else to the default stock location, as their text said before (§1)', async () => {
		const [made] = await build({
			places,
			settings: { defaultDeliverToLocationId: null },
		}).service.draftsFromReorder(group as never, null);
		expect(made).toMatchObject({
			deliverToLocationId: 'loc_main',
			deliverTo: 'Main warehouse\n11/1A, K.B. Bose Road, Barasat, West Bengal 700124',
		});
	});

	it('refuses when the business has no location that holds stock', async () => {
		await expect(
			build({ places: purchasePlaces({ locations: [] }) }).service.draftsFromReorder(group as never, null),
		).rejects.toMatchObject({ response: { message: 'deliver_to_required' } });
	});
});

describe('purchase orders: Deliver to is one of your locations (§1, 7 Dec 2026)', () => {
	const manager = { userId: 'adm_mad', permissions: [] } as never;
	const places = purchasePlaces({ locations: [MAIN, AGARTALA], scope: { all: false, ids: ['loc_aga'] } });

	it('prints the chosen location’s name over its address, and checks the chooser’s reach', async () => {
		const { service } = build({ places });
		const made = await service.create(write({ deliverToLocationId: 'loc_aga' }) as never, 'adm_mad', manager);
		expect([made.deliverToLocationId, made.deliverTo]).toEqual([
			'loc_aga',
			'Agartala store\nColonel Chowmuhani, Agartala, Tripura 799001',
		]);
		await expect(service.create(write() as never, 'adm_mad', manager)).rejects.toMatchObject({
			response: {
				issues: [{ code: 'location_out_of_scope', path: ['location_out_of_scope', 'deliverToLocationId'] }],
			},
		});
		await expect(service.update('po_1', write() as never, 'adm_mad', manager)).rejects.toMatchObject({
			response: { message: 'location_out_of_scope' },
		});
		await expect(service.create(write({ deliverToLocationId: 'loc_gone' }) as never, null)).rejects.toMatchObject({
			response: { message: 'location_unknown' },
		});
	});

	it('copies an order made before §1 to the default stock location, and receives into its Deliver to', async () => {
		const old = build({ found: order({ deliverToLocationId: undefined, status: 'sent' }) });
		expect((await old.service.copy('po_1', 'adm_1')).deliverToLocationId).toBe('loc_main');
		expect((await old.service.receiveDraft('po_1')).locationId).toBeNull();
		const placed = build({ found: order({ deliverToLocationId: 'loc_aga', status: 'sent' }) });
		expect((await placed.service.receiveDraft('po_1')).locationId).toBe('loc_aga');
	});

	it('hands the reader’s reach to the list', async () => {
		const { service, orders } = build();
		await service.list({ page: 1, pageSize: 20 } as never, ['loc_aga']);
		expect(orders.list).toHaveBeenCalledWith(expect.objectContaining({ reach: ['loc_aga'] }));
	});
});
