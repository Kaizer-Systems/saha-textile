import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { LayoutAccept, LayoutCheck, LayoutMove, LayoutMoveTo, type MoveTarget } from './layout-dialogs';
import { ConsoleApi } from '../data/console-api';
import { Viewport } from '../kit/viewport';

import type { LayoutFile, LayoutFinding } from '@saha-textile/release-console-contracts';

interface Checked {
	pin: WritableSignal<string>;
	busy: () => boolean;
	error: () => string;
	send(run: (pin: string) => Promise<void>): Promise<void>;
}
interface Accept extends Checked {
	at: () => number;
	reason: WritableSignal<string>;
	ticked: WritableSignal<boolean>;
	title: () => string;
	tick: () => string;
	last: () => boolean;
	ready: () => boolean;
	accept(): Promise<void>;
}
interface Move extends Checked {
	part: () => string;
	targets: () => MoveTarget[];
	to: () => string;
	picked: WritableSignal<string | null>;
	when: WritableSignal<'now' | 'quiet'>;
	quietOk: () => boolean;
	quietWords: () => string;
	refusal: () => string | null;
	choosePart(part: string): void;
	sizeOf(part: string): string;
	move(): Promise<void>;
}

const warn = (wording: string, check = 'server-memory'): LayoutFinding =>
	({
		check,
		level: 'warn',
		wording,
		why: 'Containers may be stopped for running out of memory.',
		accepted: null,
	}) as LayoutFinding;
const LAYOUT = {
	version: 1,
	environment: 'production',
	servers: { 'db-2': { region: 'blr1', size: 's-1vcpu-1gb', parts: ['search'] } },
} as unknown as LayoutFile;

