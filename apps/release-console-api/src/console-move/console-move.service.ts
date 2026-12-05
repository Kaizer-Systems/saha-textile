import { randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	BadRequestException,
	ConflictException,
	Injectable,
	NotFoundException,
	type OnModuleInit,
} from '@nestjs/common';
import {
	type ConsoleMoveBrief,
	type ConsoleMoveState,
	type ConsoleMoveStatus,
	MOVE_PART_BYTES,
	type MoveCopy,
	type MoveInDone,
	type MoveInStarted,
	moveCopySchema,
} from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import {
	agentsOf,
	checkCopy,
	gunzipTo,
	gzipTo,
	newerHere,
	prepareCopy,
	replaceFrom,
	sha256Of,
	snapshot,
} from './move-db.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { LockService } from '../lock/lock.service.js';
import { ServerSettings } from '../server-mode/server-env.js';
import { consoleFileSchema } from '../store/console-file.js';
import { ConsoleStore, dataDir } from '../store/console-store.js';

interface MoveRow {
	console_id: string;
	state: ConsoleMoveState;
	since: string | null;
	copy: string | null;
	last_in: string | null;
}
interface Upload {
	bytes: number;
	sha256: string;
	parts: number;
	next: number;
	path: string;
}
const lastInSchema = z.object({
	at: z.string(),
	from: z.string(),
	before: z.string(),
	tables: z.record(z.string(), z.number()),
});

/** The words the agents (and Fleet) get while this console has handed its data over. */
export const movedOutReason = (since: string) =>
	`This console handed its data over on ${since.slice(0, 16).replace('T', ' ')} UTC and takes no frames; the agents keep theirs for the console that brought the copy in.`;

/** A stamp for file names: 20261206-093000. */
const stamp = (at: string) => at.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/**
 * Move the console (Servers Anywhere brief C1, owner msg 39): its data goes from the console on its server to the one
 * on the Mac, or back, so either can watch the same servers with nothing missing.
 *
 * - **Out** (PIN): this console stops taking the agents' frames first (they keep them on their own disks, 7 days),
 *   then makes a copy of its database (history, alerts, the agents' pinned keys, projects and settings; never the
 *   PIN, the password or a key value, which never were in it), compressed, to be fetched in parts of 24 MiB.
 * - **In** (PIN): the other console takes the copy in parts, checks its size and hash, that it is whole and of the
 *   same version, and that it holds no older figures than it has itself (unless told to replace them); saves its own
 *   data to `move/before-….db` first, then replaces its tables in one transaction and takes the agents' frames.
 * - **Take back** (PIN): the console that handed its data over takes the agents again (a move called off).
 * - **Undo** (PIN): puts back the data saved before the last copy came in.
 *
 * Files live in the data folder's `move/`. The state lives in this console's own `console_move` table, which never
 * travels: each console keeps its own id.
 */
@Injectable()
export class ConsoleMove implements OnModuleInit {
	private readonly uploads = new Map<string, Upload>();
	/** The data folder's `move/`, fixed when the console starts (as the database's folder is). */
	private readonly folder = join(dataDir(), 'move');

	constructor(
		private readonly store: ConsoleStore,
		private readonly lock: LockService,
		private readonly agents: AgentRegistry,
		private readonly settings: ServerSettings,
	) {}

	/** Brings the move record up (its id made once), clears half-done uploads, and keeps a moved-out console held. */
	onModuleInit(): void {
		const row = this.row();
		for (const name of this.files()) if (name.startsWith('in-')) rmSync(join(this.dir(), name), { force: true });
		if (row.state === 'moved-out') this.agents.hold(movedOutReason(row.since as string));
	}

	/** Which console this is and whether it takes the agents' frames (open: the tunnel script asks it). */
	brief(): ConsoleMoveBrief {
		const row = this.row();
		return {
			consoleId: row.console_id,
			state: row.state,
			since: row.since,
			readsFleetFromServer: this.settings.fleet !== null,
		};
	}

	/** Everything the Move screen shows. */
	status(): ConsoleMoveStatus {
		const row = this.row();
		const agents = Object.entries(agentsOf(this.store.db())).map(([key, lastAt]) => {
			const [environment, server] = key.split('/') as [string, string];
			return { environment, server, lastAt };
		});
		return {
			...this.brief(),
			copy: row.copy === null ? null : moveCopySchema.parse(JSON.parse(row.copy)),
			lastIn: row.last_in === null ? null : lastInSchema.parse(JSON.parse(row.last_in)),
			agents,
		};
	}

