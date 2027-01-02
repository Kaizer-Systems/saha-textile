import type { DocumentBlock } from '@saha-textile/contracts';

/**
 * PD6 (payroll documents brief, revisions 5–6, approved 2 Dec 2026): what a saved signature must be, and which one
 * a document prints with.
 */

/** The picker's cut: 900 × 300 px. */
export const SIGNATURE_PX = { width: 900, height: 300 } as const;
/** A cut with clear paper is about 100 KB; anything far bigger isn't one. */
export const SIGNATURE_MAX_BYTES = 600_000;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's width and height from its header, or null when the bytes aren't a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
	if (bytes.length < 24 || PNG.some((value, at) => bytes[at] !== value)) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	// The first chunk is IHDR: its width and height follow the chunk's length and name.
	if (String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR') return null;
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Why a cut can't be saved as a signature, or null when it can. */
export function signatureRefusal(bytes: Uint8Array): 'not_png' | 'wrong_size' | 'too_big' | null {
	const size = pngSize(bytes);
	if (!size) return 'not_png';
	if (size.width !== SIGNATURE_PX.width || size.height !== SIGNATURE_PX.height) return 'wrong_size';
	return bytes.length > SIGNATURE_MAX_BYTES ? 'too_big' : null;
}

/**
 * The saved signature a document prints with: the one the format had when the document was issued (PD-D7, issued
 * documents keep theirs), else the format's signature now. Null prints a blank line to sign by hand.
 */
export function signatureAt(
	block: Pick<DocumentBlock, 'signatureId' | 'signatureHistory'>,
	issuedAt?: string,
): string | null {
	const history = block.signatureHistory ?? [];
	if (!issuedAt || !history.length) return block.signatureId ?? null;
	const when = Date.parse(issuedAt);
	let found: string | null = null;
	for (const entry of history) if (Date.parse(entry.from) <= when) found = entry.id;
	return found;
}

type SignedBlock = Pick<DocumentBlock, 'signatureId' | 'signatureHistory'>;

/** The block whose signature a format prints: the first one shown, else the first one it has. */
const signedBlockOf = (blocks: readonly DocumentBlock[]): DocumentBlock | undefined => {
	const all = blocks.filter((block) => block.type === 'signature');
	return all.find((block) => !block.hidden) ?? all[0];
};

/** What a format signed with from when on; one stamped before histories were kept signed so from the start. */
const historyOf = (block: SignedBlock | undefined): NonNullable<DocumentBlock['signatureHistory']> =>
	block?.signatureHistory?.length
		? block.signatureHistory
		: block?.signatureId
			? [{ id: block.signatureId, from: new Date(0).toISOString() }]
			: [];

/**
 * The blocks of a format that is switched on, with the signatures its document was issued with until now ("When a detail
 * changes", approved 31 Dec 2026: an old paper printed again keeps its own signature, on today's layout): what the format
 * in use signed with, each from its day, then this one's own from now on. Null when neither ever signed.
 */
export function signaturesOnSwitch(
	off: readonly DocumentBlock[],
	on: readonly DocumentBlock[],
	now: string,
): DocumentBlock[] | null {
	const signs = signedBlockOf(on);
	const until = historyOf(signedBlockOf(off));
	if (!signs || (!until.length && !signs.signatureId)) return null;
	const signatureHistory = [...until, { id: signs.signatureId ?? null, from: now }];
	return on.map((block) => (block === signs ? { ...block, signatureHistory } : block));
}
