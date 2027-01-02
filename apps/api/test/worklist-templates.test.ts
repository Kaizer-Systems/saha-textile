import { describe, expect, it, vi } from 'vitest';

import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * RI (owner-approved 12 Dec 2026) on the worklist: law updates waiting for a person, newer chart or report versions to
 * install and templates never installed, from the template installs service; a failed read leaves only its rows out.
 */

const NOW = new Date('2026-12-12T06:00:00.000Z');

const build = (withTemplates = true) => {
	const templateInstalls = {
		worklistRows: vi.fn(async () => [
			{ id: 'template_update_waiting:RS-TDS:3', since: '2026-12-12T05:00:00.000Z' },
			{ id: 'template_missing:CH-PROP', since: '2026-12-01T00:00:00.000Z' },
		]),
	};
	const service = new WorklistService(
		{ myRequests: vi.fn(async () => []), myPenaltyRequests: vi.fn(async () => []) } as never,
		{} as never,
		{ list: async () => [] } as never,
		{} as never,
		{} as never,
		{ list: async () => ({ items: [] }) } as never,
		{} as never,
		inSteps,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		withTemplates ? (templateInstalls as never) : null,
	);
	return { service, templateInstalls };
};
const principal = { userId: 'adm_ca', permissions: ['accounts_template.edit'] } as never;

describe('template rows on the worklist (RI)', () => {
	it('adds the template rows, newest first, and none when they are not part of this composition', async () => {
		const h = build();
		expect((await h.service.rows(principal, NOW)).map((row) => row.id)).toEqual([
			'template_update_waiting:RS-TDS:3',
			'template_missing:CH-PROP',
		]);
		expect(h.templateInstalls.worklistRows).toHaveBeenCalledWith(principal);
		expect(await build(false).service.rows(principal, NOW)).toEqual([]);
	});

	it('leaves the template rows out when their read fails, so the worklist still answers', async () => {
		const h = build();
		h.templateInstalls.worklistRows.mockRejectedValueOnce(new Error('templates unreadable'));
		await expect(h.service.rows(principal, NOW)).resolves.toEqual([]);
	});
});
