import { describe, expect, it } from 'vitest';

import { JobsPausedNotice, JobsPausedRequest } from '../src/ops';
import { JobsPausedSetting, SITE_SETTING_SCHEMAS } from '../src/site-settings';

/** The "background jobs paused" notice during a Redis move (round-7 brief part F). */
describe('the jobs-paused notice', () => {
	it('lasts 10 seconds to an hour, in whole seconds', () => {
		expect(JobsPausedRequest.parse({ seconds: 300 })).toEqual({ seconds: 300 });
		for (const seconds of [9, 3601, 12.5, '60'])
			expect(JobsPausedRequest.safeParse({ seconds }).success).toBe(false);
	});

	it('answers until when and how many seconds are left, or nothing while the jobs run', () => {
		expect(JobsPausedNotice.parse({ pausedUntil: '2026-12-07T10:05:00.000Z', secondsLeft: 60 }).secondsLeft).toBe(
			60,
		);
		expect(JobsPausedNotice.parse({ pausedUntil: null, secondsLeft: 0 }).pausedUntil).toBeNull();
		expect(JobsPausedNotice.safeParse({ pausedUntil: 'soon', secondsLeft: 60 }).success).toBe(false);
		expect(JobsPausedNotice.safeParse({ pausedUntil: null, secondsLeft: -1 }).success).toBe(false);
	});

	it('is kept as a site setting, never in Redis', () => {
		expect(SITE_SETTING_SCHEMAS['ops.jobsPaused']).toBe(JobsPausedSetting);
		const at = '2026-12-07T10:00:00.000Z';
		expect(JobsPausedSetting.parse({ pausedUntil: null, changedAt: at })).toEqual({
			pausedUntil: null,
			changedAt: at,
		});
		expect(JobsPausedSetting.safeParse({ pausedUntil: at }).success).toBe(false);
	});
});
