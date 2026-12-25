import { z } from 'zod';

/**
 * The canonical permission registry.
 *
 * ## Why a registry at all
 *
 * Permissions were `z.array(z.string())` everywhere: an invite could grant `prodcut.index`
 * and the system would accept it, store it, and silently authorize nothing. There was no
 * enumeration to build a grant UI from, and no way to tell a retired code from a typo. A
 * closed set fixes all three — an unknown code is now rejected where it is granted, and
 * `RequirePermissions` in the API takes this union, so a mistyped code fails to COMPILE
 * rather than failing open at runtime.
 *
 * ## Where the codes come from
 *
 * Navigation codes from `apps/admin/src/app/shared/data/menu.ts`, in-page UI gates
 * (`*hasPermission`, table row actions), and server-only administrative surfaces.
 * `scripts/check-permission-registry.mjs` holds menu ↔ registry agreement together.
 *
 * ## What is deliberately absent
 *
 * There is no `admin_user.destroy` for operators: they are deactivated, never deleted, because an
 * audit trail that can lose its subject is not an audit trail. Storefront customers use
 * soft-delete via `customer.destroy` (`status: deleted`) so email/phone can be reclaimed, and
 * `customer.restore` (`DEC-CUSTOMER-SOFT-DELETE-OPS`) both opens that recycle bin and undoes a delete.
 *
 * There is no bare `user.*` family. That noun meant two populations at once, which is the
 * defect `DEC-ACCOUNT-SEPARATION` existed to remove; operators are `admin_user.*`, shoppers
 * are `customer.*`. Nor is there marketplace vocabulary — `vendor_wallet.*`,
 * `commission_history.*`, `wallet.*` — because this is a single-vendor business and a
 * grantable code for a role that cannot exist is a grant screen lying to whoever reads it.
 *
 * ## How it is allowed to change
 *
 * This is a CLOSED, owner-locked set. Adding or removing a code is an owner decision, not an
 * implementation detail, and every entry below carries a justification naming the surface it
 * actually guards. An earlier revision of this comment claimed the registry "grows one route
 * at a time"; it then grew by 63 codes in a single pass while 64 entries shared one generated
 * justification. Both were corrected on 2026-08-15. If a justification you are about to write
 * would fit any other code with the name swapped, the entry does not belong here yet.
 */
export const PermissionCode = z.enum([
	'accounts_template.edit',
	'accounts.edit',
	'accounts.index',
	'accounts.lock',
	'accounts.post',
	'admin_user_role.assign',
	'admin_user_role.revoke',
	'admin_user.create',
	'admin_user.index',
	'admin_user.update',
	'attachment.create',
	'attachment.destroy',
	'attachment.edit',
	'attachment.index',
	'attachment.share',
	'attendance.approve',
	'attendance.edit',
	'attendance.export',
	'attendance.index',
	'attendance.use',
	'attribute.create',
	'attribute.destroy',
	'attribute.edit',
	'attribute.index',
	'audit.index',
	'blog.create',
	'blog.destroy',
	'blog.edit',
	'blog.index',
	'business.approve',
	'business.assign',
	'business.create',
	'business.credit',
	'business.edit',
	'business.hold',
	'business.index',
	'business.settle',
	'cart.index',
	'cash.count',
	'cash.index',
	'cash.manage',
	'cash.settings',
	'category.create',
	'category.destroy',
	'category.edit',
	'category.index',
	'company.edit',
	'coupon.create',
	'coupon.destroy',
	'coupon.edit',
	'coupon.index',
	'currency.create',
	'currency.destroy',
	'currency.edit',
	'currency.index',
	'customer.create',
	'customer.destroy',
	'customer.index',
	'customer.restore',
	'customer.update',
	'dashboard.customers',
	'dashboard.orders',
	'dashboard.revenue',
	'dashboard.reviews',
	'dashboard.stock',
	'dashboard.top_products',
	'edocs.cancel',
	'edocs.generate',
	'edocs.settings',
	'event.cancel',
	'event.create',
	'event.destroy',
	'event.edit',
	'event.index',
	'event.publish',
	'expense_bill.create',
	'expense_claim.create',
	'faq.create',
	'faq.destroy',
	'faq.edit',
	'faq.index',
	'gift_card.promo',
	'gst_return.approve',
	'insights.create',
	'insights.export',
	'insights.index',
	'insights.manage',
	'language.manage',
	'location.edit',
	'mailbox.manage',
	'mailbox.use',
	'order.address',
	'order.adjust',
	'order.cancel',
	'order.check',
	'order.create',
	'order.edit',
	'order.index',
	'order.invoice',
	'order.open',
	'order.payment',
	'order.return',
	'order.send',
	'order.ship',
	'order.update',
	'page_builder.draft_home',
	'page_builder.go_live',
	'page_builder.go_live_home',
	'page.create',
	'page.destroy',
	'page.edit',
	'page.index',
	'payroll.approve',
	'payroll.edit',
	'payroll.index',
	'payroll.post',
	'permission.index',
	'point.credit',
	'point.debit',
	'point.index',
	'price_zone.create',
	'price_zone.destroy',
	'price_zone.edit',
	'price_zone.index',
	'product.create',
	'product.destroy',
	'product.edit',
	'product.index',
	'product.price',
	'product.publish',
	'purchase_order.cancel',
	'purchase_order.create',
	'purchase_order.index',
	'purchase_order.send',
	'purchase_return.create',
	'purchase_return.index',
	'purchase_return.send',
	'purchase_return.settle',
	'purchase.check',
	'purchase.create',
	'purchase.index',
	'purchase.payment',
	'purchase.post',
	'purchase.void',
	'question_and_answer.create',
	'question_and_answer.destroy',
	'question_and_answer.edit',
	'question_and_answer.index',
	'refund.action',
	'refund.create',
	'refund.index',
	'review.create',
	'review.destroy',
	'review.edit',
	'review.index',
	'role.create',
	'role.destroy',
	'role.index',
	'role.update',
	'search_term.create',
	'search_term.destroy',
	'search_term.edit',
	'search_term.index',
	'setting.edit',
	'setting.index',
	'shipping.create',
	'shipping.destroy',
	'shipping.edit',
	'shipping.index',
	'shop_details.edit',
	'stock_count.count',
	'stock_count.create',
	'stock_count.post',
	'stock_report.export',
	'stock_report.index',
	'stock.adjust',
	'stock.approve',
	'stock.cost',
	'stock.hold',
	'stock.index',
	'stock.opening',
	'supplier.create',
	'supplier.destroy',
	'supplier.edit',
	'supplier.index',
	'tag.create',
	'tag.destroy',
	'tag.edit',
	'tag.index',
	'tax.create',
	'tax.destroy',
	'tax.edit',
	'tax.index',
	'theme_option.edit',
	'theme_option.index',
	'transfer.create',
	'transfer.index',
	'transfer.manage',
	'withdraw_request.action',
]);
export type PermissionCode = z.infer<typeof PermissionCode>;

