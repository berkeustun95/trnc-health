// The report-content maps, ONE source for the old Reports tab (screens/AdminScreen.js) and the new one (utils/adminReports.js).
// Imports nothing from screens/. A type added to CONTENT_TABLE needs its entries in the other maps here too.
export const REASON_LABELS  = { offensive: 'Offensive', harassment: 'Harassment', spam: 'Spam', false_info: 'False info', other: 'Other', prohibited_item: 'Prohibited item' }
// 'profile' (20261026) is READ here but never WRITTEN: profiles has no hidden_at, and
// what "hidden" should mean for a person is a decision that has not been made. Its row
// is fetched so the report renders as itself; every write action is suppressed below.
// Without the fetch branch a profile report falls to `missing` and renders "Content no
// longer exists — the author likely deleted their account", which is a lie that an admin
// would act on by dismissing a real report.
// 'message' (20261029) is a NORMAL type here: messages has hidden_at and hidden_reason,
// so Remove/Restore/Ban all work and it must NOT join READ_ONLY_REPORT_TYPES.
//
// ► ADMIN ACCESS TO A MESSAGE IS SCOPED TO THE REPORT, not granted by is_admin(). The RLS
//   policy requires a content_reports row of type 'message' pointing at that exact id — an
//   admin can read the reported message and NOTHING ELSE in anybody's inbox, not the
//   thread around it and not the conversation metadata. Every action below runs off a
//   pending report, so the policy is satisfied; if a report row were deleted mid-action,
//   updateOrAlert's "0 rows changed — most likely an RLS policy" branch is what fires.
export const CONTENT_TABLE  = { review: 'reviews', question: 'questions', answer: 'answers', facility: 'facilities', place: 'places', profile: 'profiles', message: 'messages', vehicle: 'vehicles', listing: 'marketplace_listings' }
// messages.sender_id is ON DELETE SET NULL, so a reported message whose author deleted
// their account has NO author to ban. confirmBan already refuses on a null authorId.
// vehicles.owner_id is NULL for dealer and imported listings: there is no author to ban, and the button is not shown.
export const AUTHOR_COL     = { review: 'customer_id', question: 'customer_id', answer: 'provider_id', facility: 'provider_id', place: 'submitted_by', profile: 'id', message: 'sender_id', vehicle: 'owner_id', listing: 'owner_id' }
// Types whose author column the client may NOT read, so it comes from admin_content_author()
// instead. reviews.customer_id is revoked by 20261033: it is the only person-uuid on a
// truly public table, and once the Student Hub is live get_student_list() turns it into a
// name — attributing an anonymous review of a clinic or a psychiatric hospital to somebody.
// The column is still in AUTHOR_COL above because that is the key the resolved uuid is
// written back under, and confirmBan reads it there.
// vehicles.owner_id is not client-readable at all (20261165); admin_content_author answers for it since 20261181.
export const AUTHOR_VIA_RPC = new Set(['review', 'vehicle'])
export const TEXT_COL       = { review: 'comment', question: 'body', answer: 'body', facility: 'name', place: 'name', profile: 'display_name', message: 'body', vehicle: 'description', listing: 'description' }
// Columns only SOME tables have. messages carries deleted_at — the sender withdrew it —
// and an admin who could not see that would judge a message the participants can no longer
// see, without knowing it. Selecting it unconditionally would 42703 every other type and
// empty the whole queue, which is the trap the profile branch below already documents.
// A Bandabuliya listing (20261183): owner_id is client-readable (admins read every row), so its seller resolves by
// column, not through admin_content_author; hiding goes through admin_set_listing_hidden (setHiddenOrAlert).
export const EXTRA_COLS     = { message: ['deleted_at'], vehicle: ['make', 'model', 'year', 'status'], listing: ['title', 'status', 'deleted_at'] }
// Types whose remedy is not built. Read-only in triage: Dismiss is the only action.
export const READ_ONLY_REPORT_TYPES = ['profile']
