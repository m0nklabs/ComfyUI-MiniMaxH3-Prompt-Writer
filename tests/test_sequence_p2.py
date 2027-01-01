import copy
import json
import unittest
from unittest.mock import patch

from backend.assembly import AssemblyError
from backend.media import MediaError
from backend.models.contract import ModelError
from backend.sequence import (assemble_chunk, conditioning, plain_chunk_prompt, snapshot_media, timeline,
                              validate_sequence)
from backend.sequence_continuity import same_media
from backend.sequence_directives import (DIRECTIVE_LINES, DIRECTIVE_TYPES, FRAME_ANCHOR_LINES,
                                         PLANNER_DIRECTIVE_PARAGRAPH, compile_directives, instruction_conflicts)
from backend.sequence_outline import is_keep_chunk, parse_outline
from backend.sequence_plan import assemble_plan
from backend.sequence_routes import run_sequence
from tests import test_sequence as fixtures
from tests.test_sequence import body, draft
from tests.test_sequence_p1 import auto, make_state, outline_json, outline_request

I2VA_ALIGNMENT = ("For the target video, at 0.00 seconds into the target video, "
                  "<Picture 1> (from [Shot 1]) is fully referenced.")
FL2VA_ALIGNMENT = ("How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with "
                   "the 0.00-second mark of the target video; Picture 2 (from Shot 2) aligns with the "
                   "10.00-second mark of the target video.")
L2VA_ALIGNMENT = ("How the reference pictures align with the target video — <Picture 1> (from [Shot 1]) aligns "
                  "with the 10.00-second mark of the target video.")


def official(narrative, sound="Distant traffic.", music="N/A"):
    return (f"integrated_multimodal_description: {narrative}\n\n"
            f"overall_soundscape: {sound}\n\nnon_diegetic_music: {music}")


def reference_prompt():
    return """subject_definitions:
<Subject 1> is the person whose appearance comes from <Picture 2>.
<Picture 1> is the first frame of [Shot 1].
<Picture 3> is the last frame of [Shot 1].

summary: [keyframe completion + reference generation] <Subject 1> stands by the window in <Picture 1>.

retention_analysis: <Subject 1> is fully_preserved. <Picture 1> and <Picture 3> are fully_preserved frame anchors.

detailed_description: Live-action. A fixed medium view.
[Shot 1] Duration: 10 seconds. <Subject 1> stands by the window in <Picture 1>, then turns away.

overall_soundscape: Distant traffic.

non_diegetic_music: N/A"""


def image_assets(*ids):
    return {key: dict(id=key, type="image", filename=key + ".png", content_url="/media/" + key,
                      content_revision=1, prepared_width=512, prepared_height=512) for key in ids}


def snapshot(state, assets, session="sequence-test"):
    with patch("backend.sequence.STORE") as store, \
            patch("backend.sequence._asset_data_uri", side_effect=lambda *args: "bytes-" + args[1]):
        def store_get(_session, key):
            if key not in assets:
                raise MediaError("MEDIA_NOT_FOUND", "The media asset was not found in this session.")
            return assets[key]
        store.get.side_effect = store_get
        store.public.side_effect = lambda asset: copy.deepcopy(asset)
        return snapshot_media(state, session)


