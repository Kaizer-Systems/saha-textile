import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { codesGivenBy, judge, plainCodes, refusalsThrown, serviceFiles } from './check-refusal-words.mjs';

/**
 * The refusal-words guard: which codes it reads out of a service (a helper's own parameter, a type that lists its
 * answers, a code another file decides), and what it says of each. The services here are written into a folder of the
 * test's own.
 */
const root = mkdtempSync(join(tmpdir(), 'refusal-words-'));
after(() => rmSync(root, { recursive: true, force: true }));

const FILES = {
	'apps/api/tsconfig.json': '{ "compilerOptions": { "strict": true, "target": "es2022", "module": "esnext" } }',
	'packages/core-domain/src/index.ts': 'export {};',
	'packages/core-domain/src/bank/rules.ts': `
		export function ruleProblem(words: string[]): string | null {
			const problems: string[] = [];
			if (!words.length) return 'rule_needs_words';
			if (words.length > 9) problems.push('rule_too_long');
			return problems[0] ?? null;
		}
		export function read(text: string) {
			if (!text) throw new Error('file_unreadable');
		}`,
	'apps/api/src/ledger/accounts-refusal.ts': `
		export class ConflictException { constructor(readonly body: unknown) {} }
		export const accountsRefusal = (code: string) => ({ issues: [{ code }] });`,
	'apps/api/src/banks/banks.service.ts': `
		import { accountsRefusal, ConflictException } from '../ledger/accounts-refusal';
		const refuse = (code: string) => new ConflictException(accountsRefusal(code));
		type Problem = 'payout_empty' | 'payout_negative';
		declare const problem: Problem | null;
		declare const typed: string;
		interface Refusal<Code extends string> { code: Code; detail: string }
		const refusalIssue = (code: string, message: string) => ({ code, message });
		const refuseProblem = <Code extends string>(wrong: Refusal<Code>) =>
			new ConflictException({ issues: [refusalIssue(wrong.code, wrong.detail)] });
		declare function lineProblem(): Refusal<'line_empty' | 'line_twice'> | null;
		export class BanksService {
			one(off: boolean) {
				throw refuse(off ? 'account_off' : 'account_unknown');
			}
			payout() {
				if (problem) throw refuse(problem);
			}
			used(reasons: string) {
				throw new ConflictException(accountsRefusal(\`account_in_use:\${reasons}\`));
			}
			line() {
				const wrong = lineProblem();
				if (wrong) throw refuseProblem(wrong);
			}
			rows() {
				return [refusalIssue('row_needs_price', 'In English')];
			}
			rule() {
				throw refuse(typed);
			}
			old() {
				throw new ConflictException('entry_not_found');
			}
			bare() {
				throw new ConflictException({ code: 'receipt_missing', message: 'In English' });
			}
		}`,
	'apps/api/src/main.ts': 'export {};',
	'apps/api/src/banks/banks.service.test.ts': 'export {};',
	'apps/admin/src/app/bank.ts': `
		export const LISTED = new Set(['account_off', 'account_in_use', 'rule_needs_words', 'rule_too_long', 'line_empty', 'line_twice', 'row_needs_price']);
		export const NAMED = { account_unknown: 'account_gone' };`,
};
for (const [file, text] of Object.entries(FILES)) {
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), text);
}

const files = serviceFiles(root);
const thrown = refusalsThrown(files, root);
const RULE = { from: ['packages/core-domain/src/bank/rules.ts#ruleProblem'] };
const SCREEN = {
	file: 'banks/',
	prefix: 'bank_',
	listed: ['apps/admin/src/app/bank.ts', 'LISTED'],
	named: ['apps/admin/src/app/bank.ts', 'NAMED'],
};
const said = (keys) => Object.fromEntries(keys.map((key) => [key, 'words']));
const EVERY = [
	'account_gone',
	'bank_account_off',
	'bank_account_in_use',
	'bank_payout_empty',
	'bank_payout_negative',
	'bank_rule_needs_words',
	'bank_rule_too_long',
	'bank_line_empty',
	'bank_line_twice',
	'bank_row_needs_price',
];
const judged = (more = {}) =>
	judge(thrown, {
		root,
		screens: [SCREEN],
		elsewhere: { 'banks/banks.service.ts#rule': RULE },
		words: [said(EVERY), said(EVERY)],
		...more,
	});
