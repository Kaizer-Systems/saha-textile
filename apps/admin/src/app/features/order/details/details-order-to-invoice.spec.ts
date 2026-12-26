import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { Details } from './details';

import type { AdminOrderDetail, OrderPayment, Shipment } from '@saha-textile/contracts';

/**
 * The order page's own parts of the Order to Invoice brief (pictures 3, 5, 18 and 27), a parcel set back to on the way, a
 * typed payment taken back (A-31), and the page read again when a pop-up closes with nothing saved.
 */

const h = vi.hoisted(() => ({
	/** What staff type in the reason pop-up; null closes it. The refusal it would show is kept for the test. */
	reason: 'Marked by mistake' as string | null,
	refused: null as unknown,
	asked: [] as { title: string; params?: Record<string, unknown> }[],
	/** The Cheque bounced and Entered wrongly pop-ups: confirmed, or closed. */
	confirms: true,
	bounced: null as null | { what: string; receivedOn: string; chargeLedgers: unknown[] },
	invalidate: vi.fn(async (_filters?: unknown) => undefined),
}));
const data = signal<AdminOrderDetail | undefined>(undefined);
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectOrderMoneyQuery: () => ({ data: () => undefined }),
	injectAdminOrderQuery: () => ({ data, isPending: () => false, isError: () => false, refetch: vi.fn() }),
}));
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQueryClient: () => ({ invalidateQueries: h.invalidate }),
}));
vi.mock('@features/purchasing/shared/popups', () => ({
	askReason: async (
		_modals: unknown,
		ask: (typeof h.asked)[number] & { act: (reason: string) => Promise<unknown> },
	) => {
		h.asked.push(ask);
		if (h.reason === null) return null;
		return ask.act(h.reason).catch((error: unknown) => {
			h.refused = error;
			return null;
		});
	},
	askConfirmComment: async () => null,
}));
vi.mock('@features/accounts/receipt-bounced-popup', async (original) => ({
	...(await original<typeof import('@features/accounts/receipt-bounced-popup')>()),
	askBounced: async (
		_modals: unknown,
		ask: NonNullable<typeof h.bounced> & { act: (write: object) => Promise<unknown> },
	) => {
		h.bounced = ask;
		if (h.confirms) await ask.act({ on: '2026-12-22', reason: 'Returned unpaid' });
		return h.confirms;
	},
}));
vi.mock('@features/accounts/document-undo', async (original) => ({
	...(await original<typeof import('@features/accounts/document-undo')>()),
	askUndo: async (_modals: unknown, _words: unknown, ask: { act: (reason: string) => Promise<unknown> }) => {
		if (h.confirms) await ask.act('Typed on the wrong order');
		return h.confirms;
	},
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const detail = (order: Record<string, unknown> = {}, over: Record<string, unknown> = {}): AdminOrderDetail =>
	({
		order: {
			id: 'ord_1',
			orderNumber: 'ST-1',
			currency: 'INR',
			status: 'processing',
			revision: 4,
			channel: 'admin',
			lines: [],
			history: [],
			totalINR: 2_000,
			paymentStatus: 'due',
			createdAt: '2026-11-19T10:00:00.000Z',
			...order,
		},
		payments: [],
		requests: [],
		shipments: [],
		allowedNext: [],
		attention: [],
		credit: null,
		staff: {},
		eDocuments: { eInvoice: { present: false, required: true } },
		...over,
	}) as unknown as AdminOrderDetail;
const payment = (over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id: 'pay_1',
		method: 'upi',
		state: 'received',
		amountINR: 4_600,
		receivedOn: '2026-12-20',
		recordedAt: '2026-12-21T05:00:00.000Z',
		...over,
	}) as OrderPayment;

function render(options: { answer?: unknown; permissions?: string[]; template?: string } = {}) {
	const instance = {
		start: vi.fn(),
		startParcel: vi.fn(),
		answer: vi.fn(() => null),
		moved: vi.fn(() => false),
		saving: vi.fn(() => true),
	};
	const open = vi.fn((_type: unknown, _options: { beforeDismiss?: () => boolean }) => ({
		componentInstance: instance,
		result: Promise.resolve(options.answer ?? null),
	}));
	const gateway = {
		parcelBackOnWay: vi.fn(() => of<unknown>({})),
		paymentBounced: vi.fn(() => of<unknown>({})),
		paymentEnteredWrongly: vi.fn(() => of<unknown>({})),
		raiseEInvoice: vi.fn(() => of<unknown>({ outcome: 'refused', message: '2150: Duplicate IRN' })),
		letDisputeHoldGo: vi.fn(() => of<unknown>({})),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: OrdersGateway, useValue: gateway },
			{ provide: InvoicesGateway, useValue: { forOrder: () => of([]) } },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['order.update']) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: { open } },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: TranslocoService, useValue: { translate: t, getActiveLang: () => 'en' } },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: new BehaviorSubject(convertToParamMap({ id: 'ord_1' })) },
			},
		],
	});
	TestBed.overrideComponent(Details, { set: { imports: [], template: options.template ?? '' } });
	const fixture = TestBed.createComponent(Details);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, gateway, notifier, open, instance };
}