class FrameAnchorDirectiveTests(unittest.TestCase):
    def test_frame_anchor_is_a_directive_type_without_conflict_rules(self):
        self.assertIn("frame_anchor", DIRECTIVE_TYPES)
        self.assertEqual(instruction_conflicts("A hard cut with the camera panning.", {"frame_anchor"}), [])
        state = draft(3)
        state["chunks"][1]["instruction"] = "Hard cut; the camera pans."
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                                            {"type": "frame_anchor", "role": "last", "asset": "la"}]
        validated = validate_sequence(body(state))
        self.assertEqual(validated["chunks"][1]["directives"],
                         [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                          {"type": "frame_anchor", "role": "last", "asset": "la"}])

    def test_invalid_frame_anchor_shapes_and_duplicate_roles_are_rejected(self):
        cases = [
            ([{"type": "frame_anchor"}], "needs exactly a type, a role and an asset"),
            ([{"type": "frame_anchor", "role": "first"}], "needs exactly a type, a role and an asset"),
            ([{"type": "frame_anchor", "role": "first", "asset": "fa", "extra": 1}],
             "needs exactly a type, a role and an asset"),
            ([{"type": "frame_anchor", "role": "middle", "asset": "fa"}], 'role must be "first" or "last"'),
            ([{"type": "frame_anchor", "role": 1, "asset": "fa"}], 'role must be "first" or "last"'),
            ([{"type": "frame_anchor", "role": "first", "asset": ""}], "requires a media asset id"),
            ([{"type": "frame_anchor", "role": "first", "asset": 5}], "requires a media asset id"),
            ([{"type": "frame_anchor", "role": "first", "asset": "fa"},
              {"type": "frame_anchor", "role": "first", "asset": "fb"}], "repeated"),
            ([{"type": "frame_anchor", "role": "last", "asset": "la"},
              {"type": "frame_anchor", "role": "last", "asset": "lb"}], "repeated"),
            ([{"type": "camera"}, {"type": "camera"}], "repeated"),
            ([{"type": "start_anchor", "target": "c0"}, {"type": "start_anchor", "target": "c0"}], "repeated"),
        ]
        for directives, wording in cases:
            with self.subTest(directives=directives, wording=wording):
                state = draft(3)
                state["chunks"][1]["directives"] = directives
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(body(state))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertIn("Chunk 2:", error.exception.message)
                self.assertIn(wording, error.exception.message)

    def test_global_boundary_conflicts_are_rejected_on_their_chunks(self):
        for boundary, chunk_index, role, other in (("first", 0, "first", "last"),
                                                    ("last", 2, "last", "first")):
            with self.subTest(boundary=boundary, role=role):
                state = draft(3)
                state[boundary] = "global-frame"
                state["chunks"][chunk_index]["directives"] = [{"type": "frame_anchor", "role": role, "asset": "scoped"}]
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(body(state))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertIn(f"Chunk {chunk_index + 1}:", error.exception.message)
                self.assertIn(f"global {role} frame", error.exception.message)
                self.assertIn(f"scene {role} frame anchor", error.exception.message)
        # A global first frame does not conflict with a scene last anchor at the opening.
        state = draft(3)
        state["first"] = "global-first"
        state["chunks"][0]["directives"] = [{"type": "frame_anchor", "role": "last", "asset": "scoped-last"}]
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "scoped-first"},
                                            {"type": "frame_anchor", "role": "last", "asset": "scoped-last"}]
        validate_sequence(body(state))


class FrameAnchorConditioningTests(unittest.TestCase):
    def test_middle_chunk_scoped_roles_derive_modes_and_bindings(self):
        state = draft(3)
        self.assertEqual(conditioning(state, 1), ("T2VA", []))
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"}]
        self.assertEqual(conditioning(state, 1), ("I2VA", [("fa", "First frame")]))
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "last", "asset": "la"}]
        self.assertEqual(conditioning(state, 1), ("L2VA", [("la", "Last frame")]))
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                                            {"type": "frame_anchor", "role": "last", "asset": "la"}]
        self.assertEqual(conditioning(state, 1), ("FL2VA", [("fa", "First frame"), ("la", "Last frame")]))
        state["references"] = ["r"]
        self.assertEqual(conditioning(state, 1),
                         ("Reference", [("fa", "First frame"), ("r", "Reference"), ("la", "Last frame")]))

    def test_global_boundary_frames_take_precedence_over_scoped_anchors(self):
        state = draft(3)
        state.update(first="global-first", last="global-last")
        state["chunks"][0]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "scoped-first"}]
        state["chunks"][2]["directives"] = [{"type": "frame_anchor", "role": "last", "asset": "scoped-last"}]
        self.assertEqual(conditioning(state, 0), ("I2VA", [("global-first", "First frame")]))
        self.assertEqual(conditioning(state, 1), ("T2VA", []))
        self.assertEqual(conditioning(state, 2), ("L2VA", [("global-last", "Last frame")]))
        state["first"] = None
        state["last"] = None
        self.assertEqual(conditioning(state, 0), ("I2VA", [("scoped-first", "First frame")]))
        self.assertEqual(conditioning(state, 2), ("L2VA", [("scoped-last", "Last frame")]))

    def test_same_media_detects_scoped_anchor_differences(self):
        state = draft(3)
        self.assertTrue(same_media(state, 0, 1))
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"}]
        self.assertFalse(same_media(state, 0, 1))
        state = draft(4)
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"}]
        state["chunks"][2]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"}]
        self.assertTrue(same_media(state, 1, 2))
        state["chunks"][2]["directives"] = [{"type": "frame_anchor", "role": "last", "asset": "la"}]
        self.assertFalse(same_media(state, 1, 2))


