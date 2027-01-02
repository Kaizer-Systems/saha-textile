import type { CatalogueField } from './models';

/**
 * C3: which collection a field's id points at.
 *
 * A field named `<thing>Id` or `<thing>Ids` points at the collection named after `<thing>`: `orderId` at `orders`,
 * `parentCategoryId` at `categories`, `shipsFromLocationId` at `locations`. Shorter names that are not a collection
 * name on their own are listed in STEM_LINKS. Fields the name alone cannot settle, such as `userId` (a shopper in one
 * collection, a staff member in another), are listed one by one in FIELD_LINKS.
 *
 * The catalogue build stops and names any id field none of these settles, so a new link cannot be missed.
 */

/** Names that mean one collection wherever they appear. */
export const STEM_LINKS: Readonly<Record<string, string>> = {
	asset: 'mediaAssets',
	box: 'cashBoxes',
	folder: 'mediaFolders',
	insightSet: 'productInsightSets',
	layout: 'pageLayouts',
	revision: 'pageLayoutRevisions',
	ruleSet: 'shippingRuleSets',
	session: 'authSessions',
	variant: 'productVariants',
	voucher: 'journalVouchers',
};

/**
 * What a field points at, when its name alone does not say: a list of collections, or a note when the id is not a
 * document of ours (a Gmail message, a DLT template) or when the collection depends on a kind field next to it.
 */
export type FieldLink = { to: readonly string[] } | { outside: string } | { dependsOn: string };

const customers = { to: ['customers'] } as const;
const staff = { to: ['adminUsers'] } as const;
const anyone = { to: ['customers', 'adminUsers'] } as const;
const staffIds = { to: ['staffIdReservations'] } as const;

