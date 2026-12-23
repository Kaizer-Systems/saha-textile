import { afterEach, describe, expect, it } from 'vitest';

import { loadEcharts, resetEchartsLoader } from './echarts-loader';

/** ECharts loads on first use (owner, 2026-11-29, Q1), so no other admin page carries it. */

afterEach(() => resetEchartsLoader());

describe('loadEcharts', () => {
	it('loads the library once, with the parts the Insights pictures draw, and hands back init', async () => {
		const first = loadEcharts();
		expect(loadEcharts()).toBe(first);
		const runtime = await first;
		expect(typeof runtime.init).toBe('function');
		expect(loadEcharts()).toBe(first);
	});

	it('loads afresh after being reset', async () => {
		const first = loadEcharts();
		await first;
		resetEchartsLoader();
		const second = loadEcharts();
		expect(second).not.toBe(first);
		expect(typeof (await second).init).toBe('function');
	});
});