afterEach(() => {
	data.set(undefined);
	Object.assign(h, { reason: 'Marked by mistake', refused: null, confirms: true, bounced: null });
	h.asked.length = 0;
	h.invalidate.mockClear();
	vi.restoreAllMocks();
});

describe('the Summary (pictures 5, 18 and 27)', () => {
	it('shows the round off the server sent, either way, and no row without one', () => {
		const { page } = render();
		expect(page.roundOff()).toBeNull();
		data.set(detail({ balance: { roundOffINR: -0.25 } }));
		expect(page.roundOff()).toBe('− ₹0.25');
		data.set(detail({ balance: { roundOffINR: 0.1 } }));
		expect(page.roundOff()).toBe('+₹0.10');
		data.set(detail({ balance: {} }));
		expect(page.roundOff()).toBeNull();
	});

	it('names the one coupon used, and says Coupons for several or none', () => {
		const { page } = render();
		expect(page.couponWords()).toBe('ord_coupons');
		data.set(detail({ coupons: [{ code: 'FESTIVE5' }] }));
		expect(page.couponWords()).toBe('ord_coupon_line(FESTIVE5)');
		data.set(detail({ coupons: [{ code: 'FESTIVE5' }, { code: 'PUJA10' }] }));
		expect(page.couponWords()).toBe('ord_coupons');
	});

	it('names the way they paid once money left over went to another order', () => {
		const { page } = render();
		expect(page.paidWords()).toBe('ord_paid_so_far');
		data.set(detail({ balance: {} }, { payments: [payment()] }));
		expect(page.paidWords()).toBe('ord_paid_so_far');
		data.set(detail({ balance: { usedElsewhereINR: 2_100 } }, { payments: [payment()] }));
		expect(page.paidWords()).toMatch(/^ord_paid_via_way\(.*upi.*\)$/i);
	});
});

