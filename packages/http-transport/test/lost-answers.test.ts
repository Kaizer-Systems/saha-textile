import { describe, expect, it } from 'vitest';

import { type CallRoutes, LostAnswers, type LostCode, gotNoAnswer, lostCodeOf } from '../src/lost-answers.js';

const API = 'https://api.example.test/api';
const ROUTES: CallRoutes = {
	once: ['POST /admin/suppliers', 'POST /admin/orders/:id/comments'],
	again: ['POST /admin/orders/cart', 'POST /auth/admin/login'],
	sends: ['POST /admin/events/:id/test-message'],
};
const NOTHING = { status: 0, error: new TypeError('Failed to fetch') };
const refusal = (code: string, status = 409, params?: Record<string, unknown>) => ({
	status,
	error: {
		error: { code: 'conflict', message: 'Refused.', issues: [{ path: ['request'], code, message: code, params }] },
	},
});

/** One tab: its calls, and a window that can be left and come back to. */
function tab(api = API) {
	const listeners = new Map<string, () => void>();
	const calls = new LostAnswers(ROUTES, () => api, {
		addEventListener: (event, listener) => void listeners.set(event, listener),
	});
	const made = (method: string, path: string, body: unknown = null) => ({ method, url: `${API}${path}`, body });
	return {
		calls,
		made,
		fire: (event: 'pagehide' | 'pageshow') => listeners.get(event)?.(),
		lose: (method: string, path: string, body?: unknown): LostCode | null =>
			calls.failed(made(method, path, body), NOTHING),
	};
}

describe('what counts as no answer', () => {
	it.each([
		['no connection', NOTHING],
		['an old browser’s event', { status: 0, error: { type: 'error' } }],
		['a time-out', { status: 0, error: Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }) }],
		['a proxy’s page', { status: 502, error: '<html>Bad gateway</html>' }],
		['a gateway with nothing in it', { status: 503, error: null }],
		['the network in front of a gateway', { status: 522, error: '<html>Connection timed out</html>' }],
		['a gateway’s own JSON', { status: 504, error: { message: 'upstream timed out' } }],
		['a gateway whose error is a word', { status: 504, error: { error: 'timeout' } }],
		['a gateway whose error says nothing of ours', { status: 504, error: { error: { status: 504 } } }],
	])('%s', (_name, failure) => {
		expect(gotNoAnswer(failure)).toBe(true);
	});

	it.each([
		['a refusal', refusal('stale_revision')],
		['our API that says a part of it is off', refusal('search_unavailable', 503)],
		['our API that says so with issues alone', { status: 503, error: { error: { issues: [] } } }],
		['a fault of our API', { status: 500, error: 'Internal error' }],
		['a server that refuses the protocol', { status: 505, error: null }],
		['a call the page ended', { status: 0, error: Object.assign(new Error('aborted'), { name: 'AbortError' }) }],
	])('not %s', (_name, failure) => {
		expect(gotNoAnswer(failure)).toBe(false);
	});
});

