# Changelog

## 0.8.2 - 2027-01-02

### Sequence

- Fixed the Single/Sequence workspace selector allowing an active Sequence run to be left while busy. Selecting **Single** during a running operation no longer exits Sequence or cancels the in-flight request, so a completed run still records its Recent entry. Both selector directions are now refused while a Sequence run, outline plan, or Writer queue is busy, matching the existing workspace-switch guard.

## 0.8.1 - 2027-01-02

### Standalone

- Fixed the standalone server picking an ephemeral port after a quick restart when connections to the previous process were still in `TIME_WAIT`. The server now binds the real listener socket once and keeps it open through startup, handing that same socket to aiohttp instead of probing and binding again. On POSIX the socket uses `SO_REUSEADDR` so `TIME_WAIT` does not force a fallback. On Windows the listener binds exclusively (`SO_EXCLUSIVEADDRUSE` when available) without `SO_REUSEADDR`; an occupied preferred port or a port in `TIME_WAIT` falls back to an ephemeral port (Windows `TIME_WAIT` reuse is not implemented).
- When a non-zero preferred port is unavailable and the ephemeral fallback is used, the standalone server now prints a clear warning to stderr instead of silently serving on a different port.

## 0.8.0 - 2027-01-01

### Sequence

- Added an optional total-duration target (`automation.totalSeconds`, whole seconds 1–1500, off by default) for AI storyboard allocation. It requires AI durations, is checked against the reachable totals for the current structure, duration range and fixed KEEP scenes (including gaps between allowed scene counts), and is enforced as the exact storyboard total by planning, the outline contract and parser, and Apply. The review header shows the target; unreachable targets and mismatched outline or review totals fail with a clear message.
- Added a book-level template library (`templates`) with built-in **Character vignette**, **Product showcase** and **Ambient journey** templates plus custom templates saved from the current sequence. A template bundles the Creative Brief, Sequence Instructions and scene-count defaults; applying it preserves AI durations, AI directions, the total-duration target and the auto-run toggle. Templates are capped at 50, stored with the Writer book, and are not included in text drafts, Save work or History entries.
- Added an explicit off-by-default **Auto-run outline without review** toggle (`automation.autoApply`). When a storyboard automation is active, the global Generate/Regenerate sequence action plans the outline, applies it immediately using the normal KEEP/Apply rules and notices, and then generates prompts; blocked plans, outline failures and cancellation stop without generating. Per-chunk Generate/Refine and manual **Plan storyboard** keep the review flow, and with all storyboard toggles off behavior is unchanged.
- Drafts, Save work and History persist the new automation fields with backward-compatible defaults. Draft import strictly validates `totalSeconds` (null or whole 1–1500) and `autoApply` (boolean) without clamping.
- Added Oelala adoption handoff notes in `docs/OELALA_HANDOFF.md`, recording the portable automation/outline JSON, directive, duration, template and `start_anchor` contracts without any Oelala code changes.

## 0.7.0 - 2027-01-01

### Sequence

- Added per-scene first and last frame anchors (`frame_anchor` directives with a role and asset): choose ready images per chunk without replacing the global First/Last roles. Effective conditioning, the media snapshot image check, mode/alignment validation, planner directives and writer instructions include scene frames; global frames keep precedence at sequence boundaries and conflicting scene anchors are cleared with a notice. Text-only start anchors remain the default, and media-free text drafts omit frame-anchor bindings.
- Added a read-only **Plan preview** that shows the planner's progression and ending allocation for each requested scene before and after prompts are written. It is cleared when the next non-outline generation starts. Automatic tab state and History Recent entries never keep it; only explicit Save work and text drafts do.
- Added timeline controls to move scenes up/down, duplicate a scene, set all durations, clamp durations to the active range, and scale durations to a target total. Added a configurable maximum scene count (default 24, hard cap 100) enforced by the UI, drafts and backend; storyboard planning and Apply respect it.
- Added AI/manual provenance badges for directions and prompts plus per-field locks. A non-empty manual edit marks that field manually and locks it; the lock controls toggle it explicitly. Generate/Regenerate/Refine never overwrite locked prompts: sequence-wide actions skip them with a warning, and the backend filters them or rejects explicit locked targets. A locked non-empty direction counts as KEEP for storyboard planning.
- Storyboard review and Apply now warn about and clear boundary scene frame anchors shadowed by the global First/Last roles, and storyboard hints describe the expanded KEEP rule. Field locks and provenance are preserved by Apply and regeneration.
- Drafts, Save work and History preserve the maximum scene count, field locks and prompt provenance; Save work and text drafts also preserve the plan preview, and History search includes plan-preview text from saved work. Save text draft still lists detached media names, including scene frame anchors, for reattachment.

