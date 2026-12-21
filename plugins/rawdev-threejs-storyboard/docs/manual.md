# three.js storyboard manual

You and the AI read this manual together. You open it from the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

This is a personal plugin by rawdev. It is not one of the official AIC plugins. It needs AIC 1.21.0 or later, and an older AIC does not install it.

## What this screen does

It shows a storyboard in 3D. Each cut says who is where, in which pose, and where the camera looks from. You talk about it with the AI, turn the view with your mouse, and change it piece by piece.

It makes drafts, not finished work. Simple mannequins, boxes and shapes written as code stand in for people, buildings and creatures. A draft is quick to make and quick to change, so you can settle the story, the distances and the camera before anyone spends time on the real thing.

Use it when:

- you plan a short film, a game scene or an ad, and want to see every cut before you make it
- you want to try camera angles and find out what the camera sees
- you want a rough video to show a video AI, or a rough scene to open in Blender

Something else fits better when:

- you need one flat picture or an icon. Use a picture plugin, such as SVG Image.
- you want to move parts of a flat picture. Use the Animation plugin.
- you want to cut real footage, or add sound and titles. Use a video editor.
- you need a finished character or a realistic picture. Make it in a 3D program, with this draft as a guide.

## What a storyboard is made of

| Thing | What it is | Id |
| --- | --- | --- |
| Cut | One shot of the story: a name, what happens, a length in seconds, a camera, and the poses and clips it plays | `s1` |
| Character | Something with joints: a mannequin, or a shape made by code with joints of its own | `c1` |
| Prop | A thing without joints: a box, sphere, cylinder, cone, plane, a shape made by code, or a group that holds other props | `pr1` |
| Pose | How the joints of one character are turned | `ps1` |
| Clip | A motion with a length. It can move several characters and props | `k1` |
| Key | A value at one moment of a clip, or of the camera of a cut. The screen fills in what is between two keys | no id |
| Shape made by code | The form of a creature, a robot or a machine, kept with the code that made it. Operations call it a model | `m1` |
| Output file | An MP4, GLB or BVH file that you exported and that is kept with the work | `ex1` |

There are also one light, one background color and one scene camera. The scene camera is used where a cut has no camera of its own.

Some rules are good to know.

- **Lengths are meters.** Height 0 is the floor. A mannequin is 1.7 m tall when nobody says otherwise.
- **A cut chooses what it plays.** The same robot can stand in cut 1 and walk in cut 2. A character that plays nothing in a cut is shown in its rest place. A cut can also hide characters and props.
- **Poses and clips can be used again.** Two cuts can play the same clip. If the clip changes, both cuts change.
- **A cut can be only words.** At the start every cut has a name and a sentence, and the screen shows the words in place of a picture.
- **A thing can be held.** A prop can be fixed to a joint of a character, such as a cup to a hand. It then moves with that joint.

A mannequin has these joints: `hips`, `spine`, `chest`, `neck`, `head`, and on each side `Shoulder`, `UpperArm`, `LowerArm`, `Hand`, `UpperLeg`, `LowerLeg`, `Foot` and `Toes`, with `left` or `right` in front, such as `leftUpperArm`. Left is the left of the character, not of the picture. You do not need these names. You click the joint, and the AI gets the name.

## The screen

- **Scene**: the large area. It shows the cut, pose or clip you look at now.
- **Icons** at the right edge of the scene, from top to bottom:
  1. Camera. [See through the camera of this cut] and [Look around freely] take turns.
  2. [Reset view] goes to a view of the whole scene.
  3. [View from a side]: Front, Back, Left, Right, Top or Iso (from a corner).
  4. [Show joint marks] puts a dot on each joint, which helps you click small ones.
  5. [Open the list].
  6. [Export]. It is not shown while the AI is working.
