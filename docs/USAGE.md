# Usage

## H3 Image

- **Text to Image** writes a standalone prompt from text, photos, or both. With photos alone, Writer describes one image or combines several into a scene.
- **Image Edit** needs a source photo and an instruction. Add the source first and any references after it. Use the same order in the edit workflow. **Refine** can revise an existing prompt without photos.

For photos, select a vision model. Drag cards to reorder them. Picture tags follow their photos. Open **Settings > System prompts > H3 Image** to edit the writing instructions, or **Official guides** to read the [MiniMax prompt-writing skill](https://github.com/MiniMax-AI/MiniMax-H3-Image/blob/40850901ab938303b5274122b5f305ebc5b75c80/skills/h3-image-prompt-writing/SKILL.md).

## Generate a prompt

1. Open **H3 Prompt Writer** from the floating button or the **Extensions** menu.
2. Select **H3 Video**, choose a [mode](#modes) and add any required media.
3. Set the duration and aspect ratio. Describe the shot in **Creative brief**.
4. Choose a prompt model in **Settings** and select **Generate prompt**.
5. Edit the result if needed, then select **Copy prompt** and paste it into your H3 workflow.

**Generate prompt** does not run your workflow. In T2VA or Reference, use **Actions > Send to canvas** to turn the draft into a separate [H3 Prompt Writer node](WRITER_NODE.md). To add individual media loaders instead, use the [Media panel](#media-panel).

**Single** supports 1 to 15 seconds. If an older draft is longer, Writer keeps its duration until you move the slider or select **Set 15s**. Choose a supported duration before generating, refining or sending it to the canvas. For longer videos, use [Sequence](#sequence).

Drag the handle below **Creative brief** to make room for a longer description. Double-click it to restore automatic sizing.

Use the fullscreen button in the Writer header when you want the workspace to fill the browser. Press Escape to leave fullscreen.

The sun/moon button switches between Dark and Light. The **Aa** button adjusts **Interface Size** from 100% to 125%. These preferences are saved and affect only Prompt Writer, not ComfyUI or exported media.

![Reference mode with a generated prompt](assets/v0.3/reference-workspace.png)

## Modes

| Mode | Input | How the media is used |
| --- | --- | --- |
| T2VA | Creative Brief only | Writer builds the full audiovisual timeline from text |
| I2VA | One opening image | `<Picture 1>` is the first frame |
| FL2VA | Opening and closing images | `<Picture 1>` is the first frame and `<Picture 2>` is the last frame |
| L2VA | One closing image | `<Picture 1>` is the last frame |
| Reference | Up to 9 images, 3 videos, and 3 audio files; 12 files total | Each active file can provide a specific subject, setting, motion, camera, style, or sound role |

Duration and aspect ratio become part of the request. The generated text remains editable before you copy it.

### Working tabs and local recovery

In **H3 Video > Single** or **H3 Image**, select **+** for a blank tab. To keep the same references and try a different camera move, select **Duplicate tab** from the tab menu. The copy keeps your drafts, scene settings, media order and applied edits.

Double-click a tab name to rename it. When the tabs no longer fit, use the arrows beside the tab count or select the count to search by name or mode. Shift-click an arrow to jump to the first or last tab. With a tab focused, use Left, Right, Home or End.

The tab menu can clear media, prompts or both for the current mode. Hover over a tab or focus it to show the **×** button. You cannot close the last tab or one with a request in the queue. **Undo** is available for 15 seconds after closing or clearing a tab. If you have already made other edits, Writer restores a separate copy.

Reopen Writer at the same address with the same browser profile and ComfyUI user. Wait for uploads to finish and select **Apply** in the Media Editor before leaving. If a file is missing, select **Replace** on its card. If Writer shows **Changes not saved**, keep the tab open, check free space and permissions, then select **Retry**.

### History and Saved

Select **History** next to **Generated prompt**. Search by name, prompt, brief or file name. Writer remembers which list you opened last. Select **Back to editor** to return.

- **Recent** keeps the last 50 successful generations and revisions across H3 Video and H3 Image. Each workspace shows its own results. A completed Sequence run adds one entry containing all its prompts; Music 3 uses its own editor.
- **Saved** keeps the copies you name. In the editor, select **Save work** next to **Copy prompt**, enter a name and select **Save**. This saves the brief, prompt, media and scene settings for the current mode. You can save before generating.

Choose **Brief only** to save just the text of your brief. Later, open the entry and select **Use brief** to try it with different media. Your current prompt and files stay in place.

In **Sequence**, **Save work** and **History** work the same way. **Save work** stores the full sequence: brief, Sequence and Outline Instructions, storyboard automation settings (including the total-duration target and auto-run toggle), output and copy format, duration range, maximum scene count, every chunk with its direction and direction provenance/lock, prompt and prompt provenance/lock, directives including scene frame anchors, KEEP lock and chunk history, any read-only **Plan preview**, plus First, Last and all reference assignments. **History** shows one Recent entry per completed Sequence run; failed, cancelled or attention runs are not added. Recent entries omit the transient **Plan preview**. Opening an entry restores the sequence in a new tab, and missing media is marked the same way as in Single. **Brief only** is not offered for a sequence. The book-level **Templates** library is not part of sequence state, Save work entries or History entries.

To reopen a complete entry with its media, select **Open in new tab**. To copy the text instead, use **Copy prompt** or **Copy brief**.

To delete an entry, select its trash icon, then **Delete**. Escape cancels. **Clear Recent** in the **…** menu clears only the current workspace's recent results. It leaves Saved and your tabs alone.

### Writer queue

While Writer generates or refines a prompt, switch to another tab and select **Add to queue**. Writer handles one request at a time using the model, settings and references you chose for each. This queue is separate from ComfyUI's workflow queue.

The result goes back to its tab. If you changed the draft, media, duration or aspect ratio in the meantime, look in **History > Recent**. Writer keeps your newer edits.

Return to the tab and select **Cancel** for an active request or **Remove from queue** for a pending one. Wait for the queue to finish before using Sequence or Music 3. Finish or cancel pending API requests before switching connections. Writer marks interrupted requests after a restart but does not send them again.

### Save and load text drafts

Use **History > … > Save text draft** or **Load text draft** in Single or H3 Image. In Sequence, use **Actions**.

The JSON file includes the text, writing instructions and scene settings, but no media files, models or credentials. Sequence also keeps chunk directions and their provenance/locks, prompt provenance/locks, duration range, maximum scene count, text-based scene directives, output format, copy formatting, Outline Instructions, storyboard automation settings (including the total-duration target and auto-run toggle), KEEP locks and any read-only **Plan preview**. Per-scene frame anchors are media bindings and are omitted; reassign them after loading, using the media names listed in **Technical details**. The book-level **Templates** library is not included in a text draft.

Select **Load draft** to open the file in a new tab. Single drafts also restore the matching instructions in Settings. Use the file names and Sequence assignments in **Technical details** to reattach the right files before generating.

## Sequence

Choose **Sequence** to write several H3 prompts from one Creative Brief. Add chunks and set their durations within a configurable 1–15 second range (default 1–15). **Chunk duration range** sets the minimum and maximum; changing it clamps existing chunks and updates the new-chunk slider and chunk steppers. **New chunk duration** applies to the next added chunk. **Maximum scenes** sets a configurable scene guard (default 24, allowed 1–100); **Add chunk** and duplicate stop at that limit, and drafts and backend validation enforce the same 100-scene hard cap. An old saved sequence with more scenes raises its maximum to match its current count. On first use, a short example fills Creative Brief while chunk prompts stay empty. Edit or clear it; saved edits and empty briefs stay as you left them. The sequence keeps its own draft. It does not join videos, connect a workflow, or assume how you will use the chunks.

Each chunk header shows its global start–end range and its duration, and the sequence header shows the total. Move a scene up or down to reorder it; move, duplicate and delete keep chunk ids, prompts, directives and media assignments, and clear start anchors that are no longer valid. **Duplicate** inserts a copy after the source with a fresh id and reset undo/redo history. Bulk controls set every chunk to one lasting value clamped to the active range, clamp all existing durations to the range, or scale all durations proportionally to a target total when that total is reachable within the range.

For a multi-chunk operation, Writer makes one internal semantic planning call to allocate development and intended ending states for the requested chunks. It then makes one generation call per requested chunk, in order. A sequence with only one chunk skips planning. The planner's per-scene allocation is also shown in the read-only **Plan preview**: each planned scene lists its progression and intended ending before and after its prompt is written. The preview is ephemeral in the workspace and clears when the next non-outline generation starts; tabs and automatic **History** Recent entries never keep it, while explicit **Save work** and a text draft do. Official output is a full standalone MiniMax H3 prompt, with its own scene description and local `[Shot 1]` numbering. Compact output is a standalone descriptive video prompt in natural language.

The brief and explicit instructions govern intent. Current media and visible prompts, including manual edits, supply scene evidence. The planner reads your original brief, Chunk Direction and objective chunk boundaries. The planning stage interprets timing in your own words; the optional Storyboard outline adds the narrow explicit-time check described below. The temporary plan distributes events, speech, atmosphere, or sustained activity. It does not require a new action at every boundary or invent a conclusion for an open-ended brief. Each writer continues the actual preceding ending and considers any following accepted opening. Planning is rebuilt for each operation. **Sequence Instructions** lets you adjust shared writing directions. No camera moves or cuts are requested unless you ask for them; added behavior stays modest and consistent with the brief.

### Output format

Open **Sequence Instructions** and choose **Official** or **Compact** below the textarea. Official is the default and follows the full Base/Reference structure. Compact receives its own writing contract, not the official Base/Reference guide. It writes a standalone natural-language description, then two required fields:

```text
A complete description of the scene and action.

overall_soundscape:
Brief, scene-grounded audible sounds.

non_diegetic_music:
N/A
```

Sound stays modest and natural. When you request music, the music field briefly describes it. Without a music request, or when you ask for no music, it stays `N/A`. Useful media literals and local timing remain available.

Both formats share the same brief, media, planner, Chunk Direction, continuity and Generate/Refine behavior. Switching format affects future generations. It does not convert existing prompts or overwrite custom instructions. Restore default resets instructions for the selected format. Compact checks its description, sound fields, media labels and local timing. Missing sound content is not invented by format correction. A format correction cannot rewrite the scene.

### Duration statement

Every newly generated or refined chunk states its local duration in the narrative. Official places the canonical `Duration: 8 seconds.` immediately after `[Shot 1]`; use `Duration: 1 second.` for a one-second chunk. Compact places it at the start of the description, or immediately after an opening `[Shot 1]` when the description begins with one. Existing prompts are never rewritten. A missing or wrong statement receives the one format correction and then the normal attention marker. Custom Sequence Instructions can change writing guidance but cannot remove this requirement.

### Scene directives

Each chunk has **Scene directives** with checkboxes for common constraints: **Opens on the last frame of scene N** (choose an earlier scene; the previous chunk is the default), **Static camera**, **Single continuous shot**, **No spoken dialogue**, **No non-diegetic music**, **No on-screen text** and **End on held pose**.

Each chunk can also carry optional **Scene first frame** and **Scene last frame** anchors chosen from ready images. These `frame_anchor` directives attach a specific image to that chunk's First or Last frame role and do not replace the global **First** and **Last** assignments in **Sequence media**. A global First applies only to the opening chunk and a global Last only to the final chunk; those boundaries take precedence, and assigning a global frame or moving/deleting scenes clears any scene anchor that conflicts with the new boundary and shows a notice. Each chunk's request derives its mode and alignment requirement from its effective roles, including scene anchors; a scene Last frame also makes the writer match that image at the chunk's end. Scene anchor images must be ready images; missing or non-image assignments are rejected. Text-only start anchors remain the default.

Directives apply only to their chunk. Writer adds them as mandatory constraints to both the planning call and the writing call for that chunk. A start anchor is a text continuity instruction: for the previous chunk it uses the normal predecessor context, and for an earlier non-adjacent chunk Writer includes a bounded excerpt of that scene's accepted prompt and its final-state note when available. Writer writes prompts and does not generate video or extract frames, so the start anchor does not attach a last-frame image; use a scene frame anchor when you want an actual image at a boundary.

Directives are stored as structured data, not prose, so they survive drafts, Save work and History. Text drafts keep only the text-based directives; scene frame anchors are omitted because they are media bindings. A start anchor refers to a chunk, so deleting that chunk clears the directive and shows a notice. A directive whose request contradicts the chunk's own Chunk Direction is refused before generation: a cut or transition request against **Single continuous shot** or a start anchor, and a camera-movement request against **Static camera**. Negated wording such as "no cuts" or "no camera moves" is not a conflict. Single continuous shot is also checked on the generated prompt: extra shot headers are rejected and the chunk shows attention.

### Storyboard

The optional **Storyboard** section under Creative Brief plans the scene sequence before you generate prompts. It is collapsed by default and every automation toggle starts off. With all toggles off, **Generate sequence**, **Regenerate sequence**, **Refine** and ordinary Sequence behavior stay unchanged, and no outline call is made.

Before planning, open **Outline Instructions** next to **Sequence Instructions**. Outline Instructions guide only the storyboard stage; Sequence Instructions remain the writing prompt, and the two are saved independently. **Restore default** resets Outline Instructions without touching Sequence Instructions or the selected Official or Compact format.

In **Storyboard**, choose what the outline should decide. **Scene structure** keeps the current scenes, requests exactly N scenes, or requests a min–max range (default 2–8; at most 12 scenes when AI chooses the count). **AI durations** picks whole-second durations inside the current **Chunk duration range**. **AI directions** writes each new scene's direction from the Creative Brief. Each toggle changes only its part: with AI directions off, the outline writes no directions, so new chunks start empty unless you type one in the review; with AI durations off, a new chunk keeps the current slot duration for Keep structure or uses the default new-chunk duration.

With **AI durations** on, set an optional **Total duration target** in whole seconds from 1 to 1500 (leave it empty for none). The target is the exact total of all scenes, including KEEP scenes, after planning and after any review edits. Writer checks that the target is reachable from the current structure, the active Chunk duration range and the fixed KEEP scenes; when it is not, **Plan storyboard** is disabled with the reachable totals (an interval, or a list when the allowed scene counts leave gaps), and the backend rejects the same settings. Without AI durations, the target shows a blocker asking you to turn AI durations on. A reachable target is included in the outline contract and request (`target_total_seconds`); the review header shows the target, and an outline or review whose total differs from the target is refused without applying anything. A target below an explicit event time in the Creative Brief fails as a timing conflict.

**Auto-run outline without review** is an explicit toggle that starts off. It applies only to the global **Generate sequence**/**Regenerate sequence** action (button and Ctrl/Cmd+Enter) while at least one Storyboard automation control is active. When it is on, Generate plans the storyboard under the same request lease, Cancel control and progress states as **Plan storyboard**. If planning is blocked, the action fails with the blocker reason and makes no request; an outline failure or cancellation stops without generating prompts. On success, Writer applies the outline immediately using the same KEEP, Apply and warning rules as the review (no review panel is shown), shows the apply notice, recomputes what generation is needed and then generates the prompts. With every Storyboard automation control off, or with the toggle off, Generate behaves as before. Per-chunk Generate/Refine and the manual **Plan storyboard** button never auto-run; **Plan storyboard** always opens the review.

A scene is **KEEP** when it has a non-empty prompt, a locked non-empty direction, or its KEEP lock is on. Planning uses KEEP scenes as fixed evidence and counts them toward the target. When KEEP scenes exceed the chosen exact count or range maximum, **Plan storyboard** is disabled with the reason shown. The KEEP lock protects a scene from Storyboard Apply; it does not change Generate, Regenerate or Refine behavior. Field locks are separate: a locked prompt is skipped by generation, and a locked direction also marks the scene as KEEP. The configured **Maximum scenes** also bounds storyboard planning and Apply: when the chosen exact count or range maximum exceeds it, **Plan storyboard** is disabled with the reason shown.

**Plan storyboard** runs under the same request lease and **Cancel** control as generation, streaming **Preparing…**, **Planning storyboard…** and **Checking…**. The outline must be strict JSON with only a `scenes` list: `{"keep_id":"…"}` preserves a KEEP scene, and `{"duration":N,"instruction":"…"}` adds a new scene. New entries may include only the parts enabled by the toggles. Unknown or duplicate keys, missing or extra fields, a wrong scene count, out-of-range durations, unknown, duplicate or non-KEEP ids, or changed KEEP ordering fail with an error. There is no repair pass and no silent fallback; a failed outline changes nothing. **Regenerate** is the explicit retry.

A successful outline opens a review panel. It shows KEEP badges, duration steppers clamped to the duration range, editable direction textareas for new scenes, and a warning listing current chunks, start-anchor directives and boundary scene frame anchors that Apply would drop or clear. Boundary scene frame anchors are cleared when the global First/Last takes precedence on the new opening or final scene. Nothing is applied automatically. **Apply to sequence** keeps every KEEP scene, its prompt, direction, field locks and directives, creates fresh empty chunks with new ids for the other scenes, and drops unlocked current chunks. New chunks start with an empty prompt, and an empty direction when AI directions are off. AI-written directions are marked as AI and unlocked; a non-empty direction you write or edit in the review is marked manual and locked. Apply recomputes the global timeline from the applied durations; later generated prompts use those chunk durations and state them with the duration statement. Existing prompts are never rewritten. **Discard** closes the review without changing the sequence.

If the Creative Brief contains explicit absolute sequence times — `MM:SS` or `MM:SS.mmm`, whole or fractional `seconds`/`sec`/`s`, `minutes`/`min`, or compound phrases such as `1 minute 30 seconds` — the applied storyboard's total duration must cover the latest such time. When the chosen count and duration settings cannot reach it, planning fails with a timing conflict message instead of shortening the timeline or shifting events earlier. Review edits are checked again before Apply, so shortening the review below a required time is refused. This is a narrow deterministic check of explicit time wording, not a general semantic interpretation of timing; the planner and writer still interpret other timing descriptions in your own words.

Automation settings (including `totalSeconds` and `autoApply`), Outline Instructions, KEEP locks, field locks, whether a direction or prompt came from AI or from you and maximum scenes are stored in the sequence draft, **Save work**, **History** and text drafts. A **Plan preview** is kept only by explicit **Save work** and text drafts, not by tabs or automatic Recent entries. AI-filled directions no longer disable automatic continuity planning, while manually written directions still do when every chunk has one. Editing a chunk direction in the workspace marks it as manual. The book-level template library is stored with the Writer book and is not part of sequence state, text drafts or History entries.

### Templates

The collapsible **Templates** section in the Sequence panel stores reusable story and prompt templates with scene-count defaults. Writer includes three built-in templates — **Character vignette** (exact 3 scenes), **Product showcase** (exact 4 scenes) and **Ambient journey** (range 3–6 scenes) — and lets you save the current sequence as a custom template (up to 50 custom templates; names up to 80 characters; brief and instructions up to 32,000 characters). A template bundles the Creative Brief, Sequence Instructions and scene-count defaults (`structure`, `count`, `min`, `max`). **Apply template** sets those three parts while leaving AI durations, AI scene directions, the total-duration target and the auto-run toggle unchanged. Applying a template that would replace a non-empty differing Creative Brief or Sequence Instructions asks for a second confirmation click; changing the selection or another action cancels the confirmation. Custom templates can be deleted with the same two-step confirmation. Templates are stored in the Writer book, shared by sequences in that book, and are not included in text drafts, **Save work** entries or **History** entries.

### Media and guides

| Assignment | Scope |
| --- | --- |
| First | Opening frame of the first chunk only |
| Last | Closing frame of the last chunk only |
| Scene First / Scene Last | Optional first or last frame attached to one individual chunk; global First/Last take precedence at sequence boundaries |
| Reference | Shared references, with additions or exclusions for individual chunks |

In Official format, Writer selects the guide for each chunk's effective media. With references, it uses the official Reference guide. Otherwise it uses the official Base guide: T2VA with no frames, I2VA with a First frame, L2VA with a Last frame, or FL2VA with both, using the chunk's global and scene frame assignments. Global and scene First/Last frames can also accompany references. Uploading a file does not assign it automatically. The Reference summary starts with an official task prefix. For example, `[keyframe completion + reference generation]` is correct when a frame anchor and an appearance reference are supplied. Keep this prefix.

In the shared brief, use **first frame**, **last frame**, and **reference 1**. In a chunk field, use the tags shown for that chunk. Tags such as `<Picture 1>` are local to each request and can refer to different files in different chunks. The planner reads text and assignment roles; prepared images and video contact sheets go to the chunk writer. Describe audio roles in text, as in Single mode.

### Timing and edits

Chunk ranges show global sequence time. Prompt timestamps start at zero within each chunk. For example, an event at global 25 seconds belongs at local `00:05.000` in a chunk covering 20–30 seconds. Write global event timing in the shared brief and local directions in **Chunk Direction**.

Chunk prompts, directions and their prompt history follow each reference when its number changes. A removed tag becomes `<Missing Picture 1>`, for example. Replace it or remove it before using the text again.

**Chunk Direction** affects that chunk when generated or refined. **Generate sequence** fills empty chunks and retries prompts that need attention. Other prompts stay unchanged. Once all chunks are usable, **Regenerate sequence** rewrites them. Use a chunk's **Generate** or **Regenerate** to write only that chunk. **Refine** uses its current edited prompt, revision instruction, shared brief, directions, effective media, and existing neighbors. It rewrites only the selected chunk. Editing an earlier chunk does not automatically rewrite later chunks. A new non-outline generation clears the previous **Plan preview** when it starts.

Every direction and prompt shows an **AI** or **Manual** provenance badge. Editing a field by hand marks it manual and, while it is non-empty, locks it; clearing the field unlocks it. Use the field's lock control to lock or unlock a non-empty field explicitly. Generated output never overwrites a locked prompt. **Generate sequence** and **Regenerate sequence** skip locked prompts and show a warning naming the skipped count; a locked chunk's **Regenerate** or **Refine** control is disabled, and direct requests are refused. Unlocking a prompt allows AI to replace it again. Prompt Undo/Redo keeps each version's provenance and locks a restored manual prompt while leaving a restored AI prompt unlocked. Sequences and drafts saved before 0.7.0 have no stored provenance metadata and load as Manual and unlocked; lock fields you want to protect before regenerating.

### Reading and copying

Edit prompts in place or use **Reader** for a compact view. Official uses Single mode colors for H3 sections, subjects, media tags, shots, timing, and dialogue. Compact highlights `<Picture N>`, `overall_soundscape:` and `non_diegetic_music:`. Highlighting is a reading aid, not a validation result; copied text stays plain. A chunk's copy button copies its prompt. **Copy All** copies nonempty prompts in sequence order. If a chunk needs attention, fix it first; individual Copy remains available. Reader keeps the same attention indicator. **Default** separates them with blank lines. **Custom** applies a chunk template and a separator without changing the saved prompts.

Templates support `{prompt}`, `{index}`, `{start}`, `{end}`, and `{duration}`. Times are global seconds. Try **Divider**, **Time ranges**, **Numbered**, or **Chapters**. The separator field displays escapes such as `\n\n---\n\n` visibly; copying turns `\n`, `\r`, `\t`, and `\\` into their literal characters. This is template formatting, not a regular-expression engine.

### Limits and failures

Planning improves continuity but does not guarantee natural pacing or exact visual fidelity. Some models still stretch a short action across chunks. Review the boundary states, reference tags, and timing before using the prompts. Clear directions help when a brief provides too little action for the requested duration.

A structurally invalid plan stops generation with an error. There is no fallback or hidden semantic repair. Lossless cleanup removes a complete outer Markdown fence and normalizes unambiguous local timestamp typos such as `05:000` to `00:05.000`. A value like `05:00` is normalized only when the chunk duration leaves one plausible in-range time, such as five seconds in a ten-second chunk. It never invents sections, moves events, or rewrites dialogue. Format-specific checks reject incomplete required content, invalid local shots or timestamps, unavailable media labels, a missing or wrong duration statement, violations of the Single continuous shot directive, and missing required frame anchors, including scene frame anchors. It checks syntax and media contracts, not story quality.

For Official image-only Reference inputs, Writer corrects impossible video/audio task labels from the assigned media roles. This changes only task metadata. Writer allows at most one format correction per chunk with the same writing contract and media. Compact correction can remove stray official headings while preserving description and sound content. A correction may add or replace only the canonical duration statement; any other narrative change is rejected. It does not change the plan or intentionally rewrite scene content. Ambiguous timing and missing content are left for review.

During generation, chunks show Queued, Generating, Checking, or Repairing. Each completed prompt replaces its previous version, which stays in Undo/Redo. Cancellation or an error leaves unfinished chunks unchanged. While a Sequence operation is running, the Single/Sequence selector and workspace switches are locked; use **Cancel** or wait for the run to finish before leaving Sequence. A failed format check keeps the model output with a small orange attention icon. Hover, focus, or select it for an explanation and a suggested fix. Regenerate, Refine, or edit that prompt directly. Manual edits clear the warning from the previous model output. Runtime and planning errors remain visible until dismissed. Longer prompts, references, and planning context can exceed the model's context limit. See [Sequence troubleshooting](TROUBLESHOOTING.md#sequence-stops-or-repeats-an-action).

## Music 3

Music 3 is a separate workspace for the MiniMax Music 3 model. It writes structured music captions and does not generate H3 video prompts.

Describe the intended sound, vocals, mood, arrangement, and production in **Music Brief**. **Lyrics** is optional. After generation, copy **Generated Caption** to the workflow **Caption** input and pass the original **Lyrics** to the workflow **Lyrics** input.

Use **Refine** under Lyrics to create Lyrics from an empty field or rewrite the current text. Write one instruction for either task. **Use Music Brief** is on by default, so the request can follow the current brief. Turn it off when only the Lyrics and instruction should be sent.

Lyrics change only after a complete response. Cancelling or receiving an error keeps the current text. After a successful request, **Remove generated** returns an empty Lyrics field when the request started empty, while **Restore previous** returns the earlier Lyrics after a rewrite. The instruction stays in the Refine block so you can adjust and reuse it.

Caption Refine uses the current Music Brief, current Lyrics, current caption, and refine instruction. It does not use an older saved copy of the brief or Lyrics.

Music 3 keeps its own saved Music Brief, Lyrics, and edited caption. Open **System prompt** to edit two separate profiles: **Caption** for structured captions and **Lyrics** for creating or rewriting Lyrics. A custom prompt replaces that profile's complete built-in prompt. **Restore default** returns only that profile to its built-in prompt.

## Writing a useful Creative Brief

Write what should happen in ordinary language. You do not need to reproduce the official H3 prompt format. Writer builds that structure for you.

Single and Sequence Creative Briefs have no character limit. The full request must still fit the model context, including guides, media, and room for the answer. Music Briefs keep their separate 2,000-character limit.

A useful brief usually says:

- what happens in the video;
- which reference supplies each important detail;
- what must stay unchanged;
- any exact dialogue, visible text, music, or sound;
- which details from a reference must not transfer.

### T2VA example

T2VA has no media, so describe the scene, action, camera, and sound directly:

```text
A tired baker opens a small street bakery before sunrise. Use one continuous slow push-in as he places the first loaf on the counter and says, "First batch of the morning." Quiet street ambience, wooden shutters and a single doorbell. No background music.
```

### I2VA example

The uploaded image is already the opening frame. Describe what happens next instead of restating every visible detail:

```text
Continue naturally from <Picture 1>. The woman notices a paper boat floating past her feet, follows it along the wet pavement and kneels to pick it up. Keep her appearance, clothes and the evening lighting unchanged. The camera slowly pulls back without a cut.
```

### Reference example

Assign a clear role to each file when several references are active:

```text
Use <Picture 1> for the character's face and hair. Use <Picture 2> only for clothes and <Picture 3> for the rainy tram-stop setting. Use only the slow lateral camera movement and pacing from <Video 1>; do not copy its performer, clothes, background, lighting or audio. The character waits alone, notices an approaching light and turns into the wind. End on a quiet close-up.
```

The roles can be short. Phrases such as `use for appearance`, `clothes only`, `background`, `movement only`, `camera motion only`, and `keep the visible text exactly` are enough when the intent is clear.

Every active picture and video in Reference mode belongs to the request. It does not need to become a main subject, but Writer expects the generated prompt to account for it. Uploaded audio remains available in the manifest without automatically becoming part of the prompt. During Generate, an exact canonical tag in the Creative Brief, such as `<Audio 1>`, makes that audio reference required.

### Audio example

Prompt models do not hear the audio file, so describe what should be taken from it:

```text
Use <Audio 1> as the full soundtrack: slow solo piano with three soft notes followed by a long pause. Use <Audio 2> only as a reference for the narrator's low, breathy voice. Do not copy any words from it.
```

Include a transcript when exact speech or lyrics matter. Writer preserves user-supplied dialogue and visible text rather than asking the prompt model to guess them.

## Images and video

Images are sent to the selected multimodal model in reference order. Reordering Reference media updates the tags in the brief and prompt to keep them attached to the same files. A temporarily ineligible asset reserves its tag until it becomes eligible again.

In Reference mode, select **Replace** on an asset card or drop one new file on the card. The new file keeps the same position in the list. It can be a different media type, so check any Picture, Video, or Audio tags in your brief after replacing it. Dropping several files on a card adds them to the end of the list instead.

Single Reference labels follow the current order of ready media within each type. Deleting or reordering media updates the labels and matching tags in the Single Brief, prompt, and Refine text. Same-type replacement keeps its slot. References to removed or unavailable media become tags such as `<Missing Picture 1>`; replace or remove them before Generate or Refine. Sequence keeps its separate chunk-local labels.

For video, Writer prepares an ordered contact sheet. Open a video card to inspect **What the model sees** and choose the available frame-sampling options. The contact sheet still represents the same `<Video N>` reference; it does not create extra `<Picture N>` tags.

Local providers and remote API providers use the prepared contact sheet instead of the original encoded video stream. API providers can receive the derived sheet, but not the original video bytes.

## Media Editor

Open a picture or video card to edit it. Crop pictures, trim or crop video, and inspect the applied result in **What the model sees**. For video, you can also download the current frame or add it as a new Picture.

For a video with audio, select 2-15 seconds and use the **Extract audio** icon next to **Add current frame as Picture**. Writer downloads a WAV file and adds it as an Audio reference, keeping the video unchanged. This uses the current trim selection without requiring Apply. Connect the WAV separately in H3. Writer does not analyze its sound; describe its intended role in the Brief.

Edits stay in the editor until you select **Apply**. **Reset edits** returns the draft to the original media; Apply saves that reset. Closing with unapplied changes lets you keep editing or discard the draft. The original file is preserved.

Long clips can stay in Media with **Trim required**. Trim them to 2–15 seconds and Apply before using them as H3 Reference inputs.

## Media Composer

In Reference mode, open **Actions > Compose** to combine existing pictures and video contact sheets. Use Auto or a column layout, then move and resize items as needed. You can add captions and choose the canvas shape and output size.

**Add as Picture** adds the collage as a new, independent Picture. You can also download or copy the PNG. Later changes to the source media do not update an existing collage.

## Media panel

Open **Media panel** from the Writer header or **Actions > Media panel**. It floats over the workflow without blocking the canvas. Drag its header to move it; the position is saved. Opening Writer temporarily hides the panel, and closing Writer brings it back.

Drag media to empty canvas to create a Load Image, Load Video, or Load Audio node. Drop onto a compatible loader to replace its file without changing its connections. Supported targets are ComfyUI's **Load Image**, **Load Image (as Mask)**, **Load Video**, **Load Audio**, and Video Helper Suite's **Load Video (Upload)**. Other nodes are left unchanged.

Each drop uses the original file or its latest Applied edit. Unapplied drafts and video contact sheets are not transferred. Media marked **Trim required** can still be transferred. Later Writer edits do not update existing loaders; drag again when you want the new version.

Transferred files are stored in `ComfyUI/input/prompt-writer`. Reusing unchanged media reuses the file. If there is no media, Writer shows **Add media first**.

## Audio references

Prompt models do not receive audio bytes. Audio remains a typed `<Audio N>` reference in the request manifest. State its intended role in the brief:

```text
Use <Audio 1> as the full soundtrack.
Use only the rhythm of <Audio 2>; do not copy its voice.
```

Include any transcript, voice description, music style, rhythm, or sound detail that the prompt needs.

Uploading audio alone does not require its tag in the generated prompt. During Generate, only an exact canonical mention such as `<Audio 1>` in the Creative Brief makes that audio reference required. Text without a canonical tag has no structural reference meaning to Writer; the prompt model still interprets its natural-language meaning.

## How Reference mode keeps track of media

Every active picture and video is expected to be accounted for with its exact `<Picture N>` or `<Video N>` tag. Uploaded audio tags are allowed only when they exist in the current manifest. Generate requires the audio tags used in the Creative Brief. Refine preserves audio tags already present in the current prompt unless the revision instruction contains that exact tag.

Use **Insert reference** beside **Refine** to add a current subject, picture, video, or audio tag at the caret in the Creative Brief, Generated Prompt, or Refine instruction.

In Single mode, Writer checks the required format and exact media tags after generation. A valid prompt is returned without being rewritten. If a visual reference tag is missing, Writer can make one correction using the same prepared media. If the correction does not pass the check, Writer keeps the original prompt and shows a warning instead of hiding the problem. Sequence uses its own bounded contract correction and per-chunk attention behavior described above.

## Refine

This section describes Single mode. For chunk revisions, see [Sequence](#sequence).

Select **Refine** to rewrite the current prompt from a short revision instruction. Refine uses the currently selected provider and model. It keeps the current task context and media manifest, and uses the prompt visible in the editor, including manual edits. A normal Refine request does not attach prepared image or video payloads again. After a successful rewrite, you can restore the previous prompt.

In Reference mode, Writer preserves an existing audio reference when its exact `<Audio N>` tag is absent from the revision instruction. When the instruction contains that tag, the reference is mutable for this revision: the prompt model decides from the instruction's meaning whether to add it, keep it, change its role, or remove it. The audit accepts either presence or absence and a format-repair pass preserves that decision instead of restoring the previous reference inventory. The next Refine pass uses the resulting current prompt as its audio-reference baseline; the original Creative Brief does not independently restore a tag removed by an earlier revision.

Any canonical reference tag used by the Creative Brief or revision instruction must exist in the current media manifest. A revised prompt containing a tag outside that manifest is rejected by the audit.

Reference video and audio clips must be 2 to 15 seconds long. An audio-only Reference manifest is not valid; add at least one image or video. Each uploaded file is limited to 1 GB.

## Thinking

For Direct GGUF and compatible Ollama models, the **Thinking** switch asks the model to use a larger reasoning budget. Auto context plans for the assembled input, reasoning, and final answer rather than silently shrinking Thinking to save VRAM.

For Direct GGUF models with measured memory profiles, Auto can use a smaller context when the recommended size exceeds free VRAM and the full input estimate, reply budget and safety margin fit. It keeps manual settings and never reduces the budget or shrinks a running Sequence. When the GGUF header provides enough information, Runtime shows an approximate size for weights, the selected vision projector and the full-attention KV cache. Auto shows an example at the recommended context. Actual VRAM use varies with the request, offloading and runtime buffers. This hint never blocks loading.

Direct disables Thinking when a manual context is smaller than 16K. Gemma offers 8K, 16K, and 24K presets. Supported Qwen models offer 16K, 24K, 32K, and 48K presets. Direct also accepts an exact Custom Context. Writer counts Qwen input tokens before loading the full model. In Direct Advanced settings, Generation budget can stay on Auto or use a preset or Custom token limit. Reasoning effort appears only when the selected GGUF template declares supported values. Ollama shows the switch only when the model reports Thinking support. API providers manage reasoning separately. Gemini exposes **Minimal**, **Low**, **Medium**, and **High** in API Settings.

If a model still cannot complete Thinking, Writer reports the fallback. It does not present a standard-mode retry as though the full Thinking request succeeded.

## Saved settings and drafts

Writer saves stable preferences in the browser used to open ComfyUI:

- mode, duration, and aspect ratio;
- selected provider and available model preference;
- Direct Context, KV, Generation budget, and reasoning effort preferences;
- Ollama host and the selected model tag for each host;
- External URL and optional Model ID;
- API preset, URL, model ID, Gemini Thinking level, and Custom capabilities;
- custom instructions for Standard, Reference, H3 Image, Music 3 Caption and Music 3 Lyrics.

It never saves API keys. If a saved model no longer exists, discovery falls back without treating the missing model as a fatal error.

Each H3 Video tab also keeps its Sequence (including field locks and provenance) and media assignments. A live **Plan preview** is not restored after reload unless you saved it with **Save work** or a text draft. Music 3 keeps its Music Brief, Lyrics and caption. Writer can import drafts from older versions, but you need to reattach media from those sessions.

Open **Settings > Local data** to check how much space Writer uses. Under **Node media**, **Copy path** copies `input/h3_writer_media`, relative to your ComfyUI folder. **Clean unused** removes unused copies after confirmation. It keeps files used by open tabs, History, queued requests and Undo.

Writer stores your tabs, History and media under `__h3writer` in the ComfyUI user directory. The browser keeps the link to your data. Changing ports, switching browser profiles or clearing site data can make the old tabs and History unavailable. Keep your original files and back up important work separately.

If another window saves first, Writer keeps that version and its media. When Writer says it kept your text, reload the same browser tab and choose **Open copy**. Reattach media to the copy. For Music 3, choose **Save text** instead.

To reset the drafts in the active tab, open **Settings > System prompts > Restore default drafts** and click again within five seconds. This leaves your media, other tabs, saved entries and custom system prompts alone.

## System prompts

Open **Settings > System prompts** and select a profile:

- **Standard** for T2VA, I2VA, FL2VA and L2VA.
- **Reference** for video with reference media.
- **H3 Image** for Text to Image and Image Edit.

Select **Save** to use your instructions with any provider. **Reset to default** restores the selected profile. Editing the system prompt does not replace the official MiniMax guide.

New [H3 Prompt Writer nodes](WRITER_NODE.md) also use the Standard or Reference instructions you saved in this browser profile. Unsaved edits do not affect **Generate now** or **From brief**.

Music 3 has a collapsed **System prompt** control in its workspace. It contains separate **Caption** and **Lyrics** profiles. The collapsed row shows **Custom** when either profile has an override. These prompts apply through the selected provider in the same way as the H3 profiles.

**Sequence Instructions** are edited in the Sequence workspace, not in Settings. The default instructions ask for the duration statement; **Restore default** resets them. Custom Sequence Instructions can change style and guidance, but they cannot remove objective checks such as the duration statement, required sections, local timing or scene directives. **Outline Instructions** are edited in the same workspace and used only by **Plan storyboard**; restoring their default leaves Sequence Instructions and the selected output format unchanged.

## Lifecycle controls

- **Free ComfyUI VRAM** releases workflow models loaded by ComfyUI while preserving cached node results. It is separate from the prompt model.
- **Unload Ollama** releases an idle Ollama model retained by Writer.
- **Unload Direct** releases an idle Direct GGUF model.
- **Cancel** stops the current Writer request.
- **Stop & unload** cancels an active Direct or Ollama request and forces that prompt model to unload at the next safe point.
- **Prompt models · N** groups unload actions when more than one Writer-managed local prompt model remains resident.

**Keep model loaded** applies to Direct, Ollama, and verified External llama.cpp routers. It is off by default. Single-model External servers and API providers only use **Cancel** because their lifecycle is server-managed.

**Auto VRAM** is an optional ComfyUI-only control for Direct GGUF, local Ollama, and External llama.cpp. Before Writer starts, it asks an idle ComfyUI to unload workflow models and waits for the release to be confirmed. Before ComfyUI Queue continues, it stops and unloads a Writer-managed Direct or local Ollama model and confirms that it is no longer resident. Verified External routers also unload the exact selected model before Queue and confirm its state; single-model External servers receive only the before-generation step. Writer generation does not start if ComfyUI is busy or its release cannot be confirmed. Ordinary ComfyUI Queue is best-effort: cleanup failure or timeout shows a warning but does not block Queue. The control is off by default and is not shown in Standalone.

Provider setup details are in [Choose a provider](PROVIDERS.md). Error-specific steps are in [Troubleshooting](TROUBLESHOOTING.md).

### Desktop notifications

Open **Settings > Preferences**, enable **Desktop notifications** and allow browser
notifications. Writer notifies you when a request finishes or fails while its tab
is hidden. Sequence sends one notification per run. Cancelled requests stay quiet.
This works in ComfyUI and Standalone where the browser supports notifications.
Keep the page open; browser and system notification settings still apply.
