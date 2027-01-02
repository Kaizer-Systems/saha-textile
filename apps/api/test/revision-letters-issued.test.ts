import { Reflector } from '@nestjs/core';
import {
	SalaryRevisionInput,
	type Employee,
	type IssuedDocument,
	type PayrollRun,
	type SalaryTemplate,
	type SalaryVersion,
} from '@saha-textile/contracts';
import { ourBlocks } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { SalaryRevisionsController, SalaryRevisionsService } from '../src/payroll/salary-revisions';

/**
 * Brief 26 N12: a revision's letter kept as issued when it is accepted, on the format in use then, listed on the
 * person, and printed again exactly as it was given; a revision accepted before letters were kept prints as before.
 */

const at = '2026-11-26T06:00:00.000Z';
const now = new Date(at);
const status = (error: unknown) => (error as { status?: number }).status;

const BEFORE = { basic: 13_500, da: 1_350, hra: 5_400, conveyance: 1_600, special: 5_701, other: 0 };
const version = (from: string, structure: typeof BEFORE, ctcYearINR: number | null): SalaryVersion => ({
	from,
	structure,
	ctcYearINR,
	reason: '',
	decrease: false,
	acceptedBy: null,
	acceptedAt: at,
	arrearsPaidIn: null,
});
const PRIYA = {
	id: 'emp_priya',
	name: 'Priya Das',
	code: 'EMP-0007',
	designation: 'Sales',
	department: 'Store',
	userId: null,
	locationId: 'loc_kolkata',
	joinedOn: '2025-04-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: null,
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: true,
	structure: BEFORE,
	ctcYearINR: 360_000,
	templateId: 'tpl_store',
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
} as Employee;
const STORE_STAFF = {
	id: 'tpl_store',
	name: 'Store staff',
	basis: 'ctc',
	examplePayINR: 20_000,
	components: [
		{ head: 'basic', how: 'percent', value: 45 },
		{ head: 'da', how: 'percent_basic', value: 10 },
		{ head: 'hra', how: 'percent_basic', value: 40 },
		{ head: 'conveyance', how: 'fixed', value: 1_600 },
		{ head: 'special', how: 'rest', value: 0 },
	],
} as SalaryTemplate;
const paidRun = (month: string): PayrollRun =>
	({ month, status: 'paid', rows: [{ employeeId: 'emp_priya', paidDays: 30 }] }) as never;
const LETTERHEAD = { name: 'Letterhead', paper: 'a5' as const, blocks: ourBlocks('revisionLetter') };
const issuedLetter = (ref: string, over: Partial<IssuedDocument> = {}): IssuedDocument => ({
	id: `idoc_${ref}`,
	employeeId: 'emp_priya',
	kind: 'revisionLetter',
	ref,
	issuedAt: `${ref}T06:00:00.000Z`,
	issuedBy: 'adm_acc',
	formatName: LETTERHEAD.name,
	paper: LETTERHEAD.paper,
	blocks: LETTERHEAD.blocks,
	data: { doc: 'revisionLetter', title: 'Salary revision', number: '', as: 'kept' },
	...over,
});

