# Draft: the AI points at a place and shows it on the screen

Status: draft (2026-12-07). rawdev asked "ai가 사람에게 알리고 싶을 때 선택하고 화면에서 그것을 보여주는 거야. 가능할까? 때로는 확대까지 되어야 해" (when the AI wants to tell the person something, it picks it and the screen shows it; is that possible? sometimes it should also zoom in). The core session answered that the current structure can do it, and rawdev then said "초안으로 정리해" (write it up as a draft) and "정할것은 추천대로 해" (decide the open points as recommended). The decisions are in section 11. Items marked "proposal" are details to refine during implementation. The first stage is implemented (2026-12-07). The core's `show_on_screen` and five plugin screens (aic.mindmap, aic.tree, aic.flowchart, aic.plan, aic.process-log) came first; then the band and [View] on the host screen ([host-screen.md](../design/host-screen.md) section 5 item 7), aic.story, aic.html-design and aic.html-slides. At that point screens also started to send `show-clear` to the host when the person clears a showing by clicking elsewhere, so the band closes. The second stage (section 9) and what is left in section 12 are not done yet.

## 0. Summary

- **Goal.** The AI picks a place it wants to tell the person about (records such as a branch, a box, a row or a slide), the person's screen highlights it, and when needed the screen zooms so that the place fills the view.
- **The reverse of a selection.** Today the person picks on the screen and sends it to the AI (`shareSelection`, `read_selection`). Here the AI picks and the person sees it.
- **It does not change the work.** Showing makes no revision, needs no cursor and is not kept in history. The core keeps it in memory only.
- **It does not suddenly change what the person is looking at.** If the person is looking at that screen, it is highlighted right away. If the person is looking at another screen, only a notice band with [View] appears.
- **Records first.** Places smaller than a record (some table cells, some lines of code, an area of a picture) are the second stage (section 9).
- **What stays the same.** Plugins only show and share what is picked (rawdev 2026-11-25, 2026-12-05). This feature is showing. Highlight and zoom are screen-only state, so, as today, they do not take the cursor (cursor.md section 4).

## 1. Today

1. **The host can already tell a screen about records.** When the person clicks a part of an output text, the host sends `{ event: "focus", targets }` to that plugin screen (plugin-system.md section 6.2 item 4), and the screen picks those records. The official plugins that handle it are mind map, tree, flowchart, plan, process log and story. The mind map unfolds the branches down to it and picks it.
2. **The AI can only show things to the person in the chat text.** If the AI names a record id or name in its answer, the person has to find it on the screen. That is hard in a large mind map or a long table.
3. **Recording is a different feature.** Recording in the flowchart and the mind map stores an unfold and zoom sequence in the work, and the person plays it (flowchart.md section 12). This feature stores nothing and shows a place once.

## 2. Flow

1. The AI calls `show_on_screen` with the work, the screen (instance), the record list, one line for the person and whether to zoom.
2. The core checks that the records belong to that screen and notifies the screens of the people who have that work open.
3. The host receives it.
   - If the person is looking at that screen, the host passes it to the plugin screen and shows the AI's line in a band at the top.
   - If the person is looking at another screen of the same work, the band shows the AI's line and [View]. [View] opens that screen in the View tab of the right pane (a read-only screen) and highlights it. It is not a screen switch, so it does not take the cursor.
4. The plugin screen highlights those records in the AI highlight color, scrolls to them if they are off the screen, and, when asked to zoom, fits them to the view.
5. The core answers with how many screens it notified. If it is 0, the person does not have the work open, and the AI says it in the chat.

## 3. MCP tool `show_on_screen` (proposal)

| Input | Meaning |
|---|---|
| `document` | Work id |
| `instance` | Screen (instance) id. Leave it out for the editing instance |
| `records` | Record ids to show. 1 to 200 (the same limit as a sent selection) |
| `said` | One line for the person, up to 500 characters. The band shows it as it is |
| `zoom` | If true, zoom so that the records fill the view. Default false (only scroll to them) |

- Answer: `{ ok, shown: <number of screens notified>, note }`. When it is 0, `note` says "The person does not have this work open. Say it in the chat."
- Refusals: records that are not in that screen give `INVALID_INPUT` (reason `not_in_instance`, the first 20 ids). A deleted screen is refused by the current screen rules.
- Remote AIs can use it too, because it takes and returns no path on this PC.
- aiGuide (proposal): "To show the person a place on the screen (a branch, a box, rows, a slide), call show_on_screen with the record ids and one short line. Use zoom when the place is small in a large screen. It does not change the work and does not need the cursor. If shown is 0, the person does not have the work open; say it in the chat instead."

## 4. Core (proposal)

1. Keep only the last showing per work and AI participant, in memory. A new one replaces it. Restarting the core clears it.
2. Send `event: show` on that work's notice connections of people. The data is `{ id, participant, instance, records, said, zoom, at }`. People's screens include both the person on this PC and remote people (section 11 item 4).
3. When a screen opens later, it reads the last one with `GET .../show` and shows it as a band if it is less than 2 minutes old (proposal). Older ones are not shown.
4. Limit: if the same AI calls again for the same work within 1 second, the core only replaces the earlier one and sends one notice (proposal). This keeps the AI from changing the band without pause.
5. Activity `lastCall` records it like any tool. aic watch is not woken.

## 5. Host screen (proposal)

