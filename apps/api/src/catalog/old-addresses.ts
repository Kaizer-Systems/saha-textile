import type { SeoRedirect } from '@saha-textile/contracts';
import {
	collapseRedirectTarget,
	repointedRows,
	type SeoRedirectRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';
import { randomUUID } from 'node:crypto';

/**
 * How the old addresses follow the pages, the same for a product, a category with everything under it and a blog post.
 * Every function runs inside the step that saves the page, so that a page and its old addresses are saved together or
 * not at all, and takes its turn among all steps that change old addresses (`OLD_ADDRESSES_TURN`).
 */

/** One page's address before a save and after it. */
export interface AddressMove {
	from: string;
	to: string;
}

export interface AddressChange {
	/** The pages whose address changed. */
	moves: readonly AddressMove[];
	/**
	 * The addresses at which this step puts a page on the shop: a live page's new address, or the address of a page that
	 * goes live. The address of a draft or a hidden page is not among them, whatever its row says.
	 */
	live: readonly string[];
	/** What the rows for the old addresses say they are for. */
	about: Pick<SeoRedirect, 'reason' | 'entityType' | 'entityId'>;
}

const newId = (): string => `redir_${randomUUID()}`;

/** Saves where an old address leads and points the ones that led to it straight there. */
export async function saveOldAddress(
	redirects: SeoRedirectRepository,
	input: Omit<SeoRedirect, 'id'>,
	context?: TransactionContext,
): Promise<SeoRedirect> {
	const existing = await redirects.findBySource(input.sourcePath, context);
	const saved = await redirects.save({ ...input, id: existing?.id ?? newId() }, context);
	const others = (await redirects.list(context)).filter((row) => row.sourcePath !== saved.sourcePath);
	for (const row of repointedRows(others, saved)) await redirects.save(row, context);
	return saved;
}

/**
 * Makes the old addresses follow pages that moved or came onto the shop, and answers the rows that went for it.
 *
 * An address that is a live page's own leads nowhere else any more, so its row goes first. Kept, it would send the new
 * row on to where that page once was: a loop, or somebody else's page. The row of an address whose page is not on the
 * shop stays, unless it leads back to the very page that is moving there. No row is saved for an address that a page of
 * the same step takes over, as when two pages change places; the older addresses of each still follow it.
 */
export async function followAddresses(
	redirects: SeoRedirectRepository,
	{ moves, live, about }: AddressChange,
	context?: TransactionContext,
): Promise<SeoRedirect[]> {
	const gone: SeoRedirect[] = [];
	const drop = async (sourcePath: string) => {
		const row = await redirects.findBySource(sourcePath, context);
		if (!row) return;
		await redirects.remove(sourcePath, context);
		gone.push(row);
	};
	for (const address of live) await drop(address);
	if (!moves.length) return gone;
	let rows = await redirects.list(context);
	for (const { from, to } of moves) {
		if (!('error' in collapseRedirectTarget(from, to, 301, rows))) continue;
		await drop(to);
		rows = rows.filter((row) => row.sourcePath !== to);
	}
	// The list as every page left it: of two that change places, neither one's older addresses are moved twice.
	const older = rows.filter((row) => !moves.some(({ from }) => from === row.sourcePath));
	for (const { from, to } of moves) {
		const row = { sourcePath: from, statusCode: 301 as const, targetPath: to, ...about };
		const existing = rows.find(({ sourcePath }) => sourcePath === from);
		if (!live.includes(from)) await redirects.save({ ...row, id: existing?.id ?? newId() }, context);
		for (const other of repointedRows(older, row)) await redirects.save(other, context);
	}
	return gone;
}

/**
 * What the edit log says of the rows that went although a person had typed them: which address, and where it led. The
 * rows the shop had made itself go without a line, as they came; the "gone" of a deleted post counts as typed.
 */
export const typedRowsGone = (gone: readonly SeoRedirect[]) =>
	gone
		.filter((row) => row.reason === 'manual')
		.map((row) => ({
			sourcePath: row.sourcePath,
			statusCode: row.statusCode,
			targetPath: row.targetPath ?? null,
			because: 'page_live',
		}));
