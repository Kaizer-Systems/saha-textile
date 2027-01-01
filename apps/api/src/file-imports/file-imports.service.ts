import { randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type FileImport,
	type FileImportAnswered,
	type FileImportParts,
	type FileImportRows,
	type FileImportRowsQuery,
	FILE_IMPORT_PAGE,
	FileImportView,
	type PermissionCode,
} from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	FileImportDesk,
	type FileImportRepository,
	type FileImportRowRepository,
	type ImportAsked,
	type ImportCounting,
	type ImportKind,
	ImportRefusedError,
	type StoragePort,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_USER_REPOSITORY,
	FILE_IMPORT_REPOSITORY,
	FILE_IMPORT_ROW_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

/** What the API knows of a kind of file: which columns and answers fit, its last step, and who may bring one in. */
export type ImportKindHere = ImportKind & ImportCounting & { readonly permission: PermissionCode };

/** The bell tells of an import that has ended for a day, and of so many at once. */
const TOLD_FOR_MS = 24 * 3_600_000;
const TOLD_AT_MOST = 20;

/** A refusal of an import as an answer the admin has words for (`file_import_problem_…`). */
function refused(error: unknown): never {
	if (!(error instanceof ImportRefusedError)) throw error;
	const body = accountsRefusal(error.code, error.file ? { importId: error.file.id, state: error.file.state } : {});
	throw error.code === 'import_not_found' ? new NotFoundException(body) : new ConflictException(body);
}

/**
 * What people do with a file that is brought in, whatever its kind: the rules are core's (`FileImportDesk`), and each kind
 * is registered by the module it belongs to. Everything shown comes from the import's own record.
 */
@Injectable()
export class FileImportsService {
	private readonly kinds: ImportKindHere[] = [];
	readonly desk: FileImportDesk;

	constructor(
		@Inject(FILE_IMPORT_REPOSITORY) private readonly imports: FileImportRepository,
		@Inject(FILE_IMPORT_ROW_REPOSITORY) private readonly rows: FileImportRowRepository,
		@Inject(ADMIN_USER_REPOSITORY) private readonly people: Pick<AdminUserRepository, 'namesOf'>,
		@Inject(AccessService) private readonly access: Pick<AccessService, 'isAdministrator'>,
		@Inject(STORAGE_PORT) files: StoragePort,
		@Inject(TRANSACTION_MANAGER) transactions: TransactionManagerPort,
	) {
		const { kinds } = this;
		const now = () => new Date();
		this.desk = new FileImportDesk({
			imports,
			rows,
			files,
			transactions,
			countings: kinds,
			kinds,
			now,
			newId: randomUUID,
		});
	}

	/** Who makes files of a kind count, and takes that back: called from the `onModuleInit()` of the service it belongs to. */
	onLastStep(kind: ImportKindHere): void {
		this.kinds.push(kind);
	}

	/** A file to be brought in, for a record its own route has looked at already. */
	async start(asked: ImportAsked): Promise<FileImportView> {
		return FileImportView.parse(await this.desk.start(asked).catch(refused));
	}

	/**
	 * What the bell tells somebody: the files they began that wait for them, have stopped or ended within the last day.
	 * Administrators also hear of every one that waits for room on the database's disk, since somebody has to make it.
	 */
	async toTell({ userId, permissions }: AuthenticatedPrincipal, now = new Date()): Promise<FileImportView[]> {
		const since = new Date(now.getTime() - TOLD_FOR_MS).toISOString();
		const room = await this.access.isAdministrator(userId);
		const files = await this.imports.toTell({ by: userId, since, room, most: TOLD_AT_MOST });
		return files.filter((file) => this.may(file, permissions)).map((file) => FileImportView.parse(file));
	}

	/** Whether somebody with these permissions may bring in files of its kind. */
	private may(file: FileImport, permissions: readonly PermissionCode[]): boolean {
		const needed = this.kinds.find(({ kind }) => kind === file.kind)?.permission;
		return !!needed && permissions.includes(needed);
	}

	/** The import, for somebody who may bring in files of its kind. */
	async view(id: string, principal: AuthenticatedPrincipal): Promise<FileImportView> {
		return FileImportView.parse(await this.mine(id, principal));
	}

	private async mine(id: string, { permissions }: AuthenticatedPrincipal): Promise<FileImport> {
		const file = await this.imports.find(id);
		if (!file) throw new NotFoundException(accountsRefusal('import_not_found'));
		if (!this.may(file, permissions)) throw new ForbiddenException('Insufficient permissions');
		return file;
	}

	/** What one press comes to, for somebody who may press it. */
	private async pressed(
		id: string,
		principal: AuthenticatedPrincipal,
		press: () => Promise<FileImport>,
	): Promise<FileImportView> {
		await this.mine(id, principal);
		return FileImportView.parse(await press().catch(refused));
	}

	/** Its marked rows, 50 a page, with the name of whoever answered one. */
	async listed(
		id: string,
		{ page, show }: FileImportRowsQuery,
		principal: AuthenticatedPrincipal,
	): Promise<FileImportRows> {
		const { listed, open } = await this.mine(id, principal);
		const rows = await this.rows.listed(id, { page, pageSize: FILE_IMPORT_PAGE, show });
		const needed = await this.rows.needed(id);
		const total = { all: listed, open, answered: needed - open, marked: listed - needed }[show];
		const by = new Set(rows.flatMap(({ answer }) => answer?.by ?? []));
		return { rows, total, listed, needed, names: Object.fromEntries(await this.people.namesOf([...by])) };
	}

	async parts(id: string, numbers: readonly number[], principal: AuthenticatedPrincipal): Promise<FileImportParts> {
		await this.mine(id, principal);
		return this.desk.uploadParts(id, numbers).catch(refused);
	}

	fileFinished(id: string, principal: AuthenticatedPrincipal): Promise<FileImportView> {
		return this.pressed(id, principal, () => this.desk.fileFinished(id));
	}

	pickColumns(
		id: string,
		columns: Readonly<Record<string, number>>,
		principal: AuthenticatedPrincipal,
	): Promise<FileImportView> {
		return this.pressed(id, principal, () => this.desk.pickColumns(id, columns));
	}

	answer(
		id: string,
		row: number,
		says: FileImportAnswered['says'],
		principal: AuthenticatedPrincipal,
	): Promise<FileImportView> {
		return this.pressed(id, principal, () => this.desk.answer(id, row, says, principal.userId));
	}

	bringIn(id: string, choices: number, principal: AuthenticatedPrincipal): Promise<FileImportView> {
		return this.pressed(id, principal, () => this.desk.bringIn(id, choices, principal.userId));
	}

	chooseAgain(id: string, principal: AuthenticatedPrincipal): Promise<FileImportView> {
		return this.pressed(id, principal, () => this.desk.chooseAgain(id));
	}

	giveUp(id: string, principal: AuthenticatedPrincipal): Promise<FileImportView> {
		return this.pressed(id, principal, () => this.desk.giveUp(id));
	}

	/** Takes back an import that counts; refused with the kind's own reason when something uses what it brought. */
	undo(id: string, principal: AuthenticatedPrincipal): Promise<FileImportView> {
		return this.pressed(id, principal, async () => {
			const done = await this.desk.undo(id, principal.userId);
			if ('code' in done)
				throw new ConflictException(
					accountsRefusal('import_undo_refused', { ...done.details, reason: done.code }),
				);
			return done;
		});
	}
}
