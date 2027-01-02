import { NotFoundException } from '@nestjs/common';

import { codedRefusal } from '../coded-refusal';

/**
 * The record a once-only save added, read for its second answer. One that was removed since answers as not there;
 * `OnceInterceptor` tells the person that it was saved and has been removed.
 */
export function stillThere<T>(record: T | null | undefined): T {
	if (record === null || record === undefined)
		throw new NotFoundException(codedRefusal('once_saved_removed', 'once_saved_removed'));
	return record;
}
