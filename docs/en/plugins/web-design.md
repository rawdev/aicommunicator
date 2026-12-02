# Web design: a concept screen that starts from a template and carries the design intent forward

> English translation of [the Korean original](../../ko/plugins/web-design.md). The Korean file is the source.

This document is the long-term idea for web design. The scope of the first version decided on 2026-11-15 and the checks before implementation are in [HTML design plugin design](html-design.md). Comparing two drafts side by side, sending pictures, imitating outside sites and bringing in past results are handled in later stages.

- Written: 2026-11-09
- Idea: rawdev
- Organized by: Codex / Astra
- rawdev's request is to add a web design plugin, avoid an AI-looking style, and start design from templates. The screens and behaviors below are a draft that makes that direction concrete. They do not settle an implementation contract or a new common policy.
- Screen direction added: the plugin screen itself shows design samples, and the person talks with the AI while picking parts of that sample screen (rawdev, 2026-11-09).
- When an outside site is used as a reference, the original site is not shown as is. Instead, an imitation is made as a sample that runs on the plugin (rawdev, 2026-11-09).

## 1. Purpose

The person picks the outline of the web design they want from real samples, and the AI develops it to fit the content and purpose of the work while keeping the principles of that design. The starting point is not a blank canvas or a list of abstract adjectives, but **templates to choose from and how those templates look with real content in them**.

A template here does not mean only a color set or a single screenshot. It is a starting point for design that includes page structure, the hierarchy of text, spacing and alignment, the role of images, repeated elements, and changes by screen width. Templates people made, sites the team used, and designs kept from earlier work can be reused.

The central question of this plugin is not "what new decoration should we add?" but "what do you like in this sample, and what should carry over into this work?" A template can be applied as is or changed a lot, but the reason it was chosen should not disappear during the work.

## 2. What avoiding an AI-looking style means

We do not ban particular colors, fonts or rounded corners across the board. The same elements can be used if they fit the purpose of the work and the template. The problem is when the AI repeats familiar layouts regardless of content, and gradually turns the direction the user chose into its own default style.

To reduce this, the following is kept on the screen.

| What to share | Example |
| --- | --- |
| Why this template was chosen | The artwork images show first and the description follows quietly |
| Design principles to keep | The hierarchy of large images and short titles, wide outer margins, a limited accent color |
| What to change and why | There are many works, so detailed descriptions move to a separate page |
| Real examples to avoid | The part of a draft that put all content into identical cards |
| Real content that will go in | Titles, body length, photo ratios, main actions, empty states and error messages |

Words like "make it polished" or "make it not feel like AI" are not left alone as guidance. When the person points to a part of a template or a result, the AI makes that meaning concrete so it can be checked on the screen. The AI does not judge taste with an arbitrary "AI-ness score".

Being template-centered does not mean blindly combining the eye-catching parts of several templates. The default plan is to keep one base template at the center, and when bringing in another sample, to also present the scope it applies to and how to fit it to the existing design.

## 3. The concept screen people see

The center of the concept screen is **the design sample screen itself**. The person looks at samples where fonts, colors, images, spacing and layout are actually shown, and talks with the AI while picking the whole sample or parts of it. Even after choosing a template, the conversation continues while looking at that sample with this work's content in it and edited.

| Screen area | What the person does |
| --- | --- |
| List of design samples | Compares a few samples that fit the purpose visually, and picks one to talk about and opens it large |
| The design sample opened large | Picks the whole sample, a section, a title, an image, a button or a dragged area and talks about it. The picked place is highlighted |
| Comparison with the edited sample | Views the original sample and the current draft side by side or switches between them, and checks how the stated intent was applied |
| Explanation opened when needed | Checks the meaning of the picked part, the reason for the choice, the scope it applies to and the design rules |
| Width and state comparison | Checks the same design with samples for wide and narrow screens, long titles, empty lists and error states |

For example, the person picks sample A and says "this feel overall", picks the menu of sample B and says "the menu like this one", and picks the title of the current draft and says "make just this part less strong". Picking names what the conversation is about. A click alone is not treated as adopting that whole design or as changing existing work. The AI reads the pick and the words together to decide the scope of the change.

Page structure diagrams and property tables are supporting views opened when needed. The person should not have to first translate the design into structure or property names in order to talk about it. Nodes and relations are also connected as internal representations so that the person and the AI point to the same thing the person picked.

Even if a design sample looks like a real web page, it does not mean it is a finished site. The sample screen is for sharing and comparing design intent, and in the real result, links, inputs, data and behavior by screen width are checked too. Even if the same rendering can be reused, which parts are actually implemented is kept distinct.

