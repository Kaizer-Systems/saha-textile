import { describe, expect, it, vi } from 'vitest';

import { type DoRead, dropletNow } from './droplet-now.js';

const NOW = Date.parse('2026-12-07T04:30:00.000Z');
const answer = (result: unknown[]) => ({ data: { result } });
const mode = (name: string, values: [number, string][]) => ({ metric: { mode: name }, values });

function reads(cpu: unknown, available: unknown, total: unknown): DoRead {
	return vi.fn(async (path: string) => {
		expect(path).toContain(`host_id=7&start=${NOW / 1000 - 600}&end=${NOW / 1000}`);
		if (path.includes('/cpu?')) return cpu as Record<string, unknown> | null;
		if (path.includes('/memory_available?')) return available as Record<string, unknown> | null;
		return total as Record<string, unknown> | null;
	});
}

describe("a droplet's CPU and memory from DigitalOcean's monitoring", () => {
	it('works out CPU busy between the last two readings and memory used at the last', async () => {
		const read = reads(
			answer([
				mode('idle', [
					[1, '100'],
					[2, '130'],
					[3, '160'],
				]),
				mode('user', [
					[2, '50'],
					[3, '60'],
				]),
				mode('system', [[3, '30']]),
			]),
			answer([{ metric: {}, values: [[3, '1024']] }]),
			answer([{ metric: {}, values: [[3, '4096']] }]),
		);
		// From time 2 to 3: all modes grew 30 (idle) + 10 (user) + 30 (system) = 70, of which idle 30: 57% busy.
		expect(await dropletNow(read, 'k', 7, NOW)).toEqual({ cpu: 57, ram: 75 });
	});

	it('answers nothing it cannot work out', async () => {
		expect(await dropletNow(reads(null, null, null), 'k', 7, NOW)).toEqual({ cpu: null, ram: null });
		const one = answer([mode('idle', [[3, '160']])]);
		expect(await dropletNow(reads(one, answer([]), answer([{ values: [[3, '0']] }])), 'k', 7, NOW)).toEqual({
			cpu: null,
			ram: null,
		});
		const still = answer([
			mode('user', [
				[2, '5'],
				[3, '5'],
			]),
		]);
		expect(
			await dropletNow(
				reads(still, answer([{ values: [[3, '10']] }]), answer([{ values: [[3, '0']] }])),
				'k',
				7,
				NOW,
			),
		).toEqual({ cpu: null, ram: null });
	});

	it('counts a droplet with no idle readings as fully busy, and keeps both figures between 0 and 100', async () => {
		const busy = answer([
			mode('user', [
				[2, '5'],
				[3, '15'],
			]),
		]);
		expect(
			await dropletNow(
				reads(busy, answer([{ values: [[3, '-50']] }]), answer([{ values: [[3, '100']] }])),
				'k',
				7,
				NOW,
			),
		).toEqual({ cpu: 100, ram: 100 });
	});
});