1. **Band.** One line below the tip line, in the same place as the cursor notice line: "<AI name>: <said>". If it is another screen of the same work, [View] is added at the end. It has a close button (×).
2. **When the highlight goes away.** When the person clicks elsewhere in that screen, closes the band, or the next showing arrives. It does not go away with time (section 11 item 2), so that the highlight is still there when the person comes back from looking elsewhere.
3. **When a plugin does not know this feature.** If the screen does not put `supports: ["show"]` in `ready`, the host shows only the band and does not pass the message to the plugin. This keeps an old plugin from drawing something wrong from a message it does not know.
4. If the person has no screen of that work open, nothing appears. No mark is added to the work list (proposal), because the AI can say it in the chat.

## 6. Plugin screen (proposal)

1. **Message.** The host sends `{ aic: 1, event: "show", targets, zoom, id }`. `targets` is a list of record ids. If the same `id` comes again, the screen ignores it.
2. **Highlight.** Paint a border or background in the AI highlight color, different from the person's selection (a color value the host gives, proposal). Do not touch the person's selection. What the person picked and what the AI showed can be visible together.
3. **Make it visible.** If it is inside a folded part, unfold it (as `focus` does today). If it is off the screen, scroll to it.
4. **Zoom.** If `zoom` is true, fit the area around the records to the view, with a cap so it does not grow too large (for example 4 times the normal size). Screens without zoom (list screens) only scroll.
5. **Cursor and storage.** Unfolding, scrolling and zooming stay screen-only state as today. They do not take the cursor and are not stored.
6. **SDK.** A helper in the shared module that fits the area around some records would let the mind map, tree and flowchart share it (proposal).

## 7. Per plugin (proposal)

| Plugin | Highlight | Zoom | `focus` today | First stage |
|---|---|---|---|---|
| aic.mindmap | Branch | Yes | Yes | Yes |
| aic.tree | Node | Yes | Yes | Yes |
| aic.flowchart | Box, arrow | Yes | Yes | Yes |
| aic.plan | Item | Scroll only | Yes | Yes |
| aic.process-log | Note | Scroll only | Yes | Yes |
| aic.story | Scene, fact | Scroll only | Yes | Yes |
| aic.table | Rows (table records are chunks, so by row number, section 9) | Scroll only | No | Second |
| aic.html-design, aic.html-slides | Element, slide | Slides go to that slide | No | Yes (by slide) |
| aic.svg, aic.animation, aic.png | Part, area | Yes | No | Second |
| aic.code-viewer | File (lines in section 9) | Scroll only | No | Second |
| aic.sfx and others | One sound | No | No | Second |

## 8. Remote participants

- If a remote person has the work open, it shows on that screen too. This lets people who work together look at the same place, and because only a band appears without changing the screen, it disturbs little (section 11 item 4).
- A remote AI can call it too. The name in the band tells which AI it is.

## 9. Second stage: places smaller than a record

- Some table cells, some lines of code, an area of a picture, some seconds of a sound or video, or some characters in a text are places inside one record. Their shape differs per plugin.
- Proposal: a plugin declares in `describe()` the shape of the places it can show (`showPlaces`, for example `{ rows, columns }` for a table and `{ from, to }` lines for code), and the AI writes that shape in `place` of `show_on_screen`. The core checks it with the plugin logic's `checkShowPlace`. The receiving side declares and the AI follows it, the same principle as data exchange (draft_plugin_exchange.md section 13 item 17).
- In a table the records are chunks, not rows, so even the first stage needs this way of pointing by row number. That is why the table is in the second stage.

## 10. Tests (proposal)

1. Core: refusing records of another screen, `shown: 0` for a work with no open screen, a repeated call within 1 second, a remote AI and remote people's screens.
2. Host: the band text, [View] opening the View tab without taking the cursor, not passing the message to a plugin that does not know it, the highlight going away when the person clicks elsewhere.
3. Plugins: for each first-stage plugin, highlight, unfolding, scrolling to an off-screen place and the zoom cap. Add steps to the browser check scripts.

## 11. Decisions (rawdev 2026-12-07)

1. **If the person is looking at another screen, only notify.** Do not switch the screen; put [View] in the band, so that the screen the person is looking at does not change suddenly. [View] opens the View tab and does not take the cursor.
2. **The highlight stays until the person clicks elsewhere or closes the band.** If it went away by itself after some time, the person could not tell what was pointed at when coming back. The next showing replaces the earlier one.
3. **The first stage works on records.** Places smaller than a record differ per plugin, so they come in the second stage with declared shapes (section 9).
4. **Remote participants' screens show it too.** People who work together see the same place, and only a band appears, so it disturbs little.

rawdev's words: "ai가 사람에게 알리고 싶을 때 선택하고 화면에서 그것을 보여주는 거야. 가능할까? 때로는 확대까지 되어야 해", "초안으로 정리해", "정할것은 추천대로 해". For items 1 and 3 the core session asked with a recommendation. For items 2 and 4 it asked without one, then chose them in this draft under rawdev's "as recommended". If items 2 and 4 are not what rawdev meant, they change.

## 12. Still open

1. The tool name (`show_on_screen`) and the band text.
2. The AI highlight color and the zoom cap values.
3. Whether to show the last showing to a person who opens the screen later (section 4 item 3), and for how long.
4. Defining the second-stage `showPlaces` shape for each plugin.