class FrameAnchorCompilationTests(unittest.TestCase):
    def test_compile_directives_orders_frame_lines_deterministically(self):
        state = draft(3)
        state["chunks"][1]["directives"] = [
            {"type": "music"},
            {"type": "frame_anchor", "role": "last", "asset": "la"},
            {"type": "frame_anchor", "role": "first", "asset": "fa"},
            {"type": "shots"},
            {"type": "start_anchor", "target": "c0"},
            {"type": "end_hold"},
        ]
        self.assertEqual(FRAME_ANCHOR_LINES,
                         {"first": "Scene first frame anchor: this clip opens on the supplied scene first frame.",
                          "last": "Scene last frame anchor: this clip ends on the supplied scene last frame."})
        self.assertEqual(compile_directives(timeline(state), 1), [
            "Start anchor: open this clip on the end state of scene 1.",
            FRAME_ANCHOR_LINES["first"],
            FRAME_ANCHOR_LINES["last"],
            DIRECTIVE_LINES["shots"],
            DIRECTIVE_LINES["music"],
            DIRECTIVE_LINES["end_hold"],
        ])
        text = assemble_chunk(state, 1, body(state), snapshot(state, image_assets("fa", "la")))["messages"][-1]["content"]
        self.assertIn("CURRENT CHUNK DIRECTIVES", text)
        for line in (FRAME_ANCHOR_LINES["first"], FRAME_ANCHOR_LINES["last"]):
            self.assertIn("- " + line, text)

    def test_planner_paragraph_and_interval_directives_cover_scoped_anchors(self):
        state = draft(3)
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                                            {"type": "frame_anchor", "role": "last", "asset": "la"}]
        assembled = assemble_plan(state, body(state), [0, 1, 2], timeline(state))
        payload = json.loads(assembled["messages"][-1]["content"])
        self.assertEqual(payload["intervals"][1]["directives"],
                         [FRAME_ANCHOR_LINES["first"], FRAME_ANCHOR_LINES["last"]])
        self.assertNotIn("directives", payload["intervals"][0])
        self.assertIn("a scene first frame anchor interval begins on the assigned first frame",
                      PLANNER_DIRECTIVE_PARAGRAPH)
        self.assertIn("a scene last frame anchor interval ends on the assigned last frame",
                      PLANNER_DIRECTIVE_PARAGRAPH)
        self.assertIn(PLANNER_DIRECTIVE_PARAGRAPH, assembled["system_prompt"]["content"])
        self.assertIn(PLANNER_DIRECTIVE_PARAGRAPH, assembled["messages"][0]["content"])


