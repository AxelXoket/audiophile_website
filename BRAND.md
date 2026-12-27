# The Audiophile Catalog | Brand

## 1. Name and promise

The Audiophile Catalog is an independent guide to headphones. A listener should be able to identify the exact model, compare the evidence and trace a claim to its source. A source may sell headphones. This catalog does not take orders, process headphone purchases or represent a retailer.

Use the English name unchanged in both languages. Use “Katalog” in Turkish navigation and “Catalog” in English. A paid research feature is separate from editorial coverage. Never turn its availability into an endorsement.

## 2. Color roles and contrast

The [catalog stylesheet](services/web/app/atelier.module.css) scopes tokens to the site so embedded account screens keep their own styles. The second value in each cell is the contrast against that theme's paper.

| Role | Token | Day | Night | Use |
| --- | --- | --- | --- | --- |
| Paper | `--base` | #fbfbfa | #0e0e10 | Page |
| Ink | `--ink` | #191a1c · 16.82:1 | #fafafa · 18.48:1 | Model and specifications |
| Action | `--signal` | #3d616e · 6.47:1 | #c6e2ec · 14.23:1 | Links, selected items and sources |
| Accent | `--wave-hi` | #4d93a9 · 3.35:1 | #c8eef9 · 15.66:1 | Signal highlight |
| Danger | `--danger` | #a82340 · 6.81:1 | #ff9fb2 · 9.97:1 | Refused field or destructive action, always with text |
| Secondary | `--sub` | #606164 · 5.98:1 | #b8b8bf · 9.78:1 | Units and credits |
| Focus | `--focus` | #2e7288 · 5.23:1 | #a6dcee · 12.94:1 | Keyboard outline |

By day, a filled button carries dark words, #15262d, on a pale film of ice, pearl and champagne. At night, it carries ice words, #eaf7fc, on dark glass lit with ice from below, because a bright surface glares there. Cards use `--ground` (#fff or #19191c). Keep reflections outside text. Do not rely on color for selection or stock. Check the actual surface for each new pairing. The figures above cover flat colors only. Use [WCAG contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and at least 4.5:1 for ordinary text. Recheck overlays separately.

## 3. Type

Load the local variable fonts. Use Space Grotesk for the name and model hierarchy and IBM Plex Sans for reading. Preserve Turkish case, punctuation in model codes and the difference between Ω, dB/mW and dB/V.

| Level | Desktop scale | Rule |
| --- | --- | --- |
| Wordmark | 18 to 25 px, weight 550 | Keep the name legible |
| Display | 54 to 82 px, weight 440 | One page heading |
| Detail heading | 28 to 36 px | Wrap long names |
| Model | 20 to 28 px, weight 515 | Keep suffix and generation |
| Reading | 14 px, line height 1.55 | Allow zoom and text reflow. A long description takes 1.7 |
| Field | 16 px, weight 400 | Even digits for prices, weights and codes |

Use local fallbacks while loading. Check İ, ı, Ş, Ğ, Ü, 32 Ω and ATH-CKS30TW+ in the same card.

## 4. Shape, space and light

Use an 8 px corner for product surfaces, fields and buttons. Work in 4, 8, 12, 16, 24 and 32 px intervals. Keep the product plane consistent between cards. Light belongs at the edge, with a quiet neutral center. Use `--shade` (#0f232b12 or #0003) for separation. Avoid a new shadow on every text group. Align the name, key fact and action across a row even if a photo is missing.

## 5. Voice

State what was observed, its scope and what the listener can do next. Keep interface instructions to twelve words or fewer. Use a visible credit directly beneath the item.

| We say | We never say | Reason |
| --- | --- | --- |
| View at the store | Buy from us | The store handles the order |
| Stock unconfirmed | In stock | A listing alone proves no stock |
| Source did not specify impedance | 0 Ω | Missing and measured zero differ |
| Edited image · View source | Native Full HD | Processing cannot add original detail |
| Choose a model to replace | Selection failed | A sixth selection needs a decision |
| No matching models · Clear filters | Nothing here | Preserve the query and offer a way out |

## 6. Logo and wordmark

Use the text **The Audiophile Catalog** with an accessible home link. Reserve the width before fonts load. No manufacturer logo or claim of affiliation belongs in the mark.

The mark beside the name is a listener with headphones inside a ring of bars, like a spectrum around the head. I model and render it myself. The face stays in shadow and shows no real person. Ice and champagne light the metal, and the dark theme has a picture of its own.

- The listener nods to two beats and the bars swell with them, without end. Reduced motion shows one still picture.
- On the site the ring has fewer and heavier bars than on the picture of a shared link. Never draw the mark under 38 px.
- A browser tab shows the head without the ring on a tile from ice to champagne. A shared link shows the mark beside the name.

Continue with the [screen specification](DESIGN.md).