Only the needed information is opened for a picked section. The person is not asked to set CSS values or every responsive rule first. The AI makes the details from the chosen template and the real content, and asks mainly about the parts where the design direction or purpose of use splits.

### From an outside site to a sample

The path for using an outside site as a reference is **observe the original, then the AI makes a sample that imitates the design, then the plugin shows it, then the person talks while picking, then the sample is edited**. What the person and the AI edit together is the sample the plugin manages. It is not assumed that a picking tool is attached to the original site or that the original's internal elements are edited directly.

The sample expresses the layout, text, colors, image placement and needed interactions. It does not need to reproduce the original service's server or real business functions. If states or behaviors that could not be seen in the original were filled in, they are marked as guesses. The person can compare the original reference screen with the sample and first correct design differences that came in during imitation.

Elements to pick are linked to identifiers in the sample, and the plugin manages highlighting and pick information. The draft interface splits a pick mode, where clicking and dragging points to targets, from a preview mode, where menus, links and other behaviors implemented in the sample can be seen. This mode split is reviewed in a later design. Identifiers are kept so that the same target can still be pointed to after the sample is edited, and when splitting or replacing changes a link, that change is shown.

## 4. One pass of the workflow

1. The person tells the purpose of the site, who will see it, the important content and the materials they already have. The AI does not ask again about details that can be learned from the materials.
2. The AI narrows the template candidates to a few and shows the reasons for recommending them and how they differ. If the person brought a template, the AI reads that first. If an outside site is given as a reference, the AI imitates the observed design and makes it a sample that can be picked in the plugin.
3. The person picks the whole design sample or parts of it and talks. The AI reads which part of which sample it is together with the person's words, and moves the reason for the choice and the principles to keep into the design rules.
4. The AI shows a design sample with real content in it. A draft is not judged only by how it fits pretty sample photos and short fake text. If materials are missing, it shows that the content is temporary.
5. The person picks parts again in the edited sample and talks, and the AI fixes sections, content and hierarchy and shows them on the screen. The AI sets detailed values within the current direction and moves on.
6. When the user wants, the result is made and checked in a real browser or a connected production tool. The differences between the base template, the current concept and the result can be seen together.
7. When the person picks a specific part of the result and talks about it, the work goes back to that concept and fixes it. When there is a real result worth keeping, its source and scope are recorded and it is brought into the work state.

For example, if the person chose a photo-centered template and the AI turned the intro text into a big centered title and the artworks into small cards, the problem is not the cards themselves. It is that the result left the reason for the choice, "the artworks show first". That difference is pointed out and corrected.

## 5. Nodes and relations once the screen is set

A node can be a specific page, a specific section of that page, a title, an image slot, a button, a shared design rule and so on. Not every DOM element needs to be a node from the start. Start at the level that needs to be pointed to and edited together, and express the needed parts in more detail.

When passing a pick to the AI, give the identifier and version of the sample, the picked target or area, the person's words and the surrounding visual context together. A way to let the AI read the real sample image or that area along with the structured information will be designed. Do not pass only a name like `버튼 3` (button 3) and assume the AI knows what the person saw. An image sample can point to targets with picked areas, and an editable template with element links. An area alone does not settle the internal structure or behavior.

Relations can express containment and order of sections, page navigation, use of shared elements, the scope a design rule applies to, which part of a template something came from, and so on. These are examples for this plugin, not a plan to add fixed relation kinds to all of AIC. The plugin explains the meaning of each relation and the possible operations to the AI.

Dragging a section on the screen becomes a change of order or layout, and pointing at a title and talking becomes work that adjusts that title's content or hierarchy. "Widen the spacing" must show whether it changes only this section or the shared rule. Other sections are not changed automatically just because they are linked.

The same target is found by the same id even when the screen width changes. A pick in a result records the base revision it was made from and its link to the page and section. If an outside tool gives only a position or a screenshot and the link cannot be settled, the candidates and the uncertain range are shown, and no other target is edited based on a guess.

## 6. Templates and intermediate work state

Templates are managed as reusable design materials, and an instance for this work is made from the chosen template. Changes during the work must not also change the original template or other works. A new version of the original template is not applied silently to the current work either.

