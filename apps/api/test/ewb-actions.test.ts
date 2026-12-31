import {
	type BadRequestException,
	ConflictException,
	NotFoundException,
	ServiceUnavailableException,
} from '@nestjs/common';
import { EDocument, EWayBillCancelWrite, EWayBillExtendWrite, EWayBillPartBWrite } from '@saha-textile/contracts';
import { EDocRefusedError, EDocUnavailableError, type EDocumentChange } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { EDocsService, type EWayBillChange } from '../src/edocs/edocs.service';
import { EWayBillActionsController } from '../src/edocs/ewb-actions.controller';
import { EWayBillActionsService } from '../src/edocs/ewb-actions.service';
import { dateRulesOver } from './date-rules-memory';

/**
 * E-way bill actions brief (P6Yw7mXHGqsZ3xBTYyYRdm, approved 30 Nov 2026): Update vehicle, Extend and Cancel, by hand
 * (EB-D2) and connected, with the order or transfer holding the bill's copy told of each change (EB-D4).
 */

// Made 30 Nov, 4:31 pm India time; valid until 3 Dec, 11:59:59 pm India time.
const bill = (patch: Partial<EDocument> = {}): EDocument =>
	EDocument.parse({
		id: 'edoc_1',
		kind: 'eWayBill',
		gstin: '19DBYPS6736R1ZZ',
		documentType: 'taxInvoice',
		documentId: 'inv_1',
		documentNumber: 'TI/26-27/000131',
		documentDate: '2026-11-30',
		orderId: 'ord_1',
		path: 'manual',
		status: 'active',
		ewbNumber: '14102345678901',
		generatedAt: '2026-11-30T11:01:00.000Z',
		validUntil: '2026-12-03T18:29:59.000Z',
		partB: {
			mode: 'road',
			vehicleNo: null,
			transporterId: '29AAACD0001A1Z5',
			transporterName: 'Delhivery',
			distanceKm: 440,
		},
		createdAt: '2026-11-30T11:01:00.000Z',
		createdBy: 'usr_owner',
		...patch,
	});
const DEC_1 = new Date('2026-12-01T05:00:00.000Z');
const DEC_3_6PM = new Date('2026-12-03T12:30:00.000Z');

const steps = { withTransaction: async (work: (context: object) => Promise<unknown>) => work({}) } as never;

function setup(doc: EDocument | null = bill(), connected: 'eWayBill' | 'eInvoice' | null = null) {
	const store = { doc };
	const repo = {
		findActive: vi.fn(async () => store.doc),
		findActiveByOrder: vi.fn(async () => store.doc),
		findById: vi.fn(async (id: string) => (store.doc && store.doc.id === id ? store.doc : null)),
		// As the database does it: only the fields named, and only on a bill still active.
		change: vi.fn(async (_id: string, { partB: part, ...fields }: EDocumentChange) => {
			const stored = store.doc as EDocument;
			if (stored.status !== 'active') return null;
			const named = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
			store.doc = EDocument.parse({
				...stored,
				...named,
				partB: part ? { distanceKm: 0, ...stored.partB, ...part } : stored.partB,
			});
			return store.doc;
		}),
	};
	const gateway = {
		updatePartB: vi.fn(async () => ({ updatedAt: '2026-12-01T05:00:00.000Z', validUntil: null as string | null })),
		extend: vi.fn(async () => ({ validUntil: '2026-12-05T18:29:59.000Z' })),
		cancel: vi.fn(async () => ({ cancelledAt: '2026-12-01T05:00:00.000Z' })),
	};
	const changes: EWayBillChange[] = [];
	const edocs = {
		automatic: vi.fn(async () =>
			connected ? { gstin: '19DBYPS6736R1ZZ', path: 'ewbDirect', gateway: { kind: connected, gateway } } : null,
		),
		log: vi.fn(async () => undefined),
		eWayBillChanged: vi.fn(async (change: EWayBillChange) => {
			changes.push(change);
		}),
	};
	const service = new EWayBillActionsService(repo as never, edocs as never, dateRulesOver(), steps);
	return { service, repo, gateway, edocs, changes, store };
}
const owner = { userId: 'usr_owner', permissions: ['order.index', 'edocs.generate', 'edocs.cancel'] } as never;
const viewer = { userId: 'usr_view', permissions: ['order.index'] } as never;
const partB = (patch: Record<string, unknown> = {}) =>
	EWayBillPartBWrite.parse({
		mode: 'road',
		vehicleNo: 'wb 02-ak 4410',
		fromPlace: 'Kharagpur',
		fromStateCode: '19',
		reason: 'breakdown',
		...patch,
	});
