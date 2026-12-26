import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';

import { indiaClock, type AgentSeen, type AgentsView, type Environment } from '@saha-textile/release-console-contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentLink, AgentRevoke } from './agent-link';
import { AgentsScreen, agentRow, agentRows, unlinkedRow } from './agents-screen';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null },
	{ name: 'staging', label: 'Staging', cloudId: 'do' },
	{ name: 'production', label: 'Production', cloudId: 'do' },
] as Environment[];
const at = '2026-12-06T13:52:07.000Z';
const frame = (containers: number) =>
	({ host: { cores: Array(16).fill(1) }, containers: Array(containers).fill({}) }) as unknown as AgentSeen['frame'];
const seen = (over: Partial<AgentSeen>): AgentSeen => ({
	environment: 'staging',
	server: 'mac-test',
	enrolledAt: '2026-12-05T06:47:13.698Z',
	lastAt: at,
	silent: false,
	frame: frame(11),
	...over,
});
const clock = (iso: string) => indiaClock(iso, true);

describe('Server agents’ rows (D5, P-d)', () => {
	it('says each agent’s state, last frame and key', () => {
		expect(agentRow(seen({}), 'Staging', 2000)).toEqual({
			key: 'staging/mac-test',
			server: 'mac-test',
			environment: 'staging',
			envLabel: 'Staging',
			state: 'live',
			pill: 'LIVE · 2 S',
			phonePill: 'LIVE',
			tone: 'tg',
			last: `${clock(at)} · 16 cores · 11 containers`,
			keyWords: 'linked 5 Dec · Infisical',
			phoneSub: `Staging · ${clock(at)} · 11 containers`,
		});
		expect(agentRow(seen({ frame: frame(1) }), 'Staging', 30_000)).toMatchObject({
			pill: 'LIVE · 30 S',
			phoneSub: `Staging · ${clock(at)} · 1 container`,
		});
		expect(agentRow(seen({ frame: null, lastAt: null }), 'Staging', 2000)).toMatchObject({
			state: 'waiting',
			pill: 'WAITING',
			phonePill: 'WAITING',
			tone: 'tc',
			last: '—',
			phoneSub: 'Staging · waiting for its first frame',
		});
		expect(agentRow(seen({ frame: null, silent: true }), 'Staging', 2000)).toMatchObject({
			state: 'silent',
			pill: 'SILENT',
			tone: 'tr',
			last: clock(at),
			phoneSub: `Staging · ${clock(at)}`,
		});
		expect(unlinkedRow(ENVS[2] as Environment)).toMatchObject({
			server: 'saha-textile-production',
			state: 'none',
			pill: 'NOT LINKED',
			phonePill: 'LINK ›',
			tone: 'tm',
			phoneSub: 'Production · no key yet',
		});
	});

	it('lists every agent, then each server environment still without one, in the environments’ order', () => {
		const view: AgentsView = {
			agents: [
				seen({ environment: 'elsewhere', server: 'x-1' }),
				seen({ server: 'web-1' }),
				seen({ server: 'app-1' }),
			],
			everyMs: 2000,
		};
		const rows = agentRows(view, ENVS);
		expect(rows.map((r) => [r.server, r.envLabel])).toEqual([
			['app-1', 'Staging'],
			['web-1', 'Staging'],
			['saha-textile-production', 'Production'],
			['x-1', 'elsewhere'],
			// The tools server is linked like any other once servers are in use (round 7 Dec, Q10 A).
			['saha-textile-tools', 'Tools'],
		]);
		expect(agentRows(undefined, ENVS).map((r) => r.server)).toEqual([
			'saha-textile-staging',
			'saha-textile-production',
			'saha-textile-tools',
		]);
		expect(agentRows({ agents: [seen({})], everyMs: 2000 }, []).map((r) => r.pill)).toEqual(['LIVE · 2 S']);
	});
});

let navigate = vi.fn(async () => true);
let api = { agents: vi.fn(async (): Promise<AgentsView> => ({ agents: [seen({})], everyMs: 2000 })) };

function draw(phone: boolean, envs = ENVS, env = 'local', project: { name: string } | null = { name: 'Saha Textile' }) {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	navigate = vi.fn(async () => true);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: ConsoleApi,
				useValue: {
					...api,
					consoleMode: async () => ({ mode: 'mac', helper: true }),
					helper: async () => ({ reachable: true }),
				},
			},
			{ provide: Router, useValue: { navigate } },
			{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => false } },
			{
				provide: ConsoleContext,
				useValue: {
					project: () => project,
					environments: () => envs,
					projectId: () => 'p1',
					repoId: () => 'r1',
					repo: () => null,
				},
			},
		],
	});
	TestBed.inject(ConsoleState).setEnvironment(env);
	const f = TestBed.createComponent(AgentsScreen);
	f.detectChanges();
	return f;
}
const el = (f: ComponentFixture<unknown>) => f.nativeElement as HTMLElement;
const texts = (f: ComponentFixture<unknown>, sel: string) =>
	[...el(f).querySelectorAll(sel)].map((x) => x.textContent?.replace(/\s+/g, ' ').trim());
