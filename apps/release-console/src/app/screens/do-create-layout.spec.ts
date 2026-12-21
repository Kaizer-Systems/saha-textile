import { describe, expect, it } from 'vitest';

import {
	type LayoutChoice,
	draftChoice,
	layoutBoot,
	layoutChip,
	layoutChoices,
	layoutDraft,
	layoutFrom,
	layoutKey,
	layoutLead,
	layoutNote,
	layoutReadFailure,
	layoutStop,
	layoutVolume,
} from './do-create-layout';

import type { DropletDraft, LayoutView, VendorAnswer } from '@saha-textile/release-console-contracts';

/** A made-up layout: production's branch names db-2 (no droplet yet) beside web-1 (a droplet answers to it). */
const view = (
	over: { source?: 'file' | 'default'; committed?: boolean; env?: string } = {},
): VendorAnswer<LayoutView> =>
	({
		state: 'ok',
		readAt: '2026-12-07T00:00:00Z',
		data: {
			environment: over.env ?? 'production',
			target: 'production',
			branch: 'main',
			plan: {
				source: over.source ?? 'file',
				committed:
					over.committed === false
						? null
						: {
								servers: {
									'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] },
									'db-2': {
										region: 'blr1',
										size: 's-1vcpu-2gb',
										parts: ['search', 'redis'],
										volume: 20,
									},
									'cache-1': { region: 'blr1', size: 's-1vcpu-1gb', parts: ['redis'] },
								},
							},
			},
			servers: [
				{ name: 'web-1', droplet: true },
				{ name: 'db-2', droplet: false },
				{ name: 'cache-1', droplet: false },
			],
		},
	}) as unknown as VendorAnswer<LayoutView>;

const DB2: LayoutChoice = {
	environment: 'production',
	server: 'db-2',
	target: 'production',
	branch: 'main',
	region: 'blr1',
	size: 's-1vcpu-2gb',
	volume: 20,
	parts: ['search', 'redis'],
};