const extend = (patch: Record<string, unknown> = {}) =>
	EWayBillExtendWrite.parse({
		goods: 'moving',
		vehicleNo: 'WB02AK4410',
		place: 'Baleshwar',
		pin: '756001',
		stateCode: '21',
		remainingKm: 205,
		reason: 'accident',
		...patch,
	});
const refusal = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const railPaper = (transportDocDate: string) => ({
	mode: 'rail',
	vehicleNo: null,
	transportDocNo: 'RR1',
	transportDocDate,
	byHand: true,
});

describe('what an e-way bill allows now (EW1)', () => {
	it('shows an order’s bill with Update vehicle and Cancel open on 1 Dec, Extend not yet', async () => {
		const { service, repo } = setup();
		const view = await service.actionsFor({ orderId: 'ord_1' }, owner, DEC_1);
		expect(repo.findActiveByOrder).toHaveBeenCalledWith('eWayBill', 'ord_1');
		expect(view).toMatchObject({
			connected: false,
			partB: { open: true },
			extend: { open: false, why: 'tooEarly' },
			cancel: { open: true, until: '2026-12-01T11:01:00.000Z' },
		});
	});

	it('greys what the person may not do, reads a transfer’s bill, and answers null with none', async () => {
		const { service, repo } = setup(bill(), 'eWayBill');
		const view = await service.actionsFor({ transferId: 'tr_1' }, viewer, DEC_3_6PM);
		expect(repo.findActive).toHaveBeenCalledWith('eWayBill', 'tr_1');
		expect([view?.connected, view?.partB.why, view?.extend.why, view?.cancel.why]).toEqual([
			true,
			'notPermitted',
			'notPermitted',
			'past24Hours',
		]);
		expect(await setup(null).service.actionsFor({ orderId: 'ord_2' }, undefined, DEC_1)).toBeNull();
		expect(view?.pdfUrl).toBeNull();
	});
});

