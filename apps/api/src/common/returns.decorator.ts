import { SetMetadata } from '@nestjs/common';
import type { ZodType } from 'zod';

export const RETURNS_KEY = 'openapi:returns';

/** What a route answers with, as `@Returns` records it. */
export interface ReturnsMetadata {
	schema: ZodType;
	/** The success status; 200 unless the route says otherwise (a create answers 201). */
	status: number;
}

/**
 * Names the contract a route answers with, so the OpenAPI document shows the response's shape
 * (portal brief A2). Documentation only: nothing checks or reshapes the answer at run time.
 *
 * ```ts
 * @Get('breakdown')
 * @Returns(InsightBreakdownResponse)
 * ```
 */
export const Returns = (schema: ZodType, status = 200) =>
	SetMetadata<string, ReturnsMetadata>(RETURNS_KEY, { schema, status });
