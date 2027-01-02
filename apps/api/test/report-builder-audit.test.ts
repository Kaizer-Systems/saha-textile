import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AUDIT_REPORT_TEMPLATES, REPORT_DATASETS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { SignInEvent } from '../src/auth/sign-in-audit';
import { ReportBuilderService, auditTemplates } from '../src/reports/report-builder.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('report_problem_', 'import_problem_');

/** Brief 26 AU2: the audit trail as a report builder source, one row per field changed. */
type Rows = { rows: (dataset: string, from: string, to: string, places: Map<string, string>) => Promise<unknown[]> };
const entry = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	actorUserId: 'adm_acc',
	action: 'payroll.payslip.edit',
	entityType: 'payrollRun',
	entityId: 'pay_1',
	diffs: [],
	metadata: {},
	createdAt: '2026-11-30T20:30:00.000Z',
	...over,
});

const PEOPLE: Record<string, { displayName?: string; username?: string; email?: string }> = {
	adm_acc: { displayName: 'Asha Das' },
	adm_user: { displayName: '', username: 'mitali' },
	adm_mail: { email: 'owner@saha-textile.test' },
};
function build(pages: unknown[][], audit = true, stored: unknown[] = [], shoppers: Array<{ action: string }> = []) {
	const list = vi.fn(async (q: { page: number; audience?: string; action?: string }) => {
		if (q.audience === 'admin') return { items: pages[q.page - 1] ?? [], total: pages.flat().length };
		const items = shoppers.filter((row) => row.action === q.action);
		return { items, total: items.length };
	});
	const findById = vi.fn(async (id: string) => {
		if (id === 'adm_broken') throw new Error('down');
		return PEOPLE[id] ?? null;
	});
	const definitions = { list: async () => stored, get: async () => null, save: vi.fn(), remove: vi.fn() };
	const service = new ReportBuilderService(
		{} as never,
		{ getProfile: async () => null } as never,
		{} as never,
		{} as never,
		definitions as never,
		{} as never,
		{ findById } as never,
		{ list: async () => [] } as never,
		(audit ? { list } : null) as never,
	);
	return { service, rows: (service as unknown as Rows).rows.bind(service), list, findById };
}
const auditor = { userId: 'adm_acc', permissions: ['accounts.index', 'audit.index'] } as never;
const accountant = { userId: 'adm_acc', permissions: ['accounts.index'] } as never;
const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;

describe('the audit trail as a report source (AU2)', () => {
	it('offers its fields in the catalogue', () => {
		expect(REPORT_DATASETS.auditLines.map((f) => f.key)).toContain('changePercent');
	});

	it('makes a row per field changed, in India’s date and time, with a numeric change in % and the reason', async () => {
		const { rows: read, list } = build([
			[
				entry('a', {
					diffs: [
						{ field: 'sellingPrice', before: 2_000, after: 2_500 },
						{ field: 'name', before: 'Old', after: null },
						{ field: 'mrp', before: 0, after: 10 },
					],
					metadata: { reason: 'Diwali' },
				}),
				entry('b', {
					actorUserId: null,
					entityType: null,
					entityId: null,
					createdAt: '2026-11-29T03:00:00.000Z',
				}),
			],
		]);
		const found = (await read('auditLines', '2026-11-01', '2026-11-30', new Map())) as Record<string, unknown>[];
		expect(list).toHaveBeenCalledWith(expect.objectContaining({ audience: 'admin', page: 1, pageSize: 200 }));
		expect(found[0]).toMatchObject({
			who: 'Asha Das',
			date: '2026-12-01',
			time: '02:00',
			weekday: 'Tue',
			module: 'payroll',
			record: 'payrollRun pay_1',
			field: 'sellingPrice',
			before: '2000',
			after: '2500',
			changePercent: 25,
			reason: 'Diwali',
			changes: 1,
		});
		expect(found.slice(1, 3).map((r) => [r['field'], r['before'], r['after'], r['changePercent']])).toEqual([
			['name', 'Old', '', null],
			['mrp', '0', '10', null],
		]);
		expect(found[3]).toMatchObject({ who: '', record: '', field: '', before: '', after: '', reason: '' });
	});

	it('holds every change of the period, past the five thousandth', async () => {
		const pages = Array.from({ length: 27 }, (_, page) =>
			Array.from({ length: page < 26 ? 200 : 11 }, (__, at) => entry(`p${page}_${at}`)),
		);
		const found = await build(pages).rows('auditLines', '2026-11-01', '2026-11-30', new Map());
		expect(found).toHaveLength(26 * 200 + 11);
	});

	it('reads page after page up to the total, and nothing without the trail', async () => {
		const full = Array.from({ length: 200 }, (_, i) => entry(`p${i}`));
		const { rows: read, list } = build([full, [entry('last')]]);
		expect(await read('auditLines', '2026-11-01', '2026-11-30', new Map())).toHaveLength(201);
		expect(list.mock.calls.filter(([query]) => query.audience === 'admin')).toHaveLength(2);
		expect(await build([], false).rows('auditLines', '2026-11-01', '2026-11-30', new Map())).toEqual([]);
	});
});