describe('Update vehicle (EW2)', () => {
	it('by hand: saves the new vehicle as the portal shows it and tells the order', async () => {
		const { service, store, edocs, changes } = setup();
		const view = await service.partB(
			'edoc_1',
			partB({ byHand: true, portalPdfId: 'med_pdf', remark: 'Truck broke down' }),
			owner,
			DEC_1,
		);
		expect(store.doc?.partB).toMatchObject({
			mode: 'road',
			vehicleNo: 'WB02AK4410',
			transportDocNo: null,
			transporterName: 'Delhivery',
			distanceKm: 440,
		});
		expect([store.doc?.validUntil, store.doc?.portalPdfId]).toEqual(['2026-12-03T18:29:59.000Z', 'med_pdf']);
		expect(edocs.log).toHaveBeenCalledWith(expect.objectContaining({ path: 'manual', action: 'partB', ok: true }));
		expect(changes[0]).toMatchObject({
			orderId: 'ord_1',
			transferId: null,
			action: 'partB',
			vehicleOrDocumentNo: 'WB02AK4410',
			place: 'Kharagpur',
			remainingKm: null,
			validUntil: '2026-12-03T18:29:59.000Z',
			reason: 'breakdown',
			byHand: true,
			by: 'usr_owner',
		});
		expect(view.partB.open).toBe(true);
	});

	it('connected: sends it, keeps a new validity the system gives, and a rail document instead of a vehicle', async () => {
		const { service, gateway, store, changes, edocs } = setup(bill({ partB: null }), 'eWayBill');
		gateway.updatePartB.mockResolvedValueOnce({ updatedAt: 'x', validUntil: '2026-12-04T18:29:59.000Z' });
		const write = partB({
			mode: 'rail',
			vehicleNo: null,
			transportDocNo: 'RR44120987',
			transportDocDate: '2026-12-01',
			reason: 'other',
		});
		await service.partB('edoc_1', write, undefined, DEC_1);
		expect(gateway.updatePartB).toHaveBeenCalledWith(
			'19DBYPS6736R1ZZ',
			'14102345678901',
			expect.objectContaining({ reason: 'others' }),
		);
		expect(store.doc?.partB).toMatchObject({
			mode: 'rail',
			vehicleNo: null,
			transportDocNo: 'RR44120987',
			vehicleType: 'regular',
			distanceKm: 0,
		});
		expect(store.doc?.validUntil).toBe('2026-12-04T18:29:59.000Z');
		expect(changes[0]).toMatchObject({ vehicleOrDocumentNo: 'RR44120987', by: 'system' });
		expect(edocs.log).toHaveBeenCalledWith(
			expect.objectContaining({ path: 'ewbDirect', action: 'partB', ok: true }),
		);
		// A validity typed by hand is kept when the system gives none.
		const typed = setup(bill(), 'eWayBill');
		await typed.service.partB('edoc_1', partB({ validUntil: '2026-12-06T18:29:59.000Z' }), owner, DEC_1);
		expect(typed.store.doc?.validUntil).toBe('2026-12-06T18:29:59.000Z');
	});

	it('takes an end the portal can show: after its making, and an extension’s past the one it has', async () => {
		const refusedFor = async (action: Promise<unknown>) => {
			const error = await action.catch((thrown: unknown) => thrown);
			return ((error as BadRequestException).getResponse() as { issues: unknown[] }).issues[0];
		};
		const { service, store, repo, changes, gateway } = setup();
		const vehicle = (validUntil: string) =>
			service.partB('edoc_1', partB({ validUntil, byHand: true }), owner, DEC_1);
		// A year too early: before the bill was made.
		expect(await refusedFor(vehicle('2025-12-06T18:29:00.000Z'))).toMatchObject({
			path: 'validUntil',
			code: 'date_before_event',
			params: { boundary: '2026-11-30T11:01:00.000Z', event: 'ewb_made' },
		});
		const longer = (validUntil: string, byHand = true) =>
			service.extend('edoc_1', extend({ validUntil, byHand }), owner, DEC_3_6PM);
		// The end it has already, 3 Dec at 11:59 pm, is no extension; from midnight on it is.
		for (const validUntil of ['2026-12-03T18:29:00.000Z', '2026-12-03T18:29:59.000Z', '2025-12-05T18:29:00.000Z'])
			expect(await refusedFor(longer(validUntil))).toMatchObject({
				path: 'validUntil',
				code: 'date_before_event',
				params: { boundary: '2026-12-03T18:30:00.000Z', event: 'ewb_over' },
			});
		expect([repo.change.mock.calls.length, changes, gateway.extend.mock.calls.length]).toEqual([0, [], 0]);
		// The end it has, sent with a new vehicle, changes nothing and is taken.
		await vehicle('2026-12-03T18:29:59.000Z');
		await longer('2026-12-03T18:30:00.000Z');
		expect(store.doc?.validUntil).toBe('2026-12-03T18:30:00.000Z');
	});

	it('takes the carrier’s paper of today or older, by either action, and none dated ahead', async () => {
		const { service, store, repo, changes } = setup();
		const ways = {
			partB: (day: string) => service.partB('edoc_1', partB(railPaper(day)), owner, DEC_1),
			extend: (day: string) =>
				service.extend(
					'edoc_1',
					extend({ ...railPaper(day), validUntil: '2026-12-05T18:29:59.000Z' }),
					owner,
					DEC_3_6PM,
				),
		};
		for (const [way, today, ahead] of [
			['partB', '2026-12-01', '2026-12-02'],
			['extend', '2026-12-03', '2027-12-03'],
		] as const) {
			const refused = await ways[way](ahead).catch((error: unknown) => error);
			expect((refused as BadRequestException).getResponse()).toMatchObject({
				issues: [{ code: 'date_after_today', params: { sent: ahead, boundary: today } }],
			});
			expect([repo.change.mock.calls.length, changes]).toEqual([0, []]);
		}
		await ways.partB('2026-11-20');
		expect(store.doc?.partB?.transportDocDate).toBe('2026-11-20');
		await ways.extend('2026-12-03');
		expect(store.doc?.partB?.transportDocDate).toBe('2026-12-03');
		// Moved on by road, it has no such paper: a day sent beside it is dropped, not judged.
		await service.partB('edoc_1', partB({ transportDocDate: '2027-12-01', byHand: true }), owner, DEC_1);
		expect(store.doc?.partB?.transportDocDate).toBeNull();
	});

	it('refuses a bill that ended, one not found, and sending with no connection', async () => {
		const { service } = setup();
		const ended = await service
			.partB('edoc_1', partB({ byHand: true }), owner, new Date('2026-12-04T00:00:00.000Z'))
			.catch((e: unknown) => e);
		expect([ended instanceof ConflictException, refusal(ended)]).toEqual([true, 'ewb_partB_closed:ended']);
		await expect(service.partB('edoc_x', partB(), owner, DEC_1)).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			setup(bill({ kind: 'eInvoice' })).service.partB('edoc_1', partB(), owner, DEC_1),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			setup(bill({ ewbNumber: null })).service.partB('edoc_1', partB(), owner, DEC_1),
		).rejects.toBeInstanceOf(NotFoundException);
		expect(refusal(await service.partB('edoc_1', partB(), owner, DEC_1).catch((e: unknown) => e))).toBe(
			'ewb_by_hand_needed',
		);
		// An e-invoice connection is no e-way bill connection.
		const wrongKind = setup(bill(), 'eInvoice');
		expect(refusal(await wrongKind.service.partB('edoc_1', partB(), owner, DEC_1).catch((e: unknown) => e))).toBe(
			'ewb_by_hand_needed',
		);
	});

	it('keeps the system’s words on a refusal, and asks for the by-hand pop-up when it doesn’t answer', async () => {
		const refused = setup(bill(), 'eWayBill');
		refused.gateway.updatePartB.mockRejectedValueOnce(new EDocRefusedError('312', 'Vehicle number is not valid'));
		const no = await refused.service.partB('edoc_1', partB(), owner, DEC_1).catch((e: unknown) => e);
		expect(refusal(no)).toBe('ewb_refused:Vehicle number is not valid');
		expect(refused.edocs.log).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: '312' }));
		expect(refused.store.doc?.partB?.vehicleNo).toBeNull();
		const down = setup(bill(), 'eWayBill');
		down.gateway.updatePartB.mockRejectedValueOnce(new EDocUnavailableError('timeout'));
		await expect(down.service.partB('edoc_1', partB(), owner, DEC_1)).rejects.toBeInstanceOf(
			ServiceUnavailableException,
		);
		expect(down.edocs.log).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, code: 'unavailable', message: 'timeout' }),
		);
		const odd = setup(bill(), 'eWayBill');
		odd.gateway.updatePartB.mockRejectedValueOnce('socket closed');
		await expect(odd.service.partB('edoc_1', partB(), owner, DEC_1)).rejects.toBeInstanceOf(
			ServiceUnavailableException,
		);
		expect(odd.edocs.log).toHaveBeenCalledWith(expect.objectContaining({ code: 'error', message: 'error' }));
	});
});