class FrameAnchorAssemblyTests(unittest.TestCase):
    def test_scoped_bindings_and_last_frame_sentence(self):
        state = draft(3)
        assets = image_assets("fa", "la", "gf", "gl")
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                                            {"type": "frame_anchor", "role": "last", "asset": "la"}]
        media = snapshot(state, assets)
        middle = assemble_chunk(state, 1, body(state), media)
        text = middle["messages"][-1]["content"]
        self.assertEqual(middle["input"]["mode"], "FL2VA")
        self.assertIn("scene first frame → <Picture 1> (First frame):", text)
        self.assertIn("scene last frame → <Picture 2> (Last frame):", text)
        self.assertIn("Match the supplied last frame at this target's end.", text)
        # An interior first anchor without a last anchor gets no last-frame requirement.
        first_only = draft(3)
        first_only["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"}]
        text = assemble_chunk(first_only, 1, body(first_only), snapshot(first_only, assets))["messages"][-1]["content"]
        self.assertIn("scene first frame → <Picture 1> (First frame):", text)
        self.assertNotIn("Match the supplied last frame at this target's end.", text)
        # Global boundary frames keep the existing labels.
        global_state = draft(3)
        global_state.update(first="gf", last="gl")
        media = snapshot(global_state, assets)
        opening = assemble_chunk(global_state, 0, body(global_state), media)["messages"][-1]["content"]
        self.assertIn("first frame → <Picture 1> (First frame):", opening)
        self.assertNotIn("scene first frame →", opening)
        ending = assemble_chunk(global_state, 2, body(global_state), media)["messages"][-1]["content"]
        self.assertIn("last frame → <Picture 1> (Last frame):", ending)
        self.assertNotIn("scene last frame →", ending)
        self.assertIn("Match the supplied last frame at this target's end.", ending)
        # Reference mode keeps its role labels for scoped frames.
        reference_state = draft(3)
        reference_state["references"] = ["r"]
        reference_state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                                                      {"type": "frame_anchor", "role": "last", "asset": "la"}]
        reference_media = snapshot(reference_state, image_assets("fa", "la", "r"))
        reference_middle = assemble_chunk(reference_state, 1, body(reference_state), reference_media)
        text = reference_middle["messages"][-1]["content"]
        self.assertEqual(reference_middle["input"]["mode"], "Reference")
        self.assertIn("scene first frame → <Picture 1> (First frame):", text)
        self.assertIn("reference 1 → <Picture 2> (Reference):", text)
        self.assertIn("scene last frame → <Picture 3> (Last frame):", text)

    def test_official_alignment_validation_follows_scoped_roles(self):
        assets = image_assets("fa", "la")
        cases = [
            ("first", I2VA_ALIGNMENT, "I2VA",
             official("[Shot 1] Duration: 10 seconds. <Picture 1> opens the room. She walks.")),
            ("last", L2VA_ALIGNMENT, "L2VA",
             official("[Shot 1] Duration: 10 seconds. She walks toward <Picture 1> at the end.")),
            ("both", FL2VA_ALIGNMENT, "FL2VA",
             official("[Shot 1] Duration: 10 seconds. <Picture 1> opens the room. "
                      "[Shot 2] At 00:05.000, <Picture 2> closes the view.")),
        ]
        for roles, alignment, mode, narrative in cases:
            with self.subTest(mode=mode):
                state = draft(3)
                state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"}] if roles == "first" else (
                    [{"type": "frame_anchor", "role": "last", "asset": "la"}] if roles == "last" else
                    [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                     {"type": "frame_anchor", "role": "last", "asset": "la"}])
                item = assemble_chunk(state, 1, body(state), snapshot(state, assets))
                self.assertEqual(item["input"]["mode"], mode)
                manifest = item["input"]["media_manifest"]["assets"]
                prompt = alignment + "\n\n" + narrative
                self.assertEqual(plain_chunk_prompt(prompt, mode, 10, manifest), prompt)
                wrong = prompt.replace(alignment, I2VA_ALIGNMENT if mode != "I2VA" else L2VA_ALIGNMENT)
                with self.assertRaises(ModelError) as error:
                    plain_chunk_prompt(wrong, mode, 10, manifest)
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE_PROMPT")
                self.assertIn("frame-alignment", error.exception.details["contract_failure"])

    def test_reference_keyframe_completion_uses_scoped_frames(self):
        state = draft(3)
        state["references"] = ["r"]
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                                            {"type": "frame_anchor", "role": "last", "asset": "la"}]
        item = assemble_chunk(state, 1, body(state), snapshot(state, image_assets("fa", "la", "r")))
        self.assertEqual(item["input"]["mode"], "Reference")
        manifest = item["input"]["media_manifest"]["assets"]
        prompt = reference_prompt()
        self.assertEqual(plain_chunk_prompt(prompt, "Reference", 10, manifest), prompt)
        missing_last = prompt.replace("<Picture 3> is the last frame of [Shot 1].\n", "")
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(missing_last, "Reference", 10, manifest)
        self.assertIn("standalone frame definition", error.exception.details["contract_failure"])
        no_completion = prompt.replace("[keyframe completion + reference generation]", "[reference generation]")
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(no_completion, "Reference", 10, manifest)
        self.assertIn("keyframe completion", error.exception.details["contract_failure"])

    def test_non_adjacent_start_anchor_context_works_beside_scoped_frames(self):
        accepted = official("[Shot 1] Duration: 10 seconds. She stands. ENDING_MARKER at the window.")
        state = draft(3)
        state["chunks"][0]["prompt"] = accepted
        state["chunks"][2]["directives"] = [{"type": "start_anchor", "target": "c0"},
                                            {"type": "frame_anchor", "role": "last", "asset": "la"}]
        text = assemble_chunk(state, 2, body(state), snapshot(state, image_assets("la")),
                              notes={0: "she holds the blue cup.\noverall_soundscape: Distant traffic."})["messages"][-1]["content"]
        self.assertIn("START ANCHOR CONTEXT — scene 1's accepted end state", text)
        self.assertIn("ENDING_MARKER at the window.", text)
        self.assertIn("Scene 1 final-state note: she holds the blue cup.", text)
        self.assertIn("- Scene last frame anchor: this clip ends on the supplied scene last frame.", text)
        self.assertIn("scene last frame → <Picture 1> (Last frame):", text)
        self.assertIn("Match the supplied last frame at this target's end.", text)


