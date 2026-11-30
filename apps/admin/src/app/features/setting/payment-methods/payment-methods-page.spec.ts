import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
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

function setup(options: { permissions?: string[]; fail?: unknown; open?: string } = {}) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const answer = () =>
		options.fail
			? throwError(() => options.fail)
			: of({ rows: ROWS.map((r) => ({ ...r, version: r.version + 1 })) });
	const gateway = {
		view: vi.fn(() => of({ rows: ROWS })),
		add: vi.fn(answer),
		edit: vi.fn(answer),
		setBank: vi.fn(answer),
		clearBank: vi.fn(answer),
		remove: vi.fn(answer),
	};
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
			{ provide: PaymentMethodsGateway, useValue: gateway },
			{
				provide: BanksGateway,
				useValue: {
					list: () =>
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
	return { fixture, page: fixture.componentInstance, gateway, notifier };
}

async function loaded(options: Parameters<typeof setup>[0] = {}) {
	const made = setup(options);
	made.fixture.detectChanges();
	await vi.waitFor(() => expect(made.page.rows()).toHaveLength(ROWS.length));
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
		expect(early.page.usedAt(ROWS[2] as PaymentMethodRowView)).toBe('pm_online_orders');
		expect(early.page.usedAt(ROWS[3] as PaymentMethodRowView)).toBe('pm_everywhere');
		const { page } = await loaded();
		const by = (id: string) => ROWS.find((r) => r.id === id) as PaymentMethodRowView;
		expect(page.usedAt(by('plutus'))).toBe('Behala store');
		expect(page.usedAt({ ...by('plutus'), online: true })).toBe('Behala store, pm_online_orders');
		expect(page.usedAt(by('pine'))).toBe('pm_online_orders');
		expect(page.usedAt(by('card'))).toBe('pm_everywhere');
		expect(page.usedAt({ ...by('card'), online: false })).toBe('pm_everywhere');
		// Inside a method set nowhere: everywhere, not "online orders"; set to neither: everywhere too.
		expect(page.usedAt({ ...by('pine'), usedAt: null })).toBe('pm_everywhere');
		expect(page.usedAt({ ...by('pine'), usedAt: { online: false, locationIds: [] }, online: false })).toBe(
			'pm_everywhere',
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
		expect(page.chargeOf('creditCard')).toEqual({ percent: 1.8, flatINR: 0, gstPercent: 18 });
		expect(page.chargeOf('upi')).toEqual({ percent: 0, flatINR: 0, gstPercent: 18 });
		page.patch({ ownCharges: true, bankId: 'bank_hdfc', provider: ' Sodexo ', merchantId: '', terminalId: '' });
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
				charges: { creditCard: { percent: 1.8, flatINR: 0, gstPercent: 18 } },
				firstBank: expect.objectContaining({ bankAccountId: 'bank_hdfc' }),
			}),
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
				usedAt: null,
				charges: null,
				firstBank: null,
				upiId: null,
			}),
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
		// Choosing its own bank starts from today, so the day is never sent empty.
		page.chooseOwnBank();
		expect(page.newBank()).toEqual({ bankId: '', from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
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
