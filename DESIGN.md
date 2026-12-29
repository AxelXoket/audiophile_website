# Catalog screen specification

This page describes the screens of the catalog. [Brand](BRAND.md) defines color, type and voice. [Routes](services/web/app/routes.ts) define the page addresses. The checks below are acceptance criteria, not a claim that every screen has passed them.

## Layout and navigation

Keep four destinations in the header: Home, Catalog, Collection and Deep research. The menu names what a visitor can do, never a plan. A section that is closed or needs Premium still opens: its page says both in one card above the preview and leads to the membership page. That page says as well that the section is closed, so no link promises more than a visitor would get. Language, account and theme sit on the opposite side as tools. Search and filters belong to the page. Comparison belongs to a selection tray. In the tray, the reference button and the removal of each chosen model are targets at least 44 px wide that never overlap. Up to 1180 px the tray is one row that says how many models are chosen beside the compare button. A press on the count opens every name above it, one to a line and never cut. On a wider screen the names stand in the tray, in at most two rows. The tray never covers the end of a page or the control that holds the keyboard. The tray shows each chosen model by its name, never by its catalog code. Keep the wordmark usable without motion.

Mark the open destination with `aria-current="page"`. A page below a destination, such as a product or a price watch, marks its parent with `aria-current="true"`. The mark moves to the chosen item on the press and keeps that position in the next document. Draw the mark as a wave: 13 px high, as wide as the label, with 2 px bars every 5 px. The bars move only while the next document loads. Hover shows a thin line, and press and keyboard focus each keep a separate look. Return the mark when a navigation is cancelled, and keep it when a second press replaces the first. Under forced colors, draw the mark in the system highlight color. Sign-in and registration show only the wordmark, one way back, language and theme. The landing page uses its own search and discovery layout. Do not reuse the product grid as its design.

From 1261 px up, the home lead never passes the right edge of the header, and it ends there whenever its column is narrower than 420 px. The spiral stops growing at 876 px, so the heading keeps its room on a wide screen. The wave beside the Turkish heading narrows before it passes that edge. Every header control keeps its focus outline inside the header. In the two-row header, a destination draws the outline inside its own 44 px box.

| Range | Composition | Acceptance |
| --- | --- | --- |
| Above 1180 px | Four columns, content at 89.6% capped at 1536 px, 78 px header | Align the card baseline and header |
| 961 to 1180 px | Three columns, 70 px header, account shown as an icon | Wrap controls before cutting off labels |
| 921 to 960 px | Three columns, 64 px header above a 48 px navigation row | Keep both rows free of overlap |
| 761 to 920 px | Two columns, the same two header rows | Restrict horizontal scroll to the comparison area |
| 601 to 760 px | The wordmark keeps one line | Let filters collapse and preserve state |
| 600 px and below | Compact two-column cards, the name on two short lines beside the 46 px logo, which takes 38 px up to 360 px, four navigation items spread across one row | Check 320 and 390 px, long titles and zoom |

Read the card in this order. See the object, identify the manufacturer, read the full model, check fit and connection, then choose an action. Show the bookmark in a 44 px target and keep compare distinct. A press on either must not open the product. Give focus the same information as hover.

On a fine pointer, a single rim light sweeps clockwise while the card is hovered. Blend the two tones in one continuous arc. Suppress all card lighting while a dialog is open. On close, follow the current pointer position. Focus alone uses the keyboard outline. A tap does not latch a glow. Keep the highlight still for reduced motion. The empty image, caption and surrounding stage use the same theme surface, including in quick view. Use the actual model sort key in its label.

## Four journeys

