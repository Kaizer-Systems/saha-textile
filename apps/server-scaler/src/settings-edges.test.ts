import { describe, expect, it } from 'vitest';

import { pathsOf, readSettings } from './settings.js';

describe('settings edge cases', () => {
	it.each(['1', '65535', ' 6514 '])('takes the syslog port %j', (port) => {
		expect(readSettings({ SYSLOG_PORT: port }).SYSLOG_PORT).toBe(Number(port));
	});

	it.each(['0', '65536', '-1', '5514.5', 'syslog', ''])('stops on the syslog port %j', (port) => {
		expect(() => readSettings({ SYSLOG_PORT: port })).toThrow();
	});

	it('takes a token of exactly 16 characters and stops on 15', () => {
		expect(readSettings({ OPS_TOKEN: 't'.repeat(16) }).OPS_TOKEN).toBe('t'.repeat(16));
		expect(() => readSettings({ OPS_TOKEN: 't'.repeat(15) })).toThrow();
	});

	it.each(['HOST_PROC', 'HOST_CGROUP', 'SCALER_DIR', 'STATUS_DIR'])(
		'stops on a blank %s rather than falling back to the default',
		(name) => {
			expect(() => readSettings({ [name]: '' })).toThrow();
		},
	);

	it.each(['OPS_URL', 'EDGE_STATUS_URL'])('stops on a blank %s', (name) => {
		expect(() => readSettings({ [name]: '' })).toThrow();
	});

	it('drops settings it does not know, so nothing extra rides along', () => {
		const settings = readSettings({ UNRELATED_SECRET: 'x'.repeat(40) });
		expect(settings).not.toHaveProperty('UNRELATED_SECRET');
		expect(settings.OPS_TOKEN).toBeUndefined();
	});

	it('finds every file from folders written with a trailing slash', () => {
		const paths = pathsOf({ SCALER_DIR: '/opt/saha-textile/scaler/', STATUS_DIR: '/opt/saha-textile/status/' });
		expect(paths.copies).toBe('/opt/saha-textile/scaler/host/copies.json');
		expect(paths.requests).toBe('/opt/saha-textile/scaler/requests');
		expect(paths.scale).toBe('/opt/saha-textile/status/scale.json');
	});
});
