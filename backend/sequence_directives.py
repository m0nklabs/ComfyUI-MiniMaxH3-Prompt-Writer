"""Structured per-chunk directives: validation, conflict rules and deterministic compilation.

Directive shape (persisted per chunk as ``chunk["directives"]``, a list):
    {"type": "start_anchor", "target": "<earlier chunk id>"}
    {"type": "frame_anchor", "role": "first" | "last", "asset": "<asset id>"}
    {"type": "camera" | "shots" | "dialogue" | "music" | "text" | "end_hold"}

``start_anchor`` must target the id of a chunk strictly earlier than the chunk that
carries it. ``frame_anchor`` pins a scene-local first or last frame to an asset id,
with at most one anchor per role. Toggle directives are bare ``{"type": ...}``
objects. Duplicate types and duplicate frame_anchor roles, unknown types, extra keys
and a missing/non-earlier target are invalid.

Conflict rules are checked only against the owning chunk's own ``instruction`` text
(Chunk Direction), never against prompts or the brief. A phrase match is negated
when one of ``no``, ``not``, ``never``, ``without``, ``don't``, ``do not`` or
``avoid`` appears within the three words before the matched phrase. Negated matches
are ignored, so instructions such as "no cuts", "no camera moves" or "static camera"
never conflict. The rule set (mirrored by the frontend) is:
    * cut/transition phrase: cut, cuts, cutting, hard cut, jump cut, match cut,
      cut to, scene change, scene transition, dissolve, wipe, crossfade
    * camera-motion phrase: camera move/moves/movement/motion/pan/tilt/zoom/dolly/
      track/orbit/crane/push/pull; standalone pan(s|ning), zoom(s|ing), dolly,
      tracking shot, crane shot, orbit(s|ing), tilt(s|ing), handheld, whip pan,
      push-in, pull-out
    * conflicts: ``camera`` directive + camera-motion phrase; ``shots`` directive +
      cut phrase; ``start_anchor`` + cut phrase.
"""
from __future__ import annotations

import re

START_ANCHOR = "start_anchor"
FRAME_ANCHOR = "frame_anchor"
FRAME_ANCHOR_ROLES = ("first", "last")
TOGGLE_TYPES = ("camera", "shots", "dialogue", "music", "text", "end_hold")
DIRECTIVE_TYPES = (START_ANCHOR, FRAME_ANCHOR) + TOGGLE_TYPES

NEGATIONS = ("no", "not", "never", "without", "avoid",
             "don't", "doesn't", "isn't", "aren't", "wasn't", "weren't", "won't", "can't", "cannot",
             "couldn't", "shouldn't", "wouldn't", "didn't")
NEGATION_RE = re.compile(r"(?i)\b(?:no|not|never|without|avoid|"
                         r"don'?t|doesn'?t|isn'?t|aren'?t|wasn'?t|weren'?t|won'?t|can'?t|cannot|"
                         r"couldn'?t|shouldn'?t|wouldn'?t|didn'?t)\b")

CUT_PATTERN = re.compile(
    r"(?i)\b(?:hard\s+cut|jump\s+cut|match\s+cut|scene\s+change|scene\s+transition|"
    r"cut\s+to|cuts?|cutting|dissolve|wipe|crossfade)\b"
)
CAMERA_PATTERN = re.compile(
    r"(?i)\b(?:camera\s+(?:moves?|movement|motion|pans?|panning|tilts?|tilting|zooms?|zooming|"
    r"dolly|tracks?|tracking|orbits?|orbiting|cranes?|push(?:es|ing)?|pull(?:s|ing)?)"
    r"|panning|pans?|zooming|zooms?"
    r"|dolly|tracking\s+shot|crane\s+shot|orbits?|orbiting|tilts?|tilting"
    r"|handheld|whip\s+pans?|push-in|pull-out)\b"
)

# Deterministic writer constraints, emitted verbatim under CURRENT CHUNK DIRECTIVES.
DIRECTIVE_LINES = {
    "camera": "Static camera: the camera does not move; no pan, tilt, zoom, dolly, tracking, orbit, "
              "crane, push-in, pull-out, handheld wobble or other camera movement.",
    "shots": "Single continuous shot: one uninterrupted take with no cuts, dissolves, wipes, crossfades, "
             "transitions or scene changes.",
    "dialogue": "No spoken dialogue: no character speaks; include no spoken lines or dialogue markup.",
    "music": "No non-diegetic music: non_diegetic_music is N/A; add no background music.",
    "text": "No on-screen text: no subtitles, captions, signs, labels, logos or watermarks.",
    "end_hold": "End hold: the clip ends on a held pose or frame.",
}

FRAME_ANCHOR_LINES = {
    "first": "Scene first frame anchor: this clip opens on the supplied scene first frame.",
    "last": "Scene last frame anchor: this clip ends on the supplied scene last frame.",
}


def start_anchor_line(target_index):
    """Compile a start_anchor for a zero-based target chunk index into scene N (1-based)."""
    return f"Start anchor: open this clip on the end state of scene {target_index + 1}."


def directive_types(directives):
    """Return the set of directive types; tolerates bare type strings for callers."""
    result = set()
    for item in directives or ():
        if isinstance(item, str):
            result.add(item)
        elif isinstance(item, dict):
            result.add(item.get("type"))
    return result


def enabled(directives, name):
    return name in directive_types(directives)


