import { HttpErrorResponse } from '@angular/common/http';
import { type Signal, computed, signal } from '@angular/core';

import { EMPTY, type Observable, Subject, filter, retry, tap } from 'rxjs';

/** Whether the API answered that nobody has what was asked for. Any other failure says nothing about the record. */
export const nobodyHasIt = (error: unknown): boolean => error instanceof HttpErrorResponse && error.status === 404;

/** A query's `retry` for one record: a failed reading is asked for three times more, one that nobody has is not. */
export const askAgain = (failures: number, error: unknown): boolean => failures < 3 && !nobodyHasIt(error);

/** A reading as the pages' queries have it. */
interface Reading {
	isLoadingError: () => boolean;
	refetch: () => unknown;
}

/**
 * Of the readings one part of a page is made of, those that failed: null when none did, else Try again's own reading,
 * which asks for each of them once more.
 */
export function unreadOf(...readings: readonly Reading[]): { refetch: () => void } | null {
	const failed = readings.filter((reading) => reading.isLoadingError());
	return failed.length ? { refetch: () => failed.forEach((reading) => void reading.refetch()) } : null;
}

/**
 * The record a form was opened for by the id in its address. An empty form that could be saved would write over that
 * record, or add a second one: so nothing is saved until the record is read, also when its reading failed.
 */
export interface Opened {
	/** On its way, unreadable or gone: Save is off. A form without an id in its address never waits. */
	readonly waiting: Signal<boolean>;
	/** Nobody has it: the page says so in place of the form (`app-record-missing`). */
	readonly missing: Signal<boolean>;
	/** It couldn't be read: the page says so in place of the form, with Try again (`app-read-failed`). */
	readonly failed: Signal<boolean>;
}

/** The record of a form that reads it itself: `opened.read(answer).subscribe(...)`, and Try again is `opened.again()`. */
export class OpenedRecord implements Opened {
	private readonly state = signal<'new' | 'reading' | 'read' | 'failed' | 'missing'>('new');
	readonly waiting = computed(() => this.state() !== 'new' && this.state() !== 'read');
	readonly missing = computed(() => this.state() === 'missing');
	readonly failed = computed(() => this.state() === 'failed');
	private asked = new Subject<void>();

	/** Try again: the reading that failed is asked for once more. */
	again(): void {
		this.asked.next();
	}

	/**
	 * The record once it is there. An answer of nothing (the id is not in the list that was read) is a missing record.
	 * A failed reading gives no record until Try again: the notice of the failed call has said why. One of a record that
	 * nobody has ends without it. A new reading takes the place of one that failed before it.
	 */
	read<T>(answer: Observable<T | null | undefined>): Observable<T> {
		const asked = (this.asked = new Subject<void>());
		return answer.pipe(
			tap({
				subscribe: () => this.state.set('reading'),
				next: (record) => this.state.set(record ? 'read' : 'missing'),
			}),
			filter((record): record is T & NonNullable<unknown> => !!record),
			retry({
				delay: (error: unknown) => {
					const gone = nobodyHasIt(error);
					this.state.set(gone ? 'missing' : 'failed');
					return gone ? EMPTY : asked;
				},
			}),
		);
	}
}

/** The record of a form that reads it by a query; `edits` is false while the form adds a new one. */
export function openedByQuery(edits: () => boolean, query: { data: () => unknown; error: () => unknown }): Opened {
	const waiting = computed(() => edits() && !query.data());
	const missing = computed(() => waiting() && (query.data() === null || nobodyHasIt(query.error())));
	return { waiting, missing, failed: computed(() => waiting() && !missing() && !!query.error()) };
}