describe('refused tries in the audit source and its reports', () => {
	it('holds a shopper’s refused proof beside the admin’s records, and nothing else a shopper does', async () => {
		const shopper = (action: string) =>
			entry(action, { actorUserId: 'cus_1', entityType: 'customer', entityId: 'cus_1', action });
		const { rows: read } = build([[entry('a', { action: 'admin.security.password.refused' })]], true, [], [
			{ ...shopper('customer.step_up.refused'), metadata: { reason: 'wrong_code' } },
			shopper('customer.contact.email.change'),
		] as never);
		const found = (await read('auditLines', '2026-11-01', '2026-11-30', new Map())) as Record<string, unknown>[];
		expect(found.map((row) => [row['action'], row['who'], row['record'], row['reason']])).toEqual([
			['admin.security.password.refused', 'Asha Das', 'payrollRun pay_1', ''],
			['customer.step_up.refused', 'cus_1', 'customer cus_1', 'wrong_code'],
		]);
	});

	/** Written to the trail, and in none of the starting reports on purpose. */
	const NOT_REPORTED: Record<string, string> = {
		'admin.user.name.change': 'a name is no permission; the audit trail shows it',
		'admin.user.staff_id.give': 'a staff number is no permission; the audit trail shows it',
		'purchase.settings.refused':
			'a try to change settings without the right to; nothing changed, so it is not among Settings changed',
		'shop_details.refused': 'a try to change shop details without the right to; nothing changed',
	};

	it('names every action on people, sign-ins and refused tries that the API writes', () => {
		const source = join(__dirname, '../src');
		const written = new Set<string>();
		for (const file of readdirSync(source, { recursive: true, encoding: 'utf8' })) {
			if (!file.endsWith('.ts')) continue;
			for (const [, action] of readFileSync(join(source, file), 'utf8').matchAll(
				/'(admin(?:\.[a-z_]+){2,}|[a-z_]+(?:\.[a-z_]+)*\.(?:refused|locked|failed))'/g,
			))
				written.add(action as string);
		}
		// Sign-ins are written as `signin.` and the event's name.
		const signIns: Record<SignInEvent, true> = { success: true, failed: true, locked: true, signout: true };
		for (const event of Object.keys(signIns)) written.add(`signin.${event}`);
		expect(written).toContain('admin.security.password.refused');
		expect(written).toContain('customer.step_up.refused');

		const named = AUDIT_REPORT_TEMPLATES.flatMap((report) => report.filters)
			.filter((filter) => filter.field === 'action' && filter.op !== 'contains')
			.flatMap((filter) => filter.values);
		// A new one goes into the report it belongs to (`audit-templates.ts`), or above with the reason it is in none.
		expect([...written].filter((action) => !named.includes(action) && !(action in NOT_REPORTED))).toEqual([]);
		expect(Object.keys(NOT_REPORTED).filter((action) => !written.has(action) || named.includes(action))).toEqual(
			[],
		);
	});
});

describe('who, by name (AU1)', () => {
	it('names each person once, by display name, username or email, else their id', async () => {
		const { rows: read, findById } = build([
			[
				entry('a'),
				entry('b'),
				entry('c', { actorUserId: 'adm_user' }),
				entry('d', { actorUserId: 'adm_mail' }),
				entry('e', { actorUserId: 'adm_gone' }),
				entry('f', { actorUserId: 'adm_broken' }),
			],
		]);
		const found = (await read('auditLines', '2026-11-01', '2026-11-30', new Map())) as Record<string, unknown>[];
		expect(found.map((r) => r['who'])).toEqual([
			'Asha Das',
			'Asha Das',
			'mitali',
			'owner@saha-textile.test',
			'adm_gone',
			'adm_broken',
		]);
		expect(findById).toHaveBeenCalledTimes(5);
	});
});

