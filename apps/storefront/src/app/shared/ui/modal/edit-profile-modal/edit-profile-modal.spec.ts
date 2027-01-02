import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { ModalDismissReasons, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { AccountStore } from '@core/state/account.store';
import { ContactChangeService } from '@data-access/services/contact-change.service';
import { noAnswer } from '@shared/util/lost-calls.testing';

import { EditProfileModal } from './edit-profile-modal';

import type { CountryListResponse, ListedCountry } from '@saha-textile/contracts';

/** The server's one list: three countries we offer and two we don't. */
const listed = (code: string, name: string, callingCode: string): ListedCountry => ({
	code,
	name,
	callingCode,
	phoneCode: callingCode,
	mobileLengths: [],
	subdivisionLabel: 'state',
	postalCodeLabel: 'postal',
	postalCodeRequired: false,
	postalCodePattern: null,
	hasSubdivisions: false,
});
const LISTS: CountryListResponse = {
	version: 'v1',
	countries: [listed('IN', 'India', '91'), listed('SG', 'Singapore', '65'), listed('US', 'United States', '1')],
	notOffered: [listed('CW', 'Curaçao', '599'), listed('SM', 'San Marino', '378')],
};
const lists = signal<CountryListResponse>(LISTS);
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));

const held = { field: 'email', resendAvailableAt: null };
const refused = () => throwError(() => ({ error: { code: 'WRONG_PASSWORD' } }));

