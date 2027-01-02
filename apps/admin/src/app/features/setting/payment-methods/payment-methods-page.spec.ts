import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRefused } from '@core/date-rules/day-refused.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { PaymentMethodsPage, WAYS_BY_KIND } from './payment-methods-page';

import type { PaymentMethodRowView } from '@saha-textile/contracts';

/** Settings › Payment methods (brief 26 revision 9, F1–F2). */

const AT = '2026-11-30T06:00:00.000Z';
const row = (
	over: Partial<PaymentMethodRowView> & Pick<PaymentMethodRowView, 'id' | 'kind'>,
): PaymentMethodRowView => ({
	parentId: null,
	systemKey: null,
	name: { en: over.id, bn: '' },
	order: 0,
	on: true,
	takenAt: null,
	usedAt: null,
	provider: null,
	merchantId: null,
	terminalId: null,
	upiId: null,
	paysInto: [],
	charges: null,
	gateway: null,
	used: false,
	version: 0,
	createdAt: AT,
	updatedAt: AT,
	updatedBy: null,
	depth: 0,
	bank: null,
	waitsIn: null,
	places: [],
	online: true,
	off: null,
	holdsRows: false,
	...over,
});
const TAKEN = { counter: true, recordPayment: true, businessReceipt: true };
const hdfc = {
	bankAccountId: 'bank_hdfc',
	shortName: 'HDFC ··4521',
	holderId: 'pine',
	holderName: 'Pine Labs',
	own: true,
};
const ROWS: PaymentMethodRowView[] = [
	row({ id: 'cash', kind: 'cash', systemKey: 'cash', name: { en: 'Cash', bn: 'ক্যাশ' }, takenAt: TAKEN }),
	row({
		id: 'card',
		kind: 'card',
		systemKey: 'card',
		name: { en: 'Card', bn: 'কার্ড' },
		takenAt: TAKEN,
		holdsRows: true,
		off: 'no_bank',
	}),
	row({
		id: 'pine',
		parentId: 'card',
		kind: 'card',
		depth: 1,
		name: { en: 'Pine Labs', bn: '' },
		provider: 'Pine Labs',
		merchantId: '4471',
		bank: hdfc,
		waitsIn: 'Pine Labs clearing',
		holdsRows: true,
		charges: { debitCard: { percent: 0.4, flatINR: 0, gstPercent: 18 } },
		usedAt: { online: true, locationIds: [] },
		version: 3,
	}),
	row({
		id: 'plutus',
		parentId: 'pine',
		kind: 'card',
		depth: 2,
		terminalId: '8813',
		bank: { ...hdfc, own: false },
		waitsIn: 'Pine Labs clearing',
		places: ['Behala store'],
		online: false,
		holdsRows: true,
	}),
	row({
		id: 'mswipe',
		parentId: 'card',
		kind: 'card',
		depth: 1,
		on: false,
		holdsRows: true,
		places: [],
		online: true,
	}),
	row({ id: 'bank', kind: 'bankTransfer', systemKey: 'bankTransfer', takenAt: TAKEN }),
	row({ id: 'gateways', kind: 'gateway', systemKey: 'gateways' }),
];