/** Keyed `collection.path`. */
export const FIELD_LINKS: Readonly<Record<string, FieldLink>> = {
	'adminInvites.invitedByUserId': staff,
	// A staff ID is the `_id` of its reservation, claimed once and never reused.
	'adminInvites.staffId': staffIds,
	'adminUserExtraPermissions.givenByUserId': staff,
	'adminUserExtraPermissions.takenAwayByUserId': staff,
	'adminUserExtraPermissions.userId': staff,
	'adminUserRoleAssignments.assignedByUserId': staff,
	'adminUserRoleAssignments.revokedByUserId': staff,
	'adminUserRoleAssignments.userId': staff,
	'adminUsers.staffId': staffIds,
	'auditLogs.actorUserId': staff,
	'auditLogs.entityId': { dependsOn: 'entityType' },
	'auditLogs.requestId': { outside: 'the request that made the change' },
	'auditLogs.targetUserId': staff,
	'authIdentities.subjectId': anyone,
	'authSessions.refreshFamilyId': { outside: 'a family of rotated sessions, not a document' },
	'authSessions.userId': anyone,
	'blogPosts.tagIds': { to: ['blogTags'] },
	'carts.userId': customers,
	'categories.parentId': { to: ['categories'] },
	'categoryFacetConfigs.productGroupId': { outside: 'productGroups, which has no collection yet' },
	'consentEvents.guestId': { outside: 'a guest browser, not a document' },
	'consentEvents.userId': customers,
	'contactMessages.gmailMessageId': { outside: 'a Gmail message' },
	'marketingConsentEvents.admin.staffId': staff,
	'marketingConsentEvents.consentId': { to: ['marketingConsents'] },
	'marketingConsents.email.eventId': { to: ['marketingConsentEvents'] },
	'marketingConsents.sms.eventId': { to: ['marketingConsentEvents'] },
	'contentBlocks.ownerId': { dependsOn: 'ownerType' },
	'currencies.rateSetById': staff,
	'eDocuments.documentId': { dependsOn: 'kind' },
	'emailVerificationTokens.userId': customers,
	'expenseClaims.staffUserId': staff,
	'feeInvoices.methodRowId': { to: ['paymentMethods'] },
	'fileImportRows.importId': { to: ['fileImports'] },
	'giftCardDesigns.occasionId': { to: ['giftCardOccasions'] },
	'locationVersions.locationId': { to: ['locations'] },
	'giftCardEntries.cardId': { to: ['giftCards'] },
	'giftCardLots.cardId': { to: ['giftCards'] },
	'heldOfferSms.consentRecordId': { to: ['marketingConsents'] },
	'heldOfferSms.eventId': { to: ['shopEvents'] },
	'heldOfferSms.outboxEntryId': { to: ['messageOutbox'] },
	'insightBoards.ownerId': staff,
	'insightCharts.ownerId': staff,
	'inventoryCostLayers.entryLineId': { outside: 'a line inside the purchase invoice' },
	'inventoryCostLayers.sourceLineId': { outside: 'a line inside the purchase invoice' },
	'inventoryLedger.actorUserId': staff,
	'inventoryLedger.approverUserId': staff,
	'inventoryLedger.referenceId': { dependsOn: 'referenceType' },
	'ledgers.groupId': { to: ['accountGroups'] },
	'ledgerEntries.businessId': { to: ['suppliers'] },
	'ledgerEntries.documentId': { dependsOn: 'the entry kind' },
	'legalPageRevisions.metaImageVersionId': { outside: 'a version inside the media asset' },
	'legalPages.metaImageVersionId': { outside: 'a version inside the media asset' },
	'mailboxOutbox.draftId': { outside: 'a Gmail draft' },
	'mailboxOutbox.messageId': { outside: 'a Gmail message' },
	'mailboxOutbox.sentMessageId': { outside: 'a Gmail message' },
	'mailboxOutbox.threadId': { outside: 'a Gmail thread' },
	'mediaFavourites.targetId': { to: ['mediaAssets', 'mediaFolders'] },
	'mediaFavourites.userId': staff,
	'mediaFolders.parentId': { to: ['mediaFolders'] },
	'mediaZips.fileIds': { to: ['mediaAssets'] },
	'mediaZips.userId': staff,
	'messageOutbox.providerMessageId': { outside: 'the message at MSG91' },
	'messageOutbox.userId': customers,
	'notificationTemplates.dltHeaderId': { outside: 'a DLT sender header' },
	'notificationTemplates.dltTemplateId': { outside: 'a DLT template' },
	'notificationTemplates.msg91SmsTemplateId': { outside: 'an MSG91 SMS template' },
	'notificationTemplates.whatsappTemplateId': { outside: 'a WhatsApp template' },
	'notificationTemplates.emailTemplateId': { outside: 'an MSG91 email template' },
	'orders.userId': customers,
	'otpChallenges.userId': customers,
	'paperLeaves.bookId': { to: ['paperBooks'] },
	'paperLeaves.invoiceId': { to: ['taxInvoices'] },
	'partyOpenings.businessId': { to: ['suppliers'] },
	'passwordCredentials.subjectId': anyone,
	'passwordResetTokens.userId': customers,
	// The picture of a manual payment's proof (the media owner registry counts it as a use of that photo).
	'payments.proofMediaId': { to: ['mediaAssets'] },
	'productBundles.memberIds': { to: ['products'] },
	'productBundles.methodId': { to: ['bundlePriceMethods'] },
	'productQuestions.answeredByUserId': staff,
	'productQuestions.userId': customers,
	'productRelations.targetId': { dependsOn: 'targetType' },
	'products.crossSellIds': { to: ['products'] },
	'products.tags': { to: ['productTags'] },
	'products.upsellIds': { to: ['products'] },
	'productVariants.media.primaryVersionId': { outside: 'a version inside the media asset' },
	'promotions.targetIds': { dependsOn: 'scope' },
	'purchaseReturns.purchaseEntryId': { to: ['purchaseInvoices'] },
	'reviews.moderatedByUserId': staff,
	'reviews.userId': customers,
	'savedReplies.ownerAdminUserId': staff,
	'seoRedirects.entityId': { dependsOn: 'entityType' },
	'seoRoutes.entityId': { dependsOn: 'entityType' },
	'settlements.methodRowId': { to: ['paymentMethods'] },
	'shippingRuleSets.copiedFromId': { to: ['shippingRuleSets'] },
	// The invitation or the account the ID was claimed for, as `reservedFor` says.
	'staffIdReservations.refId': { dependsOn: 'reservedFor' },
	'storageReservations.userId': staff,
	// The document holding the key, as `holderKind` says (a purchase entry, an expense bill, a petty cash bill…).
	'supplierBillKeys.holderId': { dependsOn: 'holderKind' },
	'supplierBillKeys.holderParentId': { dependsOn: 'holderKind' },
	'supplierPayments.purchaseEntryId': { to: ['purchaseInvoices'] },
	'tdsDeductions.challanId': { to: ['tdsChallans'] },
	'waitingMessages.recordId': { dependsOn: 'kind' },
};

/** What the catalogue shows in a field's "Points at" cell. */
export type FieldTarget = { to: string[] } | { note: string };

const ID_FIELD = /^[a-z][A-Za-z0-9]*?(Id|Ids)$/;