/** Every code, for building a grant UI or asserting completeness. Ordering is stable. */
export const PERMISSION_CODES: readonly PermissionCode[] = PermissionCode.options;

/**
 * Codes no navigation entry gates on, each with the reason it exists anyway.
 *
 * Most are the finer half of a resource: `menu.ts` lists coarse index/create parents, while
 * the create button, the table row action and the tree-node control live inside the page.
 * A handful guard a server route with no screen at all (`audit.index`, `cart.index`,
 * `permission.index`, `order.update`).
 *
 * Each justification must name the SURFACE — the file, the control — so the entry can be
 * re-checked against reality later. A sentence that would read the same for any other code
 * with the name substituted answers nothing; that is what this map looked like before
 * 2026-08-15, and it let 64 entries pass a guard none of them satisfied. A few entries below
 * honestly say "reserved, nothing gates this yet" for kept pages awaiting an API. That is a
 * real answer. A template is not.
 */
export const SERVER_ONLY_PERMISSION_CODES: Readonly<Partial<Record<PermissionCode, string>>> = {
	'payroll.approve':
		"Approve payroll (owner, 23 Dec 2026): approve a month's payroll run before it is paid, apart from preparing it (payroll.edit) and paying it (payroll.post). The approve step of POST /admin/payroll/runs/:month/step asks for it alone (accounts.lock before 23 Dec 2026), so a person may approve a run without being able to post or pay it; a role that holds accounts.lock is given this code at release, so nobody loses the step.",
	'gst_return.approve':
		'Approve GST returns (owner, 23 Dec 2026; audit A-14): the Approve step on a prepared and checked GSTR-1 or GSTR-3B (POST /admin/accounts/gst/returns/:id/step), apart from closing and locking months. On that step since 23 Dec 2026 (accounts.lock before); a role that holds accounts.lock is given this code at release.',
	'order.check':
		"Check pieces on the stock-out note (Users and Roles round 2, approved 22 Dec 2026): print the note and mark each piece Good or Can't go on the order page (GET /admin/orders/:id/stock-out-notes/:noteId/pdf, PUT .../rows/:rowId), and the older pack ticks (PUT /admin/orders/:id/pack-ticks), at a location the person works at. On these routes since 23 Dec 2026 (they asked for order.update before); a role that holds order.update is given this code at release.",
	'order.invoice':
		'Make the tax invoice from a checked stock-out note, or close a note none of whose pieces can go (Users and Roles round 2): POST /admin/orders/:id/stock-out-notes/:noteId/invoice and .../close. On these routes since 23 Dec 2026 (order.update before).',
	'order.ship':
		'Parcels on the order page (Users and Roles round 2): send a parcel and mark it out for delivery or delivered (POST /admin/orders/:id/parcels and its status route), mark a parcel undelivered or lost (POST /admin/orders/:id/parcels/:shipmentId/undelivered and /lost, which start a credit note draft), and the Shipped, Out for delivery and Delivered steps of POST /admin/orders/:id/status, which checks the code its target needs. On these routes since 23 Dec 2026 (order.update and order.edit before).',
	'order.cancel':
		'Cancel an order or its waiting pieces (Users and Roles round 2): Cancel and refund and Cancel waiting pieces on the order page (POST /admin/orders/:id/cancel-and-refund, /cancel-waiting-pieces), and the Cancelled step of POST /admin/orders/:id/status. Giving the money back also needs refund.action. A cancel changes every location an order goes from, so it needs the person to work at each of them. On these routes since 23 Dec 2026 (order.edit and order.update before).',
	'order.adjust':
		'Price adjustment after the sale (Users and Roles round 2): money off an order already paid, as a credit note draft (POST /admin/orders/:id/price-adjustment). On that route since 23 Dec 2026 (order.edit before).',
	'product.price':
		'Change prices (Users and Roles round 2): the MRP and selling price of a product and its variants and the add-on price, checked field by field inside the product save (POST /admin/catalog/products/:idOrSlug refuses a change with product_price_not_allowed); a new product’s price, the draft product made from a purchase line, an add-on option, a bundle price method and a bundle’s pricing ask for it too. Since 23 Dec 2026 (product.edit and product.create before).',
	'product.publish':
		'Put products live or take them off the shop (Users and Roles round 2): Go Live, Take off shop and Discontinue on the product pages and the bulk actions (POST /admin/catalog/products/:idOrSlug/go-live, /discontinue, /bulk/go-live, /bulk/take-off, /bulk/discontinue); the plain product save refuses a change of status or Show on shop without it (product_publish_not_allowed). Since 23 Dec 2026 (product.edit before).',
	'attachment.share':
		'Make share links on the Media page (Users and Roles round 2): links anyone outside can open, and stopping one (POST /admin/media/files/:id/links, PATCH /admin/media/links/:linkId). On these routes since 23 Dec 2026 (attachment.edit before).',
	'insights.create':
		'Save buttons of the Insights chart builder, My boards and day notes (insights-builder.html, insights-boards.html; POST/PUT/DELETE /admin/insights/charts, /boards, /notes). Reading Insights stays insights.index.',
	'insights.export':
		'Export menu and download buttons on every Insights chart and the pivot (insights chart frame, insights-reports.html). Seeing a chart and taking a copy of its rows away are separate grants.',
	'business.approve':
		"Allow an order on account over a business's credit limit, once, with a reason (brief K9, ck06; POST /admin/orders with creditOverrideReason). Super admin by default; separate from business.credit so setting a limit and exceeding it are different grants.",
	'business.assign':
		'Zone field on the business form and the business list (DEC-B2B-ZONES, owner 2026-11-20: "permission to assign"); PUT /admin/businesses/:id/zone.',
	'business.create': 'Add business on Customers › Businesses (brief bz02); POST /admin/businesses.',
	'business.credit':
		"Credit limit and credit days on the business form's Buys from us block (bz02); the fields are read-only without it.",
	'business.edit':
		'Business page Edit and the form Save (bz02), its addresses and contacts; PUT /admin/businesses/:id.',
	'business.hold':
		'Change standing on the business page (bz05): Active, Credit on hold, Blocked, with a reason; POST /admin/businesses/:id/standing.',
	'business.settle':
		"Record a set-off between a business's two accounts under a written agreement, and its reversal (so02–so04); POST /admin/businesses/:id/set-offs. Needs the company's set-off switch in Settings › Features, off to start with.",
	'order.address':
		'Add the invoice address on an order with "Invoice address needed" (od04); POST /admin/orders/:id/invoice-address.',
	'order.open':
		'Keep an admin order open, add and remove its pieces, and close it (brief oo01–oo08); the open-order routes under /admin/orders/:id/lines.',
	'order.payment':
		'Record payment on the order page and the admin checkout (ck03–ck05, oo03–oo05, od08); POST /admin/orders/:id/payments.',
	'order.send':
		'Request online payment, Resend, Cancel, Send as SMS and Send as email on a payment request (pl01–pl05, pr01, pr02, oo07); /admin/orders/:id/payment-requests. Send tax invoice and Send a reminder now for an invoice on credit; /admin/orders/:id/invoices/:invoiceId/send and /reminders.',
	'price_zone.create': 'New zone on Customers › Zones (DEC-B2B-ZONES); POST /admin/zones.',
	'price_zone.destroy':
		'Delete on a zone that no business uses; RETAIL can never be deleted (DELETE /admin/zones/:id).',
	'price_zone.edit': 'Zone price list editing, Go live and the zone settings (DEC-B2B-ZONES); PUT /admin/zones/:id.',
	'dashboard.customers':
		'Total Customers tile on the admin home page (dashboard.html, GET /admin/dashboard/customers). The tile is a count only, so it is separate from customer.index, which opens personal records.',
	'dashboard.orders':
		'Total Orders tile and Recent Orders table on the admin home page (dashboard.html, GET /admin/dashboard/orders and /orders/recent). Separate from order.index so home page access can be set apart from the Orders page.',
	'dashboard.revenue':
		'Total Revenue tile and Monthly Revenue chart on the admin home page (dashboard.html, GET /admin/dashboard/revenue and /revenue/monthly). Its own code so money can be hidden from staff who still see order counts.',
	'dashboard.reviews':
		'Latest Reviews panel on the admin home page (dashboard.html, GET /admin/dashboard/reviews). Read-only: moderating stays on review.edit.',
	'page_builder.go_live':
		'Go Live, Schedule, Put back and Cancel a switch in the Page Builder (pb-go-live.html, POST /admin/page-builder/layouts/:id/go-live), on every page. Drafts stay on theme_option.edit, so staff can build and Ask for review while only the owner and super admins change what shoppers see (Page Builder Q10 A).',
	'page_builder.draft_home':
		'Build drafts of the Home page only in the Page Builder (layouts, the builder, Page settings, import, Ask for review), for a role without theme_option.edit, which drafts every page (Page Builder SG-19).',
	'page_builder.go_live_home':
		'Go Live, Schedule, Put back and Cancel a switch on the Home page only, for a role without page_builder.go_live, which covers every page (Page Builder SG-19).',
	'dashboard.stock':
		'Product Stock Report on the admin home page (dashboard.html, GET /admin/dashboard/stock). Row Edit still needs product.edit.',
	'dashboard.top_products':
		'Top Selling Products panel on the admin home page (dashboard.html, GET /admin/dashboard/top-products). It shows sales figures per product, so it is separate from dashboard.stock.',
	'admin_user_role.assign':
		'Granting authority (auth pass 5c.4) on the operator edit screen (form-user.html). Deliberately not part of admin_user.update: editing a colleague and enlarging their authority are different risks.',
	'admin_user_role.revoke':
		'Removing authority on the operator edit screen (form-user.html). Separate from assigning it because offboarding must stay possible for an operator who may not grant.',
	'admin_user.update':
		'Administrative operator editing (auth pass 5c.4), distinct from inviting a new one. Navigation gates create/index only.',
	'attachment.create':
		'Upload control on the Media library and on the media-picker modal (media.html, media-modal.html). menu.ts carries no Media entry, so this is reachable only in-page.',
	'attachment.destroy':
		'Delete control on the Media library and on the media-box thumbnail (media.html, media-box.html). No Media navigation entry exists to gate.',
	'attachment.edit':
		'Media library SEO edits (slug, alt, title, caption) and the Reprocess action (PATCH /admin/media/:id, POST /admin/media/:id/reprocess). No Media navigation entry exists to gate.',
	'attribute.create':
		'Add-attribute button on the Attributes page and its Add page (/attribute/create); POST /admin/catalog/attributes asks for it when the code is not stored yet. menu.ts gates attribute.index beneath Products.',
	'attendance.approve':
		'Approve or turn down a change to a day, or leave asked for, that a manager without attendance.edit asked for (brief 26 AT3, WL1); POST /admin/attendance/requests/:id/approve|reject and the worklist row’s ✓ ✕. It acts on the Attendance page and the worklist, which their own codes open; nobody approves their own.',
	'attendance.edit':
		'Change a day at once with a reason, mark for someone else and lock the month (brief 26 AT2, AT3); PUT /admin/attendance/days/:employeeId/:day and POST /admin/attendance/lock/:month. Without it a change becomes a request. It acts inside Payroll › Attendance, which attendance.index opens.',
	'attribute.destroy':
		'Attributes table row Delete action, configured in attribute.ts. Row actions never appear in navigation.',
	'attribute.edit':
		'Attributes table row Edit action, configured in attribute.ts, and the Edit page; POST /admin/catalog/attributes asks for it when the attribute is already stored. The Fastkart-era .edit spelling is kept because the row action still sends it.',
	'blog.create': 'Add-blog button on the Blog page. menu.ts gates blog.index only.',
	'blog.destroy': 'Blog table row Delete action (blog.ts).',
	'blog.edit': 'Blog table row Edit action (blog.ts).',
	'cart.index':
		'Support-read of a customer cart (DEC-ACCOUNT-SEPARATION D4). Coarse staff/admin role must not bypass ownership; this server-only code is the only support path. No navigation entry yet.',
	'category.create':
		'Add-category button on the Categories page, which is reached from Products rather than from its own navigation entry.',
	'category.destroy': 'Delete control on a single category tree node (tree-node.html), not a page-level button.',
	'category.edit': 'Edit control on a single category tree node (tree-node.html).',
	'coupon.create': 'Add-coupon button on the Coupons page. No Coupon navigation entry exists.',
	'coupon.destroy': 'Coupons table row Delete action (coupon.ts).',
	'coupon.edit': 'Coupons table row Edit action (coupon.ts).',
	'currency.create': 'Add-currency button on the Currency page, reached from Settings rather than from navigation.',
	'currency.destroy': 'Currency table row Delete action (currency.ts).',
	'currency.edit': 'Currency table row Edit action (currency.ts).',
	'customer.destroy':
		'Admin Customer CRM soft-delete (status deleted). Separate from update so directory editors need not hold irreversible offboarding. Menu gates create/index only.',
	'customer.restore':
		'Deleted filter on the Customer CRM list and its Restore row action (DEC-CUSTOMER-SOFT-DELETE-OPS). Also the only code that lists deleted customers at the API. Menu gates create/index only.',
	'customer.update':
		'Admin Customer CRM profile/address edits and activation resend. Menu gates create/index only; edit screens check this code at the API.',
	'event.cancel':
		'Cancel and End now on a published launch or sale (events list and form). Kept apart from edit because it stops a running sale for every shopper.',
	'event.destroy': 'Events table row Delete action, offered on drafts only; a published event is cancelled instead.',
	'event.edit': 'Events table row Edit action and the event form Save (events.ts, event form).',
	'event.publish':
		'Publish and Unpublish on the event form. Separate from edit so a staff member can prepare an event that only the owner sends to customers and the shop.',
	'faq.create':
		'Add-FAQ button on the FAQ page and its Add page (/faq/create); POST /admin/catalog/faq asks for it when the entry is not stored yet. The menu gates faq.index only.',
	'faq.destroy': 'FAQ table row Delete action (faq.ts).',
	'faq.edit':
		'FAQ table row Edit action and the Edit page (faq.ts, /faq/edit/:id); POST /admin/catalog/faq asks for it when the entry is already stored.',
	'gift_card.promo':
		'Issue a promotional card on Customers › Gift cards (gift cards brief, decision 5, approved 7 Dec 2026: only people with "Issue promotional gift cards", each card logged with a reason); POST /admin/gift-cards/promotional. Seeing cards stays customer.index.',
	'order.edit':
		'Notes on an order, its invoice address steps and where it ships from (POST /admin/orders/:id/comments, /ships-from), and the salesman on a counter bill. Returns, the price adjustment, cancelling and parcels each have their own code since 23 Dec 2026. Navigation gates order.index and order.create only.',
	'order.update':
		'Changing an order status on the order page (POST /admin/orders/:id/status), for the steps that are neither a parcel (order.ship) nor a cancel (order.cancel). Navigation gates order.index and order.create only.',
	'page.create': 'Add-page button on the Pages screen. No Pages navigation entry exists.',
	'page.destroy': 'Pages table row Delete action (page.ts).',
	'page.edit': 'Pages table row Edit action (page.ts).',
	'permission.index': 'Enumerates this registry so a grant UI can render it; there is no screen of its own to gate.',
	'point.credit':
		"Add-points control on the Points page and on the customer ledger's points panel (point.html, customer-ledger.html). Neither screen has an API yet; the gate is what will authorise it when they do.",
	'point.debit':
		"Withdraw-points control on the Points page and on the customer ledger's points panel (point.html, customer-ledger.html). Inert until those screens are wired.",
	'product.destroy': 'Products table row Delete action (product.ts).',
	'product.edit':
		"Product row Edit action on the Products page and on the dashboard's product tables (product.ts, dashboard.ts). Navigation gates product.index and product.create only.",
	'purchase.check':
		'Check goods on a purchase entry (p08 desktop, g01 phone) and POST /admin/purchases/entries/:id/goods-check. Separate from create so godown staff can count a parcel without typing bills (brief X01).',
	'purchase.create':
		'New entry, Copy as new draft, Import lines and Make a draft product on the purchase entries screens (p01–p05, p13), and draft saves (POST/PUT /admin/purchases/entries). Navigation gates purchase.index only.',
	'purchase.payment':
		'Record payment on a purchase entry and on the supplier page (p11, s03), and reversing one (POST /admin/purchases/entries/:id/payments). Money out is its own grant.',
	'purchase.post':
		'Post to stock on a checked purchase entry (p09) and POST /admin/purchases/entries/:id/post: the step that moves stock, cost and what is owed.',
	'purchase.void':
		'Void on a posted purchase entry (p10, p12) and POST /admin/purchases/entries/:id/void. Restricted: it takes stock back out and cancels what is owed.',
	'purchase_order.cancel':
		'Close with what is short and Cancel order on a purchase order (po04) and POST /admin/purchase-orders/:id/close and /cancel.',
	'purchase_order.create':
		'New purchase order, Copy as new draft, edits to a draft, and the reorder list making draft orders (po01, po02, i07); POST/PUT /admin/purchase-orders.',
	'purchase_order.send':
		'Send to the supplier by email or PDF (po03) and POST /admin/purchase-orders/:id/send. Separate from create so an order can be prepared and sent by someone else.',
	'purchase_return.create':
		'New return from a posted entry, from Held stock and from the ageing report (r02, i06, i08); POST/PUT /admin/purchase-returns.',
	'purchase_return.send':
		'Send on a purchase return (r04) and POST /admin/purchase-returns/:id/send: gives the debit note its number and takes the goods out of stock.',
	'purchase_return.settle':
		'Settle on a sent purchase return (r04) and POST /admin/purchase-returns/:id/settle: records the credit note, refund, later-bill deduction or write-off. Also "The supplier will not take them back" and its undo on a return the goods check made (POST /admin/purchase-returns/:id/write-off).',
	'stock.adjust':
		'Adjust stock window from All stock, Stock history and the product Inventory tab (i04, f01) and POST /admin/stock/adjustments. Without stock.approve every write-off becomes a request (P2).',
	'stock.cost':
		'Every cost and stock-value column, the Cost layers tab, margin on purchase lines and report values (i01, i03, p06, i08, i09). The API leaves these fields out entirely without it (P8).',
	'stock.hold':
		'Move to held and Release in the Adjust window and on Held stock (i04, i06); POST /admin/stock/adjustments with hold or release. Holds never need approval.',
	'stock_count.create':
		'Start a count on the counts list (c01, c02) and POST /admin/stock-counts. Counting itself is stock_count.count.',
	'stock_count.post':
		'Review differences, Recount and Post on a count (c03) and POST /admin/stock-counts/:id/post. Without stock.approve a posted count waits for approval (P2).',
	'stock_report.export':
		'Excel and PDF downloads on the stock reports (i08, i09, i10) and GET /admin/stock-reports/*/export. Seeing a report and taking a copy away are separate grants.',
	'supplier.create': 'Add supplier on the Suppliers list (s01, s02) and POST /admin/suppliers.',
	'supplier.destroy':
		'Suppliers table row Delete action (s01) and DELETE /admin/suppliers/:id: a soft delete, refused while the supplier has purchase entries.',
	'supplier.edit':
		'Suppliers table row Edit action and the supplier form Save (s01, s02) and PUT /admin/suppliers/:id.',
	'question_and_answer.create':
		'Reserved for the kept Questions & Answers page, which has no create surface or API yet. Retained so the code exists when that page is wired; nothing gates on it today.',
	'question_and_answer.destroy':
		'Questions & Answers table row Delete action (questions-answers.ts). Corrected from store.destroy, which had let a Store grant carry Q&A authority.',
	'question_and_answer.edit':
		'Questions & Answers table row Edit action (questions-answers.ts). Corrected from store.edit, which had let a Store grant carry Q&A authority.',
	'refund.action':
		'Give money back: Cancel and refund and Cancel waiting pieces (with order.cancel), held money back (with order.index), a credit note’s Refund now and its undo, a refund voucher’s retry and by-hand steps, a gift card’s money back to its buyer, and a counter exchange that hands money back (returns/refund-vouchers.controller.ts, returns/returns.controller.ts, returns/gift-card-buyer-refund.ts, counter/counter-exchange.service.ts). Never given by a release step.',
	'refund.create': 'Reserved for the kept Refund page. Nothing gates on it until that page is wired.',
	'review.create':
		'Reserved for the kept Reviews page, which exposes no create surface today; only review.destroy is gated there.',
	'review.destroy': 'Reviews table row Delete action (review.ts).',
	'review.edit':
		'Review moderation: Approve publishes the review and its photos, Reject deletes the photos (POST /admin/reviews/:id/moderation). Row action only; navigation gates review.index.',
	'role.create': 'Role management surface (auth pass 5c.3); the navigation gates only role.index today.',
	'role.destroy': 'Role management surface (auth pass 5c.3); deleting a role is separate from editing one.',
	'role.update': 'Role management surface (auth pass 5c.3); editing a role changes what everyone holding it can do.',
	'search_term.create': 'Add-search-word button on the Search words page.',
	'search_term.destroy': 'Search words table row Delete action (search-term.ts).',
	'search_term.edit':
		"Search word form Save, and the list's bulk Go Live and Take off shop (POST /admin/search-terms/status).",
	'setting.edit':
		'Every write on the settings surfaces: the Save control on the main Settings page, and the two audited notification mutations (PATCH /admin/notifications/channels, PUT /admin/notifications/templates). Reads use setting.index, which is the navigation code; writes deliberately do not.',
	'shipping.create':
		'New rule set and Add exception on Admin › Shipping; POST /admin/shipping/rule-sets and /exceptions.',
	'shop_details.edit':
		'The open boxes and Save on Settings › Shop details (X04) and PUT /admin/settings/shop-details: the legal name, GSTIN and address printed on business documents. Reading the page is setting.index (read only, X04D). Held by the Administrator role.',
	'company.edit':
		'Save on Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2) and PUT /admin/company, /admin/company/registrations, /admin/company/features. Reading them is setting.index. Held by the Administrator role.',
	'accounts.edit':
		'Change what the books are built from, short of posting: the chart of accounts, an asset’s details, bank accounts and their statements, settlements and payout imports, fee invoices, GSTR-2B and its decisions, annual-return notes, a supplier credit note or an advance set against an expense bill (the Add and Save buttons on those Accounts pages; POST/PUT /admin/accounts/banks, /settlements, /fee-invoices, /gst/2b, /gst/annual/notes, /admin/expense-bills/:id/credit-notes, /set-off). No menu entry asks for it by itself since 23 Dec 2026, when Payroll › Increments moved to the Payroll permissions.',
	'accounts.post':
		'Post a journal, receipt, payment or contra voucher by hand on Accounts › Vouchers (accounts brief Q3, Q4); POST /admin/accounts/vouchers. Reversing a posted voucher also needs the Administrator role (brief tests: a store manager cannot reverse).',
	'accounts.lock':
		'Close a month for staff or lock it, part by part, with a reason, and reopen it, on Accounts › Periods and locks (T1, T2); POST /admin/accounts/periods. Held by the Administrator role.',
	'cash.manage':
		'See a cash sheet’s amounts and expected figures, close a sheet for another person, settle a difference (O8, the ten ways), refill a fixed float (O13) and approve or reject expense claims (O12); POST /admin/cash/sheets/:id/settle, /admin/cash/boxes/:id/refill, /admin/cash/claims/:id/decide. A box reviewed by the owner also needs the Administrator role.',
	'transfer.create':
		'Request stock from another location (accounts brief N1, N2) on Stock › Stock by location; POST /admin/transfers. For the location the person works at.',
	'transfer.manage':
		'Approve or reject a request at the sending location, pack and dispatch it (N5), receive it at the receiving location (N6), or cancel it before dispatch; POST /admin/transfers/:id/*. Within the locations the person works at.',
	'expense_claim.create':
		'New expense claim on Cash › Expense claims: a staff member’s own-pocket spend with its bill (accounts brief O12); POST /admin/cash/claims. Deciding it is cash.manage.',
	'accounts_template.edit':
		'Make, edit, publish and install accounts templates (charts of accounts, tax rule sets, report layouts) on Settings › Accounts templates (accounts templates AT-D4). Reading the library is accounts.index. Held by the Administrator role and the CA login.',
	'location.edit':
		'Add, edit and switch off locations (warehouses, stores, offices) and set where each admin user works (accounts brief K, L). Held by the Administrator role.',
	'edocs.generate':
		'Generate e-invoice and Generate e-way bill on an order or invoice, by hand or through a connected path, and update an e-way bill’s Part B or extend it (accounts brief addendum 2). Held by the Administrator role.',
	'edocs.cancel':
		'Cancel an e-invoice (within 24 hours, no active e-way bill) or an e-way bill (within 24 hours). Held by the Administrator role.',
	'edocs.settings':
		'Settings › E-invoice and e-way bill: the path per document, enabled-from date, threshold, and the keys of the automatic paths. Held by the Administrator role.',
	'shipping.destroy': 'Delete an own rule set not used anywhere, or remove an exception (Admin › Shipping).',
	'shipping.edit': 'Save and make active a rule set, change an exception, save the zone settings (Admin › Shipping).',
	'tag.create': 'Add-tag button on the Tags page, reached from Products rather than from navigation.',
	'tag.destroy': 'Tags table row Delete action (tag.ts).',
	'tag.edit': 'Tags table row Edit action (tag.ts).',
	'tax.create': 'Add-tax button on the Tax page, reached from Settings rather than from navigation.',
	'tax.destroy': 'Tax table row Delete action (tax.ts).',
	'tax.edit': 'Tax table row Edit action (tax.ts).',
	'theme_option.edit': 'Save control on the Theme Options page. menu.ts gates theme_option.index only.',
	'withdraw_request.action':
		'Approve/reject control inside the payout modal (payout-modal.html), which the Refund page opens. Not a page of its own, so it has no navigation entry.',
};

