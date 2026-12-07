import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { DoCreateScreen } from './do-create';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';

import type { DoCatalog, DropletDraft } from '@saha-textile/release-console-contracts';

const CATALOG: DoCatalog = {
	regions: [{ slug: 'blr1', name: 'Bangalore 1', available: true, sizes: ['s-2vcpu-4gb'], features: [] }],
	sizes: [
		{
			slug: 's-2vcpu-4gb',
			description: 'Basic',
			family: 'regular',
			memoryMb: 4096,
			vcpus: 2,
			diskGb: 80,
			transferTb: 4,
			priceMonthly: 24,
			priceHourly: 0.036,
			regions: ['blr1'],
			available: true,
		},
	],
	images: [
		{
			id: 1,
			slug: 'ubuntu-26-04-x64',
			name: '26.04 (LTS) x64',
			distribution: 'Ubuntu',
			kind: 'os',
			regions: ['blr1'],
			minDiskGb: 10,
			sizeGb: null,
			createdAt: '2026-01-01T00:00:00Z',
			of: null,
		},
	],
	sshKeys: [{ id: 1, name: 'mac', fingerprint: 'aa' }],
	vpcs: [],
	projects: [],
	missing: [],
};

/** The Create droplet page with its Networking card, for the shop's own server (staging). */
async function page() {
	const api = {
		layout: vi.fn(async () => ({ state: 'error', message: 'No layout read here.' })),
		doCatalog: vi.fn(async () => ({ state: 'ok', readAt: '2026-12-07T10:00:00Z', data: CATALOG })),
		phonePasskey: vi.fn(async () => null),
	};
	const repo = {
		cloud: [{ vendor: 'digitalocean', id: 'do1' }],
		environments: [{ name: 'staging', cloudId: 'do1', domains: ['staging.example.com'] }],
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => 'proj-1',
					repoId: () => 'shop',
					repo: () => repo,
					project: () => ({ name: 'Saha Textile', sshEmails: [] }),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(DoCreateScreen);
	fixture.componentRef.setInput('step', 'region');
	fixture.detectChanges();
	const c = fixture.componentInstance as unknown as {
		catalog: () => DoCatalog | null;
		draft: () => DropletDraft;
		problems: () => string[];
		requestText: () => string;
	};
	await vi.waitFor(() => expect(c.catalog()).not.toBeNull());
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const card = () =>
		[...el.querySelectorAll('.card')].find((k) => k.querySelector('.ch')?.textContent?.includes('Networking')) as
			HTMLElement | undefined;
	const tick = (words: string) =>
		[...(card()?.querySelectorAll('button[role=checkbox]') ?? [])].find((b) =>
			b.textContent?.includes(words),
		) as HTMLButtonElement;
	const click = (words: string) => {
		tick(words).click();
		fixture.detectChanges();
	};
	return { c, card, tick, click };
}

describe('Create droplet: a public IPv4 address is optional (owner, 7 Dec 2026)', () => {
	it('draws the approved words, on by default with the reason, and unticking it takes IPv6 with it', async () => {
		const { c, card, tick, click } = await page();
		expect(card()?.textContent).toContain(
			'Public addresses are optional. A private IPv4 address inside the VPC is always given.',
		);
		expect(tick('Public IPv4 address').textContent).toContain(
			'Sends and receives traffic from the internet. Untick to keep the droplet inside its VPC.',
		);
		expect(tick('Public IPv4 address').textContent).toContain(
			'On by default here: Cloudflare reaches the shop through it.',
		);
		expect(tick('Public IPv4 address').getAttribute('aria-checked')).toBe('true');
		expect(c.draft().ipv6).toBe(true);
		click('Public IPv4 address');
		expect(c.draft()).toMatchObject({ ipv4: false, ipv6: false });
		expect(tick('Public IPv4 address').getAttribute('aria-checked')).toBe('false');
		expect(tick('Public IPv6 address').getAttribute('aria-disabled')).toBe('true');
		expect(JSON.parse(c.requestText())).toMatchObject({ public_networking: false, ipv6: false });
		// The shop's own server cannot go without it: the create job points the shop's names at it.
		expect(c.problems()).toContain(
			"Network: the shop's server needs its public IPv4 address: Cloudflare reaches the shop through it.",
		);
		// IPv6 waits for IPv4.
		click('Public IPv6 address');
		expect(c.draft().ipv6).toBe(false);
		click('Public IPv4 address');
		expect(c.draft()).toMatchObject({ ipv4: true, ipv6: false });
		click('Public IPv6 address');
		expect(c.draft().ipv6).toBe(true);
		expect(JSON.parse(c.requestText())['public_networking']).toBeUndefined();
	});
});
