import { Global, Module } from '@nestjs/common';

import { AccessModule } from '../access/access.module';
import { CartModule } from '../cart/cart.module';
import { AccountMessageRound } from './account-message-round';
import { ActivationLinks } from './activation-links';
import { ActivationService } from './activation.service';
import { AdminAuthController } from './admin-auth.controller';
import { AdminInviteService } from './admin-invite.service';
import { AdminSecurityService } from './admin-security.service';
import { AuthService } from './auth.service';
import { ContactChangeNotices } from './contact-change-notices';
import { SessionService } from './session.service';
import { OAuthService } from './oauth.service';
import { SignInAuditService } from './sign-in-audit';
import { SignupService } from './signup.service';
import { StorefrontAuthController } from './storefront-auth.controller';

/**
 * Cookie-session authentication (Chunk D). The transitional bearer-JWT controller and its
 * guard are gone: the browser happy path is cookie-only, and bearer support is reserved
 * for approved non-browser clients.
 */
@Global()
@Module({
	// The access module (who may do what) is global; it is brought into the application here, beside the guard that
	// reads it for every admin request.
	imports: [CartModule, AccessModule],
	controllers: [StorefrontAuthController, AdminAuthController],
	providers: [
		AuthService,
		AccountMessageRound,
		ActivationLinks,
		ActivationService,
		SessionService,
		SignupService,
		OAuthService,
		AdminInviteService,
		AdminSecurityService,
		ContactChangeNotices,
		SignInAuditService,
	],
	exports: [
		AuthService,
		SessionService,
		SignupService,
		OAuthService,
		AdminInviteService,
		AdminSecurityService,
		ActivationLinks,
		ContactChangeNotices,
	],
})
export class AuthModule {}