function setup(
	options: {
		permissions?: string[];
		fail?: unknown;
		open?: string;
		view?: Record<string, unknown>;
		/** H9: how many suppliers the API holds (one per page past the first 100). */
		suppliers?: number;
	} = {},
) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const answer = () =>
		options.fail
			? throwError(() => options.fail)
			: of({ rows: ROWS.map((r) => ({ ...r, version: r.version + 1 })) });
	const gateway = {
		view: vi.fn(() => of(options.view ?? { rows: ROWS })),
		// Revision 10, H9: who sends a provider's fee invoices, and where its charges go.
		setFees: vi.fn(answer),
		add: vi.fn(answer),
		edit: vi.fn(answer),
		setBank: vi.fn(answer),
		clearBank: vi.fn(answer),
		remove: vi.fn(answer),
	};
	const rules = dayRules('2026-12-10');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			PaymentMethodsPage,
			TranslocoTestingModule.forRoot({
				langs: { en: { pm_refused_payment_method_needs_bank: 'Choose a bank first' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			rules.provider,
			{ provide: PaymentMethodsGateway, useValue: gateway },
			{
				provide: BanksGateway,
				useValue: {
					choices: () =>
						of({
							items: [
								{ id: 'bank_hdfc', shortName: 'HDFC ··4521', active: true },
								{ id: 'bank_old', shortName: 'Old', active: false },
							],
						}),
				},
			},
			{
				provide: LocationsGateway,
				useValue: {
					list: () =>
						of([
							{ id: 'loc_b', name: 'Behala store', active: true },
							{ id: 'loc_x', name: 'Closed', active: false },
						]),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: PurchasingGateway,
				useValue: {
					suppliers: (query: { page: number }) =>
						of({
							items:
								query.page === 1
									? [{ id: 'sup_pine', legalName: 'Pine Labs Pvt Ltd', stateName: 'Maharashtra' }]
									: [
											{
												id: `sup_${query.page}`,
												legalName: `Courier ${query.page}`,
												stateName: 'Odisha',
											},
										],
							total: options.suppliers ?? 1,
						}),
				},
			},
			{
				provide: ExpenseBillsGateway,
				useValue: { form: () => of({ ledgers: [{ id: 'led_mdr', name: 'Card machine charges' }] }) },
			},
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['setting.edit']) } },
			...(options.open
				? [
						{
							provide: ActivatedRoute,
							useValue: { snapshot: { queryParamMap: convertToParamMap({ open: options.open }) } },
						},
					]
				: []),
		],
	});
	const fixture = TestBed.createComponent(PaymentMethodsPage);
	const el = fixture.nativeElement as HTMLElement;
	return { fixture, el, asked: rules.asked, page: fixture.componentInstance, gateway, notifier };
}

async function loaded(options: Parameters<typeof setup>[0] = {}) {
	const made = setup(options);
	made.fixture.detectChanges();
	const count = ((options.view?.['rows'] as unknown[] | undefined) ?? ROWS).length;
	await vi.waitFor(() => expect(made.page.rows()).toHaveLength(count));
	await vi.waitFor(() => expect(made.page.bankAccounts()).toHaveLength(1));
	made.fixture.detectChanges();
	return made;
}

