import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { layoutTargetOf } from './layout-server.js';
import type { LayoutsService } from '../layouts/layouts.service.js';

/** A made-up environment and layout: no real repository, key or droplet. */
const context = (over: Record<string, unknown> = {}) => ({
	repository: 'example/shop',
	key: 'example-github-key',
	target: 'production',
	branch: 'main',
	zones: ['example.org', 'example.com'],
	domains: ['shop.example.com'],
	...over,
});
const view = (over: Record<string, unknown> = {}) => ({
	state: 'ok',
	readAt: '2026-12-07T00:00:00Z',
	data: {
		plan: {
			committed: {
				servers: {
					'db-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['mongo'], volume: 40 },
					'web-1': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['shop'] },
				},
			},
		},
		servers: [
			{ name: 'db-1', droplet: false },
			{ name: 'web-1', droplet: true },
		],
		...over,
	},
});
const layouts = (c: unknown = context(), v: unknown = view()) =>
	({
		context: vi.fn(async () => {
			if (c instanceof Error) throw c;
			return c;
		}),
		view: vi.fn(async () => v),
	}) as unknown as Pick<LayoutsService, 'context' | 'view'>;
const read = vi.fn(async () => 'version: 1\n');

describe('a layout server, read for its create', () => {
	it('answers the target, branch, zone, layout text, the server’s entry and whether a droplet is there', async () => {
		const t = await layoutTargetOf(layouts(), 'p', 'r', 'production', 'db-1', read);
		expect(t).toEqual({
			target: 'production',
			branch: 'main',
			zone: 'example.com',
			text: 'version: 1\n',
			entry: { region: 'blr1', size: 's-2vcpu-4gb', parts: ['mongo'], volume: 40 },
			droplet: false,
		});
		expect(read).toHaveBeenCalledWith(
			'example/shop',
			'example-github-key',
			'docker/production/layouts/production.yaml',
			'main',
		);
		expect((await layoutTargetOf(layouts(), 'p', 'r', 'production', 'web-1', read)).droplet).toBe(true);
		// No domain in any zone: the first zone.
		expect(
			(await layoutTargetOf(layouts(context({ domains: [] })), 'p', 'r', 'production', 'db-1', read)).zone,
		).toBe('example.org');
	});

	it('refuses in the layout’s own words', async () => {
		await expect(
			layoutTargetOf(layouts(new Error('No environment x.')), 'p', 'r', 'x', 'db-1', read),
		).rejects.toThrow(new BadRequestException('No environment x.'));
		const notError = {
			context: vi.fn(async () => Promise.reject('plain words')),
			view: vi.fn(),
		} as unknown as Pick<LayoutsService, 'context' | 'view'>;
		await expect(layoutTargetOf(notError, 'p', 'r', 'x', 'db-1', read)).rejects.toThrow('plain words');
		await expect(
			layoutTargetOf(
				layouts(),
				'p',
				'r',
				'production',
				'db-1',
				vi.fn(async () => null),
			),
		).rejects.toThrow('main has no layout file for production: save a layout on Run › Layout first.');
		await expect(
			layoutTargetOf(
				layouts(context(), { state: 'error', message: 'GitHub answered 500.' }),
				'p',
				'r',
				'production',
				'db-1',
				read,
			),
		).rejects.toThrow('GitHub answered 500.');
		await expect(
			layoutTargetOf(
				layouts(context(), view({ plan: { committed: null } })),
				'p',
				'r',
				'production',
				'db-1',
				read,
			),
		).rejects.toThrow("db-1 is not a server of main's production layout.");
		await expect(layoutTargetOf(layouts(), 'p', 'r', 'production', 'cache-1', read)).rejects.toThrow(
			'cache-1 is not a server',
		);
		await expect(
			layoutTargetOf(layouts(context({ zones: [] })), 'p', 'r', 'production', 'db-1', read),
		).rejects.toThrow("The repository names no Cloudflare zone for the server's SSH name.");
	});
});