const problems = (list) => list.filter((one) => one.problem).map(({ code, problem }) => [code, problem]);

describe('what the guard reads', () => {
	test('every folder of the API is read, with no list to forget one in; tests are left out', () => {
		assert.deepEqual(files, [
			'apps/api/src/banks/banks.service.ts',
			'apps/api/src/ledger/accounts-refusal.ts',
			'apps/api/src/main.ts',
		]);
	});

	test('a code handed to a helper by itself or in a problem, every answer of a type, and a code before its value', () => {
		assert.deepEqual(
			thrown.map(({ by, code }) => [by, code]),
			[
				['one', 'account_off'],
				['one', 'account_unknown'],
				['payout', 'payout_empty'],
				['payout', 'payout_negative'],
				['used', 'account_in_use:{}'],
				['line', 'line_empty'],
				['line', 'line_twice'],
				['rows', 'row_needs_price'],
				['rule', null],
			],
		);
	});

	test('a code another file decides: returned, collected in a list, or thrown', () => {
		assert.deepEqual(codesGivenBy(RULE.from[0], root), ['rule_needs_words', 'rule_too_long']);
		assert.deepEqual(codesGivenBy('packages/core-domain/src/bank/rules.ts#read', root), ['file_unreadable']);
	});

	test('a code thrown as plain text or as a bare { code } never reaches a screen', () => {
		assert.deepEqual(
			plainCodes(files, root).map(({ code, problem }) => [code, problem]),
			[
				['entry_not_found', 'not-sent'],
				['receipt_missing', 'not-sent'],
			],
		);
	});
});

