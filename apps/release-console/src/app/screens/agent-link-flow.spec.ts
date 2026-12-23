import type { Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentLink, AgentRevoke, defaultServer, infisicalReason, keyPath } from './agent-link';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PinBoxes } from '../shared/pin-boxes';

import type { ConsoleMode, Repository } from '@saha-textile/release-console-contracts';

const MODE: ConsoleMode = {
	mode: 'mac',
	helper: true,
	infisical: false,
	infisicalWrites: false,
	access: false,
	fleetFromServer: false,
};
const REPO = {
	id: 'r1',
	name: 'saha-textile',
	environments: [
		{ name: 'local', label: 'Local', cloudId: null, secretsId: null, secretsPath: '' },
		{
			name: 'production',
			label: 'Production',
			cloudId: 'do',
			secretsId: 'inf',
			secretsPath: 'saha-textile/prod/api',
		},
	],
	secrets: [{ id: 'inf', vendor: 'infisical', address: '', keyIds: [] }],
} as unknown as Repository;
const frame = (cores: number, containers: number) => ({
	host: { cores: Array(cores).fill(5) },
	containers: Array(containers).fill({}),
});

function apiOf() {
	return {
		consoleMode: vi.fn(async () => MODE),
		helper: vi.fn(async () => ({ reachable: true, root: '/', message: '', devServers: null })),
		agents: vi.fn(async () => ({ agents: [] as unknown[], everyMs: 30_000 })),
		linkAgent: vi.fn(async (body: { environment: string; server: string; keyTo: string }) => ({
			environment: body.environment,
			server: body.server,
			publicKey: 'pk',
			privateKey: body.keyTo === 'show' ? 'PRIVATE-KEY' : null,
			savedIn: body.keyTo === 'show' ? null : keyPath(body.server),
		})),
		revokeAgent: vi.fn(async () => ({ revoked: true })),
	};
}
let api = apiOf();
let navigate = vi.fn(async () => true);
let queries = new QueryClient();

function draw<T>(
	type: Type<T>,
	inputs: Record<string, unknown>,
	{ phone = false, repo = REPO as Repository | null } = {},
): ComponentFixture<T> {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	navigate = vi.fn(async () => true);
	queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(queries),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate } },
			{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => false } },
			{
				provide: ConsoleContext,
				useValue: {
					environments: () => REPO.environments,
					projectId: () => 'p1',
					repoId: () => 'r1',
					repo: () => repo,
				},
			},
		],
	});
	const f = TestBed.createComponent(type);
	for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
	f.detectChanges();
	return f;
}
const el = (f: ComponentFixture<unknown>) => f.nativeElement as HTMLElement;
const said = (f: ComponentFixture<unknown>) => el(f).textContent?.replace(/\s+/g, ' ') ?? '';
async function settle(f: ComponentFixture<unknown>, check: () => void): Promise<void> {
	await vi.waitFor(
		() => {
			f.detectChanges();
			check();
		},
		{ timeout: 5000 },
	);
}
const click = (f: ComponentFixture<unknown>, x: Element | null | undefined) => {
	x?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	f.detectChanges();
};
const button = (f: ComponentFixture<unknown>, words: string) =>
	[...el(f).querySelectorAll('button')].find((b) => b.textContent?.includes(words)) as HTMLButtonElement;
const pin = (f: ComponentFixture<unknown>, value: string) => {
	(f.componentInstance as unknown as { pin: { set(v: string): void } }).pin.set(value);
	f.detectChanges();
};
const submit = (f: ComponentFixture<unknown>) => {
	el(f).querySelector('form')?.dispatchEvent(new Event('submit'));
	f.detectChanges();
};
const typeServer = (f: ComponentFixture<unknown>, value: string) => {
	const input = el(f).querySelector('input[aria-label="Server"]') as HTMLInputElement;
	input.value = value;
	input.dispatchEvent(new Event('input'));
	f.detectChanges();
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	api = apiOf();
});

