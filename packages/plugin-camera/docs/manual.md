# Camera manual

This is the full manual for the Camera (`aic.camera`) screen. Both people and the AI read it. You open it with [설명서] (Manual) in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

## What this screen is for

You take photos and hand them to the AI. The AI reads them and uses them: it answers about them, writes captions, or puts a photo into another screen of the same work, for example as a picture in a note.

The screen works best on a phone. Open the AIC screen on your phone over your home or office network, go to the Camera screen and press Take photo. The phone opens its camera. The photo goes into the work right away.

Some uses:

- A photo of a whiteboard or a page, to put into a note.
- A few photos of a broken part, so the AI can see the problem.
- Photos of receipts or labels for the AI to read.

## How the screen looks

- The photos fill the screen in a grid. On a phone held upright there are two photos in a row; on a computer there are more.
- The bar at the top shows the number of photos and two buttons: [Select all photos] and [Help].
- The big [Take photo] button is at the bottom. Next to it is a small picture button that opens the photos you already have.
- Each photo has a number and its caption under it, and a trash button in its corner.
- When you select photos, a box opens at the top: "What should the AI do with them?". Write there and press Enter or [Send].

## Taking photos

1. Press [Take photo]. On a phone, the camera opens. To use a photo you already have, press the picture button next to it. On a computer, both buttons let you choose a picture file.
2. The photo is added at the end. It is also selected for you, so you can send it right away.
3. Press [Take photo] again for more. You can take as many as you like, one after another.

Only pictures are taken (PNG, JPEG, GIF, WebP and SVG). If you choose another kind of file, the screen says so and adds nothing. The same file is never added twice.

Phone photos are often large. A photo of 10 MB or less is kept in the work's change history. A larger photo is "large": AIC asks you before it is added, and keeps its original on this computer outside the history. An exported work does not carry a large original unless you choose to include it. This version does not make photos smaller.

## Selecting and sending

- Tap a photo to select it. Tap it again to unselect it. You can select several.
- [Select all photos] selects every photo; press it again to clear the selection.
- Write what you want in the box at the top and press Enter or [Send]. You can also send without words.
- Esc clears the selection.

What you selected and did not send yet can still be read by the AI when you say "these photos" in the conversation.

## Deleting a photo

Press the trash button on a photo. The screen asks "Delete this photo?". Press [Delete] to remove it from this screen, or [Cancel]. The file stays in the work, so a note that uses the same picture keeps it. Undo brings the photo back.

## What the AI does

The AI writes the captions and the order. You only take, select, send and delete.

| Operation | What it does |
| --- | --- |
| `photo.add` | Adds a photo from a picture file of the work. The screen does this after [Take photo]; the AI can do it after `add_file` |
| `photo.caption` | Sets the caption of a photo, or clears it with `""` |
| `photo.move` | Moves a photo to another place in the order (`after` a photo id, or `"start"`) |
| `photo.remove` | Removes photos from this screen. Their files stay in the work |

How the AI reads the screen:

- `read_concept` lists the photos: id (`ph1`), file id (`file-3`), file name, size in pixels and bytes, when it was added and the caption.
- `read_content` sends the photos as reduced pictures, up to 8 at a time. Use the view `{ "photos": ["ph9", "ph10"] }` for others, or `{ "photo": "ph2" }` for one.
- `read_image` draws the same photos as one picture. With `{ "photo": "ph2" }` it shows one photo at its own proportions.
- `read_selection` lists the photos you selected, with their file ids.

### Putting a photo into another screen

Files belong to the whole work, not to one screen. To put a photo into a note, the AI gives the note screen the same file id:

```json
{ "instance": "p2", "steps": [{ "op": "block.add", "input": { "kind": "image", "file": "file-3", "alt": "The whiteboard after the meeting" } }] }
```

Here `p2` is the note screen and `file-3` is the file id of the photo. The photo is not copied; both screens show the same file.

## Saving

The Camera screen can be saved as an SVG or PNG picture of the photos (a grid with ids and captions) or as one HTML page with the photos in it. The AI saves these with `save_output`. Many large photos make a large file: a saved HTML or SVG file over 100 MB is refused, so save fewer photos with the `photos` view.

## Records

| Type | Id prefix | Content |
| --- | --- | --- |
| photo | `ph` | `file` (work file id), `caption` (optional, one line up to 500 characters), `added` (optional, the time the phone added it, such as `2026-12-21T09:30:00.000Z`), `order` |

A screen holds up to 500 photos.