describe('what the page says of it', () => {
	it.each<[string, string, string, unknown, LostCode]>([
		['a form with a key', 'POST', '/admin/suppliers', { legalName: 'Shantipur Looms' }, 'no_answer_once'],
		['a button with a key', 'POST', '/admin/orders/ord_1/comments', null, 'no_answer_once'],
		['a trial run of it', 'POST', '/admin/suppliers', { legalName: 'x', dryRun: true }, 'no_answer_again'],
		['the save after it', 'POST', '/admin/suppliers', { legalName: 'x', dryRun: false }, 'no_answer_once'],
		['a changed record', 'PUT', '/admin/suppliers/sup_1', { legalName: 'Looms', revision: 3 }, 'no_answer_save'],
		[
			'a record taken off with its reason',
			'DELETE',
			'/admin/suppliers/sup_1',
			{ reason: 'Twice' },
			'no_answer_save',
		],
		['rows put in another order', 'PUT', '/admin/banners/order', ['ban_2', 'ban_1'], 'no_answer_save'],
		['a file', 'PUT', '/admin/signature', new Blob(['x']), 'no_answer_save'],
		['plain text', 'PUT', '/admin/note', 'Call them on Monday', 'no_answer_save'],
		['a switch by itself', 'PUT', '/admin/switch', { on: false, revision: 3, until: null }, 'no_answer_again'],
		['a switch beside what was typed', 'PUT', '/admin/switch', { on: false, note: 'Shut' }, 'no_answer_save'],
		['a list', 'GET', '/admin/suppliers?q=looms', null, 'no_answer_again'],
		['a question', 'POST', '/admin/orders/cart', { lines: [1] }, 'no_answer_again'],
		['a sign-in', 'POST', '/auth/admin/login', { email: 'a@example.test' }, 'no_answer_again'],
		['a removal', 'DELETE', '/admin/suppliers/sup_1', null, 'no_answer_again'],
		['a button by itself', 'POST', '/admin/fx/fetch-now', {}, 'no_answer_again'],
		['a button that sends nothing at all', 'POST', '/admin/fx/fetch-now', undefined, 'no_answer_again'],
		['a button with an empty list', 'POST', '/admin/fx/fetch-now', [], 'no_answer_again'],
		['a button with an empty text', 'POST', '/admin/fx/fetch-now', '', 'no_answer_again'],
		[
			'a button that names only its copy',
			'POST',
			'/admin/orders/ord_1/approve',
			{ revision: 3, expectedUpdatedAt: '2027-01-02', requestKey: 'k', note: null, reason: undefined },
			'no_answer_again',
		],
		['a message', 'POST', '/admin/events/evt_1/test-message', {}, 'no_answer_sent'],
	])('%s', (_name, method, path, body, code) => {
		expect(tab().lose(method, path, body)).toBe(code);
	});

	it('says "try again" about an address that isn’t ours', () => {
		const { calls } = tab();
		const call = { method: 'PUT', url: 'https://files.example.test/admin/suppliers', body: { a: 1 } };
		expect(calls.failed(call, NOTHING)).toBe('no_answer_again');
	});

	it('reads our address with or without a slash at its end', () => {
		expect(tab(`${API}/`).lose('POST', '/admin/suppliers', { a: 1 })).toBe('no_answer_once');
	});

	it('says nothing of a refusal, or of a call the page ended', () => {
		const { calls, made } = tab();
		expect(calls.failed(made('PUT', '/admin/suppliers/sup_1', { a: 1 }), refusal('stale_revision'))).toBeNull();
		const ended = { status: 0, error: { name: 'AbortError' } };
		expect(calls.failed(made('GET', '/admin/suppliers'), ended)).toBeNull();
	});

	it('says nothing of the calls that end because the person leaves, and speaks again when they come back', () => {
		const { calls, fire, lose } = tab();
		expect(calls.isLeaving).toBe(false);
		fire('pagehide');
		expect(calls.isLeaving).toBe(true);
		expect(lose('POST', '/admin/suppliers', { a: 1 })).toBeNull();
		fire('pageshow');
		expect(calls.isLeaving).toBe(false);
		expect(lose('POST', '/admin/suppliers', { a: 1 })).toBe('no_answer_once');
	});

	it('works on a server, which has no window', () => {
		const calls = new LostAnswers(ROUTES, () => API);
		expect(calls.failed({ method: 'GET', url: `${API}/a`, body: null }, NOTHING)).toBe('no_answer_again');
	});
});

