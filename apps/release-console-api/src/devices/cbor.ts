/**
 * The small part of CBOR (RFC 8949) that WebAuthn uses: whole numbers, byte and text strings, arrays, maps, tags and
 * the simple values. A passkey's attestation object and its COSE public key are written in it. Lengths must be
 * definite, and nesting stops at 16 levels; anything else is refused rather than guessed.
 */
export type Cbor = number | string | Uint8Array | boolean | null | undefined | Cbor[] | Map<Cbor, Cbor>;

export class CborError extends Error {}

const MAX_DEPTH = 16;

/** Reads one CBOR item at `start`; answers it and where the next item begins. */
export function decodeCbor(bytes: Uint8Array, start = 0): { value: Cbor; end: number } {
	let at = start;
	const need = (n: number): void => {
		if (at + n > bytes.length) throw new CborError('The CBOR data ends early.');
	};
	const byte = (): number => {
		need(1);
		return bytes[at++] as number;
	};
	const length = (info: number): number => {
		if (info < 24) return info;
		const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
		if (size === 0) throw new CborError('Indefinite or reserved CBOR lengths are not used here.');
		need(size);
		let n = 0n;
		for (let i = 0; i < size; i++) n = (n << 8n) | BigInt(bytes[at++] as number);
		if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborError('A CBOR number is too large.');
		return Number(n);
	};
	const item = (depth: number): Cbor => {
		if (depth > MAX_DEPTH) throw new CborError('The CBOR data nests too deeply.');
		const head = byte();
		const major = head >> 5;
		const info = head & 31;
		if (major === 7) {
			if (info === 20) return false;
			if (info === 21) return true;
			if (info === 22) return null;
			if (info === 23) return undefined;
			throw new CborError('Floating-point and other simple CBOR values are not used here.');
		}
		const n = length(info);
		switch (major) {
			case 0:
				return n;
			case 1:
				return -1 - n;
			case 2:
				need(n);
				at += n;
				return bytes.slice(at - n, at);
			case 3:
				need(n);
				at += n;
				return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(at - n, at));
			case 4:
				// Every item takes at least one byte, so a count past what is left is refused before any work.
				need(n);
				return Array.from({ length: n }, () => item(depth + 1));
			case 5: {
				need(2 * n);
				const map = new Map<Cbor, Cbor>();
				for (let i = 0; i < n; i++) {
					const key = item(depth + 1);
					map.set(key, item(depth + 1));
				}
				return map;
			}
			default:
				// Major type 6: a tag, whose meaning WebAuthn never needs; its content is what counts.
				return item(depth + 1);
		}
	};
	const value = item(0);
	return { value, end: at };
}
