import type { INestApplication } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { ModulesContainer } from '@nestjs/core';
import { DECORATORS } from '@nestjs/swagger';
import type { ZodType } from 'zod';

import { RETURNS_KEY, type ReturnsMetadata } from './common/returns.decorator';
import { ZodValidationPipe } from './common/zod-validation.pipe';

/** A controller method the document describes, found by its explicit operation id. */
export interface RouteHandler {
	controller: abstract new (...args: never[]) => unknown;
	handler: (...args: never[]) => unknown;
}

/** One input a route checks with a contract: the whole body, query or path, or one named value of them. */
export interface CheckedInput {
	schema: ZodType;
	/** `@Query('page', pipe)` names one value; `@Query(pipe)` checks them all. */
	name?: string;
}

/** What a route's own decorators say it takes and gives. */
export interface RouteShapes {
	body?: CheckedInput;
	/** `@Body()` without a contract pipe: the document can't describe it (listed by the gap report). */
	uncheckedBody: boolean;
	query: CheckedInput[];
	params: CheckedInput[];
	returns?: ReturnsMetadata;
}

interface RouteArgument {
	index: number;
	data?: unknown;
	pipes?: unknown[];
}

type Constructor = RouteHandler['controller'];

/** Every method of a class, its own and inherited, but not `Object`'s. */
function methodsOf(controller: Constructor): Array<RouteHandler['handler']> {
	const found: Array<RouteHandler['handler']> = [];
	for (
		let prototype = controller.prototype as object;
		prototype !== Object.prototype;
		prototype = Object.getPrototypeOf(prototype) as object
	) {
		for (const name of Object.getOwnPropertyNames(prototype)) {
			// The descriptor, not the property: reading a getter would run it.
			const value: unknown = Object.getOwnPropertyDescriptor(prototype, name)?.value;
			if (name !== 'constructor' && typeof value === 'function') found.push(value as RouteHandler['handler']);
		}
	}
	return found;
}

/**
 * Every routed method of every controller the application composed, keyed by the `operationId`
 * its `@ApiOperation` gives. `check:openapi` requires that id on every operation, so it is the
 * one key that names the same route in the code and in the document.
 */
export function routeHandlers(app: INestApplication): Map<string, RouteHandler> {
	const handlers = new Map<string, RouteHandler>();
	for (const module of app.get(ModulesContainer, { strict: false }).values()) {
		for (const wrapper of module.controllers.values()) {
			const controller = wrapper.metatype as Constructor;
			for (const handler of methodsOf(controller)) {
				const operation = Reflect.getMetadata(DECORATORS.API_OPERATION, handler) as
					{ operationId?: string } | undefined;
				if (operation?.operationId) handlers.set(operation.operationId, { controller, handler });
			}
		}
	}
	return handlers;
}

/** The contract pipe among a parameter's pipes, if it has one. */
function contractOf(argument: RouteArgument): ZodType | undefined {
	const pipe = (argument.pipes ?? []).find((candidate) => candidate instanceof ZodValidationPipe);
	return (pipe as ZodValidationPipe<unknown> | undefined)?.schema;
}

/** The parameter type Nest recorded for a route argument (`"3:0"` is the body at position 0). */
function typeOf(key: string): number {
	return Number(key.split(':')[0]);
}

/**
 * What one route checks and answers, read from Nest's own parameter metadata (the pipes each
 * `@Body`, `@Query` and `@Param` carries) and from `@Returns`. No route needs a new decorator for
 * its request: the contract that validates it is the shape the document shows.
 */
export function routeShapes({ controller, handler }: RouteHandler): RouteShapes {
	const argumentsByKey = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, handler.name) ?? {}) as Record<
		string,
		RouteArgument
	>;
	const shapes: RouteShapes = { uncheckedBody: false, query: [], params: [] };
	for (const [key, argument] of Object.entries(argumentsByKey)) {
		const type = typeOf(key);
		const schema = contractOf(argument);
		const name = typeof argument.data === 'string' ? argument.data : undefined;
		if (type === RouteParamtypes.BODY) {
			if (schema) shapes.body = { schema, ...(name ? { name } : {}) };
			else shapes.uncheckedBody = true;
		} else if (schema && type === RouteParamtypes.QUERY) {
			shapes.query.push({ schema, ...(name ? { name } : {}) });
		} else if (schema && type === RouteParamtypes.PARAM) {
			shapes.params.push({ schema, ...(name ? { name } : {}) });
		}
	}
	const returns = Reflect.getMetadata(RETURNS_KEY, handler) as ReturnsMetadata | undefined;
	if (returns) shapes.returns = returns;
	return shapes;
}
