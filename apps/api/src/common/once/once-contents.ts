import { createHash } from 'node:crypto';

import { UnprocessableEntityException } from '@nestjs/common';
import type { OnceKeyRow } from '@saha-textile/core-domain';

import { codedRefusal, namesInWords } from '../coded-refusal';

/** Whose keys a visitor's are. Their second answer names nothing: whoever sends the key may be anyone. */
export const GUEST = 'guest';

/** SHA-256 (hex) of what a save was sent with: all that is kept of it. */
export const hashOf = (sent: string): string => createHash('sha256').update(sent).digest('hex');

/** Saved the first time with other contents: nothing is added, and the person is told what stands. */
export function savedAlready(row: OnceKeyRow): UnprocessableEntityException {
	const numbers = row.person === GUEST ? [] : row.added.flatMap(({ number }) => number ?? []);
	return new UnprocessableEntityException(
		numbers.length
			? codedRefusal('once_saved_already', 'once_saved_already', 'request', { number: namesInWords(numbers) })
			: codedRefusal('once_saved_already_unnumbered', 'once_saved_already_unnumbered'),
	);
}