- **Cuts**: a row of small pictures under the scene, with the number, name and length. Click one to see it.
- **Time bar**: at the bottom. Press **Play all** to play from the beginning of the selected cut through the last cut. Select the first cut to play the entire storyboard. Use the play button to pause and resume. The continuous playback toggle lets you continue from the current time. The repeat button loops the current playback. The Camera and Motion rows show keys as small diamonds. When something is picked, the second row shows its name and only its keys.
- **Reference images**: open the panel with the picture icon. It follows the 3D playhead. **Add image at playhead** places a local image in the current cut. **Replace current image** keeps its start time. You can reuse a work file ID or set a blank interval with **Clear image at playhead**. Use **Image starts in this cut** to move or remove a start and **Open original** to inspect the full image. Pin an image to keep it while navigating other cuts. Filled spans in the References lane show where an image is assigned.
  Hover over a reference control for a short explanation. If **Add image at playhead** or **Replace current image** is unavailable, hover over the button to see the reason.
- **Sentence box**: at the top of the scene when something is picked. It names what you picked and the moment. You write what should change and press [Send]. It goes away while a cut plays, so that you see the whole picture. Press Space at the moment you want to talk about, and it comes back with that cut and moment.
- **List**: Characters, Props, Poses, Clips, and Shapes made by code. Open a character to see its joints. Click a pose or a clip to look at it by itself.
- **Link mark**: a small chain on a cut or on a row of the list. It means the AI connected this thing to something on another screen of the same work, such as a paragraph of the script. Click it to read the text there.

### Bring in reference images from a linked 2D storyboard

From the development workspace, run `node --import tsx plugins/rawdev-threejs-storyboard/tools/link-reference-images.mts --data <local-aic-data> --document <work-id> --from <2d-screen-id> --to <3d-screen-id>` to preview the import. Add `--apply` to save the anchors. Both screens must be in the same work. The command follows the existing links from 2D shots to 3D cuts, including shared image frames. It keeps each source image's offset within the linked group of cuts, reuses the image files, and preserves cuts that already have reference starts. Use `--overrides <local-json-file>` to provide exact initial image starts by 3D cut ID. Each value is a list of `{ "t": 0, "file": "file-1" }` entries in cut-local seconds. Overlaps and missing images are reported so you can fix them before applying. Generated videos are outside this import.

Images follow their cut when its order changes. Shortening a cut preserves starts beyond its end and marks them in the panel. Splitting a cut keeps its image at the split and repositions the later starts. For a moving camera, split at a key or within a linear or stepped segment after the incoming transition. Removing a cut removes its image starts. Use the work's undo to restore the cut and its starts.

### Export inputs for a video generator

Choose **Export**, then **Video tool package (ZIP)**. Pick **All cuts** or **Current cut** and select a profile. Extract the archive and open **storyboard.json**. Each cut lists its time in the 3D storyboard, where it appears in the included MP4, and the files to use. `cuts/` contains draft prompts from the cut descriptions. `2d/originals/` contains every image linked to the exported cuts, including intermediate images, with shared originals stored once. The tool never uploads your files to a video generator.

