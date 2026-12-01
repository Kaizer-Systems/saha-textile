import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
	NavigationCancel,
	NavigationCancellationCode,
	NavigationEnd,
	NavigationError,
	NavigationSkipped,
	NavigationSkippedCode,
	NavigationStart,
	Router,
	RoutesRecognized,
	type Event,
} from '@angular/router';

import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PageChangeCover } from './page-change-cover';

const setup = (platform = 'browser', navigated = false) => {
	const events = new Subject<Event>();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: Router, useValue: { events, navigated } },
			{ provide: PLATFORM_ID, useValue: platform },
		],
	});
	const watcher = TestBed.inject(PageChangeCover);
	const begin = vi.spyOn(watcher.cover, 'begin').mockImplementation(() => undefined);
	const end = vi.spyOn(watcher.cover, 'end').mockImplementation(() => undefined);
	return { watcher, events, begin, end };
};

const start = (id: number) => new NavigationStart(id, `/en/page-${id}`);
const done = (id: number) => new NavigationEnd(id, `/en/page-${id}`, `/en/page-${id}`);

describe('PageChangeCover (page-change brief rev 3, owner 2 Dec 2026)', () => {
	it('never covers the page the server drew, nor a redirect while it settles; covers every tap after it', () => {
		const { watcher, events, begin, end } = setup();
		watcher.watch();
		watcher.watch();
		events.next(start(1));
		events.next(new NavigationCancel(1, '/en/page-1', 'redirect', NavigationCancellationCode.Redirect));
		events.next(start(2));
		expect(begin).not.toHaveBeenCalled();
		events.next(new RoutesRecognized(2, '/en/page-2', '/en/page-2', {} as never));
		events.next(done(2));
		expect(end).toHaveBeenCalledTimes(2);
		events.next(start(3));
		expect(begin).toHaveBeenCalledOnce();
	});

	it('ends the cover however a page change ends', () => {
		const { watcher, events, begin, end } = setup('browser', true);
		watcher.watch();
		events.next(start(4));
		events.next(new NavigationError(4, '/en/page-4', new Error('chunk')));
		events.next(start(5));
		events.next(new NavigationSkipped(5, '/en/page-5', 'same', NavigationSkippedCode.IgnoredSameUrlNavigation));
		events.next(start(6));
		events.next(done(6));
		expect(begin).toHaveBeenCalledTimes(3);
		expect(end).toHaveBeenCalledTimes(3);
	});

	it('does nothing on the server', () => {
		const { watcher, events, begin } = setup('server', true);
		watcher.watch();
		events.next(start(7));
		expect(begin).not.toHaveBeenCalled();
	});
});