class FrameAnchorSnapshotTests(unittest.TestCase):
    def test_snapshot_media_freezes_scoped_anchors(self):
        state = draft(3)
        state["references"] = ["r"]
        state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": "first", "asset": "fa"},
                                            {"type": "frame_anchor", "role": "last", "asset": "la"}]
        assets = image_assets("r", "fa", "la")
        frozen = snapshot(state, assets)
        self.assertEqual(set(frozen), {"r", "fa", "la"})
        self.assertEqual(frozen["fa"]["uri"], "bytes-fa")
        self.assertEqual(frozen["la"]["uri"], "bytes-la")
        self.assertEqual(frozen["fa"]["asset"]["content_revision"], 1)
        assets["fa"]["content_revision"] = 2
        self.assertEqual(frozen["fa"]["asset"]["content_revision"], 1)

    def test_snapshot_media_rejects_missing_needs_edit_and_non_image_scoped_anchors(self):
        for role, asset_id in (("first", "fa"), ("last", "la")):
            with self.subTest(role=role):
                state = draft(3)
                state["chunks"][1]["directives"] = [{"type": "frame_anchor", "role": role, "asset": asset_id}]
                with self.assertRaises(MediaError) as error:
                    snapshot(state, {})
                self.assertEqual(error.exception.code, "MEDIA_NOT_FOUND")
                assets = image_assets(asset_id)
                assets[asset_id]["status"] = "needs_edit"
                with self.assertRaises(AssemblyError) as error:
                    snapshot(state, assets)
                self.assertEqual(error.exception.code, "MEDIA_NEEDS_EDIT")
                self.assertIn("Apply the media edit", error.exception.message)
                assets = image_assets(asset_id)
                assets[asset_id]["type"] = "video"
                with self.assertRaises(AssemblyError) as error:
                    snapshot(state, assets)
                self.assertEqual(error.exception.code, "INVALID_FRAME")
                self.assertIn("First and last frames must be images.", error.exception.message)


