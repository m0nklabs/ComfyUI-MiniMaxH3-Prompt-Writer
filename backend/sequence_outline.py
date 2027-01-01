"""Strict AI storyboard outline: request assembly, parsing and absolute timing.

An outline is ephemeral: it never mutates sequence state and never rewrites KEEP
scenes. The model returns one strict JSON object; anything else fails with
INVALID_SEQUENCE_OUTLINE instead of being repaired or silently replaced.
"""
from __future__ import annotations

import json
import re

from .models.contract import ModelError
from .sequence_output import LABEL

OUTLINE_MIN_SCENES = 1
OUTLINE_MAX_SCENES = 12
OUTLINE_MAX_TOTAL_SECONDS = 1500
OUTLINE_INSTRUCTION_MAX = 4000
OUTLINE_INSTRUCTIONS_MAX = 32000
DEFAULT_MAX_CHUNKS = 24
MAX_SEQUENCE_CHUNKS = 100
DEFAULT_DURATION_MIN = 1
DEFAULT_DURATION_MAX = 15

DEFAULT_AUTOMATION = {
    "structure": "keep",
    "count": 4,
    "min": 2,
    "max": 8,
    "durations": False,
    "directions": False,
    "totalSeconds": None,
    "autoApply": False,
}

AUTOMATION_KEYS = ("structure", "count", "min", "max", "durations", "directions", "totalSeconds", "autoApply")
STRUCTURES = ("keep", "exact", "range")

DEFAULT_OUTLINE_INSTRUCTIONS = """Break the story into a scene sequence for AI prompt writing. Follow the Creative Brief closely and preserve its explicit events and timing. Use the supplied structure, duration and direction controls: fill only the parts the operator enabled, and leave untoggled fields untouched.
Write each new scene direction in English as a concise, concrete, filmable development for that scene, without adding story, people, consequential props, locations or motivations. Honor kept scenes as fixed evidence and fit new scenes around their actual prompts and directions. Do not include media labels, pixel coordinates or H3 prompt formatting. Return only the JSON outline required by the contract."""

# Explicit sequence-time references in the brief: MM:SS(.fff), N seconds/sec/s,
# N minutes/min, and compound minute-second phrases. Case-insensitive; fractional
# seconds are allowed.
_MINUTES_SECONDS = re.compile(r"(?<![\d:])(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?(?![\d:])")
_COMPOUND_MINUTES_SECONDS = re.compile(
    r"(?<![\w.])(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)[\s,]+(?:and\s+)?"
    r"(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b",
    re.IGNORECASE,
)
_SECONDS_TEXT = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b", re.IGNORECASE)
_MINUTES_TEXT = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b", re.IGNORECASE)


def _number(value):
    return f"{float(value):g}"


def _error(reason, message, **details):
    raise ModelError(
        "INVALID_SEQUENCE_OUTLINE",
        message + " Nothing was applied. Adjust the storyboard settings or regenerate.",
        {"stage": "outline", "reason": reason, **details},
    )


def is_keep_chunk(chunk):
    """A chunk is fixed when locked, prompted or its non-empty direction is locked."""
    if not isinstance(chunk, dict):
        return False
    prompt = chunk.get("prompt")
    instruction = chunk.get("instruction")
    return bool(chunk.get("locked")
                or (isinstance(prompt, str) and prompt.strip())
                or (chunk.get("instructionLocked") is True
                    and isinstance(instruction, str) and instruction.strip()))


def effective_max_chunks(state):
    """Configured scene maximum; legacy drafts without maxChunks keep their current size."""
    value = state.get("maxChunks") if isinstance(state, dict) else None
    if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= MAX_SEQUENCE_CHUNKS:
        return value
    chunks = state.get("chunks") if isinstance(state, dict) else None
    count = len(chunks) if isinstance(chunks, list) else 0
    return max(DEFAULT_MAX_CHUNKS, count)