/** The last name in a path: `variantId` in `lines[].variantId`. */
function lastName(path: string): string {
	return path.split(/\[\]\.|\./).pop() as string;
}

export function isIdField(path: string): boolean {
	return ID_FIELD.test(lastName(path));
}

function camel(words: readonly string[]): string {
	return words
		.map((word, index) => (index === 0 ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`))
		.join('');
}

function plurals(stem: string): string[] {
	const forms = [`${stem}s`, `${stem}es`, stem];
	if (stem.endsWith('y')) forms.unshift(`${stem.slice(0, -1)}ies`);
	return forms;
}

/** The collection a field's own name points at, trying the whole name first and then shorter endings of it. */
export function collectionFromName(path: string, collections: ReadonlySet<string>): string | undefined {
	const stem = lastName(path).replace(/Ids?$/, '');
	const words = stem.split(/(?=[A-Z])/).map((word) => word.toLowerCase());
	for (let start = 0; start < words.length; start += 1) {
		const candidate = camel(words.slice(start));
		const alias = STEM_LINKS[candidate];
		if (alias) return alias;
		const found = plurals(candidate).find((form) => collections.has(form));
		if (found) return found;
	}
	return undefined;
}

function targetOf(link: FieldLink): FieldTarget {
	if ('to' in link) return { to: [...link.to] };
	if ('outside' in link) return { note: `Not one of ours: ${link.outside}` };
	return { note: `Depends on ${link.dependsOn}` };
}

export type ResolvedLinks = {
	/** `collection` → field path → target. */
	byCollection: Map<string, Map<string, FieldTarget>>;
	/** Id fields nothing above settles, as `collection.path`. */
	unresolved: string[];
	/** FIELD_LINKS entries for fields that no longer exist, or naming a collection that does not exist. */
	stale: string[];
};

/**
 * Works out the target of every id field, and what is left unsettled or out of date. A listed link counts whatever its
 * field is called: `products.tags` holds ids too.
 */
export function resolveLinks(
	models: ReadonlyArray<{ collection: string; fields: readonly CatalogueField[] }>,
	links: Readonly<Record<string, FieldLink>> = FIELD_LINKS,
): ResolvedLinks {
	const collections = new Set(models.map((model) => model.collection));
	const byCollection = new Map<string, Map<string, FieldTarget>>();
	const unresolved: string[] = [];
	const used = new Set<string>();
	for (const model of models) {
		const targets = new Map<string, FieldTarget>();
		for (const field of model.fields) {
			const key = `${model.collection}.${field.path}`;
			const listed = links[key];
			if (listed) {
				used.add(key);
				targets.set(field.path, targetOf(listed));
				continue;
			}
			if (!isIdField(field.path)) continue;
			const named = collectionFromName(field.path, collections);
			if (named) targets.set(field.path, { to: [named] });
			else unresolved.push(key);
		}
		byCollection.set(model.collection, targets);
	}
	const stale = Object.entries(links)
		.filter(([key, link]) => !used.has(key) || ('to' in link && link.to.some((to) => !collections.has(to))))
		.map(([key]) => key)
		.sort();
	return { byCollection, unresolved, stale };
}

/** Stops the build when an id field points nowhere known, or a listed link is out of date. */
export function assertLinksSettled(resolved: ResolvedLinks, linksFile: string): void {
	if (resolved.unresolved.length === 0 && resolved.stale.length === 0) return;
	throw new Error(
		[
			`The database catalogue cannot place ${resolved.unresolved.length} id fields and has ${resolved.stale.length} out-of-date links. Nothing was built.`,
			...resolved.unresolved.map(
				(key) =>
					`  - ${key}: say what it points at in ${linksFile} (a collection, outside, or dependsOn its kind field)`,
			),
			...resolved.stale.map((key) => `  - ${key}: listed in ${linksFile} but the field or its target is gone`),
		].join('\n'),
	);
}

/** C3's other half: for each collection, the collections with a field pointing at it. */
export function pointedAtBy(
	byCollection: ReadonlyMap<string, ReadonlyMap<string, FieldTarget>>,
): Map<string, string[]> {
	const incoming = new Map<string, Set<string>>();
	for (const [from, targets] of byCollection) {
		for (const target of targets.values()) {
			if (!('to' in target)) continue;
			for (const to of target.to) {
				if (to === from) continue;
				const set = incoming.get(to) ?? new Set<string>();
				set.add(from);
				incoming.set(to, set);
			}
		}
	}
	return new Map([...incoming].map(([to, from]) => [to, [...from].sort()]));
}
