import { BadRequestException } from '@nestjs/common';
import { ApiErrorResponse } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { HttpExceptionFilter } from '../src/common/http-exception.filter';

/** The one error envelope, for refusals that reach the filter in an unusual shape. */

function answer(thrown: unknown, request: Record<string, unknown> = { id: 'req_test_1' }) {
	const send = vi.fn();
	const header = vi.fn(() => ({ send }));
	const status = vi.fn(() => ({ header, send }));
	const http = { getRequest: () => ({ method: 'POST', url: '/cart', ...request }), getResponse: () => ({ status }) };
	new HttpExceptionFilter().catch(thrown, { switchToHttp: () => http } as never);
	return { error: ApiErrorResponse.parse(send.mock.calls[0]?.[0]).error, header: header.mock.calls[0] };
}

describe('an issue in a refusal', () => {
	it('keeps its place as a list or as dotted text, and names the whole request when it gives none', () => {
		const refusal = new BadRequestException({
			message: 'Validation failed',
			issues: [
				{ path: ['items', 0, 'quantity'], message: 'Too many' },
				{ path: 'address..pin', message: 'Not a PIN' },
				{ message: 'Nothing to save' },
			],
		});
		expect(answer(refusal).error.issues).toEqual([
			{ path: ['items', 0, 'quantity'], message: 'Too many' },
			{ path: ['address', 'pin'], message: 'Not a PIN' },
			{ path: [], message: 'Nothing to save' },
		]);
	});

	it('says only that a value is invalid when its message is not text, so nothing internal rides along', () => {
		const refusal = new BadRequestException({
			message: 'Validation failed',
			issues: [{ path: 'pin', message: { query: 'made-up internals' } }],
		});
		expect(answer(refusal).error.issues).toEqual([{ path: ['pin'], message: 'Invalid value' }]);
	});
});

describe('a request with no id', () => {
	it('is answered with none, in the body and in the header', () => {
		const { error, header } = answer(new BadRequestException('no'), {});
		expect(error).toMatchObject({ code: 'bad_request', requestId: null });
		expect(header).toEqual([expect.any(String), '']);
	});
});
