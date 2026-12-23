// AnalogJS file-based route: `/auth/activate?token=…`
// Activating an account staff created is a mode of the sign-up page (consent brief, approved by the owner on
// 23 Dec 2026): the form filled in from the link and disabled, the terms and offers boxes and an optional password.
// The route's data says which mode; the reset screen (`update-password`) stays for password reset only.

import { Register } from '@features/auth/register/register';

export const routeMeta = { data: { activation: true } };

export default Register;