describe('what the guard says', () => {
	test('a code whose words are there but which its screen does not list is named', () => {
		assert.deepEqual(problems(judged()), [
			['payout_empty', 'not-listed'],
			['payout_negative', 'not-listed'],
		]);
	});

	test('a reason named with its code in the screen’s own map is said by it; any other reason of the code by the code', () => {
		const list = 'apps/admin/src/app/till.ts';
		mkdirSync(dirname(join(root, list)), { recursive: true });
		writeFileSync(
			join(root, list),
			"export const TILL_NAMED = { 'line_problem:out_of_stock': 'till_sold_out', unavailable: 'till_unavailable' };",
		);
		const screens = [{ file: 'banks/', prefix: 'bank_', named: [list, 'TILL_NAMED'] }];
		const keys = [
			'line_problem:out_of_stock',
			'line_problem:out_of_stock:{}',
			'line_problem:{}',
			'unavailable',
		].map(
			(code) =>
				judge([{ file: 'banks/banks.service.ts', by: 'one', line: 1, code }], {
					root,
					screens,
					words: [said([])],
				})[0].key,
		);
		assert.deepEqual(keys, ['till_sold_out', 'till_sold_out', 'bank_line_problem', 'till_unavailable']);
	});

	test('a code said with the words of the screen beside it needs no place on the screen’s own list', () => {
		const refusal = { file: 'banks/banks.service.ts', by: 'one', line: 1, code: 'box_closed' };
		const of = (words) =>
			judge([refusal], { root, screens: [{ ...SCREEN, also: 'box_' }], words: [said(words)] })[0];
		assert.equal(of(['box_box_closed']).problem, null);
		assert.equal(of(['bank_box_closed']).problem, 'not-listed');
	});

	test('a code its screen answers with more than one line of words, or with none, needs no key; any other still does', () => {
		const screens = [{ file: 'banks/', prefix: 'bank_', without: ['price_moved'] }];
		const of = (code) =>
			judge([{ file: 'banks/banks.service.ts', by: 'one', line: 1, code }], {
				root,
				screens,
				words: [said([])],
			})[0];
		assert.deepEqual([of('price_moved').key, of('price_moved').problem], [null, null]);
		assert.equal(of('price_gone').problem, 'no-words');
	});

	test('a step that is closed is said by its reason, the value of its code', () => {
		const screens = [{ file: 'banks/', prefix: 'bank_why_', strip: /^bank_[a-z]+_closed:/, also: 'bank_problem_' }];
		const words = [said(['bank_why_too_late', 'bank_problem_gone'])];
		const of = (code) =>
			judge([{ file: 'banks/banks.service.ts', by: 'one', line: 1, code }], { root, screens, words })[0];
		assert.deepEqual(
			[of('bank_extend_closed:too_late').key, of('bank_extend_closed:too_late').problem],
			['bank_why_too_late', null],
		);
		assert.equal(of('gone').key, 'bank_problem_gone');
		assert.equal(of('bank_extend_closed:too_early').problem, 'no-words');
	});

	test('a code with words in one language only has no words', () => {
		const { listed: _listed, ...screen } = SCREEN;
		const without = EVERY.filter((key) => key !== 'bank_account_off');
		assert.deepEqual(problems(judged({ screens: [screen], words: [said(EVERY), said(without)] })), [
			['account_off', 'no-words'],
		]);
	});

	test('a code that can not be read, and a file no screen shows, are named', () => {
		const { listed: _listed, ...screen } = SCREEN;
		assert.deepEqual(problems(judged({ screens: [screen], elsewhere: {} })), [['typed', 'unreadable']]);
		assert.deepEqual(new Set(judged({ screens: [] }).map((one) => one.problem)), new Set(['no-screen']));
	});

	test('a pop-up with a prefix of its own falls back on the words every page of its area shares', () => {
		const { listed: _listed, ...screen } = SCREEN;
		const own = said([...EVERY.filter((key) => key !== 'bank_account_off'), 'area_account_off']);
		const asked = (also) => judged({ screens: [{ ...screen, ...also }], words: [own, own] });
		assert.deepEqual(problems(asked({})), [['account_off', 'no-words']]);
		assert.deepEqual(problems(asked({ also: 'area_' })), []);
		assert.equal(asked({ also: 'area_' }).find(({ code }) => code === 'payout_empty')?.key, 'bank_payout_empty');
	});

	test('a refusal the shop shows is looked up in the shop’s own words', () => {
		const { listed: _listed, ...screen } = SCREEN;
		mkdirSync(join(root, 'apps/storefront'), { recursive: true });
		const shop = (lang) => `apps/storefront/${lang}.json`;
		writeFileSync(join(root, shop('en')), JSON.stringify(said(EVERY)));
		writeFileSync(join(root, shop('bn')), JSON.stringify(said(EVERY.filter((key) => key !== 'bank_account_off'))));
		const one = judged({ screens: [{ ...screen, words: [shop('en'), shop('bn')] }], words: [said([]), said([])] });
		assert.deepEqual(problems(one), [['account_off', 'no-words']]);
		assert.deepEqual(one.find(({ problem }) => problem)?.words, [shop('en'), shop('bn')]);
	});

	test("a refusal of an order's papers has the words every order page has for it", () => {
		const keyOf = (code, words = []) => {
			const refusal = { file: 'banks/banks.service.ts', by: 'one', line: 1, code };
			const screens = [{ file: 'banks/', prefix: 'ord_', papers: true }];
			return judge([refusal], { root, screens, words: [said(words)] })[0].key;
		};
		assert.deepEqual(
			[
				'invoice_problem:hsn_missing{}',
				'credit_note_problem:past_deadline',
				'credit_note_refund_undo_refused:went_out',
				'return_changed',
				'payment_dispute_changed',
				'nothing_to_refund',
				'set_off_unavailable',
				'order_line_missing:{}',
			].map((code) => keyOf(code)),
			[
				'inv_problem_hsn_missing',
				'ret_problem_past_deadline',
				'cn_undo_problem_went_out',
				'ret_problem_return_changed',
				'ret_problem_payment_dispute_changed',
				'rf_problem_nothing_to_refund',
				'rf_problem_set_off_unavailable',
				'ord_order_line_missing',
			],
		);
		assert.equal(keyOf('return_changed', ['ord_return_changed']), 'ord_return_changed');
	});

	test("the books' own refusals have their words on every screen", () => {
		const refusal = { file: 'banks/banks.service.ts', by: 'one', line: 1, code: 'voucher_problem:period_locked' };
		const of = (words) => judge([refusal], { root, screens: [SCREEN], words: [said(words)] })[0];
		assert.equal(of(['accounts_problem_period_locked']).problem, null);
		assert.deepEqual([of([]).key, of([]).problem], ['accounts_problem_period_locked', 'no-words']);
	});
});
