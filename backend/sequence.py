"""Sequence data and request assembly. No host, provider, or graph dependencies."""
from __future__ import annotations

import copy
import re
from typing import Any

from .assembly import AssemblyError, ASPECT_RATIOS, CAPABILITY_BY_TYPE, _guide_messages, _media_line
from .guides import guide_for_mode
from .h3_pipeline import _asset_data_uri
from .media import STORE, parse_session_id
from .sequence_plan import interval_context
from .sequence_continuity import (NOTE_REQUEST, automatic_sequence, boundary, conditioning, localize_neighbor, recent_states,
                                  repeated_neighbor, same_media)
from .models.contract import ModelError
from .prompt_audit import REFERENCE_SECTIONS
from .sequence_repair import media_contract, normalize_image_task_prefix
from .sequence_output import validate_output, without_literals, duration_sentence, LITERAL, STAMP
from .sequence_format import COMPACT_CONTRACT, validate_compact
from .sequence_directives import (compile_directives, conflict_message, directive_error,
                                  directive_types, instruction_conflicts, validate_chunk_directives)
from .sequence_outline import (DEFAULT_OUTLINE_INSTRUCTIONS, MAX_SEQUENCE_CHUNKS, effective_max_chunks,
                               is_keep_chunk, normalize_automation, OUTLINE_INSTRUCTIONS_MAX, target_range)

START_ANCHOR_EXCERPT_MAX = 1200


def start_anchor_excerpt(prompt, limit=START_ANCHOR_EXCERPT_MAX):
    """Bounded accepted-prompt excerpt preferring the narrative ending for a start anchor."""
    text = prompt.strip()
    if len(text) <= limit:
        return text
    official = re.search(r"(?ms)^\s*(?:integrated_multimodal_description|detailed_description)\s*:[ \t]*"
                         r"(.*?)^\s*overall_soundscape\s*:", text)
    narrative = official[1].strip() if official else None
    if narrative is None:
        sound = re.search(r"(?mi)^[ \t]*overall_soundscape[ \t]*:", text)
        if sound:
            narrative = text[:sound.start()].strip()
    source = narrative or text
    if len(source) <= limit:
        return source
    return "…" + source[-(limit - 1):].lstrip()


def start_anchor_note(notes, target_index):
    record = (notes or {}).get(target_index)
    if not isinstance(record, str) or not record.strip():
        return ""
    return record.split("\noverall_soundscape:", 1)[0].strip()