class SceneLimitTests(unittest.TestCase):
    def test_chunks_length_is_capped_at_one_hundred(self):
        validate_sequence(body(draft(100)))
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(body(draft(101)))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        self.assertEqual(error.exception.message, "A sequence may contain at most 100 scenes.")
        state = draft(1)
        state["chunks"] = []
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(body(state))
        self.assertIn("Keep at least one chunk.", error.exception.message)

    def test_max_chunks_validates_optional_value_and_limits_chunks(self):
        state = draft(2)
        validated = validate_sequence(body(state))
        self.assertNotIn("maxChunks", validated)
        for value in (1, 2, 3, 100):
            state = draft(1 if value == 1 else 2)
            state["maxChunks"] = value
            self.assertEqual(validate_sequence(body(state))["maxChunks"], value)
        for bad in (0, 101, True, False, "3", 3.0, None, [2]):
            state = draft(2)
            state["maxChunks"] = bad
            with self.subTest(maxChunks=bad), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
            self.assertIn("Maximum scenes", error.exception.message)
        state = draft(3)
        state["maxChunks"] = 2
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(body(state))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        self.assertIn("The sequence has 3 scenes, above the configured maximum of 2.", error.exception.message)
        self.assertIn("Raise the maximum scenes or remove scenes.", error.exception.message)

    def test_legacy_requests_without_max_chunks_keep_their_current_length(self):
        state = draft(30)
        self.assertNotIn("maxChunks", state)
        validated = validate_sequence(body(state))
        self.assertNotIn("maxChunks", validated)
        state["maxChunks"] = 24
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(body(state))
        self.assertIn("above the configured maximum of 24", error.exception.message)
        state["maxChunks"] = 30
        validate_sequence(body(state))

    def test_outline_action_rejects_a_structure_above_the_effective_maximum(self):
        for structure, values, planned in (("exact", {"count": 4}, 4), ("range", {"min": 2, "max": 8}, 8)):
            with self.subTest(structure=structure):
                state = make_state(2, automation_value=auto(structure=structure, **values))
                state["maxChunks"] = planned - 1
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(outline_request(state))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertEqual(error.exception.message,
                                 f"Storyboard planning can create up to {planned} scenes, above the configured "
                                 f"maximum of {planned - 1}. Raise the maximum scenes or lower the storyboard "
                                 "scene count.")
                state["maxChunks"] = planned
                validate_sequence(outline_request(state))
        state = make_state(2, automation_value=auto(structure="exact", count=12))
        validate_sequence(outline_request(state))  # legacy effective maximum is 24
        state = make_state(2, automation_value=auto(structure="keep"))
        state["maxChunks"] = 2
        validate_sequence(outline_request(state))

    def test_parse_outline_defensively_rejects_returned_scenes_above_the_maximum(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "Fixed prompt."
        state["automation"] = auto(structure="exact", count=2)
        state["maxChunks"] = 1
        raw = outline_json({"scenes": [{"keep_id": "c0"}, {"duration": 5, "instruction": "Walk to the window."}]})
        with self.assertRaises(ModelError) as error:
            parse_outline(raw, state)
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["reason"], "scene_count")
        self.assertEqual(error.exception.details["maximum"], 1)
        self.assertIn("above the configured maximum of 1", error.exception.message)
        state["maxChunks"] = 2
        self.assertEqual(len(parse_outline(raw, state)["outline"]["scenes"]), 2)

    def test_parse_outline_uses_the_legacy_effective_maximum_when_max_chunks_is_absent(self):
        state = draft(30)
        state["automation"] = {"structure": "keep", "count": 4, "min": 2, "max": 8,
                               "durations": False, "directions": True}
        raw = outline_json({"scenes": [{"instruction": f"New direction {i}"} for i in range(1, 31)]})
        self.assertEqual(len(parse_outline(raw, state)["outline"]["scenes"]), 30)
        state["maxChunks"] = 24
        with self.assertRaises(ModelError) as error:
            parse_outline(raw, state)
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["reason"], "scene_count")
        self.assertEqual(error.exception.details["maximum"], 24)


