import { DocumentRenderError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { lostDocument } from '../src/worker/lost-document';

const job = {
	id: '7',
	data: {
		kind: 'stockCount',
		html: `<table>${'<tr><td>x</td></tr>'.repeat(1_500)}</table>`,
		title: 'Ledger: Rina Ghosh',
	},
};

describe('the line the log keeps of a document that could not be drawn', () => {
	it('says which paper, how long it is and why, and never its title, which can name a person', () => {
		const said = lostDocument(job, new DocumentRenderError('document_too_large', '812 of 1024 MB held'));
		expect(said).toBe(
			'Document 7 (stockCount, 1500 table rows, 29 thousand letters) failed: document_too_large: 812 of 1024 MB held',
		);
		expect(said).not.toContain('Rina');
	});

	it('says what it knows where the fault has no detail, is another one, or the job is gone', () => {
		expect(lostDocument(job, new DocumentRenderError('document_too_slow'))).toMatch(/failed: document_too_slow$/);
		expect(lostDocument(job, new Error('logo could not be read'))).toMatch(/failed: logo could not be read$/);
		expect(lostDocument(undefined, new Error('gone'))).toBe('A document failed: gone');
	});
});
