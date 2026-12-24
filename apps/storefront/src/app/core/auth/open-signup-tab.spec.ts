import { locks } from 'node:worker_threads';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { OpenSignupTab } from './open-signup-tab';

/** Two tabs over one lock manager, as two tabs of a browser share theirs. */
const tab = (manager: unknown = locks): OpenSignupTab => {
	vi.stubGlobal('navigator', { locks: manager });
	return new OpenSignupTab();
};

describe('the tabs that show one sign-up', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('runs what ends it for the last tab only', async () => {
		const [first, second, last] = [tab(), tab(), vi.fn()];
		first.hold();
		first.hold();
		second.hold();
		await first.leave(last);
		expect(last).not.toHaveBeenCalled();
		await second.leave(last);
		expect(last).toHaveBeenCalledTimes(1);
	});

	it('no longer counts a tab that let go, which may show it again', async () => {
		const [first, second, last] = [tab(), tab(), vi.fn()];
		first.hold();
		second.hold();
		await second.release();
		await second.release();
		await first.leave(last);
		expect(last).toHaveBeenCalledTimes(1);
		second.hold();
		first.hold();
		await first.leave(last);
		expect(last).toHaveBeenCalledTimes(1);
		await second.release();
	});

	it('ends it at once in a browser that has no locks', () => {
		const [only, last] = [tab(null), vi.fn()];
		only.hold();
		void only.leave(last);
		expect(last).toHaveBeenCalledTimes(1);
	});

	it('ends it when the browser refuses the lock', async () => {
		const [only, last] = [tab({ request: () => Promise.reject(new DOMException('no', 'SecurityError')) }), vi.fn()];
		only.hold();
		await only.leave(last);
		expect(last).toHaveBeenCalledTimes(1);
	});
});
