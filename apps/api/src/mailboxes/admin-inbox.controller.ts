import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	HttpCode,
	Param,
	Patch,
	Post,
	Put,
	Query,
	Res,
	UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	InboxAllQuery,
	InboxBulkRequest,
	InboxDraftUpdate,
	InboxDraftWrite,
	InboxLabelId,
	InboxLabelWrite,
	InboxListQuery,
	InboxMarkMessagesRequest,
	InboxModifyRequest,
	InboxSendRequest,
	MailboxFilterWrite,
	MailboxSignatureWrite,
	MailboxVacationWrite,
	SavedReplyCreate,
	SavedReplyWrite,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { InboxService } from './inbox.service';
import { MailboxSettingsService } from './mailbox-settings.service';
import { SavedRepliesService } from './saved-replies.service';
import { NotPlaceBound } from '../locations/place.decorator';

const me = (principal: AuthenticatedPrincipal | undefined): string => {
	if (!principal) throw new UnauthorizedException();
	return principal.userId;
};

/** The Inbox (`mailbox.use`), limited further by each person's own access per mailbox. */
@ApiTags(API_TAGS.mailboxes)
@Audience('admin')
@NotPlaceBound('mailboxes are shared by the rights each mailbox gives, not by location')
@Controller('admin/inbox')
export class AdminInboxController {
	constructor(
		private readonly inbox: InboxService,
		private readonly savedReplies: SavedRepliesService,
		private readonly settings: MailboxSettingsService,
	) {}