describe('what the page may do and says at its top', () => {
	it('reads the IRN as done once every invoice has one, or one was typed in where none is needed', () => {
		const { page } = render();
		expect(page.irnDone()).toBe(false);
		const state = (present: boolean, required: boolean, typed = false) => {
			data.set(
				detail(typed ? { eInvoice: { irn: 'a1' } } : {}, { eDocuments: { eInvoice: { present, required } } }),
			);
			return page.irnDone();
		};
		expect([state(true, true), state(false, true, true), state(false, false, true), state(false, false)]).toEqual([
			true,
			false,
			true,
			false,
		]);
	});

	it('offers Update status to anyone who may update, ship or cancel orders', () => {
		const may = (...permissions: string[]) => render({ permissions }).page.canUpdateStatus();
		expect([may('order.update'), may('order.ship'), may('order.cancel'), may('order.index')]).toEqual([
			true,
			true,
			true,
			false,
		]);
	});

	it('knows the order’s own locations, so someone who only looks at them can’t act', () => {
		const { page } = render();
		expect(page.places()).toEqual([]);
		data.set(detail({ shipsFromLocationId: 'loc_bar', lines: [{ fromLocationId: 'loc_mad' }] }));
		expect(page.places()).toEqual(['loc_bar', 'loc_mad']);
	});

	it('writes the heading’s day and time apart, by how the order came', () => {
		const { page } = render();
		const order = {
			status: 'processing',
			channel: 'admin',
			orderNumber: 'ST-1',
			createdAt: '2026-11-19T10:00:00.000Z',
		};
		const title = page.titleOf(order as never);
		expect(title).toMatchObject({ before: 'ord_order_title(ST-1|', day: '19 Nov 2026', after: ')' });
		expect(title.time).toMatch(/^3:30\spm$/);
		expect(page.titleOf({ ...order, channel: 'shop' } as never).before).toBe('ord_order_title_placed(ST-1|');
		// A day that can't be read has no time beside it.
		expect(page.titleOf({ ...order, createdAt: '' } as never)).toMatchObject({ day: '—', time: '' });
		// An open order's heading has no day in its words.
		vi.spyOn(TestBed.inject(TranslocoService), 'translate').mockReturnValue('Open order ST-1');
		expect(page.titleOf({ ...order, status: 'open' } as never)).toEqual({
			before: 'Open order ST-1',
			day: '',
			time: '',
			after: '',
		});
	});

	it('brings a phone’s progress strip to the step the order is at', async () => {
		const wide = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360);
		vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockReturnValue(300);
		data.set(detail());
		const steps = '<ul #strip><li></li><li></li><li></li><li></li><li></li><li></li></ul>';
		const { fixture } = render({ template: steps });
		await fixture.whenStable();
		const strip = (at: typeof fixture) => (at.nativeElement as HTMLElement).querySelector('ul') as HTMLElement;
		expect(strip(fixture).scrollLeft).toBe(292);
		// A screen wide enough for every step stays where it is.
		wide.mockReturnValue(360);
		const desktop = render({ template: steps }).fixture;
		await desktop.whenStable();
		expect(strip(desktop).scrollLeft).toBe(0);
	});
});

describe('the order’s History', () => {
	const words = (kind: string, more: Record<string, unknown>) => {
		const { page } = render();
		data.set(
			detail({
				lines: [{ lineId: 'l1', title: { en: 'Silk saree' } }],
				history: [{ at: '2026-12-20T10:00:00.000Z', by: null, kind, detail: more }],
			}),
		);
		return page.historyRows()[0];
	};

	it('says a parcel set back to on the way, and what it had been marked as', () => {
		expect(
			words('shipment', { parcel: 'P-1', to: 'shipped', corrected: true, backOnWay: true, was: 'delivered' })
				?.text,
		).toBe('ord_status_shipped · ord_hist_parcel_back_on_way(ord_status_delivered) · ord_hist_parcel_corrected');
	});

	it('says nothing was due on an order its discounts paid for', () => {
		expect(words('payment', { nothingDue: true })?.text).toBe('ord_hist_nothing_due');
	});

	it('words the Order to Invoice steps itself, and names the item a piece check was about', () => {
		const row = words('pieceCheck', {
			number: 'SN-1',
			lineId: 'l1',
			result: 'cannotGo',
			reason: 'stain',
			quantity: 1,
		});
		expect(row?.text).toBeTruthy();
		expect(row?.text).not.toContain('pieceCheck');
	});
});