def normalize_automation(value):
    """Return the complete automation object; raise ValueError on invalid input."""
    if value is None:
        return dict(DEFAULT_AUTOMATION)
    if not isinstance(value, dict):
        raise ValueError("Storyboard automation must be an object.")
    unknown = sorted(set(value) - set(AUTOMATION_KEYS))
    if unknown:
        raise ValueError("Storyboard automation has unsupported keys: " + ", ".join(unknown) + ".")
    result = dict(DEFAULT_AUTOMATION)
    for key in AUTOMATION_KEYS:
        if key not in value:
            continue
        item = value[key]
        if key == "structure":
            if not isinstance(item, str) or item not in STRUCTURES:
                raise ValueError('Storyboard structure must be "keep", "exact" or "range".')
        elif key in {"count", "min", "max"}:
            if isinstance(item, bool) or not isinstance(item, int) or not OUTLINE_MIN_SCENES <= item <= OUTLINE_MAX_SCENES:
                raise ValueError(f"Storyboard {key} must be a whole number from {OUTLINE_MIN_SCENES} to {OUTLINE_MAX_SCENES}.")
        elif key == "totalSeconds":
            if item is not None and (isinstance(item, bool) or not isinstance(item, int)
                                     or not 1 <= item <= OUTLINE_MAX_TOTAL_SECONDS):
                raise ValueError(
                    f"Storyboard total duration must be a whole number from 1 to {OUTLINE_MAX_TOTAL_SECONDS} seconds, or null."
                )
        elif not isinstance(item, bool):
            raise ValueError(f"Storyboard {key} must be true or false.")
        result[key] = item
    if result["min"] > result["max"]:
        raise ValueError("Storyboard minimum scenes cannot exceed the maximum.")
    return result


def duration_bounds(state):
    """The active whole-second duration range, defaulting to the sequence range."""
    value = state.get("durationRange") if isinstance(state, dict) else None
    if isinstance(value, dict):
        return value["min"], value["max"]
    return DEFAULT_DURATION_MIN, DEFAULT_DURATION_MAX


def default_seconds(state):
    """The sequence's default new-chunk duration, clamped to the active range."""
    value = state.get("defaultDuration") if isinstance(state, dict) else None
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    low, high = duration_bounds(state)
    return min(max(10, low), high)


def target_segments(state, automation=None):
    """Merged intervals of reachable storyboard totals, or None without a target."""
    automation = automation if automation is not None else _automation(state)
    if automation.get("totalSeconds") is None:
        return None
    chunks = state.get("chunks") if isinstance(state, dict) else None
    chunks = chunks if isinstance(chunks, list) else []
    kept = [chunk for chunk in chunks if is_keep_chunk(chunk)]
    keep_count = len(kept)
    keep_total = sum(chunk["duration"] for chunk in kept)
    low, high = duration_bounds(state)
    structure = automation["structure"]
    if structure == "keep":
        new_min = new_max = max(0, len(chunks) - keep_count)
    elif structure == "exact":
        new_min = new_max = max(0, automation["count"] - keep_count)
    else:
        new_min = max(0, automation["min"] - keep_count)
        new_max = max(0, automation["max"] - keep_count)
    segments = []
    for count in range(new_min, new_max + 1):
        minimum = keep_total + count * low
        maximum = keep_total + count * high
        if segments and minimum <= segments[-1][1] + 1:
            segments[-1] = (segments[-1][0], max(segments[-1][1], maximum))
        else:
            segments.append((minimum, maximum))
    return segments


def target_range(state, automation=None):
    """Overall (minimum, maximum) reachable storyboard total, or None without a target."""
    segments = target_segments(state, automation)
    if segments is None:
        return None
    return segments[0][0], segments[-1][1]


def target_reachable(state, automation=None):
    """True when an allowed integer scene count can hit the exact total target."""
    segments = target_segments(state, automation)
    if segments is None:
        return True
    settings = automation if automation is not None else _automation(state)
    target = settings["totalSeconds"]
    return any(minimum <= target <= maximum for minimum, maximum in segments)


def format_target_segments(segments):
    parts = [str(minimum) if minimum == maximum else f"{_number(minimum)}–{_number(maximum)}"
             for minimum, maximum in segments]
    if len(parts) <= 1:
        return "".join(parts)
    return ", ".join(parts[:-1]) + " or " + parts[-1]