describe('the payment methods tree (F1)', () => {
	it('lists every row with what is inside it open, and closes a row with its insides', async () => {
		const { page, fixture } = await loaded();
		expect(page.canEdit()).toBe(true);
		expect(page.placeOptions()).toEqual([{ id: 'loc_b', name: 'Behala store' }]);
		expect([0, 1, 2, 3, 4, 9, -1].map((d) => page.indent(d))).toEqual([
			'ps-2',
			'ps-4',
			'ps-5',
			'ps-5 ms-3',
			'ps-5 ms-5',
			'ps-5 ms-5',
			'ps-2',
		]);
		expect(page.hasRows('card')).toBe(true);
		expect(page.hasRows('cash')).toBe(false);
		page.toggle('card');
		fixture.detectChanges();
		expect(page.rows().map((r) => r.id)).toEqual(['cash', 'card', 'bank', 'gateways']);
		page.toggle('card');
		expect(page.rows()).toHaveLength(ROWS.length);
		fixture.detectChanges();
		const element = fixture.nativeElement as HTMLElement;
		expect(element.querySelector('#pm_row_plutus')?.textContent).toContain('8813');
	});

	it('says where each row is used, what it pays into and where its money waits', async () => {
		// Before the rows arrive, a row set nowhere reads as everywhere.
		const early = setup();
		expect(early.page.usedAt(ROWS[2] as PaymentMethodRowView)).toBe('pm_online');
		expect(early.page.usedAt(ROWS[3] as PaymentMethodRowView)).toBe('pm_all_locations');
		const { page } = await loaded();
		const by = (id: string) => ROWS.find((r) => r.id === id) as PaymentMethodRowView;
		expect(page.usedAt(by('plutus'))).toBe('Behala store');
		expect(page.usedAt({ ...by('plutus'), online: true })).toBe('Behala store, pm_online');
		expect(page.usedAt(by('pine'))).toBe('pm_online');
		expect(page.usedAt(by('card'))).toBe('pm_all_locations');
		expect(page.usedAt({ ...by('card'), online: false })).toBe('pm_all_locations');
		// Inside a method set nowhere: everywhere, not "online orders"; set to neither: everywhere too.
		expect(page.usedAt({ ...by('pine'), usedAt: null })).toBe('pm_all_locations');
		expect(page.usedAt({ ...by('pine'), usedAt: { online: false, locationIds: [] }, online: false })).toBe(
			'pm_all_locations',
		);
		expect(page.paysIntoCell(by('cash'))).toEqual({ text: 'pm_no_bank_needed', muted: true });
		expect(page.paysIntoCell(by('bank'))).toEqual({ text: 'pm_its_banks', muted: true });
		expect(page.paysIntoCell(by('card'))).toEqual({ text: 'pm_not_chosen', muted: true });
		expect(page.paysIntoCell(by('pine'))).toEqual({ text: 'HDFC ··4521', muted: false });
		expect(page.paysIntoCell(by('plutus')).muted).toBe(true);
		expect(page.waitsInCell(by('cash'))).toEqual({ text: 'pm_cash_sheet', muted: false });
		expect(page.waitsInCell(by('card'))).toEqual({ text: '—', muted: true });
		expect(page.waitsInCell(by('pine'))).toEqual({ text: 'Pine Labs clearing', muted: false });
		expect(page.waitsInCell(by('plutus')).muted).toBe(true);
		expect(page.bankRows(by('bank')).map((b) => b.id)).toEqual(['bank_hdfc']);
		expect(page.bankRows(by('card'))).toEqual([]);
		expect(page.bankRows({ ...by('bank'), depth: 1 })).toEqual([]);
		expect([page.needsBank('card'), page.needsBank('cash')]).toEqual([true, false]);
		// Card holds Pine Labs, so the rows inside it say whether a bank is missing; an empty Card would say so itself.
		expect([page.waitsForBank(by('card')), page.waitsForBank({ ...by('card'), id: 'empty' })]).toEqual([
			false,
			true,
		]);
		expect(page.ways('card')).toBe(WAYS_BY_KIND.card);
		expect(page.ways('cash')).toEqual([]);
	});
});

describe('opened from Setup to finish (F6)', () => {
	it('opens the card of the row the link names, once, and nothing for a row that is gone', async () => {
		const { page, fixture } = await loaded({ open: 'mswipe' });
		// The opening runs in an effect, which change detection flushes; a busy run takes longer.
		await vi.waitFor(
			() => {
				fixture.detectChanges();
				expect(page.form()?.id).toBe('mswipe');
			},
			{ timeout: 5_000 },
		);
		page.form.set(null);
		fixture.detectChanges();
		expect(page.form()).toBeNull();
		const gone = await loaded({ open: 'nothing' });
		expect(gone.page.form()).toBeNull();
	});
});

describe('before anything has loaded', () => {
	it('shows no rows, banks, stores or parents, and no row behind an empty card', () => {
		const { page } = setup();
		expect([page.rows(), page.bankAccounts(), page.placeOptions()]).toEqual([[], [], []]);
		expect(page.hasRows('card')).toBe(false);
		expect(page.current()).toBeNull();
		page.edit(row({ id: 'gone', kind: 'card' }));
		expect(page.current()).toBeNull();
		expect(page.parents(page.form() as never)).toEqual([]);
	});
});

