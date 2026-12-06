import { createReadStream } from 'node:fs';
import type { ServerResponse } from 'node:http';

import { Body, Controller, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import {
	type ConsoleMoveAddress,
	type ConsoleMoveBrief,
	type ConsoleMoveStatus,
	type MoveCopy,
	type MoveCopyFacts,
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
/** The one page allowed to call the API from another origin (main.ts's CORS rule). */
const allowedOrigin = () => process.env['CONSOLE_ORIGIN'] ?? 'http://localhost:4400';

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

	/** The console's public address and which console it reaches (the card's "Its address"). */
	@Get('address')
	address(): Promise<ConsoleMoveAddress> {
		return this.move.address();
	}

	@Post('out')
	@HttpCode(200)
	out(@Req() req: Req, @Body() body: unknown): Promise<MoveCopy> {
		return this.move.out(sessionOf(req), parseBody(movePinSchema, body).pin);
	}

	/**
	 * One part of the copy, as bytes. Written by hand (so Fastify's CORS hook never runs): the console's own page on
	 * another port in development (the screen saves the copy through the browser) gets the same allowance here.
	 */
	@Get('out/:id/:part')
	part(@Req() req: Req, @Param('id') id: string, @Param('part') part: string, @Res() reply: FileReply): void {
		const where = this.move.part(parseBody(moveIdSchema, id), parseBody(partSchema, part));
		const origin = req.headers['origin'];
		reply.hijack();
		reply.raw.writeHead(200, {
			'content-type': 'application/octet-stream',
			'content-length': String(where.end - where.start + 1),
			'cache-control': 'no-store',
			...(origin === allowedOrigin() ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}),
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

	/** What the upload holds, before it is brought in (Bring a copy in, D5). */
	@Post('in/:id/check')
	@HttpCode(200)
	inCheck(@Param('id') id: string): Promise<MoveCopyFacts> {
		return this.move.inCheck(parseBody(moveIdSchema, id));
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
