import { describe, expect, it } from 'vitest';

import {
	type DoCatalog,
	TOOLS_ENVIRONMENT,
	draftProblems,
	dropletDraftSchema,
	dropletRequestOf,
	layoutServerDraftOf,
	serverDraftOf,
} from './do-catalog.js';

const catalog: DoCatalog = {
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
			priceHourly: 0.03571,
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
			minDiskGb: 7,
			sizeGb: null,
			createdAt: '2026-04-30T00:00:00Z',
			of: null,
		},
	],
	sshKeys: [{ id: 7, name: 'example key', fingerprint: 'aa:bb' }],
	vpcs: [],
	projects: [],
	missing: [],
};

describe('a public IPv4 address, optional (owner, 7 Dec 2026)', () => {
	it('is on for every server of ours, and a draft saved before it existed reads it as on', () => {
		expect(serverDraftOf('saha-textile', 'staging').ipv4).toBe(true);
		const { ipv4: _left, ...older } = serverDraftOf('saha-textile', 'staging');
		expect(dropletDraftSchema.parse(older).ipv4).toBe(true);
	});

	it('asks DigitalOcean for no public networking, and no IPv6 with it', () => {
		const on = dropletRequestOf(serverDraftOf('saha-textile', 'staging'));
		expect(on['public_networking']).toBeUndefined();
		expect(on['ipv6']).toBe(true);
		const layout = layoutServerDraftOf('saha-textile', 'production', 'db-1', {
			region: 'blr1',
			size: 's-2vcpu-4gb',
		});
		const off = dropletRequestOf({ ...layout, ipv4: false });
		expect(off['public_networking']).toBe(false);
		expect(off['ipv6']).toBe(false);
	});

	it("keeps it on the shop's own server, which Cloudflare reaches on it; a layout or tools server may go without", () => {
		const shop = { ...serverDraftOf('saha-textile', 'staging'), sshKeyIds: [7] };
		expect(draftProblems(shop, catalog)).toEqual([]);
		expect(draftProblems({ ...shop, ipv4: false }, catalog)).toEqual([
			"Network: the shop's server needs its public IPv4 address: Cloudflare reaches the shop through it.",
		]);
		const db = layoutServerDraftOf('saha-textile', 'production', 'db-1', { region: 'blr1', size: 's-2vcpu-4gb' });
		expect(draftProblems({ ...db, sshKeyIds: [7], ipv4: false }, catalog)).toEqual([]);
		const tools = { ...serverDraftOf('saha-textile', TOOLS_ENVIRONMENT), size: 's-2vcpu-4gb', sshKeyIds: [7] };
		expect(draftProblems({ ...tools, ipv4: false }, catalog)).toEqual([]);
	});
});
