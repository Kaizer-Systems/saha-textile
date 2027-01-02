import { DocumentRenderError } from '@saha-textile/core-domain';

/** The part of a render job that its line in the log is made of. */
interface LostDocument {
	id?: string | undefined;
	data: { kind: string; tableRows: number; letters: number };
}

/**
 * The log's one line on a document that couldn't be drawn: which paper, how long it is, and why. Its title stays out: a
 * statement's names the person it is for.
 */
export function lostDocument(job: LostDocument | undefined, error: Error): string {
	const why =
		error instanceof DocumentRenderError && error.detail ? `${error.message}: ${error.detail}` : error.message;
	if (!job) return `A document failed: ${why}`;
	const { kind, tableRows, letters } = job.data;
	return `Document ${job.id} (${kind}, ${tableRows} table rows, ${Math.ceil(letters / 1000)} thousand letters) failed: ${why}`;
}