describe('Extend (EW3)', () => {
	it('connected, on the move: the system’s new validity is saved', async () => {
		const { service, gateway, store, changes } = setup(bill(), 'eWayBill');
		await service.extend('edoc_1', extend({ reason: 'other' }), owner, DEC_3_6PM);
		expect(gateway.extend).toHaveBeenCalledWith(
			'19DBYPS6736R1ZZ',
			'14102345678901',
			expect.objectContaining({ fromPin: '756001', remainingKm: 205, reason: 'others' }),
		);
		expect([store.doc?.validUntil, store.doc?.partB?.distanceKm, store.doc?.partB?.vehicleNo]).toEqual([
			'2026-12-05T18:29:59.000Z',
			205,
			'WB02AK4410',
		]);
		expect(changes[0]).toMatchObject({
			action: 'extend',
			validUntil: '2026-12-05T18:29:59.000Z',
			place: 'Baleshwar',
			remainingKm: 205,
		});
	});

	it('by hand, held in transit or by rail: the portal’s date is saved; without one it is refused', async () => {
		const held = setup(bill({ partB: null }));
		await held.service.extend(
			'edoc_1',
			extend({
				goods: 'inTransit',
				vehicleNo: null,
				heldAt: 'warehouse',
				byHand: true,
				validUntil: '2026-12-04T18:29:59.000Z',
				portalPdfId: 'med_2',
			}),
			owner,
			DEC_3_6PM,
		);
		expect(held.store.doc?.partB).toMatchObject({ mode: 'inTransit', vehicleNo: null, transportDocNo: null });
		expect([held.store.doc?.validUntil, held.store.doc?.portalPdfId, held.changes[0]?.vehicleOrDocumentNo]).toEqual(
			['2026-12-04T18:29:59.000Z', 'med_2', null],
		);
		const rail = setup();
		await rail.service.extend(
			'edoc_1',
			extend({
				mode: 'rail',
				vehicleNo: null,
				transportDocNo: 'RR1',
				transportDocDate: '2026-12-03',
				byHand: true,
				validUntil: '2026-12-04T18:29:59.000Z',
			}),
			owner,
			DEC_3_6PM,
		);
		expect(rail.store.doc?.partB).toMatchObject({ mode: 'rail', transportDocNo: 'RR1' });
		const missing = { ...extend({ byHand: true, validUntil: '2026-12-04T18:29:59.000Z' }), validUntil: undefined };
		expect(
			refusal(
				await setup()
					.service.extend('edoc_1', missing, owner, DEC_3_6PM)
					.catch((e: unknown) => e),
			),
		).toBe('valid_until_needed');
	});

	it('refuses an extension before its window', async () => {
		const early = await setup()
			.service.extend('edoc_1', extend({ byHand: true, validUntil: '2026-12-05T18:29:59.000Z' }), owner, DEC_1)
			.catch((e: unknown) => e);
		expect(refusal(early)).toBe('ewb_extend_closed:tooEarly');
	});
});