const render = (platform = 'browser', result: Promise<unknown> = Promise.resolve('closed')) => {
	const open = vi.fn(() => ({ result }));
	const dismissAll = vi.fn();
	const account = {
		user: signal<unknown>({ name: 'Asha', email: 'a@b.co', phone: '9000000000', country_code: 91 }),
		adoptUser: vi.fn(),
		updateProfile: vi.fn(async () => true),
	};
	const contact = {
		pending: vi.fn(() => of<unknown>(null)),
		cancel: vi.fn(() => of<unknown>(undefined)),
		startEmailChange: vi.fn(() => of<unknown>(held)),
		startPhoneChange: vi.fn(() => of<unknown>({ ...held, field: 'phone' })),
		resend: vi.fn(() => of<unknown>(held)),
		confirm: vi.fn(() => of<unknown>({ email: 'new@b.co', phone: '9111111111' })),
	};
	const gateway = {
		loginMethods: vi.fn(() => of<unknown>({ stepUpMethod: 'password' })),
		requestStepUp: vi.fn(() => of<unknown>(undefined)),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbModal, useValue: { open, dismissAll } },
			{ provide: AccountStore, useValue: account },
			{ provide: ContactChangeService, useValue: contact },
			{ provide: StorefrontAuthGateway, useValue: gateway },
			{ provide: PLATFORM_ID, useValue: platform },
			{ provide: TranslocoService, useValue: { getActiveLang: () => 'en' } },
		],
	});
	TestBed.overrideComponent(EditProfileModal, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(EditProfileModal);
	fixture.detectChanges();
	return { fixture, modal: fixture.componentInstance, open, dismissAll, account, contact, gateway };
};
const settle = async () => {
	for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

afterEach(() => {
	vi.useRealTimers();
	lists.set(LISTS);
});

describe('EditProfileModal form', () => {
	it('rebuilds from the account, and settles the flicker flag', () => {
		vi.useFakeTimers();
		const { modal } = render();
		TestBed.tick();
		expect(modal.form.value).toMatchObject({ name: 'Asha', email: 'a@b.co' });
		expect(modal.flicker).toBe(true);
		vi.advanceTimersByTime(200);
		expect(modal.flicker).toBe(false);
	});

	it('copes with no account yet', () => {
		const { modal, account } = render();
		account.user.set(null);
		TestBed.tick();
		expect(modal.form.value.name).toBeNull();
	});
});

describe('EditProfileModal.openModal', () => {
	it('opens nothing on the server', () => {
		const { modal, open } = render('server');
		TestBed.tick();
		modal.openModal();
		expect(modal.isBrowser).toBe(false);
		expect(open).not.toHaveBeenCalled();
	});

	it('opens at once, then reads the proof method and any change in flight', async () => {
		const { modal, open, contact, gateway } = render();
		TestBed.tick();
		gateway.loginMethods.mockReturnValue(of({ stepUpMethod: 'otp' }));
		contact.pending.mockReturnValue(of(held));
		modal.openModal();
		expect(open).toHaveBeenCalledOnce();
		await settle();
		expect(modal.stepUpByCode()).toBe(true);
		expect(modal.awaitingCode()).toBe(true);
		expect(modal.changingField()).toBe('email');
	});

	it('starts clean when nothing is in flight', async () => {
		const { modal } = render();
		TestBed.tick();
		modal.openModal();
		await settle();
		expect(modal.changingField()).toBeNull();
		expect(modal.awaitingCode()).toBe(false);
	});

	it('still opens when the reads fail', async () => {
		const { modal, open, gateway } = render();
		TestBed.tick();
		gateway.loginMethods.mockReturnValue(refused());
		modal.openModal();
		await settle();
		expect(open).toHaveBeenCalledOnce();
		expect(modal.stepUpMethod()).toBe('password');
		// The notice says why; only a missing answer is left to the pop-up's own alert.
		expect(modal.refusal()).toBeNull();
	});

	it('says in its own alert that the reads got no answer', async () => {
		const { modal, contact } = render();
		TestBed.tick();
		contact.pending.mockReturnValue(throwError(() => noAnswer()));
		modal.openModal();
		await settle();
		expect(modal.refusal()).toBe('no_answer_again');
	});

	it.each([
		[ModalDismissReasons.ESC, 'Dismissed by pressing ESC'],
		[ModalDismissReasons.BACKDROP_CLICK, 'Dismissed by clicking on a backdrop'],
		['cross', 'Dismissed with: cross'],
	])('records how it was dismissed (%s)', async (reason, text) => {
		const { modal } = render('browser', Promise.reject(reason));
		TestBed.tick();
		modal.openModal();
		await settle();
		expect(modal.closeResult).toBe(text);
	});
});

describe('EditProfileModal phone codes (Countries we don’t offer)', () => {
	const codes = (modal: EditProfileModal) => modal.codes().map((option) => option.value);
	const opened = (phone: string, countryCode: unknown) => {
		const parts = render();
		parts.account.user.set({ name: 'Asha', email: 'a@b.co', phone, country_code: countryCode });
		TestBed.tick();
		parts.modal.openModal();
		return parts;
	};

	it('lists the codes of the countries we offer', () => {
		const { modal } = opened('9000000000', 91);
		expect(codes(modal)).toEqual(['91', '65', '1']);
		expect(modal.form.value).toMatchObject({ country_code: '91', phone: '9000000000' });
	});

	it('shows an account its own code, also of a country put on the list later', () => {
		const { modal } = opened('66661212', 378);
		expect(codes(modal)).toEqual(['378', '91', '65', '1']);
		expect(modal.form.value).toMatchObject({ country_code: '378', phone: '66661212' });
	});

	it('leaves the boxes as they are for an account without a number', () => {
		const { modal } = opened('', '');
		expect(codes(modal)).toEqual(['91', '65', '1']);
		const none = opened(null as never, null).modal;
		expect(none.form.value.phone).toBeNull();
	});

	it('names the country when the new number is refused', async () => {
		const { modal, contact } = opened('9000000000', 91);
		const issue = { code: 'country_not_offered', params: { country: 'San Marino', countryCode: 'SM' } };
		contact.startPhoneChange.mockReturnValue(throwError(() => ({ error: { error: { issues: [issue] } } })));
		modal.beginChange('phone');
		modal.form.patchValue({ country_code: '378', phone: '66661212' });
		await modal.startChange();
		expect(modal.refusal()).toBe('country_not_offered');
		expect(modal.refusalWords()).toEqual({ country: 'San Marino' });
	});
});

describe('EditProfileModal contact change', () => {
	const ready = () => {
		const parts = render();
		TestBed.tick();
		return parts;
	};

	it('opens the proof step without sending anything', () => {
		const { modal, contact } = ready();
		modal.refusal.set('x');
		modal.beginChange('phone');
		expect(modal.changingField()).toBe('phone');
		expect(modal.refusal()).toBeNull();
		expect(contact.startPhoneChange).not.toHaveBeenCalled();
	});

	it('does nothing to start with no field chosen', async () => {
		const { modal, contact } = ready();
		await modal.startChange();
		expect(contact.startEmailChange).not.toHaveBeenCalled();
	});

	it('proves with the password for an email change', async () => {
		const { modal, contact } = ready();
		modal.beginChange('email');
		modal.form.patchValue({ email: ' new@b.co ', currentPassword: 'pw' });
		await modal.startChange();
		expect(contact.startEmailChange).toHaveBeenCalledWith('new@b.co', { password: 'pw' });
		expect(modal.awaitingCode()).toBe(true);
		expect(modal.notice()).toBe('contact_change_code_sent');
		expect(modal.form.value.currentPassword).toBe('');
	});

	it('proves with a code for a phone change on an account with no password', async () => {
		const { modal, contact } = ready();
		modal.stepUpMethod.set('otp');
		modal.beginChange('phone');
		modal.form.patchValue({ phone: '9111111111', stepUpCode: '123456' });
		await modal.startChange();
		// With the code picked beside it: without it the server read a number from abroad as Indian.
		expect(contact.startPhoneChange).toHaveBeenCalledWith('+919111111111', { otpCode: '123456' });
		modal.form.patchValue({ country_code: '65', phone: ' 81234567 ' });
		await modal.startChange();
		expect(contact.startPhoneChange).toHaveBeenLastCalledWith('+6581234567', { otpCode: '' });
		// Typed or pasted as people write it, with its own code or the 0 of home; what is no number is the server's to refuse.
		for (const [phone, sent] of [
			['+91 91111-11111', '+919111111111'],
			['983', '+65983'],
		] as const) {
			modal.form.patchValue({ country_code: '65', phone });
			expect(modal.form.controls['phone'].errors).toBeNull();
			await modal.startChange();
			expect(contact.startPhoneChange).toHaveBeenLastCalledWith(sent, { otpCode: '' });
		}
		modal.form.patchValue({ country_code: null, phone: '9111111111' });
		await modal.startChange();
		expect(contact.startPhoneChange).toHaveBeenLastCalledWith('+919111111111', { otpCode: '' });
		modal.form.patchValue({ phone: null });
		await modal.startChange();
		expect(contact.startPhoneChange).toHaveBeenLastCalledWith('', { otpCode: '' });
	});

	it('sends empty text for missing proof and values', async () => {
		const { modal, contact } = ready();
		modal.beginChange('email');
		modal.form.patchValue({ email: null, currentPassword: null });
		await modal.startChange();
		expect(contact.startEmailChange).toHaveBeenCalledWith('', { password: '' });
		modal.stepUpMethod.set('otp');
		modal.form.patchValue({ stepUpCode: null });
		await modal.startChange();
		expect(contact.startEmailChange).toHaveBeenLastCalledWith('', { otpCode: '' });
	});

	it('shows a refusal, and is ready again afterwards', async () => {
		const { modal, contact } = ready();
		contact.startEmailChange.mockReturnValue(refused());
		modal.beginChange('email');
		await modal.startChange();
		expect(modal.refusal()).toBe('WRONG_PASSWORD');
		expect(modal.busy()).toBe(false);
	});

	it('ignores a second request while one is running', async () => {
		const { modal, contact } = ready();
		modal.busy.set(true);
		await modal.resendCode();
		expect(contact.resend).not.toHaveBeenCalled();
	});

	it('sends a step-up code and resends the change code', async () => {
		const { modal, gateway, contact } = ready();
		await modal.sendStepUpCode('sms');
		expect(gateway.requestStepUp).toHaveBeenCalledWith('sms');
		expect(modal.notice()).toBe('step_up_code_sent');
		await modal.resendCode();
		expect(contact.resend).toHaveBeenCalledOnce();
		expect(modal.notice()).toBe('contact_change_code_sent');
	});

	it('moves the value only when the code is spent', async () => {
		const { modal, contact, account } = ready();
		modal.pendingChange.set(held as never);
		modal.changingField.set('email');
		modal.form.patchValue({ confirmationCode: '123456' });
		await modal.confirmChange();
		expect(contact.confirm).toHaveBeenCalledWith('123456');
		expect(account.adoptUser).toHaveBeenCalledOnce();
		expect(modal.form.value).toMatchObject({ email: 'new@b.co', confirmationCode: '' });
		expect(modal.changingField()).toBeNull();
		expect(modal.notice()).toBe('contact_change_done');
		modal.form.patchValue({ confirmationCode: null });
		await modal.confirmChange();
		expect(contact.confirm).toHaveBeenLastCalledWith('');
	});

	it('cancels a held change on the server, even when that call fails', async () => {
		const { modal, contact } = ready();
		modal.pendingChange.set(held as never);
		modal.changingField.set('email');
		contact.cancel.mockReturnValue(refused());
		await modal.cancelChange();
		expect(contact.cancel).toHaveBeenCalledOnce();
		expect(modal.pendingChange()).toBeNull();
		expect(modal.changingField()).toBeNull();
	});

	it('cancels locally when nothing is held', async () => {
		const { modal, contact } = ready();
		modal.beginChange('email');
		await modal.cancelChange();
		expect(contact.cancel).not.toHaveBeenCalled();
	});
});

describe('EditProfileModal name', () => {
	it('refuses an empty name', async () => {
		const { modal, account } = render();
		TestBed.tick();
		modal.form.patchValue({ name: '' });
		await modal.submit();
		expect(account.updateProfile).not.toHaveBeenCalled();
	});

	it('closes after saving, and stays open on failure', async () => {
		const { modal, account, dismissAll } = render();
		TestBed.tick();
		account.updateProfile.mockResolvedValueOnce(false);
		await modal.submit();
		expect(dismissAll).not.toHaveBeenCalled();
		await modal.submit();
		expect(account.updateProfile).toHaveBeenLastCalledWith('Asha');
		expect(dismissAll).toHaveBeenCalledOnce();
	});
});

describe('EditProfileModal leaving', () => {
	it('closes an open dialog, and leaves others alone', () => {
		const { fixture, dismissAll } = render();
		TestBed.tick();
		fixture.destroy();
		expect(dismissAll).not.toHaveBeenCalled();
		const open = render();
		TestBed.tick();
		open.modal.modalOpen = true;
		open.fixture.destroy();
		expect(open.dismissAll).toHaveBeenCalledOnce();
	});
});
