import type { NotificationChannel } from '@saha-textile/contracts';

import type { Msg91Attachment } from './types.js';

const MEGABYTE = 1024 * 1024;

/**
 * What one MSG91 email may carry. MSG91's send API documents no attachment limit (docs.msg91.com/email/send-email,
 * read 22 Dec 2026), so the limit is the mailboxes': Outlook.com takes messages up to 20 MB and Gmail up to 25 MB, and
 * base64 makes files a third bigger inside the message. 10 MB of files, about 13.4 MB once encoded, fits both; it is
 * also what the admin Inbox lets staff send through Gmail. A tax invoice PDF is far below it.
 */
export const MSG91_EMAIL_ATTACHMENTS = { maxFiles: 10, maxTotalBytes: 10 * MEGABYTE, maxNameLength: 255 } as const;

/** `type/subtype`, as a data URI needs it: no spaces, `;` or `,`. */
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
/** A name, not a path: no folder separators and no line breaks. */
const PLAIN_NAME = /^[^/\\\r\n]+$/;

const megabytes = (bytes: number): string => (bytes / MEGABYTE).toFixed(1);

/**
 * Why these files cannot go with this message, or null when they can. Files go by email only. The answer names a
 * file by its place in the list, never by its name or contents, because it is kept in the outbox.
 */
export function attachmentProblem(
	channel: NotificationChannel,
	attachments: ReadonlyArray<Msg91Attachment>,
): string | null {
	if (attachments.length === 0) return null;
	if (channel !== 'email') return `Attachments go by email only, not by ${channel}`;
	const { maxFiles, maxTotalBytes, maxNameLength } = MSG91_EMAIL_ATTACHMENTS;
	if (attachments.length > maxFiles)
		return `An email carries at most ${maxFiles} attachments, not ${attachments.length}`;
	let total = 0;
	for (const [index, file] of attachments.entries()) {
		const which = `Attachment ${index + 1}`;
		if (!file.fileName.trim() || file.fileName.length > maxNameLength || !PLAIN_NAME.test(file.fileName))
			return `${which} needs a plain file name of up to ${maxNameLength} characters`;
		if (!CONTENT_TYPE.test(file.contentType)) return `${which} needs a content type such as application/pdf`;
		if (file.bytes.byteLength === 0) return `${which} is empty`;
		total += file.bytes.byteLength;
	}
	if (total > maxTotalBytes)
		return `Attachments come to ${megabytes(total)} MB; an email carries at most ${maxTotalBytes / MEGABYTE} MB`;
	return null;
}

/** MSG91's attachment as a data URI, the file itself (owner: an invoice goes as the file, never a public link). */
export function toMsg91Attachment(file: Msg91Attachment): { fileName: string; file: string } {
	const base64 = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength).toString('base64');
	return { fileName: file.fileName, file: `data:${file.contentType};base64,${base64}` };
}
