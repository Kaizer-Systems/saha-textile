import { type BillKeyHolder, BillSeenBeforeError, LAW_YEARS, supplierPaperKeys } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BillRegister } from '../src/purchasing/bill-register';

/**
 * The one register of supplier papers (audit A-28, A-68, MC-03): a paper or its photo already in the books is refused
 * by name, a GST bill known only by its GSTIN meets the same bill entered against the supplier, and two saves at the
 * same moment end in the same words, never in a server error.
 */

const GSTIN = '19AABCM1234K1Z5';
const YEARS = { gstYears: LAW_YEARS.entries, booksStartMonth: 4 };
const holder = (over: Partial<BillKeyHolder> = {}): BillKeyHolder =>
	({
		kind: 'expenseBill',
		id: 'eb_7',
		number: 'EB/26-27/000007',
		paperNumber: 'MW/118',
		parentId: null,
		...over,
	}) as BillKeyHolder;

function build() {
	const port = {
		heldByAnother: vi.fn(async (): Promise<unknown> => null),
		hold: vi.fn(async () => undefined),
		release: vi.fn(async () => undefined),
	};
	const findByGstin = vi.fn(async (gstin: string) => (gstin === GSTIN ? { id: 'sup_mw' } : null));
	const assets: Record<string, object> = { med_1: { id: 'med_1', sha256: 'abc123' }, med_old: { id: 'med_old' } };
	const register = new BillRegister(
		port as never,
		{ years: async () => YEARS } as never,
		{ findManyByIds: async (ids: string[]) => ids.flatMap((id) => (assets[id] ? [assets[id]] : [])) } as never,
		{ findByGstin } as never,
	);
	return { register, port, findByGstin };
}
const seen = (key: string, by: BillKeyHolder) => ({ key, holder: by, claimedAt: '2026-11-20T06:00:00.000Z' });
const refused = (error: unknown) => (error as { response: { message: string; issues: unknown[] } }).response;

describe('the keys a supplier’s paper claims', () => {
	const paper = { number: 'MW/118', date: '2026-11-18' };

	it('are the supplier’s when only the GSTIN is on the paper and we know whose it is', async () => {
		const { register, findByGstin } = build();
		const keys = (over: object) => register.paperKeys({ ...paper, ...over } as never);
		const known = supplierPaperKeys({ ...paper, supplierId: 'sup_mw', supplierGstin: GSTIN } as never, YEARS);
		expect(await keys({ supplierId: null, supplierGstin: GSTIN })).toEqual(known);
		expect(await keys({ supplierId: 'sup_mw', supplierGstin: GSTIN })).toEqual(known);
		expect(findByGstin).toHaveBeenCalledTimes(1);
		// Nobody we know has it: the GSTIN's own keys only.
		const stranger = await keys({ supplierId: null, supplierGstin: '10AABCM1234K1Z9' });
		expect(stranger.length).toBeGreaterThan(0);
		expect(known).not.toEqual(expect.arrayContaining(stranger));
		// Neither a supplier nor a GSTIN: nobody is looked up.
		findByGstin.mockClear();
		expect(await keys({ supplierId: null, supplierGstin: null })).toEqual(
			supplierPaperKeys({ ...paper, supplierId: null, supplierGstin: null } as never, YEARS),
		);
		expect(findByGstin).not.toHaveBeenCalled();
	});

	it('are its photo’s too, by the file and by what is in it', async () => {
		const { register } = build();
		expect(await register.photoKeys(null)).toEqual([]);
		expect(await register.photoKeys('med_gone')).toEqual([]);
		const [whole, older] = [await register.photoKeys('med_1'), await register.photoKeys('med_old')];
		expect(whole.every((key) => key.startsWith('photo|'))).toBe(true);
		// A file kept before its fingerprint was, is known by its own id alone.
		expect([whole.length, older.length]).toEqual([2, 1]);
	});
});

describe('a paper already in the books', () => {
	it('is refused naming the document that holds it, a draft by its bill number, a photo as a photo', async () => {
		const { register, port } = build();
		const answer = async (row: unknown) => {
			port.heldByAnother.mockResolvedValueOnce(row);
			return refused(await register.refuseIfSeen(['k'], null).catch((error: unknown) => error));
		};
		expect(await answer(seen('paper|sup_mw|MW118', holder()))).toEqual({
			message: 'bill_seen_before:paper:expenseBill:EB/26-27/000007',
			issues: [
				{
					path: ['bill_seen_before', 'eb_7'],
					message: 'bill_seen_before:paper:expenseBill:EB/26-27/000007',
					code: 'bill_seen_before',
					params: {
						by: 'paper',
						kind: 'expenseBill',
						number: 'EB/26-27/000007',
						detail: 'This supplier bill is already in the books: expense bill EB/26-27/000007.',
					},
				},
			],
		});
		// A supplier's note in a bill opens the bill's page; it has no number of ours yet.
		const draft = holder({ kind: 'expenseBillCreditNote', id: 'ebn_1', parentId: 'eb_7', number: null });
		expect(await answer(seen('photo|abc123', draft))).toMatchObject({
			message: 'bill_seen_before:photo:expenseBillCreditNote:draft:MW/118',
			issues: [
				{
					path: ['bill_seen_before', 'eb_7'],
					params: {
						by: 'photo',
						number: 'MW/118',
						detail: "This bill photo is already used on a draft supplier's credit note (bill MW/118).",
					},
				},
			],
		});
		expect(await register.refuseIfSeen(['k'], null)).toBeUndefined();
	});

	it('found only as the save is written says the same, or asks to look again when it was let go meanwhile', async () => {
		const { register, port } = build();
		const clash = new BillSeenBeforeError(['paper|sup_mw|MW118']);
		const own = { kind: 'purchaseEntry', id: 'pe_1' } as const;
		port.heldByAnother.mockResolvedValueOnce(seen('paper|sup_mw|MW118', holder()));
		const named = await register.guarded(own, async () => Promise.reject(clash)).catch(refused);
		expect(named).toMatchObject({ message: 'bill_seen_before:paper:expenseBill:EB/26-27/000007' });
		expect(port.heldByAnother).toHaveBeenLastCalledWith(clash.keys, own);
		const again = await register.rethrow(own)(clash).catch(refused);
		expect(again).toMatchObject({ message: 'bill_seen_meanwhile', issues: [{ code: 'bill_seen_meanwhile' }] });
		// Anything else is the caller's to answer.
		const down = new Error('db down');
		await expect(register.guarded(own, async () => Promise.reject(down))).rejects.toBe(down);
		await expect(register.rethrow(own)(down)).rejects.toBe(down);
		expect(await register.guarded(own, async () => 'saved')).toBe('saved');
	});

	it('is held and let go in the document’s own transaction', async () => {
		const { register, port } = build();
		const context = { session: 'tx' } as never;
		await register.hold(holder(), ['k'], context, new Date('2026-11-20T06:00:00.000Z'));
		expect(port.hold).toHaveBeenCalledWith(holder(), ['k'], '2026-11-20T06:00:00.000Z', context);
		await register.release({ kind: 'expenseBill', id: 'eb_7' }, context);
		expect(port.release).toHaveBeenCalledWith({ kind: 'expenseBill', id: 'eb_7' }, context);
	});
});