describe('a save refused after an earlier press got no answer', () => {
	const SUPPLIER = '/admin/suppliers/sup_1';
	const typed = { legalName: 'Looms', revision: 3 };

	/** The save gets no answer, something happens, and it is refused. */
	function pressedAgain(
		refused: { status: number; error: unknown },
		between: (one: ReturnType<typeof tab>) => void = () => undefined,
	): LostCode | null {
		const one = tab();
		one.lose('PUT', SUPPLIER, typed);
		between(one);
		return one.calls.failed(one.made('PUT', SUPPLIER, typed), refused);
	}

	it.each(['stale_revision', 'stale_version', 'voucher_changed'])('says the change may be its own: %s', (code) => {
		expect(pressedAgain(refusal(code))).toBe('changed_after_no_answer');
	});

	it('also when the person is the one the API names', () => {
		const you = { changedBy: 'Moulik', changedByYou: 1 };
		expect(pressedAgain(refusal('stale_revision', 409, you))).toBe('changed_after_no_answer');
	});

	it('leaves the refusal its own words when it is about another person, or about something else', () => {
		expect(pressedAgain(refusal('stale_revision', 409, { changedBy: 'Rina', changedByYou: 0 }))).toBeNull();
		expect(pressedAgain(refusal('supplier_has_bills'))).toBeNull();
		expect(pressedAgain(refusal('voucher_changed', 422))).toBeNull();
		expect(pressedAgain({ status: 409, error: 'Conflict' })).toBeNull();
		expect(pressedAgain({ status: 409, error: { error: { code: 'conflict', issues: [] } } })).toBeNull();
		expect(pressedAgain({ status: 409, error: { error: { issues: [{ code: 7 }] } } })).toBeNull();
	});

	it('reads a code that came as the message', () => {
		const sentence = { error: { code: 'conflict', issues: [{ message: 'voucher_changed' }] } };
		expect(pressedAgain({ status: 409, error: sentence })).toBe('changed_after_no_answer');
	});

	it('asks for the same address whatever its question mark says', () => {
		const { calls, lose, made } = tab();
		lose('PUT', `${SUPPLIER}?from=list`, typed);
		expect(calls.failed(made('PUT', SUPPLIER, typed), refusal('stale_revision'))).toBe('changed_after_no_answer');
	});

	it('is said once: any answer ends the memory', () => {
		const stale = refusal('stale_revision');
		const done = ({ calls, made }: ReturnType<typeof tab>) => calls.answered(made('PUT', SUPPLIER, typed));
		expect(pressedAgain(stale, done)).toBeNull();
		const refusedOnce = ({ calls, made }: ReturnType<typeof tab>) =>
			void calls.failed(made('PUT', SUPPLIER, typed), refusal('supplier_has_bills'));
		expect(pressedAgain(stale, refusedOnce)).toBeNull();
		expect(pressedAgain(stale, ({ calls }) => calls.pageChanged())).toBeNull();
	});

	it('keeps through an answer from another address and a call the page ended', () => {
		const stale = refusal('stale_revision');
		const elsewhere = ({ calls, made }: ReturnType<typeof tab>) => {
			calls.answered(made('GET', SUPPLIER));
			calls.failed(made('PUT', SUPPLIER, typed), { status: 0, error: { name: 'AbortError' } });
		};
		expect(pressedAgain(stale, elsewhere)).toBe('changed_after_no_answer');
	});

	it('is not said about a save that names no copy: a price changed, and nobody saved over anybody', () => {
		const { calls, lose, made } = tab();
		lose('POST', '/admin/counter/sales', { lines: [1] });
		lose('POST', '/admin/fx/fetch-now');
		const sale = made('POST', '/admin/counter/sales', { lines: [1] });
		expect(calls.failed(sale, refusal('counter_price_changed'))).toBeNull();
	});

	it('remembers only saves over a copy, and nothing of what they held', () => {
		const { calls, lose } = tab();
		lose('GET', '/admin/suppliers');
		lose('POST', '/admin/suppliers', { legalName: 'Looms' });
		lose('PUT', `${SUPPLIER}?q=typed`, { legalName: 'Shantipur Looms', revision: 3 });
		expect([...(calls as unknown as { unanswered: Set<string> }).unanswered]).toEqual([`PUT ${API}${SUPPLIER}`]);
	});
});

describe('the code beside an error', () => {
	it('is read from the error itself', () => {
		expect(lostCodeOf({ ...NOTHING, lostCode: 'no_answer_once' })).toBe('no_answer_once');
	});

	it.each([NOTHING, null, undefined, 'text'])('is null when there is none: %s', (error) => {
		expect(lostCodeOf(error)).toBeNull();
	});
});
