import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetRestart, checkWord } from './fleet-restart';
import { ConsoleApi } from '../data/console-api';
import { ThisDevice } from '../devices/this-device';
import { Viewport } from '../kit/viewport';

const ID = 'd'.repeat(22);
const TICKET = {
	ticket: 't'.repeat(20),
	options: {
		challenge: 'AQ',
		rpId: 'localhost',
		timeout: 1,
		userVerification: 'required' as const,
		allowCredentials: [],
	},
};
const SIGNED = {
	id: 'AQ',
	rawId: new Uint8Array([1]).buffer,
	response: {
		clientDataJSON: new Uint8Array([123, 125]).buffer,
		authenticatorData: new Uint8Array([1]).buffer,
		signature: new Uint8Array([2]).buffer,
		userHandle: null,
	},
};

function draw(passkey: boolean, phone = true) {
	localStorage.clear();
	if (passkey)
		localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word: 'Face ID' }));
	Object.defineProperty(navigator, 'credentials', { value: { get: vi.fn(async () => SIGNED) }, configurable: true });
	const api = {
		checkOptions: vi.fn(async () => TICKET),
		passkeyCheck: vi.fn(async () => '482913'),
		restartContainer: vi.fn(async () => ({ ok: true })),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [provideTanStackQuery(new QueryClient()), { provide: ConsoleApi, useValue: api }],
	});
	TestBed.inject(Viewport).phone.set(phone);
	const f = TestBed.createComponent(FleetRestart);
	f.componentRef.setInput('name', 'worker');
	const closed = vi.fn();
	f.componentInstance.closed.subscribe(closed);
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	render();
	return { f, api, closed, el: f.nativeElement as HTMLElement, render };
}
const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

afterEach(() => localStorage.clear());

describe('restarting a container with Face ID (P10)', () => {
	it('is the approved sheet: what happens, Face ID, Cancel; the check restarts it at once', async () => {
		const { api, closed, el, render } = draw(true);
		const sheet = el.querySelector('form.xsheet') as HTMLElement;
		expect(sheet.style.zoom).toBe('1.41305');
		expect(sheet.querySelector('.xgrab')).not.toBeNull();
		expect(sheet.querySelector('b')?.textContent?.trim()).toBe('Restart worker on this Mac?');
		expect(sheet.querySelector('.xm.tm')?.textContent).toContain('Recorded in the audit trail.');
		expect(sheet.querySelector('.xauth')?.textContent).toContain('Face ID');
		expect(sheet.querySelector('span.xbtn')?.textContent?.trim()).toBe('Cancel');
		expect(sheet.querySelector('button')).toBeNull();
		(sheet.querySelector('.xauth') as HTMLElement).click();
		await vi.waitFor(() => expect(api.restartContainer).toHaveBeenCalledWith('worker', '482913'));
		render();
		await vi.waitFor(() => expect(closed).toHaveBeenCalled());
		expect(api.restartContainer).toHaveBeenCalledTimes(1);
	});

	it('takes six digits instead, the sixth restarting it, and closes on Cancel, Escape or outside', async () => {
		const { api, el, render } = draw(true);
		(el.querySelector('.t.c') as HTMLElement).click();
		render();
		const boxes = [...el.querySelectorAll<HTMLInputElement>('.pinbox input')];
		expect(boxes).toHaveLength(6);
		const first = boxes[0] as HTMLInputElement;
		first.value = '135790';
		first.dispatchEvent(new Event('input'));
		await vi.waitFor(() => expect(api.restartContainer).toHaveBeenCalledWith('worker', '135790'));
		// A second submit while it restarts, or with the digits spent, sends nothing more.
		(el.querySelector('form.xsheet') as HTMLFormElement).requestSubmit();
		expect(api.restartContainer).toHaveBeenCalledTimes(1);
		const cancel = draw(true);
		const button = cancel.el.querySelector('span.xbtn') as HTMLElement;
		button.click();
		button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		(cancel.el.querySelector('form.xsheet') as HTMLElement).click();
		expect(cancel.closed).toHaveBeenCalledTimes(2);
		(cancel.el.querySelector('.xov') as HTMLElement).click();
		escape();
		expect(cancel.closed).toHaveBeenCalledTimes(4);
	});

	it('says why a restart was refused, and asks again', async () => {
		const t = draw(true);
		t.api.restartContainer.mockRejectedValueOnce(new Error('Docker is not answering.'));
		(t.el.querySelector('.xauth') as HTMLElement).click();
		await vi.waitFor(() => expect(t.api.restartContainer).toHaveBeenCalled());
		t.render();
		await vi.waitFor(() => expect(t.el.querySelector('.err')?.textContent).toBe('Docker is not answering.'));
		expect(t.closed).not.toHaveBeenCalled();
	});

	it('keeps the PIN dialog on a device without a passkey and on a desktop, where the kit closes on Escape', async () => {
		const pin = draw(false);
		// The dialog names the machine, as the phone sheet does (review R3 #3).
		expect(pin.el.querySelector('.ch')?.textContent?.trim()).toBe('Restart worker on this Mac');
		expect(pin.el.querySelector('.btn.d')?.textContent?.trim()).toBe('Restart');
		escape();
		expect(pin.closed).toHaveBeenCalledTimes(1);
		const desk = draw(true, false);
		expect(desk.el.querySelector('.xauth')).not.toBeNull();
		(desk.el.querySelector('.xauth') as HTMLElement).click();
		await vi.waitFor(() => expect(desk.api.passkeyCheck).toHaveBeenCalled());
		desk.render();
		await vi.waitFor(() => expect(desk.api.restartContainer).toHaveBeenCalledWith('worker', '482913'));
	});

	it('names the server it runs on, and this device’s own check for the Restart buttons', () => {
		const t = draw(true);
		t.f.componentRef.setInput('server', 'app-1');
		t.render();
		expect(t.el.querySelector('form.xsheet b')?.textContent?.trim()).toBe('Restart worker on app-1?');
		expect(checkWord(TestBed.inject(ThisDevice))).toBe('Face ID');
		draw(false);
		expect(checkWord(TestBed.inject(ThisDevice))).toBe('PIN');
	});
});