/** The resource half of a code — the noun a permission is about. */
export const PermissionResource = z.enum([
	'accounts',
	'accounts_template',
	'admin_user',
	'admin_user_role',
	'attachment',
	'attendance',
	'attribute',
	'audit',
	'blog',
	'business',
	'cart',
	'cash',
	'category',
	'company',
	'coupon',
	'currency',
	'customer',
	'dashboard',
	'edocs',
	'event',
	'expense_bill',
	'expense_claim',
	'faq',
	'gift_card',
	'gst_return',
	'insights',
	'language',
	'location',
	'mailbox',
	'order',
	'page',
	'page_builder',
	'payroll',
	'permission',
	'point',
	'price_zone',
	'product',
	'purchase',
	'purchase_order',
	'purchase_return',
	'question_and_answer',
	'refund',
	'review',
	'role',
	'search_term',
	'setting',
	'shipping',
	'shop_details',
	'stock',
	'stock_count',
	'stock_report',
	'supplier',
	'tag',
	'tax',
	'theme_option',
	'transfer',
	'withdraw_request',
]);
export type PermissionResource = z.infer<typeof PermissionResource>;

/**
 * The action half. Extending this is a registry decision, not an implementation detail.
 *
 * `assign` and `revoke` are separate actions rather than one `manage`, because granting
 * authority and removing it carry opposite risks. `edit` remains alongside `update` where a
 * kept admin screen still sends the Fastkart-era `.edit` string from a table row action;
 * `update` is what the API's own routes use. `credit` and `debit` cover the points controls,
 * `action` covers the payout approve/reject chrome, and `restore` undoes a soft delete — kept
 * apart from `destroy` and `update` so bringing a departed customer back is its own grant
 * (`DEC-CUSTOMER-SOFT-DELETE-OPS`). `customers`, `orders`, `revenue`, `reviews`, `stock` and
 * `top_products` belong to the `dashboard` resource alone: each names one widget on the admin
 * home page, so a super admin can grant that widget by itself (`DEC-ADMIN-HOME-WIDGETS`).
 */