| Entrance | Ready and action | Pending or missing | Failure and recovery |
| --- | --- | --- | --- |
| `/tr/catalog` and `/en/catalog` | Search by exact code or words. Filter fit including on-ear. Save or compare. | Keep the query and reserve card space. Show a reset only for a real empty result. | A stale cursor restarts its page. Report a malformed filter response. Keep working results on a temporary filter outage. |
| Product quick view and `/:lang/products/:id` | Show the same variant, full detail and source links. Switch products without losing the list. | Hide old media and facts before the first frame of a changed snapshot. Mark each unknown value explicitly. | Close on Escape and return focus. Hide a revoked image immediately. Offer retry on a transient error. |
| `/:lang/compare` | Compare two to five exact variants. Preserve order and units. | Leave unknown cells marked. Offer removal or an explicit swap at six. | Explain an expired selection and refresh it. Never silently replace a column. |
| `/:lang/login`, account pages and card bookmark | A successful sign-in opens the home page, or the section chosen before it. A guest who pressed save comes back to the same card or product page, and from the window of the home page to the page of that model. Nothing is saved until the button is pressed again. Free members and Premium members can save. Account changes invalidate previous work. | Disable only the pending action. Keep private responses out of shared caches. | On session loss, clear private state. A late save cannot announce success for another session. |

### Product anatomy

1. Show model, generation, color, fit, connector and impedance variant where relevant.
2. Place the linked source credit, license and processing note under the visible photograph. The source page is the reference for the original. Do not promise direct access to an original file. Keep photo changes and captions synchronized.
3. Group driver type, diameter, quantity and topology first. Then show enclosure, impedance and frequency, sensitivity and reference unit, measured response with test context, mass, power, cable and wireless modes. Show battery and noise cancellation only with supporting evidence. Avoid inferring a measurement from marketing material.
4. Put a source by the technical claim or clearly bounded group. Keep published measurements, manufacturer statements and community impressions distinct.
5. Present Turkey first for a Turkish market. Label country, shipping destination, seller, condition, observation time and currency. Show a current offer only within its grant. Keep archives, listings, imports and comparison indexes outside live offers. Open the source on the seller's domain.
6. Keep editorial video and discussion separate from technical data. A visitor sees a comment without the member identity. Members may reply and like subject to moderation.

### Fields and buttons

Draw every text field, list and search box with one frame. It is 48 px high with an 8 px corner, a 1 px edge of at least 3:1 and 16 px of room before the text. On a phone, the sign-in form may use less room between its rows, never a smaller field. Put the label 8 px above the field, or 4 px on that form. A pointer only colors the edge. A press or keyboard focus replaces the edge with one 2 px ring. No state moves the box or its text. A refused field takes the danger color together with its message.

Every button takes its look from one block in `services/web/app/atelier.module.css`. Another rule may set the size, the place and the corner of a button, never its paint. The cover of a photo, and the large model name and the drawings of the guide on the home page, are the only buttons without this look.

| Form | Buttons | At rest | Under a pointer or the keyboard |
|---|---|---|---|
| Filled | Only the one that acts | An iridescent rim around a pale film by day and lit dark glass at night | Fine stars drift over a faint frequency line, and the film keeps its color |
| Plain | Every other button with words | A thin iridescent rim | The same stars and frequency line |
| Raised | A place in the menu of a section, and the way from the window of the home page to the catalog | One flat tone inside a veiled rim, with a soft shadow under it. The current place takes the ice tone, which turns to champagne at its end | The same stars and frequency line |
| Pressed | A chosen or pressed one | One flat ice tone inside the full rim | The same as before the press |
| Small | An icon, or an action inside a line | A thin iridescent rim in a circle or a pill | The rim takes its full strength, without stars |
| Final | One that deletes for good | A danger rim and danger words, with a softer rim inside a line | One soft danger tone, without stars |

Nothing moves at rest, and only the button under the pointer moves. Reduced motion shows the same picture and holds it still. The words keep at least 4.5:1 over the film, and a halo keeps the stars away from the letters. The rim of a filled button keeps 3:1 against the surface behind it. A small button may be drawn smaller than 44 px, never pressed smaller. A final button is never filled, and no other button takes the danger color. A button that is shut for a while shows the time left in full ink.

A notice is a pale ice tone that turns to champagne at its end, with the corner of a button and no line down its side. A refusal keeps that face and takes a danger rim. No color of the interface reads as brown: the danger color never tints a face, and a warm tone stays as light as champagne.

Separate the rows of a list by 8, 12 or 16 px above and below the text.

### Phone

Up to 600 px a page has its own sizes, gaps and places. They stand in the 600 px block of each style module, and a wider screen never reads them.