describe('Create droplet › one of a layout’s servers', () => {
	it('lists each environment’s servers the branch’s layout names with no droplet, in the file’s order', () => {
		expect(layoutChoices([view(), null, { state: 'error', message: 'GitHub answered 500.' }])).toEqual([
			DB2,
			{ ...DB2, server: 'cache-1', size: 's-1vcpu-1gb', volume: 0, parts: ['redis'] },
		]);
		// No layout file on the branch (today's arrangement), or a broken one: nothing to make.
		expect(layoutChoices([view({ source: 'default' }), view({ committed: false })])).toEqual([]);
		expect(layoutChoices()).toEqual([]);
		expect(layoutKey(DB2)).toBe('production:db-2');
	});

	it('starts from the layout: the name and tags follow its file, the environment stays the repository’s', () => {
		const d = layoutDraft('saha-textile', { ...DB2, environment: 'prod-blr' });
		expect(d).toMatchObject({
			environment: 'prod-blr',
			layoutServer: 'db-2',
			region: 'blr1',
			size: 's-1vcpu-2gb',
			volumeGb: 20,
			names: ['saha-textile-production-db-2'],
			tags: ['saha-textile', 'saha-textile-production', 'saha-textile-production-db-2'],
		});
		expect(layoutDraft('saha-textile', { ...DB2, volume: 0 }).volumeGb).toBe(0);
		// Its own draft keeps the page's words while the layouts are read.
		expect(draftChoice(d)).toEqual({
			...DB2,
			environment: 'prod-blr',
			target: 'prod-blr',
			branch: null,
			parts: [],
		});
		expect(draftChoice({ ...d, layoutServer: null } as DropletDraft)).toBeNull();
	});

	it('words the chip, the banner, the first-boot file and the volume as drawn (L1, P1, P2)', () => {
		expect(layoutChip(DB2)).toBe('layout · production · db-2');
		expect(layoutLead(DB2)).toBe(
			"New droplet for db-2, a server of production's layout (main) with no droplet yet",
		);
		expect(layoutLead({ ...DB2, branch: null })).toBe(
			"New droplet for db-2, a server of production's layout with no droplet yet",
		);
		expect(layoutFrom(DB2)).toBe(
			"the layout's db-2: BLR1, s-1vcpu-2gb, its 20 GB volume and its own first-boot file",
		);
		expect(layoutFrom({ ...DB2, volume: 0 })).toBe(
			"the layout's db-2: BLR1, s-1vcpu-2gb and its own first-boot file",
		);
		expect(layoutBoot(DB2)).toBe(
			"db-2's first-boot file: the layout file production.yaml at main, its parts (search, redis), its own keys and tunnel",
		);
		expect(layoutBoot({ ...DB2, branch: null, parts: [] })).toBe(
			"db-2's first-boot file: the layout file production.yaml, its own keys and tunnel",
		);
		expect(layoutVolume(DB2)).toEqual({
			title: "Attach db-2's volume from the layout",
			words: 'Made with the droplet, in its region: the layout gives db-2 a 20 GB volume. Its first boot mounts it.',
		});
	});

	it('says why an environment’s layout was not read, and nothing when it was (review R3 #5)', () => {
		const okRead = { state: 'ok', readAt: 't', data: {} } as unknown as VendorAnswer<LayoutView>;
		const refused = { state: 'error', message: 'GitHub answered 500.' } as const;
		const envs = ['production', 'staging'];
		expect(layoutReadFailure(envs, [okRead, refused], 'production')).toBe('');
		expect(layoutReadFailure(envs, [okRead, refused], 'staging')).toBe('GitHub answered 500.');
		expect(layoutReadFailure(envs, [null, okRead], 'production')).toBe('it did not answer');
		expect(layoutReadFailure(envs, undefined, 'production')).toBe('it did not answer');
		expect(layoutReadFailure(envs, [okRead], 'development')).toBe('it did not answer');
	});

	it('stops Create in another region, and says when the plan or volume differs from the layout (LS2 A)', () => {
		const d = layoutDraft('saha-textile', DB2);
		expect(layoutStop(d, null)).toBe('');
		expect(layoutStop(d, DB2)).toBe('');
		expect(layoutStop({ ...d, region: 'sgp1' }, DB2)).toBe(
			"db-2's layout puts it in BLR1: the other servers reach it on the private network there. Pick BLR1, or change the region on Run › Layout first.",
		);
		expect(layoutNote(d, null)).toBe('');
		expect(layoutNote(d, DB2)).toBe('');
		expect(layoutNote({ ...d, size: 's-2vcpu-4gb' }, DB2)).toBe(
			'The layout still names s-1vcpu-2gb and a 20 GB volume for db-2 until you change it on Run › Layout.',
		);
		expect(layoutNote({ ...d, volumeGb: 40 }, { ...DB2, volume: 0 })).toBe(
			'The layout still names s-1vcpu-2gb and no volume for db-2 until you change it on Run › Layout.',
		);
	});

	it('starts a server the layout runs at production’s size on the small plan, and says it is resized (SC1)', () => {
		const one = { ...DB2, server: 'one-1', size: 's-4vcpu-8gb', volume: 0 };
		const d = layoutDraft('saha-textile', one);
		expect(d.size).toBe('s-2vcpu-4gb');
		expect(layoutNote(d, one)).toBe(
			"Made at s-2vcpu-4gb, then resized to the layout's s-4vcpu-8gb, CPU and RAM only, before the deploy. Its disk stays small enough to go back.",
		);
		expect(layoutNote({ ...d, size: 's-4vcpu-8gb' }, one)).toBe('');
		expect(layoutNote({ ...d, volumeGb: 40 }, one)).toBe(
			'The layout still names s-4vcpu-8gb and no volume for one-1 until you change it on Run › Layout.',
		);
	});
});