| What to keep | Why the next work needs it |
| --- | --- |
| Template identifier, version, source and terms of use | To find what the work started from and which materials can be reused |
| The template materials actually obtained and fixed references to assets | So the basis of the work is not lost even if the content at a remote address changes |
| The source, assets and element identifiers of an imitated sample, and the original reference materials | To open and pick the same sample in the next work too, and to tell imitated parts from parts observed in the original |
| Reasons for choices and design rules | So the next AI does not just copy the colors or drift back to its default style |
| Current page structure, real content, shared elements and individual changes | So the AI reads the current work instead of guessing and replaying the whole history |
| Layout rules by width and important interactions | To carry forward intent that a single still screen does not show |
| Results, how they were generated, and their links to the concept | To know which result was looked at and edited, and which parts carry over |

If only a screenshot or URL is brought in, it is treated as reference material for making a sample. The editing structure of the imitated sample can differ from the internal structure of the original site. It is not shown as if the original's responsive behavior was obtained too, and structure the AI guessed from the screen is kept apart from information read from the original.

The storage format can combine the plugin's structured data with references to materials such as images, fonts and source. Rather than copying a large original on every history change, it refers to kept materials and records the changes. Materials actually stored are kept distinct from materials that only have an outside address. The goal is not to replay the same pixels forever, but to carry forward the earlier intent and work state as much as possible.

## 7. The roles of AIC, results and other plugins

This plugin is first imagined as providing its own concept screen through an iframe and the host link. AIC keeps state and history according to the common rules, and the plugin defines the meaning and operations of the design. The iframe does not become its own storage source.

Depending on how it is implemented, a result can be an HTML, CSS and asset bundle, materials sent to a production tool, or guidance passed to an AI. **A state where only guidance was generated is different from a state where a real web page was made.** What the first implementation produces is decided in the detail design.

The real web result is checked in a browser or a production tool. If an outside tool is used, it goes through the corresponding link plugin and the common protocol, and read, pick or edit features it does not support are not assumed to exist. No new requirement is added to the core that AIC must render every web result directly.

Results can be read by people and AI and kept by AIC. Of these, the content that will serve as the basis to continue from is brought by the plugin into its own work state. Having read a result is different from adopting it as a template or as the current design rule. The original result stays as is, and the brought-in scope and later changes are linked through history.

"Make the intro page" in the plan plugin can be linked to a page in this plugin, but linking or generating a draft alone does not finish the plan. Other plugins can read it, and editing their content requires switching through the existing consent and commit. A plan change found during design can first be left as a core memo pointing to that item.

## 8. Small experiments to check first

The first scope is narrowed to a few templates, a single page, wide and narrow screens, and editing by section. A template marketplace or a whole general web builder is not built first. The following are proposals for later checks.

| Misunderstanding case | What to check |
| --- | --- |
| "I like this template, but make it classier" | Does the AI avoid replacing everything without reason, and propose concrete changes that fit the reason for the choice? |
| After picking a whole sample, picking only the menu of another sample | Does it tell the base for the whole design from a partial reference, and not mistake a simple pick for adoption? |
| Picking and editing a title in a sample imitating an outside site | Does it keep the design intent of the original, change exactly the target the AI picked, and still find the same target after the edit? |
| Replacing a short sample title with a long real title | Does it keep the hierarchy without blindly shrinking text or cutting content? |
| Changing only the spacing of one section | Does it tell that section apart from the scope of the shared design rule? |
| Order changes on a narrow screen | Does it recognize the same content as the same target and keep the intended reading order? |
| The template original or an outside result changes | Does it tell the base version of the current work apart from the observed outside state? |
| A new AI takes over the work | Does it read the reasons for choices, the real content, the changes and the results without the full conversation, and carry the direction forward? |

These are compared with plain conversation using the same content and template. Record the time the person took to find important misunderstandings, the number of times they explained again, and the number of times a chosen design principle was lost. Visual satisfaction is judged by the person looking at the result, and using a template alone is not taken as a guarantee of quality. In the real result, readability, keyboard operation, and changes in screen width and content length are checked too.

## 9. What a later design will decide

- The templates of the first version are two built-in samples, and the result is a single HTML file. The supply and editing scope of materials users bring and of samples imitating outside sites is decided in a later design.
- Review and design by Astra, Fable, Opus and Sol: the concrete contracts for template material bundles, how individual changes and shared rules are expressed, operations and reading, links for picks in results, and version changes and recovery.

The base documents are [999](../history/999_decisions.md), [common protocol draft](common-protocol-draft.md) and [033 sharing and bringing in results](../history/033_shared_artifacts_detail_design.md). This document adds a direction for web design, and if a change to an existing core contract is needed, it will be raised separately in a later review.
