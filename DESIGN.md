# Catalog screen specification

This is the implementation brief for the catalog. [Brand](BRAND.md) defines color, type and voice. [Reference decisions](docs/design/references.md) assign a specific purpose to each example. [Routes](services/web/app/routes.ts) define the page addresses. These checks are acceptance criteria, not a claim that every screen has passed them.

## Layout and navigation

Keep one primary navigation destination, Catalog. Search, filters, saved items and account access are tools. Comparison belongs to a selection tray. Keep the wordmark usable without motion. The landing page uses its own search and discovery layout. Do not reuse the product grid as its design.

| Range | Composition | Acceptance |
| --- | --- | --- |
| Above 1180 px | Four columns, content at 89.6% capped at 1536 px | Align the card baseline and header |
| 921 to 1180 px | Three columns, 70 px header | Wrap controls before cutting off labels |
| 761 to 920 px | Two columns, 70 px header | Restrict horizontal scroll to the comparison area |
| 760 px and below | Compact 64 px header | Let filters collapse and preserve state |
| 600 px and below | Compact two-column cards | Check 320 and 390 px, long titles and zoom |

Read the card in this order. See the object, identify the manufacturer, read the full model, check fit and connection, then choose an action. Show the bookmark in a 44 px target and keep compare distinct. A press on either must not open the product. Give focus the same information as hover.

On a fine pointer, a single rim light sweeps clockwise while the card is hovered. Blend the two tones in one continuous arc. Suppress all card lighting while a dialog is open. On close, follow the current pointer position. Focus alone uses the keyboard outline. A tap does not latch a glow. Keep the highlight still for reduced motion. The empty image, caption and surrounding stage use the same theme surface, including in quick view. Use the actual model sort key in its label.

## Four journeys

| Entrance | Ready and action | Pending or missing | Failure and recovery |
| --- | --- | --- | --- |
| `/tr/catalog` and `/en/catalog` | Search by exact code or words. Filter fit including on-ear. Save or compare. | Keep the query and reserve card space. Show a reset only for a real empty result. | A stale cursor restarts its page. Report a malformed filter response. Keep working results on a temporary filter outage. |
| Product quick view and `/:lang/products/:id` | Show the same variant, full detail and source links. Switch products without losing the list. | Hide old media and facts before the first frame of a changed snapshot. Mark each unknown value explicitly. | Close on Escape and return focus. Hide a revoked image immediately. Offer retry on a transient error. |
| `/:lang/compare` | Compare two to five exact variants. Preserve order and units. | Leave unknown cells marked. Offer removal or an explicit swap at six. | Explain an expired selection and refresh it. Never silently replace a column. |
| `/account` and card bookmark | Free members and Premium members can save. Account changes invalidate previous work. | Disable only the pending action. Keep private responses out of shared caches. | On session loss, clear private state. A late save cannot announce success for another session. |

### Product anatomy

1. Show model, generation, color, fit, connector and impedance variant where relevant.
2. Place the linked source credit, license and processing note under the visible photograph. The source page is the reference for the original. Do not promise direct access to an original file. Keep photo changes and captions synchronized.
3. Group driver type, diameter, quantity and topology first. Then show enclosure, impedance and frequency, sensitivity and reference unit, measured response with test context, mass, power, cable and wireless modes. Show battery and noise cancellation only with supporting evidence. Avoid inferring a measurement from marketing material.
4. Put a source by the technical claim or clearly bounded group. Keep published measurements, manufacturer statements and community impressions distinct.
5. Present Turkey first for a Turkish market. Label country, shipping destination, seller, condition, observation time and currency. Show a current offer only within its grant. Keep archives, listings, imports and comparison indexes outside live offers. Open the source on the seller's domain.
6. Keep editorial video and discussion separate from technical data. A visitor sees a comment without the member identity. Members may reply and like subject to moderation.

### Photo and motion policy

Use one consistent aspect box and object scale across the grid and comparison. Fit the full silhouette with a safe margin. Never stretch a product. Target three independent views per exact variant, a clean hero, an alternate angle and a useful detail. A mobile resize, recolor or duplicate crop contributes no new angle. Prefer a verified native 1920 × 1080 source or portrait equivalent. With separate editing permission, a presentation copy may remove background, adjust tone or resize. Preserve color, material, logo geometry and original dimensions. A missing permission leaves the original unchanged. See [media decisions](docs/content.md).

Signal a pending detail read with a crisp thin waveform. Keep the canvas at device scale and isolate soft glow behind the trace. Do not impose a minimum artificial wait. Use the existing easing curve for short changes, normally 220 to 450 ms. Prefer opacity and transform. Stop on close or hidden document. Reduced motion uses a static signal and immediate replacement. Do not animate an expired resource out. Remove it first.

### Interaction review

Run each journey at 320, 390, 768 and 1440 px, in both languages and themes. Test keyboard only, touch cancellation, vertical scroll across a gallery and horizontal swipe. Restore focus after a dialog. Horizontal tabs take Left and Right, vertical tabs take Up and Down. Preserve native Tab order, Home, End, wrap and selection after resize. Verify back navigation, offline retry, one surviving selected product after rights change and two tabs switching accounts. On image failure show an unavailable status and remove the old caption. Keep independent technical sources accessible. The client must not make a third-party player request until activation.

## Definition of a screen change

Record the entry route, example variant, field source, normal view, empty state, permission loss, retry, keyboard path, reduced motion and responsive capture. Verify the same journey through the production web gateway with a local synthetic account where needed. A visual mock is insufficient for delivery rights or session behavior.