describe('where an agent’s key goes (E1 A)', () => {
	it('names the server after its environment and its key’s place in Infisical', () => {
		expect(defaultServer('production')).toBe('saha-textile-production');
		expect(keyPath('web-1')).toBe('/servers/web-1/AGENT_KEY');
	});

	it('says why the key cannot go into Infisical from here', () => {
		const infisical = { kind: 'infisical' } as never;
		const helper = { reachable: true, root: null, message: '', devServers: null };
		expect(infisicalReason(MODE, helper, false, infisical)).toBeNull();
		expect(infisicalReason(undefined, undefined, false, infisical)).toBeNull();
		// Infisical Free: the console on its server reads only, so the key is saved from the Mac.
		expect(infisicalReason({ ...MODE, mode: 'server' }, helper, false, infisical)).toBe('On the Mac only');
		// An identity that may write /servers saves it there, with no Mac helper at all.
		const writer = { ...MODE, mode: 'server' as const, helper: false, infisicalWrites: true };
		expect(infisicalReason(writer, undefined, true, infisical)).toBeNull();
		expect(infisicalReason(writer, undefined, true, { kind: 'none' })).toBe(
			'this environment does not read its secrets from Infisical',
		);
		expect(infisicalReason({ ...MODE, helper: false }, helper, false, infisical)).toBe(
			'the Mac helper is not set up',
		);
		expect(infisicalReason(MODE, undefined, true, infisical)).toBe('the Mac helper is not answering');
		expect(infisicalReason(MODE, { ...helper, reachable: false }, false, infisical)).toBe(
			'the Mac helper is not answering',
		);
		expect(infisicalReason(MODE, helper, false, { kind: 'none' })).toBe(
			'this environment does not read its secrets from Infisical',
		);
	});
});

