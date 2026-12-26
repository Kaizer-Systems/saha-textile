import { PaymentRequestModel } from '../models/orders-build.model';

/**
 * Migration 0073 (24 Dec 2026). A payment request once stored its whole forwarding link, `<shop>/pay/<token>`, beside
 * the hash of that token, so whoever could read the database or a backup could open the pay page of any order with a
 * request. The link is no longer stored: its token is worked out from the request's id with a server key when an
 * answer needs it, and the database holds only the token's hash.
 *
 * This step blanks the link on every request that still holds one. Nothing else of a request is written: its token's
 * hash, amount, status, gateway request and history stay, so a link a customer already holds opens as before until
 * it ends. A request written this way cannot have its link built again (its token was random); the app gives it a
 * new one the first time the request is sent again, and the one that was stored stops opening then.
 *
 * Safe to run twice: only a row that still holds a link is written, so a second run finds none. A run stopped
 * half-way blanks the rest when it runs again. Backups taken before this step still hold the links they were taken
 * with, until they age out.
 */
export async function blankStoredPayLinks(now = new Date()): Promise<string> {
	const stored = { ourUrl: { $type: 'string' as const } };
	const open = await PaymentRequestModel.countDocuments({
		...stored,
		status: 'active',
		expiresAt: { $gt: now.toISOString() },
	}).exec();
	const blanked = (await PaymentRequestModel.updateMany(stored, { $set: { ourUrl: null } }).exec()).modifiedCount;
	const links = (n: number) => `${n} stored payment link${n === 1 ? '' : 's'}`;
	return `${links(blanked)} blanked; ${open} of them on a request still open, which gets a new link the first time it is sent again`;
}