export const PermissionAction = z.enum([
	'action',
	'address',
	'adjust',
	'approve',
	'assign',
	'cancel',
	'check',
	'cost',
	'count',
	'create',
	'credit',
	'customers',
	'debit',
	'destroy',
	'draft_home',
	'edit',
	'export',
	'generate',
	'go_live',
	'go_live_home',
	'hold',
	'index',
	'invoice',
	'lock',
	'manage',
	'open',
	'opening',
	'orders',
	'payment',
	'post',
	'price',
	'promo',
	'publish',
	'restore',
	'return',
	'revenue',
	'reviews',
	'revoke',
	'send',
	'settings',
	'settle',
	'share',
	'ship',
	'stock',
	'top_products',
	'update',
	'use',
	'void',
]);
export type PermissionAction = z.infer<typeof PermissionAction>;

/**
 * A granted permission list.
 *
 * Duplicates are not an error worth rejecting a request over, but they are meaningless, so
 * the list is normalized rather than merely validated: a grant of the same code twice is
 * stored once. Sorting makes two equivalent grants byte-identical, which is what lets an
 * audit diff show a real change instead of a reordering.
 */
export const PermissionGrant = z
	.array(PermissionCode)
	.transform((codes) => [...new Set(codes)].sort((a, b) => a.localeCompare(b)));