function build(options: { person?: Employee | null; issued?: IssuedDocument[] | null; formats?: boolean } = {}) {
	const person = options.person === undefined ? PRIYA : options.person;
	const formats = {
		sellerOf: vi.fn(async () => ({ name: 'Saha Textile', lines: ['Kolkata'] })),
		renderActive: vi.fn(async () => new Uint8Array([1])),
		activeFormat: vi.fn(async () => LETTERHEAD),
		renderWith: vi.fn(async () => new Uint8Array([2])),
	};
	const issued = {
		save: vi.fn(async (d: IssuedDocument) => d),
		listFor: vi.fn(async () => options.issued ?? []),
	};
	const service = new SalaryRevisionsService(
		{
			get: async (id: string) => (person && id === person.id ? person : null),
			save: vi.fn(async (e: Employee) => ({ ...e, version: e.version + 1 })),
		} as never,
		{ get: async (id: string) => (id === 'tpl_store' ? STORE_STAFF : null) } as never,
		{
			forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		{ list: async () => [paidRun('2026-09'), paidRun('2026-10')] } as never,
		{ list: async () => [{ id: 'loc_kolkata', stateCode: '19', name: 'Kolkata store' }] } as never,
		{ append: vi.fn(async () => undefined) } as never,
		options.formats === false ? null : (formats as never),
		options.issued === null ? null : (issued as never),
	);
	return { service, formats, issued };
}
const ask = SalaryRevisionInput.parse({
	from: '2026-12-01',
	reason: 'Annual increment',
	way: { kind: 'percent', pct: 8 },
});
const admin = { userId: 'adm_acc' } as never;

describe('a revision’s letter kept as issued (N12)', () => {
	it('keeps the letter, on the format in use, the moment the revision is accepted', async () => {
		const { service, formats, issued } = build();
		await service.accept('emp_priya', ask, admin, now);
		expect(formats.activeFormat).toHaveBeenCalledWith('revisionLetter');
		const [kept] = issued.save.mock.calls[0] as unknown as [IssuedDocument];
		expect(kept).toMatchObject({
			employeeId: 'emp_priya',
			kind: 'revisionLetter',
			ref: '2026-12-01',
			issuedAt: at,
			issuedBy: 'adm_acc',
			formatName: 'Letterhead',
			paper: 'a5',
			blocks: LETTERHEAD.blocks,
		});
		expect(kept.id).toMatch(/^idoc_[0-9a-f-]{36}$/);
		// The letter as it read then: the person, the store and the salary before it.
		expect(kept.data).toMatchObject({
			doc: 'revisionLetter',
			values: expect.objectContaining({ employeeName: 'Priya Das', location: 'Kolkata store' }),
		});
	});

	it('keeps nothing without the issued store or the formats, and still accepts the revision', async () => {
		const noStore = build({ issued: null });
		await expect(noStore.service.accept('emp_priya', ask, admin, now)).resolves.toMatchObject({ id: 'emp_priya' });
		expect(noStore.formats.activeFormat).not.toHaveBeenCalled();
		const noFormats = build({ formats: false });
		await noFormats.service.accept('emp_priya', ask, admin, now);
		expect(noFormats.issued.save).not.toHaveBeenCalled();
	});
});

describe('the letters a person was given (N12)', () => {
	it('lists the revision letters kept for them, as the store gives them, newest first', async () => {
		const { service, issued } = build({
			issued: [
				issuedLetter('2026-12-01'),
				issuedLetter('2026-11-01', { kind: 'payslip' }),
				issuedLetter('2026-04-01', { issuedBy: null }),
			],
		});
		expect(await service.letters('emp_priya')).toEqual([
			{ ref: '2026-12-01', issuedAt: '2026-12-01T06:00:00.000Z', issuedBy: 'adm_acc', formatName: 'Letterhead' },
			{ ref: '2026-04-01', issuedAt: '2026-04-01T06:00:00.000Z', issuedBy: null, formatName: 'Letterhead' },
		]);
		expect(issued.listFor).toHaveBeenCalledWith('emp_priya');
	});

	it('lists none without the issued store, and refuses someone unknown', async () => {
		expect(await build({ issued: null }).service.letters('emp_priya')).toEqual([]);
		const error = await build({ person: null })
			.service.letters('emp_x')
			.catch((e: unknown) => e);
		expect(status(error)).toBe(404);
	});

	it('are listed at GET letters for those who see payroll', () => {
		const revisions = { letters: vi.fn(() => 'letters') };
		const controller = new SalaryRevisionsController(revisions as never);
		expect(controller.letters('emp_priya')).toBe('letters');
		expect(revisions.letters).toHaveBeenCalledWith('emp_priya');
		expect(new Reflector().get(PERMISSIONS_KEY, SalaryRevisionsController.prototype.letters)).toEqual([
			'payroll.index',
		]);
		expect(Reflect.getMetadata('path', SalaryRevisionsController.prototype.letters)).toBe('letters');
	});
});

describe('a letter printed again (N12)', () => {
	const revised = {
		...PRIYA,
		salaryHistory: [version('2025-04-01', BEFORE, 360_000), version('2026-12-01', BEFORE, 388_800)],
	};

	it('prints exactly as it was given when it was kept', async () => {
		const { service, formats } = build({
			person: revised,
			issued: [issuedLetter('2026-04-01'), issuedLetter('2026-12-01')],
		});
		const file = await service.letterPdf('emp_priya', '2026-12-01');
		expect(file).toEqual({ fileName: 'revision-letter-2026-12-01-Priya-Das.pdf', data: new Uint8Array([2]) });
		expect(formats.renderWith).toHaveBeenCalledWith(LETTERHEAD, issuedLetter('2026-12-01').data);
		expect(formats.renderActive).not.toHaveBeenCalled();
	});

	it('prints on the format in use from the person as they are, for a revision kept before letters were', async () => {
		for (const issued of [[issuedLetter('2026-04-01')], null]) {
			const { service, formats } = build({ person: revised, issued });
			const file = await service.letterPdf('emp_priya', '2026-12-01');
			expect([...file.data]).toEqual([1]);
			expect(formats.renderActive).toHaveBeenCalledWith(
				'revisionLetter',
				expect.objectContaining({ doc: 'revisionLetter' }),
			);
			expect(formats.renderWith).not.toHaveBeenCalled();
		}
	});
});
