import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { ConfirmDialog, ConfirmHost } from './confirm-dialog';

describe('the in-console confirm dialog', () => {
	it('answers yes or no, and a new question answers an open one with no', async () => {
		const dialog = new ConfirmDialog();
		const first = dialog.ask({ title: 'Unlink?', body: 'It stays in Infisical.', confirm: 'Unlink', danger: true });
		expect(dialog.open()?.title).toBe('Unlink?');
		const second = dialog.ask({ title: 'Remove?', body: 'Keys stay.', confirm: 'Remove' });
		expect(await first).toBe(false);
		dialog.reply(true);
		expect(await second).toBe(true);
		expect(dialog.open()).toBeNull();
	});

	it('draws the question as the kit dialog: its words, Cancel, and the red or gradient button', async () => {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(ConfirmHost);
		const dialog = TestBed.inject(ConfirmDialog);
		const el = fixture.nativeElement as HTMLElement;
		fixture.detectChanges();
		expect(el.querySelector('[role=dialog]')).toBeNull();
		const danger = dialog.ask({
			title: 'Unlink?',
			body: 'It stays in Infisical.',
			confirm: 'Unlink',
			danger: true,
		});
		fixture.detectChanges();
		expect(el.querySelector('[role=dialog]')?.getAttribute('aria-label')).toBe('Unlink?');
		expect(el.textContent).toContain('It stays in Infisical.');
		const buttons = () => [...el.querySelectorAll('button')];
		expect(buttons().map((b) => [b.textContent?.trim(), b.className])).toEqual([
			['Cancel', 'btn'],
			['Unlink', 'btn d'],
		]);
		buttons()[0]?.click();
		expect(await danger).toBe(false);
		const plain = dialog.ask({ title: 'Add?', body: 'It joins the project.', confirm: 'Add' });
		fixture.detectChanges();
		expect(buttons()[1]?.className).toBe('btn p');
		(el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		expect(await plain).toBe(true);
		fixture.detectChanges();
		expect(el.querySelector('[role=dialog]')).toBeNull();
	});

	it('asks the device check in the same dialog: its PIN boxes, the button only with six digits (owner msg 66)', async () => {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(ConfirmHost);
		const dialog = TestBed.inject(ConfirmDialog);
		const el = fixture.nativeElement as HTMLElement;
		const host = fixture.componentInstance as unknown as { pin: { set(v: string): void; (): string } };
		const asked = dialog.askCheck({ title: 'Link DO read', body: 'Acme uses it.', confirm: 'Link' });
		fixture.detectChanges();
		expect(el.querySelector('rc-pin-boxes')).not.toBeNull();
		const send = () => el.querySelector('button[type=submit]') as HTMLButtonElement;
		expect(send().disabled).toBe(true);
		(el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		expect(dialog.open()).not.toBeNull();
		host.pin.set('135790');
		fixture.detectChanges();
		expect(send().disabled).toBe(false);
		send().click();
		expect(await asked).toBe('135790');
		// A new question starts with empty boxes; closing it answers nothing.
		const again = dialog.askCheck({ title: 'Unlink?', body: '', confirm: 'Unlink', danger: true });
		fixture.detectChanges();
		expect(host.pin()).toBe('');
		(el.querySelector('button.btn:not([type=submit])') as HTMLButtonElement).click();
		expect(await again).toBeNull();
		// A plain question has no boxes, and a new one answers an open check with nothing.
		const open = dialog.askCheck({ title: 'x', body: '', confirm: 'Go' });
		const plain = dialog.ask({ title: 'Add?', body: '', confirm: 'Add' });
		expect(await open).toBeNull();
		fixture.detectChanges();
		expect(el.querySelector('rc-pin-boxes')).toBeNull();
		dialog.reply(true);
		expect(await plain).toBe(true);
	});
});
