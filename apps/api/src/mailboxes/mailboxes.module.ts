import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { UnsentOrders } from '../purchasing/unsent-orders';
import { ContactMessagesService } from './contact-messages.service';
import { InboxService } from './inbox.service';
import { MailboxBookkeeping } from './mailbox-support';
import { AdminInboxController } from './admin-inbox.controller';
import { AdminMailboxesController } from './admin-mailboxes.controller';
import { ContactMessagesController } from './contact-messages.controller';
import { MailboxesAdminService } from './mailboxes-admin.service';
import { MailboxSettingsService } from './mailbox-settings.service';
import { SavedRepliesService } from './saved-replies.service';
import { UndoSendDispatcher } from './undo-send.dispatcher';

/**
 * Gmail mailboxes in the admin and the Contact Us form (owner log § stores, Contact Us and Gmail
 * mailboxes; § page headings, deep trails and Gmail on Google Cloud).
 */
@Module({
	// DateRulesModule: the days of an automatic reply.
	imports: [AuthModule, CatalogModule, DateRulesModule],
	controllers: [AdminMailboxesController, AdminInboxController, ContactMessagesController],
	providers: [
		MailboxBookkeeping,
		MailboxesAdminService,
		InboxService,
		ContactMessagesService,
		UndoSendDispatcher,
		SavedRepliesService,
		MailboxSettingsService,
		// A purchase order whose mail can't go: said in the step that gives the mail up.
		UnsentOrders,
	],
	// Purchase orders are emailed through a connected mailbox (purchases brief, po03).
	exports: [InboxService],
})
export class MailboxesModule {}