function mount<T>(type: new (...a: never[]) => T, inputs: Record<string, unknown>, phone = false) {
	TestBed.resetTestingModule();
	// The PIN boxes ask once whether a phone's passkey is there (devices brief 2 · C).
	TestBed.configureTestingModule({
		providers: [
			{ provide: ConsoleApi, useValue: { phonePasskey: vi.fn(async () => ({ available: false, name: null })) } },
		],
	});
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(type);
	for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
	fixture.detectChanges();
	const text = () => (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
	return { fixture, text };
}

afterEach(() => vi.restoreAllMocks());

describe('Run › Layout’s dialogs', () => {
	it('accepts each warning in writing, then saves with the device check (D4)', async () => {
		const save = vi.fn(async () => undefined);
		const two = [
			warn('db-2 has 1 GB; its parts used 1.1 GB at peak last week.'),
			warn('One copy of the API instead of two.', 'copies-one'),
		];
		const { fixture, text } = mount(LayoutAccept, { label: 'Production', warnings: two, layout: LAYOUT, save });
		const c = fixture.componentInstance as unknown as Accept;
		expect(c.title()).toBe('Save layout · Production · 2 warnings');
		expect(text()).toContain('I understand search may be stopped for memory, and I accept this.');
		expect(text()).toContain('Accept · next warning');
		expect(c.ready()).toBe(false);
		await c.accept();
		expect(c.at()).toBe(0);
		c.reason.set('Search on its own small server for two days.');
		c.ticked.set(true);
		await c.accept();
		fixture.detectChanges();
		expect([c.at(), c.reason(), c.ticked(), c.last()]).toEqual([1, '', false, true]);
		expect(text()).toContain('Accept and save · PIN');
		c.reason.set('One copy for a day.');
		c.ticked.set(true);
		expect(c.ready()).toBe(false);
		c.pin.set('135790');
		await c.accept();
		expect(save).toHaveBeenCalledWith(
			[
				{ finding: two[0], reason: 'Search on its own small server for two days.' },
				{ finding: two[1], reason: 'One copy for a day.' },
			],
			'135790',
		);
		// A refusal is shown under the PIN, which is emptied for another try.
		save.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		c.pin.set('000000');
		await c.accept();
		fixture.detectChanges();
		expect(c.error()).toBe('Wrong PIN or password.');
		expect(c.pin()).toBe('');
		expect(text()).toContain('Wrong PIN or password.');
		const one = mount(LayoutAccept, { label: 'Staging', warnings: [warn('x', 'copies-one')], layout: null, save });
		expect((one.fixture.componentInstance as unknown as Accept).title()).toBe('Save layout · Staging · 1 warning');
		// The reason field and the tick work from the page.
		const input = one.fixture.nativeElement.querySelector('#layout-accept-reason') as HTMLInputElement;
		input.value = 'Because.';
		input.dispatchEvent(new Event('input'));
		(one.fixture.nativeElement.querySelector('button[aria-pressed]') as HTMLButtonElement).click();
		const a = one.fixture.componentInstance as unknown as Accept;
		expect([a.reason(), a.ticked()]).toEqual(['Because.', true]);
		// A second send while one runs is ignored.
		const slow = mount(LayoutCheck, { title: 't', text: 'x', confirm: 'Go', run: vi.fn() });
		const k = slow.fixture.componentInstance as unknown as Checked;
		k.pin.set('135790');
		let release = () => {};
		const first = k.send(() => new Promise<void>((r) => (release = r)));
		const second = vi.fn(async () => undefined);
		await k.send(second);
		release();
		await first;
		expect(second).not.toHaveBeenCalled();
	});

	it('moves a data part: the part, the server with its checks, and when (D5, P2)', async () => {
		const run = vi.fn(async () => undefined);
		const targetsOf = (part: string): MoveTarget[] =>
			part === 'search'
				? [
						{ name: 'db-2', sub: '18 GB free · blr1 · meilisearch v1.16.0', off: null },
						{ name: 'app-1', sub: '9 GB free · blr1', off: null },
						{ name: 'tiny-1', sub: '1 GB free', off: 'no room for 1.5 × 1.1 GB' },
					]
				: part === 'redis'
					? [{ name: 'tiny-1', sub: '', off: 'no room' }]
					: [{ name: 'db-2', sub: '', off: null }];
		const refusalOf = (part: string, to: string) =>
			part === 'search' && to !== 'db-2'
				? `main's layout puts search on db-2: save the layout with search on ${to} and merge it first.`
				: part === 'mongo'
					? 'No live release records its layout yet: deploy this layout first, then move.'
					: null;
		const { fixture, text } = mount(LayoutMove, {
			server: 'db-1',
			environment: 'production',
			parts: ['mongo', 'redis', 'search'],
			first: 'search',
			targetsOf,
			refusalOf,
			sizes: { search: 1.1, redis: 0.057 },
			quiet: { label: 'Tue 03:00' },
			run,
		});
		const c = fixture.componentInstance as unknown as Move;
		expect(text()).toContain('Move a part · db-1');
		expect(text()).toContain('search.production.internal');
		expect(text()).toContain('checks pass');
		expect([c.part(), c.to(), c.refusal(), c.quietOk(), c.quietWords()]).toEqual([
			'search',
			'db-2',
			null,
			false,
			'Tue 03:00 · for Redis only',
		]);
		expect([c.sizeOf('search'), c.sizeOf('redis'), c.sizeOf('mongo')]).toEqual(['1.1 GB · ', '58 MB · ', '']);
		c.picked.set('app-1');
		expect(c.refusal()).toMatch(/^main's layout puts search on db-2/);
		await c.move();
		expect(run).not.toHaveBeenCalled();
		c.choosePart('redis');
		expect([c.to(), c.quietOk(), c.quietWords()]).toEqual(['', true, 'Tue 03:00 · from last week']);
		await c.move();
		c.choosePart('mongo');
		expect(c.refusal()).toMatch(/^No live release/);
		c.choosePart('search');
		c.when.set('quiet');
		c.pin.set('135790');
		await c.move();
		expect(run).toHaveBeenLastCalledWith('search', 'db-2', 'now', '135790');
		c.choosePart('redis');
		c.picked.set('db-9');
		c.when.set('quiet');
		await c.move();
		expect(run).toHaveBeenLastCalledWith('redis', 'db-9', 'quiet', '135790');
		// The page's own clicks: a part, a server (a greyed one is not taken), Now and Quietest hour.
		fixture.detectChanges();
		const picks = () =>
			[...(fixture.nativeElement as HTMLElement).querySelectorAll('button[aria-pressed]')] as HTMLButtonElement[];
		picks()
			.find((b) => b.textContent?.includes('search'))
			?.click();
		fixture.detectChanges();
		picks()
			.find((b) => b.textContent?.includes('tiny-1'))
			?.click();
		expect(c.picked()).toBeNull();
		picks()
			.find((b) => b.textContent?.includes('app-1'))
			?.click();
		expect(c.picked()).toBe('app-1');
		picks()
			.find((b) => b.textContent?.includes('Quietest hour'))
			?.click();
		picks()
			.find((b) => b.textContent?.includes('Now'))
			?.click();
		expect(c.when()).toBe('now');
		// The phone's sheet has no part field; with no figures there is no quiet hour.
		const phone = mount(
			LayoutMove,
			{
				phone: true,
				server: 'db-1',
				environment: 'production',
				parts: [],
				targetsOf: () => [],
				refusalOf: () => null,
				quiet: null,
				run,
			},
			true,
		);
		const p = phone.fixture.componentInstance as unknown as Move;
		expect(phone.text()).toContain('Move to…');
		expect([p.part(), p.to(), p.refusal(), p.quietWords()]).toEqual([
			'',
			'',
			null,
			'no traffic figures from last week yet',
		]);
		(phone.fixture.nativeElement.querySelectorAll('button[aria-pressed]')[1] as HTMLButtonElement).click();
		expect(p.when()).toBe('now');
	});

	it('asks for the device check before a change, and moves an app part on the phone', async () => {
		const run = vi.fn(async () => undefined);
		const { fixture, text } = mount(LayoutCheck, {
			title: 'Undo move · search',
			text: 'Starts the old copy.',
			confirm: 'Undo move',
			danger: true,
			run,
		});
		expect(text()).toContain('Undo move · PIN');
		const c = fixture.componentInstance as unknown as Checked;
		await c.send(run);
		expect(run).not.toHaveBeenCalled();
		c.pin.set('135790');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		await vi.waitFor(() => expect(run).toHaveBeenCalledWith('135790'));
		const closed = vi.fn();
		fixture.componentInstance.closed.subscribe(closed);
		(fixture.nativeElement.querySelector('button.btn:not([type=submit])') as HTMLButtonElement).click();
		expect(closed).toHaveBeenCalled();
		const to = mount(LayoutMoveTo, {
			part: 'admin',
			from: 'web-1',
			servers: [
				{ name: 'web-1', sub: 'blr1' },
				{ name: 'app-1', sub: 'blr1' },
			],
		});
		const moved = vi.fn();
		to.fixture.componentInstance.moved.subscribe(moved);
		const picks = [...to.fixture.nativeElement.querySelectorAll('button[aria-pressed]')] as HTMLButtonElement[];
		picks[0]?.click();
		picks[1]?.click();
		to.fixture.detectChanges();
		(to.fixture.nativeElement.querySelector('button.btn.p') as HTMLButtonElement).click();
		expect(moved).toHaveBeenCalledWith('app-1');
		expect(to.text()).toContain('Move admin to…');
	});
});