export type PermissionGrant = z.infer<typeof PermissionGrant>;

/** Splits a code into its parts. Total, because the union guarantees the shape. */
export function parsePermission(code: PermissionCode): { resource: PermissionResource; action: PermissionAction } {
	const separator = code.indexOf('.');
	return {
		resource: code.slice(0, separator) as PermissionResource,
		action: code.slice(separator + 1) as PermissionAction,
	};
}

/** One registry entry, as the grant UI needs to render it. */
export const PermissionDescriptor = z.object({
	code: PermissionCode,
	resource: PermissionResource,
	action: PermissionAction,
	/**
	 * True when no admin navigation entry gates on this code yet.
	 *
	 * Published so a grant screen can show it apart rather than presenting a permission that
	 * unlocks nothing an operator can currently click. Hiding it instead would be worse: the
	 * code IS grantable, and a screen that cannot show what was granted is a screen that
	 * disagrees with the server.
	 */
	serverOnly: z.boolean(),
});
export type PermissionDescriptor = z.infer<typeof PermissionDescriptor>;

export const PermissionListResponse = z.object({ items: z.array(PermissionDescriptor) });
export type PermissionListResponse = z.infer<typeof PermissionListResponse>;

/** The whole registry, described. Order follows `PERMISSION_CODES`, which is stable. */
export function describePermissions(): PermissionDescriptor[] {
	return PERMISSION_CODES.map((code) => ({
		code,
		...parsePermission(code),
		serverOnly: code in SERVER_ONLY_PERMISSION_CODES,
	}));
}