def required_seconds(brief):
    """Latest explicit sequence-time reference in the brief, or None."""
    if not isinstance(brief, str):
        return None
    values = []
    for match in _MINUTES_SECONDS.finditer(brief):
        minutes, seconds, fraction = match.groups()
        value = int(minutes) * 60 + int(seconds)
        if fraction:
            value += int(fraction) / (10 ** len(fraction))
        values.append(value)
    for match in _COMPOUND_MINUTES_SECONDS.finditer(brief):
        values.append(float(match[1]) * 60 + float(match[2]))
    for pattern, scale in ((_MINUTES_TEXT, 60), (_SECONDS_TEXT, 1)):
        for match in pattern.finditer(brief):
            values.append(float(match[1]) * scale)
    if not values:
        return None
    value = max(values)
    return int(value) if float(value).is_integer() else float(value)


def _automation(state):
    value = state.get("automation") if isinstance(state, dict) else None
    try:
        return normalize_automation(value)
    except ValueError as error:
        _error("invalid_settings", f"Storyboard settings are invalid: {error}")


def _chunks(state):
    chunks = state.get("chunks") if isinstance(state, dict) else None
    if not isinstance(chunks, list) or not chunks:
        _error("invalid_state", "The sequence has no scenes to plan a storyboard for.")
    return chunks


def _check_target(state, automation, chunks):
    """Reject settings that leave no storyboard work or cannot hold the KEEP scenes."""
    keep_count = sum(1 for chunk in chunks if is_keep_chunk(chunk))
    structure = automation["structure"]
    if automation["totalSeconds"] is not None and not automation["durations"]:
        _error(
            "total_duration_requires_durations",
            "Turn on AI durations to use a total duration target.",
        )
    if structure == "keep" and not automation["durations"] and not automation["directions"]:
        _error(
            "no_automation_target",
            "Storyboard planning is off: Keep structure with both AI scene durations and AI scene directions "
            "disabled would change nothing. Turn on a storyboard control first.",
        )
    if structure == "exact" and keep_count > automation["count"]:
        _error(
            "keep_count",
            f"The sequence keeps {keep_count} fixed scenes, but Exact structure asks for exactly {automation['count']}. "
            "Reduce KEEP scenes, raise the count, or choose another structure.",
            keep_count=keep_count,
            target_count=automation["count"],
        )
    if structure == "range" and keep_count > automation["max"]:
        _error(
            "keep_count",
            f"The sequence keeps {keep_count} fixed scenes, but Range allows at most {automation['max']}. "
            "Reduce KEEP scenes or raise the Range maximum.",
            keep_count=keep_count,
            maximum=automation["max"],
        )
    segments = target_segments(state, automation)
    if segments is not None and not target_reachable(state, automation):
        minimum, maximum = segments[0][0], segments[-1][1]
        _error(
            "target_unreachable",
            f"The total duration target of {_number(automation['totalSeconds'])} seconds is not reachable: "
            "with the current structure, duration range and fixed KEEP scenes, the storyboard can total "
            f"{format_target_segments(segments)} seconds. Adjust the target, scene count or duration range.",
            target_total_seconds=automation["totalSeconds"],
            minimum_total_seconds=minimum,
            maximum_total_seconds=maximum,
        )
    return keep_count


def maximum_seconds(state, automation=None):
    """Largest total duration reachable under these settings and fixed KEEP scenes."""
    automation = automation or _automation(state)
    chunks = _chunks(state)
    _low, high = duration_bounds(state)
    keep_total = sum(chunk["duration"] for chunk in chunks if is_keep_chunk(chunk))
    structure = automation["structure"]
    if structure == "keep":
        if automation["durations"]:
            extras = sum(high for chunk in chunks if not is_keep_chunk(chunk))
        else:
            extras = sum(chunk["duration"] for chunk in chunks if not is_keep_chunk(chunk))
        return keep_total + extras
    keep_count = sum(1 for chunk in chunks if is_keep_chunk(chunk))
    if structure == "exact":
        new_count = max(0, automation["count"] - keep_count)
    else:
        new_count = max(0, automation["max"] - keep_count)
    unit = high if automation["durations"] else default_seconds(state)
    return keep_total + new_count * unit


