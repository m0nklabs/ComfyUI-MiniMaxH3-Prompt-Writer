# Oelala adoption handoff — portable H3 multi-scene contracts

Status: recorded 2027-01-01 for H3 Prompt Writer core 0.8.0 (Sequence epic #1, phase P3). This is the handoff to the Oelala H3 multi-scene sequence work. It records portable contracts, concrete field names and adoption notes only; no Oelala code was changed in this repository.

Writer implements these contracts in `web/sequence_state.js`, `web/sequence_outline.js`, `web/sequence_templates.js`, `web/draft_files.js`, `backend/sequence_outline.py`, `backend/sequence.py` and `backend/sequence_directives.py`.

## 1. Generic vocabulary

Writer's names are local to its UI and prompt format. Adopt generic names in Oelala and keep Writer-only names at the adapter boundary.

| Writer term or field | Generic term | Notes |
| --- | --- | --- |
| `chunks[]` | `segments[]` / scenes | Writer calls one prompt target a chunk; Oelala calls it a segment or scene. |
| `chunk.instruction` | `direction` | Storyboard direction for the segment, separate from its prompt. Never conflate the two fields. |
| `chunk.prompt` | `prompt` | Final H3 prompt text for the segment. |
| `chunk.duration` | `nominal_duration` | Writer stores whole seconds 1–15. Oelala uses `duration_seconds` 5–15 and resolved frames; see section 2. |
| `chunk.locked` | `keep` | KEEP lock for the whole segment. |
| `chunk.instructionLocked` / `promptLocked` | per-field lock | Non-empty manual direction or prompt is fixed and skipped by generation. |
| `chunk.instructionSource` / `promptSource` | `provenance` | `"manual"` or `"outline"` / `"ai"`. |
| `chunk.directives[]` | `constraints[]` | Structured per-segment directives; see section 4. |
| `start_anchor.target` | `anchor_source` | A segment id in Writer; Oelala resolves sources such as `previous_segment.last_frame`, `segment:N.last_frame`, `asset`. |
| `automation` | `outline_settings` | Storyboard allocation settings; see section 3. |
| `brief` | `story_brief` | The Creative Brief / story input. |
| `instructions` | `prompt_instructions` | Sequence Instructions: writing style and format for the final prompts. |
| `outlineInstructions` | `outline_instructions` | Instructions used only by the storyboard stage. |
| `templates[]` | `templates[]` | Book-level story/prompt templates with scene-count defaults; see section 5. |

Do not entrench these Writer-only choices as shared interfaces: 1–15 whole-second durations, chunk = clip, global First/Last asset roles, prompt-local media labels such as `<Picture 1>`, and the Official/Compact prompt wrappers.

## 2. Nominal duration vs resolved frames

Writer keeps integer nominal durations:

- `chunk.duration`: whole seconds, bounded by `durationRange.min..durationRange.max` (default 1–15).
- `defaultDuration`: duration for a new chunk, clamped to `durationRange`.
- `automation.totalSeconds`: optional whole-second total target, 1–1500, `null` when unset. Requires `automation.durations: true`. It is the exact sum of all scenes, including KEEP scenes.
- The Writer timeline is the cumulative sum of chunk durations in seconds.

Oelala's live H3 multi-scene sequence uses `duration_seconds` (float 5–15 s) snapped to the 24 fps `17k+5` frame grid (124–362 frames), with 2–8 scenes. Adopt the snap function as the shared duration boundary:

1. Store the nominal duration (`duration_seconds`) and the resolved frame count (`duration_frames` or equivalent) separately; never derive one by guessing from the other at read time.
2. Route every nominal duration through one shared snap function that returns the resolved frame count.
3. Derive the global timeline from resolved frames; keep a nominal total target in seconds (or an explicit frame target) with a documented rounding rule.
4. Keep Writer's 1–15 whole-second range and `durationRange` at the Writer adapter. They are not portable constraints.

Writer's reachability rule for a total target is portable: given fixed KEEP segments, the planned structure and the allowed duration range, compute the minimum and maximum reachable total and reject a target outside it instead of clamping. Writer's exact formula is in `outlineTargetRange` (`web/sequence_outline.js`) and `target_range` (`backend/sequence_outline.py`):

- `keep`: new segments = non-KEEP segments.
- `exact`: new segments = max(0, `count` − KEEP count).
- `range`: new segments = max(0, `min` − KEEP count) through max(0, `max` − KEEP count).
- Overall `min_total = keep_total + new_min * low`; `max_total = keep_total + new_max * high`.

For `range` structure, reachable totals are the union over every allowed new-scene count `k` in `new_min..new_max` of the whole-second interval `[keep_total + k*low, keep_total + k*high]`. Merge overlapping or adjacent intervals before testing the target: a target inside the overall extrema can still be unreachable when a fixed duration range leaves gaps between scene counts (for example, 2–3 scenes at 10–10 seconds reach only 20 or 30 seconds, never 25). Writer rejects a target unless it lies in one merged interval.

Writer's error contract for this rule: `"The total duration target of {T} seconds is not reachable: with the current structure, duration range and fixed KEEP scenes, the storyboard can total {reachable} seconds. Adjust the target, scene count or duration range."` Here `{reachable}` is the merged reachable set formatted as an interval (`11–25`) or a list (`20 or 30`, `8–10, 16–20 or 24–30`).

## 3. Automation and outline JSON contract

### 3.1 `automation` object

Fields, defaults and validation:

| Field | Type and range | Default | Meaning |
| --- | --- | --- | --- |
| `structure` | `"keep"`, `"exact"` or `"range"` | `"keep"` | Keep current segments, choose exactly `count`, or choose `min..max`. |
| `count` | whole number 1–12 | `4` | Exact segment count. |
| `min` | whole number 1–12 | `2` | Range minimum. |
| `max` | whole number 1–12 | `8` | Range maximum; `min <= max`. |
| `durations` | boolean | `false` | AI chooses new segment durations inside the active duration range. |
| `directions` | boolean | `false` | AI writes new segment directions. |
| `totalSeconds` | `null` or whole number 1–1500 | `null` | Exact total duration target; requires `durations: true`. |
| `autoApply` | boolean | `false` | Explicit auto-run outline without review toggle; never activates planning by itself. |

Planning is active only when `structure != "keep"` or `durations` or `directions` is true. With all three off, no outline request is made and existing generation behavior is unchanged, even when `autoApply` is true.

Validation layers:

- Backend `normalize_automation` is strict: unknown keys, wrong types, out-of-range counts and `min > max` are rejected. Messages: `"Storyboard total duration must be a whole number from 1 to 1500 seconds, or null."` and `"Storyboard autoApply must be true or false."`
- Frontend `normalizeAutomation` is a tolerant reader: invalid `totalSeconds` becomes `null`, only `autoApply === true` is true; it always returns all fields.
- Draft import in `web/draft_files.js` is strict and never clamps: unknown keys, wrong types and out-of-range values fail; absent fields default to `null` / `false`.
- The outline guard (frontend `planBlockReason`, backend `validate_sequence` for `action == "outline"` and `_check_target`) enforces: `totalSeconds` set without `durations` fails with `"Turn on AI durations to use a total duration target."`; unreachable targets fail with the message in section 2. Check order: durations-required, planning-off, KEEP counts, scene maximum, reachability.

### 3.2 Outline JSON (model output)

The storyboard model returns one strict JSON object: `{"scenes":[...]}`. No Markdown, commentary or other root keys.

- KEEP entry: `{"keep_id":"<segment id>"}` only. Each KEEP id appears exactly once, in current relative order (for `keep` structure, at its current position).
- New entry: only the fields enabled by the toggles — `duration` (whole number in the active duration range) when `durations` is true, and `instruction` (non-empty English direction, at most 4000 characters, no media labels or H3 headings) when `directions` is true. With both off, a new entry is `{}`.
- Scene count: `keep` = current segment count, `exact` = `count`, `range` = `min..max`.
- Reject the whole outline on unknown/duplicate JSON keys, missing/extra fields, wrong count, out-of-range durations, unknown/non-KEEP/duplicate `keep_id`, changed KEEP order or omitted KEEP segments. There is no repair pass and no silent fallback; failure changes nothing.
- Explicit-time rule: if the story brief names an absolute event time (Writer parses `MM:SS(.mmm)`, seconds, minutes and compound minute-second phrases), the total duration must cover the latest one. A target below that time fails as a timing conflict.
- Total-target rule: when `totalSeconds` is set, the parsed total must equal it. Writer's parser error is `"The storyboard totals {total} seconds, but the total duration target is {target} seconds."` with reason `total_seconds`.

### 3.3 Outline request payload

Writer sends these fields inside the user payload (`_outline_payload` in `backend/sequence_outline.py`):

- `brief`, `automation`, `duration_range: {min,max}`, `default_duration`
- `target_count` (keep/exact) or `target_range: {min,max}` (range)
- `current_scene_count`, `keep_ids`, `scenes` (current segment rows: `position`, `id`, `duration`, `instruction`, `keep`, and `prompt` for KEEP rows)
- `required_seconds` when the brief has an explicit event time
- `target_total_seconds` when `totalSeconds` is set
- `output_fields`: `root_keys`, `keep_entry_keys`, `new_entry_keys`, `scene_count`, `keep_order`, `duration`, `instruction`, `minimum_total_seconds`, `target_total_seconds`

The system contract includes the exact total line when a target is set: `"The total duration of all scenes, including KEEP scenes, must be exactly {T} seconds."` Writer's parsed outline event has `type: "outline"` and `outline: {scenes, automation, duration_range, total_seconds, required_seconds, keep_ids, dropped_ids}`.

### 3.4 Review and apply state machine

1. **Plan**: the outline is ephemeral; it never mutates sequence state.
2. **Review** (ephemeral): each KEEP row carries `{keep: true, keepId, duration, instruction}`; each new row carries `{keep: false, duration, instruction, initialInstruction, aiInstruction, durationEdited}`. Review also carries `automation`, `durationRange`, `brief`, `requiredSeconds`, `totalSeconds`.
3. **Apply**: validate against live state (not the snapshot), preserve every KEEP segment object and order, create fresh empty segments for new rows, drop unlocked leftovers, clear `start_anchor` directives that pointed to dropped segments, clear boundary frame anchors shadowed by global frames. Recompute the timeline from applied durations. Existing prompts are never rewritten.
4. **Provenance**: AI-written directions applied unchanged get `instructionSource: "outline"` and stay unlocked; operator-written or edited directions get `"manual"` and locked when non-empty. Prompts stay empty and unlocked on new segments.
5. **Auto-run**: `autoApply: true` applies only to the global Generate/Regenerate action while planning is active. A blocked plan fails with the blocker message and makes no request; planning failure or cancellation stops without generating; success applies the outline immediately with the same rules and notices, then continues into prompt generation with the resulting missing/all action. Manual Plan always opens the review; per-segment Generate/Refine never auto-plans.

## 4. Directive vocabulary and compiler

Writer stores per-segment directives as structured objects in `chunk.directives[]`, referencing segment ids rather than numbers:

| Type | Fields | Meaning |
| --- | --- | --- |
| `start_anchor` | `target` (earlier segment id) | Opens on the end state of that earlier segment. |
| `frame_anchor` | `role` (`"first"` or `"last"`), `asset` | Writer-only media pixel anchor for this segment's first/last frame role. |
| `camera` | — | Static camera / no camera moves. |
| `shots` | — | Single continuous shot / no cuts. |
| `dialogue` | — | No spoken dialogue. |
| `music` | — | No non-diegetic music. |
| `text` | — | No on-screen text, subtitles or logos. |
| `end_hold` | — | Ends on a held pose or frame. |

Portable compiler rules:

- The compiler turns directives into deterministic text constraints for both the planner and the writer. Oelala can keep the same vocabulary and replace only the rendering layer.
- Contradictions between a directive and the segment direction are rejected before generation: cut/transition requests against `shots` or `start_anchor`, and camera-movement requests against `camera`. Negated wording (`no cuts`, `no camera moves`) is not a conflict.
- Deleting a segment clears any `start_anchor` that referenced it, with a visible notice.
- `frame_anchor` is a media binding, not text: Writer omits it from text drafts and keeps it only in Save work/History with asset identities.
- Global First/Last frames are Writer-specific roles; Oelala has no First/Last frame roles and should use resolved anchor frames or per-segment guide frames instead.

### 4.1 `start_anchor` resolution in the runner

Writer writes prompts only; it does not generate video or extract frames. In Writer a `start_anchor` is text continuity: the immediately previous segment uses the normal predecessor context, and a non-adjacent earlier segment contributes a bounded excerpt of its accepted prompt and final-state note.

For Oelala, resolve the anchor source in the runner to a real frame image:

- Source vocabulary: `previous_segment.last_frame`, `segment:N.last_frame`, and `asset` (an explicit image/video frame asset).
- Store the source, not a resolved file path. Resolve at run time, cache by source segment id plus resolved frame identity, and attach the frame as the segment's guide/first-frame anchor.
- Oelala's live `continue_from_previous_frame` covers only the immediately previous scene. The generic `start_anchor` contract must also allow any earlier segment (`segment:N.last_frame`).
- If the frame cannot be resolved (missing video, failed extraction, unsupported asset), fall back to the text continuity context (bounded accepted-prompt excerpt plus ending note) and record that fallback in provenance instead of silently inventing a frame.
- Keep extraction deterministic and outside the outline contract: the storyboard JSON never contains frame paths or pixels.

## 5. Templates

Writer's template library is book-level (`book.templates[]`, top-level in Writer book version 2). It is not part of sequence state, work snapshots, Recent entries or text drafts.

Template fields:

| Field | Type and range |
| --- | --- |
| `id` | non-empty string; built-ins use ids prefixed `builtin-` |
| `name` | trimmed non-empty string, at most 80 characters; unique case-insensitively across built-ins and custom templates |
| `brief` | non-empty story brief, at most 32,000 characters |
| `instructions` | prompt instructions text, at most 32,000 characters (may be empty to keep the current instructions on apply) |
| `structure`, `count`, `min`, `max` | scene-count defaults with the same validation as `automation` |

Limits: at most 50 custom templates. Built-ins in Writer: Character vignette (exact 3, 2–6), Product showcase (exact 4, 2–8), Ambient journey (range 4, 3–6).

Apply semantics: a template bundles the story brief (Creative Brief), prompt instructions (Sequence Instructions) and scene-count defaults. Writer's `applyTemplate` sets `brief`, sets `instructions` (mapping Writer's built-in default/compact instruction texts through the current output format; empty keeps current) and sets `automation.structure/count/min/max` while preserving `durations`, `directions`, `totalSeconds` and `autoApply`. Writer asks for a second confirmation before replacing a non-empty differing brief or instructions.