- Gaps between controls take 4, 8, 12, 16, 24 or 32 px. The content starts 16 px from the edge of the screen, except where a drawing runs to it.
- In the dark theme a faint light edge keeps a dark drawing apart from its ground, on the home page and in every picture of a model.
- A button is 48, 44 or 36 px high. The one that sends a form is 48 px and as wide as its fields. 36 px is for an icon or an action inside a card.
- The main action of the home page, the catalog, the filters, the quick view, a product and the sign-in form shows without a scroll from 320 x 568 up. The longer registration and price watch forms do so from 360 px.
- The buttons of the quick view stand right under the name of the model, with a notice about them below. The page under the window shows no notice of its own until the window closes. The values and the price follow, so a long list never hides a button.
- The filters keep their heading, their close button and their main button in place while the choices between them scroll. Every group shows all its choices, those of one group equally wide, and nothing inside a group scrolls. A narrowed list still offers every brand and fit of the market. A chosen one fills and takes a tick. The keyboard brings a hidden row into sight as a whole.
- The buttons of one row stand side by side at its end. The words beside them wrap first.
- While the collection is read, the rim of the bookmark is an arc that turns. With reduced motion it stands still.
- A row of choices that does not fit takes a second line, so no choice leaves the screen. The stock choice opens the filters.
- A button that deletes for good stands 16 px from the way out. A shut choice keeps ink of at least 4.5:1.
- The menu of a section takes two lines at most and hides nothing.
- Whatever follows a list keeps 16 px from its last line.
- The action above a list takes the link color and a mark, so it never reads as a row.
- No text is smaller than 12 px. A label inside a button never breaks into two lines.
- The words of a button keep 6 px or more from its rim.
- A pointer color never stays behind after a tap.

### Photo and motion policy

Use one consistent aspect box and object scale across the grid and comparison. Fit the full silhouette with a safe margin. Never stretch a product. Target three independent views per exact variant, a clean hero, an alternate angle and a useful detail. A mobile resize, recolor or duplicate crop contributes no new angle. Prefer a verified native 1920 × 1080 source or portrait equivalent. With separate editing permission, a presentation copy may remove background, adjust tone or resize. Preserve color, material, logo geometry and original dimensions. A missing permission leaves the original unchanged. See [media decisions](docs/content.md).

Signal a pending detail read with a crisp thin waveform. Keep the canvas at device scale and isolate soft glow behind the trace. Do not impose a minimum artificial wait. Use the existing easing curve for short changes, normally 220 to 450 ms. Prefer opacity and transform. Stop on close or hidden document. Reduced motion uses a static signal and immediate replacement. Do not animate an expired resource out. Remove it first.

Let the next document fade in over the previous one while the header stays in place. Keep the header visible while the content below it loads. Reduced motion replaces the document at once. A browser without cross-document transitions opens the page normally.

Until the session is known, show the loading signal under an unchanged header, not a member or guest layout. The home page and the header stay neutral until then. A member section gives a guest one invitation to sign in, and its header offers sign-in too. On the privacy, security and history pages the account item marks the place and keeps its label. Open a member section with its own list. Show a load button only when no read brought that list. When one part of the account answer is missing, name that part and offer another read. The request history keeps its Past requests button because the account service refuses an export from a sign-in older than five minutes. Report the session and offer sign-out on the account page only. On the home page, invite a visitor to create an account only after the service confirms that nobody is signed in. An old catalog page link restarts at the first page with a short notice, not an error.

### Interaction review

Run each journey at 320, 390, 768 and 1440 px, in both languages and themes. Test keyboard only, touch cancellation, vertical scroll across a gallery and horizontal swipe. Restore focus after a dialog. Horizontal tabs take Left and Right, vertical tabs take Up and Down. Preserve native Tab order, Home, End, wrap and selection after resize. Verify back navigation, offline retry, one surviving selected product after rights change and two tabs switching accounts. On image failure show an unavailable status and remove the old caption. Keep independent technical sources accessible. The client must not make a third-party player request until activation.

## Definition of a screen change

Record the entry route, example variant, field source, normal view, empty state, permission loss, retry, keyboard path, reduced motion and responsive capture. Verify the same journey through the production web gateway with a local synthetic account where needed. A visual mock is insufficient for delivery rights or session behavior.
