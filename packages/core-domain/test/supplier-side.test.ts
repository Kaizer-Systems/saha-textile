import { describe, expect, it } from 'vitest';

import { GstinTakenError, NumberAlreadyIssuedError, SupplierIncompleteError } from '../src/ports/purchasing.repository';
import { partyGst, supplierSide, supplierSideMissing } from '../src/purchasing/supplier-side';

/** A made-up GSTIN: State 19, the holder's PAN inside it. */
const GSTIN = '19AAAAA0000A1Z5';

describe('a party’s supplier side, the same from both forms', () => {
	it('takes a registered party’s State and PAN from its GSTIN, whatever was typed', () => {
		expect(partyGst({ kind: 'regular', gstin: GSTIN, pan: 'ZZZZZ9999Z', stateCode: '27' })).toEqual({
			kind: 'regular',
			gstin: GSTIN,
			pan: 'AAAAA0000A',
			stateCode: '19',
		});
	});

	it('keeps no GSTIN for an unregistered party, and its own PAN and State', () => {
		expect(partyGst({ kind: 'unregistered', gstin: null, pan: 'BBBBB1111B', stateCode: '27' })).toEqual({
			kind: 'unregistered',
			gstin: null,
			pan: 'BBBBB1111B',
			stateCode: '27',
		});
		expect(partyGst({ kind: 'unregistered', gstin: GSTIN, pan: null, stateCode: '27' }).gstin).toBeNull();
	});

	it('works the tax type out from the kind and the two States', () => {
		const typed = { gstin: GSTIN, pan: null, stateCode: '', paymentTermsDays: 30, usesItemCodes: true };
		const at = (home: string) => supplierSide({ ...typed, kind: 'regular' }, home);
		expect(at('19')).toMatchObject({ paymentTermsDays: 30, usesItemCodes: true, stateCode: '19' });
		expect(at('19').taxType).not.toBe(at('27').taxType);
		expect(supplierSide({ ...typed, kind: 'unregistered', gstin: null, stateCode: '19' }, '19').taxType).not.toBe(
			at('19').taxType,
		);
	});

	it('names what a party saved before the Businesses form kept these fields still lacks', () => {
		expect(supplierSideMissing({ legalName: 'Old party' })).toEqual([
			'kind',
			'paymentTermsDays',
			'usesItemCodes',
			'taxType',
		]);
		expect(
			supplierSideMissing({ kind: 'regular', paymentTermsDays: 0, usesItemCodes: false, taxType: null }),
		).toEqual(['taxType']);
	});
});

describe('what a purchases store refuses in words', () => {
	it('names the supplier and the fields it lacks', () => {
		const error = new SupplierIncompleteError('pty_1', 'Old party', ['kind', 'taxType']);
		expect(error).toMatchObject({ name: 'SupplierIncompleteError', id: 'pty_1', legalName: 'Old party' });
		expect(error.missing).toEqual(['kind', 'taxType']);
		expect(error.message).toContain('kind, taxType');
	});

	it('names a GSTIN another party has, and a number already issued', () => {
		expect(new GstinTakenError(GSTIN)).toMatchObject({ name: 'GstinTakenError', gstin: GSTIN });
		const issued = new NumberAlreadyIssuedError({ series: 'taxInvoice', scope: 'gst_wb', year: '2026-27' }, 'TI/1');
		expect(issued).toMatchObject({ name: 'NumberAlreadyIssuedError', number: 'TI/1' });
		expect(issued.message).toBe('TI/1 was already issued in taxInvoice for gst_wb');
	});
});