async function settle(f: ComponentFixture<unknown>, check: () => void): Promise<void> {
	await vi.waitFor(
		() => {
			f.detectChanges();
			check();
		},
		{ timeout: 5000 },
	);
}
const fire = (f: ComponentFixture<unknown>, x: Element | null | undefined, e: Event) => {
	x?.dispatchEvent(e);
	f.detectChanges();
};
const click = (f: ComponentFixture<unknown>, x: Element | null | undefined) =>
	fire(f, x, new MouseEvent('click', { bubbles: true }));
const key = (f: ComponentFixture<unknown>, x: Element | null | undefined, k: string) =>
	fire(f, x, new KeyboardEvent('keydown', { key: k }));
const pointer = (f: ComponentFixture<unknown>, x: Element | null | undefined, type: string, clientX: number) => {
	const e = new MouseEvent(type, { bubbles: true, clientX });
	fire(f, x, e);
};
const dialog = <T>(f: ComponentFixture<unknown>, type: new (...a: never[]) => T) =>
	f.debugElement.query(By.directive(type))?.componentInstance as T | undefined;

afterEach(() => {
	vi.unstubAllGlobals();
	api = { agents: vi.fn(async (): Promise<AgentsView> => ({ agents: [seen({})], everyMs: 2000 })) };
});

describe('Run › Servers › Server agents (D5)', { timeout: 20_000 }, () => {
	it('draws a row a server with its actions, and how agents work', async () => {
		const f = draw(false);
		await settle(f, () =>
			expect(texts(f, '.xtbl tbody tr td:first-child')).toEqual([
				'mac-test',
				'saha-textile-production',
				'saha-textile-tools',
			]),
		);
		expect(texts(f, '.xtitle')).toEqual(['Server agents Saha Textile · one a server · they only send']);
		expect(texts(f, '.xtbl tbody .xpill')).toEqual(['LIVE · 2 S', 'NOT LINKED', 'NOT LINKED']);
		expect(texts(f, '.xrow.c3 .xh')).toEqual(['How it reaches the console', 'What it reads', 'States']);
		expect(api.agents).toHaveBeenCalledWith();
		// Re-key, Revoke and Link open their dialogs; each closes.
		const acts = () => [...el(f).querySelectorAll('.xtbl td [role="button"]')];
		click(f, acts()[0]);
		expect(dialog(f, AgentLink)?.server()).toBe('mac-test');
		expect(dialog(f, AgentLink)?.rekey()).toBe(true);
		dialog(f, AgentLink)?.closed.emit();
		f.detectChanges();
		key(f, acts()[1], 'Enter');
		expect(dialog(f, AgentRevoke)?.server()).toBe('mac-test');
		dialog(f, AgentRevoke)?.closed.emit();
		f.detectChanges();
		expect(dialog(f, AgentRevoke)).toBeUndefined();
		click(f, acts()[2]);
		expect([dialog(f, AgentLink)?.environment(), dialog(f, AgentLink)?.server()]).toEqual(['production', null]);
		dialog(f, AgentLink)?.closed.emit();
		f.detectChanges();
		key(f, acts()[0], 'Enter');
		dialog(f, AgentLink)?.closed.emit();
		click(f, acts()[1]);
		dialog(f, AgentRevoke)?.closed.emit();
		key(f, acts()[2], 'Enter');
		dialog(f, AgentLink)?.closed.emit();
		// + Link a server: the first server environment while this Mac's is on screen.
		click(f, el(f).querySelector('.xtop .xbtn.p'));
		expect(dialog(f, AgentLink)?.environment()).toBe('staging');
		dialog(f, AgentLink)?.closed.emit();
		f.detectChanges();
		key(f, el(f).querySelector('.xtop .xbtn.p'), 'Enter');
		expect(dialog(f, AgentLink)).toBeTruthy();
	});

	it('links on the environment on screen, and says when nothing runs on a server', async () => {
		const prod = draw(false, ENVS, 'production', null);
		click(prod, el(prod).querySelector('.xtop .xbtn.p'));
		expect(dialog(prod, AgentLink)?.environment()).toBe('production');
		expect(texts(prod, '.xtitle small')).toEqual(['one a server · they only send']);
		api.agents.mockResolvedValue({ agents: [], everyMs: 30_000 });
		const none = draw(false, [ENVS[0] as Environment]);
		await settle(none, () =>
			expect(texts(none, '.xtbl tbody td')).toEqual([
				'No server agent yet, and no environment runs on a server.',
			]),
		);
		expect(el(none).querySelector('.xtop .xbtn')).toBeNull();
	});
});