def directive_error(index, message):
    """Return a clear INVALID_SEQUENCE message for chunk index (0-based)."""
    return f"Chunk {index + 1}: {message}"


def validate_chunk_directives(chunk, index, earlier_ids):
    """Validate one chunk's directives list shape and target ordering.

    Returns the first error message (without the Chunk prefix) or None. Callers
    raise ``AssemblyError("INVALID_SEQUENCE", directive_error(index, error))``.
    """
    raw = chunk.get("directives", [])
    if not isinstance(raw, list):
        return "directives must be a list."
    seen = set()
    for number, item in enumerate(raw, 1):
        if not isinstance(item, dict):
            return f"directive {number} must be an object."
        kind = item.get("type")
        if not isinstance(kind, str) or kind not in DIRECTIVE_TYPES:
            return f"directive {number} has an unknown type."
        if kind == START_ANCHOR:
            if set(item) != {"type", "target"}:
                return "the start_anchor directive needs exactly a type and a target chunk id."
            target = item.get("target")
            if not isinstance(target, str) or not target:
                return "the start_anchor directive requires a target chunk id."
            if target not in earlier_ids:
                return "the start_anchor target must be an earlier chunk id."
            key = START_ANCHOR
        elif kind == FRAME_ANCHOR:
            if set(item) != {"type", "role", "asset"}:
                return "the frame_anchor directive needs exactly a type, a role and an asset."
            role = item.get("role")
            if not isinstance(role, str) or role not in FRAME_ANCHOR_ROLES:
                return 'the frame_anchor role must be "first" or "last".'
            asset = item.get("asset")
            if not isinstance(asset, str) or not asset:
                return "the frame_anchor directive requires a media asset id."
            key = f"{FRAME_ANCHOR}:{role}"
        elif set(item) != {"type"}:
            return f"the {kind} directive accepts only its type."
        else:
            key = kind
        if key in seen:
            if kind == FRAME_ANCHOR:
                return f"the frame_anchor directive for the {item['role']} frame is repeated."
            return f"directive type {kind!r} is repeated."
        seen.add(key)
    return None


def _negated(instruction, start):
    before = instruction[:start]
    words = re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?", before.replace("\u2019", "'"))
    return any(word.casefold() in NEGATIONS for word in words[-3:])


def unmatched(instruction, pattern):
    """Return matched phrases that are not negated within the preceding 3 words."""
    if not isinstance(instruction, str) or not instruction:
        return []
    return [match[0] for match in pattern.finditer(instruction)
            if not _negated(instruction, match.start())]


def instruction_conflicts(instruction, types):
    """Conflicts between one chunk's directives and its own Chunk Direction text."""
    conflicts = []
    cuts = unmatched(instruction, CUT_PATTERN)
    if cuts and "shots" in types:
        conflicts.append(("the single continuous shot (shots) directive", cuts[0]))
    if cuts and START_ANCHOR in types:
        conflicts.append(("the start anchor (start_anchor) directive", cuts[0]))
    moves = unmatched(instruction, CAMERA_PATTERN)
    if moves and "camera" in types:
        conflicts.append(("the static camera (camera) directive", moves[0]))
    return conflicts


def conflict_message(index, conflicts):
    parts = [f"{directive} conflicts with the phrase {phrase!r} in its Chunk Direction"
             for directive, phrase in conflicts]
    return f"Chunk {index + 1}: " + "; ".join(parts) + "."


def compile_directives(rows, index):
    """Deterministic constraint lines for the writer and planner requests.

    ``rows`` is the timeline (rows carry chunk ids); ``index`` is the zero-based
    row carrying the directives. A start_anchor resolves to scene N (target+1).
    Lines follow DIRECTIVE_TYPES order; frame anchors within one type follow
    first, then last.
    """
    chunk = rows[index]
    lines = []
    by_type = {}
    for item in chunk.get("directives", []) or ():
        kind = item.get("type") if isinstance(item, dict) else item
        by_type.setdefault(kind, []).append(item)
    for kind in DIRECTIVE_TYPES:
        items = by_type.get(kind, ())
        if not items:
            continue
        if kind == START_ANCHOR:
            target = items[0].get("target") if isinstance(items[0], dict) else None
            target_index = next((i for i, row in enumerate(rows) if row.get("id") == target), index - 1)
            lines.append(start_anchor_line(target_index))
        elif kind == FRAME_ANCHOR:
            for role in FRAME_ANCHOR_ROLES:
                if any(isinstance(item, dict) and item.get("role") == role for item in items):
                    lines.append(FRAME_ANCHOR_LINES[role])
        elif kind in DIRECTIVE_LINES:
            lines.append(DIRECTIVE_LINES[kind])
    return lines


PLANNER_DIRECTIVE_PARAGRAPH = (
    "Honor every per-interval directive listed in the intervals: a static camera interval plans no camera "
    "moves; a single continuous shot interval plans no cuts, transitions or scene changes; a start anchor "
    "interval opens in the accepted end state of the referenced earlier scene; a scene first frame anchor "
    "interval begins on the assigned first frame; a scene last frame anchor interval ends on the assigned "
    "last frame; a no-dialogue interval plans no spoken speech; a no-music interval plans no non-diegetic "
    "music; a no-text interval plans no on-screen text; an end hold interval ends on a held pose or frame. "
)
