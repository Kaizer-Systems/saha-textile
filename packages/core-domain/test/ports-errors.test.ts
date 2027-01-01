import { describe, expect, it } from 'vitest';

import { DocumentRenderError } from '../src/ports/document-renderer.port';
import { EDocRefusedError, EDocUnavailableError } from '../src/ports/edocs.port';
import { GiftCardLineIssuedError } from '../src/ports/gift-card.repository';
import {
	CouponUsedUpError,
	DuplicateCouponCodeError,
	DuplicateOrderKeyError,
	NOT_CONNECTED_EINVOICE,
	NOT_CONNECTED_EWAYBILL,
	StaleRevisionError,
} from '../src/ports/orders-build.port';
import { OnceKeyBusyError, OnceKeyTakenError } from '../src/ports/once-key.repository';
import { PaperLeafOutsideError, PaperLeafTakenError, PaperPrefixTakenError } from '../src/ports/paper-book.repository';
import { StaleVersionError, StockMovementRefusedError } from '../src/ports/purchasing.repository';

describe('the errors ports raise', () => {
	it('carry what went wrong, by name', () => {
		expect(new DocumentRenderError('document_too_large', '812 of 1024 MB').detail).toBe('812 of 1024 MB');
		expect(new DocumentRenderError('document_too_slow')).toMatchObject({
			detail: '',
			name: 'DocumentRenderError',
			fault: 'document_too_slow',
			message: 'document_too_slow',
		});
		const stale = new StaleRevisionError('order', 'o1');
		expect(stale).toMatchObject({
			name: 'StaleRevisionError',
			entity: 'order',
			id: 'o1',
			changedBy: null,
			changedAt: null,
		});
		expect(stale.message).toBe('order o1 was changed by another save');
		expect(new StaleRevisionError('order', 'o1', 'u1', '2026-11-20')).toMatchObject({
			changedBy: 'u1',
			changedAt: '2026-11-20',
		});
		expect(new DuplicateOrderKeyError('idempotencyKey')).toMatchObject({
			name: 'DuplicateOrderKeyError',
			key: 'idempotencyKey',
			message: 'Duplicate order idempotencyKey',
		});
		expect(new CouponUsedUpError('c1')).toMatchObject({
			name: 'CouponUsedUpError',
			message: 'Coupon c1 has no uses left',
		});
		expect(new DuplicateCouponCodeError('TEN')).toMatchObject({
			name: 'DuplicateCouponCodeError',
			message: 'Coupon code TEN is taken',
		});
		const current = { version: 3, updatedAt: '2026-11-20', updatedBy: null };
		expect(new StaleVersionError('entry', 'pe1', current)).toMatchObject({
			name: 'StaleVersionError',
			current,
			message: 'entry pe1 was changed by someone else',
		});
		expect(new StockMovementRefusedError('v1')).toMatchObject({
			name: 'StockMovementRefusedError',
			variantId: 'v1',
			message: 'stock movement refused for v1',
		});
		expect(new EDocRefusedError('2150', 'Duplicate IRN')).toMatchObject({
			name: 'EDocRefusedError',
			code: '2150',
			message: 'Duplicate IRN',
		});
		expect(new EDocUnavailableError('timeout')).toMatchObject({ name: 'EDocUnavailableError', message: 'timeout' });
		expect(new GiftCardLineIssuedError('ord_1', 'line_1')).toMatchObject({
			name: 'GiftCardLineIssuedError',
			orderId: 'ord_1',
			lineId: 'line_1',
			message: 'Order ord_1 line line_1 already has its gift card',
		});
		expect(new OnceKeyTakenError()).toMatchObject({ name: 'OnceKeyTakenError', message: 'once_key_taken' });
		expect(new OnceKeyBusyError()).toMatchObject({ name: 'OnceKeyBusyError', message: 'once_key_busy' });
	});

	it('name the paper book’s prefix, and the leaf that is taken or outside the book', () => {
		expect(new PaperPrefixTakenError('HB/')).toMatchObject({
			name: 'PaperPrefixTakenError',
			prefix: 'HB/',
			message: 'The prefix HB/ belongs to another paper book',
		});
		const line = { state: 'cancelled', number: 'HB/0042' } as never;
		expect(new PaperLeafTakenError(line)).toMatchObject({
			name: 'PaperLeafTakenError',
			line,
			message: 'Leaf HB/0042 is already cancelled',
		});
		expect(new PaperLeafOutsideError('pb_hb', 101)).toMatchObject({
			name: 'PaperLeafOutsideError',
			bookId: 'pb_hb',
			leaf: 101,
			message: 'Leaf 101 is outside the paper book pb_hb',
		});
	});

	it('answer “not connected” while no e-document service is', async () => {
		expect(NOT_CONNECTED_EINVOICE.connected).toBe(false);
		expect(await NOT_CONNECTED_EINVOICE.raise({} as never)).toEqual({ kind: 'notConnected' });
		expect(await NOT_CONNECTED_EWAYBILL.raise({} as never)).toEqual({ kind: 'notConnected' });
	});
});