def validate_sequence(body: dict) -> dict:
    state = copy.deepcopy(body.get("sequence"))
    def invalid(message):
        raise AssemblyError("INVALID_SEQUENCE", message)
    if not isinstance(state, dict) or state.get("version") != 1:
        invalid("Expected a version 1 Sequence draft.")
    if state.get("outputFormat", "official") not in {"official", "compact"}:
        invalid("Choose Official or Compact output.")
    if not isinstance(state.get("brief"), str) or not state["brief"].strip():
        invalid("Sequence brief is required.")
    instructions = state.get("instructions", "")
    if not isinstance(instructions, str):
        invalid("Sequence instructions must be text.")
    state["instructions"] = instructions
    if len(instructions) > 32000:
        invalid("Sequence Instructions are too long.")
    if "outlineInstructions" in state:
        outline_instructions = state["outlineInstructions"]
        if not isinstance(outline_instructions, str):
            invalid("Storyboard instructions must be text.")
        if len(outline_instructions) > OUTLINE_INSTRUCTIONS_MAX:
            invalid("Storyboard instructions are too long.")
    else:
        outline_instructions = DEFAULT_OUTLINE_INSTRUCTIONS
    state["outlineInstructions"] = outline_instructions
    if "automation" in state and state["automation"] is None:
        invalid("Storyboard automation must be an object.")
    try:
        automation = normalize_automation(state.get("automation"))
    except ValueError as error:
        invalid(str(error))
    state["automation"] = automation
    if state.get("aspectRatio") not in ASPECT_RATIOS:
        invalid("Select a supported aspect ratio.")
    low, high = 1, 15
    if "durationRange" in state and state["durationRange"] is not None:
        duration_range = state["durationRange"]
        if not isinstance(duration_range, dict) or set(duration_range) != {"min", "max"}:
            invalid('Duration range must be an object with only "min" and "max".')
        low, high = duration_range["min"], duration_range["max"]
        if any(isinstance(v, bool) or not isinstance(v, int) for v in (low, high)):
            invalid("Duration range limits must be whole seconds.")
        if not 1 <= low <= high <= 15:
            invalid("Duration range must satisfy 1 ≤ min ≤ max ≤ 15 seconds.")
    if state.get("defaultDuration") is not None:
        default_duration = state["defaultDuration"]
        if isinstance(default_duration, bool) or not isinstance(default_duration, int):
            invalid("Default duration must be a whole number of seconds.")
        if not low <= default_duration <= high:
            invalid(f"Default duration must be between {low} and {high} seconds.")
    chunks = state.get("chunks")
    if not isinstance(chunks, list) or not chunks:
        invalid("Keep at least one chunk.")
    if len(chunks) > MAX_SEQUENCE_CHUNKS:
        invalid("A sequence may contain at most 100 scenes.")
    if "maxChunks" in state:
        configured = state["maxChunks"]
        if isinstance(configured, bool) or not isinstance(configured, int) or not 1 <= configured <= MAX_SEQUENCE_CHUNKS:
            invalid("Maximum scenes must be a whole number from 1 to 100.")
    max_chunks = effective_max_chunks(state)
    if len(chunks) > max_chunks:
        invalid(f"The sequence has {len(chunks)} scenes, above the configured maximum of {max_chunks}. "
                "Raise the maximum scenes or remove scenes.")
    ids = set()
    for index, c in enumerate(chunks):
        if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not c["id"] or c["id"] in ids:
            invalid("Chunks need unique identities.")
        earlier = set(ids)
        ids.add(c["id"])
        d = c.get("duration")
        if isinstance(d, bool) or not isinstance(d, int) or not low <= d <= high:
            invalid(f"Chunk duration must be between {low} and {high} seconds.")
        if any(not isinstance(c.get(k), str) for k in ("instruction", "prompt")):
            invalid("Chunk instructions and prompts must be text.")
        if "locked" in c and not isinstance(c["locked"], bool):
            invalid(f"Chunk {index + 1}: locked must be true or false.")
        if "instructionSource" in c and (not isinstance(c["instructionSource"], str)
                                         or c["instructionSource"] not in {"manual", "outline"}):
            invalid(f'Chunk {index + 1}: instructionSource must be "manual" or "outline".')
        c.setdefault("locked", False)
        c.setdefault("instructionSource", "manual")
        if "instructionLocked" in c and not isinstance(c["instructionLocked"], bool):
            invalid(f"Chunk {index + 1}: instructionLocked must be true or false.")
        if "promptSource" in c and (not isinstance(c["promptSource"], str)
                                    or c["promptSource"] not in {"manual", "ai"}):
            invalid(f'Chunk {index + 1}: promptSource must be "manual" or "ai".')
        if "promptLocked" in c and not isinstance(c["promptLocked"], bool):
            invalid(f"Chunk {index + 1}: promptLocked must be true or false.")
        c.setdefault("instructionLocked", False)
        c.setdefault("promptSource", "manual")
        c.setdefault("promptLocked", False)
        if c["instructionLocked"] and not c["instruction"].strip():
            invalid(f"Chunk {index + 1}: instructionLocked requires a non-empty instruction.")
        if c["promptLocked"] and not c["prompt"].strip():
            invalid(f"Chunk {index + 1}: promptLocked requires a non-empty prompt.")
        if "attention" in c and (not isinstance(c["attention"], str) or len(c["attention"]) > 8000):
            invalid("Chunk attention must be a short text explanation.")
        for key in ("additions", "exclusions"):
            if not isinstance(c.get(key), list) or any(not isinstance(x, str) for x in c[key]):
                invalid("Reference assignments must be asset identities.")
        problem = validate_chunk_directives(c, index, earlier)
        if problem:
            invalid(directive_error(index, problem))
        conflicts = instruction_conflicts(c["instruction"], directive_types(c.get("directives", [])))
        if conflicts:
            invalid(conflict_message(index, conflicts))
    if not isinstance(state.get("references"), list) or any(not isinstance(x, str) for x in state["references"]):
        invalid("References must be asset identities.")
    if any(state.get(k) is not None and not isinstance(state[k], str) for k in ("first", "last")):
        invalid("Frame assignments must be asset identities.")
    for boundary, boundary_index, role in (("first", 0, "first"), ("last", len(chunks) - 1, "last")):
        if state.get(boundary):
            directives = chunks[boundary_index].get("directives", []) or []
            if any(isinstance(item, dict) and item.get("type") == "frame_anchor"
                   and item.get("role") == role for item in directives):
                invalid(f"Chunk {boundary_index + 1}: the global {role} frame already applies to this chunk; "
                        f"clear the scene {role} frame anchor or remove the global {role} frame.")
    if body.get("action") not in {"missing", "generate", "refine", "all", "outline"}:
        invalid("Unknown Sequence operation.")
    if not isinstance(body.get("operation_id"), str) or not body["operation_id"]:
        invalid("Sequence operation identity is required.")
    if body["action"] in {"generate", "refine"}:
        if body.get("chunk_id") not in ids:
            invalid("The requested chunk no longer exists.")
        target_index = next(i for i, c in enumerate(chunks) if c["id"] == body["chunk_id"])
        if chunks[target_index]["promptLocked"]:
            invalid(f"Chunk {target_index + 1}: its prompt is locked. Unlock the prompt before generating or "
                    "refining it.")
    if body["action"] == "refine" and (not isinstance(body.get("instruction"), str) or not body["instruction"].strip()):
        invalid("Describe the refinement.")
    if body["action"] == "outline":
        keep_count = sum(1 for c in chunks if is_keep_chunk(c))
        structure = automation["structure"]
        if automation["totalSeconds"] is not None and not automation["durations"]:
            invalid("Turn on AI durations to use a total duration target.")
        if structure == "keep" and not automation["durations"] and not automation["directions"]:
            invalid("Storyboard planning is off: Keep structure with AI scene durations and AI scene directions "
                    "disabled would change nothing. Turn on a storyboard control first.")
        if structure == "exact" and keep_count > automation["count"]:
            invalid(f"Storyboard planning keeps {keep_count} fixed scenes, but Exact structure asks for exactly "
                    f"{automation['count']}. Reduce KEEP scenes, raise the count, or choose another structure.")
        if structure == "range" and keep_count > automation["max"]:
            invalid(f"Storyboard planning keeps {keep_count} fixed scenes, but Range allows at most "
                    f"{automation['max']}. Reduce KEEP scenes or raise the Range maximum.")
        planned = automation["count"] if structure == "exact" else automation["max"] if structure == "range" else 0
        if planned > max_chunks:
            invalid(f"Storyboard planning can create up to {planned} scenes, above the configured maximum of "
                    f"{max_chunks}. Raise the maximum scenes or lower the storyboard scene count.")
        target = target_range(state, automation)
        if target is not None:
            minimum, maximum = target
            if automation["totalSeconds"] < minimum or automation["totalSeconds"] > maximum:
                invalid(f"The total duration target of {automation['totalSeconds']} seconds is not reachable: "
                        "with the current structure, duration range and fixed KEEP scenes, the storyboard can total "
                        f"{minimum}–{maximum} seconds. Adjust the target, scene count or duration range.")
    for k in ("thinking", "unload_after"):
        if not isinstance(body.get(k, False), bool):
            invalid(f"{k} must be a boolean.")
    seed = body.get("seed")
    if seed is not None and (isinstance(seed, bool) or not isinstance(seed, int) or seed < 0):
        invalid("Seed must be a non-negative integer.")
    try:
        parse_session_id(body.get("session_id"))
    except ValueError:
        invalid("Invalid media session.")
    return state


