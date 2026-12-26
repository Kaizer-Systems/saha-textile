import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * MC-04 (owner-approved 12 Dec 2026): a transaction's session takes one operation at a time. MongoDB refuses two sent
 * at once as a transaction's first work (A-07, the payment dispute's wallet hold), and the driver promises nothing for
 * later ones. Every Mongo adapter joins the transaction of the async call stack (`sessionFrom()` falls back to it), so
 * a `Promise.all` near a transaction can put two operations on its session without naming it.
 *
 * This guard reads every source file of apps/api and packages/* and refuses a `Promise.all` / `Promise.allSettled`:
 * - inside a callback given to `withTransaction(` or `inTransaction(`;
 * - inside a function that takes a transaction context (a parameter typed `TransactionContext` or `ClientSession`, or
 *   named `context`, `ctx`, `session`, `outer` or `within`), at any depth, so also over calls passed that context;
 * - whose arguments call `sessionFrom(`.
 * Await the calls one after the other instead. A place where the branches provably never reach the session may be
 * listed in ALLOWED with the reason; an entry that no longer matches fails too, so the list stays true.
 */
const ROOT = resolve(__dirname, '../../..');

const ALLOWED: ReadonlyArray<{ file: string; fn: string; reason: string }> = [
	{
		file: 'apps/api/src/assets/asset-undo.service.ts',
		fn: 'followed',
		reason: 'Neither read joins the session: GeneralLedgerRepository.getVoucher and CompanyRepository.getProfile read without one (checked 26 Dec 2026).',
	},
	{
		file: 'apps/api/src/cash/cash.service.ts',
		fn: 'expectedNow',
		reason: 'Only repo.unsettled(box, context) joins the session; bookOf reads the books through GeneralLedgerRepository.balanceBefore, which takes no session (checked 12 Dec 2026).',
	},
	{
		file: 'apps/api/src/expense-bills/expense-bills.ts',
		fn: 'importSelfInvoice',
		reason: 'Only suppliers.findById joins the session; locations.list reads without one (MongoLocationRepository.list, checked 12 Dec 2026).',
	},
	{
		file: 'apps/api/src/expense-bills/expense-bills.ts',
		fn: 'prepaidStaysCovered',
		reason: 'Only suppliers.findById joins the session; bills.list reads without one (MongoExpenseBillRepository.list, checked 26 Dec 2026).',
	},
	{
		file: 'apps/api/src/ledger/ledger.service.ts',
		fn: 'insert',
		reason: 'The chart, periods, locations, GST returns and company profile are read without a session; none of those adapter reads takes one (checked 12 Dec 2026).',
	},
];

export interface ParallelOnSession {
	file: string;
	line: number;
	fn: string;
	why: string;
}

const TRANSACTION_CALLS = new Set(['withTransaction', 'inTransaction']);
const CONTEXT_TYPE = /\b(TransactionContext|ClientSession)\b/;
/** The names this codebase gives a transaction context when its type is spelled another way. */
const CONTEXT_NAME = /^(context|ctx|session|outer|within)$/;

function calleeName(call: ts.CallExpression): string {
	const callee = call.expression;
	if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
	return ts.isIdentifier(callee) ? callee.text : '';
}

function nameOf(node: ts.Node, sf: ts.SourceFile): string {
	if ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name) return node.name.getText(sf);
	if (ts.isVariableDeclaration(node.parent)) return node.parent.name.getText(sf);
	if (ts.isPropertyAssignment(node.parent)) return node.parent.name.getText(sf);
	return '';
}