describe('Server agents on the phone (P-d)', { timeout: 20_000 }, () => {
	it('draws a card a server, swipes a linked one for Re-key and Revoke, and links or opens on a tap', async () => {
		api.agents.mockResolvedValue({
			agents: [
				seen({}),
				seen({ server: 'quiet', frame: null, silent: true }),
				seen({ server: 'new', frame: null, lastAt: null }),
			],
			everyMs: 2000,
		});
		const f = draw(true);
		await settle(f, () =>
			expect(texts(f, '.xcard .nm')).toEqual([
				'mac-test',
				'new',
				'quiet',
				'saha-textile-production',
				'saha-textile-tools',
			]),
		);
		expect(texts(f, '.xcard .xpill')).toEqual(['LIVE', 'WAITING', 'SILENT', 'LINK ›', 'LINK ›']);
		expect(
			[...el(f).querySelectorAll('.xcard > span:first-child')].map((d) => [...d.classList].sort().join(' ')),
		).toEqual(['xdot', 'm xdot', 'r xdot', 'a xdot', 'a xdot']);
		const rows = () => [...el(f).querySelectorAll('.xpb > div')] as HTMLElement[];
		const card = (i: number) => rows()[i]?.querySelector('.xcard');
		const open = (i: number) => rows()[i]?.style.gridTemplateColumns;
		// A release without a press, and a short drag, do nothing.
		pointer(f, rows()[0], 'pointerup', 10);
		pointer(f, rows()[0], 'pointerdown', 200);
		pointer(f, rows()[0], 'pointerup', 190);
		expect(open(0)).toBe('minmax(0, 1fr) 0 0');
		// Swipe left: its actions; the tap that ends the swipe opens nothing; a tap then hides them.
		pointer(f, rows()[0], 'pointerdown', 200);
		pointer(f, rows()[0], 'pointerup', 100);
		click(f, card(0));
		expect([open(0), navigate.mock.calls.length]).toEqual(['minmax(0, 1fr) 62px 70px', 0]);
		click(f, card(0));
		expect(open(0)).toBe('minmax(0, 1fr) 0 0');
		key(f, card(0), 'ArrowLeft');
		expect(open(0)).toBe('minmax(0, 1fr) 62px 70px');
		key(f, card(0), 'ArrowRight');
		expect(open(0)).toBe('minmax(0, 1fr) 0 0');
		pointer(f, rows()[0], 'pointerdown', 100);
		pointer(f, rows()[0], 'pointerup', 200);
		click(f, card(0));
		expect([open(0), navigate.mock.calls.length]).toEqual(['minmax(0, 1fr) 0 0', 0]);
		// A server without an agent has no actions to swipe to; a tap links it.
		key(f, card(3), 'ArrowLeft');
		expect(open(3)).toBe('minmax(0, 1fr) 0 0');
		click(f, card(3));
		expect([dialog(f, AgentLink)?.environment(), dialog(f, AgentLink)?.server()]).toEqual(['production', null]);
		dialog(f, AgentLink)?.closed.emit();
		f.detectChanges();
		// Re-key and Revoke from the swiped card.
		key(f, card(0), 'ArrowLeft');
		const [rekey, revoke] = [...(rows()[0]?.querySelectorAll(':scope > span[role="button"]') ?? [])];
		click(f, rekey);
		expect(dialog(f, AgentLink)?.rekey()).toBe(true);
		dialog(f, AgentLink)?.closed.emit();
		key(f, rekey, 'Enter');
		dialog(f, AgentLink)?.closed.emit();
		click(f, revoke);
		expect(dialog(f, AgentRevoke)?.server()).toBe('mac-test');
		dialog(f, AgentRevoke)?.closed.emit();
		key(f, revoke, 'Enter');
		dialog(f, AgentRevoke)?.closed.emit();
		// A tap opens a linked server's Fleet page on its environment; ‹ Fleet goes back.
		key(f, card(0), 'ArrowRight');
		key(f, card(0), 'Enter');
		expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'fleet'], {
			queryParams: { server: 'mac-test' },
		});
		expect(TestBed.inject(ConsoleState).environment()).toBe('staging');
		click(f, el(f).querySelector('.xback'));
		expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'fleet'], {});
		key(f, el(f).querySelector('.xback'), 'Enter');
		expect(navigate).toHaveBeenCalledTimes(3);
	});
});
