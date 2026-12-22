# Product boundaries and acceptance

## What the catalog does

A listener can look up an exact headphone, compare evidence, understand current offers and visit the original source. The product is an independent reference. The shop determines the transaction. There is no headphone cart, checkout, order tracking, vendor account or fulfillment service. A paid research entitlement is a separate account function. Live membership sales remain closed.

Turkey has first priority for discovery. A Turkish interface does not force a Turkish merchant, shipping country or currency. Imported listings, classified ads, comparison indexes, manufacturer pages and historical store pages are separate leads. Only a permitted, current offer can appear as a price.

## Who can do what

| Visitor | Free member | Premium member | Restricted operator |
| --- | --- | --- | --- |
| Browse, search, compare and read public comments with author identity hidden | Visitor features plus collection, comment, reply, like and personal controls | Member features plus eligible research, assistant and watch actions | Ingestion, review, publication or limited counters according to the active role |

Server policy decides each action. Never infer authority from a visible button, session cookie alone, a membership label or a provider callback. Author names in discussion are public-facing member names only. Account addresses and credential fields have no place in a public response.

## Acceptance by job

| Listener question | Evidence required | Failure example | Acceptance |
| --- | --- | --- | --- |
| Is this the exact product? | Generation, model code, form, manufacturer code and variant | ATH-CKS30TW and ATH-CKS30TW+ merged | Exact plus query prioritizes the plus model. Keep the two records. |
| Does it fit? | Physical fit and construction source | On-ear forced to over-ear | Preserve the stated fit or leave it unknown |
| What can I compare? | Compatible units and known conditions | Sensitivity in dB/V compared directly with dB/mW | Show reference units. Keep unknown values empty and labeled. |
| Can I trust the photo? | Original bytes, rights, model, credit and distinct angles | Three resize URLs counted as three photos | Count independent authorized views and withdraw stale media |
| What is the current offer? | Market, destination, condition, timestamp and seller | A used item triggers a new-item alert | Match each condition separately and suppress stale or ambiguous stock |
| Where did this come from? | Claim-level citation and licensing record | Forum opinion labeled as measured fact | Keep observations, measurements and opinions separate |
| Can another account see my data? | Member identity on each private request | Delayed save completes after logout | Clear stale responses, cookies and announcements from the old session |

## Engineering review

| Decision | Check |
| --- | --- |
| Which interface receives the request? | [Page routes](../services/web/app/routes.ts), [public API](../contracts/public-api.yaml) and [account API](../contracts/accounts-api.yaml) agree on the effective path, method and errors. The JPEG path is at the origin root. |
| Where does a rule live? | Parse transport once, scope database reads in CatalogRequest, select authorized media in PhotoSelection and apply resource authorization again at delivery. |
| Which data is durable? | A local preview may use a synthetic snapshot. Real keys and constraints live in the [data dictionary](../ddd.md). Keep a PostgreSQL test separate from the in-memory service. |
| How do two interfaces use one result? | Compare the product page and comparison screen for a single variant and source snapshot. Allow different presentation, never a second claim with different units or rights. |
| What if a dependency fails? | A malformed upstream cannot become an empty result. Never charge twice, create phantom stock or serve a previous member's answer. |
| When can a change ship? | Check both interfaces, source credits, account separation, migrations, negative controls and rollback. Record exact versions and independent review before deployment. |

## Visible quality criteria

Evaluate on the named set of models, with extras reported separately. Count listings by unique model and condition, live prices by active permission, technical completeness by supported claims, and photos by distinct approved views per variant. A URL count cannot substitute for any of these measures. Keep source provenance, missing fields and licensing constraints visible. The three-view target is an editorial completion metric, not a reason to block legitimate partial information.

Use [design](../DESIGN.md) for screen states, [architecture](architecture.md) for service responsibilities and [content](content.md) for provenance.
