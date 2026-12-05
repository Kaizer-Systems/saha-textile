import { createReadStream } from 'node:fs';
import type { ServerResponse } from 'node:http';

import { Body, Controller, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import {
	type ConsoleMoveBrief,
	type ConsoleMoveStatus,
	type MoveCopy,
	type MoveInDone,
	type MoveInStarted,
	moveIdSchema,
	moveInFinishSchema,
	moveInPartSchema,
	moveInStartSchema,
	movePinSchema,
} from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { ConsoleMove } from './console-move.service.js';
import { parseBody } from '../common/parse.js';
import { Open, ReaderMay, sessionOf } from '../lock/session.guard.js';

type Req = Parameters<typeof sessionOf>[0];
/** The reply a part writes itself: Fastify's, told to step aside. */
interface FileReply {
	hijack(): void;
	raw: Pick<ServerResponse, 'writeHead' | 'destroy'> & NodeJS.WritableStream;
}
const partSchema = z.coerce.number().int().min(0).max(100_000);

/**
 * Move the console (Servers Anywhere brief C1). Every change asks for the PIN; the parts need an unlocked session.
 * `state` is open, so the tunnel script can ask which console holds the data before the Mac takes the address.
 */
@Controller('api/console/move')
export class ConsoleMoveController {
	constructor(private readonly move: ConsoleMove) {}

	@Open()
	@Get('state')
	state(): ConsoleMoveBrief {
		return this.move.brief();
	}

	@ReaderMay()
	@Get()
	status(): ConsoleMoveStatus {
		return this.move.status();
	}

	@Post('out')
	@HttpCode(200)
	out(@Req() req: Req, @Body() body: unknown): Promise<MoveCopy> {
		return this.move.out(sessionOf(req), parseBody(movePinSchema, body).pin);
	}

	/** One part of the copy, as bytes. */
	@Get('out/:id/:part')
	part(@Param('id') id: string, @Param('part') part: string, @Res() reply: FileReply): void {
		const where = this.move.part(parseBody(moveIdSchema, id), parseBody(partSchema, part));
		reply.hijack();
		reply.raw.writeHead(200, {
			'content-type': 'application/octet-stream',
			'content-length': String(where.end - where.start + 1),
			'cache-control': 'no-store',
		});
		createReadStream(where.path, { start: where.start, end: where.end })
			.on('error', () => reply.raw.destroy())
			.pipe(reply.raw);
	}

	@Post('take-back')
	@HttpCode(200)
	takeBack(@Req() req: Req, @Body() body: unknown): ConsoleMoveBrief {
		return this.move.takeBack(sessionOf(req), parseBody(movePinSchema, body).pin);
	}

	@Post('in')
	@HttpCode(200)
	inStart(@Req() req: Req, @Body() body: unknown): MoveInStarted {
		const { pin, bytes, sha256 } = parseBody(moveInStartSchema, body);
		return this.move.inStart(sessionOf(req), pin, bytes, sha256);
	}

	@Put('in/:id/:part')
	inPart(
		@Param('id') id: string,
		@Param('part') part: string,
		@Body() body: unknown,
	): { received: number; parts: number } {
		const { data } = parseBody(moveInPartSchema, body);
		return this.move.inPart(parseBody(moveIdSchema, id), parseBody(partSchema, part), Buffer.from(data, 'base64'));
	}

	@Post('in/:id/finish')
	@HttpCode(200)
	inFinish(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): Promise<MoveInDone> {
		const { pin, force } = parseBody(moveInFinishSchema, body);
		return this.move.inFinish(sessionOf(req), pin, parseBody(moveIdSchema, id), force);
	}

	@Post('undo')
	@HttpCode(200)
	undo(@Req() req: Req, @Body() body: unknown): MoveInDone {
		return this.move.undo(sessionOf(req), parseBody(movePinSchema, body).pin);
	}
}