describe('Cancel (EW4)', () => {
	it('by hand within 24 hours: cancelled with why, and the order’s copy cleared', async () => {
		const { service, store, changes } = setup();
		const view = await service.cancel(
			'edoc_1',
			EWayBillCancelWrite.parse({ reason: 'orderCancelled', remark: 'Customer cancelled', byHand: true }),
			owner,
			DEC_1,
		);
		expect(store.doc).toMatchObject({
			status: 'cancelled',
			cancellation: { reason: 'orderCancelled', remark: 'Customer cancelled', by: 'usr_owner' },
		});
		expect(changes[0]).toMatchObject({
			action: 'cancel',
			validUntil: null,
			reason: 'orderCancelled',
			place: null,
			remainingKm: null,
		});
		expect([view.partB.why, view.cancel.why]).toEqual(['cancelled', 'cancelled']);
	});

	it('connected: sent first; a transfer’s bill tells the transfer; after 24 hours it is refused', async () => {
		const { service, gateway, changes } = setup(
			bill({ orderId: null, documentId: 'tr_1', partB: null }),
			'eWayBill',
		);
		await service.cancel('edoc_1', EWayBillCancelWrite.parse({ reason: 'dataEntryMistake' }), owner, DEC_1);
		expect(gateway.cancel).toHaveBeenCalledWith('19DBYPS6736R1ZZ', '14102345678901', 'dataEntryMistake', '');
		expect(changes[0]).toMatchObject({ orderId: null, transferId: 'tr_1', vehicleOrDocumentNo: null });
		const late = await setup()
			.service.cancel('edoc_1', EWayBillCancelWrite.parse({ reason: 'other', byHand: true }), owner, DEC_3_6PM)
			.catch((e: unknown) => e);
		expect(refusal(late)).toBe('ewb_cancel_closed:past24Hours');
	});
});