describe('the side card (F2)', () => {
	it('adds a method in both languages with where it is taken, and a machine inside a provider', async () => {
		const { page, gateway, notifier } = await loaded();
		page.addMethod();
		page.patch({ kind: 'card' });
		page.setName('Meal card');
		page.locale.set('bn');
		page.setName('মিল কার্ড');
		page.setTaken('recordPayment', false);
		page.pickPlaces(['loc_b']);
		page.setCharge('creditCard', 'percent', 1.8);
		// No GST rate agreed: null, the law's rate for a payment fee on the day (read by the API).
		expect(page.chargeOf('creditCard')).toEqual({ percent: 1.8, flatINR: 0, gstPercent: null });
		expect(page.chargeOf('upi')).toEqual({ percent: 0, flatINR: 0, gstPercent: null });
		// A rate typed and then emptied is that again, never 0%; an emptied charge is no charge.
		page.setCharge('creditCard', 'gstPercent', 18);
		page.setCharge('creditCard', 'gstPercent', null);
		page.setCharge('creditCard', 'percent', null);
		expect(page.chargeOf('creditCard')).toEqual({ percent: 0, flatINR: 0, gstPercent: null });
		page.setCharge('creditCard', 'percent', 1.8);
		page.patch({ ownCharges: true, bankId: 'bank_hdfc', provider: ' Sodexo ', merchantId: '', terminalId: '' });
		// Its bank waits for the day its box fills in.
		await page.save();
		expect(gateway.add).not.toHaveBeenCalled();
		page.patch({ bankFrom: '2026-12-10' });
		await page.save();
		expect(gateway.add).toHaveBeenCalledWith(
			expect.objectContaining({
				parentId: null,
				kind: 'card',
				name: { en: 'Meal card', bn: 'মিল কার্ড' },
				takenAt: { counter: true, recordPayment: false, businessReceipt: true },
				usedAt: { online: false, locationIds: ['loc_b'] },
				provider: 'Sodexo',
				merchantId: null,
				charges: { creditCard: { percent: 1.8, flatINR: 0, gstPercent: null } },
				firstBank: { bankAccountId: 'bank_hdfc', from: '2026-12-10' },
			}),
			'1',
		);
		expect(page.form()).toBeNull();
		expect(notifier.showSuccess).toHaveBeenCalledWith('pm_saved');
		page.addInside(ROWS[2] as PaymentMethodRowView);
		page.setName('Plutus 3');
		page.patch({ upiId: 'shop@hdfc' });
		await page.save();
		expect(gateway.add).toHaveBeenLastCalledWith(
			expect.objectContaining({
				parentId: 'pine',
				kind: 'card',
				name: { en: 'Plutus 3', bn: '' },
				takenAt: null,
				// Revision 11 (L1): a row inside a method always names its place; the API refuses an empty one.
				usedAt: { online: false, locationIds: [] },
				charges: null,
				firstBank: null,
				upiId: null,
			}),
			// Another opening of the form on the same page.
			'2',
		);
	});

	it('edits a row, keeps a UPI ID for UPI, offers only same-kind rows outside it to sit inside, and saves over its version', async () => {
		const { page, gateway } = await loaded();
		page.edit(ROWS[2] as PaymentMethodRowView);
		expect(page.form()).toMatchObject({
			id: 'pine',
			version: 3,
			provider: 'Pine Labs',
			merchantId: '4471',
			ownPlaces: true,
			online: true,
			ownCharges: true,
			takenAt: { counter: false, recordPayment: false, businessReceipt: false },
		});
		expect(page.current()?.id).toBe('pine');
		expect(page.parents(page.form() as never).map((r) => r.id)).toEqual(['card', 'mswipe']);
		page.patch({ nameEn: 'Pine Labs Ltd' });
		await page.save();
		expect(gateway.edit).toHaveBeenCalledWith(
			'pine',
			expect.objectContaining({ version: 3, name: { en: 'Pine Labs Ltd', bn: '' } }),
		);
		page.edit(ROWS[0] as PaymentMethodRowView);
		expect(page.form()).toMatchObject({ system: true, ownPlaces: false, ownCharges: false, takenAt: TAKEN });
		// A row that takes its places from the level above sends none of its own.
		expect(page.write(page.form() as never).usedAt).toBeNull();
		const upi = row({ id: 'gpay', kind: 'upi', parentId: 'upi', upiId: 'shop@okhdfc', depth: 1 });
		page.edit(upi);
		expect(page.write(page.form() as never).upiId).toBe('shop@okhdfc');
		expect(page.parents({ ...(page.form() as object), id: null } as never)).toEqual([]);
	});

	it('gives a row its own bank from a day, takes the level above’s again, and keeps the new version', async () => {
		const { page, gateway } = await loaded();
		await page.saveBank();
		page.edit(ROWS[3] as PaymentMethodRowView);
		await page.saveBank();
		// The day is filled in by its box, and never sent empty.
		page.chooseOwnBank();
		expect(page.newBank()).toEqual({ bankId: '', from: '' });
		page.newBank.set({ bankId: 'bank_hdfc', from: '' });
		await page.saveBank();
		page.newBank.set({ bankId: '', from: '2026-12-01' });
		await page.saveBank();
		expect(gateway.setBank).not.toHaveBeenCalled();
		page.newBank.set({ bankId: 'bank_hdfc', from: '2026-12-01' });
		await page.saveBank();
		expect(gateway.setBank).toHaveBeenCalledWith('plutus', {
			bankAccountId: 'bank_hdfc',
			from: '2026-12-01',
			version: 0,
		});
		expect(page.newBank()).toBeNull();
		expect(page.form()?.version).toBe(1);
		await page.clearBank();
		expect(gateway.clearBank).toHaveBeenCalledWith('plutus', 1);
		page.edit(row({ id: 'gone', kind: 'card', parentId: 'card', depth: 1 }));
		await page.clearBank();
		expect(page.form()?.version).toBe(0);
		page.form.set(null);
		await page.clearBank();
		expect(gateway.clearBank).toHaveBeenCalledTimes(2);
	});

	it('fills in the server’s today for a new bank or a move, and saves no day its box refuses', async () => {
		const plutus = {
			...ROWS[3],
			used: true,
			usedAt: { online: false, locationIds: ['loc_b'] },
		} as PaymentMethodRowView;
		const rows = ROWS.map((r) => (r.id === 'plutus' ? plutus : r));
		const { page, gateway, notifier, fixture, el, asked } = await loaded({ view: { rows } });
		const button = (id: string) => el.querySelector<HTMLButtonElement>(`#${id}`);
		const pick = async (id: string, day: string) => {
			pickDay(el.querySelector(`#${id}`), day);
			await fixture.whenStable();
			fixture.detectChanges();
		};
		const shown = async () => {
			fixture.detectChanges();
			await fixture.whenStable();
			fixture.detectChanges();
		};
		page.edit(plutus);
		page.pickStore('loc_x');
		await shown();
		expect(page.form()?.movesOn).toBe('2026-12-10');
		expect(asked).toEqual([expect.objectContaining({ field: 'paymentMethod.movesOn', record: 'plutus' })]);
		expect(button('pm_form_save')?.disabled).toBe(false);
		await pick('pm_form_moves_on', '2027-12-11');
		expect(button('pm_form_save')?.disabled).toBe(true);
		await page.save();
		expect(gateway.edit).not.toHaveBeenCalled();
		// Its own bank, asked for by the row it is of.
		page.chooseOwnBank();
		await shown();
		expect(page.newBank()).toEqual({ bankId: '', from: '2026-12-10' });
		expect(asked.at(-1)).toMatchObject({ field: 'paymentMethod.bankFrom', record: 'plutus' });
		expect(button('pm_form_bank_save')?.disabled).toBe(true);
		page.newBank.set({ bankId: 'bank_hdfc', from: '2026-12-10' });
		await shown();
		expect(button('pm_form_bank_save')?.disabled).toBe(false);
		await pick('pm_form_bank_from', '2027-12-11');
		expect(button('pm_form_bank_save')?.disabled).toBe(true);
		await pick('pm_form_bank_from', '2026-12-12');
		gateway.setBank.mockReturnValueOnce(throwError(() => dayRefused('paymentMethod.bankFrom')));
		await page.saveBank();
		expect(notifier.showError).toHaveBeenCalledWith(expect.stringContaining('date_refused_other'));
		// A new row's first bank.
		page.addInside(ROWS[2] as PaymentMethodRowView);
		page.patch({ bankId: 'bank_hdfc' });
		await shown();
		expect(page.form()?.bankFrom).toBe('2026-12-10');
		await pick('pm_form_bank_from', '2026-12-31');
		expect(page.write(page.form() as never).firstBank).toEqual({ bankAccountId: 'bank_hdfc', from: '2026-12-31' });
	});

	it('removes a row, closing its card when it is the one open', async () => {
		const { page, gateway } = await loaded();
		page.edit(ROWS[4] as PaymentMethodRowView);
		await page.remove(ROWS[3] as PaymentMethodRowView);
		expect(page.form()?.id).toBe('mswipe');
		await page.remove(ROWS[4] as PaymentMethodRowView);
		expect(gateway.remove).toHaveBeenCalledWith('mswipe');
		expect(page.form()).toBeNull();
	});

	it('changes nothing with no card open or without the permission, and says why a save was refused', async () => {
		const quiet = await loaded({ permissions: [] });
		quiet.page.patch({ nameEn: 'x' });
		quiet.page.setTaken('counter', false);
		quiet.page.setCharge('upi', 'percent', 1);
		expect(quiet.page.dayWaits()).toBe(false);
		await quiet.page.save();
		quiet.page.addMethod();
		await quiet.page.save();
		expect(quiet.gateway.add).not.toHaveBeenCalled();
		// The API's refusal as it really comes: the code is the first issue's.
		const named = await loaded({
			fail: {
				error: {
					error: {
						code: 'validation_failed',
						message: 'Request validation failed.',
						issues: [
							{
								path: ['request'],
								message: 'payment_method_needs_bank',
								code: 'payment_method_needs_bank',
							},
						],
					},
				},
			},
		});
		named.page.addMethod();
		named.page.setName('Paytm');
		await named.page.save();
		expect(named.notifier.showError).toHaveBeenCalledWith('Choose a bank first');
		expect(named.page.busy()).toBe(false);
		const other = await loaded({ fail: new Error('offline') });
		other.page.addMethod();
		await other.page.save();
		expect(other.notifier.showError).toHaveBeenCalledWith('pm_save_failed');
	});
});