	/** Hands the data over: holds the agents, then makes the copy. Called again, it makes a fresh copy. */
	async out(session: string | undefined, pin: string, now = new Date()): Promise<MoveCopy> {
		this.lock.confirm(session, pin, 'move the console out');
		const at = now.toISOString();
		const row = this.row();
		const since = row.state === 'moved-out' ? (row.since as string) : at;
		// No frame may be taken after the copy is made, or it would be in neither console.
		this.agents.hold(movedOutReason(since));
		this.save({ state: 'moved-out', since });
		const id = `copy-${stamp(at)}-${randomBytes(3).toString('hex')}`;
		const raw = join(this.dir(), `${id}.db`);
		// Written before the copy is made, so the copy carries it too.
		this.store.audit(
			null,
			'console-moved-out',
			`Copy ${id} made; the agents keep their frames until another console brings it in.`,
		);
		try {
			snapshot(this.store.db(), raw);
			const held = prepareCopy(raw, row.console_id, at);
			const { bytes, sha256 } = await gzipTo(raw, join(this.dir(), `${id}.db.gz`));
			const copy: MoveCopy = {
				id,
				at,
				bytes,
				sha256,
				parts: Math.ceil(bytes / MOVE_PART_BYTES),
				partBytes: MOVE_PART_BYTES,
				...held,
			};
			this.save({ state: 'moved-out', since, copy: JSON.stringify(copy) });
			// The copy made before (if any) goes once this one is ready.
			this.removeCopy(row);
			return copy;
		} catch (err) {
			// Nothing new was handed over: this console is as it was (taking the agents again, if it did).
			this.store.audit(null, 'console-move-failed', `Copy ${id} could not be made.`);
			this.save({ state: row.state, since: row.since, copy: row.copy });
			this.agents.hold(row.state === 'moved-out' ? movedOutReason(row.since as string) : null);
			throw err;
		} finally {
			rmSync(raw, { force: true });
		}
	}

	/** Where part `n` of the copy lies: its file and byte range (inclusive). */
	part(id: string, n: number): { path: string; start: number; end: number } {
		const copy = this.status().copy;
		if (copy?.id !== id) throw new NotFoundException('No such copy here; make a new one.');
		if (n >= copy.parts) throw new NotFoundException(`The copy has ${copy.parts} parts.`);
		const start = n * copy.partBytes;
		return { path: join(this.dir(), `${id}.db.gz`), start, end: Math.min(copy.bytes, start + copy.partBytes) - 1 };
	}

	/** Calls the move off: this console takes the agents' frames again, and its copy goes. */
	takeBack(session: string | undefined, pin: string, now = new Date()): ConsoleMoveBrief {
		this.lock.confirm(session, pin, 'take the console back');
		const row = this.row();
		if (row.state !== 'moved-out') throw new ConflictException('This console takes the agents’ frames already.');
		this.removeCopy(row);
		this.save({ state: 'active', since: now.toISOString(), copy: null });
		this.agents.hold(null);
		this.store.audit(null, 'console-taken-back', 'This console takes the agents’ frames again.');
		return this.brief();
	}

	/** Starts bringing a copy in: its size and SHA-256 first, then its parts in order. */
	inStart(session: string | undefined, pin: string, bytes: number, sha256: string, now = new Date()): MoveInStarted {
		this.lock.confirm(session, pin, 'bring a copy of the console in');
		for (const [id, upload] of this.uploads) {
			rmSync(upload.path, { force: true });
			this.uploads.delete(id);
		}
		const id = `in-${stamp(now.toISOString())}-${randomBytes(3).toString('hex')}`;
		const path = join(this.dir(), `${id}.db.gz`);
		writeFileSync(path, '', { mode: 0o600 });
		const parts = Math.ceil(bytes / MOVE_PART_BYTES);
		this.uploads.set(id, { bytes, sha256, parts, next: 0, path });
		return { id, parts, partBytes: MOVE_PART_BYTES };
	}

	/** One part of the copy being brought in, in order, each of its exact size. */
	inPart(id: string, n: number, data: Buffer): { received: number; parts: number } {
		const upload = this.uploads.get(id);
		if (!upload) throw new NotFoundException('No such upload here; start again.');
		if (n !== upload.next) throw new BadRequestException(`Part ${upload.next} comes next.`);
		const size = n === upload.parts - 1 ? upload.bytes - n * MOVE_PART_BYTES : MOVE_PART_BYTES;
		if (data.length !== size) throw new BadRequestException(`Part ${n} must be ${size} bytes.`);
		appendFileSync(upload.path, data);
		upload.next += 1;
		return { received: upload.next, parts: upload.parts };
	}

