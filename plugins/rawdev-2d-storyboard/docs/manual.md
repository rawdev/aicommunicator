# 2D Storyboard

Plan a film as scenes and shots. Add still images to review an animatic, prepare a separate input package for each shot, then review accepted video clips in the same timeline.

## Start a storyboard

1. Set the project name, aspect ratio and any directions shared across the work.
2. Add a scene and one or more shots. Use the shot inspector to edit duration, direction and aspect ratio. Duplicate a shot, move it earlier or later, or split it at the playhead. Shot IDs stay attached to their records when order or timing changes.
3. In **Images**, add a start image, optional middle frames with their times, and an end image. A single image holds throughout the shot. **Use previous end** links to the preceding shot's last frame so a later image replacement also reaches the new shot.
4. Select the work, scene, or shot in the transport. Scrub the timeline or press Play. Use **Playback and framing** to select hold, cut or dissolve between image keys and set normalized X/Y framing, zoom and easing. The adjacent images are shown under the main preview.

Reference images and motion reference videos sit under **Design and motion references**. Assign work-level, scene-level or shot-level references from the shared reference lists. Replacing a shared reference keeps its asset ID. Direction notes and arrows are separate records and can be hidden in the preview.

## Send the shot to a separate video tool

The automatic prompt uses the shot's effective settings. Shot directions override scene defaults, and scene defaults override the project. Save text in **Manual prompt** to keep a fixed final prompt until you clear it. Use **Shot inputs** to copy the prompt or selected input details, or to choose which frame images and references enter the ZIP. The ZIP includes the selected original file bytes, `shot.json` and `prompt.txt`. Notes and arrows do not alter the images or enter the package.

Attach the resulting clips in **Versions**. Preview a version, adjust its source in and out, or accept it. A longer version is limited to the shot duration. A shorter one plays its trimmed portion and then resumes the still animatic. Accepting a version does not change the source frames or the prompt. Use **Revert to stills** to clear the accepted version.

Use **Remove video** to remove a version from the shot. Removing the accepted version returns the shot to its image animatic. The original stays in the work files. Use AIC Undo to restore a removed version.

## Work with AIC

Files remain AIC work files. The view reads them locally by ID. Your work's **Export** and **Import** controls handle whole-work transfers. Include originals when exporting a ZIP if the work contains large media. Missing originals are reported when exporting shot inputs.

Link a shot to records on other screens in the same work using **AIC record links** or `core.link.add`. Give it the target IDs from the story, tree, mind map, game editor or 3D storyboard. From MCP, `read_concept` gives a compact shot list by default and a detailed shot with `scope`. To share a specific moment, scrub to it and use the small send form below the preview.

Use **Compare version** to identify a video version in the selection, then use the send form to tell AI what to change. AI can adjust a version using `take.set`, accept or revert it using `take.accept`, or remove it using `take.remove { id }`.

## Install and verify

From the AIC workspace, package the folder with `aic plugin pack plugins/rawdev-2d-storyboard`. Install the resulting local package with `aic plugin install rawdev.2d-storyboard-0.1.1.tgz --yes --restart`. Add a **2D Storyboard** screen to a new or existing AIC work. AIC 1.21.0 or newer is required.

In the development workspace, run `node plugins/rawdev-2d-storyboard/build.mjs` and then `node --import tsx plugins/rawdev-2d-storyboard/check/storyboard.check.mts` to run the storyboard test on a temporary AIC server. Set `AIC_2D_CHECK_OUT` to retain its test artifacts in a specific directory.

The plugin prepares and reviews shots. It does not call or upload to video generators, render a final merged video, or edit the source media.