## 0.6.0 - 2027-01-01

### Sequence

- Added an optional AI storyboard stage with separate Outline Instructions, off-by-default automation settings for scene structure (keep, exact count, or a min–max range up to 12 scenes), AI-chosen durations inside the chunk duration range, and AI-written scene directions.
- **Plan storyboard** streams under the existing request lease and **Cancel** control, validates a strict outline JSON contract without repair or fallback, and opens an explicit review with clamped duration steppers, editable directions, KEEP badges, warnings for dropped chunks and cleared start anchors, plus **Apply to sequence**, **Regenerate**, and **Discard**. Outlines never auto-apply; failures leave the sequence unchanged.
- KEEP scenes (non-empty prompt or the new KEEP lock) are preserved and counted. Apply creates new empty chunks for the remaining scenes, drops unlocked chunks, and clears start anchors that pointed to dropped scenes.
- Explicit absolute times in the Creative Brief (`MM:SS(.mmm)`, seconds, minutes) now constrain the storyboard total. Impossible settings or outlines fail with a timing conflict instead of shifting events. Applied AI durations update the timeline, and later prompts state the chunk duration through the existing duration contract. Existing prompts are not rewritten.
- AI-written directions no longer disable automatic sequence continuity planning; direction provenance is tracked per chunk as manual or outline.
- Drafts, Save work, and History now persist automation settings, Outline Instructions, KEEP locks, and direction provenance with backward-compatible defaults. History search includes Outline Instructions.

## 0.5.3 - 2027-01-01

### Sequence

- Every newly generated or refined chunk now states its local duration in the narrative: `Duration: 8 seconds.` immediately after `[Shot 1]` in Official prompts, at the start of the description in Compact (or immediately after an opening `[Shot 1]`). Existing prompts are not rewritten. Empty Sequence Instructions are accepted again, untouched default instructions migrate to the duration requirement, and custom instructions cannot remove it.
- Added structured per-chunk Scene directives: static camera, single continuous shot, no spoken dialogue, no non-diegetic music, no on-screen text, end on held pose, and a start anchor that opens on the end state of an earlier scene. Directives are stored as structured data, compiled into the planner and writer requests, and refused when they contradict the chunk direction. Deleting an anchored scene clears that directive with a notice.
- Added a configurable chunk duration range (1–15 seconds by default). Changing the range clamps existing chunks; the new-chunk slider and chunk steppers follow the range.
- Save work and History now work in Sequence. Saved work stores the whole sequence with its media assignments and new fields; each completed sequence run adds one Recent entry with all prompts; opening an entry restores the sequence in a new tab. Text drafts keep the new fields.

## 0.5.2 - 2026-12-24

### Sequence

- Reduced unintended repetition between clips while keeping scene details and actions that the brief asks to repeat.
- Closing Writer now lets an active Sequence finish in the background. Cancelling or failing a run keeps the previous text of unfinished chunks.
- Picture, video and audio tags follow their references when a chunk changes. Removed references are marked so the same tag cannot silently point to a different file.
- Auto context in Ollama and Direct GGUF can expand for later chunks. Direct GGUF now reports generation speed for Sequence in the console.

### Memory and reliability

- Fixed a case where adding a Writer node could clear the canvas Redo history after the first Undo.
- The Writer node skips disconnected video outputs when ComfyUI provides the graph and cache information. Connected videos use fewer temporary frame copies.
- Direct GGUF rechecks available VRAM when switching vision projectors. For measured models, Auto can use a smaller context if the full request and reply budget fit. Runtime shows a memory estimate when the GGUF metadata allows it.
- Writer keeps the original Reference draft if a format correction fails or exceeds the available context. Local recovery drafts take less space when history is unchanged.
- Cancelling a stalled Ollama, external llama.cpp or API request now releases its connection.

### Writer node

- Set up providers in Writer Settings and return to the node to choose a model.
- Only one **Generate now** request runs at a time. Cancelling it or removing the node leaves other requests alone.

## 0.5.0 - 2026-12-13