describe('linking a server’s agent (D2–D4, P-b, P-c)', { timeout: 20_000 }, () => {
	it('saves its key in Infisical with the PIN, waits for its first frame, then opens Fleet', async () => {
		const f = draw(AgentLink, { environment: 'production' });
		const closed = vi.fn();
		(f.componentInstance as AgentLink).closed.subscribe(closed);
		await settle(f, () => expect(said(f)).toContain('recommended'));
		expect(el(f).querySelector('.ch')?.textContent).toContain('Link the agent · Production');
		expect((el(f).querySelector('input[aria-label="Server"]') as HTMLInputElement).value).toBe(
			'saha-textile-production',
		);
		expect(said(f)).toContain('/servers/saha-textile-production/AGENT_KEY · never shown');
		// Show it once can be chosen, and Infisical chosen again.
		const [infisical, show] = [...el(f).querySelectorAll('.fld button[type="button"]')] as HTMLButtonElement[];
		click(f, show);
		expect(show?.getAttribute('aria-pressed')).toBe('true');
		click(f, infisical);
		expect(infisical?.getAttribute('aria-pressed')).toBe('true');
		// A name that is not one, then a good one.
		typeServer(f, 'Bad Name');
		expect(el(f).querySelector('.fld .err')?.textContent).toContain('Lower-case letters');
		pin(f, '135790');
		expect(button(f, 'Link · PIN').disabled).toBe(true);
		submit(f);
		expect(api.linkAgent).not.toHaveBeenCalled();
		typeServer(f, ' web-1 ');
		expect(button(f, 'Link · PIN').disabled).toBe(false);
		// The agent sent before (a new key): only a frame after this one counts as its first.
		queries.setQueryData(['agents', 'production'], {
			agents: [{ environment: 'production', server: 'web-1', lastAt: 'before', frame: frame(1, 1) }],
			everyMs: 30_000,
		});
		api.agents.mockResolvedValue({
			agents: [{ environment: 'production', server: 'web-1', lastAt: 'before', frame: frame(1, 1) }],
			everyMs: 30_000,
		});
		submit(f);
		await settle(f, () => expect(el(f).querySelector('.ch')?.textContent).toContain('Agent linked · Production'));
		expect(api.linkAgent).toHaveBeenCalledWith({
			environment: 'production',
			server: 'web-1',
			pin: '135790',
			keyTo: 'infisical',
			projectId: 'p1',
			repositoryId: 'r1',
		});
		expect(said(f)).toContain('Key made on this Mac. The console keeps only its public half.');
		expect(said(f)).toContain('Private half saved in Infisical /servers/web-1/AGENT_KEY.');
		expect(said(f)).toContain('It starts with Production’s next deploy, which reads that key.');
		await settle(f, () => expect(said(f)).toContain('Waiting for its first frame…every 30 s'));
		expect(said(f)).toContain('It starts with Production’s next deploy, which reads the key from Infisical.');
		expect(said(f)).not.toContain('by hand');
		// Its first frame arrives on the stream.
		const at = '2026-12-06T10:42:07.000Z';
		queries.setQueryData(['agents', 'production'], {
			agents: [{ environment: 'production', server: 'web-1', lastAt: at, frame: frame(1, 1) }],
			everyMs: 2000,
		});
		await settle(f, () => expect(said(f)).toContain('First frame received: 1 core · 1 container.'));
		expect(said(f)).toContain(new Date(at).toTimeString().slice(0, 8));
		expect(said(f)).not.toContain('which reads the key from Infisical');
		queries.setQueryData(['agents', 'production'], {
			agents: [{ environment: 'production', server: 'web-1', lastAt: at, frame: frame(2, 9) }],
			everyMs: 2000,
		});
		await settle(f, () => expect(said(f)).toContain('First frame received: 2 cores · 9 containers.'));
		click(f, button(f, 'Open Fleet'));
		expect(TestBed.inject(ConsoleState).environment()).toBe('production');
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'fleet']);
		expect(closed).toHaveBeenCalled();
	});

	it('shows the key once when Infisical cannot be reached, and gates Done on the tick', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		api.consoleMode.mockResolvedValue({ ...MODE, helper: false });
		const f = draw(AgentLink, { environment: 'production' });
		await settle(f, () => expect(said(f)).toContain('the Mac helper is not set up'));
		const [infisical, show] = [...el(f).querySelectorAll('.fld button[type="button"]')] as HTMLButtonElement[];
		expect([infisical?.disabled, show?.getAttribute('aria-pressed')]).toEqual([true, 'true']);
		expect(said(f)).not.toContain('recommended');
		pin(f, '135790');
		submit(f);
		await settle(f, () => expect(el(f).querySelector('input.in.mono')).not.toBeNull());
		expect(api.linkAgent).toHaveBeenCalledWith({
			environment: 'production',
			server: 'saha-textile-production',
			pin: '135790',
			keyTo: 'show',
		});
		expect(said(f)).toContain('Key made by the console. It keeps only its public half.');
		expect(said(f)).toContain('It starts with Production’s next deploy, once its key is saved in Infisical.');
		expect((el(f).querySelector('input.in.mono') as HTMLInputElement).value).toBe('PRIVATE-KEY');
		expect([button(f, 'Done').disabled, button(f, 'Open Live deploy').disabled]).toEqual([true, true]);
		// Copy: the button says so for a moment; a browser without the clipboard leaves the field to select.
		const writeText = vi.fn(async () => undefined);
		vi.stubGlobal('navigator', { clipboard: { writeText } });
		click(f, button(f, 'Copy'));
		await settle(f, () => expect(button(f, 'Copied')).toBeTruthy());
		expect(writeText).toHaveBeenCalledWith('PRIVATE-KEY');
		vi.advanceTimersByTime(1500);
		f.detectChanges();
		expect(button(f, 'Copy')).toBeTruthy();
		writeText.mockRejectedValueOnce(new Error('denied'));
		click(f, button(f, 'Copy'));
		await Promise.resolve();
		vi.stubGlobal('navigator', {});
		click(f, button(f, 'Copy'));
		expect(button(f, 'Copy')).toBeTruthy();
		const tick = el(f).querySelector('[role="checkbox"]') as HTMLElement;
		expect(tick.textContent).toContain('I saved it in Infisical /servers/saha-textile-production/AGENT_KEY');
		tick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		f.detectChanges();
		expect(tick.getAttribute('aria-checked')).toBe('true');
		click(f, tick);
		expect(tick.getAttribute('aria-checked')).toBe('false');
		click(f, tick);
		expect(button(f, 'Done').disabled).toBe(false);
		click(f, button(f, 'Open Live deploy'));
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'deploy'], {
			queryParams: { tab: 'production' },
		});
		// Closing forgets the key.
		expect(el(f).querySelector('input.in.mono')).toBeNull();
	});

	it('says why the link was refused and clears the PIN', async () => {
		api.linkAgent.mockRejectedValueOnce(new Error('Agents are linked in the console on its own server.'));
		const f = draw(AgentLink, { environment: 'production' });
		await settle(f, () => expect(said(f)).toContain('recommended'));
		const clear = vi.spyOn(f.debugElement.query(By.directive(PinBoxes)).componentInstance as PinBoxes, 'clear');
		pin(f, '135790');
		submit(f);
		await settle(f, () =>
			expect(el(f).querySelector('.err')?.textContent).toBe(
				'Agents are linked in the console on its own server.',
			),
		);
		expect(clear).toHaveBeenCalled();
		click(f, button(f, 'Cancel'));
	});

	it('dims Infisical when the helper does not answer or the environment does not read it, and gives a new key', async () => {
		api.helper.mockRejectedValue(new Error('down'));
		const down = draw(AgentLink, { environment: 'production' });
		await settle(down, () => expect(said(down)).toContain('the Mac helper is not answering'));
		api = apiOf();
		const plain = draw(AgentLink, { environment: 'production' }, { repo: null, phone: true });
		await settle(plain, () =>
			expect(said(plain)).toContain('this environment does not read its secrets from Infisical'),
		);
		expect(el(plain).querySelector('.xsheet')).not.toBeNull();
		const rekey = draw(AgentLink, { environment: 'staging', server: 'mac-test', rekey: true });
		expect(el(rekey).querySelector('.ch')?.textContent).toContain('New key for mac-test');
		expect((el(rekey).querySelector('input[aria-label="Server"]') as HTMLInputElement).readOnly).toBe(true);
		expect(button(rekey, 'New key · PIN')).toBeTruthy();
		pin(rekey, '135790');
		submit(rekey);
		expect(button(rekey, 'Linking…')).toBeTruthy();
		await settle(rekey, () =>
			expect(el(rekey).querySelector('.ch')?.textContent).toContain('Agent linked · staging'),
		);
		expect(api.linkAgent).toHaveBeenCalledWith(
			expect.objectContaining({ server: 'mac-test', environment: 'staging' }),
		);
		click(rekey, button(rekey, 'Done'));
	});
});

describe('revoking a server’s agent (D6)', { timeout: 20_000 }, () => {
	it('revokes it with the PIN, and says why when refused', async () => {
		const f = draw(AgentRevoke, { environment: 'staging', server: 'mac-test' });
		const closed = vi.fn();
		(f.componentInstance as AgentRevoke).closed.subscribe(closed);
		expect(el(f).querySelector('.ch')?.textContent).toContain('Revoke mac-test’s agent');
		expect(said(f)).toContain('Its key stops working at once and its open alerts end.');
		expect(button(f, 'Revoke · PIN').disabled).toBe(true);
		api.revokeAgent.mockRejectedValueOnce(new Error('Wrong PIN.'));
		pin(f, '135790');
		submit(f);
		await settle(f, () => expect(el(f).querySelector('.err')?.textContent).toBe('Wrong PIN.'));
		pin(f, '135790');
		submit(f);
		expect(button(f, 'Revoking…')).toBeTruthy();
		await settle(f, () => expect(closed).toHaveBeenCalled());
		expect(api.revokeAgent).toHaveBeenLastCalledWith('staging', 'mac-test', '135790');
		click(f, button(f, 'Cancel'));
		expect(closed).toHaveBeenCalledTimes(2);
	});
});
