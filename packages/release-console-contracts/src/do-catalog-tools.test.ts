import { describe, expect, it } from 'vitest';

import {
	SERVER_SIZES,
	TOOLS_ENVIRONMENT,
	TOOLS_VOLUME,
	TOOLS_VOLUME_GB,
	type DoCatalog,
	type DoVolume,
	doCatalogSchema,
	dropletDraftSchema,
	layoutServerDraftOf,
	draftProblems,
	dropletCost,
	dropletRequestOf,
	namedVolume,
	serverDraftOf,
} from './do-catalog.js';
import { dropletJobSchema } from './droplet-job.js';

/** A made-up account: no real key or volume. */
const catalog = (volumes?: DoVolume[]): DoCatalog => ({
	regions: [{ slug: 'blr1', name: 'Bangalore 1', available: true, sizes: ['s-1vcpu-1gb'], features: [] }],
	sizes: [
		{
			slug: 's-1vcpu-1gb',
			description: 'Basic',
			family: 'regular',
			memoryMb: 1024,
			vcpus: 1,
			diskGb: 25,
			transferTb: 1,
			priceMonthly: 6,
			priceHourly: 0.00893,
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
			createdAt: '2026-04-30T00:00:00Z',
			of: null,
		},
	],
	sshKeys: [],
	vpcs: [],
	projects: [],
	...(volumes ? { volumes } : {}),
	missing: [],
});
const volume = (over: Partial<DoVolume> = {}): DoVolume => ({
	id: 'vol-1',
	name: TOOLS_VOLUME,
	region: 'blr1',
	sizeGb: 10,
	dropletIds: [],
	...over,
});

describe('the Release Console’s own server (tools)', () => {
	it('starts from the agreed tools server: $6, BLR1, Ubuntu, its volume by name and its own first-boot file', () => {
		const d = serverDraftOf('saha-textile', TOOLS_ENVIRONMENT);
		expect(d).toMatchObject({
			environment: 'tools',
			region: 'blr1',
			image: 'ubuntu-26-04-x64',
			size: SERVER_SIZES['tools'],
			sizeFamily: 'regular',
			volumeGb: TOOLS_VOLUME_GB,
			volumeName: 'saha-textile-release-console-data',
			firstBoot: true,
			names: ['saha-textile-tools'],
			tags: ['saha-textile', 'saha-textile-tools'],
		});
		expect(serverDraftOf('saha-textile', 'staging')).toMatchObject({ volumeGb: 0, volumeName: null });
		expect(dropletRequestOf(d)['volumes']).toEqual([
			'(the volume saha-textile-release-console-data, found or made just before)',
		]);
	});

	it('finds its volume by name, counts it only when it is to be made, and says when it cannot be used', () => {
		const d = serverDraftOf('saha-textile', TOOLS_ENVIRONMENT);
		expect(namedVolume(d, catalog())).toBeUndefined();
		expect(namedVolume(d, catalog([volume()]))?.id).toBe('vol-1');
		expect(namedVolume(serverDraftOf('saha-textile', 'staging'), catalog([volume()]))).toBeUndefined();
		const size = catalog().sizes[0];
		expect(dropletCost(d, size).volume).toBe(1);
		expect(dropletCost(d, size, true)).toMatchObject({ volume: 0, total: 6 });
		// Missing (made here) or found in the region: nothing stops the create but the SSH key.
		expect(draftProblems(d, catalog())).toEqual(['Sign-in: pick at least one SSH key.']);
		expect(draftProblems({ ...d, sshKeyIds: [1] }, catalog([volume()]))).toEqual([]);
		expect(draftProblems({ ...d, sshKeyIds: [1] }, catalog([volume({ region: 'sgp1' })]))).toEqual([
			'Volume: saha-textile-release-console-data is in SGP1; a volume cannot change region. Pick SGP1 or make the server there.',
		]);
		expect(draftProblems({ ...d, sshKeyIds: [1] }, catalog([volume({ dropletIds: [7] })]))).toEqual([
			'Volume: saha-textile-release-console-data is attached to another droplet.',
		]);
		// A region the catalog lacks says so first; the volume's region is not judged against nothing.
		expect(draftProblems({ ...d, region: 'xyz1', sshKeyIds: [1] }, catalog([volume()]))).toContain(
			'Region: choose a region.',
		);
	});

	it('reads a catalog with or without the volume list', () => {
		expect(doCatalogSchema.parse(catalog()).volumes).toBeUndefined();
		expect(doCatalogSchema.parse(catalog([volume()])).volumes).toHaveLength(1);
	});
});

describe('one of a layout’s servers', () => {
	it('starts from the layout: its name, region, size, volume and the tags the layout finds it by', () => {
		const d = layoutServerDraftOf('saha-textile', 'production', 'db-1', {
			region: 'blr1',
			size: 's-2vcpu-4gb',
			volume: 40,
		});
		expect(d).toMatchObject({
			environment: 'production',
			region: 'blr1',
			size: 's-2vcpu-4gb',
			sizeFamily: 'regular',
			volumeGb: 40,
			volumeName: null,
			layoutServer: 'db-1',
			names: ['saha-textile-production-db-1'],
			tags: ['saha-textile', 'saha-textile-production', 'saha-textile-production-db-1'],
			firstBoot: true,
		});
		expect(
			layoutServerDraftOf('saha-textile', 'staging', 'web-1', { region: 'sgp1', size: 's-1vcpu-2gb' }).volumeGb,
		).toBe(0);
		expect(dropletDraftSchema.safeParse({ ...d, layoutServer: 'Not A Name' }).success).toBe(false);
		expect(dropletRequestOf(d)['volumes']).toEqual(['(the volume created just before)']);
	});

	it('is made small when the layout runs it at production’s size, so its disk stays small (SC1)', () => {
		const made = (environment: string, size: string) =>
			layoutServerDraftOf('saha-textile', environment, 'one-1', { region: 'blr1', size }).size;
		expect(made('production', 's-4vcpu-8gb')).toBe('s-2vcpu-4gb');
		expect(made('production', 's-8vcpu-16gb')).toBe('s-8vcpu-16gb');
		expect(made('staging', 's-4vcpu-8gb')).toBe('s-4vcpu-8gb');
	});

	it('marks its create job with the server’s name; other jobs carry none', () => {
		const job = {
			id: 'j1',
			kind: 'create',
			environment: 'production',
			name: 'saha-textile-production-db-1',
			state: 'running',
			startedAt: '2026-12-07T00:00:00Z',
			finishedAt: null,
			steps: [],
			dropletId: null,
			ipv4: null,
			ipv6: null,
			privateIp: null,
			monthly: 14,
			hourly: 0.02,
			error: null,
		};
		expect(dropletJobSchema.parse(job).layoutServer).toBeNull();
		expect(dropletJobSchema.parse({ ...job, layoutServer: 'db-1' }).layoutServer).toBe('db-1');
	});
});
