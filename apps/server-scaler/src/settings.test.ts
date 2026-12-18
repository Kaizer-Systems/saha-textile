import { describe, expect, it } from 'vitest';

import { pathsOf, readSettings } from './settings.js';

describe('settings', () => {
	it('reads the defaults, and a blank token as none', () => {
		const settings = readSettings({ OPS_TOKEN: '' });
		expect(settings).toMatchObject({
			HOST_PROC: '/host/proc',
			SCALER_DIR: '/scaler',
			SYSLOG_PORT: 5514,
			OPS_URL: 'http://api:4000',
			EDGE_STATUS_URL: 'http://edge:8090/edge-status',
		});
		expect(settings.OPS_TOKEN).toBeUndefined();
		expect(readSettings({ OPS_TOKEN: 'a'.repeat(32), SYSLOG_PORT: '6514' })).toMatchObject({
			OPS_TOKEN: 'a'.repeat(32),
			SYSLOG_PORT: 6514,
		});
	});

	it('stops on a setting it cannot use', () => {
		expect(() => readSettings({ SYSLOG_PORT: '70000' })).toThrow();
		expect(() => readSettings({ OPS_TOKEN: 'short' })).toThrow();
		expect(() => readSettings({ OPS_URL: 'not an address' })).toThrow();
	});

	it('finds every file from the folders', () => {
		expect(pathsOf({ SCALER_DIR: '/scaler', STATUS_DIR: '/host/status' })).toEqual({
			copies: '/scaler/host/copies.json',
			rules: '/scaler/host/layout.json',
			self: '/scaler/host/self.json',
			results: '/scaler/host/results',
			requests: '/scaler/requests',
			out: '/scaler/out',
			traffic: '/host/status/traffic.json',
			scale: '/host/status/scale.json',
		});
	});
});
