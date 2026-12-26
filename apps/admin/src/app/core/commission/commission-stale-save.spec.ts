import { HttpErrorResponse } from '@angular/common/http';

import { describe, expect, it } from 'vitest';

import { commissionProblemText } from './commission.gateway';

/** A commission rule set saved on top of someone else's change says who saved first, as the shipping rule pages do. */

const words = { translate: (key: string, params?: Record<string, unknown>) => `${key}${JSON.stringify(params ?? {})}` };
const stale = (params: object) =>
	new HttpErrorResponse({
		status: 409,
		error: { error: { message: 'stale_revision', issues: [{ code: 'stale_revision', params }] } },
	});

describe('a commission rule set someone else changed first', () => {
	it('names who saved it and when', () => {
		const said = commissionProblemText(
			stale({ changedAt: '2026-01-05T12:30:00.000Z', changedBy: 'Asha Pal' }),
			words,
		);
		expect(said).toContain('ship_err_stale_revision_by');
		expect(said).toContain('"name":"Asha"');
		expect(said).toContain('18:00');
	});

	it('says only that it changed when the server names nobody', () => {
		expect(commissionProblemText(stale({}), words)).toBe('ship_err_stale_revision{}');
	});
});
