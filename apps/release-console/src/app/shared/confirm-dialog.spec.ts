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
});