class LockProvenanceTests(unittest.TestCase):
    def test_lock_and_provenance_fields_validate_with_defaults(self):
        state = draft(2)
        before = copy.deepcopy(state)
        validated = validate_sequence(body(state))
        for chunk in validated["chunks"]:
            self.assertIs(chunk["instructionLocked"], False)
            self.assertEqual(chunk["promptSource"], "manual")
            self.assertIs(chunk["promptLocked"], False)
        self.assertEqual(state, before)
        for key in ("instructionLocked", "promptSource", "promptLocked"):
            self.assertNotIn(key, state["chunks"][0])
        state = draft(2)
        state["chunks"][0].update(instruction="Keep direction", instructionLocked=True,
                                  prompt="Accepted", promptSource="ai", promptLocked=True)
        validated = validate_sequence(body(state))
        chunk = validated["chunks"][0]
        self.assertTrue(chunk["instructionLocked"])
        self.assertEqual(chunk["promptSource"], "ai")
        self.assertTrue(chunk["promptLocked"])

    def test_invalid_lock_and_provenance_values_are_rejected_per_chunk(self):
        for key, bad, wording in [
            ("instructionLocked", "yes", "instructionLocked"), ("instructionLocked", 1, "instructionLocked"),
            ("instructionLocked", None, "instructionLocked"),
            ("promptSource", "outline", "promptSource"), ("promptSource", 5, "promptSource"),
            ("promptSource", None, "promptSource"),
            ("promptLocked", "yes", "promptLocked"), ("promptLocked", 0, "promptLocked"),
            ("promptLocked", None, "promptLocked"),
        ]:
            with self.subTest(key=key, bad=bad):
                state = draft(2)
                state["chunks"][1][key] = bad
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(body(state))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertIn("Chunk 2:", error.exception.message)
                self.assertIn(wording, error.exception.message)

    def test_locked_instruction_and_prompt_require_non_blank_content(self):
        for key, field, value in [("instructionLocked", "instruction", ""),
                                  ("instructionLocked", "instruction", "   \n"),
                                  ("promptLocked", "prompt", ""),
                                  ("promptLocked", "prompt", " \t")]:
            with self.subTest(key=key, value=value):
                state = draft(2)
                state["chunks"][1][key] = True
                state["chunks"][1][field] = value
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(body(state))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertIn("Chunk 2:", error.exception.message)
                self.assertIn(key, error.exception.message)
                self.assertIn("non-empty", error.exception.message)

    def test_instruction_locked_chunks_count_as_keep(self):
        self.assertTrue(is_keep_chunk({"prompt": "", "locked": False, "instructionLocked": True,
                                       "instruction": "Hold the angle"}))
        self.assertFalse(is_keep_chunk({"prompt": "", "locked": False, "instructionLocked": True,
                                        "instruction": "   \n"}))
        self.assertFalse(is_keep_chunk({"prompt": "", "locked": False, "instructionLocked": "yes",
                                        "instruction": "Hold the angle"}))
        self.assertFalse(is_keep_chunk({"prompt": "", "locked": False, "instructionLocked": False,
                                        "instruction": "Hold the angle"}))
        state = make_state(2, automation_value=auto(structure="range", min=1, max=1))
        for chunk in state["chunks"]:
            chunk["instruction"] = "Locked direction"
            chunk["instructionLocked"] = True
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertIn("keeps 2 fixed scenes", error.exception.message)
        parse_state = make_state(2, automation_value=auto(structure="exact", count=2))
        parse_state["chunks"][0]["prompt"] = "Fixed prompt."
        parse_state["chunks"][1].update(instruction="Locked direction", instructionLocked=True)
        raw = outline_json({"scenes": [{"keep_id": "c0"}, {"keep_id": "c1"}]})
        self.assertEqual(parse_outline(raw, parse_state)["outline"]["scenes"],
                         [{"keep_id": "c0"}, {"keep_id": "c1"}])

    def test_explicit_generate_or_refine_rejects_a_locked_prompt(self):
        for action, extra in (("generate", {}), ("refine", {"instruction": "Slow down"})):
            with self.subTest(action=action):
                state = draft(2)
                state["chunks"][1].update(prompt="Locked prompt", promptLocked=True)
                request = body(state)
                request.update(action=action, chunk_id="c1", **extra)
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(request)
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertIn("Chunk 2:", error.exception.message)
                self.assertIn("locked", error.exception.message)
                self.assertIn("Unlock", error.exception.message)
        state = draft(2)
        request = body(state)
        request.update(action="generate", chunk_id="c1")
        validate_sequence(request)
        request.update(action="refine", chunk_id="c1", instruction="Slow down")
        validate_sequence(request)