- Added the [H3 Prompt Writer node](docs/WRITER_NODE.md). Pass your own text and media to H3 or generate a prompt from your brief when the workflow runs.
- Added tabs and [History](docs/USAGE.md#history-and-saved) for H3 Video and H3 Image. Reopen a draft with its media and edits, or save just the brief.
- Added a [queue](docs/USAGE.md#writer-queue) for generating and refining prompts across tabs.
- Redesigned Settings and improved the light and dark themes.
- Fixed issues with Sequence drafts, model switching and frame selection in trimmed videos.

Thanks to @RedScarlet28 for the prototype that helped shape tabs, history, and background generation ([#50](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/pull/50)).

## 0.4.9 - 2026-11-28

- Added H3 Image for text-to-image and image edit prompts.
- Added custom Ollama context sizes and clearer Sequence context guidance.

## 0.4.8 - 2026-10-28

- Fixed generation and Refine failing with `Fetch timeout` after one minute on newer ComfyUI frontends ([#49](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/issues/49)).
- Improved Direct GGUF cancellation with native runtime abort support, avoiding a Python callback on every token. Thanks to @Bloodborne9876 ([#39](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/pull/39)).
- Fixed compatibility with Anthropic's OpenAI-compatible API endpoint ([#41](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/issues/41)).
- Fixed GGUF model discovery when optional ComfyUI model folders are not registered ([#43](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/issues/43)).
- Added optional sampling controls for API providers, with saved overrides and a reset to provider defaults ([#44](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/issues/44)).
- Added a setting to hide the H3 launcher button while keeping Writer available through the Extensions menu ([#46](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/issues/46)).
- Improved Media Panel drops onto custom media loaders, using each loader's own upload and preview handling ([#37](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/issues/37)).

## 0.4.7 - 2026-09-26

- Fixed ComfyUI keyboard shortcuts remaining blocked after closing Writer's media tools, and made the launcher's keyboard focus easier to see ([#36](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/issues/36)).
- Added Save/Load text drafts for Single and Sequence, plus audio extraction from video selections.
- Added an Ollama generation budget and a manual Direct GGUF projector selector.
- Removed the video Creative Brief character limit and improved long-text editing.
- Fixed Single Reference numbering after deleting or reordering media.

## 0.4.6 - 2026-09-09

- Added **Sequence mode**: turn one brief into a series of timed clips with consistent action and references. Each clip gets its own complete prompt and can be edited separately.
- Added **Compact mode** for Sequence.
- Fixed Direct GGUF model loading with newer compatible runtimes. Thanks to @Bloodborne9876 ([#25](https://github.com/duckyshell/ComfyUI-MiniMaxH3-Prompt-Writer/pull/25)).
- Also improved draft saving, model switching and generation reliability, fixed video playback controls, enabled text-only Music 3, and added a Linux launcher for Standalone.

## 0.4.5 - 2026-09-06

### Features

- Media Composer for collages from pictures and video contact sheets.
- Media Editor for picture crops, video trims and crops, and frame extraction.
- Floating Media panel for dragging media into ComfyUI workflows.
- Light theme and adjustable interface size.
- Auto VRAM management.
- Model switching and unloading for supported External llama.cpp routers.

## 0.4.4 - 2026-09-02

### Features

- Added optional **Auto VRAM** coordination between ComfyUI workflows and Writer-managed Direct GGUF or local Ollama models.
- Added a compact Clear menu for clearing prompts while keeping media, or clearing the entire workspace.
- Added custom 2–16 frame contact sheets with more readable frame labels.

### Fixes

- Allowed private-network Ollama hostnames while pinning the validated address, and preserved unsaved host edits during background refreshes.
- Pinned the tested Windows CUDA 13 install and recovery guidance to `llama-cpp-python 0.3.35`.
- Skipped unnecessary ComfyUI VRAM release polling when no workflow models are loaded.

## 0.4.3 - 2026-08-29

### Features

- Added custom Context, Generation budget, and template-supported reasoning effort controls for Direct GGUF.
- Increased the video Creative Brief limit from 2,000 to 8,000 characters.

### Fixes

- Classified installed GGUF models and projectors from metadata so renamed projector files remain discoverable.
- Kept External llama.cpp reasoning settings under server control while separating returned reasoning from the final prompt.
- Refined Reference media sizing and compact replace and remove controls.
- Prevented media controls from staying visible after a cancelled file selection.

## 0.4.2 - 2026-08-28

### Packaging

- Added the separate Standalone Windows release channel while keeping it out of the Comfy Registry package.
- Added reproducible release ZIP builds and clearer installation links for both products.
- Clarified which provider and troubleshooting instructions apply to ComfyUI and Standalone.

## 0.4.1 - 2026-08-24

### Fixes

- Improved Direct GGUF tokenizer startup and runtime compatibility in Windows Portable installations.

## 0.4.0 - 2026-08-24

### Features

- Added Qwen 3.8 support for Direct GGUF with vision references and optional Thinking.
- Added support for compatible Qwen 3.8 fine-tunes and Qwen3-VL models. Untested combinations are marked as compatible but unverified.
- Added text-only fallback when a Direct model has no compatible vision projector.
- Added automatic 16K, 24K, 32K, and 48K context selection for supported Qwen models.

### Interface

- Added in-place replacement for Reference media. Use the asset menu or drop one file on a card. Dropping several files still adds them to the end of the list.

### Fixes

- Improved tokenizer reliability for multilingual briefs, unusual Unicode input, startup failures, and Windows Portable installs.
- Rejected Direct models whose declared context is smaller than the available context choices.
- Limited the verified label to the exact model and projector combinations that were tested.
- Waited for enough ComfyUI VRAM to become free before retrying generation.
- Kept media duration labels visible above landscape thumbnails.

## 0.3.6 - 2026-08-22

### Fixes

- Made generation and refinement admission atomic and cancellation reliable, including deferred unload handling.
- Moved media processing off the ComfyUI event loop and added predictable cleanup for expired media sessions and generation state.
- Hardened Direct GGUF resource cleanup and improved model lookup with safe cache invalidation.
- Added clear fallback errors for non-JSON HTTP responses.
- Added CI for the Python and frontend test suites.

## 0.3.5 - 2026-08-21

### Fixes

- Cleaned up Direct GGUF console logging to prevent prompt contents and verbose MTMD output from being printed while preserving useful warnings, errors, and generation metrics.

## 0.3.4 - 2026-08-21

### Fixes

- Increased the non-Thinking H3 output ceiling from 1,536 to 2,048 tokens to reduce prompt truncation on longer generations and refinements.
- Prevented Direct GGUF cleanup from failing when the vision handler had already closed its exit stack.

## 0.3.3 - 2026-08-21

### Interface

- Added fullscreen Writer mode with a persistent toggle and improved large-screen layout.
- Improved Refine controls with a vertically resizable instruction editor and clearer Refine and Cancel actions.

### Fixes

- Refine now uses the current edited prompt as the source for each revision and keeps media as manifest-only context instead of re-uploading it.
- Stabilized Reference audio handling so untouched audio references are preserved while explicitly targeted references can change.
- Fixed the Free ComfyUI VRAM action returning to its normal state after a request.
- Added compatibility with newer `llama-cpp-python` GGML type exports.
- Improved Custom OpenAI-compatible connection errors, including non-JSON HTTP failures and missing model-list handling.
- Fixed long Creative Brief sizing when reopening the Writer and when using fullscreen.
- Scoped prompt-model visual reads to media owned by the current Writer session.
- Made Direct GGUF and Ollama startup detection less invasive while preserving the tested Windows Portable CUDA 13 install guidance.

## 0.3.2 - 2026-08-14

### Features

- Added an optional Music 3 workspace for writing structured captions for the separate MiniMax Music 3 model.
- Added saved Music Brief, optional Lyrics, editable generated captions, and separate Caption and Lyrics system prompts.
- Added one Lyrics Refine flow for creating new Lyrics or rewriting the current text, with optional Music Brief context and one-step restore.
- Added a Reference mode control for inserting current reference tags at the caret in the Creative Brief, Generated Prompt, or Refine instruction.

### Fixes

- Allowed Custom OpenAI-compatible endpoints to use plain HTTP on loopback and private LAN addresses while keeping HTTPS required for public endpoints.
- Allowed External llama.cpp to use text-only models for requests without images or video. Visual requests now show a clear vision requirement.

## 0.3.1 - 2026-08-13

### Fixes

- Prevented media changes and mode switching during generation or refinement.
- Made media replacement and video resampling transactional so failed operations preserve the existing asset.
- Limited Clear to media in the current mode and ensured generation and refinement use the latest media after uploads, removals, resampling, and reordering.
- Fixed Reference Audio handling: uploaded audio remains optional, Generate honors exact `<Audio N>` tags in the Creative Brief, and Refine preserves untouched audio references while allowing explicitly tagged references to change.
- Rejected nonexistent canonical reference tags before loading or invoking the selected model.
- Improved Direct GGUF compatibility diagnostics.

## 0.3.0 - 2026-08-12

### New interface

- Redesigned the Writer and Settings interface.
- Added clear setup pages for Ollama, Direct GGUF, External llama.cpp, and API
  providers.
- Separated provider settings from shared prompt behavior.
- Added clearer model status, setup guidance, capability labels, and unload
  controls.

### New providers

- Added Ollama as the recommended local setup.
- Added automatic Ollama detection, installed-model discovery, tested Gemma 4
  recommendations, copyable pull commands, and request-aware context selection.
- Added optional API providers for Gemini, OpenAI, OpenRouter, and Custom
  OpenAI-compatible endpoints.
- Added Gemini Thinking levels and session-only API key handling.
- Added support for local OpenAI-compatible endpoints such as LM Studio.
- Gave the existing External llama.cpp integration its own dedicated provider
  setup.
- Validated Qwen 3.6 through Ollama in all five H3 modes without model-specific
  changes to Writer.

### Drafts and prompt behavior

- Added a separate saved Creative Brief and editable prompt draft for every mode,
  including Reference.
- Added saved provider preferences without storing API keys or active session
  state.
- Added shared Standard and Reference system-prompt profiles.
- Added a two-click option to restore all saved drafts to the current built-in
  defaults.
- Added mode-specific example drafts for T2VA, I2VA, FL2VA, L2VA, and Reference.

### Context and Thinking

- Added automatic context planning for the complete request, including prepared
  media, reasoning, and final output.
- Added request-aware Ollama context selection within the model's reported limit.
- Improved Thinking budgeting so larger Reference requests do not lose the
  requested reasoning budget to an undersized context.
- Kept provider-specific reasoning controls separate from the general local
  Thinking switch.

### Reference generation

- Added stricter checks for active `<Picture N>`, `<Video N>`, and `<Audio N>`
  references.
- Added one bounded multimodal correction when a visual reference is missing from
  the first prompt.
- Kept the original prompt and showed a persistent warning when a correction could
  not pass validation.
- Improved handling of motion-only references so unrelated identity, clothing,
  setting, lighting, and audio details are less likely to transfer.

### Model and VRAM controls

- Added separate controls for cancelling a request, unloading a Direct model,
  unloading an Ollama model, and freeing ComfyUI workflow VRAM.
- Added **Stop & unload** for active Direct and Ollama requests.
- Improved Ollama ownership tracking so Writer does not offer to unload models
  started by another application.
- Kept External llama.cpp and API model lifecycle under server or provider control.

### Fixes

- Fixed delayed first-stream responses from External llama.cpp being treated as a
  failed request.
- Fixed important generation warnings disappearing before they could be read.
- Fixed large Thinking requests falling back because the automatic context was too
  small.
- Fixed missing active visual references being repaired without access to the
  original media.
- Fixed provider discovery changing the open Settings provider page.
- Fixed unload controls disappearing after switching to another provider.
- Improved Direct GGUF guidance when the optional native runtime is missing or
  incompatible.

### Documentation

- Rewrote the installation, provider, usage, privacy, and troubleshooting guides
  for v0.3.
- Added practical Creative Brief and reference-role examples.
- Added new screenshots for the redesigned interface.

## 0.2.1 - 2026-08-11

- Added a browser-compatible UUID fallback for ComfyUI opened through non-secure
  LAN HTTP origins.
- Fixed repeated media drop listeners that could upload the same file more than
  once after UI rerenders.
- Made dropping one media card onto another reorder it in either direction
  without requiring the pointer to cross the target card's outer edge.
- Changed Auto video sampling to 6 frames, added explicit 4/6/8 options, and
  cache-busted regenerated previews, contact sheets, and frames so every
  selection displays the new sheet.
- Added exact model scan paths, discovered GGUF/mmproj files, and pairing issues
  to local model setup details without changing discovery rules.
- Added a lazy, cached, subprocess-isolated `llama-cpp-python` compatibility
  check before Direct GGUF generation and refinement.
- Added actionable details for native probe crashes, invalid CUDA/HIP runtime
  paths, and unavailable GPU offload without assuming a specific backend.

## 0.2.0 - 2026-08-10

- Added optional support for an existing local OpenAI-compatible `llama.cpp`
  server with a loaded Gemma 4 model and matching vision projector.
- Added connection, health, vision-capability, cancellation, and external model
  lifecycle handling while leaving model and runtime configuration to the server.

## 0.1.0 - 2026-08-09

- First public release of the ComfyUI UI extension.
- T2VA, I2VA, FL2VA, L2VA, and Reference prompt generation.
- Local multimodal Gemma 4 GGUF support with matching projector validation.
- Ordered video contact sheets, editable prompts, Refine, Cancel, and contextual
  ComfyUI/prompt-model VRAM release.
- Automatic context preflight and compact advanced runtime controls.
- Measured free-VRAM preflight with native ComfyUI unload-and-retry handling.
- Released as version 0.1.0 under the MIT License.
