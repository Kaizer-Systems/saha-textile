import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AuthModule } from '../auth/auth.module';
import { MediaModule } from '../media/media.module';
import { PurchaseOrderDocument } from '../purchasing/purchase-order-document';
import { DocumentFormatsController } from './document-formats.controller';
import { DocumentFormatsService } from './document-formats.service';
import { DocumentSignaturesService } from './document-signatures.service';
import { OrderDocumentsController } from './order-documents.controller';

/** Document formats and their renderer (bundle builder brief F); other modules print through DocumentFormatsService. */
@Module({
	// Owner lock (12 Dec 2026): the document-line rules (RS-DOC-FIELDS) every format and print reads by a date.
	imports: [AuthModule, MediaModule, AccountsTemplatesModule],
	controllers: [DocumentFormatsController, OrderDocumentsController],
	providers: [DocumentFormatsService, DocumentSignaturesService, PurchaseOrderDocument],
	exports: [DocumentFormatsService],
})
export class DocumentsModule {}