class PlanEventAndLockedTargetTests(unittest.IsolatedAsyncioTestCase):
    def harness(self):
        helper = fixtures.SequenceBatchTests()
        services, calls, unloads, _ = helper.services()
        return helper, services, calls, unloads

    async def execute(self, request, services, override_plan=None):
        original = services._run_thread_worker
        if override_plan is not None:
            async def worker(function, *args, **kwargs):
                result, cancel = await original(function, *args, **kwargs)
                item = args[1] if len(args) > 1 else None
                if isinstance(item, dict) and item.get("sequence_stage") == "plan":
                    result["prompt"] = override_plan(item)
                return result, cancel
            services._run_thread_worker = worker
        events = []

        async def emit(event):
            events.append(event)

        await run_sequence(request, services, emit)
        return events

    async def test_plan_event_shape_order_and_subset_targets(self):
        helper, services, calls, unloads = self.harness()
        state = draft(4)
        state["chunks"][1]["prompt"] = "manual fixed scene"
        events = await self.execute(body(state), services)
        plans = [event for event in events if event["type"] == "plan"]
        self.assertEqual(len(plans), 1)
        plan = plans[0]
        self.assertEqual(set(plan), {"type", "steps"})
        self.assertEqual(plan["steps"], [
            {"chunk_id": "c0", "chunk_index": 1, "progression": "move 0", "ending": "place 0"},
            {"chunk_id": "c2", "chunk_index": 3, "progression": "move 1", "ending": "place 1"},
            {"chunk_id": "c3", "chunk_index": 4, "progression": "move 2", "ending": "place 2"},
        ])
        for step in plan["steps"]:
            self.assertEqual(set(step), {"chunk_id", "chunk_index", "progression", "ending"})
        self.assertEqual([event["chunk_id"] for event in events if event["type"] == "chunk"], ["c0", "c2", "c3"])
        types = [event["type"] for event in events]
        first_generating = next(index for index, event in enumerate(events)
                                if event["type"] == "phase" and event.get("phase") == "generating")
        self.assertTrue(types.index("started") < types.index("plan") < first_generating)
        self.assertEqual(len(calls), 3)
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])

    async def test_plan_event_for_single_target_operations_and_none_for_single_chunk(self):
        for action, extra in (("generate", {}), ("refine", {"instruction": "Slow down"})):
            with self.subTest(action=action):
                helper, services, calls, _ = self.harness()
                state = draft(3)
                state["chunks"][1]["prompt"] = "manual c1"
                request = body(state, unload_after=False)
                request.update(action=action, chunk_id="c1", **extra)
                events = await self.execute(request, services)
                plan = next(event for event in events if event["type"] == "plan")
                self.assertEqual(plan["steps"],
                                 [{"chunk_id": "c1", "chunk_index": 2, "progression": "move 0", "ending": "place 0"}])
                self.assertEqual(len(calls), 1)
        helper, services, calls, _ = self.harness()
        events = await self.execute(body(draft(1)), services)
        self.assertFalse(any(event["type"] == "plan" for event in events))
        self.assertEqual(len(calls), 1)

    async def test_plan_event_uses_parsed_progressions_after_continuation_marks(self):
        helper, services, calls, _ = self.harness()
        state = draft(3)

        def override(item):
            payload = json.loads(item["messages"][-1]["content"])
            count = sum(1 for row in payload["intervals"] if row["generate"])
            return json.dumps({"steps": [{"progression": f"[continue] move {i}", "ending": f"place {i}"}
                                         for i in range(count)]})

        events = await self.execute(body(state), services, override_plan=override)
        plan = next(event for event in events if event["type"] == "plan")
        self.assertEqual([step["progression"] for step in plan["steps"]], ["move 0", "move 1", "move 2"])
        self.assertEqual([step["ending"] for step in plan["steps"]], ["place 0", "place 1", "place 2"])
        self.assertEqual([step["chunk_id"] for step in plan["steps"]], ["c0", "c1", "c2"])
        self.assertEqual(len(calls), 3)

    async def test_all_and_missing_skip_prompt_locked_chunks_without_events(self):
        for action in ("all", "missing"):
            with self.subTest(action=action):
                helper, services, calls, unloads = self.harness()
                state = draft(3)
                state["chunks"][0]["prompt"] = "" if action == "missing" else "old c0"
                state["chunks"][1].update(prompt="LOCKED PROMPT", promptLocked=True, attention="review me")
                state["chunks"][2]["prompt"] = "" if action == "missing" else "old c2"
                request = body(state)
                request["action"] = action
                events = await self.execute(request, services)
                plan = next(event for event in events if event["type"] == "plan")
                self.assertEqual([step["chunk_id"] for step in plan["steps"]], ["c0", "c2"])
                self.assertEqual([step["chunk_index"] for step in plan["steps"]], [1, 3])
                self.assertEqual([event["chunk_id"] for event in events if event["type"] == "chunk"], ["c0", "c2"])
                self.assertFalse(any(event.get("chunk_id") == "c1" for event in events))
                self.assertFalse(any(event["type"] == "warning" for event in events))
                plan_payload = json.loads(helper.plan_calls[0][1]["messages"][-1]["content"])
                self.assertEqual(plan_payload["intervals"][1]["KEEP existing prompt"], "LOCKED PROMPT")
                self.assertEqual(len(calls), 2)
                self.assertIn("LOCKED PROMPT", calls[1][1]["messages"][-1]["content"])
                self.assertEqual(unloads, ["batch"])
                self.assertEqual(helper.releases, ["lease"])


if __name__ == "__main__":
    unittest.main()
