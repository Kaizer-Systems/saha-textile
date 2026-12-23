// AnalogJS file-based route: `/auth/verify-email?token=…` — the "verify your email" link's page. It has no screen of
// its own: it sends the token after it opens and lands on the home page with a toast (consent brief, 23 Dec 2026).

import { VerifyEmail } from '@features/auth/verify-email/verify-email';

export default VerifyEmail;
