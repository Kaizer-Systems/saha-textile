import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { NgbModal, type NgbModalOptions, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DetailChangePopup } from './detail-change-popup';
import { DetailChanges } from './detail-changes';

import type { DetailQuestion } from './detail-question';
import type { DetailChange } from '@saha-textile/contracts';

/** A save whose name, number or address papers carry: asked only when the API says so, and saved with the answer. */
const refused = (code: string) =>
	new HttpErrorResponse({ status: 400, error: { issues: [{ path: 'change', code, message: code }] } });
const QUESTION: DetailQuestion = { subject: { kind: 'company', id: 'company' }, was: { name: 'A' }, is: { name: 'B' } };
const CHANGE = { kind: 'day', on: '2027-01-02' } as DetailChange;

let modals: { open: ReturnType<typeof vi.fn> };
let changes: DetailChanges;
const window = { start: vi.fn(), busy: vi.fn(() => false) };
const closesWith = (result: Promise<unknown>) =>
	modals.open.mockReturnValue({ componentInstance: window, result } as unknown as NgbModalRef);

beforeEach(() => {
	window.start.mockReset();
	modals = { open: vi.fn() };
	TestBed.configureTestingModule({ providers: [{ provide: NgbModal, useValue: modals }] });
	changes = TestBed.inject(DetailChanges);
});

describe('a save that papers may have to hear about', () => {
	it('asks nothing when the API takes it as it is', async () => {
		const save = vi.fn().mockResolvedValue('saved');
		expect(await changes.save(QUESTION, save)).toEqual({ saved: 'saved', change: null });
		expect(save.mock.calls).toEqual([[null]]);
		expect(modals.open).not.toHaveBeenCalled();
	});

	it('leaves any other refusal to the form', async () => {
		const error = refused('company_profile_changed');
		await expect(changes.save(QUESTION, vi.fn().mockRejectedValue(error))).rejects.toBe(error);
		expect(modals.open).not.toHaveBeenCalled();
	});

	it('opens the window when papers carry the old one, which stays while it saves, and gives back what was saved', async () => {
		closesWith(Promise.resolve({ saved: 'saved', change: CHANGE }));
		const save = vi.fn().mockRejectedValue(refused('detail_change_needed'));
		expect(await changes.save(QUESTION, save)).toEqual({ saved: 'saved', change: CHANGE });
		const [what, options] = modals.open.mock.calls[0] as [unknown, NgbModalOptions];
		expect([what, options.ariaLabelledBy]).toEqual([DetailChangePopup, 'chg_title']);
		expect(window.start).toHaveBeenCalledWith(QUESTION, save);
		expect(options.beforeDismiss?.()).toBe(true);
		window.busy.mockReturnValueOnce(true);
		expect(options.beforeDismiss?.()).toBe(false);
	});

	it('is not saved when the window is left', async () => {
		closesWith(Promise.reject('left'));
		expect(await changes.save(QUESTION, vi.fn().mockRejectedValue(refused('detail_change_needed')))).toBeNull();
	});

	it('takes the place of a form that is a pop-up itself, and gives it back when nothing was saved', async () => {
		const form = { update: vi.fn() };
		const save = () =>
			changes.save(
				QUESTION,
				vi.fn().mockRejectedValue(refused('detail_change_needed')),
				form as unknown as NgbModalRef,
			);
		closesWith(Promise.reject('left'));
		await save();
		expect(form.update.mock.calls).toEqual([
			[{ windowClass: 'd-none', backdropClass: 'd-none' }],
			[{ windowClass: '', backdropClass: '' }],
		]);

		// Refused for another reason while the window was open: the form stands again and says it.
		form.update.mockClear();
		const error = refused('payroll_employee_changed');
		closesWith(Promise.resolve({ error }));
		await expect(save()).rejects.toBe(error);
		expect(form.update.mock.calls).toEqual([
			[{ windowClass: 'd-none', backdropClass: 'd-none' }],
			[{ windowClass: '', backdropClass: '' }],
		]);

		form.update.mockClear();
		closesWith(Promise.resolve({ saved: 'saved', change: CHANGE }));
		await save();
		expect(form.update.mock.calls).toEqual([[{ windowClass: 'd-none', backdropClass: 'd-none' }]]);
	});
});