def _outline_contract(automation, low, high, required, scene_count):
    structure = automation["structure"]
    lines = [
        "STORYBOARD OUTLINE CONTRACT",
        'Return exactly one JSON object of the form {"scenes":[...]}. Return JSON only: no Markdown fences, '
        "no commentary and no text outside the JSON.",
    ]
    if structure == "keep":
        lines.append(
            f"Structure keep: return exactly {scene_count} scenes, one per current scene position. At each position "
            "where the current scene is KEEP, return a KEEP entry carrying that exact keep_id; every other position "
            "is a new entry."
        )
    elif structure == "exact":
        lines.append(
            f"Structure exact: return exactly {automation['count']} scenes. Every KEEP id must appear exactly once in "
            "the current relative order; all other scenes are new entries."
        )
    else:
        lines.append(
            f"Structure range: return between {automation['min']} and {automation['max']} scenes. Every KEEP id must "
            "appear exactly once in the current relative order; all other scenes are new entries."
        )
    lines.append(
        'A KEEP entry is {"keep_id":"<scene id>"} with no other keys. Use each KEEP id exactly once: never an unknown '
        "scene id, a non-KEEP scene id or a repeated id."
    )
    enabled = []
    if automation["durations"]:
        enabled.append(f"duration: a whole number of seconds from {low} to {high}")
    if automation["directions"]:
        enabled.append("instruction: a non-empty English scene direction of at most 4000 characters")
    if enabled:
        lines.append("A new entry must include exactly these fields: " + "; ".join(enabled) + ". Any other field or any missing field is invalid.")
    else:
        lines.append("A new entry is an empty object with no keys.")
    if not automation["durations"]:
        lines.append("New entries must not include a duration; the sequence supplies each new scene's duration.")
    if not automation["directions"]:
        lines.append("New entries must not include an instruction; new directions stay empty.")
    else:
        lines.append(
            "Directions must not include media labels such as <Subject 1>, <Picture 2>, <Video 1> or <Audio 1>, "
            "pixel coordinates or H3 prompt format headings."
        )
    lines.append("No unknown keys or duplicate JSON keys are allowed anywhere.")
    lines.append(
        "KEEP scenes are fixed evidence: preserve their prompts and directions untouched and fit new scenes around them."
    )
    if required is not None:
        lines.append(
            f"The brief references an explicit event at {_number(required)} seconds from sequence start. The total "
            f"duration of all scenes must be at least {_number(required)} seconds; do not move events to make them fit."
        )
    else:
        lines.append("Preserve the brief's explicit event timing in the scene progression.")
    if automation["totalSeconds"] is not None:
        lines.append(
            "The total duration of all scenes, including KEEP scenes, must be exactly "
            f"{_number(automation['totalSeconds'])} seconds."
        )
    return "\n".join(lines)


def _outline_payload(state, automation, low, high, default, keep_ids, required):
    chunks = state["chunks"]
    structure = automation["structure"]
    if structure == "keep":
        target_count, target_range = len(chunks), None
    elif structure == "exact":
        target_count, target_range = automation["count"], None
    else:
        target_count, target_range = None, {"min": automation["min"], "max": automation["max"]}
    new_keys = (["duration"] if automation["durations"] else []) + (
        ["instruction"] if automation["directions"] else []
    )
    scenes = []
    for position, chunk in enumerate(chunks, 1):
        row = {
            "position": position,
            "id": chunk["id"],
            "duration": chunk["duration"],
            "instruction": chunk["instruction"],
            "keep": is_keep_chunk(chunk),
        }
        if is_keep_chunk(chunk):
            row["prompt"] = chunk["prompt"]
        scenes.append(row)
    output_fields = {
        "root_keys": ["scenes"],
        "keep_entry_keys": ["keep_id"],
        "new_entry_keys": new_keys,
        "scene_count": target_count if target_count is not None else target_range,
        "keep_order": (
            "Keep each KEEP id exactly once at its current scene position; non-KEEP positions are new entries."
            if structure == "keep"
            else "Keep every KEEP id exactly once in the current relative order."
        ),
        "duration": f"whole seconds from {low} to {high}" if automation["durations"] else None,
        "instruction": (
            "non-empty English text up to 4000 characters without media labels, pixel coordinates or H3 format headings"
            if automation["directions"]
            else None
        ),
    }
    if required is not None:
        output_fields["minimum_total_seconds"] = required
    if automation["totalSeconds"] is not None:
        output_fields["target_total_seconds"] = automation["totalSeconds"]
    payload = {
        "brief": state["brief"],
        "automation": automation,
        "duration_range": {"min": low, "max": high},
        "default_duration": default,
        "target_count": target_count,
        "target_range": target_range,
        "current_scene_count": len(chunks),
        "keep_ids": keep_ids,
        "scenes": scenes,
    }
    if required is not None:
        payload["required_seconds"] = required
    if automation["totalSeconds"] is not None:
        payload["target_total_seconds"] = automation["totalSeconds"]
    payload["output_fields"] = output_fields
    return payload