	/**
	 * Brings the copy in: checked, this console's own data saved first, then replaced in one go; this console takes
	 * the agents' frames from then on. Refused while it holds newer figures than the copy, unless `force`.
	 */
	async inFinish(
		session: string | undefined,
		pin: string,
		id: string,
		force: boolean,
		now = new Date(),
	): Promise<MoveInDone> {
		this.lock.confirm(session, pin, 'bring a copy of the console in');
		const upload = this.uploads.get(id);
		if (!upload) throw new NotFoundException('No such upload here; start again.');
		if (upload.next !== upload.parts) throw new BadRequestException(`Part ${upload.next} has not come yet.`);
		const raw = join(this.dir(), `${id}.db`);
		try {
			if (statSync(upload.path).size !== upload.bytes || (await sha256Of(upload.path)) !== upload.sha256)
				throw new BadRequestException(
					'The copy did not arrive whole (its size or SHA-256 differs); send it again.',
				);
			await gunzipTo(upload.path, raw);
			const facts = checkCopy(this.store.db(), raw);
			const newer = newerHere(agentsOf(this.store.db()), facts.agents);
			if (newer.length > 0 && !force)
				throw new ConflictException(
					`This console holds newer figures than the copy for ${newer.join(', ')}. Bring in a newer copy, or replace them anyway.`,
				);
			const done = this.replace(raw, facts.from, now);
			this.store.audit(
				null,
				'console-moved-in',
				`Copy from console ${facts.from} brought in; own data saved to ${done.before}.`,
			);
			return done;
		} finally {
			rmSync(raw, { force: true });
			rmSync(upload.path, { force: true });
			this.uploads.delete(id);
		}
	}

	/** Puts back this console's data as it was before the last copy came in. */
	undo(session: string | undefined, pin: string, now = new Date()): MoveInDone {
		this.lock.confirm(session, pin, 'undo bringing the copy in');
		const before = this.files()
			.filter((name) => name.startsWith('before-'))
			.at(-1);
		if (!before) throw new NotFoundException('No data was saved before a copy came in.');
		const done = this.replace(join(this.dir(), before), null, now);
		this.store.audit(
			null,
			'console-move-undone',
			`Data from ${before} put back; what it replaced is in ${done.before}.`,
		);
		return done;
	}

	/** Saves this console's own data, then replaces it with the database at `path`, keeping its PIN and lock. */
	private replace(path: string, from: string | null, now: Date): MoveInDone {
		const at = now.toISOString();
		const db = this.store.db();
		const before = `before-${stamp(at)}-${randomBytes(3).toString('hex')}.db`;
		snapshot(db, join(this.dir(), before));
		const own = this.store.read();
		const tables = replaceFrom(db, path, (json) => {
			const theirs = json === null ? own : consoleFileSchema.parse(JSON.parse(json));
			this.store.write({
				...theirs,
				pin: own.pin,
				password: own.password,
				preferred: own.preferred,
				lock: own.lock,
			});
		});
		// The agents' rows changed under the live view; give them 10 minutes before any is called silent.
		this.agents.forgetLive(now.getTime());
		const row = this.row();
		this.save({
			state: 'active',
			since: row.state === 'active' ? row.since : at,
			copy: null,
			last_in: from === null ? row.last_in : JSON.stringify({ at, from, before, tables }),
		});
		this.removeCopy(row);
		// One saved state is kept: this one (an undo's source goes too, its data being live again).
		for (const name of this.files())
			if (name.startsWith('before-') && name !== before) rmSync(join(this.dir(), name), { force: true });
		this.agents.hold(null);
		return { from, tables, before };
	}

	private dir(): string {
		mkdirSync(this.folder, { recursive: true, mode: 0o700 });
		return this.folder;
	}

	private files(): string[] {
		return readdirSync(this.dir()).sort();
	}

	private removeCopy(row: MoveRow): void {
		if (row.copy === null) return;
		const { id } = moveCopySchema.parse(JSON.parse(row.copy));
		rmSync(join(this.dir(), `${id}.db.gz`), { force: true });
	}

	/** The move record, made on first use with this console's own id. */
	private row(): MoveRow {
		const db = this.store.db();
		db.exec(
			`CREATE TABLE IF NOT EXISTS console_move (id INTEGER PRIMARY KEY CHECK (id = 1), console_id TEXT NOT NULL,
			 state TEXT NOT NULL, since TEXT, copy TEXT, last_in TEXT)`,
		);
		db.prepare(`INSERT OR IGNORE INTO console_move (id, console_id, state) VALUES (1, ?, 'active')`).run(
			randomUUID(),
		);
		return db
			.prepare('SELECT console_id, state, since, copy, last_in FROM console_move WHERE id = 1')
			.get() as unknown as MoveRow;
	}

	private save(change: Partial<Omit<MoveRow, 'console_id'>>): void {
		const next = { ...this.row(), ...change };
		this.store
			.db()
			.prepare('UPDATE console_move SET state = ?, since = ?, copy = ?, last_in = ? WHERE id = 1')
			.run(next.state, next.since, next.copy, next.last_in);
	}
}