/** Every refused `Promise.all` / `allSettled` in one source text. */
export function parallelOnSession(file: string, text: string): ParallelOnSession[] {
	const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const found: ParallelOnSession[] = [];
	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			ts.isIdentifier(node.expression.expression) &&
			node.expression.expression.text === 'Promise' &&
			(node.expression.name.text === 'all' || node.expression.name.text === 'allSettled')
		) {
			let why = node.arguments.some((arg) => arg.getText(sf).includes('sessionFrom('))
				? 'calls sessionFrom()'
				: '';
			let fn = '';
			for (let up: ts.Node | undefined = node.parent; up; up = up.parent) {
				if (!ts.isFunctionLike(up)) continue;
				fn ||= nameOf(up, sf);
				const given = up.parent && ts.isCallExpression(up.parent) && up.parent.arguments.includes(up as never);
				if (!why && given && TRANSACTION_CALLS.has(calleeName(up.parent as ts.CallExpression)))
					why = `inside a ${calleeName(up.parent as ts.CallExpression)} callback`;
				const typed = up.parameters.find(
					(p) => (p.type && CONTEXT_TYPE.test(p.type.getText(sf))) || CONTEXT_NAME.test(p.name.getText(sf)),
				);
				if (!why && typed) why = `in a function given a transaction context (${typed.name.getText(sf)})`;
			}
			if (why) {
				const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
				found.push({ file, line: line + 1, fn, why });
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return found;
}

function sourceFiles(dir: string, files: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== 'node_modules' && entry.name !== 'dist') sourceFiles(full, files);
		} else if (/\.ts$/.test(entry.name) && !/\.(test|spec)\.ts$|\.d\.ts$/.test(entry.name)) files.push(full);
	}
	return files;
}

/**
 * Every refusal needs a `Promise.all` / `allSettled` call, so only a file whose text has one is parsed (a few hundred
 * of the ~1,100), each read once.
 */
function scan(file: string): ParallelOnSession[] {
	const text = readFileSync(file, 'utf8');
	return text.includes('Promise.all') ? parallelOnSession(relative(ROOT, file), text) : [];
}

describe('no two operations at once on a transaction session (MC-04)', () => {
	it('finds the pattern in each of its forms, and nothing in code that awaits in turn', () => {
		const found = parallelOnSession(
			'fixture.ts',
			`class A {
				save() {
					return this.tx.withTransaction(async (context) => Promise.all([this.a.append(1, context), this.a.append(2, context)]));
				}
				available(id: string, context?: TransactionContext) {
					return Promise.all([this.w.balance(id, context), this.w.held(id, context)]);
				}
				settle(order: Order, context: TransactionContext) {
					const read = async () => Promise.allSettled([this.p.list(order.id), this.r.list(order.id)]);
					return read();
				}
				post(bill: Bill, context: Parameters<Repo['save']>[2]) {
					return Promise.all([this.s.find(bill.id), this.l.list()]);
				}
				find(id: string) {
					return Promise.all([Model.find({ id }).session(sessionFrom()), Model.count({ id })]);
				}
				async inTurn(id: string, context: TransactionContext) {
					const a = await this.w.balance(id, context);
					return [a, await this.w.held(id, context)];
				}
				list() {
					return Promise.all([this.a.list(), this.b.list()]);
				}
			}`,
		);
		expect(found.map(({ line, fn, why }) => [line, fn, why])).toEqual([
			[3, 'save', 'inside a withTransaction callback'],
			[6, 'available', 'in a function given a transaction context (context)'],
			[9, 'read', 'in a function given a transaction context (context)'],
			[13, 'post', 'in a function given a transaction context (context)'],
			[16, 'find', 'calls sessionFrom()'],
		]);
	});

	// It reads the whole source tree: a minute of headroom for CI's 4-core runner under the full coverage run.
	it('finds none in apps/api and packages/* beyond the listed, reasoned exceptions', { timeout: 60_000 }, () => {
		const roots = [
			join(ROOT, 'apps/api/src'),
			...readdirSync(join(ROOT, 'packages'))
				.map((name) => join(ROOT, 'packages', name, 'src'))
				.filter((dir) => {
					try {
						return statSync(dir).isDirectory();
					} catch {
						return false;
					}
				}),
		];
		const found = roots.flatMap((dir) => sourceFiles(dir)).flatMap(scan);
		const allowed = (hit: ParallelOnSession) => ALLOWED.some((a) => a.file === hit.file && a.fn === hit.fn);
		const refused = found
			.filter((hit) => !allowed(hit))
			.map((hit) => `${hit.file}:${hit.line} ${hit.fn}: ${hit.why}`);
		expect(refused, 'await these one after the other (or list a proven exception with its reason)').toEqual([]);
		const stale = ALLOWED.filter((a) => !found.some((hit) => hit.file === a.file && hit.fn === a.fn));
		expect(stale, 'these exceptions no longer match anything: remove them').toEqual([]);
		expect(ALLOWED.every((a) => a.reason.length > 40)).toBe(true);
	});
});