describe('the items as rows (picture 5)', () => {
	const row = (over: object = {}) =>
		({ part: 'going', invoiced: true, leftOut: [], swapped: [], quantity: 1, ...over }) as never;

	it('lists the orders this one’s held money was used on, and no rows before it is read', () => {
		const { page } = render();
		expect([page.itemRows(), page.replacedBy()]).toEqual([[], []]);
		data.set(detail({}, { replacedBy: [{ orderId: 'ord_2', orderNumber: 'ST-2' }] }));
		expect(page.replacedBy()).toEqual([{ orderId: 'ord_2', orderNumber: 'ST-2' }]);
	});

	it('says why a piece was left out or swapped, in the note’s words', () => {
		const { page } = render();
		expect(page.leftOutWhy(row({ leftOut: [{ reason: 'stain', comment: '' }] }))).toBe('sn_reason_stain');
		expect(page.swappedWords(row({ swapped: [{ reason: 'stain', comment: '' }] }))).toBe(
			'ord_line_swapped(mi_why_stain)',
		);
		expect([page.swappedWords(row()), page.swappedWords(null)]).toEqual([null, null]);
	});

	it('waits to ship while its invoiced pieces are here: until the order moves past Packed', () => {
		const { page } = render();
		expect(page.waitsToShip(row())).toBe(false);
		data.set(detail({ status: 'processing' }));
		expect([page.waitsToShip(row()), page.waitsToShip(null)]).toEqual([true, false]);
		expect([page.waitsToShip(row({ invoiced: false })), page.waitsToShip(row({ part: 'leftOut' }))]).toEqual([
			false,
			false,
		]);
		data.set(detail({ status: 'packed' }));
		expect(page.waitsToShip(row())).toBe(true);
		data.set(detail({ status: 'shipped' }));
		expect(page.waitsToShip(row())).toBe(false);
	});
});

describe('pop-ups closed while the order moved on (OA-05)', () => {
	it('keeps Make the tax invoice open while it is being made', async () => {
		data.set(detail());
		const { page, open, instance } = render();
		await page.openInvoice({ id: 'sn_1' } as never);
		const dismiss = open.mock.calls[0]?.[1].beforeDismiss;
		expect(dismiss?.()).toBe(false);
		instance.saving.mockReturnValue(false);
		expect(dismiss?.()).toBe(true);
	});

	it('reads the order again when the status pop-up found it changed, and not otherwise', async () => {
		data.set(detail());
		const { page, instance } = render();
		await page.parcelPopup(null);
		expect(h.invalidate).not.toHaveBeenCalled();
		instance.moved.mockReturnValue(true);
		await page.parcelPopup(null);
		expect(h.invalidate).toHaveBeenCalledOnce();
	});
});

