import { z } from 'zod';

/** The device check: the person's own PIN (or password), or the one-time code a passkey check gave. */
export const deviceCheckSchema = z.string().min(6).max(200);
