import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';

import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OpenedRecord, askAgain, nobodyHasIt, openedByQuery, unreadOf } from './opened-record';

const answered = (status: number) => new HttpErrorResponse({ status });

describe('the record a form was opened for', () => {
	it('is only said to be missing when the API says that nobody has it', () => {
		expect([answered(404), answered(403), answered(503), new Error('404')].map(nobodyHasIt)).toEqual([
			true,
			false,
			false,
			false,
		]);
	});

	it('is asked for three times more when its reading failed, and once when nobody has it', () => {
		expect([0, 2, 3].map((failures) => askAgain(failures, answered(503)))).toEqual([true, true, false]);
		expect(askAgain(0, answered(404))).toBe(false);
	});

	it('is waited for until it is read, and never by a form that adds a new one', () => {
		const opened = new OpenedRecord();
		expect([opened.waiting(), opened.missing(), opened.failed()]).toEqual([false, false, false]);
		const answer = new Subject<{ id: string }>();
		const load = vi.fn();
		opened.read(answer).subscribe(load);
		expect([opened.waiting(), opened.missing(), opened.failed()]).toEqual([true, false, false]);
		answer.next({ id: 'one' });
		expect([opened.waiting(), opened.missing()]).toEqual([false, false]);
		expect(load).toHaveBeenCalledWith({ id: 'one' });
	});

	it('that nobody has, or that is not in the list read, is missing; one that failed is neither', () => {
		const load = vi.fn();
		const states = [throwError(() => answered(404)), of(null), throwError(() => answered(503))].map((answer) => {
			const opened = new OpenedRecord();
			opened.read(answer).subscribe(load);
			return [opened.waiting(), opened.missing(), opened.failed()];
		});
		expect(states).toEqual([
			[true, true, false],
			[true, true, false],
			[true, false, true],
		]);
		expect(load).not.toHaveBeenCalled();
	});

	it('read by a query follows its data and its error', () => {
		const edits = signal(false);
		const data = signal<unknown>(undefined);
		const error = signal<unknown>(null);
		const opened = openedByQuery(edits, { data, error });
		const state = () => [opened.waiting(), opened.missing(), opened.failed()];
		expect(state()).toEqual([false, false, false]);
		edits.set(true);
		expect(state()).toEqual([true, false, false]);
		error.set(answered(503));
		expect(state()).toEqual([true, false, true]);
		error.set(answered(404));
		expect(state()).toEqual([true, true, false]);
		error.set(null);
		data.set(null);
		expect(state()).toEqual([true, true, false]);
		// A refresh in the background that fails says nothing about what is on the screen.
		data.set({ id: 'one' });
		error.set(answered(404));
		expect(state()).toEqual([false, false, false]);
	});
});

describe('the readings a part of a page is made of', () => {
	const reading = (failed: boolean) => ({ isLoadingError: () => failed, refetch: vi.fn() });

	it('are fine while none has failed', () => {
		expect(unreadOf(reading(false), reading(false))).toBeNull();
	});

	it('are each asked for once more when they failed, and only those', () => {
		const [good, first, second] = [reading(false), reading(true), reading(true)];
		unreadOf(first, good, second)?.refetch();
		expect([first, good, second].map((one) => one.refetch.mock.calls.length)).toEqual([1, 0, 1]);
	});
});
