/**
 * The amounts of a file from the GST portal (GSTR-2B, GSTR-6A). The portal writes them as numbers and leaves out a tax head
 * that doesn't apply. An amount written as text ("1250.00") says the same, and one that says no number is never taken for
 * nil: a return would claim, or share out, the wrong tax.
 */

/** An amount of a paper says no number: the file is refused, and the paper named. */
export class PaperAmountError extends Error {
	constructor(readonly paper: { number: string; supplier: string }) {
		super('gst_paper_amount_unreadable');
	}
}

/** A head the file leaves out: no such field, or nothing in it. */
export const leftOut = (value: unknown): boolean =>
	value === undefined || value === null || (typeof value === 'string' && !value.trim());

/** A number as text: plain, or grouped the Indian or the western way. */
const NUMBER = /^-?(\d+|\d{1,3}(,\d{2,3})+)(\.\d+)?$/;

/** Reads the amounts of one paper in paise: a head left out is nil. */
export const paperAmounts =
	(paper: { number: string; supplier: string }) =>
	(value: unknown): number => {
		if (leftOut(value)) return 0;
		const text = typeof value === 'string' ? value.trim() : '';
		const amount = NUMBER.test(text) ? Number(text.replace(/,/g, '')) : value;
		if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new PaperAmountError(paper);
		return Math.round(amount * 100);
	};