def timeline(state):
    start = 0
    result = []
    for index, c in enumerate(state["chunks"]):
        result.append({**c, "index": index + 1, "start": start, "end": start + c["duration"]})
        start += c["duration"]
    return result


def snapshot_media(state, session_id):
    """Freeze prepared model visuals as bytes, never paths to mutable revisions."""
    result = {}
    for index in range(len(state["chunks"])):
        for asset_id, role in conditioning(state, index)[1]:
            if asset_id not in result:
                asset = copy.deepcopy(STORE.get(session_id, asset_id))
                if asset.get("status") == "needs_edit":
                    raise AssemblyError("MEDIA_NEEDS_EDIT", "Apply the media edit before generation.")
                item = {"asset": asset, "public": STORE.public(asset)}
                if asset["type"] != "audio":
                    item["uri"] = _asset_data_uri(session_id, asset_id, "image" if asset["type"] == "image" else "contact_sheet")
                result[asset_id] = item
            if role != "Reference" and result[asset_id]["asset"]["type"] != "image":
                raise AssemblyError("INVALID_FRAME", "First and last frames must be images.")
    return result


def normalize_local_timestamps(prompt, duration):
    """Normalize an unambiguous seconds:milliseconds typo in temporal prose only.

    Quoted visible text and dialogue are content, never timestamp syntax. Unknown
    notation or out-of-interval values fail rather than being shifted or guessed.
    """
    protected = LITERAL
    temporal = re.compile(r"(?i)\b(at|by|between|from|until|to|and)\s+(\d{2}:\d{2,3}(?:\.\d{1,3})?)(?![\d:])")
    def clean(text):
        def replace(match):
            raw = match[2]
            canonical = re.fullmatch(r"(\d{2}):(\d{2})\.(\d{3})", raw)
            short = re.fullmatch(r"(\d{2}):(\d{3})", raw)
            two_part = re.fullmatch(r"(\d{2}):(\d{2})", raw)
            if canonical:
                minutes, seconds, milliseconds = map(int, canonical.groups())
                value = minutes * 60 + seconds + milliseconds / 1000
                if seconds < 60 and value <= duration:
                    return match[0]
            elif short:
                seconds, milliseconds = map(int, short.groups())
                if seconds + milliseconds / 1000 <= duration:
                    return match[0][:match.start(2)-match.start()] + f"00:{seconds:02d}.{milliseconds:03d}"
            elif two_part:
                first, second = map(int, two_part.groups())
                # MM:SS and malformed seconds:fraction are plausible. Different
                # fractional widths must agree; never guess a decimal position.
                candidates = {first * 1000 + second * 10, first * 1000 + second}
                if second < 60:
                    candidates.add((first * 60 + second) * 1000)
                candidates = {value for value in candidates if value <= duration * 1000}
                if len(candidates) == 1:
                    value = candidates.pop()
                    minutes, rest = divmod(value, 60000)
                    seconds, milliseconds = divmod(rest, 1000)
                    return match[0][:match.start(2)-match.start()] + f"{minutes:02d}:{seconds:02d}.{milliseconds:03d}"
            raise ModelError("INVALID_SEQUENCE_PROMPT", f"Ambiguous or out-of-range local timestamp {raw!r}; Writer cannot safely infer the intended time.")
        return temporal.sub(replace, text)
    parts, start = [], 0
    for match in protected.finditer(prompt):
        parts.extend((clean(prompt[start:match.start()]), match[0]))
        start = match.end()
    parts.append(clean(prompt[start:]))
    return "".join(parts)


