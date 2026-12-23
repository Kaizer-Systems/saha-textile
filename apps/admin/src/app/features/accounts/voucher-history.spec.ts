import { describe, expect, it } from 'vitest';

import {
	changeWords,
	historyDay,
	historyShortDay,
	historySteps,
	historyWhen,
	type HistoryWords,
} from './voucher-history';

import type { EditLogEntry, JournalVoucher, VoucherHistory } from '@saha-textile/contracts';

/** D5: the history beneath a voucher, in words (picture d1-history). */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}${JSON.stringify(params)}` : key);
const words = (patch: Partial<HistoryWords> = {}): HistoryWords => ({
	t,
	inr: (paise) => `₹${(paise / 100).toFixed(2)}`,
	ledger: (id) => `L:${id}`,
	location: (id) => `P:${id}`,
	byDocument: false,
	documentKind: 'Refund voucher',
	...patch,
});
const line = (ledgerId: string, debitPaise: number, creditPaise: number, locationId = 'kol') => ({
	ledgerId,
	locationId,
	gstRegistrationId: null,
	debitPaise,
	creditPaise,
	narration: '',
});
const version = (patch: Partial<JournalVoucher> = {}): JournalVoucher => ({
	id: 'jv_1',
	number: 'PV/26-27/000231',
	kind: 'payment',
	date: '2026-12-18',
	narration: '',
	lines: [line('charges', 424, 0), line('cgst', 38, 0), line('sgst', 38, 0), line('hdfc', 0, 500)],
	source: null,
	reversalOfId: null,
	reversedById: null,
	reverseOn: null,
	idempotencyKey: null,
	attachments: [],
	totalPaise: 500,
	createdBy: null,
	createdAt: '2026-12-18T04:45:00.000Z',
	version: 1,
	firstVersionId: null,
	supersededById: null,
	replaced: false,
	editReason: null,
	...patch,
});
const entry = (action: string, patch: Partial<EditLogEntry> = {}): EditLogEntry => ({
	at: '2026-12-18T04:32:00.000Z',
	who: 'Accountant',
	role: null,
	action,
	diffs: [],
	metadata: {},
	...patch,
});
const history = (entries: EditLogEntry[], versions = [version()]): VoucherHistory => ({ versions, entries });

describe('the history beneath a voucher (D5)', () => {
	it('tells a drafted, edited, confirmed and edited-again entry as drawn', () => {
		const steps = historySteps(
			history(
				[
					entry('voucher.drafted', {
						who: null,
						metadata: {
							bankLine: 'IMPS/RFND/ST2612000044/CHG INCL',
							why: 'rule:CHG',
							lines: [
								{
									ledgerName: 'Bank charges',
									locationName: 'Kolkata',
									debitPaise: 424,
									creditPaise: 0,
								},
								{
									ledgerName: 'HDFC current',
									locationName: 'Kolkata',
									debitPaise: 0,
									creditPaise: 424,
								},
							],
						},
					}),
					entry('voucher.draft_edited', {
						diffs: [1, 2, 3, 4].map((n) => ({
							field: `lines[${n}].location`,
							before: 'Kolkata warehouse',
							after: 'Salt Lake store',
						})),
					}),
					entry('voucher.confirmed', {
						metadata: {
							number: 'PV/26-27/000231',
							matchedTo: [
								{ number: 'RF/26-27/000014', paise: 10_000 },
								{ number: 'PV/26-27/000231', paise: 500 },
							],
						},
					}),
					entry('accounts.voucher.post', { metadata: { number: 'PV/26-27/000231' } }),
					entry('accounts.voucher.reverse'),
					entry('voucher.edited', {
						who: 'Owner',
						diffs: [
							{ field: 'line:1:ledgerId', before: 'charges', after: 'sms' },
							{ field: 'narration', before: '', after: 'SMS fee' },
						],
						metadata: { version: 2, reason: 'the bank’s SMS fee', bank: 'kept', number: 'PV/26-27/000231' },
					}),
				],
				[version(), version({ id: 'jv_2', version: 2 })],
			),
			words(),
		);
		expect(steps.map((s) => [s.icon, s.what, s.who])).toEqual([
			['ri-magic-line', 'vh_drafted', 'vh_the_app'],
			['ri-edit-line', 'vh_edited_before_confirming', 'Accountant'],
			['ri-check-line', 'vh_confirmed', 'Accountant'],
			['ri-history-line', 'vh_edited_version{"version":2}', 'Owner'],
		]);
		expect(steps[0]?.lines).toEqual([
			'vh_from_bank_line{"line":"IMPS/RFND/ST2612000044/CHG INCL"}vh_by_rule{"rule":"CHG"}',
			'vh_lines_at{"lines":"Bank charges ₹4.24 · HDFC current ₹4.24","location":"Kolkata"}',
		]);
		expect(steps[1]?.lines).toEqual([
			'vh_line_field_changed{"field":"vh_field_location","where":"vh_on_all_lines{\\"count\\":4}","before":"Kolkata warehouse","after":"Salt Lake store"}',
		]);
		expect(steps[2]?.lines).toEqual([
			'vh_posted_as{"number":"PV/26-27/000231","version":1}',
			'vh_bank_line_matched{"entries":"RF/26-27/000014 (₹100.00) vh_and PV/26-27/000231 (₹5.00)"}',
		]);
		expect(steps[3]?.lines[0]).toBe('vh_reason{"reason":"the bank’s SMS fee"}');
		expect(steps[3]?.lines[1]).toBe(
			'vh_line_field_changed{"field":"vh_field_ledger","where":"vh_on_line{\\"line\\":1}","before":"L:charges","after":"L:sms"} vh_narration_added',
		);
		expect(steps[3]?.lines[2]).toMatch(/^vh_in_books_kept\{"before":1,"version":2,"day":"/);
		expect(steps[3]?.when).toBe(historyWhen('2026-12-18T04:32:00.000Z'));
	});

	it('tells a voucher posted by hand once, a document’s entry, a reversal, and steps it doesn’t know', () => {
		const byHand = historySteps(
			history([
				entry('accounts.voucher.post', { metadata: { number: 'JV/26-27/000123' } }),
				entry('accounts.voucher.post', { metadata: { number: 'JV/26-27/000123' } }),
				entry('voucher.reversed', { metadata: { reason: 'Paid twice', date: '2026-12-20', number: 'JV/2' } }),
				entry('voucher.reversed', { metadata: { automatic: true, date: '2026-12-21', number: 'JV/3' } }),
				entry('voucher.reversed', { metadata: { date: '2026-12-22' } }),
				entry('document.lock.take_over'),
			]),
			words(),
		);
		expect(byHand.map((s) => s.what)).toEqual([
			'vh_posted',
			'vh_reversed',
			'vh_reversed',
			'vh_reversed',
			'document.lock.take_over',
		]);
		expect(byHand[0]?.lines).toEqual([
			'vh_posted_as{"number":"JV/26-27/000123","version":1}',
			'L:charges ₹4.24 · L:cgst ₹0.38 · L:sgst ₹0.38 · L:hdfc ₹5.00'.replace(
				/^(.*)$/,
				'vh_lines_at{"lines":"$1","location":"P:kol"}',
			),
		]);
		expect(byHand[1]?.lines).toEqual([
			'vh_reason{"reason":"Paid twice"}',
			`vh_reversed_by{"number":"JV/2","day":"${historyDay('2026-12-20')}"}`,
		]);
		expect(byHand[2]?.lines[0]).toBe('vh_reversed_on_its_day');
		expect(byHand[3]?.lines).toEqual([
			'vh_reason{"reason":""}',
			`vh_reversed_by{"number":"","day":"${historyDay('2026-12-22')}"}`,
		]);
		expect(byHand[4]?.lines).toEqual([]);
		const document = historySteps(
			history(
				[entry('accounts.voucher.post', { metadata: { number: 'JV/9' } })],
				[
					version({
						source: { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000014' },
						lines: [line('a', 100, 0, 'kol'), line('b', 0, 100, 'salt')],
					}),
				],
			),
			words({ byDocument: true }),
		);
		expect(document[0]).toMatchObject({ icon: 'ri-file-text-line', what: 'vh_posted_by_document' });
		expect(document[0]?.lines).toEqual(['vh_document_posted{"kind":"Refund voucher","number":"RF/26-27/000014"}']);
		const noNumber = historySteps(
			history([entry('accounts.voucher.post', { metadata: { number: 'JV/9' } })]),
			words({ byDocument: true }),
		);
		expect(noNumber[0]?.lines[0]).toBe('vh_document_posted{"kind":"Refund voucher","number":"JV/9"}');
		// B7-ED5: a stock transfer says what it did, as drawn ("was dispatched and posted this entry").
		const transfer = historySteps(
			history(
				[entry('accounts.voucher.post', { metadata: { number: 'JV/9' } })],
				[version({ source: { type: 'stockTransfer', id: 'tr_1', number: 'TR/26-27/000001' } })],
			),
			words({ byDocument: true, documentKind: 'Stock transfer', documentType: 'stockTransfer' }),
		);
		expect(transfer[0]?.lines).toEqual([
			'vh_document_posted_stockTransfer{"kind":"Stock transfer","number":"TR/26-27/000001"}',
		]);
		// No versions read (never in practice): the posting has nothing to tell.
		expect(historySteps(history([entry('accounts.voucher.post')], []), words())).toEqual([]);
	});

	it('names one matched entry alone, and a whole line by its credit', () => {
		const [step] = historySteps(
			history([
				entry('voucher.confirmed', {
					metadata: { number: 'PV/1', matchedTo: [{ number: 'PV/1', paise: 500 }] },
				}),
			]),
			words(),
		);
		expect(step?.lines[1]).toBe('vh_bank_line_matched{"entries":"PV/1 (₹5.00)"}');
		expect(
			changeWords(
				[{ field: 'line:2', before: { ledgerId: 'hdfc', locationId: 'kol', debitPaise: 0, creditPaise: 500 } }],
				2,
				words(),
			),
		).toEqual([
			'vh_line_removed{"line":2,"words":"vh_line_words{\\"ledger\\":\\"L:hdfc\\",\\"amount\\":\\"₹5.00\\",\\"location\\":\\"P:kol\\"}"}',
		]);
	});

	it('gives a hand posting’s lines with each location when they differ', () => {
		const [step] = historySteps(
			history(
				[entry('accounts.voucher.post', { metadata: { number: 'JV/7' } })],
				[version({ lines: [line('a', 100, 0, 'kol'), line('b', 0, 100, 'salt')] })],
			),
			words(),
		);
		expect(step?.lines).toEqual(['vh_posted_as{"number":"JV/7","version":1}', 'L:a ₹1.00 · L:b ₹1.00']);
	});

	it('copes with steps missing their details', () => {
		const steps = historySteps(
			history(
				[
					entry('voucher.drafted'),
					entry('voucher.draft_edited'),
					entry('voucher.confirmed'),
					entry('voucher.edited', { metadata: { version: 3 } }),
				],
				[],
			),
			words(),
		);
		expect(steps.map((s) => s.lines)).toEqual([
			['vh_from_bank_line{"line":""}.'],
			[''],
			['vh_posted_as{"number":"","version":1}'],
			['vh_reason{"reason":""}', expect.stringMatching(/^vh_in_books_none\{"before":2,"version":3/)],
		]);
	});
});

describe('exactly what changed (D5)', () => {
	it('says lines added, removed and changed, from an edit or a draft', () => {
		const whole = { ledgerId: 'cgst', locationId: 'kol', debitPaise: 76, creditPaise: 0 };
		expect(
			changeWords(
				[
					{ field: 'line:3', after: whole },
					{ field: 'line:4', before: whole },
					{ field: 'line:5', before: whole, after: { ...whole, debitPaise: 80 } },
					{ field: 'lines[2]', before: null, after: 'Input CGST ₹0.38' },
					{ field: 'lines[6]', before: 'Input SGST ₹0.38', after: null },
				],
				4,
				words(),
			),
		).toEqual([
			'vh_line_added{"line":3,"words":"vh_line_words{\\"ledger\\":\\"L:cgst\\",\\"amount\\":\\"₹0.76\\",\\"location\\":\\"P:kol\\"}"}',
			'vh_line_removed{"line":4,"words":"vh_line_words{\\"ledger\\":\\"L:cgst\\",\\"amount\\":\\"₹0.76\\",\\"location\\":\\"P:kol\\"}"}',
			'vh_line_changed{"line":5,"before":"vh_line_words{\\"ledger\\":\\"L:cgst\\",\\"amount\\":\\"₹0.76\\",\\"location\\":\\"P:kol\\"}","after":"vh_line_words{\\"ledger\\":\\"L:cgst\\",\\"amount\\":\\"₹0.80\\",\\"location\\":\\"P:kol\\"}"}',
			'vh_line_added{"line":2,"words":"Input CGST ₹0.38"}',
			'vh_line_removed{"line":6,"words":"Input SGST ₹0.38"}',
		]);
	});

	it('names each field in its own words, and says the same change on several lines once', () => {
		const said = changeWords(
			[
				{ field: 'line:1:locationId', before: 'kol', after: 'salt' },
				{ field: 'line:2:locationId', before: 'kol', after: 'salt' },
				{ field: 'line:3:locationId', before: 'kol', after: 'salt' },
				{ field: 'line:1:debitPaise', before: 424, after: 500 },
				{ field: 'line:2:creditPaise', before: 500, after: 0 },
				{ field: 'line:3:narration', before: '', after: 'December' },
				{ field: 'lines[1].ledger', before: 'Bank charges', after: 'SMS charges' },
				{ field: 'lines[2].ledger', before: 'Bank charges', after: 'SMS charges' },
				{ field: 'lines[3].debit', before: 38, after: null },
				{ field: 'lines[3].colour', before: 'red', after: 'blue' },
				{ field: 'narration', before: 'Rent', after: '' },
				{ field: 'narration', before: 'Rent', after: 'Rent for December' },
				{ field: 'kind', before: 'payment', after: 'journal' },
				{ field: 'date', before: '2026-12-18', after: '2026-12-19' },
				{ field: 'reverseOn', before: null, after: '2027-01-01' },
				{ field: 'attachments', before: 'bill.pdf', after: '' },
			],
			4,
			words(),
		);
		expect(said).toEqual([
			'vh_line_field_changed{"field":"vh_field_location","where":"vh_on_lines{\\"lines\\":\\"1, 2 vh_and 3\\"}","before":"P:kol","after":"P:salt"}',
			'vh_line_field_changed{"field":"vh_field_debit","where":"vh_on_line{\\"line\\":1}","before":"₹4.24","after":"₹5.00"}',
			'vh_line_field_changed{"field":"vh_field_credit","where":"vh_on_line{\\"line\\":2}","before":"₹5.00","after":"₹0.00"}',
			'vh_line_field_changed{"field":"vh_field_note","where":"vh_on_line{\\"line\\":3}","before":"—","after":"December"}',
			'vh_line_field_changed{"field":"vh_field_ledger","where":"vh_on_lines{\\"lines\\":\\"1 vh_and 2\\"}","before":"Bank charges","after":"SMS charges"}',
			'vh_line_field_changed{"field":"vh_field_debit","where":"vh_on_line{\\"line\\":3}","before":"₹0.38","after":"—"}',
			'vh_line_field_changed{"field":"vh_field_note","where":"vh_on_line{\\"line\\":3}","before":"red","after":"blue"}',
			'vh_narration_removed',
			'vh_field_changed{"field":"vh_field_narration","before":"Rent","after":"Rent for December"}',
			'vh_field_changed{"field":"vh_field_kind","before":"accounts_kind_payment","after":"accounts_kind_journal"}',
			`vh_field_changed{"field":"vh_field_date","before":"${historyDay('2026-12-18')}","after":"${historyDay('2026-12-19')}"}`,
			`vh_field_changed{"field":"vh_field_reverseOn","before":"—","after":"${historyDay('2027-01-01')}"}`,
			'vh_field_changed{"field":"vh_field_attachments","before":"bill.pdf","after":"—"}',
		]);
		expect(historyShortDay('2026-12-19T10:00:00.000Z')).toMatch(/19 Dec/);
	});
});