	@Get(':mailboxId/settings')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'getMailboxSettings', summary: "A mailbox's filters, vacation reply and signature" })
	readSettings(@Param('mailboxId') mailboxId: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.settings.read(me(principal), mailboxId);
	}

	@Post(':mailboxId/settings/filters')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'addMailboxFilter', summary: 'Add a Gmail filter, or replace one (no forwarding)' })
	addFilter(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(MailboxFilterWrite)) body: MailboxFilterWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.settings.addFilter(me(principal), mailboxId, body);
	}

	@Delete(':mailboxId/settings/filters/:filterId')
	@HttpCode(204)
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'deleteMailboxFilter', summary: 'Delete a Gmail filter that does not forward' })
	async deleteFilter(
		@Param('mailboxId') mailboxId: string,
		@Param('filterId') filterId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<void> {
		await this.settings.deleteFilter(me(principal), mailboxId, filterId);
	}

	@Put(':mailboxId/settings/vacation')
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'saveMailboxVacation',
		summary: "Turn the mailbox's vacation reply on, off or change it",
	})
	saveVacation(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(MailboxVacationWrite)) body: MailboxVacationWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.settings.saveVacation(me(principal), mailboxId, body);
	}

	@Put(':mailboxId/settings/signature')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'saveMailboxSignature', summary: "Change the mailbox's main address signature" })
	saveSignature(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(MailboxSignatureWrite)) body: MailboxSignatureWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.settings.saveSignature(me(principal), mailboxId, body.html);
	}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'listInboxMailboxes', summary: 'The mailboxes I may open, with unread counts' })
	summary(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.inbox.summary(me(principal));
	}

	@Get('all/threads')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'listAllInboxThreads',
		summary: 'The newest conversations of every mailbox I may read, each naming its mailbox',
	})
	allThreads(
		@Query(new ZodValidationPipe(InboxAllQuery)) query: InboxAllQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.allThreads(me(principal), query);
	}

	@Get(':mailboxId/threads')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'listInboxThreads', summary: 'One folder of a mailbox, a page at a time' })
	threads(
		@Param('mailboxId') mailboxId: string,
		@Query(new ZodValidationPipe(InboxListQuery)) query: InboxListQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.threads(me(principal), mailboxId, query);
	}

	@Get(':mailboxId/threads/:threadId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'getInboxThread', summary: 'A whole conversation, cleaned for display' })
	thread(
		@Param('mailboxId') mailboxId: string,
		@Param('threadId') threadId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.thread(me(principal), mailboxId, threadId);
	}

	@Get(':mailboxId/messages/:messageId/attachments/:attachmentId')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'downloadInboxAttachment', summary: 'One attachment, always as a download' })
	async attachment(
		@Param('mailboxId') mailboxId: string,
		@Param('messageId') messageId: string,
		@Param('attachmentId') attachmentId: string,
		@Query('name') name: string | undefined,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Res() reply: FastifyReply,
	) {
		const data = await this.inbox.attachment(me(principal), mailboxId, messageId, attachmentId);
		const filename = (name ?? 'attachment').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'attachment';
		// A download, never shown inline, and never sniffed into something runnable.
		await reply
			.header('Content-Type', 'application/octet-stream')
			.header('Content-Disposition', `attachment; filename="${filename}"`)
			.header('X-Content-Type-Options', 'nosniff')
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(data));
	}

	@Post(':mailboxId/send')
	// The Gmail draft it is written over is none of the message: the box may have saved itself since the first try.
	@AddsOnce<AdminInboxController>(
		'mailMessage',
		({ inbox }, { id, principal, params }) => inbox.queued(me(principal), String(params.mailboxId), id),
		{ apart: ['draftId', 'keepDraftAttachments'] },
	)
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'sendInboxMessage',
		summary: 'Reply, forward or write; it waits 10 seconds in Drafts so it can be undone',
	})
	send(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(InboxSendRequest)) body: InboxSendRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.queueSend(me(principal), mailboxId, body);
	}

	@Get(':mailboxId/outbox/:outboxId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'getInboxOutboxItem', summary: 'Whether a message I sent has gone yet' })
	outboxStatus(
		@Param('mailboxId') mailboxId: string,
		@Param('outboxId') outboxId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.outboxStatus(me(principal), mailboxId, outboxId);
	}

	@Post(':mailboxId/outbox/:outboxId/cancel')
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'undoInboxSend', summary: 'Undo Send: keep the message in Drafts instead' })
	cancelSend(
		@Param('mailboxId') mailboxId: string,
		@Param('outboxId') outboxId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.cancelSend(me(principal), mailboxId, outboxId);
	}

	@Get(':mailboxId/saved-replies')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'listSavedReplies',
		summary: "This mailbox's shared saved replies, then my own",
	})
	listSavedReplies(
		@Param('mailboxId') mailboxId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.savedReplies.list(me(principal), mailboxId);
	}

	@Post(':mailboxId/saved-replies')
	@AddsOnce<AdminInboxController>('savedReply', ({ savedReplies }, { id, principal, params }) =>
		savedReplies.added(me(principal), String(params.mailboxId), id),
	)
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'createSavedReply', summary: 'Add a shared (Settings right) or personal saved reply' })
	createSavedReply(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(SavedReplyCreate)) body: SavedReplyCreate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.savedReplies.create(me(principal), mailboxId, body);
	}

	@Patch(':mailboxId/saved-replies/:replyId')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'updateSavedReply', summary: 'Change a saved reply I may edit' })
	updateSavedReply(
		@Param('mailboxId') mailboxId: string,
		@Param('replyId') replyId: string,
		@Body(new ZodValidationPipe(SavedReplyWrite)) body: SavedReplyWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.savedReplies.update(me(principal), mailboxId, replyId, body);
	}

	@Delete(':mailboxId/saved-replies/:replyId')
	@HttpCode(204)
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'deleteSavedReply', summary: 'Delete a saved reply I may edit' })
	async deleteSavedReply(
		@Param('mailboxId') mailboxId: string,
		@Param('replyId') replyId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<void> {
		await this.savedReplies.remove(me(principal), mailboxId, replyId);
	}

	@Get(':mailboxId/drafts')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'listInboxDrafts', summary: "The mailbox's Gmail drafts, newest first" })
	drafts(
		@Param('mailboxId') mailboxId: string,
		@Query('pageToken') pageToken: string | undefined,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.listDrafts(me(principal), mailboxId, pageToken?.slice(0, 200) || undefined);
	}

	@Get(':mailboxId/drafts/:draftId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'getInboxDraft', summary: 'One draft, to carry on writing it' })
	draft(
		@Param('mailboxId') mailboxId: string,
		@Param('draftId') draftId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.getDraft(me(principal), mailboxId, draftId);
	}

	@Post(':mailboxId/drafts')
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'createInboxDraft', summary: 'Save the compose box to Gmail as a new draft' })
	createDraft(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(InboxDraftWrite)) body: InboxDraftWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.saveDraft(me(principal), mailboxId, null, body);
	}

	@Put(':mailboxId/drafts/:draftId')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'saveInboxDraft', summary: 'Save the compose box over its Gmail draft' })
	saveDraft(
		@Param('mailboxId') mailboxId: string,
		@Param('draftId') draftId: string,
		@Body(new ZodValidationPipe(InboxDraftUpdate)) body: InboxDraftUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.saveDraft(me(principal), mailboxId, draftId, body);
	}

	@Delete(':mailboxId/drafts/:draftId')
	@HttpCode(204)
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'deleteInboxDraft', summary: 'Discard a draft (deletes it in Gmail)' })
	async deleteDraft(
		@Param('mailboxId') mailboxId: string,
		@Param('draftId') draftId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<void> {
		await this.inbox.deleteDraft(me(principal), mailboxId, draftId);
	}

	@Post(':mailboxId/threads/:threadId/modify')
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'modifyInboxThread',
		summary: 'Mark read or unread, archive, move, spam, star, important, label, Bin or restore one conversation',
	})
	async modify(
		@Param('mailboxId') mailboxId: string,
		@Param('threadId') threadId: string,
		@Body(new ZodValidationPipe(InboxModifyRequest)) body: InboxModifyRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		await this.inbox.modify(me(principal), mailboxId, threadId, body);
		return { ok: true };
	}

	@Post(':mailboxId/messages/read')
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'markInboxMessages',
		summary: 'Mark exactly these messages read or unread, nothing else in their conversations',
	})
	async markMessages(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(InboxMarkMessagesRequest)) body: InboxMarkMessagesRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		await this.inbox.markMessages(me(principal), mailboxId, body);
		return { ok: true };
	}

	@Get(':mailboxId/labels')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'listInboxLabels', summary: "The mailbox's own Gmail labels and categories" })
	labels(@Param('mailboxId') mailboxId: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.inbox.labels(me(principal), mailboxId);
	}

	@Post(':mailboxId/labels')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'createInboxLabel', summary: 'Create a Gmail label (Labels right)' })
	createLabel(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(InboxLabelWrite)) body: InboxLabelWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.createLabel(me(principal), mailboxId, body);
	}

	@Patch(':mailboxId/labels/:labelId')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'renameInboxLabel', summary: 'Rename a Gmail label (Labels right)' })
	renameLabel(
		@Param('mailboxId') mailboxId: string,
		@Param('labelId', new ZodValidationPipe(InboxLabelId)) labelId: string,
		@Body(new ZodValidationPipe(InboxLabelWrite)) body: InboxLabelWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.renameLabel(me(principal), mailboxId, labelId, body);
	}

	@Delete(':mailboxId/labels/:labelId')
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'deleteInboxLabel',
		summary: 'Delete a Gmail label; its conversations keep their mail (Labels right)',
	})
	async deleteLabel(
		@Param('mailboxId') mailboxId: string,
		@Param('labelId', new ZodValidationPipe(InboxLabelId)) labelId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		await this.inbox.deleteLabel(me(principal), mailboxId, labelId);
		return { ok: true };
	}

	@Post(':mailboxId/bulk')
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'bulkInboxAction',
		summary: 'One action on chosen or matching conversations, each reported done or failed',
	})
	bulk(
		@Param('mailboxId') mailboxId: string,
		@Body(new ZodValidationPipe(InboxBulkRequest)) body: InboxBulkRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.inbox.bulk(me(principal), mailboxId, body);
	}

	@Get(':mailboxId/bin')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('mailbox.use')
	@ApiOperation({ operationId: 'countInboxBin', summary: 'What Empty Bin would delete, counted by Gmail now' })
	bin(@Param('mailboxId') mailboxId: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.inbox.binSummary(me(principal), mailboxId);
	}

	@Post(':mailboxId/bin/empty')
	@HttpCode(200)
	@RequirePermissions('mailbox.use')
	@ApiOperation({
		operationId: 'emptyInboxBin',
		summary: 'Delete everything in the Bin for good (Delete forever right)',
	})
	emptyBin(@Param('mailboxId') mailboxId: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.inbox.emptyBin(me(principal), mailboxId);
	}
}
