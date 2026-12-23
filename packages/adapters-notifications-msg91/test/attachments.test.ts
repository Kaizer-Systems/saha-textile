import { describe, expect, it } from 'vitest';

import { attachmentProblem, MSG91_EMAIL_ATTACHMENTS, toMsg91Attachment } from '../src/attachments.js';
import type { Msg91Attachment } from '../src/types.js';

const pdf = (overrides: Partial<Msg91Attachment> = {}): Msg91Attachment => ({
	fileName: 'INV-25-26-000123.pdf',
	contentType: 'application/pdf',
	bytes: new TextEncoder().encode('%PDF-1.7 invoice'),
	...overrides,
});

describe('attachmentProblem', () => {
	it('lets an email go with no files, and with files it can carry', () => {
		expect(attachmentProblem('email', [])).toBeNull();
		expect(attachmentProblem('sms', [])).toBeNull();
		expect(
			attachmentProblem('email', [pdf(), pdf({ fileName: 'receipt.png', contentType: 'image/png' })]),
		).toBeNull();
	});

	it.each(['sms', 'whatsapp'] as const)('keeps files off %s', (channel) => {
		expect(attachmentProblem(channel, [pdf()])).toBe(`Attachments go by email only, not by ${channel}`);
	});

	it('refuses more files than one email carries', () => {
		const files = Array.from({ length: MSG91_EMAIL_ATTACHMENTS.maxFiles + 1 }, () => pdf());
		expect(attachmentProblem('email', files)).toBe('An email carries at most 10 attachments, not 11');
	});

	it.each([
		['a blank name', '   '],
		['a name longer than 255 characters', `${'a'.repeat(252)}.pdf`],
		['a folder in the name', 'invoices/INV-1.pdf'],
		['a Windows folder in the name', 'invoices\\INV-1.pdf'],
		['a line break in the name', 'INV-1.pdf\r\nBcc: someone'],
	])('refuses %s, naming the file by its place only', (_label, fileName) => {
		expect(attachmentProblem('email', [pdf(), pdf({ fileName })])).toBe(
			'Attachment 2 needs a plain file name of up to 255 characters',
		);
	});

	it.each(['', 'pdf', 'application/pdf; charset=binary', 'application/pdf,x'])(
		'refuses the content type "%s"',
		(contentType) => {
			expect(attachmentProblem('email', [pdf({ contentType })])).toBe(
				'Attachment 1 needs a content type such as application/pdf',
			);
		},
	);

	it('refuses an empty file', () => {
		expect(attachmentProblem('email', [pdf({ bytes: new Uint8Array(0) })])).toBe('Attachment 1 is empty');
	});

	it('refuses files that together pass 10 MB, and takes exactly 10 MB', () => {
		const half = MSG91_EMAIL_ATTACHMENTS.maxTotalBytes / 2;
		expect(
			attachmentProblem('email', [pdf({ bytes: new Uint8Array(half) }), pdf({ bytes: new Uint8Array(half) })]),
		).toBeNull();
		expect(
			attachmentProblem('email', [
				pdf({ bytes: new Uint8Array(half) }),
				pdf({ bytes: new Uint8Array(half + 1) }),
			]),
		).toBe('Attachments come to 10.0 MB; an email carries at most 10 MB');
		expect(attachmentProblem('email', [pdf({ bytes: new Uint8Array(12 * 1024 * 1024) })])).toBe(
			'Attachments come to 12.0 MB; an email carries at most 10 MB',
		);
	});
});

describe('toMsg91Attachment', () => {
	it('sends the file itself as a base64 data URI', () => {
		expect(toMsg91Attachment(pdf())).toEqual({
			fileName: 'INV-25-26-000123.pdf',
			file: `data:application/pdf;base64,${Buffer.from('%PDF-1.7 invoice').toString('base64')}`,
		});
	});

	it('encodes only the bytes a view covers', () => {
		const whole = new TextEncoder().encode('xxPDFyy');
		expect(toMsg91Attachment(pdf({ bytes: whole.subarray(2, 5) })).file).toBe(
			`data:application/pdf;base64,${Buffer.from('PDF').toString('base64')}`,
		);
	});
});