def plain_chunk_prompt(text, mode, duration, assets=None, output_format="official", directives=None):
    """Lossless cleanup followed by objective H3 validation, never semantic repair."""
    fence = re.fullmatch(r"\s*```(?:text)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*", text)
    prompt = fence[1] if fence else text
    if output_format == "compact":
        return validate_compact(normalize_local_timestamps(prompt, duration), duration, assets, directives)
    fields = REFERENCE_SECTIONS if mode == "Reference" else (
        "integrated_multimodal_description", "overall_soundscape", "non_diegetic_music")
    matches = list(re.finditer(r"(?m)^\s*(" + "|".join(fields) + r")\s*:[ \t]*", without_literals(prompt)))
    def invalid():
        raise ModelError("INVALID_SEQUENCE_PROMPT", "The chunk has an unsupported wrapper or incomplete H3 sections. Writer cannot safely supply missing content.")
    if [m[1] for m in matches] != list(fields):
        invalid()
    prefix = prompt[:matches[0].start()].strip()
    if mode in {"T2VA", "Reference"}:
        if prefix:
            invalid()
    for i, match in enumerate(matches):
        end = matches[i+1].start() if i+1 < len(matches) else len(prompt)
        if not prompt[match.end():end].strip():
            invalid()
    prompt = normalize_image_task_prefix(prompt, mode, assets)
    return validate_output(normalize_local_timestamps(prompt, duration), mode, duration, assets, directives)