describe('payment methods by location (brief 26 revision 11)', () => {
	const at = (id: string, places: string[], over: Partial<PaymentMethodRowView> = {}) =>
		row({ id, parentId: 'pine', kind: 'card', depth: 2, places, online: false, ...over });

	it('shows one place’s rows, keeping methods and rows used everywhere (K1)', async () => {
		const rows = [...ROWS, at('gar', ['Gariahat store'])];
		const { page } = await loaded({ view: { rows } });
		expect(page.placeOptions().map((p) => p.id)).toEqual(['loc_b']);
		page.placeFilter.set('loc_b');
		expect(page.rows().map((r) => r.id)).toEqual(ROWS.map((r) => r.id));
		page.placeFilter.set('');
		expect(page.rows()).toHaveLength(rows.length);
	});

	it('lets a store manager change and add only at their stores, never a method or a provider’s fees (L3)', async () => {
		const rows = [
			{ ...ROWS[1], mayEdit: false },
			{ ...ROWS[2], mayEdit: false },
			{ ...ROWS[3], mayEdit: true },
		] as PaymentMethodRowView[];
		const places = [{ id: 'loc_b', name: 'Behala store', store: true }];
		const { page } = await loaded({ view: { rows, scoped: true, places } });
		expect(page.scoped()).toBe(true);
		expect(page.placeOptions()).toEqual(places);
		const [card, pine, plutus] = rows as [PaymentMethodRowView, PaymentMethodRowView, PaymentMethodRowView];
		expect([page.mayEdit(card), page.mayEdit(plutus)]).toEqual([false, true]);
		expect([page.mayAddInside(card), page.mayAddInside(pine), page.mayAddInside(plutus)]).toEqual([
			true,
			false,
			true,
		]);
		expect(page.feeRow(pine)).toBe(false);
		const owner = await loaded();
		expect(owner.page.mayAddInside(ROWS[2] as PaymentMethodRowView)).toBe(true);
		expect(owner.page.mayAddInside(ROWS[0] as PaymentMethodRowView)).toBe(false);
	});

	it('moves a used machine to another store from a day, and keeps the store’s default (K6, Q-d)', async () => {
		const plutus = {
			...ROWS[3],
			used: true,
			usedAt: { online: false, locationIds: ['loc_b'] },
			defaultAt: ['loc_b'],
			version: 5,
		} as PaymentMethodRowView;
		const fresh = at('fresh', ['Behala store'], { usedAt: { online: false, locationIds: ['loc_b'] } });
		const rows = [...ROWS.map((r) => (r.id === 'plutus' ? plutus : r)), fresh];
		const { page, gateway } = await loaded({ view: { rows } });
		page.edit(plutus);
		expect([page.form()?.isDefault, page.moving()]).toEqual([true, false]);
		page.pickStore('loc_x');
		expect(page.form()).toMatchObject({ locationIds: ['loc_x'], online: false });
		expect(page.moving()).toBe(true);
		page.patch({ movesOn: '2026-12-01' });
		await page.save();
		expect(gateway.edit).toHaveBeenLastCalledWith(
			'plutus',
			expect.objectContaining({ isDefault: true, movesOn: '2026-12-01', version: 5 }),
		);
		// A row inside a method always names its place; taking it away still counts as a move.
		page.edit(plutus);
		page.patch({ ownPlaces: false });
		expect(page.moving()).toBe(true);
		page.edit(plutus);
		page.pickStore('');
		expect(page.write(page.form() as never)).toMatchObject({ isDefault: false });
		await page.save();
		expect(gateway.edit).toHaveBeenCalledTimes(1);
		page.patch({ movesOn: '2026-12-11' });
		await page.save();
		expect(gateway.edit).toHaveBeenLastCalledWith('plutus', expect.objectContaining({ movesOn: '2026-12-11' }));
		// A row never used moves without asking the day.
		page.edit(fresh);
		page.pickStore('loc_x');
		expect(page.moving()).toBe(false);
		await page.save();
		expect(gateway.edit).toHaveBeenLastCalledWith(
			'fresh',
			expect.not.objectContaining({ movesOn: expect.anything() }),
		);
	});
});

