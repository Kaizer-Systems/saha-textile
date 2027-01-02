import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import {
	checkSentences,
	codesGivenBy,
	ELSEWHERE,
	goneFromPages,
	judge,
	notAllowed,
	plainCodes,
	plainSentences,
	refusalsThrown,
	requestChecks,
	SAID,
	SAID_BY_PAGE,
	serviceFiles,
	SHOP_WORDS,
	WORDS,
} from './check-refusal-words.mjs';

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
		}
		export function lineProblems(gone: string[], empty: boolean): string[] {
			const own = !empty ? [] : gone.length ? ['lines_mixed'] : ['lines_empty'];
			return [...gone.map((key) => \`line_gone:\${key}\`), ...own];
		}
		export function unknownProblems(rows: { code: string }[]) {
			return rows.map(({ code }) => code);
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
const writeIn = (folder, all) => {
	for (const [file, text] of Object.entries(all)) {
		mkdirSync(dirname(join(folder, file)), { recursive: true });
		writeFileSync(join(folder, file), text);
	}
};
writeIn(root, FILES);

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

describe('the refusals of sign-in and of the Media pages', () => {
	const own = mkdtempSync(join(tmpdir(), 'refusal-makers-'));
	after(() => rmSync(own, { recursive: true, force: true }));
	writeIn(own, {
		'apps/api/tsconfig.json': FILES['apps/api/tsconfig.json'],
		'packages/core-domain/src/index.ts': 'export {};',
		'apps/api/src/media/refusals.ts': `
			export const domainRefusal = (code: string, message: string) => ({ issues: [{ code, message }] });
			export const mediaRefusal = (status: number, code: string, message: string) => ({ status, issues: [{ code, message }] });`,
		'apps/api/src/media/media.service.ts': `
			import { domainRefusal, mediaRefusal } from './refusals';
			class SignupError extends Error {
				constructor(readonly code: 'code_wrong' | 'code_late') { super(code); }
			}
			export class MediaService {
				zip() { throw mediaRefusal(422, 'zip_empty', 'In English'); }
				private refuse(error: unknown): never {
					if (error instanceof SignupError) throw domainRefusal(error.code, 'In English');
					throw error;
				}
				finish() {
					try { this.zip(); } catch (error) { this.refuse(error); }
				}
			}`,
	});

	test('a code is read at its own place among the arguments, and a caught error by its class', () => {
		const read = refusalsThrown(serviceFiles(own), own).map(({ by, code }) => [by, code]);
		assert.deepEqual(read, [
			['zip', 'zip_empty'],
			['refuse', 'code_wrong'],
			['refuse', 'code_late'],
		]);
	});
});

describe('a refusal written by hand', () => {
	const own = mkdtempSync(join(tmpdir(), 'refusal-by-hand-'));
	after(() => rmSync(own, { recursive: true, force: true }));
	writeIn(own, {
		'apps/api/tsconfig.json': FILES['apps/api/tsconfig.json'],
		'packages/core-domain/src/index.ts': 'export {};',
		'apps/api/src/shops/shops.service.ts': `
			class RefusedException { constructor(readonly body: unknown) {} }
			type Gap = 'name_empty' | 'pin_empty';
			type Use = { reason: 'in_use'; part: 'till' | 'web' };
			const NEEDED = 'day_needed';
			const MORE = { params: { most: 9 } };
			declare const typed: string;
			declare const day: string;
			declare const extra: string[];
			declare const ctx: { addIssue(issue: object): void };
			declare function gaps(): Gap[];
			declare function rows(): { field: string; problem: 'mobile_wrong' | 'pin_wrong' }[];
			declare function uses(): Use[];
			const refuse = (path: string, message: string, code: string) =>
				new RefusedException({ issues: [{ path, message, code }] });
			const refuseAll = (codes: readonly string[]) =>
				new RefusedException({ issues: codes.map((code) => ({ path: [code], message: code, code })) });
			export class ShopsService {
				one() { throw new RefusedException({ issues: [{ path: 'a', message: 'In English', code: 'shop_shut', ...MORE }] }); }
				helper() { throw refuse('a', 'In English', 'shop_gone'); }
				pushed() {
					const issues: object[] = [];
					issues.push({ path: 'a', message: 'In English', code: 'shop_twice' });
					throw new RefusedException({ issues });
				}
				row() {
					throw new RefusedException({
						issues: rows().map((row) => ({ path: row.field, message: row.problem, code: row.problem })),
					});
				}
				list() {
					const problems = [...gaps(), ...(day ? [] : [NEEDED])];
					if (problems.length) throw refuseAll(problems);
				}
				either() { throw refuseAll((day ? gaps() : ['shop_old'])); }
				made() { throw refuseAll(uses().map((use) => \`shop_\${use.reason}:\${use.part}\`)); }
				plain() { throw refuseAll(extra); }
				loose() { throw refuseAll(typed as never); }
				log() {
					ctx.addIssue({ path: 'a', message: 'In English', code: 'custom' });
					return [{ path: 'a', message: 'In English', code: 'logged', ok: false }, { message: 'In English', code: 'no_path' }];
				}
			}`,
	});

	test('by its code, a helper’s argument, the row of a list, and each answer of a list of codes', () => {
		const read = refusalsThrown(serviceFiles(own), own).map(({ by, code }) => [by, code]);
		assert.deepEqual(read, [
			['one', 'shop_shut'],
			['helper', 'shop_gone'],
			['pushed', 'shop_twice'],
			['row', 'mobile_wrong'],
			['row', 'pin_wrong'],
			['list', 'name_empty'],
			['list', 'pin_empty'],
			['list', 'day_needed'],
			['either', 'name_empty'],
			['either', 'pin_empty'],
			['either', 'shop_old'],
			['made', 'shop_in_use:till'],
			['made', 'shop_in_use:web'],
			['plain', null],
			['loose', null],
		]);
	});
});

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
		assert.deepEqual(codesGivenBy('packages/core-domain/src/bank/rules.ts#lineProblems', root), [
			'line_gone:{}',
			'lines_mixed',
			'lines_empty',
		]);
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

/** A second workspace: refusals said as sentences, the lists of what every page says, and request checks. */
const shared = mkdtempSync(join(tmpdir(), 'refusal-words-shared-'));
after(() => rmSync(shared, { recursive: true, force: true }));
const SHARED_WORDS = { refused_shop_gone: 'words', refused_web_address_shape: 'words' };
writeIn(shared, {
	'apps/api/tsconfig.json': FILES['apps/api/tsconfig.json'],
	'apps/api/src/ledger/accounts-refusal.ts': FILES['apps/api/src/ledger/accounts-refusal.ts'],
	'apps/api/src/shops/shops.service.ts': `
		import { accountsRefusal, ConflictException } from '../ledger/accounts-refusal';
		const SAID: string = 'Kept in a constant';
		declare const name: string;
		declare const either: { issues: object[] } | { message: string };
		export class ShopsService {
			constructor(open: boolean) {
				if (!open) throw new ConflictException('The shop is shut');
			}
			save() {
				throw new ConflictException(\`No shop named \${name}\`);
			}
			readonly remove = () => {
				throw new ConflictException(SAID);
			};
			open() {
				throw new ConflictException();
			}
			shut() {
				throw new ConflictException({ message: 'In English' });
			}
			some() {
				throw new ConflictException(either);
			}
			coded() {
				throw new ConflictException({ ...accountsRefusal('shop_shut'), at: 1 });
			}
		}
		new ConflictException('Outside any function');`,
	[SAID.admin[0]]:
		"export const SAID_REFUSALS = new Set(['shop_gone', 'web_address_shape', 'word_missing']);\nexport const SAID_NAMED = { shop_lost: 'refused_shop_gone' };",
	[SAID.shop[0]]:
		"export const SAID_REFUSALS = new Set(['shop_gone']);\nexport const SAID_NAMED = { pin_gone: 'refused_shop_gone' };",
	[WORDS[0]]: JSON.stringify({ ...SHARED_WORDS, refused_word_missing: 'words' }),
	[WORDS[1]]: JSON.stringify(SHARED_WORDS),
	[SHOP_WORDS[0]]: JSON.stringify({ refused_shop_gone: 'words', refused_word_missing: 'words' }),
	[SHOP_WORDS[1]]: JSON.stringify({ refused_shop_gone: 'words', refused_word_missing: 'words' }),
	'packages/contracts/src/shop.ts': `export const Slug = z.string().min(1).regex(/^[a-z]+$/, 'web_address_shape');
		export const Name = z.string().max(9, { message: 'A name has nine letters' }).refine(Boolean, \`gstin_\${why}\`);
		export const Day = z.string().refine((day) => day, bad ? 'day_wrong' : 'not a day');
		export const Free = z.string().refine((day) => day);`,
	'packages/contracts/src/shop.test.ts': "z.string().max(9, 'In a test');",
});

describe('a refusal said as an English sentence', () => {
	const sentences = plainSentences(serviceFiles(shared), shared);

	test('its text, wherever it is kept, or nothing at all; a refusal with issues or a code is no sentence', () => {
		assert.deepEqual(
			sentences.map(({ file, by, code, problem }) => [file, by, code, problem]),
			[
				['constructor', 'The shop is shut'],
				['save', 'No shop named {}'],
				['remove', '<SAID>'],
				['open', ''],
				['shut', "<{ message: 'In English' }>"],
				['some', '<either>'],
				['', 'Outside any function'],
			].map(([by, code]) => ['shops/shops.service.ts', by, code, 'a-sentence']),
		);
		assert.deepEqual(new Set(sentences.map(({ kind }) => kind)), new Set(['ConflictException']));
	});

	const left = (list) => notAllowed(sentences, list).map(({ by, code, problem }) => [by, code, problem]);
	const reason = 'why it stays';

	test('stays general only by an entry of the list: its file or folder, kind, function and text', () => {
		assert.equal(left({}).length, 7);
		assert.deepEqual(left({ api: [{ kind: 'ConflictException', reason }] }), []);
		assert.deepEqual(left({ api: [{ file: 'shops/', reason }] }), []);
		const one = { file: 'shops/shops.service.ts', by: ['constructor', 'save'], reason };
		assert.deepEqual(
			left({ api: [one, { text: ['', '<SAID>'], reason }] }).map(([by]) => by),
			['shut', 'some', ''],
		);
	});

	test('an entry that nothing needs any more is named, and so is one function of it', () => {
		const all = { kind: 'ConflictException', reason };
		const gone = (entry) => left({ api: [all, entry] }).map(([, code, problem]) => [code, problem]);
		assert.deepEqual(gone({ file: 'shops/shops.service.ts', by: ['save', 'sell'], reason }), [
			['shops/shops.service.ts: sell', 'not-used'],
		]);
		assert.deepEqual(gone({ file: 'till/', text: 'Shut', reason }), [['till/: Shut', 'not-used']]);
		assert.deepEqual(gone({ kind: 'GoneException', reason }), [['every file: GoneException', 'not-used']]);
		assert.deepEqual(gone({ file: 'till/', reason }), [['till/: ', 'not-used']]);
	});
});

describe('a request check', () => {
	test('is read whether it stands as a message or as the last thing given to a step; tests are left out', () => {
		assert.deepEqual(
			requestChecks(shared).map(({ line, code }) => [line, code]),
			[
				[1, 'web_address_shape'],
				[2, 'gstin_{}'],
				[2, 'A name has nine letters'],
				[3, 'day_wrong'],
				[3, 'not a day'],
			],
		);
		assert.deepEqual(requestChecks(root), []);
	});

	test('said as an English sentence is named, unless the list has its text', () => {
		const said = checkSentences(shared);
		assert.deepEqual(
			said.map(({ code, problem }) => [code, problem]),
			[
				['A name has nine letters', 'check-sentence'],
				['not a day', 'check-sentence'],
			],
		);
		const entry = { file: 'shop.ts', texts: ['not a day', 'gone meanwhile'], reason: 'why' };
		assert.deepEqual(
			notAllowed(said, { checks: [entry] }).map(({ code, problem }) => [code, problem]),
			[
				['A name has nine letters', 'check-sentence'],
				['shop.ts: gone meanwhile', 'not-used'],
			],
		);
	});
});

describe('a refusal every page says the same way', () => {
	const of = (file, code, screens = []) =>
		judge([{ file, by: 'one', line: 1, code }], { root: shared, screens }).filter((one) => one.file === file);
	const answer = ({ key, problem }) => [key, problem];

	test('needs no entry of a screen, and no words of the screen’s own', () => {
		assert.deepEqual(of('shops/a.ts', 'shop_gone').map(answer), [['refused_shop_gone', null]]);
		const screens = [{ file: 'shops/', prefix: 'shop_' }];
		assert.deepEqual(of('shops/a.ts', 'shop_gone', screens).map(answer), [['refused_shop_gone', null]]);
		assert.deepEqual(of('shops/a.ts', 'shop_shut', screens).map(answer), [['shop_shop_shut', 'no-words']]);
		assert.deepEqual(of('shops/a.ts', 'shop_shut').map(answer), [[null, 'no-screen']]);
		// Its words may stand under another key, which the admin's second list names.
		assert.deepEqual(of('shops/a.ts', 'shop_lost', screens).map(answer), [['refused_shop_gone', null]]);
	});

	test('needs its words in both languages', () => {
		assert.deepEqual(of('shops/a.ts', 'word_missing').map(answer), [['refused_word_missing', 'no-words']]);
	});

	test('is not looked up in the admin’s words when only a shopper reads it', () => {
		const screens = [{ file: 'cart/', prefix: 'refused_', words: SHOP_WORDS, listed: SAID.shop }];
		assert.deepEqual(of('cart/a.ts', 'shop_gone', screens).map(answer), [['refused_shop_gone', null]]);
		assert.deepEqual(of('cart/a.ts', 'word_missing', screens).map(answer), [
			['refused_word_missing', 'not-listed'],
		]);
		assert.deepEqual(of('cart/a.ts', 'web_address_shape', screens).map(answer), [
			['refused_web_address_shape', 'no-words'],
		]);
	});

	test('needs the shop’s words as well where a shopper reads it beside the admin', () => {
		const file = 'addresses/address-book.service.ts';
		assert.deepEqual(of(file, 'shop_gone').map(answer), [
			['refused_shop_gone', null],
			['refused_shop_gone', null],
		]);
		assert.deepEqual(of(file, 'web_address_shape').map(answer), [
			['refused_web_address_shape', null],
			['refused_web_address_shape', 'no-words'],
		]);
		// The shop's words may stand under another key, which its second list names.
		assert.deepEqual(of(file, 'pin_gone').map(answer), [
			[null, 'no-screen'],
			['refused_shop_gone', null],
		]);
	});

	test('may be the code of a request check, apart from one a screen’s own entry reads', () => {
		const checks = (screens) => judge([], { root: shared, screens }).map(({ code, key }) => [code, key]);
		assert.deepEqual(checks([]), [['web_address_shape', 'refused_web_address_shape']]);
		const own = { file: 'shops/', prefix: 'shop_', contracts: { files: ['shop.ts'], start: /^web_/ } };
		assert.deepEqual(checks([own]), []);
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

	test('a code its page says in words of its own needs those words, and its place on the page', () => {
		const file = 'banks/banks.service.ts';
		const page = 'apps/admin/src/app/bank.ts';
		const of = (keys, code = 'account_off') => {
			const pages = { [file]: { page, codes: { [code]: ['off_one', 'off_other'] } } };
			const [{ key, problem }] = judge([{ file, by: 'one', line: 1, code }], {
				root,
				screens: [SCREEN],
				pages,
				words: [said(keys)],
			});
			return [key, problem];
		};
		assert.deepEqual(of(['off_one', 'off_other']), ['off_one', null]);
		assert.deepEqual(of(['off_one']), ['off_other', 'no-words']);
		assert.deepEqual(of(['off_one', 'off_other'], 'not_on_the_page'), ['off_one', 'not-listed']);
	});

	test('a code of such a page that its service throws no more is named', () => {
		const [file, { codes }] = Object.entries(SAID_BY_PAGE)[0];
		const refusals = Object.keys(codes).map((code) => ({ file, code }));
		const gone = (left) => goneFromPages(left, { [file]: { codes } }).map(({ code, problem }) => [code, problem]);
		assert.deepEqual(gone(refusals), []);
		assert.deepEqual(gone(refusals.slice(1)), [[`SAID_BY_PAGE: ${refusals[0].code}`, 'not-used']]);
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
		// Nor can one decided by a function that is gone, or whose codes the check doesn't find.
		for (const name of ['gone', 'unknownProblems']) {
			const from = [...RULE.from, `packages/core-domain/src/bank/rules.ts#${name}`];
			const elsewhere = { 'banks/banks.service.ts#rule': { from } };
			assert.deepEqual(problems(judged({ screens: [screen], elsewhere })), [['typed', 'unreadable']]);
		}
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

	test('every function named as the one that decides a code is there, and gives at least one', () => {
		const silent = Object.values(ELSEWHERE)
			.flatMap(({ from = [] }) => from)
			.filter((place) => !codesGivenBy(place).length);
		assert.deepEqual(silent, []);
	});

	test("a template's publishing checks are read one by one, an entry's own among them", () => {
		const { from } = ELSEWHERE['accounts-templates/accounts-templates.service.ts#publish'];
		const codes = from.flatMap((place) => codesGivenBy(place));
		for (const own of ['due', 'tds', 'field', 'hsn', 'band', 'value', 'test'])
			assert.ok(codes.includes(`template_entry_${own}:{}`), own);
	});

	test("the books' own refusals have their words on every screen", () => {
		const refusal = { file: 'banks/banks.service.ts', by: 'one', line: 1, code: 'voucher_problem:period_locked' };
		const of = (words) => judge([refusal], { root, screens: [SCREEN], words: [said(words)] })[0];
		assert.equal(of(['accounts_problem_period_locked']).problem, null);
		assert.deepEqual([of([]).key, of([]).problem], ['accounts_problem_period_locked', 'no-words']);
	});
});