def assemble_outline(state, body):
    """Build the single outline request. Never includes the writer instructions."""
    automation = _automation(state)
    chunks = _chunks(state)
    low, high = duration_bounds(state)
    default = default_seconds(state)
    _check_target(state, automation, chunks)
    keep_ids = [chunk["id"] for chunk in chunks if is_keep_chunk(chunk)]
    required = required_seconds(state.get("brief"))
    if required is not None:
        maximum = maximum_seconds(state, automation)
        if maximum < required:
            _error(
                "timing_conflict",
                f"The storyboard can cover at most {_number(maximum)} seconds with the current structure, duration "
                f"range and fixed KEEP scenes, but the brief references an explicit event at {_number(required)} "
                "seconds from sequence start. Increase the scene count or durations, or adjust the brief.",
                maximum_seconds=maximum,
                required_seconds=required,
            )
    if automation["totalSeconds"] is not None and required is not None and automation["totalSeconds"] < required:
        _error(
            "timing_conflict",
            f"The total duration target of {_number(automation['totalSeconds'])} seconds is below the brief's "
            f"explicit event at {_number(required)} seconds from sequence start. Raise the target or adjust the brief.",
            target_total_seconds=automation["totalSeconds"],
            required_seconds=required,
        )
    contract = _outline_contract(automation, low, high, required, len(chunks))
    instructions = state.get("outlineInstructions", DEFAULT_OUTLINE_INSTRUCTIONS)
    if not isinstance(instructions, str):
        instructions = DEFAULT_OUTLINE_INSTRUCTIONS
    custom = instructions if instructions.strip() else ""
    system_content = f"{custom}\n\n{contract}" if custom else contract
    payload = _outline_payload(state, automation, low, high, default, keep_ids, required)
    return {
        "schema_version": 1,
        "completion_policy": "single_call",
        "sequence_stage": "outline",
        "guide": {"id": "sequence_outline", "title": "Sequence storyboard outline"},
        "input": {
            "mode": "T2VA",
            "aspect_ratio": state["aspectRatio"],
            "creative_brief": state["brief"],
            "media_manifest": {"session_id": body["session_id"], "mode": "T2VA", "assets": [], "valid": True},
        },
        "media_inputs": [],
        "supporting_guides": [],
        "system_prompt": {"custom": bool(custom), "content": system_content},
        "messages": [
            {"role": "system", "content": system_content},
            {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
        ],
    }


def parse_outline(text, state):
    """Validate the strict outline JSON once and resolve the ephemeral outline event."""
    automation = _automation(state)
    chunks = _chunks(state)
    low, high = duration_bounds(state)
    default = default_seconds(state)
    structure = automation["structure"]
    durations_on = automation["durations"]
    directions_on = automation["directions"]
    keep_ids = [chunk["id"] for chunk in chunks if is_keep_chunk(chunk)]
    dropped_ids = [chunk["id"] for chunk in chunks if not is_keep_chunk(chunk)]
    _check_target(state, automation, chunks)
    required = required_seconds(state.get("brief"))

    if not isinstance(text, str) or not text.strip():
        _error("empty_output", "The model returned no storyboard outline.")
    value = text.strip()
    fence = re.fullmatch(r"```(?:json)?\s*\n([\s\S]*?)\n```", value)
    if fence:
        value = fence[1]

    def unique_fields(pairs):
        result = {}
        for key, item in pairs:
            if key in result:
                _error("duplicate_field", "The model repeated a JSON key, so the outline is ambiguous.", field=key)
            result[key] = item
        return result

    try:
        plan = json.loads(value, object_pairs_hook=unique_fields)
    except json.JSONDecodeError as error:
        _error(
            "invalid_json",
            "The model returned an unreadable storyboard format.",
            diagnostic="outline returned invalid JSON",
            line=error.lineno,
            column=error.colno,
        )
    if not isinstance(plan, dict):
        _error("invalid_structure", "The model returned an unsupported storyboard structure.")
    if "scenes" not in plan:
        _error("invalid_structure", "The model returned an unsupported storyboard structure.", received_fields=list(plan))
    extra_root = sorted(set(plan) - {"scenes"})
    if extra_root:
        _error("extra_fields", "The model added unsupported top-level outline fields.", fields=extra_root)
    scenes = plan["scenes"]
    if not isinstance(scenes, list):
        _error("invalid_structure", "The model did not return a list of storyboard scenes.")
    if structure == "range":
        if not automation["min"] <= len(scenes) <= automation["max"]:
            _error(
                "scene_count",
                f"The model returned {len(scenes)} storyboard scenes, but Range structure requires between "
                f"{automation['min']} and {automation['max']} scenes.",
                received_scenes=len(scenes),
                minimum=automation["min"],
                maximum=automation["max"],
            )
    else:
        expected = len(chunks) if structure == "keep" else automation["count"]
        if len(scenes) != expected:
            _error(
                "scene_count",
                f"The model returned {len(scenes)} storyboard scenes, but {structure.title()} structure requires exactly {expected}.",
                received_scenes=len(scenes),
                expected_scenes=expected,
            )
    limit = effective_max_chunks(state)
    if len(scenes) > limit:
        _error(
            "scene_count",
            f"The model returned {len(scenes)} storyboard scenes, above the configured maximum of {limit}. "
            "Raise the maximum scenes or lower the storyboard scene count.",
            received_scenes=len(scenes),
            maximum=limit,
        )

    entries = []
    for scene_number, scene in enumerate(scenes, 1):
        if not isinstance(scene, dict):
            _error("invalid_structure", f"The model returned an unreadable storyboard scene {scene_number}.", scene=scene_number)
        if "keep_id" in scene:
            extra = sorted(set(scene) - {"keep_id"})
            if extra:
                _error(
                    "extra_fields",
                    f"The model added unsupported fields to KEEP scene {scene_number}, which accepts only keep_id.",
                    scene=scene_number,
                    fields=extra,
                )
            keep_id = scene["keep_id"]
            if not isinstance(keep_id, str) or not keep_id:
                _error("invalid_field", f"The model returned an invalid keep_id for storyboard scene {scene_number}.", scene=scene_number, field="keep_id")
            entries.append(("keep", scene_number, keep_id))
            continue
        allowed = set()
        if durations_on:
            allowed.add("duration")
        if directions_on:
            allowed.add("instruction")
        extra = sorted(set(scene) - allowed)
        if extra:
            _error(
                "extra_fields",
                f"The model added unsupported fields to storyboard scene {scene_number}.",
                scene=scene_number,
                fields=extra,
            )
        missing = sorted(allowed - set(scene))
        if missing:
            field = missing[0]
            _error(
                "missing_field",
                f"The model omitted the {field} for storyboard scene {scene_number}.",
                scene=scene_number,
                field=field,
            )
        entries.append(("new", scene_number, scene))

    chunk_by_id = {chunk["id"]: chunk for chunk in chunks}
    output_keep = [(scene_number, keep_id) for kind, scene_number, keep_id in entries if kind == "keep"]
    seen = set()
    for scene_number, keep_id in output_keep:
        if keep_id in seen:
            _error("duplicate_keep", f"The outline lists KEEP scene {keep_id!r} more than once.", scene=scene_number, keep_id=keep_id)
        seen.add(keep_id)
        if keep_id not in chunk_by_id:
            _error("unknown_keep_id", f"The outline keeps scene {keep_id!r}, which is not in the sequence.", scene=scene_number, keep_id=keep_id)
        if keep_id not in keep_ids:
            _error(
                "non_keep_id",
                f"The outline keeps scene {keep_id!r}, but that scene is not fixed: it has an empty prompt, "
                "no locked direction and no KEEP lock.",
                scene=scene_number,
                keep_id=keep_id,
            )
    missing_keep = [keep_id for keep_id in keep_ids if keep_id not in seen]
    if missing_keep:
        _error(
            "keep_missing",
            "The outline omitted fixed KEEP scene(s): " + ", ".join(missing_keep) + ". Every KEEP scene must appear exactly once.",
            missing_keep_ids=missing_keep,
            keep_ids=keep_ids,
        )
    if structure == "keep":
        for position, chunk in enumerate(chunks, 1):
            kind, _scene_number, payload = entries[position - 1]
            if is_keep_chunk(chunk):
                if kind != "keep" or payload != chunk["id"]:
                    _error(
                        "keep_position",
                        f"The outline moved or replaced fixed scene {chunk['id']!r} at position {position}; Keep structure "
                        "must place each KEEP id at its current position.",
                        scene=position,
                        expected_keep_id=chunk["id"],
                    )
            elif kind == "keep":
                _error(
                    "keep_position",
                    f"The outline placed KEEP scene {payload!r} at position {position}, where the current scene is not "
                    "fixed; Keep structure keeps KEEP scenes at their current positions.",
                    scene=position,
                    keep_id=payload,
                )
    else:
        returned_keep = [keep_id for _scene_number, keep_id in output_keep]
        if returned_keep != keep_ids:
            _error(
                "keep_order",
                "The outline changed the relative order of fixed KEEP scenes. Keep every KEEP id in its current relative order.",
                expected_keep_ids=keep_ids,
                received_keep_ids=returned_keep,
            )

    resolved = []
    total_seconds = 0
    for position, (kind, scene_number, payload) in enumerate(entries):
        if kind == "keep":
            chunk = chunk_by_id[payload]
            resolved.append({"keep_id": payload})
            total_seconds += chunk["duration"]
            continue
        if durations_on:
            duration = payload["duration"]
            if isinstance(duration, bool) or not isinstance(duration, int):
                _error(
                    "invalid_duration",
                    f"Storyboard scene {scene_number} duration must be a whole number of seconds.",
                    scene=scene_number,
                    received=duration,
                )
            if not low <= duration <= high:
                _error(
                    "duration_out_of_range",
                    f"Storyboard scene {scene_number} duration {duration} is outside the {low}-{high} second range.",
                    scene=scene_number,
                    duration=duration,
                    minimum=low,
                    maximum=high,
                )
        elif structure == "keep":
            duration = chunks[position]["duration"]
        else:
            duration = default
        if directions_on:
            instruction = payload["instruction"]
            if not isinstance(instruction, str):
                _error("invalid_instruction", f"Storyboard scene {scene_number} instruction must be text.", scene=scene_number)
            instruction = instruction.strip()
            if not instruction:
                _error("instruction_empty", f"Storyboard scene {scene_number} has an empty instruction.", scene=scene_number)
            if len(instruction) > OUTLINE_INSTRUCTION_MAX:
                _error(
                    "instruction_too_long",
                    f"Storyboard scene {scene_number} instruction exceeds {OUTLINE_INSTRUCTION_MAX} characters.",
                    scene=scene_number,
                    length=len(instruction),
                    maximum=OUTLINE_INSTRUCTION_MAX,
                )
            label = LABEL.search(instruction)
            if label:
                _error(
                    "media_label",
                    f"Storyboard scene {scene_number} instruction contains media label {label[0]!r}; new directions must not name media labels.",
                    scene=scene_number,
                    label=label[0],
                )
        else:
            instruction = ""
        resolved.append({"duration": duration, "instruction": instruction})
        total_seconds += duration
    if required is not None and total_seconds < required:
        _error(
            "timing_conflict",
            f"The storyboard totals {total_seconds} seconds, but the brief references an explicit event at {_number(required)} "
            "seconds from sequence start; the storyboard must cover that time.",
            total_seconds=total_seconds,
            required_seconds=required,
        )
    target = automation["totalSeconds"]
    if target is not None and total_seconds != target:
        _error(
            "total_seconds",
            f"The storyboard totals {total_seconds} seconds, but the total duration target is {_number(target)} seconds.",
            total_seconds=total_seconds,
            target_total_seconds=target,
        )
    return {
        "type": "outline",
        "outline": {
            "scenes": resolved,
            "automation": automation,
            "duration_range": {"min": low, "max": high},
            "total_seconds": total_seconds,
            "required_seconds": required,
            "keep_ids": keep_ids,
            "dropped_ids": dropped_ids,
        },
    }