def assemble_chunk(state, index, body, media, action_plan=None, notes=None):
    compact = state.get("outputFormat", "official") == "compact"
    rows = timeline(state)
    c = rows[index]
    mode, assigned = conditioning(state, index)
    counts = {"image": 0, "video": 0, "audio": 0}
    assets, inputs = [], []
    for asset_id, role in assigned:
        frozen = media[asset_id]
        asset = {**frozen["public"]}
        kind = asset["type"]
        counts[kind] += 1
        tag = f"<{ {'image': 'Picture', 'video': 'Video', 'audio': 'Audio'}[kind]} {counts[kind]}>"
        asset.update(reference=tag, conditioning=role)
        assets.append(asset)
        if kind == "audio":
            continue  # Same declared-only audio policy as Single; never pretend it was analyzed.
        inputs.append({"asset_id": asset_id, "reference": f"{tag} ({role})", "type": kind,
                       "requires_capability": CAPABILITY_BY_TYPE[kind], "content_url": asset["content_url"],
                       "frames": [{"timestamp": f["timestamp"], "content_url": f["url"]} for f in asset.get("frames", [])],
                       "visual_width": asset.get("prepared_width") if kind == "image" else asset.get("contact_sheet_width"),
                       "visual_height": asset.get("prepared_height") if kind == "image" else asset.get("contact_sheet_height"),
                       "snapshot_asset": frozen["asset"], "snapshot_uri": frozen["uri"]})
    if counts["image"] > 9 or counts["video"] > 3 or counts["audio"] > 3 or len(assets) > 12:
        raise AssemblyError("INVALID_MEDIA_MANIFEST", "Effective chunk media exceeds H3 Reference limits (9 images, 3 videos, 3 audio, 12 total).")
    previous_index = next((i for i in range(index - 1, -1, -1) if rows[i]["prompt"].strip()), None)
    previous = rows[previous_index]["prompt"] if previous_index is not None else ""
    step = (action_plan or {}).get(index, {})
    automatic = bool(action_plan and automatic_sequence(state, body))
    replacing = automatic and body["action"] == "generate" and bool(c["prompt"].strip())
    request_note = bool(action_plan and action_plan.get(index + 1, {}).get("sustained")
                        and same_media(state, index, index + 1))
    if (replacing and previous_index == index - 1 and same_media(state, index, previous_index)
            and repeated_neighbor(c["prompt"], previous, c["duration"], rows[previous_index]["duration"])):
        previous = boundary(previous, step.get("before"), rows[previous_index]["duration"]) or previous
    changed_reference = (automatic and previous_index is not None
                         and conditioning(state, previous_index)[0] == "Reference"
                         and not same_media(state, previous_index, index))
    if changed_reference:
        previous = localize_neighbor(previous)
    text_only = not compact and mode == "T2VA" and bool(
        action_plan and (replacing or any(s.get("sustained") for s in action_plan.values()))
    )
    outline = "\n".join(f"C{r['index']} · {r['start']}–{r['end']}s · {r['instruction']}" for r in rows)
    total = rows[-1]["end"]
    position = "only / final" if len(rows) == 1 else "first" if index == 0 else "final" if index == len(rows) - 1 else "middle"
    bindings = []
    for asset, (asset_id, role) in zip(assets, assigned):
        if role == "First frame":
            authoring = ("first frame" if index == 0 and state.get("first") == asset_id
                         else "scene first frame")
        elif role == "Last frame":
            authoring = ("last frame" if index == len(rows) - 1 and state.get("last") == asset_id
                         else "scene last frame")
        else:
            authoring = (f"reference {state['references'].index(asset_id) + 1}"
                         if asset_id in state["references"] else "chunk-added reference")
        bindings.append(f"{authoring} → {asset['reference']} ({role}): {_media_line(asset)}")
    text = (f"CREATIVE BRIEF (whole sequence)\n{state['brief']}\n\n"
            f"SEQUENCE HORIZON — context only, not output\n"
            f"Total duration: {total}s. Current chunk: {c['index']} of {len(rows)} ({position}).\n"
            f"Global range: {c['start']}–{c['end']}s. Remaining after this clip: {total-c['end']}s.\n"
            f"Local target duration: {c['duration']}s; output timeline: 0–{c['duration']}s.\n"
            "Timestamp syntax is MM:SS.mmm (minutes:seconds.milliseconds). Five seconds is 00:05.000; "
            "05:00.000 means five minutes. These short clips always use 00 minutes. "
            "For an event within the opening shot, write its time inside the action prose, for example: "
            "[Shot 1] She walks. At 00:05.000, she turns. Do not put a cut timestamp on [Shot 1].\n"
            f"Absolute event time t maps to local t - {c['start']} only when it falls in this interval.\n"
            f"Global first frame: {'assigned to opening only' if state.get('first') else 'none'}. "
            f"Global last frame: {'reserved for final clip only' if state.get('last') else 'none'}.\n"
            f"SEQUENCE OUTLINE (global intervals and user directions)\n{outline}\n\n"
            f"CURRENT TARGET\nChunk Direction: {c['instruction'] or 'None'}\n"
            f"Aspect ratio: {state['aspectRatio']}\nH3 profile: {mode}\n\n"
            "CURRENT EFFECTIVE CONDITIONING — only these assets are supplied\n" + ("\n".join(bindings) or "None") + "\n\n")
    context = ("PRECEDING CLIP CONTEXT — continue its end state; do not replay it. "
              "Its labels and times belong to that preceding clip, not the current target.\n"
            + (f"Preceding global end: {rows[previous_index]['end']}s. "
               f"Gap before current clip: {c['start']-rows[previous_index]['end']}s.\n" if previous_index is not None else "")
            + f"<preceding_clip>\n{recent_states(notes, index, previous) or 'None — establish the opening.'}\n</preceding_clip>")
    following = next((p for p in rows[index + 1:] if p["prompt"].strip()), None)
    if following:
        opening = following["prompt"]
        if (replacing and following["index"] == index + 2 and same_media(state, index, index + 1)
                and repeated_neighbor(c["prompt"], opening, c["duration"], following["duration"])):
            opening = boundary(opening, step.get("after"), following["duration"]) or opening
        if (automatic and conditioning(state, following["index"] - 1)[0] == "Reference"
                and not same_media(state, following["index"] - 1, index)):
            opening = localize_neighbor(opening)
        context += (f"\n\nFOLLOWING KEEP CLIP — approach its opening; do not perform its actions now. "
                    f"Global start: {following['start']}s; gap after current clip: {following['start']-c['end']}s. "
                    f"Its media labels and times belong to its own request.\n<following_clip>\n{opening}\n</following_clip>")
    if body["action"] == "refine":
        context += f"\n\nCURRENT PROMPT\n{c['prompt']}\n\nREFINE INSTRUCTION\n{body['instruction']}"
    directives = c.get("directives", []) or []
    directive_lines = compile_directives(rows, index)
    for item in directives:
        if not isinstance(item, dict) or item.get("type") != "start_anchor":
            continue
        target_index = next((i for i, row in enumerate(rows) if row.get("id") == item.get("target")), None)
        if target_index is None or target_index == index - 1:
            continue  # Adjacent anchors keep the existing predecessor context.
        scene = target_index + 1
        accepted = rows[target_index]["prompt"].strip()
        note = start_anchor_note(notes, target_index)
        block = f"START ANCHOR CONTEXT — scene {scene}'s accepted end state\n"
        if accepted:
            block += (f"Excerpt from scene {scene}'s accepted prompt (ending preferred):\n"
                      f"<scene_{scene}_accepted>\n{start_anchor_excerpt(accepted)}\n</scene_{scene}_accepted>")
        else:
            block += (f"No accepted prompt exists for scene {scene} yet. Do not invent its final state; open on the end "
                      f"state implied by the brief, scene {scene}'s Chunk Direction and the temporal plan, and keep the "
                      "start anchor directive.")
        if note:
            block += f"\nScene {scene} final-state note: {note}"
        context += "\n\n" + block
    text = context + "\n\n" + text
    text += (f"\nWRITE THIS TARGET ONLY: {c['duration']} seconds, local 0–{c['duration']}s, "
             f"{position} interval of the sequence; {len(rows)-index-1} clips remain afterward. "
             + ("Use plain descriptive prose for this target. " if compact else "Use [Shot 1] for this continuous target unless the user requested cuts. ")
             + "Honor explicit camera requests but otherwise add no camera moves. "
             + ("Match the supplied last frame at this target's end. " if any(role == "Last frame" for _, role in assigned) else "")
             + "Continue from the preceding clip's end state without replaying it. Use only current media labels. "
             + ("Return a standalone natural-language description followed by overall_soundscape and non_diegetic_music. " if compact else
                "Return the official guide's complete sections for this local clip only. "
                + ("Include standalone Picture definitions for supplied first/last keyframes; other images define Subjects. " if mode == "Reference" else
                   "Use the three Base fields only. " if text_only else
                   "Use the three Base fields and the selected profile's exact alignment instruction. ")))
    sentence = duration_sentence(c["duration"])
    if compact:
        text += (f'Required duration statement: begin the natural-language description with exactly "{sentence}" '
                 f"(or put it immediately after [Shot 1] when the description begins with [Shot 1]). "
                 "This sentence is mandatory for this chunk even if the Sequence Instructions omit or contradict it.")
    else:
        text += (f'Required duration statement: in the narrative, put exactly "{sentence}" immediately after [Shot 1] '
                 f"(for example: [Shot 1] {sentence} ...). This sentence is mandatory for this chunk even if the "
                 "Sequence Instructions omit or contradict it.")
    if directive_lines:
        text += ("\n\nCURRENT CHUNK DIRECTIVES — mandatory constraints for this target; they override any conflicting "
                 "generic guidance:\n" + "\n".join("- " + line for line in directive_lines))
    if state["instructions"].strip():
        text = f"SEQUENCE INSTRUCTIONS FOR THIS REQUEST\n{state['instructions']}\n\n" + text
    optional = None
    if action_plan is not None:
        text += interval_context(action_plan, index, distinguish=replacing or request_note or step.get("sustained"))
        # The format is already specified above and in the output contract.
        start = len(text)
        text += ("Write the development and ending in natural-language prose, with enough scene context to stand alone.\n" if compact else
                 "Write the development and ending inside the official H3 fields, with enough scene context to stand alone.\n")
        optional = (start, len(text))
    text += "\nCamera continuity: retain the existing viewpoint; no tracking, zoom, pan, dolly or cut unless explicitly requested by the user.\n"
    if mode == "Reference" and not compact:
        text += "Accepted neighboring prompts supply scene context, not a source video. Classify this target using only its effective media: video editing/continuation requires an actual Video asset; keyframe completion applies when First or Last is supplied.\n"
    if text_only:
        text += "T2VA has no input images. Start directly with integrated_multimodal_description: [Shot 1]. Omit frame alignment.\n"
    else:
        text += (COMPACT_CONTRACT if compact else media_contract(mode, assets)) + "\n"
    example = min(5, c["duration"])
    text += (f"FINAL LOCAL CHECK: all output times belong to 0–{c['duration']} seconds, never the global sequence clock. "
             f"For this {c['start']}–{c['end']}s interval, global {c['start']+example}s would be local "
             f"00:{example:02d}.000, after subtracting {c['start']}s. Translate any actual requested event accordingly; "
             "this conversion example does not request a new event."
             + ("\n" if text_only else " Keep media roles exactly as listed for this target. "
             "An appearance reference is not a first/last frame, even if a neighboring prompt used the same Picture number for a frame.\n"))
    if automatic and compact and mode == "Reference":
        text += ("Make each clip self-contained. Restate the established appearance, clothing, prop locations "
                 "and camera movement that still apply, even when citing an image. Honor any explicit changes. "
                 "Preserve the requested direction of motion relative to the camera across pauses and transitions.\n")
    if changed_reference and mode == "Reference":
        text += ("The supplied references have changed. Re-check the current files for identity and appearance. "
                 "Describe the action now from the previous end state, using the current bindings only. "
                 "Do not copy the neighboring description or output its labels.\n")
    if (automatic and mode == "Reference" and previous_index == index - 1 and any(
                stamp[0] != f"00:{rows[previous_index]['duration']:02d}.000"
                for stamp in STAMP.finditer(without_literals(previous)))):
        text += (f"The preceding clip already ended at global {c['start']}s. Its timestamps refer only to that clip. "
                 "Start with the achieved state after those events. Do not copy its timeline or repeat a completed "
                 "gesture, pause or line of speech unless explicitly requested. Preserve continuing motion.\n")
    if replacing:
        text += ("Regenerate only this interval. Write a fresh rendering of this part of the action. "
                 "Start with what the viewer sees unfold now. Preserve the actual states at both boundaries. "
                 "Do not reuse the opening or sentences of the adjacent clips unless the user requires it.\n")
    if request_note:
        text += NOTE_REQUEST
    guide = {"id": "sequence_compact", "title": "Compact video prompt"} if compact else guide_for_mode(mode)
    return {"schema_version": 1, "completion_policy": "single_call", "request_note": request_note, "guide": {k:v for k,v in guide.items() if k != "content"},
            "optional_reminder": optional,
            "input": {"mode": mode, "output_format": state.get("outputFormat", "official"), "duration_seconds": c["duration"], "aspect_ratio": state["aspectRatio"], "creative_brief": state["brief"],
                      "media_manifest": {"session_id": body["session_id"], "mode": mode, "assets": assets, "valid": True}},
            "media_inputs": inputs, "supporting_guides": [],
            "system_prompt": ({"custom": True, "content": state["instructions"]} if state["instructions"].strip()
                              else {"custom": False, "content": ""}),
            "messages": ([{"role": "system", "content": COMPACT_CONTRACT}] if compact else _guide_messages(mode, "")) + [{"role": "user", "content": text}]}