describe('the starting audit reports (AU2)', () => {
	const now = new Date('2026-11-26T20:00:00.000Z');

	it('are twenty saved reports on the audit trail for this month, in three folders', () => {
		const all = auditTemplates(now);
		expect(all).toHaveLength(20);
		expect(new Set(all.map((t) => t.folder))).toEqual(
			new Set(['Audit: for this business', 'Audit: for any business', 'Audit: software usage']),
		);
		expect(all[0]).toMatchObject({
			id: 'rpt_audit_price',
			name: 'AR-PRICE · Price changes',
			folder: 'Audit: for this business',
			periodPreset: 'this_month',
			from: '2026-11-01',
			to: '2026-11-30',
			createdBy: null,
			spec: { dataset: 'auditLines', sort: { field: 'changePercent', direction: 'desc' } },
		});
		expect(all.at(-1)?.folder).toBe('Audit: software usage');
		expect(all.find((t) => t.id === 'rpt_audit_self')?.folder).toBe('Audit: for any business');
		// The month in India: past midnight there on the 1st, it is already December.
		expect(auditTemplates(new Date('2026-11-30T19:00:00.000Z'))[0]).toMatchObject({
			from: '2026-12-01',
			to: '2026-12-31',
		});
	});

	it('are listed and opened only by those who may see the audit trail, before the saved ones', async () => {
		const mine = { id: 'rpt_1', openTo: 'all', createdBy: 'adm_acc', roleIds: [] };
		const { service } = build([], true, [mine]);
		const listed = await service.list(auditor, now);
		expect(listed).toHaveLength(21);
		// A saved one names its maker as they are called now.
		const named = { ...mine, createdByName: 'Asha Das' };
		expect(listed.at(-1)).toEqual(named);
		expect(await service.list(accountant)).toEqual([named]);
		expect((await service.get('rpt_audit_cash', auditor, now)).name).toBe(
			'AR-CASH · Cash sheets, differences and cash paid out',
		);
		expect((await service.get('rpt_audit_cash', auditor)).id).toBe('rpt_audit_cash');
		const unknown = await service.get('rpt_audit_nothing', auditor).catch((e: unknown) => e);
		expect([status(unknown), code(unknown)]).toEqual([404, 'report_definition_not_found']);
		const barred = await service.get('rpt_audit_cash', accountant).catch((e: unknown) => e);
		expect([status(barred), code(barred)]).toEqual([403, 'report_audit_not_allowed']);
	});

	it('are never changed or deleted, and the audit source runs only for those who may see it', async () => {
		const { service } = build([[entry('a')]]);
		const template = auditTemplates(now)[0] as NonNullable<ReturnType<typeof auditTemplates>[number]>;
		const { id: _id, createdBy: _c, createdByName: _n, createdAt: _a, updatedAt: _u, ...write } = template;
		for (const attempt of [
			service.update('rpt_audit_price', write as never, auditor),
			service.remove('rpt_audit_price', auditor),
		]) {
			const error = await attempt.catch((e: unknown) => e);
			expect([status(error), code(error)]).toEqual([403, 'report_definition_built_in']);
		}
		const run = { spec: template.spec, from: '2026-11-01', to: '2026-11-30', preview: true };
		const refused = await service.run(run, accountant).catch((e: unknown) => e);
		expect([status(refused), code(refused)]).toEqual([403, 'report_audit_not_allowed']);
		const none = await service.run(run, undefined).catch((e: unknown) => e);
		expect(status(none)).toBe(403);
		expect((await service.run(run, auditor)).count).toBe(0);
	});
});

describe('sign-ins, approvals and sales in the audit source (brief 26 N9-N11)', () => {
	it('reads the device, network and method, odd hours, approvals by the asker and whether a sale was live', async () => {
		const { rows: read } = build([
			[
				entry('s0', { action: 'event.sale.end', createdAt: '2026-11-02T04:30:00.000Z' }),
				entry('p0', { action: 'catalog.product.save', createdAt: '2026-11-01T04:30:00.000Z' }),
				entry('st', { action: 'event.sale.start', createdAt: '2026-11-10T04:30:00.000Z' }),
				entry('p1', { action: 'catalog.product.save', createdAt: '2026-11-11T04:30:00.000Z' }),
				entry('sc', { action: 'event.sale.cancel', createdAt: '2026-11-12T04:30:00.000Z' }),
				entry('extra', { action: 'event.sale.cancel', createdAt: '2026-11-13T04:30:00.000Z' }),
				entry('p2', { action: 'catalog.product.save', createdAt: '2026-11-14T04:30:00.000Z' }),
				entry('in', {
					action: 'signin.success',
					createdAt: '2026-11-15T17:00:00.000Z',
					metadata: { device: 'Chrome on macOS · 3c9e', networkMark: 'a41f0b2c', method: 'pin' },
				}),
				entry('ok', {
					action: 'attendance.day.approve',
					createdAt: '2026-11-16T06:00:00.000Z',
					metadata: { askedBy: 'adm_acc' },
				}),
				entry('other', {
					action: 'attendance.day.approve',
					createdAt: '2026-11-17T06:00:00.000Z',
					metadata: { askedBy: 'adm_user' },
				}),
			],
		]);
		const found = (await read('auditLines', '2026-11-01', '2026-11-30', new Map())) as Record<string, unknown>[];
		const by = (action: string) => found.filter((r) => r['action'] === action);
		// A sale ended on the 2nd with no start in the period was live from its start; one ran 10th to 12th.
		expect(by('catalog.product.save').map((r) => r['saleLive'])).toEqual(['yes', 'yes', 'no']);
		const signIn = by('signin.success')[0];
		expect(signIn).toMatchObject({
			device: 'Chrome on macOS · 3c9e',
			network: 'a41f0b2c',
			method: 'pin',
			oddHours: 'yes',
			weekday: 'Sun',
		});
		expect(by('attendance.day.approve').map((r) => [r['selfApproved'], r['askedBy']])).toEqual([
			['yes', 'Asha Das'],
			['no', 'mitali'],
		]);
		expect(found.find((r) => r['action'] === 'event.sale.start')).toMatchObject({ oddHours: 'no', askedBy: '' });
	});
});
