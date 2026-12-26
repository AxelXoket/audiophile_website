# Accounts and Personal Collections

The [account API contract](../../contracts/accounts-api.yaml) defines account operations. Guests can use the public catalog. A first Google sign-in creates a free account. Signing in again with the same Google identity restores the same private collection. The service does not store the Google email address, profile photo, or access token. The validated provider and subject hash count as personal data.

| Operation | Guest | Free | Premium |
| --- | --- | --- | --- |
| Public catalog and temporary comparisons | Available | Available | Available |
| Add, list, and remove items in a personal collection | 401 | Available | Available |
| Export private data or remove one history item | 401 | Fresh sign-in | Fresh sign-in |
| Chat and research jobs, reports and status events | 401 | 403 | [Requires a processing policy](../intelligence/README.md) |
| Watches and in-app notifications | 401 | 403 | [Available](#watches-and-notifications) |

The service checks membership on each private operation and before each status event. The web client confirms the route and spending ceiling shown in the research library before submitting either type of request. The server checks both under the reservation lock. A change returns 409 without creating a job. Repeating a previously accepted request with its original key and body still returns its receipt, subject to retention. New clients send `confirmation` with `route` and `ceilingMicros`. An explicit provider must match the route. The highest exact ceiling supported by the browser is 9,007,199,254,740,991 millionths of a US dollar. If processing is disabled, unconfirmed default submissions return 503. A retired [research provider](../intelligence/README.md#provider-selection) returns 409 for a new explicit selection. Saved headphones stay in the collection after Premium expires. Deleting the account also removes research jobs and events. A separate cost record retains the job identifier and amounts for reconciliation without the account ID or question.

## Database Startup

Apply the [migrations](../../worker/README.md) through 045 before starting the service. The startup check requires the research provider column. Use one explicit database, login and host in `ACCOUNT_DATABASE`. Require `SSL Mode=VerifyFull` except on numeric loopback (`127.0.0.1` or `::1`). Invalid connection settings return exit code 2. The service sets the search path to `pg_catalog`.

Before listening, the service uses its application pool to check a writable session, direct inherited access to `catalog_account`, row security, required functions and collection permissions. It rejects elevated role flags, other role memberships, delegation and unexpected access to application data. A failed check or database timeout returns exit code 1. The startup check has an eight-second cancellation budget. It does not monitor later permission changes. Request handlers still check access on each operation.

Use a dedicated login without creation rights in any schema, including unrelated schemas. Do not grant permission to delegate access. Keep the collection policy from migration 001 intact. Startup checks the PostgreSQL 18 rendering of its read and write predicates. Recheck this contract before a database major upgrade or a policy change.

## Active Sessions

Apply [025](../../database/025_sessions.sql) before starting this version. Call `GET /api/v1/sessions?page=1` from any signed-in account. Each private page lists up to 25 active sessions, newest first. Continue while `hasMore` is true. Opening or closing a session can change later pages. Older records can have a null sign-in time and appear last. Dates outside UTC years 0001 to 9999 stop the response with 503.

The current browser is marked in the list. The optional [mobile preference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-CH-UA-Mobile) comes from the browser that completed sign-in. Missing or invalid values appear as null. This setting cannot identify a device or grant access. The list stores no raw browser headers or IP addresses.

Coordinate [025](../../database/025_sessions.sql) with the account service update. Drain old instances first. The migration restricts the older sign-in and factor functions to the new database entry points. A Google sign-in already in progress on the older service must restart. New password checks and Google redirects carry a server-issued sequence number. Signing out everywhere cancels earlier attempts for that account, even if they are still waiting for the account lock.

Coordinate [068](../../database/068_password_reset.sql) the same way. It replaces `accounts.reserve_registration` with a wider signature and adds a form of `accounts.start_session` that carries the password a sign-in checked. The older form stays for sign-ins without a password and refuses a member who has one. It also lets each browser keep a pending registration of its own for one address. Stop the older instances before applying it: an older instance can neither register nor sign in with a password after it, and this version does not start before it. The older version does not start after it either, so the only way back is a further migration. A registration that is pending at that moment keeps its code.

To sign out everywhere, send `DELETE /api/v1/sessions` with the CSRF token within five minutes of signing in. Success clears the current cookie and invalidates all server sessions, including remembered ones, and pending sign-in challenges for that account. The collection, subscription and authenticator remain intact. A new sign-in still works. Use `POST /api/v1/logout` to end only the current session.

## Chat History

Apply [024](../../database/024_chat_history.sql). Use `GET /api/v1/preferences/chat-history` to read the setting on any signed-in account. To save future assistant requests, send `PUT` to the same path with the CSRF token and `{"save":true}`. Use `{"save":false}` for temporary messages. This is the default. Changing the setting or the subscription leaves previous requests and separate research reports untouched.

Temporary requests remain available for 24 hours after submission, subject to normal access checks. Expired items are excluded from reads and exports. Each worker poll removes up to 32 expired requests that are available for cleanup. If the worker stops, physical cleanup waits for it to resume. [Removing a history item](#remove-a-history-item) describes which payment records remain.

## Remove a History Item

Apply [023](../../database/023_history.sql). Use the request ID from the [private export](#private-account-export) or the job response. Send `DELETE /api/v1/history/{id}` with the session cookie and CSRF token within five minutes of signing in. The account can be free and research processing can be disabled. A successful request returns 204. A missing, previously removed or unrelated item returns 404.

This removes one structured request, its events and report. It also stops unfinished work. A separate refresh keeps its own copy. A response already read by a client cannot be recalled. To stop work while keeping its history, use `DELETE /api/v1/research/{id}` instead.

Removing a request releases an unsent reservation. A possible charge stays open for reconciliation. The original request date in UTC determines the quota period. Each [research worker](../intelligence/README.md) poll clears up to 100 unlocked charge links from earlier months. An account-specific key hash prevents a new charge on replay until account deletion. Use a new key for an intentional new request.

## Product Comments

Migrations [042](../../database/042_discussion.sql) and [064](../../database/064_removed_comments.sql) provide threads on published variants. Anyone can read text, reply counts and like counts. Public responses omit names, votes by the current viewer and account identifiers even if a session cookie accompanies the request. The text itself is public. Members choose a separate display name with their first comment. A signed-in reader sees these names through the member route. Neither plan requires a purchase to post, reply or like.

Follow the parent ID for direct replies. Read up to 25 entries at once, newest first. A like is unique per account and comment. Repeating the same PUT or DELETE is safe. Only the author may delete a comment. Deleting a comment removes its text, author, likes and reports. If visible replies remain, an empty place keeps them where they were, and `text` is null in the answer. The place goes with its last visible reply. The same rule covers a moderator who hides a comment with replies and the deletion of an account. An account also loses its name and votes. A session that expires while waiting for a lock cannot finish the write.

Members can report comments. The moderation role reads reported posts and resolves a report without access to account credentials. Duplicate posts to the same thread within one minute are rejected. See [discussion checks](../../tests/postgres/DiscussionTests.cs).

## Offer identity

A budget or watch without a condition filter can match a used item. The lowest eligible delivered total carries its own seller, condition and URL. The alternative keeps its own fields. Historical reports may lack this information. Treat those conditions as unknown. The inbox checks the winning listing again before delivery. A different listing cannot inherit a read receipt. Stock notices still require a transition from unavailable to available.

[Migration 045](../../database/045_offer_context.sql) also counts each pair of notice receipts once, independent of the number of offers. It preserves the event ID, time and read state for a single eligible legacy listing with the same seller and grant observed by the event time. Old receipts cannot identify explicitly graded listings introduced in 043. A later feed publication also invalidates the old match. An expired, ambiguous or changed match stays hidden until a new transition, a threshold change or watch removal and recreation. See the [alert and recommendation checks](../../tests/postgres/WatchTests.cs).

## Private Account Export

The service checks earlier saved items and listening inputs before creating a page. An invalid record returns 503 without an attachment. It cannot silently disappear from the export. A budget needs a market, delivery country and currency.

Apply [022](../../database/022_export.sql). Sign in again if the current session is five minutes old. Send the session cookie and CSRF header with `POST /api/v1/export`. Start with `{"section":"collection"}`. Each JSON attachment contains up to 25 items. If `next` is a string, send it as `after` with the same section. If a cursor disappears, the service returns 409. Restart that section. Each page reflects current data, so changes during export can affect later pages.

The [contract](../../contracts/accounts-api.yaml) covers six sections for both free and Premium accounts. Use `profile` for the sign-in method, authenticator status and plan, `collection` for saved IDs, `watches` for notification settings, `requests` for structured listening inputs, `comments` for personal posts and `likes` for saved votes. The export excludes credentials, payment references, source data and report content. No raw question is stored. The service streams no data to an external provider and keeps no export file.

Use the lowercase UUID exactly as returned for watches and requests. An invalid cursor returns 422. If access expires while a page is being built, sign in again. A malformed destination, unsupported listening term or invalid field type stops the page with 503. Neither error includes an attachment.

## Payment Records

Sales are closed. Signed-in clients read `GET /api/v1/membership/sales`. Hide purchase controls when `available` is false. No price, currency, market, checkout session or payment connector is configured. This does not affect existing access, cancellation or free collections.

[Migration 037](../../database/037_payments.sql) separates the sales ledger from research costs. Each immutable price version specifies its plan, cadence through that plan, provider, sales market, currency and positive integer amount in minor units. Create a new version to change a price. The sales market is independent of catalog and shipping filters. Only an explicitly listed price can start an internal order. A price listing cannot enable browser checkout.

- Trusted enrollment associates an existing membership reference with opaque customer and subscription IDs. The adapter must map external IDs consistently within its provider namespace.
- `catalog_payments` reserves a server-issued operation for that binding and price. Exact retries return 200, new reservations 201 and conflicting reuse 409. Resolve an uncertain charge by its original operation ID before attempting another payment.
- [PaymentInbox](PaymentInbox.cs) verifies the exact message, delivery ID and time before reading a payment change or subscription snapshot. The two channels need separate keys and database roles. These are internal messages. They do not verify a payment provider's native signature. No public payment handler is registered.
- A capture records money once per transaction. Each refund has its own key. The sum cannot exceed the capture. A refund delivered first needs reconciliation after capture. Refunds alone do not decide access.
- Only `catalog_settlement` can send a verified snapshot through the new reconciliation function. It checks the transaction, currency, amount and cadence before calling migration 021. A mismatch in currency or amount records a discrepancy without granting access or issuing a refund. A newer paid period needs a fresh, unrefunded capture. Final revocation prevents reuse of orders reserved before cancellation. Closing sales does not discard earlier orders.
- A rejected first charge leaves the order pending. A separately signed snapshot can record a price difference and bind its transaction ID to this order. A transaction already assigned to another order cannot create a second record. A matching snapshot alone cannot change access while payment is pending.
- Account deletion detaches the membership reference. The ledger can record a late capture or refund for the original order. Subscription reconciliation returns 404 and cannot restore access. Retained opaque identifiers, amounts, receipts and discrepancies may still be linkable. Approve retention, access and erasure policies before connecting any provider.

The new payment path consumes a second capture only when a confirmed period extends both the paid term and any current access. An unchanged or earlier end leaves the capture available for a corrected snapshot. Migration 021 still accepts an unchanged end for a separate signed membership update.

The ledger checks the five-minute signature window after locking the purchase and again after writes that can wait on a competing transaction. If the signature expires during that wait, the changes roll back. The adapter must authenticate the original event again before signing a new delivery.

Disputes use the payment key and share its delivery IDs. The first accepted notice binds a provider and case ID to one captured transaction. A notice before capture returns 409 and can be retried after capture. The adapter must supply an authoritative case revision. Delivery order and signature time do not determine the outcome. A repeated revision must match the original stage, amount and currency.

The latest revision records a warning, opening, win, loss, withdrawal or reversal. The disputed amount and currency may differ from the capture. A dispute does not post a second refund, change the balance or change Premium access. After account deletion, late notices stay with the detached purchase. Apply the same retention review to case IDs and their revision history before enabling live sales.

[Payment tests](../../tests/postgres/PaymentTests.cs) and [dispute tests](../../tests/postgres/DisputeTests.cs) use synthetic prices and signed messages. No payment data leaves the test process and its local database.

Use the same transaction ID for later confirmation of a failed payment. A different transaction requires a new operation. The adapter must check the original outcome before retrying. The reconciliation record binds one snapshot ID to one normalized decision across accounts. It records both expected and observed minor amounts and currencies. The discrepancy view excludes matching snapshots. It contains no raw payload.

## Membership Status

The status endpoint returns 503 for legacy dates outside UTC years 0001 through 9999. These dates grant no Premium access. Sign-in and free collections remain available. The migration leaves existing records in place. A later confirmed payment can replace an invalid period.

Apply [021](../../database/021_membership.sql) before starting this account service. Use the session cookie with `GET /api/v1/membership`. The [private response](../../contracts/accounts-api.yaml) contains `plan`, `state`, `cadence` and `paidUntil`. Use `plan` for current access. An account awaiting its first payment can be `pending`. An earlier Premium grant can be `active` without a billing schedule. A scheduled cancellation (`ending`) or renewal issue (`past_due`) keeps only the confirmed paid period. Expiry and revocation block Premium operations.

The [test setup](../../tests/postgres/MembershipTests.cs) binds an account to a random reference through a privileged enrollment operation. Only the test host registers the [signed delivery handler](Membership.cs). There is no checkout or live payment connection. Keep the delivery role separate from the account service and cost reconciliation roles.

The handler checks a signature over the event ID, delivery time and exact body before parsing up to 2,048 bytes. The timestamp must be within five minutes, including after any wait for the account lock. A verified payment can grant up to 32 days for a monthly period or 367 days for a yearly period. Both limits use elapsed time in UTC. Only explicit revocation can end existing access early. The database ignores older revisions, remembers accepted event IDs and rejects conflicting reuse. Account deletion removes the reference and receipts. No card data, request body or signature is stored.

## Watches and Notifications

Apply [012](../../database/012_alerts.sql) and run the [notification worker](../../worker/README.md#in-app-notifications) using a separate database role. The account service accepts up to 100 watches per Premium member. Use the session cookie and the CSRF token from `GET /api/v1/me` for writes. Example body for `POST /api/v1/watchlist` follows.

```json
{
  "variantId": "ananda-stealth",
  "destination": { "market": "DE", "shipTo": "FR", "currency": "EUR" },
  "topic": "price",
  "maximum": 515
}
```

The first request returns 201 and an ID. Sending the same product, destination, topic, seller and alternative again returns 200 with that ID. A new maximum replaces the old threshold. A seller filter uses the source identifier. Only `price` accepts a maximum. Only `alternative` accepts a second product ID. For other topics see the [contract](../../contracts/accounts-api.yaml).

- `GET /api/v1/watchlist` lists the current account's watches. `DELETE /api/v1/watchlist/{id}` also removes the notification.
- `GET /api/v1/notifications` shows at most one current notification per watch. `PUT /api/v1/notifications/{id}/read` marks it as read. The ID changes on a new transition.
- A price watch uses the total including shipping and tax. An alternative must cost less for the same destination. Restock needs a confirmed zero followed by available stock. Missing data never counts as a deal.
- Premium expiry blocks delivery. A renewed account resumes a paused watch by saving it again. Account deletion removes the watches. Free collections remain independent of subscription status.
- A missing or replaced model hides the notification immediately. The next worker pass pauses the watch. Review both models before saving it again.

The [integration tests](../../tests/postgres/WatchTests.cs) use synthetic products, local HTTPS and PostgreSQL. No external email, push or payment provider is involved.

## Local Verification

The [root verification commands](../../README.md#verification) run the [account tests](../../tests/postgres/AccountTests.cs) over real HTTPS with a temporary PostgreSQL database. The [local identity fixture](../../tests/postgres/AccountHost.cs) issues one-time codes and signed responses. A Google connection and credentials are unnecessary for these tests.

[Access tests](../../tests/postgres/AccessTests.cs) use local mail and challenge responses. They cover delayed delivery, email verification, password sign-in, session persistence across restarts, concurrent authenticator codes, and recovery. [Password reset tests](../../tests/postgres/PasswordResetTests.cs) cover the reset code, a new registration code, the message limits of an address, and a reset that meets a sign-in or a slow request. No provider account is required.

## Standalone Service

Use a persistent PostgreSQL 18.7 database with the [ordered migrations](../../worker/README.md#processes), including [005](../../database/005_access.sql). Migration 002 stops without deleting data if old test records lack a verified account. Give the login role only `catalog_account` membership. Do not grant admin, BYPASSRLS, or schema modification privileges. The account service sees only the published variant IDs from the catalog.

Keep credentials in a secret store. Configure all instances with the same keys and HTTPS origin.

| Setting | Purpose |
| --- | --- |
| `ACCOUNT_ORIGIN`, `ACCOUNT_DATABASE` | Bare HTTPS origin without a path or query and the account connection string. Use `SSL Mode=VerifyFull` remotely. Configure Kestrel TLS separately. |
| `ACCOUNT_INDEX_KEY` | A stable, random 32-byte key encoded as Base64. Changing it breaks credential lookups and recovery codes. |
| `ACCOUNT_KEYRING`, `ACCOUNT_CERTIFICATE`, `ACCOUNT_CERTIFICATE_PASSWORD` | Existing private, shared, absolute directory outside the checkout and a PFX file with its private key and password. Back up the ring and keys separately. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) web client. Register the origin plus `/auth/google/callback`. When disabled, `GET /auth/google` returns 503 with `application/problem+json`. The unregistered callback returns 404 with an empty body. Neither response sets a cookie. |
| `ACCOUNT_REGISTRATION` | Only the exact value `open` opens new accounts. Without it, or with any other value, `POST /auth/register`, `POST /auth/register/resend` and `POST /auth/verify-email` return 404, Google sign-in is off because its first sign-in opens an account, `GET /auth/session` reports `registration` and `google` as false, and every page request carries `X-Document-Registration: closed` to the renderer. Sign-in with a password, password reset and existing sessions stay. |
| `RESEND_API_KEY`, `ACCOUNT_SENDER` | [Resend](https://resend.com/docs/api-reference/emails/send-email) key and verified sender for registration and password reset messages. Missing settings return 503. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | [Managed Turnstile](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) site and server keys. Required challenges fail closed without them. A service with neither key asks for no challenge on its own computer: a request from a loopback address that shows no proxy, trusted edge or risk network is held by the counts of sign-in alone. Messages still need the challenge. |
| `ACCOUNT_EDGE`, `RISK_NETWORKS` | Optional exact proxy IP and comma-separated risk CIDRs. The trusted proxy must overwrite `X-Client-IP` and `X-Network-Risk`. Only `clear` lowers the edge risk. |
| `WEB_COUNTRY_HEADER` | Optional. Only the exact value `X-Client-Country` enables country selection for `GET /`. Requires the existing `ACCOUNT_EDGE`. |
| `WEB_INDEXING` | Optional. Only the exact value `open` lets search engines keep the home page, the catalog without a filter and a product that exists. Every other page keeps `X-Robots-Tag: noindex`. There is no `robots.txt`: a crawler that may not read a page does not see its header. |

On the trusted edge, discard incoming `X-Client-Country`, `X-Client-IP` and `X-Network-Risk` before setting them from trusted data. Set one client IP and one two-letter country code from existing edge metadata or a local database. Omit the country on lookup failure. Do not forward the visitor IP to a lookup service. Keep the renderer on private loopback and bypass shared caches for HTML. Preserve the socket peer at the gateway. Do not enable this setting until header replacement has been verified on the actual ingress.

The gateway returns the root document at the same URL. Only a matching peer, one valid client address and a single TR code select Turkish. Missing, duplicated or invalid data, a rewritten peer with `X-Original-For`, and other countries select English. The gateway sends only the resulting language hint to the renderer alongside the nonce. Language is evaluated on each new root request. Explicit language paths take precedence. Existing documents keep their original language. Market, shipping country, currency and account settings stay independent.

Run the commands below from the repository root. Route public catalog traffic separately. Preserve the external HTTPS origin and Host. Keep credentials, cookies, callback queries, verification tokens, authenticator secrets, and recovery codes out of logs.

```powershell
dotnet restore services/accounts/Accounts.csproj --locked-mode
dotnet build services/accounts/Accounts.csproj --no-restore
dotnet services/accounts/bin/Debug/net10.0/Accounts.dll
```

### One account for a closed service

[FirstAccount](FirstAccount.cs) opens an account without the registration form. It needs `ACCOUNT_DATABASE` and the `ACCOUNT_INDEX_KEY` of the service, and the login role of the service is enough. The password is the first line of standard input, in UTF-8, so it reaches no argument list and no log. It follows the rules of a registration.

```powershell
cmd /c "dotnet services/accounts/bin/Debug/net10.0/Accounts.dll account <username> <email> < password.txt"
```

Save the file as UTF-8. A pipe from Windows PowerShell replaces letters outside ASCII, so the command above gives the file itself.

The command prints `Account opened: <id>` and exits with 0. A second run with the same name and address prints `The account exists already: <id>`, changes nothing and exits with 0. A name or an address of another account exits with 1, and a refused name, address, password or setting exits with 2. Delete the password file afterwards.

The command gives no paid plan. Membership changes arrive through signed payment messages, and enrollment belongs to the role that owns the database. That role gives the account a paid year with one statement:

```sql
SELECT membership.apply_event(gen_random_uuid(), sha256('first account'), membership.enroll('<id>'), 1, 'paid', 'yearly',
    date_trunc('second', now()) + interval '365 days', date_trunc('second', now()));
```

It answers 204. A later statement for the same account needs a higher fourth value.

## Request Flow

1. Call `GET /auth/session`. Keep cookies and send `csrfToken` as `X-CSRF-Token` on JSON writes. Refresh it after sign-in.
2. Send `username`, `email`, `password`, `confirmation` and `adult: true` to `POST /auth/register`. The last one states an age of 18 or more. Without it the answer is 422. The statement is not stored. Use 3 to 32 ASCII username characters and a password of 15 to 256 Unicode code points. A repeated single character is invalid. The confirmation must match exactly, including spaces. Keep the entire JSON body within 16,384 bytes. Optional `language` (`tr` or `en`, default `en`) sets the language of the message. A generic 202 acknowledges the request and binds the pending registration to this browser for thirty minutes. Enter the eight-digit code with `POST /auth/verify-email` within ten minutes. Five incorrect attempts exhaust a code. `POST /auth/register/resend`, without a body, mails a new code. It replaces the old one, starts the attempts again and does not extend the thirty minutes. A registration whose message failed stays pending, so a new code can still reach it. Each browser has a pending registration of its own, so a second request for an address does not replace the first. The first one to confirm gets the account, and the other pending registrations of that address end with it. A name or an address that already has an account gets a pending registration as well. No message leaves for it and no code confirms it, so a wrong code is answered and counted like any other. A form sent again within its minute brings no message and keeps its code, but the registration takes its password. When two forms of one browser arrive together, the password of the one that is processed last stays. Successful verification creates a free account.
3. Use `POST /auth/login` with `identifier` (username or email), `password`, and optional `remember`. An identifier without an account answers 401 with `account_not_found`, and a wrong password 401 with `password_wrong`. Alternatively, open `GET /auth/google`. For Google with persistence or CAPTCHA, submit a form to `POST /auth/google` with `__RequestVerificationToken`, optional `remember=true`, and `captcha`. On the [web gateway](../web/README.md), include `web=true` for a return to the application. When Google and human verification are configured, `GET /auth/session` also supplies the public `challengeSiteKey`. A web form that requires verification returns to `/account?verify=google`. For registration only, send `web=true`, `adult=true` and `registerLanguage=tr` or `en` in the form. A verification challenge keeps that registration path. The protected callback returns to the matching login page without issuing a session cookie. The existing database role creates the identity and removes the temporary session in one transaction. A pending factor for an existing identity rolls back. Sign in separately with Google to complete any required second factor. Google and local credentials create separate identities. They never merge automatically.
4. On 403 with `captcha_required`, render the widget with the returned `siteKey` and `action`. Submit its token as `captcha` on the same operation. The server checks success, origin host, action, age, and reuse. Low-risk traffic proceeds automatically. A 429 requires waiting.
5. Local success returns 204. Google success redirects to `GET /api/v1/me` for membership and a write token. Either flow can instead return 202 with `next: authenticator`. Submit a code to `POST /auth/factor` within five minutes and five attempts. Handle this response on the API callback too. The web callback redirects to `/account?factor=required` for a pending factor or `/account#signed-in` after sign-in. The fragment carries no credentials. Confirm the session with `GET /api/v1/me` before notifying other pages.

For a forgotten password, send `email`, `language` and optional `captcha` to `POST /auth/password/forgot`. Every well-formed address gets the same 202 and the same cookie. Only an address that signs in with a password is mailed a code. A Google account keeps no address, so it gets no message and signs in with Google. The code has eight characters from `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`. It is bound to the browser that asked and is good for ten minutes and five attempts. Send it with `password` and `confirmation` to `POST /auth/password/reset`. Letter case and white space in the code are ignored. A wrong code is refused before the new password is hashed, and one code pays for ten hashes. After that the answer is 429 and a new code is needed. A 422 leaves the code usable, and only the right code learns that a password repeats the username or the address. Success returns 204 and issues no session. In one transaction it replaces the password, closes every session and pending second step of the member, removes the member's other reset codes and refuses every sign-in that started earlier. That includes a sign-in that had already read the old password. Two-step sign-in and its recovery codes stay unchanged.

On a successful `GET /api/v1/me`, keep the `X-Session-Scope` response header in memory. Send it on subsequent private requests, including the event stream. A different session cookie or duplicate tag returns 401. The service always returns the tag on a successful session read. The web panel requires it before loading private sections. Older API clients can omit it on requests. It cannot replace a cookie or CSRF token.

Password sign-in counts attempts in separate ten-minute windows for the network and the submitted username or email address. A challenge is required after five network attempts or three attempts with the same identifier. Above 60 network attempts the service returns 429 even with a challenge token. An identifier gets 20 password checks in its window and then 429 as well. A request that is refused for a missing challenge spends none of them, so requests that solve nothing cannot keep a member out. Somebody who solves the challenges still can, for the rest of the window. That answer carries `Retry-After: 600`, the whole window, for either limit and for any identifier. The answers of a sign-in say whether a username or an address has an account. The limits slow down whoever asks for many of them and do not stop it. A busy password check answers 429 with `Retry-After: 1`. Registration and both Google starts name the same waits. Network risk can require a challenge earlier. These limits include successful requests. Email and username windows are separate even when both refer to the same account.

One address is mailed at most once in 60 seconds. An address gets four registration messages in a ten-minute window, new codes included, and four password reset messages of their own. A registered address gets no registration message and any other address no reset message, so only an address that is confirmed inside the window can get messages of both kinds, and a registration cannot use up the resets of an address. Within the 60 seconds the browser that asked gets 429 with the remaining seconds in `Retry-After`. Any other browser gets the usual 202 and no message leaves. Every registration form and every reset request is counted for its address, and the third one in a window needs a challenge, as does the third one of its kind from a network. A request that is refused for a missing challenge spends none of the four messages. A new code needs no challenge and spends one of the four registration messages of its address. Requests without a challenge spend three of the four at most. The fourth is kept for a request that solved a challenge, so a user gets the first code and two new ones, and then sends the form again with a challenge or waits out the window. A request that arrives inside the minute of its address brings no message and still spends one of the four.

## Authenticator and Collection

Call `POST /api/v1/authenticator/setup` and import the returned URI locally or render a QR code on the device. Setup issues a five-minute `enrollment` token bound to the current session. At `POST /api/v1/authenticator/confirm`, submit that token and a six-digit code before the token expires and within five minutes of sign-in. Starting setup does not refresh the sign-in window. Only successful confirmation closes other sessions for this account. A wrong code, an expired token and a token from another session return 422, and the session stays open. A session has five tries in ten minutes, across setup tokens. The sixth returns 429 without a wait, because only a new sign-in starts a new count. The access log records a wrong code and a malformed value alike as `invalid`. Apply [067](../../database/067_factor_state.sql), then read `GET /api/v1/authenticator` for `enabled`, the only fact about the factor that leaves the service.

Use a standard TOTP app with SHA-1 and a 30-second period. The server allows one time step of drift and rejects reuse. Keep the eight single-use recovery codes offline. There is no authenticator replacement flow, and a password reset leaves two-step sign-in as it is.

- `PUT /api/v1/collection/{id}` saves a published variant once. `GET /api/v1/collection` lists the saved variants. A delisted variant returns `available: false` and can still be removed with `DELETE /api/v1/collection/{id}`.
- `POST /api/v1/logout` ends the current session. `DELETE /api/v1/me` permanently deletes the account, all sessions, and the personal collection.

## Access Events

The optional .NET event source `Catalog-Access` checks for listeners when a request enters the application.
If none are active then, the request produces no access event, even with HTTP metrics enabled.
For an eligible request, listeners active at completion can receive event 1 (`Access`).
This decision applies to the source as a whole. A replacement listener can receive the final event.
Its payload has three fields, an integer `status`, a fixed `operation` name and a fixed `outcome`.
Runtime trace metadata such as time, process and activity identifiers is separate.
A listener failure can produce a runtime diagnostic (event 0) containing exception text.
Any future export must allow only event 1 from this source and its three approved fields.
Discard diagnostics and runtime metadata before export.
There is no application log file, trace collection service or remote export here.
Review the listener, access controls, trace metadata and retention before collecting events.

A Google redirect starts the flow. Registration acceptance, a new code, a reset request, a changed password,
email verification and a pending second factor are separate outcomes. A sign-in event requires the application to finish issuing the session cookie
and return the expected success status. This cannot confirm that the browser received or kept the cookie.
An interrupted response keeps the interruption outcome, even after headers started.
Status zero means the application ended without a usable response code.

The same source reports denied requests, rate limits, selected input errors, server failures,
authenticator confirmation, sign-out and account removal. Denials do not identify the underlying reason.
Routine reads, unknown URLs returning 404 and requests rejected before the application pipeline
are outside this event stream. It does not provide a durable account audit trail.

## Deployment Limits

Sessions expire after eight hours by default. Selecting `remember` persists a protected session for up to 30 days with no sliding extension. The cookie contains no password. PostgreSQL holds keyed username and email digests, salted password hashes, encrypted TOTP secrets, recovery code digests, and keyed digests of pending codes. The address of a pending registration is sealed in its cookie and kept nowhere on the server.

Registration and password reset messages share a bounded in-memory queue with 64 slots and four concurrent deliveries. A process restart can lose pending requests. Jobs older than 30 seconds are discarded. Watch `registration.delivery_failures` and allow a minute before retrying. The provider receives the email address and code. Challenge verification sends the response token to Cloudflare. Direct public connections without a risk list require a challenge. VPN, tunnel, and proxy coverage depends on the configured networks and trusted edge signals.

The four reset messages of an address protect its inbox, and the same limit lets someone else spend them: two requests pass unchallenged and two more pass with a solved challenge, after which the address waits out its window. Whoever starts a registration for an address without an account can spend three of its four registration messages with new codes, which need no challenge. The fourth needs a solved challenge, like the fourth reset message. The count of requests without a challenge and the count of messages each start their own ten-minute window. When a solved challenge started the message window earlier, the two can overlap so that all four messages of that window go to requests without a challenge. The minute between two messages is counted from the moment a request is accepted. A message can wait up to 30 seconds in the queue, so two messages can reach the provider less than a minute apart. The minute is written with the clock of the service and cleared with the clock of the database, so it ends early when the database clock runs ahead. The queue has no limit across networks: many networks that each ask without a challenge can fill it, and every request for a message then gets 503 until it drains. The ten-minute window is fixed, so messages near its edge can add up to more than four in ten minutes. A password reset keeps two-step sign-in as it is. An account whose second step was set up by someone else needs support to recover.

A private request is read whole, up to 16,384 bytes, before its session is entered. A body that arrives slowly therefore holds no database lock and cannot keep a sign-out or a password reset waiting.

Before deployment, verify real mail delivery, Google callback, challenge rendering, key backup and restoration, session cleanup, and rate limits across instances. The optional [web client](../web/README.md) uses the same HTTPS origin.
