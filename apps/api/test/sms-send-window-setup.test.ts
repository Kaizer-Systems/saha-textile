import { COUNTRY_HOLIDAYS, COUNTRY_TIME_ZONE_ADDITIONS, PROMOTIONAL_SMS_HOURS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { SmsSendWindowSetup } from '../src/events/sms-send-window.setup';
import type { StartupTaskDefinition } from '../src/infra/cluster/startup-tasks';

/** The offer SMS window's data, loaded at every start in every copy (owner, 24 Dec 2026). */
function setup() {
	const zones = {
		zonesOf: vi.fn(),
		refreshFromTz: vi.fn(async () => 245),
		addMissing: vi.fn(async () => 3),
		setAdded: vi.fn(),
	};
	const hours = { list: vi.fn(), stored: vi.fn(), seed: vi.fn(async () => 2), save: vi.fn() };
	const holidays = { holidaysOf: vi.fn(), holidaysIn: vi.fn(), seed: vi.fn(async () => 123) };
	const tz = {
		countryZones: () => ({
			version: '2026b',
			source: 'IANA tz data 2026b',
			countries: [{ country: 'IN', zones: ['Asia/Calcutta'] }],
		}),
	};
	const startup = { register: vi.fn() };
	const service = new SmsSendWindowSetup(zones, hours, holidays, tz, startup as never);
	return { zones, hours, holidays, startup, service };
}

describe('the offer SMS window’s start-up work', () => {
	it('registers the zone table as versioned and the starting hours as keyed, each running its own step', async () => {
		const { startup, service, zones, hours, holidays } = setup();
		service.onModuleInit();
		const tasks = startup.register.mock.calls.map(([task]) => task as StartupTaskDefinition);
		expect(tasks.map(({ name, safeTwice }) => [name, safeTwice])).toEqual([
			['country-time-zones', 'versioned'],
			['promotional-sms-hours', 'keyed'],
		]);
		const context = { releaseId: 'release-1', signal: new AbortController().signal };
		expect(await tasks[0]?.run(context)).toBe('1 countries in tz data 2026b: 245 rows written, 3 added by hand');
		expect(await tasks[1]?.run(context)).toBe('2 sending-hours entries and 123 public holidays added');
		expect(zones.refreshFromTz).toHaveBeenCalledWith(
			'2026b',
			'IANA tz data 2026b',
			[{ country: 'IN', zones: ['Asia/Calcutta'] }],
			expect.any(String),
		);
		expect(zones.addMissing).toHaveBeenCalledWith(COUNTRY_TIME_ZONE_ADDITIONS, expect.any(String));
		expect(hours.seed).toHaveBeenCalledWith(PROMOTIONAL_SMS_HOURS);
		expect(holidays.seed).toHaveBeenCalledWith(COUNTRY_HOLIDAYS);
	});

	it('stamps the rows with the moment given, and registers nothing without the registry (a script)', async () => {
		const { zones, hours, holidays, service } = setup();
		await service.loadZones(new Date('2026-12-24T00:00:00.000Z'));
		expect(zones.refreshFromTz).toHaveBeenCalledWith(
			'2026b',
			'IANA tz data 2026b',
			expect.any(Array),
			'2026-12-24T00:00:00.000Z',
		);
		const bare = new SmsSendWindowSetup(zones, hours, holidays, { countryZones: vi.fn() });
		expect(() => bare.onModuleInit()).not.toThrow();
	});
});