- **General** keeps original images and lists the images at the first and last moments of each cut.
- **Runway Gen-4.5** prepares the first image for Image to Video and suggests 2 to 10 seconds. [Runway Gen-4.5 guide](https://help.runwayml.com/hc/en-us/articles/46974685288467-Creating-with-Gen-4-5)
- **Google Veo 3.1 (Vertex AI)** prepares start and end images and suggests 4, 6 or 8 seconds. Review the English prompt before generation. [Veo 3.1 specifications](https://docs.cloud.google.com/gemini/platform/models/veo/3-1-generate)
- **Adobe Firefly Video - frames** prepares first and last images. **Adobe Firefly Video - camera motion** makes a separate 5-second MP4 per cut for Motion reference. Short cuts hold the last 3D frame and longer cuts use the first 5 seconds. [Firefly Video generation settings](https://helpx.adobe.com/firefly/web/firefly-video-editor/generate-videos/generate-video-using-firefly-models.html)

Prepared PNGs fit the full image inside a 1280 x 720 frame. The manifest identifies missing start images and length differences. The profile settings leave cut timing and the original images in the work intact. If a linked image original is missing, restore it before exporting. For a package above the AIC file limit, export the current cut separately.

### Mouse, touch and keyboard

| What you do | What happens |
| --- | --- |
| Click | Picks the joint, part or prop under the pointer |
| Ctrl + click (Cmd on a Mac) | Adds it to what is picked, or takes it out |
| Shift + click | Picks everything between two things: along the bones of one character, or in the order of the prop list |
| Alt + click | Picks the thing behind the first one |
| Click on an empty place | Clears what is picked |
| Drag | Turns the view |
| Shift + drag, or drag with the middle or right button | Moves the view |
| Wheel | Goes closer or farther |
| Two fingers on a touch screen | Moves and zooms the view |
| Space | Play and pause |
| Left and right arrow | One frame back or forward (30 frames are one second) |
| F | Fits the view to what is picked |
| Esc | Closes a menu, or clears what is picked |
| Ctrl + Z, Ctrl + Y | Undo, redo |

On the time bar, click to go to a moment, drag to pick a range, and click a diamond to pick a key. Ctrl and Shift work on keys too.

## What you do and what the AI does

On the screen you look, play, pick, find angles and export. The AI makes and changes everything in the scene, so there are no tools to draw or to drag a joint. The right side of this table is for the AI.

| You want to | You do | Operations of the AI |
| --- | --- | --- |
| Plan the cuts | Say the story and how long it should be | `shot.add` |
| Change a cut, its words, length, or what it plays or hides | Pick the cut and say it | `shot.set` |
| Change the order, or drop a cut | Say it | `shot.order`, `shot.remove` |
| Attach, move, or clear reference images in a cut | Use the reference panel or say it | `shot.references` |
| Attach reference images across several cuts in one revision | Run the local import or say it | `scene.references` |
| Split a cut and its reference timeline at a local time | Say it | `shot.split` |
| Put someone in, or change the size or color | Say who and where | `character.add`, `character.set`, `character.remove` |
| Put a thing in, move it, or let someone hold it | Say it, or pick the thing | `prop.add`, `prop.set`, `prop.remove` |
| Change a pose | Pick the joint and say it | `pose.add`, `pose.set`, `pose.remove` |
| Put a hand or foot exactly on something | Pick the hand and say what it touches | `pose.reach` |
| Make something move | Say what moves and how long it takes | `clip.add`, `clip.set`, `clip.remove` |
| Change one moment of a motion | Pick the moment, the range or the key | `key.set`, `key.move`, `key.remove` |
| Replace a box or a mannequin with a real form | Say what it looks like | `model.add`, `model.set`, `model.remove` |
| Make a work from an older version of this plugin lighter | Say "store the forms in files" | `model.store` |
| Change the camera of a cut | Turn the view and send it, or say it | `shot.set` |
| Change the scene camera, light, background or floor | Say it | `camera.set`, `light.set`, `scene.set` |
| Bring in a game editor scene | Press [Import Preview GLB] | The screen uses `scene.import` to add one prop per object |
| Use original GLB files on an existing prop | Pick a prop and press [Link GLB files to the selected prop] | `prop.glb` |
| Get an MP4, GLB or BVH file | Press [Export] | The AI cannot make these |
| Get an HTML page or a picture | Press [Export], or ask | `save_output` |
| Keep a list of exported files with the work | Nothing. The screen does it | `output.add`, `output.remove` |

Ask the AI for `describe_document` with the name of an operation to see all its fields.

## Working together

This order saves the most time.

1. **The list of cuts, in words.** The AI writes a name, one or two sentences and a length for each cut. Read it before anything is drawn. Changing a sentence is the cheapest change there is.
2. **Rough blocking.** The AI puts mannequins and boxes in every cut, with one pose and one camera each. Nothing moves yet. Look at all the cuts in a row: is it clear in each cut what you should look at?
3. **You pick and say.** Click what is wrong and write one sentence. The AI changes only that.
4. **Motion**, for the cuts that need it.
5. **Forms by code**, where a box or a mannequin is not enough.
6. **Cameras.** Find the angle by hand and send it.
7. **Files.**

A character can get its own form late. If the AI names the joints of the new form like the joints of the mannequin, the poses and motions you already have stay. The AI should then check hands and feet, because arms and legs may have other lengths.

Good questions for the AI to ask before it starts:

- How long is it, and how many cuts?
- What should the viewer feel or understand at the end?
- Who is in it, and how tall are they compared with each other?
- Where does it happen, and at what time of day?
- Which file do you need at the end: a video, a page to send, or a 3D scene?

This plugin comes with a sample, "Delivery robot in the rain": five cuts and ten seconds. It was made step by step like this, and what was said at each step is kept in its history. The AI also played the person.

## Picking and saying

Words like "that arm" are hard to understand in a conversation. So pick first. The AI gets what you picked, the cut, the moment and the view you had.

| Pick | Then say, for example |
| --- | --- |
| A joint: click an arm or a head | "Bend this a little more" |
| A part of a form made by code: click the visor or the antenna | "Make this darker" |
| A prop: click it, or its row in the list | "This is too large for a child" |
| Several things: Ctrl + click | "These two should look at each other" |
| A cut: click its picture | "The camera should be lower here" |
| A moment: click on the time bar | "He should already sit at this moment" |
| A range: drag on the time bar | "This part is too slow" |
| A key: click a diamond | "Hold this for half a second" |
| A pose or a clip: click it in the list | "Use this one in cut 4 too" |

After you press [Send], the box says "sent" with a number such as `sel2`. If your AI app does not answer by itself, tell it in the conversation that you sent something.

You can also send without words, and explain in the conversation.

## The camera

When you click a cut, you look through the camera of that cut. What is outside the 16:9 picture is covered.

Drag or use the wheel, and you leave the camera of the cut. Now you look around freely. Nothing in the cut changes. A dashed frame shows which part of your view would be in the picture if you used this angle. The first icon takes you back to the camera of the cut.

**To put your angle into the cut:**

1. Click the cut.
2. Turn, move and zoom until the dashed frame shows what you want.
3. Write "Use this angle for this cut" in the box and press [Send].

The AI gets the exact numbers of your view and the change to send. There is no save button for this. You look around much more often than you want to keep a view, and it is easy to keep one by accident. One sentence also lets you say more, such as "this angle, but a little lower".

**A camera that moves** has two or more keys. Go to the first moment, find the angle and send "The camera starts here". Then go to the last moment, find that angle and send "and ends here". The AI writes both keys.

You can also talk in lenses. 24 mm shows a lot of the place, 35 mm is natural for two people, 50 mm and 85 mm are for a face. A cut can also roll the camera to one side.

## Files

Press [Export] to make a file. The first time, AIC asks which folder on your computer to use for this work. Files go to the `aic-screens` folder inside it. If AIC opens a window for this, the export waits until you answer.

| File | Who makes it | What is in it |
| --- | --- | --- |
| MP4, all cuts or one cut | You | A video of 1280 x 720 at 30 frames a second, without sound |
| HTML | You, or the AI | One page with every cut |
| PNG | You, or the AI | A picture of what you see now. From the menu its long side is 1920 |
| SVG | You, or the AI | The same picture, made of shapes. You can make it larger without blur |
| GLB, the scene or only what you picked | You | The 3D scene with its motion, for Blender, Unity, Godot and others |
| BVH | You | The skeleton of one character and one clip, without the form |

**MP4 for a video AI.** Many video AIs take a video or a first picture as a guide. This plugin is not connected to any of them and sends nothing. You give them the file yourself. Export one cut at a time if the service takes only short clips. Say in your request that the video shows only the positions, the motion and the camera, and describe the look you want in words.

**HTML.** The page opens in a browser without internet, so you can send it to your team. They click a cut, play it, press [Play all] and turn the view. They cannot pick or change anything. With [Export], every form stays as it is and the page can be up to 100 MB. When the AI saves the page with `save_output`, AIC puts in the points of every form when you download the page or the work, so the page also keeps every form. A form made with an older version of this plugin keeps its points inside the work instead, and those take room in the page: such forms can take 7 MB, and in a larger scene the ones with the most points become plain boxes, and the file name and the page say so. Ask the AI to store those forms in files (`model.store`), or press [Export]. The scene in your work does not change. The still picture of the first cut, which shows before the page starts, draws each form made by code as plain boxes.

**PNG and SVG** are drawn in a simpler way than the screen. In a scene with a lot in it, forms can look simpler, and the edges of thin things can look cut. For a picture that looks exactly like the screen, take one frame of the MP4.

**GLB.** One animation is named Storyboard and plays all the cuts in order. Each clip is there as an animation too. Each cut has its own camera, named like `shot-3 Keep it dry`. These things are different from the screen:

- Light and the background color are not in the file. Add them in the other program.
- The program does not change the camera by itself when the next cut starts. The start time of each cut is written with its camera, so you can set it up there.
- The file cannot hold a lens that moves. The camera keeps the first lens.
- A pose that no cut shows is not in the file.

**BVH.** Pick the character, look at a cut or clip in which it moves, and export. Lengths are in centimeters.

When something in a GLB or BVH file is different from what you would expect, a small box on the screen says so. It stays until you press [Close].

## Forms made by code

A box cannot show a monster. For this the AI writes a short piece of JavaScript that adds balls, tubes, boxes and turned forms, and names each part and each joint.

- **When it runs.** Only while the AI adds the form or changes its code. The points it makes are kept in a file of the work named after the form, such as "shape Monster", and every change of the code makes a new file. Opening a work, playing it, drawing a picture, or getting a work from someone else never runs the code.
- **Where it runs.** In the closed sandbox in which AIC runs the logic of plugins (QuickJS). It does not run in your browser.
- **What it cannot reach.** There is no network, no file, no clock and no random number in there.
- **You can read it.** Ask the AI to show the code of a form.

Ask for a few clear features, not for detail. "Round, big eyes, one antenna" makes a better draft than a list of twenty things. Parts have names, so you can click one and change only that.

Forms made with an older version of this plugin keep their points inside the work, which makes every change of a large scene slower. They still work. When the AI changes one, or when you ask it to store the forms in files, it moves them to files (`model.store`, one form at a time). The code does not run again.

For the AI: large forms are slow to draw and make the HTML page larger. A ball or a tube takes the number of points around it, and 8 to 12 is enough for a small part. For hundreds of thin things, such as rain or grass, use one triangle (`tri`) each. Rain that falls is one tall prop with two position keys in the clip.

## When you get stuck

- **The sentence box and [Export] are gone.** The AI is working. AIC shows a yellow bar at the top. They come back when the AI is done.
- **The AI says it cannot change the work.** You hold the turn to edit. This happens after an export, because the new file is added to the work in your name. Press [Done] at the top of the AIC screen.
- **I see nothing, or only the floor.** Click the cut again, or press the first icon. [Reset view] shows the whole scene, so in a large scene everything looks small. To see one thing, pick it and press F.
- **I click and get the rain, or a wall in front.** Use Alt + click to pick what is behind, or pick it in the list.
- **A foot is in the ground, or floats.** The AI sees feet as numbers above height 0. On a hill or on stairs it must compare them with the ground there. Pick the foot and say it.
- **A hand does not reach.** The answer to the AI says how far it misses. Bring the body or the thing closer. Do not bend the arm further.
- **A hand stops short of a form made by code.** The AI measures the distance to a form made by code by the boxes around its parts, not by its surface. Say how much closer it should go.
- **A hand rests on the wrong side of a box.** `pose.reach` with a prop goes to the nearest side. To hold a box with two hands, the AI gives a point on each side, and fixes the box to the chest, so that it stays still while the arms move.
- **Feet slide in a walk.** There is no ready-made walk. Each step needs a key for the body and for both feet when a foot lands, and one in between. The foot on the ground keeps the same place in the world.
- **Something should appear, or change color or size, in the middle of a cut.** Keys hold positions and turns only. Make two cuts and hide the thing in the first, or move it in from outside the picture or from under the floor.
- **A large request is refused.** AIC stops a request after 10 seconds. About 200 operations in one request are fine. For more, the AI sends several requests. A refused request changes nothing.
- **"This browser has no WebGL 2" or 3D pictures are off.** The browser cannot draw 3D, or graphics acceleration is turned off. Turn it on, or use another browser. The list of cuts still works.
- **"This browser cannot make H.264 video."** Open the AIC screen in Chrome or Edge and export there.
- **I cannot make a link to the script.** Only the AI makes links. Pick the cut and say what it belongs to.

## Limits

| What | At most |
| --- | --- |
| Cuts | 200, each with 20 camera keys |
| Characters | 50 |
| Props | 500 |
| Poses | 200 |
| Clips | 100 |
| Keys | 2,000 on one joint or prop in one clip, 60,000 in the whole work |
| Length of a cut or clip | 3,600 seconds |
| Distance from the middle | 10,000 m |
| Models | 100 |
| One form | 20,000 characters of code, 50,000 triangles, 1,000,000 characters of stored points, 100 parts, 100 joints |
| All forms together | 5,000,000 characters of stored points. A detailed monster takes about 60,000 |
| Exported files in the list | 100 |
| Things you can pick at once | 200 |
| HTML page from [Export] | 100 MB |
| HTML page saved by the AI | 100 MB. Forms from an older version of this plugin can take 7 MB of it |

These things are not here:

- fingers, faces and expressions, hair and cloth
- physics. Nothing falls or bumps by itself.
- shadows, see-through materials and pictures on surfaces. There is one light, and a lamp is only a thing with a bright color.
- sound and titles
- bringing in VRM or BVH files

### Importing a game editor scene

In three.js game editor, save **GLB with all LODs** from the Files menu. Open the storyboard for editing, press **Import Preview GLB** and select the file. Each object becomes a separate prop with its position, rotation and scale. Groups with children named LOD0, LOD1 and LOD2 switch by projected size in playback and MP4. Preview GLB still imports the one level it contains. Each level can have up to 100,000 triangles and 1,000,000 characters of stored mesh data.

Pick an existing prop and choose **Link GLB files to the selected prop** to render static GLBs with their embedded image textures, UVs, alpha and LODs. The work stores the original GLB files and the links. The prop keeps its placement and animation keys. To position several files together, give each link a local `offset` and `scale`. Pass `files: null` to unlink them. The editor's HTML export embeds the files for offline playback.

Imported surfaces retain vertex normals, base color, metallic, roughness, emission and clearcoat. The storyboard lights them with its sun and a procedural environment. Set bloom in the light settings to add glow around emissive surfaces. Textures, source animation and game map or physics data stay in the original game asset.

Set a cut's `zoom` to `log` to interpolate long camera moves by ratio. Set `transition` to the number of seconds over which the camera joins the preceding cut. Existing cuts keep their current camera behavior. Prop keys take `scale` and `opacity`. Playback and MP4 include opacity. GLB export includes scale animation and uses LOD0 geometry.

## Credits

The screen and the HTML page draw with Three.js, https://threejs.org, Copyright 2010-2026 three.js authors, MIT License. This plugin is not affiliated with the Three.js project.
