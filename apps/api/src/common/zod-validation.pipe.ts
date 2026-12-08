import { BadRequestException, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

/**
 * Validates/parses an incoming payload against a zod schema (contracts). The schema is readable so
 * the OpenAPI document can describe each request from the very contract that checks it.
 */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
	constructor(readonly schema: ZodType<T>) {}

	transform(value: unknown): T {
		const result = this.schema.safeParse(value);
		if (!result.success) {
			throw new BadRequestException({
				message: 'Validation failed',
				issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
			});
		}
		return result.data;
	}
}