For Oelala, treat this as a story/prompt template with segment-count defaults: keep it out of the outline JSON and out of per-segment overrides, and decide separately whether the template library lives in the book, project or user profile.

## 6. Per-segment media and LoRA handoff (separate)

Writer's media bindings are local to its request model and are a separate handoff from the outline/directive contract:

- Global roles `first`, `last`, `references`; per-chunk `additions`, `exclusions`, and `frame_anchor` first/last image roles.
- Reference limit: at most 9 images, 3 videos, 3 audio, 12 total per request. Media are snapshotted as immutable bytes at request time.
- Text drafts omit media bindings, including frame anchors; Save work and History preserve asset identities and version keys.
- Prompt-local labels (`<Picture N>`, `<Video N>`, `<Audio N>`) are request-local and must not become shared segment identifiers.

Oelala's per-scene media overrides and per-scene LoRA overrides are a separate handoff/PR. Do not fold LoRA names, weights or media paths into the outline JSON, `automation`, directives or templates. Keep an opaque per-segment media reference list separate from the directive vocabulary; Oelala's shared reference limits (9/3/3/12) and per-scene LoRA semantics should be specified and reviewed on the Oelala side.

## 7. Versioning and compatibility

- Writer core version 0.8.0; standalone 0.1.13. Sequence state is `version: 1`; text drafts are `format: "h3-writer-draft"`, `version: 1`; Writer books are `version: 2`.
- The new `automation` fields are additive: absent `totalSeconds` loads as `null`, absent `autoApply` loads as `false`. Old drafts and books remain valid.
- Templates are additive on the book: an absent `templates` array loads as `[]`.
- Keep these compatibility defaults in the Oelala adapter so existing Writer exports and saved work remain importable.