describe('who sends a provider’s fee invoices (brief 26 revision 10, H9)', () => {
	it('offers it on card machine providers, couriers and gateways, and saves the supplier and the ledger', async () => {
		expect(setup().page.feeSuppliers()).toEqual([]);
		const { page, gateway } = await loaded();
		const by = (id: string) => ROWS.find((r) => r.id === id) as PaymentMethodRowView;
		expect([
			page.feeRow(by('pine')),
			page.feeRow(by('card')),
			page.feeRow(by('gateways')),
			page.feeRow(by('cash')),
		]).toEqual([true, false, true, false]);
		page.patchFees({ ledgerId: 'x' });
		await page.saveFees();
		expect(gateway.setFees).not.toHaveBeenCalled();
		page.edit(by('pine'));
		page.openFees({ ...by('pine'), feeInvoicesFrom: 'sup_pine', chargesLedgerId: null });
		expect(page.form()).toBeNull();
		expect(page.fees()).toMatchObject({ supplierId: 'sup_pine', ledgerId: '' });
		await vi.waitFor(() => expect(page.feeSuppliers()).toHaveLength(1));
		expect(page.feeSupplierState()).toBe('Maharashtra');
		await vi.waitFor(() => expect(page.expenseLedgers()).toHaveLength(1));
		page.patchFees({ ledgerId: 'led_mdr' });
		await page.saveFees();
		expect(gateway.setFees).toHaveBeenCalledWith('pine', {
			feeInvoicesFrom: 'sup_pine',
			chargesLedgerId: 'led_mdr',
			version: 3,
		});
		expect(page.fees()).toBeNull();
		page.openFees(by('gateways'));
		expect(page.feeSupplierState()).toBe('');
		await page.saveFees();
		expect(gateway.setFees).toHaveBeenLastCalledWith('gateways', {
			feeInvoicesFrom: null,
			chargesLedgerId: null,
			version: 0,
		});
	});

	it('lists every supplier, past the API’s 100 a page', async () => {
		const { page } = await loaded({ suppliers: 250 });
		page.openFees(ROWS.find((r) => r.id === 'pine') as PaymentMethodRowView);
		await vi.waitFor(() => expect(page.feeSuppliers()).toHaveLength(3));
		expect(page.feeSuppliers().map((s) => s.id)).toEqual(['sup_pine', 'sup_2', 'sup_3']);
	});
});