describe('two actions on one bill at one moment', () => {
	const cancelIt = EWayBillCancelWrite.parse({ reason: 'orderCancelled', byHand: true });

	it('keeps an extension saved while a new vehicle was being sent, and the vehicle too', async () => {
		const { service, gateway, store, changes } = setup(bill(), 'eWayBill');
		gateway.updatePartB.mockImplementationOnce(async () => {
			await service.extend('edoc_1', extend({ portalPdfId: 'med_longer' }), owner, DEC_3_6PM);
			return { updatedAt: 'x', validUntil: null };
		});
		await service.partB('edoc_1', partB({ vehicleNo: 'WB11B2222' }), owner, DEC_3_6PM);
		expect(store.doc).toMatchObject({
			validUntil: '2026-12-05T18:29:59.000Z',
			portalPdfId: 'med_longer',
			partB: { vehicleNo: 'WB11B2222', distanceKm: 205, transporterName: 'Delhivery' },
		});
		// The order's copy hears the bill as it stands, both changes in it.
		expect(changes.at(-1)).toMatchObject({
			action: 'partB',
			validUntil: '2026-12-05T18:29:59.000Z',
			vehicleOrDocumentNo: 'WB11B2222',
		});
	});

	it('leaves a bill cancelled meanwhile cancelled, by whoever was first, and tells no one of the other', async () => {
		const { service, gateway, store, changes, edocs } = setup(bill(), 'eWayBill');
		gateway.updatePartB.mockImplementationOnce(async () => {
			await service.cancel('edoc_1', cancelIt, owner, DEC_1);
			return { updatedAt: 'x', validUntil: null };
		});
		const late = await service.partB('edoc_1', partB(), owner, DEC_1).catch((e: unknown) => e);
		expect(refusal(late)).toBe('ewb_partB_closed:cancelled');
		expect(store.doc).toMatchObject({ status: 'cancelled', partB: { vehicleNo: null } });
		expect(changes.map((change) => change.action)).toEqual(['cancel']);
		// What the system answered is in the activity log all the same.
		expect(edocs.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'partB', ok: true }));
	});

	it('stores nothing the bill could not be read back with', async () => {
		const { service, gateway, repo } = setup(bill(), 'eWayBill');
		gateway.extend.mockResolvedValueOnce({ validUntil: 'five days on' });
		await expect(service.extend('edoc_1', extend(), owner, DEC_3_6PM)).rejects.toThrow();
		expect(repo.change).not.toHaveBeenCalled();
	});
});

describe('the change listeners and the routes', () => {
	it('tells each listener of a change, one after another', async () => {
		const edocs = new EDocsService({} as never, {} as never, {} as never, {} as never, {} as never);
		const heard: string[] = [];
		edocs.onEWayBillChange(async (c) => {
			heard.push(`order:${c.action}`);
		});
		edocs.onEWayBillChange(async (c) => {
			heard.push(`transfer:${c.action}`);
		});
		await edocs.eWayBillChanged({ action: 'extend' } as EWayBillChange);
		expect(heard).toEqual(['order:extend', 'transfer:extend']);
	});

	it('answers each route for the person asking', async () => {
		const { service } = setup();
		const routes = new EWayBillActionsController(service);
		vi.spyOn(service, 'ending').mockResolvedValue([]);
		expect(await routes.ending()).toEqual([]);
		const at = vi.spyOn(service, 'actionsFor');
		await routes.actionsFor({ orderId: 'ord_1' }, owner);
		expect(at).toHaveBeenCalledWith({ orderId: 'ord_1' }, owner);
		const spy = vi.spyOn(service, 'partB').mockResolvedValue({} as never);
		await routes.partB('edoc_1', partB(), owner);
		vi.spyOn(service, 'extend').mockResolvedValue({} as never);
		await routes.extend('edoc_1', extend(), owner);
		vi.spyOn(service, 'cancel').mockResolvedValue({} as never);
		await routes.cancel('edoc_1', EWayBillCancelWrite.parse({ reason: 'duplicate' }), owner);
		expect(spy).toHaveBeenCalledWith('edoc_1', expect.objectContaining({ vehicleNo: 'WB02AK4410' }), owner);
	});
});

