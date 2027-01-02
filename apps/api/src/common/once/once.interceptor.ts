import {
	BadRequestException,
	type CallHandler,
	ConflictException,
	type ExecutionContext,
	Inject,
	Injectable,
	Logger,
	type NestInterceptor,
	NotFoundException,
} from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import { ONCE_KEY_HEADER, OnceKey } from '@saha-textile/contracts';
import { OnceKeyBusyError, type OnceKeyRepository, type OnceKeyRow } from '@saha-textile/core-domain';
import { catchError, from, type Observable, tap } from 'rxjs';

import type { RequestWithPrincipal } from '../../auth/session.guard';
import { ONCE_KEY_REPOSITORY } from '../../infra/tokens';
import { mustSeeRecord } from '../../locations/location-reach.guard';
import { PLACE_KINDS, type PlaceKind } from '../../locations/place.decorator';
import { PlaceResolvers } from '../../locations/place-resolvers';
import { codedRefusal } from '../coded-refusal';
import type { PendingSave, RequestWithSave } from './adding-once';
import { ADDS_ONCE_KEY, type OnceMark } from './adds-once.decorator';
import { GUEST, hashOf, savedAlready } from './once-contents';

/** The code stands as the message too: every page finds its words by one or the other. */
const keyless = () => new BadRequestException(codedRefusal('once_key_missing', 'once_key_missing'));
const stillSaving = () => new ConflictException(codedRefusal('once_still_saving', 'once_still_saving'));
const savedAndRemoved = () => new ConflictException(codedRefusal('once_saved_removed', 'once_saved_removed'));

/** What the save was sent with: the address as it was asked for, and everything in it but what stands `apart`. */
const contentsOf = (request: RequestWithSave, apart: readonly string[] = []): string => {
	const sent = JSON.stringify(request.body ?? null, (field, value: unknown) =>
		apart.includes(field) ? undefined : value,
	);
	return hashOf(`${request.method} ${request.url}\n${sent}`);
};

const isPlaceKind = (kind: string): kind is PlaceKind => (PLACE_KINDS as readonly string[]).includes(kind);

/**
 * Every save that adds something happens once (IETF draft "The Idempotency-Key HTTP Header Field"). For a route marked
 * `@AddsOnce` it reads the form's key and looks whether that save is done already; if not, it lays the key ready for the
 * step that adds the record (`addingOnce`), which writes it in the same database step.
 *
 * A save that is done is answered with the record read as it is now, by the rights the person has now: the guards have
 * judged this request like any other, and a record at a location they no longer see answers as one that isn't there.
 *
 * The key is never logged: a line in the log names the route alone.
 */
@Injectable()
export class OnceInterceptor implements NestInterceptor {
	private readonly logger = new Logger('OnceOnlySaves');

	constructor(
		private readonly reflector: Reflector,
		@Inject(ModuleRef) private readonly modules: Pick<ModuleRef, 'get'>,
		@Inject(ONCE_KEY_REPOSITORY) private readonly keys: OnceKeyRepository,
		private readonly places: PlaceResolvers,
	) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> | Promise<Observable<unknown>> {
		const mark = this.reflector.get<OnceMark | undefined>(ADDS_ONCE_KEY, context.getHandler());
		return mark ? this.once(mark, context, next) : next.handle();
	}

	private async once(mark: OnceMark, context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
		const request = context.switchToHttp().getRequest<RequestWithSave & RequestWithPrincipal>();
		const key = OnceKey.safeParse(request.headers[ONCE_KEY_HEADER]);
		if (!key.success) throw keyless();
		if (mark.when && !mark.when(request.body)) return next.handle();
		const save: PendingSave = {
			kind: mark.kind,
			of: {
				person: request.principal?.userId ?? GUEST,
				route: `${request.method} ${String(request.routeOptions.url)}`,
				key: key.data,
			},
			contents: contentsOf(request, mark.apart),
			keys: this.keys,
			open: false,
			done: false,
		};
		const { again } = mark;
		if (!again) {
			request.pendingSave = save;
			return next.handle();
		}
		const second = (row: OnceKeyRow) => this.second(row, save, again, context);
		const first = await this.keys.find(save.of);
		if (first) return from(second(first));
		request.pendingSave = save;
		return next.handle().pipe(
			tap((answer) => {
				if (!save.done && !mark.nothing?.(answer))
					this.logger.error(`${save.of.route} answered without keeping its once-only key`);
			}),
			catchError((error: unknown) => from(this.refused(error, save, second))),
		);
	}

	/**
	 * What a failed try answers. The same save may have been done by another request meanwhile: whatever stopped this one
	 * then (the key itself, "this GSTIN is taken already"), it is a second save like any other. What went wrong after this
	 * request had saved is said as it is.
	 */
	private async refused(
		error: unknown,
		save: PendingSave,
		second: (row: OnceKeyRow) => Promise<unknown>,
	): Promise<unknown> {
		if (save.done) throw error;
		const first = await this.keys.find(save.of);
		if (first) return second(first);
		throw error instanceof OnceKeyBusyError ? stillSaving() : error;
	}

	private async second(
		row: OnceKeyRow,
		save: PendingSave,
		again: NonNullable<OnceMark['again']>,
		context: ExecutionContext,
	): Promise<unknown> {
		if (row.contents !== save.contents) throw savedAlready(row);
		const { principal, params, body } = context.switchToHttp().getRequest<RequestWithPrincipal>();
		if (isPlaceKind(save.kind) && principal?.audience === 'admin')
			for (const { id } of row.added) await mustSeeRecord(principal.reach, this.places.of(save.kind), id);
		const controller = this.modules.get<never>(context.getClass(), { strict: false });
		try {
			return await again(controller, {
				id: String(row.added[0]?.id),
				added: row.added,
				principal,
				params: params as Record<string, string>,
				body,
			});
		} catch (error) {
			throw error instanceof NotFoundException ? savedAndRemoved() : error;
		}
	}
}