describe('a parcel set back to on the way', () => {
	const parcel = { id: 'shp_1', number: 'P-1', status: 'delivered' } as unknown as Shipment;

	it('sends the reason with the status it had, and reads the order again', async () => {
		const { page, gateway, notifier } = render();
		await page.parcelBackOnWay(parcel);
		expect(h.asked).toEqual([]);
		data.set(detail());
		await page.parcelBackOnWay(parcel);
		expect(h.asked[0]?.params).toEqual({ parcel: 'P-1', status: 'ord_status_delivered' });
		expect(gateway.parcelBackOnWay).toHaveBeenCalledWith('ord_1', 'shp_1', {
			reason: 'Marked by mistake',
			from: 'delivered',
			revision: 4,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('ord_status_saved');
	});

	it('words the server’s refusals for the reason pop-up, and reads the order again once it is closed', async () => {
		data.set(detail());
		const { page, gateway, notifier } = render();
		const refuse = async (code: string, params: object = {}) => {
			gateway.parcelBackOnWay.mockReturnValueOnce(
				throwError(() => ({ error: { error: { issues: [{ code, params }] } } })),
			);
			await page.parcelBackOnWay(parcel);
			return (h.refused as { error?: { issues?: { message?: string }[] } }).error?.issues?.[0]?.message;
		};
		expect(await refuse('stale_revision')).toBe('ships_from_changed');
		expect(await refuse('parcel_has_credit_note', { number: 'CN-4' })).toBe(
			'ord_problem_parcel_has_credit_note(CN-4|ord_status_delivered)',
		);
		expect(await refuse('parcel_not_ended', { status: 'shipped' })).toBe(
			'ord_problem_parcel_not_ended(ord_status_shipped)',
		);
		// Anything else is the pop-up's to word.
		const down = new Error('down');
		gateway.parcelBackOnWay.mockReturnValueOnce(throwError(() => down));
		await page.parcelBackOnWay(parcel);
		expect(h.refused).toBe(down);
		expect([h.invalidate.mock.calls.length, notifier.showSuccess.mock.calls.length]).toEqual([4, 0]);
	});
});

describe('a payment typed by hand that is taken back (A-31)', () => {
	it('is offered while it still counts as received and no refund has reached it', () => {
		const { page } = render();
		const stands = (over: object) => page.paymentStands(payment(over));
		expect([stands({}), stands({ refundedINR: 0, refundClaimedINR: 0 })]).toEqual([true, true]);
		expect([
			stands({ state: 'bounced' }),
			stands({ method: 'gateway' }),
			stands({ refundedINR: 100 }),
			stands({ refundClaimedINR: 100 }),
		]).toEqual([false, false, false, false]);
	});

	it('sends a bounced cheque with the day it was received, and reads the order again once it is saved', async () => {
		const { page, gateway, notifier } = render();
		await page.paymentBounced(payment());
		expect(h.bounced).toBeNull();
		data.set(detail());
		await page.paymentBounced(payment());
		expect(h.bounced).toMatchObject({ what: '₹4,600', receivedOn: '2026-12-20', chargeLedgers: [] });
		expect(gateway.paymentBounced).toHaveBeenCalledWith('ord_1', 'pay_1', {
			on: '2026-12-22',
			reason: 'Returned unpaid',
		});
		expect(notifier.showSuccess.mock.calls).toEqual([['bounced_done']]);
		h.confirms = false;
		// Kept without its day: the day it was typed in stands for it.
		await page.paymentBounced(payment({ receivedOn: undefined }));
		expect(h.bounced?.receivedOn).toBe('2026-12-21');
		expect(notifier.showSuccess).toHaveBeenCalledOnce();
	});

	it('sends a payment entered wrongly with its reason, and says so once it is saved', async () => {
		const { page, gateway, notifier } = render();
		await page.paymentEnteredWrongly(payment());
		expect(gateway.paymentEnteredWrongly).not.toHaveBeenCalled();
		data.set(detail());
		await page.paymentEnteredWrongly(payment());
		expect(gateway.paymentEnteredWrongly).toHaveBeenCalledWith('ord_1', 'pay_1', 'Typed on the wrong order');
		h.confirms = false;
		await page.paymentEnteredWrongly(payment());
		expect(notifier.showSuccess.mock.calls).toEqual([['receipt_wrong_done']]);
	});
});

describe('a dispute that holds the order (A-46)', () => {
	it('names no dispute when the order keeps none, and reads the order again when letting go was closed', async () => {
		const { page, gateway } = render();
		data.set(detail({}, { disputeHold: 'disputeOpen' }));
		expect(page.heldByDisputes()).toEqual([]);
		data.set(detail({ disputeHolds: [{ disputeId: 'd1' }] }, { disputeHold: 'disputeOpen' }));
		expect(page.heldByDisputes()).toEqual(['d1']);
		h.reason = null;
		await page.onDisputeAction({
			kind: 'letGo',
			dispute: { id: 'd1', kind: 'dispute', caseId: 'PP-D-1' },
		} as never);
		expect(gateway.letDisputeHoldGo).not.toHaveBeenCalled();
		expect(h.invalidate).toHaveBeenCalledOnce();
	});
});

describe('Generate e-invoice', () => {
	it('never says it is saved when the tax portal refused it', async () => {
		data.set(detail());
		const { page, gateway, notifier } = render();
		await page.eDocument('eInvoice');
		expect(gateway.raiseEInvoice).toHaveBeenCalledWith('ord_1');
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect(page.busy()).toBeNull();
	});
});