describe('Print e-way bill (EW1)', () => {
	it('links the portal’s PDF kept with the bill, and none when it is missing or has no file', async () => {
		const { repo, edocs } = setup(bill({ portalPdfId: 'ast_pdf' }));
		const assets = [{ id: 'ast_pdf', originalStorageKey: 'docs/ewb.pdf' }];
		const media = { findManyByIds: vi.fn(async () => assets) };
		const storage = { getUrl: vi.fn((key: string) => `https://cdn.test/${key}`) };
		const service = new EWayBillActionsService(
			repo as never,
			edocs as never,
			dateRulesOver(),
			steps,
			media as never,
			storage as never,
		);
		expect((await service.actionsFor({ orderId: 'ord_1' }, owner, DEC_1))?.pdfUrl).toBe(
			'https://cdn.test/docs/ewb.pdf',
		);
		expect(media.findManyByIds).toHaveBeenCalledWith(['ast_pdf']);
		assets[0] = { id: 'ast_pdf', originalStorageKey: '' };
		expect((await service.actionsFor({ orderId: 'ord_1' }, owner, DEC_1))?.pdfUrl).toBeNull();
		assets.length = 0;
		expect((await service.actionsFor({ orderId: 'ord_1' }, owner, DEC_1))?.pdfUrl).toBeNull();
		const noStorage = new EWayBillActionsService(
			repo as never,
			edocs as never,
			dateRulesOver(),
			steps,
			media as never,
			null,
		);
		expect((await noStorage.actionsFor({ orderId: 'ord_1' }, owner, DEC_1))?.pdfUrl).toBeNull();
	});
});

describe('the E-way bills list’s warning (EW5)', () => {
	it('lists bills ending soon or just ended whose goods are still on their way', async () => {
		const { repo, edocs } = setup();
		const docs = [
			bill({ id: 'e_order' }),
			bill({ id: 'e_delivered', orderId: 'ord_done' }),
			bill({ id: 'e_lost', orderId: 'ord_gone' }),
			bill({ id: 'e_transfer', orderId: null, documentType: 'deliveryChallan', documentId: 'tr_1' }),
			bill({ id: 'e_received', orderId: null, documentType: 'deliveryChallan', documentId: 'tr_2' }),
		];
		const ending = vi.fn(async () => docs);
		const orders = {
			findById: vi.fn(async (id: string) =>
				id === 'ord_1'
					? { id, orderNumber: 'ST-2611-604118', status: 'shipped' }
					: id === 'ord_done'
						? { id, orderNumber: 'ST-1', status: 'delivered' }
						: null,
			),
		};
		const transfers = {
			get: vi.fn(async (id: string) => ({
				id,
				number: 'TR/26-27/000019',
				status: id === 'tr_1' ? 'in_transit' : 'received',
			})),
		};
		const service = new EWayBillActionsService(
			{ ...repo, eWayBillsEnding: ending } as never,
			edocs as never,
			dateRulesOver(),
			steps,
			null,
			null,
			orders as never,
			transfers as never,
		);
		const found = await service.ending(DEC_3_6PM);
		expect(ending).toHaveBeenCalledWith('2026-12-03T04:30:00.000Z', '2026-12-04T12:30:00.000Z', 50);
		expect(found.map((f) => [f.document.id, f.orderNumber, f.transferNumber, f.transferId])).toEqual([
			['e_order', 'ST-2611-604118', null, null],
			['e_transfer', null, 'TR/26-27/000019', 'tr_1'],
		]);
		// Without the order and transfer stores nothing is known to be on its way.
		const bare = new EWayBillActionsService(
			{ ...repo, eWayBillsEnding: ending } as never,
			edocs as never,
			dateRulesOver(),
			steps,
		);
		expect(await bare.ending(DEC_3_6PM)).toEqual([]);
		expect(await bare.ending()).toEqual([]);
	});
});
