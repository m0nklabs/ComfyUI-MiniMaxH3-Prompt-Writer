import copy
import json
import unittest
from unittest.mock import patch

from backend.assembly import AssemblyError
from backend.h3_pipeline import run_h3_pipeline
from backend.models.contract import ModelError
from backend.sequence import validate_sequence
from backend.sequence_continuity import automatic_sequence
from backend.sequence_outline import (DEFAULT_AUTOMATION, DEFAULT_OUTLINE_INSTRUCTIONS, OUTLINE_MAX_SCENES,
                                      assemble_outline, is_keep_chunk, maximum_seconds, normalize_automation,
                                      parse_outline, required_seconds)
from backend.sequence_routes import ACTIVE_OPERATIONS, register_sequence_routes, run_sequence
from tests import test_sequence as fixtures
from tests.test_sequence import body, draft

SUFFIX = " Nothing was applied. Adjust the storyboard settings or regenerate."
WRITER_SENTINEL = "WRITER-ONLY SENTINEL INSTRUCTIONS"
SESSION_ID = "00000000-0000-0000-0000-000000000001"


def outline_request(state, **values):
    request = body(state)
    request["action"] = "outline"
    request.update(values)
    return request


def make_state(count=2, *, brief="A woman walks through the room.", default_duration=10, duration_range=None, automation_value=None,
               instructions=WRITER_SENTINEL):
    value = draft(count)
    value["brief"] = brief
    value["instructions"] = instructions
    value["defaultDuration"] = default_duration
    if duration_range is not None:
        value["durationRange"] = duration_range
    if automation_value is not None:
        value["automation"] = automation_value
    return value


def auto(structure="exact", **values):
    result = dict(DEFAULT_AUTOMATION)
    result.update({"structure": structure, "count": 3, "min": 2, "max": 8, "durations": True, "directions": True})
    result.update(values)
    return result


def parse_state():
    value = make_state(2)
    value["chunks"][0]["prompt"] = "Fixed prompt."
    value["automation"] = auto(structure="exact", count=2)
    return value


VALID_EXACT = {"scenes": [{"keep_id": "c0"}, {"duration": 5, "instruction": "Walk to the window."}]}


def outline_json(value):
    return json.dumps(value)


class OutlineDefaultsTests(unittest.TestCase):
    def test_default_constants_match_the_contract(self):
        self.assertEqual(OUTLINE_MAX_SCENES, 12)
        self.assertEqual(DEFAULT_AUTOMATION, {"structure": "keep", "count": 4, "min": 2, "max": 8,
                                              "durations": False, "directions": False,
                                              "totalSeconds": None, "autoApply": False})
        expected = (
            "Break the story into a scene sequence for AI prompt writing. Follow the Creative Brief closely and "
            "preserve its explicit events and timing. Use the supplied structure, duration and direction controls: "
            "fill only the parts the operator enabled, and leave untoggled fields untouched.\n"
            "Write each new scene direction in English as a concise, concrete, filmable development for that scene, "
            "without adding story, people, consequential props, locations or motivations. Honor kept scenes as fixed "
            "evidence and fit new scenes around their actual prompts and directions. Do not include media labels, "
            "pixel coordinates or H3 prompt formatting. Return only the JSON outline required by the contract."
        )
        self.assertEqual(DEFAULT_OUTLINE_INSTRUCTIONS, expected)

    def test_is_keep_chunk_uses_locked_or_non_empty_prompt(self):
        self.assertTrue(is_keep_chunk({"prompt": "accepted prompt", "locked": False}))
        self.assertTrue(is_keep_chunk({"prompt": "", "locked": True}))
        self.assertTrue(is_keep_chunk({"prompt": "  prompt  "}))
        self.assertFalse(is_keep_chunk({"prompt": "", "locked": False}))
        self.assertFalse(is_keep_chunk({"prompt": "   \n", "locked": False}))
        self.assertFalse(is_keep_chunk({"prompt": None, "locked": False}))
        self.assertFalse(is_keep_chunk({}))
        self.assertFalse(is_keep_chunk(None))

    def test_required_seconds_parses_explicit_sequence_times(self):
        cases = [
            ("At 15 seconds she stands; at 25 seconds she reaches the window.", 25),
            ("She turns at 00:06.000.", 6),
            ("By 00:02.5 she sits.", 2.5),
            ("After 01:05.250 she leaves.", 65.25),
            ("Waiting 1.5 minutes then entering.", 90),
            ("A 2 min pause.", 120),
            ("4 sec later and 9 seconds after that.", 9),
            ("AT 10 SECONDS everything changes.", 10),
            ("7s of silence.", 7),
            ("between 00:03 and 00:08", 8),
        ]
        for brief, expected in cases:
            with self.subTest(brief=brief):
                self.assertEqual(required_seconds(brief), expected)
        for brief in ("No explicit times here.", "she runs; he waits", "5 steps away", "", None):
            with self.subTest(brief=brief):
                self.assertIsNone(required_seconds(brief))

    def test_normalize_automation_defaults_and_rejects_invalid_values(self):
        self.assertEqual(normalize_automation(None), DEFAULT_AUTOMATION)
        normalized = normalize_automation({"durations": True})
        self.assertEqual(normalized, {**DEFAULT_AUTOMATION, "durations": True})
        normalized["count"] = 9
        self.assertEqual(DEFAULT_AUTOMATION["count"], 4)
        for value in (None, {"structure": "keep", "count": 1, "min": 1, "max": 12, "durations": True, "directions": True}):
            normalize_automation(value)
        for bad in ({"extra": 1}, {"structure": "all"}, {"structure": None}, {"count": 0}, {"count": 13},
                    {"count": True}, {"count": 2.0}, {"count": "4"}, {"min": 0}, {"max": 13},
                    {"min": 9, "max": 8}, {"durations": 1}, {"directions": "false"}, {"durations": None}, [], "exact"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                normalize_automation(bad)


class OutlineValidationTests(unittest.TestCase):
    def test_outline_action_is_accepted_without_chunk_id(self):
        state = parse_state()
        request = outline_request(state)
        validated = validate_sequence(request)
        self.assertEqual(validated["automation"], auto(structure="exact", count=2))
        self.assertNotIn("chunk_id", request)
        self.assertEqual(validated["outlineInstructions"], DEFAULT_OUTLINE_INSTRUCTIONS)

    def test_outline_instructions_defaults_and_limits(self):
        state = parse_state()
        self.assertEqual(validate_sequence(outline_request(state))["outlineInstructions"], DEFAULT_OUTLINE_INSTRUCTIONS)
        for value in ("", "   ", "Custom outline rules.", "x" * 32000):
            state = parse_state()
            state["outlineInstructions"] = value
            self.assertEqual(validate_sequence(outline_request(state))["outlineInstructions"], value)
        for bad in (None, 5, ["x"], {"x": 1}):
            state = parse_state()
            state["outlineInstructions"] = bad
            with self.subTest(bad=bad), self.assertRaises(AssemblyError) as error:
                validate_sequence(outline_request(state))
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
            self.assertIn("Storyboard instructions", error.exception.message)
        state = parse_state()
        state["outlineInstructions"] = "x" * 32001
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertIn("too long", error.exception.message)
        state = make_state(1)
        state["outlineInstructions"] = 5
        with self.assertRaises(AssemblyError):
            validate_sequence(body(state))

    def test_automation_absent_partial_and_invalid_are_errors(self):
        state = parse_state()
        del state["automation"]
        validated = validate_sequence(body(state))
        self.assertEqual(validated["automation"], DEFAULT_AUTOMATION)
        state = parse_state()
        state["automation"] = {"structure": "range", "min": 2, "max": 5}
        validated = validate_sequence(body(state))
        self.assertEqual(validated["automation"],
                         {"structure": "range", "count": 4, "min": 2, "max": 5, "durations": False, "directions": False,
                          "totalSeconds": None, "autoApply": False})
        for bad in ({"structure": "exact", "extra": 1}, {"structure": "bogus"}, {"count": 0}, {"count": 13},
                    {"count": True}, {"count": 2.5}, {"min": 5, "max": 4}, {"durations": "yes"},
                    {"directions": 0}, [], "exact", None):
            state = parse_state()
            state["automation"] = bad
            with self.subTest(bad=bad), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        state = parse_state()
        state["automation"] = {"structure": "exact", "count": 1, "min": 1, "max": 12,
                              "durations": True, "directions": False}
        self.assertEqual(validate_sequence(outline_request(state))["automation"]["count"], 1)

    def test_chunk_locked_and_instruction_source_validate_with_defaults(self):
        state = make_state(2)
        validated = validate_sequence(body(state))
        self.assertTrue(all(chunk["locked"] is False and chunk["instructionSource"] == "manual"
                            for chunk in validated["chunks"]))
        state = make_state(2, automation_value=auto(structure="keep"))
        state["chunks"][0]["locked"] = True
        state["chunks"][0]["instructionSource"] = "outline"
        validated = validate_sequence(outline_request(state))
        self.assertTrue(validated["chunks"][0]["locked"])
        self.assertEqual(validated["chunks"][0]["instructionSource"], "outline")
        self.assertFalse(validated["chunks"][1]["locked"])
        for key, bad, wording in [("locked", "yes", "locked"), ("locked", 1, "locked"),
                                  ("locked", None, "locked"), ("instructionSource", "ai", "instructionSource"),
                                  ("instructionSource", None, "instructionSource"),
                                  ("instructionSource", ["manual"], "instructionSource")]:
            state = make_state(2)
            state["chunks"][1][key] = bad
            with self.subTest(key=key, bad=bad), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertIn("Chunk 2:", error.exception.message)
            self.assertIn(wording, error.exception.message)

    def test_outline_action_rejects_all_off_and_keep_overflow(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed"
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertIn("Storyboard planning is off", error.exception.message)
        # The same settings are valid for generation actions: no outline call happens.
        validate_sequence(body(state))
        generate_all = outline_request(state)
        generate_all["action"] = "all"
        validate_sequence(generate_all)
        state["automation"] = auto(structure="keep")
        validate_sequence(outline_request(state))
        state["chunks"][1]["prompt"] = "also fixed"
        state["automation"] = auto(structure="exact", count=1)
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertIn("keeps 2 fixed scenes", error.exception.message)
        self.assertIn("asks for exactly 1", error.exception.message)
        validate_sequence(body(state))  # keep overflow only blocks outline planning
        state["automation"] = auto(structure="range", min=1, max=1)
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertIn("allows at most 1", error.exception.message)
        state["automation"] = auto(structure="range", min=2, max=2)
        validate_sequence(outline_request(state))
        state["automation"] = auto(structure="exact", count=2)
        validate_sequence(outline_request(state))

    def test_validation_does_not_mutate_the_caller_state(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed"
        state["automation"] = auto(structure="exact", count=2)
        before = copy.deepcopy(state)
        validate_sequence(outline_request(state))
        self.assertEqual(state, before)
        self.assertNotIn("locked", state["chunks"][0])
        self.assertNotIn("instructionSource", state["chunks"][0])


class OutlineAssemblyTests(unittest.TestCase):
    def test_request_shape_excludes_writer_instructions_and_media(self):
        state = make_state(3, brief="At 6 seconds she turns.", default_duration=7)
        state["chunks"][0]["prompt"] = "Accepted <Picture 1> prompt."
        state["chunks"][2]["locked"] = True
        state["automation"] = auto(structure="keep")
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        self.assertEqual(item["schema_version"], 1)
        self.assertEqual(item["completion_policy"], "single_call")
        self.assertEqual(item["sequence_stage"], "outline")
        self.assertEqual(item["guide"], {"id": "sequence_outline", "title": "Sequence storyboard outline"})
        self.assertEqual(item["input"]["mode"], "T2VA")
        self.assertEqual(item["input"]["aspect_ratio"], validated["aspectRatio"])
        self.assertEqual(item["input"]["creative_brief"], validated["brief"])
        self.assertEqual(item["input"]["media_manifest"],
                         {"session_id": SESSION_ID, "mode": "T2VA", "assets": [], "valid": True})
        self.assertEqual(item["media_inputs"], [])
        self.assertEqual(item["supporting_guides"], [])
        self.assertEqual([m["role"] for m in item["messages"]], ["system", "user"])
        self.assertIn(DEFAULT_OUTLINE_INSTRUCTIONS, item["system_prompt"]["content"])
        self.assertIn("STORYBOARD OUTLINE CONTRACT", item["system_prompt"]["content"])
        self.assertTrue(item["system_prompt"]["custom"])
        dumped = json.dumps(item)
        self.assertNotIn(WRITER_SENTINEL, dumped)
        payload = json.loads(item["messages"][-1]["content"])
        self.assertNotIn("instructions", payload)
        for marker in ("base64", "data:image", "snapshot_uri"):
            self.assertNotIn(marker, dumped)

    def test_system_prompt_custom_default_and_empty_outline_instructions(self):
        state = parse_state()
        state["outlineInstructions"] = "Keep the outline short and concrete."
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        content = item["system_prompt"]["content"]
        self.assertTrue(content.startswith("Keep the outline short and concrete.\n\nSTORYBOARD OUTLINE CONTRACT"))
        self.assertEqual(content, item["messages"][0]["content"])
        state["outlineInstructions"] = ""
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        self.assertFalse(item["system_prompt"]["custom"])
        self.assertTrue(item["system_prompt"]["content"].startswith("STORYBOARD OUTLINE CONTRACT"))
        self.assertNotIn(DEFAULT_OUTLINE_INSTRUCTIONS, item["system_prompt"]["content"])
        del state["outlineInstructions"]
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        self.assertTrue(item["system_prompt"]["custom"])
        self.assertIn(DEFAULT_OUTLINE_INSTRUCTIONS, item["system_prompt"]["content"])

    def test_contract_states_every_required_rule(self):
        state = make_state(3, brief="At 9 seconds she leaves.", default_duration=7, duration_range={"min": 2, "max": 9})
        for chunk in state["chunks"]:
            chunk["duration"] = 5
        state["chunks"][0]["prompt"] = "Kept <Picture 1>."
        state["automation"] = auto(structure="exact", count=4)
        validated = validate_sequence(outline_request(state))
        content = assemble_outline(validated, outline_request(validated))["system_prompt"]["content"]
        for phrase in ('{"scenes":[...]}', "JSON only", "no Markdown", "KEEP", "keep_id", "exactly once",
                       "current relative order", "exactly 4 scenes", "duration: a whole number of seconds from 2 to 9",
                       "instruction: a non-empty English scene direction of at most 4000 characters",
                       "<Subject 1>", "pixel coordinates", "H3 prompt format headings", "unknown keys",
                       "duplicate JSON keys", "9 seconds", "at least 9 seconds", "fixed evidence"):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, content)
        state["automation"] = auto(structure="keep")
        validated = validate_sequence(outline_request(state))
        content = assemble_outline(validated, outline_request(validated))["system_prompt"]["content"]
        self.assertIn("Structure keep: return exactly 3 scenes", content)
        self.assertIn("carrying that exact keep_id", content)

    def test_user_payload_carries_evidence_and_exact_output_fields(self):
        state = make_state(3, brief="At 6 seconds she turns.", default_duration=7, duration_range={"min": 2, "max": 9})
        for chunk in state["chunks"]:
            chunk["duration"] = 5
        state["chunks"][0]["prompt"] = "Accepted <Picture 1> prompt."
        state["chunks"][2]["locked"] = True
        state["chunks"][1]["instruction"] = "Walk slowly."
        state["automation"] = auto(structure="keep")
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        payload = json.loads(item["messages"][-1]["content"])
        self.assertEqual(payload["brief"], "At 6 seconds she turns.")
        self.assertEqual(payload["automation"], auto(structure="keep"))
        self.assertEqual(payload["duration_range"], {"min": 2, "max": 9})
        self.assertEqual(payload["default_duration"], 7)
        self.assertEqual(payload["target_count"], 3)
        self.assertIsNone(payload["target_range"])
        self.assertEqual(payload["current_scene_count"], 3)
        self.assertEqual(payload["keep_ids"], ["c0", "c2"])
        self.assertEqual(payload["required_seconds"], 6)
        scenes = payload["scenes"]
        self.assertEqual([row["position"] for row in scenes], [1, 2, 3])
        self.assertEqual([row["id"] for row in scenes], ["c0", "c1", "c2"])
        self.assertEqual([row["keep"] for row in scenes], [True, False, True])
        self.assertEqual(scenes[0]["prompt"], "Accepted <Picture 1> prompt.")
        self.assertEqual(scenes[2]["prompt"], "")
        self.assertNotIn("prompt", scenes[1])
        self.assertEqual(scenes[1]["instruction"], "Walk slowly.")
        fields = payload["output_fields"]
        self.assertEqual(fields["root_keys"], ["scenes"])
        self.assertEqual(fields["keep_entry_keys"], ["keep_id"])
        self.assertEqual(fields["new_entry_keys"], ["duration", "instruction"])
        self.assertEqual(fields["scene_count"], 3)
        self.assertEqual(fields["duration"], "whole seconds from 2 to 9")
        self.assertIn("4000", fields["instruction"])
        self.assertEqual(fields["minimum_total_seconds"], 6)
        self.assertIn("current scene position", fields["keep_order"])

    def test_toggled_output_fields_and_targets_by_structure(self):
        state = make_state(2, default_duration=7)
        state["chunks"][0]["prompt"] = "fixed"
        state["automation"] = {"structure": "exact", "count": 2, "durations": False, "directions": True}
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        payload = json.loads(item["messages"][-1]["content"])
        self.assertEqual(payload["output_fields"]["new_entry_keys"], ["instruction"])
        self.assertIsNone(payload["output_fields"]["duration"])
        self.assertEqual(payload["target_count"], 2)
        self.assertIsNone(payload["target_range"])
        self.assertNotIn("required_seconds", payload)
        self.assertNotIn("minimum_total_seconds", payload["output_fields"])
        self.assertIn("must not include a duration", item["system_prompt"]["content"])
        state["automation"] = {"structure": "range", "min": 2, "max": 5, "durations": True, "directions": False}
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        payload = json.loads(item["messages"][-1]["content"])
        self.assertEqual(payload["output_fields"]["new_entry_keys"], ["duration"])
        self.assertIsNone(payload["output_fields"]["instruction"])
        self.assertIsNone(payload["target_count"])
        self.assertEqual(payload["target_range"], {"min": 2, "max": 5})
        self.assertIn("must not include an instruction", item["system_prompt"]["content"])
        state["automation"] = {"structure": "exact", "count": 2, "durations": False, "directions": False}
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        payload = json.loads(item["messages"][-1]["content"])
        self.assertEqual(payload["output_fields"]["new_entry_keys"], [])
        self.assertIn("A new entry is an empty object with no keys.", item["system_prompt"]["content"])

    def test_timing_impossible_fails_before_generation(self):
        cases = [
            # structure, automation, chunk durations, keep prompts, brief, maximum, required that still fits
            ("keep", auto(structure="keep", durations=False, directions=True), [10, 10], ["fixed", ""],
             "At 21 seconds she turns.", 20, "At 20 seconds she turns."),
            ("keep", auto(structure="keep", durations=True, directions=False), [10, 10], ["fixed", ""],
             "At 26 seconds she turns.", 25, "At 25 seconds she turns."),
            ("exact", auto(structure="exact", count=3, durations=True, directions=False), [10, 10, 10], ["fixed", "", ""],
             "At 41 seconds she turns.", 40, "At 40 seconds she turns."),
            ("exact", auto(structure="exact", count=3, durations=False, directions=True), [10, 10, 10], ["fixed", "", ""],
             "At 25 seconds she turns.", 24, "At 24 seconds she turns."),
            ("range", auto(structure="range", min=2, max=4, durations=True, directions=False), [10, 10, 10, 10], ["fixed", "", "", ""],
             "At 56 seconds she turns.", 55, "At 55 seconds she turns."),
        ]
        for structure, automation, durations, prompts, brief, maximum, fitting in cases:
            with self.subTest(structure=structure, automation=automation, brief=brief):
                state = make_state(len(durations), brief=brief, default_duration=7)
                state["chunks"] = [dict(c, duration=d, prompt=p) for c, d, p in zip(state["chunks"], durations, prompts)]
                state["automation"] = automation
                validated = validate_sequence(outline_request(state))
                self.assertEqual(maximum_seconds(validated), maximum)
                with self.assertRaises(ModelError) as error:
                    assemble_outline(validated, outline_request(validated))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
                self.assertEqual(error.exception.details["stage"], "outline")
                self.assertEqual(error.exception.details["reason"], "timing_conflict")
                self.assertEqual(error.exception.details["maximum_seconds"], maximum)
                self.assertIn("Nothing was applied", error.exception.message)
                state["brief"] = fitting
                validated = validate_sequence(outline_request(state))
                assemble_outline(validated, outline_request(validated))  # equality is reachable

    def test_assemble_guards_no_target_and_keep_overflow(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed"
        with self.assertRaises(ModelError) as error:
            assemble_outline(state, outline_request(state))
        self.assertEqual(error.exception.details["reason"], "no_automation_target")
        state["chunks"][1]["prompt"] = "also fixed"
        state["automation"] = auto(structure="exact", count=1)
        with self.assertRaises(ModelError) as error:
            assemble_outline(state, outline_request(state))
        self.assertEqual(error.exception.details["reason"], "keep_count")
        state["automation"] = auto(structure="range", min=1, max=1)
        with self.assertRaises(ModelError) as error:
            assemble_outline(state, outline_request(state))
        self.assertEqual(error.exception.details["reason"], "keep_count")


class OutlineParseResolutionTests(unittest.TestCase):
    def test_structure_keep_resolves_index_aligned_new_entries(self):
        state = make_state(3, brief="At 6 seconds she turns.", duration_range={"min": 3, "max": 12})
        state["chunks"][0].update(prompt="Accepted <Picture 1> prompt.", duration=4)
        state["chunks"][2].update(locked=True, duration=6)
        state["automation"] = auto(structure="keep")
        before = copy.deepcopy(state)
        raw = outline_json({"scenes": [{"keep_id": "c0"},
                                       {"duration": 5, "instruction": "  She walks to the window.  "},
                                       {"keep_id": "c2"}]})
        event = parse_outline(raw, state)
        self.assertEqual(state, before)
        self.assertEqual(event["type"], "outline")
        outline = event["outline"]
        self.assertEqual(outline["scenes"], [{"keep_id": "c0"},
                                             {"duration": 5, "instruction": "She walks to the window."},
                                             {"keep_id": "c2"}])
        self.assertEqual(outline["automation"], auto(structure="keep"))
        self.assertEqual(outline["duration_range"], {"min": 3, "max": 12})
        self.assertEqual(outline["total_seconds"], 15)
        self.assertEqual(outline["required_seconds"], 6)
        self.assertEqual(outline["keep_ids"], ["c0", "c2"])
        self.assertEqual(outline["dropped_ids"], ["c1"])
        json.dumps(event)

    def test_keep_durations_off_keeps_current_index_durations(self):
        state = make_state(3)
        state["chunks"][0].update(prompt="fixed", duration=4)
        state["chunks"][1]["duration"] = 7
        state["chunks"][2]["duration"] = 6
        state["automation"] = auto(structure="keep", durations=False, directions=True)
        raw = outline_json({"scenes": [{"keep_id": "c0"}, {"instruction": "Wait quietly."}, {"instruction": "Sit down."}]})
        outline = parse_outline(raw, state)["outline"]
        self.assertEqual(outline["scenes"], [{"keep_id": "c0"},
                                             {"duration": 7, "instruction": "Wait quietly."},
                                             {"duration": 6, "instruction": "Sit down."}])
        self.assertEqual(outline["total_seconds"], 17)

    def test_exact_new_scenes_use_default_duration_when_durations_off(self):
        state = make_state(3, default_duration=7)
        state["chunks"][0]["prompt"] = "fixed"
        state["chunks"][2]["locked"] = True
        state["automation"] = auto(structure="exact", count=4, durations=False, directions=True)
        raw = outline_json({"scenes": [{"instruction": "Arrive."}, {"keep_id": "c0"},
                                       {"instruction": "Wait."}, {"keep_id": "c2"}]})
        outline = parse_outline(raw, state)["outline"]
        self.assertEqual(outline["scenes"], [{"duration": 7, "instruction": "Arrive."}, {"keep_id": "c0"},
                                             {"duration": 7, "instruction": "Wait."}, {"keep_id": "c2"}])
        self.assertEqual(outline["total_seconds"], 34)
        self.assertEqual(outline["keep_ids"], ["c0", "c2"])
        self.assertEqual(outline["dropped_ids"], ["c1"])

    def test_range_durations_only_resolves_empty_instructions(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed"
        state["automation"] = auto(structure="range", min=2, max=4, durations=True, directions=False)
        raw = outline_json({"scenes": [{"keep_id": "c0"}, {"duration": 8}, {"duration": 9}]})
        outline = parse_outline(raw, state)["outline"]
        self.assertEqual(outline["scenes"], [{"keep_id": "c0"},
                                             {"duration": 8, "instruction": ""},
                                             {"duration": 9, "instruction": ""}])
        self.assertEqual(outline["total_seconds"], 27)
        self.assertFalse(outline["automation"]["directions"])
        for scenes in ([{"keep_id": "c0"}, {"duration": 8}],
                       [{"keep_id": "c0"}, {"duration": 8}, {"duration": 9}],
                       [{"keep_id": "c0"}, {"duration": 8}, {"duration": 9}, {"duration": 7}]):
            with self.subTest(count=len(scenes)):
                self.assertEqual(len(parse_outline(outline_json({"scenes": scenes}), state)["outline"]["scenes"]), len(scenes))
        with self.assertRaises(ModelError) as error:
            parse_outline(outline_json({"scenes": [{"keep_id": "c0"}]}), state)
        self.assertEqual(error.exception.details["reason"], "scene_count")
        with self.assertRaises(ModelError) as error:
            parse_outline(outline_json({"scenes": [{"keep_id": "c0"}, {"duration": 8}, {"duration": 9},
                                                    {"duration": 7}, {"duration": 6}]}), state)
        self.assertEqual(error.exception.details["reason"], "scene_count")

    def test_exact_with_both_toggles_off_accepts_empty_new_entries(self):
        state = make_state(1, default_duration=6)
        state["chunks"][0]["prompt"] = "fixed"
        state["automation"] = auto(structure="exact", count=2, durations=False, directions=False)
        outline = parse_outline(outline_json({"scenes": [{"keep_id": "c0"}, {}]}), state)["outline"]
        self.assertEqual(outline["scenes"], [{"keep_id": "c0"}, {"duration": 6, "instruction": ""}])
        self.assertEqual(outline["total_seconds"], 16)
        self.assertIsNone(outline["required_seconds"])

    def test_exact_with_only_kept_scenes_resolves_all_keep_entries(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed"
        state["chunks"][1]["prompt"] = "also fixed"
        state["automation"] = auto(structure="exact", count=2)
        outline = parse_outline(outline_json({"scenes": [{"keep_id": "c0"}, {"keep_id": "c1"}]}), state)["outline"]
        self.assertEqual(outline["scenes"], [{"keep_id": "c0"}, {"keep_id": "c1"}])
        self.assertEqual(outline["total_seconds"], 20)
        self.assertEqual(outline["keep_ids"], ["c0", "c1"])
        self.assertEqual(outline["dropped_ids"], [])

    def test_fenced_json_entire_value_and_required_seconds_number(self):
        state = parse_state()
        state["brief"] = "At 2.5 seconds she sits."
        raw = "```json\n" + outline_json(VALID_EXACT) + "\n```"
        outline = parse_outline(raw, state)["outline"]
        self.assertEqual(outline["required_seconds"], 2.5)
        self.assertEqual(outline["total_seconds"], 15)
        self.assertEqual(parse_outline(outline_json(VALID_EXACT), state)["outline"]["required_seconds"], 2.5)
        state["brief"] = "At 15 seconds she sits."
        outline = parse_outline(outline_json(VALID_EXACT), state)["outline"]
        self.assertEqual(outline["required_seconds"], 15)

    def test_parse_does_not_mutate_state(self):
        state = parse_state()
        before = copy.deepcopy(state)
        parse_outline(outline_json(VALID_EXACT), state)
        self.assertEqual(state, before)


class OutlineParseErrorTests(unittest.TestCase):
    def assert_outline_error(self, raw, reason, state=None, contains=None, **details):
        state = parse_state() if state is None else state
        with self.assertRaises(ModelError) as error:
            parse_outline(raw, state)
        failure = error.exception
        self.assertEqual(failure.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(failure.details["stage"], "outline")
        self.assertEqual(failure.details["reason"], reason)
        self.assertTrue(failure.message.endswith(SUFFIX), failure.message)
        self.assertIn("Nothing was applied", failure.message)
        for key, value in details.items():
            self.assertEqual(failure.details[key], value)
        if contains:
            self.assertIn(contains, failure.message)
        json.dumps(failure.details)
        return failure

    def test_empty_and_invalid_json(self):
        for raw in ("", "   \n", None, 5, {}):
            with self.subTest(raw=raw):
                self.assert_outline_error(raw, "empty_output", contains="no storyboard outline")
        for raw in ("not JSON", "Here is the outline:\n" + outline_json(VALID_EXACT),
                    "```json\n" + outline_json(VALID_EXACT) + "\n``` trailing",
                    outline_json(VALID_EXACT)[:-1]):
            with self.subTest(raw=raw[:60]):
                self.assert_outline_error(raw, "invalid_json", contains="unreadable storyboard format")

    def test_duplicate_keys_are_rejected_everywhere(self):
        raw = '{"scenes":[{"keep_id":"c0"},{"duration":5,"instruction":"Walk."}],"scenes":[]}'
        self.assert_outline_error(raw, "duplicate_field", field="scenes")
        raw = '{"scenes":[{"keep_id":"c0"},{"duration":5,"duration":6,"instruction":"Walk."}]}'
        self.assert_outline_error(raw, "duplicate_field", field="duration")
        raw = '{"scenes":[{"keep_id":"c0"},{"keep_id":"c0","keep_id":"c0"}]}'
        self.assert_outline_error(raw, "duplicate_field", field="keep_id")

    def test_invalid_structure_and_unknown_keys(self):
        for raw in ("[]", '{"scenes":{}}', '{"scenes":[1, {"duration":5,"instruction":"Walk."}]}', '{"other":[]}'):
            with self.subTest(raw=raw):
                self.assert_outline_error(raw, "invalid_structure")
        raw = '{"scenes":[{"keep_id":"c0"},{"duration":5,"instruction":"Walk."}],"extra":1}'
        self.assert_outline_error(raw, "extra_fields", fields=["extra"])
        raw = '{"scenes":[{"keep_id":"c0"},{"duration":5,"instruction":"Walk.","camera":"pan"}]}'
        self.assert_outline_error(raw, "extra_fields", fields=["camera"], scene=2)
        raw = '{"scenes":[{"keep_id":"c0","duration":5},{"duration":5,"instruction":"Walk."}]}'
        self.assert_outline_error(raw, "extra_fields", fields=["duration"], scene=1)
        state = parse_state()
        state["automation"] = auto(structure="exact", count=2, durations=False, directions=True)
        raw = '{"scenes":[{"keep_id":"c0"},{"duration":5,"instruction":"Walk."}]}'
        self.assert_outline_error(raw, "extra_fields", state=state, fields=["duration"])
        state["automation"] = auto(structure="exact", count=2, durations=True, directions=False)
        raw = '{"scenes":[{"keep_id":"c0"},{"duration":5,"instruction":"Walk."}]}'
        self.assert_outline_error(raw, "extra_fields", state=state, fields=["instruction"])
        state["automation"] = auto(structure="exact", count=2, durations=False, directions=False)
        raw = '{"scenes":[{"keep_id":"c0"},{"duration":5}]}'
        self.assert_outline_error(raw, "extra_fields", state=state, fields=["duration"])

    def test_wrong_scene_counts_by_structure(self):
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"}]}), "scene_count",
                                  received_scenes=1, expected_scenes=2)
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"}, {"duration": 5, "instruction": "A"},
                                                           {"duration": 5, "instruction": "B"}]}),
                                  "scene_count", received_scenes=3, expected_scenes=2)
        state = make_state(3)
        state["chunks"][0]["prompt"] = "fixed"
        state["automation"] = auto(structure="keep")
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                           {"duration": 5, "instruction": "A"}]}),
                                  "scene_count", state=state, expected_scenes=3)
        state["automation"] = auto(structure="range", min=3, max=4)
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                           {"duration": 5, "instruction": "A"}]}),
                                  "scene_count", state=state, minimum=3, maximum=4)

    def test_keep_overflow_and_missing_or_wrong_keep_ids(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed one"
        state["chunks"][1]["prompt"] = "fixed two"
        state["automation"] = auto(structure="exact", count=1)
        self.assert_outline_error(outline_json(VALID_EXACT), "keep_count", state=state,
                                  keep_count=2, target_count=1)
        state["automation"] = auto(structure="range", min=1, max=1)
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"}, {"keep_id": "c1"}]}),
                                  "keep_count", state=state, keep_count=2, maximum=1)
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "nope"}, {"duration": 5, "instruction": "Walk."}]}),
                                  "unknown_keep_id", keep_id="nope")
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c1"}, {"duration": 5, "instruction": "Walk."}]}),
                                  "non_keep_id", keep_id="c1")
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"}, {"keep_id": "c0"}]}),
                                  "duplicate_keep", keep_id="c0")
        self.assert_outline_error(outline_json({"scenes": [{"duration": 5, "instruction": "A"},
                                                           {"duration": 5, "instruction": "B"}]}),
                                  "keep_missing", missing_keep_ids=["c0"], keep_ids=["c0"])
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": ""}, {"duration": 5, "instruction": "Walk."}]}),
                                  "invalid_field", field="keep_id")
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": 5}, {"duration": 5, "instruction": "Walk."}]}),
                                  "invalid_field", field="keep_id")

    def test_keep_order_and_position_violations(self):
        state = make_state(3)
        state["chunks"][0]["prompt"] = "fixed"
        state["chunks"][2]["locked"] = True
        state["automation"] = auto(structure="exact", count=4)
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c2"}, {"keep_id": "c0"},
                                                           {"duration": 5, "instruction": "A"},
                                                           {"duration": 5, "instruction": "B"}]}),
                                  "keep_order", state=state, expected_keep_ids=["c0", "c2"],
                                  received_keep_ids=["c2", "c0"])
        state["automation"] = auto(structure="keep")
        self.assert_outline_error(outline_json({"scenes": [{"duration": 5, "instruction": "A"},
                                                           {"keep_id": "c0"}, {"keep_id": "c2"}]}),
                                  "keep_position", state=state, expected_keep_id="c0", scene=1)
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c2"}, {"keep_id": "c0"},
                                                           {"duration": 5, "instruction": "A"}]}),
                                  "keep_position", state=state, expected_keep_id="c0", scene=1)
        state = make_state(2)
        state["chunks"][1]["locked"] = True
        state["automation"] = auto(structure="keep")
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c1"},
                                                           {"duration": 5, "instruction": "A"}]}),
                                  "keep_position", state=state, keep_id="c1", scene=1)

    def test_duration_contract_errors(self):
        base = {"structure": "exact", "count": 2, "min": 2, "max": 8,
                "durations": True, "directions": True}
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                           {"instruction": "Walk."}]}),
                                  "missing_field", field="duration", scene=2)
        for bad in ("5", 5.0, True, None, []):
            with self.subTest(duration=bad):
                self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                                   {"duration": bad, "instruction": "Walk."}]}),
                                          "invalid_duration", scene=2)
        state = parse_state()
        state["durationRange"] = {"min": 4, "max": 8}
        state["automation"] = dict(base)
        for bad in (3, 9):
            with self.subTest(duration=bad):
                self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                                   {"duration": bad, "instruction": "Walk."}]}),
                                          "duration_out_of_range", state=state, duration=bad,
                                          minimum=4, maximum=8)

    def test_instruction_contract_errors(self):
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"}, {"duration": 5}]}),
                                  "missing_field", field="instruction", scene=2)
        for bad in (None, 5, []):
            with self.subTest(instruction=bad):
                self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                                   {"duration": 5, "instruction": bad}]}),
                                          "invalid_instruction", scene=2)
        for bad in ("", "   \n"):
            with self.subTest(instruction=bad):
                self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                                   {"duration": 5, "instruction": bad}]}),
                                          "instruction_empty", scene=2)
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                           {"duration": 5, "instruction": "x" * 4001}]}),
                                  "instruction_too_long", scene=2, length=4001, maximum=4000)
        ok = parse_outline(outline_json({"scenes": [{"keep_id": "c0"},
                                                    {"duration": 5, "instruction": "x" * 4000}]}), parse_state())
        self.assertEqual(len(ok["outline"]["scenes"][1]["instruction"]), 4000)
        for label in ("<Picture 1>", "<Subject 2>", "<Video 3>", "<Audio 4>"):
            with self.subTest(label=label):
                self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"},
                                                                   {"duration": 5,
                                                                    "instruction": f"{label} enters the room."}]}),
                                          "media_label", scene=2, label=label)
        state = parse_state()
        state["chunks"][0]["prompt"] = "Accepted <Picture 1> prompt."
        self.assertEqual(parse_outline(outline_json(VALID_EXACT), state)["outline"]["scenes"][0],
                         {"keep_id": "c0"})

    def test_timing_conflict_after_parse_and_exact_boundary(self):
        state = parse_state()
        state["brief"] = "At 30 seconds she waits."
        failure = self.assert_outline_error(outline_json(VALID_EXACT), "timing_conflict", state=state,
                                            total_seconds=15, required_seconds=30)
        self.assertIn("totals 15 seconds", failure.message)
        self.assertIn("30 seconds", failure.message)
        state["brief"] = "At 15 seconds she waits."
        self.assertEqual(parse_outline(outline_json(VALID_EXACT), state)["outline"]["required_seconds"], 15)

    def test_no_automation_target_reason(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed"
        self.assert_outline_error(outline_json({"scenes": [{"keep_id": "c0"}, {}]}),
                                  "no_automation_target", state=state)

    def test_never_repairs_or_salvages_invalid_outlines(self):
        raw = outline_json({"scenes": [{"keep_id": "c0"},
                                       {"duration": 5, "instruction": "Walk.", "extra": True}]})
        self.assert_outline_error(raw, "extra_fields", fields=["extra"])
        # KEEP ids are resolved against the current state, never guessed or remapped.
        state = make_state(1)
        state["chunks"][0]["prompt"] = "fixed"
        state["automation"] = auto(structure="keep")
        raw = outline_json({"scenes": [{"keep_id": "c0", "duration": 5}]})
        self.assert_outline_error(raw, "extra_fields", state=state, fields=["duration"])


class AutomaticSequenceProvenanceTests(unittest.TestCase):
    def test_manual_only_turns_automatic_off_and_outline_source_keeps_it_on(self):
        state = make_state(2)
        for chunk in state["chunks"]:
            chunk["instruction"] = "Do this."
        self.assertFalse(automatic_sequence(state, body(state)))
        state["chunks"][1]["instructionSource"] = "manual"
        self.assertFalse(automatic_sequence(state, body(state)))
        state["chunks"][1]["instructionSource"] = "outline"
        self.assertTrue(automatic_sequence(state, body(state)))
        state["chunks"][1]["instructionSource"] = "manual"
        state["chunks"][1]["instruction"] = "  "
        self.assertTrue(automatic_sequence(state, body(state)))
        state["chunks"][1]["instruction"] = "Do this."
        state["chunks"][0]["instructionSource"] = "outline"
        self.assertTrue(automatic_sequence(state, body(state)))

    def test_existing_action_and_budget_rules_still_apply(self):
        state = make_state(2)
        for chunk in state["chunks"]:
            chunk["instruction"] = "Do this."
            chunk["instructionSource"] = "outline"
        refine = body(state)
        refine["action"] = "refine"
        self.assertFalse(automatic_sequence(state, refine))
        self.assertFalse(automatic_sequence(state, body(state, generation_budget=2047)))
        self.assertTrue(automatic_sequence(state, body(state, generation_budget=2048)))
        self.assertTrue(automatic_sequence(state, body(state, generation_budget=3000)))
        self.assertFalse(automatic_sequence(state, body(state, generation_budget="2048")))
        state["chunks"][1]["instruction"] = ""
        self.assertTrue(automatic_sequence(state, body(state)))


class OutlineRouteTests(unittest.IsolatedAsyncioTestCase):
    ROUTE_OUTLINE = {"scenes": [{"keep_id": "c0"},
                                {"duration": 5, "instruction": "She walks to the window."},
                                {"keep_id": "c2"}]}

    def route_state(self):
        state = make_state(3, brief="At 6 seconds she turns.", default_duration=10)
        state["chunks"][0]["prompt"] = "KEEP accepted prompt with <Picture 1>."
        state["chunks"][2]["locked"] = True
        state["automation"] = {"structure": "keep", "durations": True, "directions": True}
        return state

    def harness(self):
        helper = fixtures.SequenceBatchTests()
        services, calls, unloads, model = helper.services()
        return helper, services, calls, unloads

    async def execute(self, request, services, events, override=None):
        original = services._run_thread_worker

        async def worker(function, *args, **kwargs):
            result, cancel = await original(function, *args, **kwargs)
            item = args[1] if len(args) > 1 else None
            if isinstance(item, dict) and item.get("sequence_stage") == "outline" and override is not None:
                result = override(result)
            return result, cancel

        services._run_thread_worker = worker

        async def emit(event):
            events.append(event)

        await run_sequence(request, services, emit)
        return events

    async def test_outline_route_emits_phases_outline_and_cleans_up_without_media_snapshot(self):
        helper, services, calls, unloads = self.harness()
        original_prepare = services._prepare_generation_runtime
        prepared = []

        async def prepare(body_arg, item, request_id):
            prepared.append((copy.deepcopy(item), request_id))
            return await original_prepare(body_arg, item, request_id)

        services._prepare_generation_runtime = prepare
        state = self.route_state()
        before = copy.deepcopy(state)
        request = outline_request(state)
        events = []
        with patch("backend.sequence_routes.snapshot_media",
                   side_effect=AssertionError("outline must not snapshot media")):
            await self.execute(request, services, events,
                               override=lambda result: {"prompt": json.dumps(self.ROUTE_OUTLINE)})
        self.assertEqual([event["type"] for event in events], ["started", "phase", "phase", "outline"])
        self.assertEqual([event["phase"] for event in events if event["type"] == "phase"],
                         ["planning", "checking"])
        outline = events[-1]["outline"]
        self.assertEqual(outline["scenes"], [{"keep_id": "c0"},
                                             {"duration": 5, "instruction": "She walks to the window."},
                                             {"keep_id": "c2"}])
        self.assertEqual(outline["automation"], {"structure": "keep", "count": 4, "min": 2, "max": 8,
                                                 "durations": True, "directions": True,
                                                 "totalSeconds": None, "autoApply": False})
        self.assertEqual(outline["duration_range"], {"min": 1, "max": 15})
        self.assertEqual(outline["total_seconds"], 25)
        self.assertEqual(outline["required_seconds"], 6)
        self.assertEqual(outline["keep_ids"], ["c0", "c2"])
        self.assertEqual(outline["dropped_ids"], ["c1"])
        json.dumps(events[-1])
        self.assertEqual(len(prepared), 1)
        self.assertEqual(prepared[0][0]["sequence_stage"], "outline")
        self.assertEqual(prepared[0][1], "lease")
        self.assertEqual(len(calls), 1)
        model_copy, item, call_kwargs = calls[0]
        self.assertEqual(model_copy["id"], "model-A")
        self.assertEqual(item["sequence_stage"], "outline")
        self.assertFalse(call_kwargs["unload_after"])
        self.assertFalse(call_kwargs["thinking"])
        self.assertIsNone(call_kwargs["seed"])
        self.assertEqual(call_kwargs["context_profile"], "auto")
        self.assertEqual(call_kwargs["kv_cache"], "auto")
        self.assertEqual(call_kwargs["runtime_plan"], {"context_tokens": 65536, "max_output_tokens": 2048})
        dumped = json.dumps(item)
        self.assertNotIn(WRITER_SENTINEL, dumped)
        self.assertIn("At 6 seconds she turns.", dumped)
        self.assertEqual(helper.prepare_count, 1)
        self.assertEqual(helper.plan_calls, [])
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)
        self.assertEqual(state, before)
        self.assertEqual(request["sequence"], before)

    async def test_outline_endpoint_emits_started_phases_outline_and_done(self):
        from aiohttp import web
        from aiohttp.test_utils import TestClient, TestServer

        helper, services, calls, unloads = self.harness()
        services.ROUTE_PREFIX = "/writer"
        services._json_body = lambda request: request.json()
        app = web.Application()
        routes = web.RouteTableDef()
        register_sequence_routes(routes, services)
        app.add_routes(routes)
        original = services._run_thread_worker

        async def worker(function, *args, **kwargs):
            result, cancel = await original(function, *args, **kwargs)
            item = args[1] if len(args) > 1 else None
            if isinstance(item, dict) and item.get("sequence_stage") == "outline":
                result = {"prompt": json.dumps(self.ROUTE_OUTLINE)}
            return result, cancel

        services._run_thread_worker = worker
        async with TestClient(TestServer(app)) as client:
            response = await client.post("/writer/sequence", json=outline_request(self.route_state()))
            self.assertEqual(response.status, 200)
            events = [json.loads(line) for line in (await response.text()).splitlines()]
        self.assertEqual([event["type"] for event in events],
                         ["started", "phase", "phase", "outline", "done"])
        self.assertEqual([event["phase"] for event in events if event["type"] == "phase"],
                         ["planning", "checking"])
        self.assertTrue(all(event["operation_id"] == "op" for event in events))
        self.assertEqual(events[-2]["outline"]["total_seconds"], 25)
        self.assertEqual(helper.plan_calls, [])
        self.assertEqual(len(calls), 1)
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)

    async def test_outline_route_parse_failure_reports_error_and_cleans_up(self):
        helper, services, calls, unloads = self.harness()
        state = self.route_state()
        before = copy.deepcopy(state)
        events = []
        with self.assertRaises(ModelError) as error:
            await self.execute(outline_request(state), services, events,
                               override=lambda result: {"prompt": "not json"})
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["stage"], "outline")
        self.assertEqual(error.exception.details["reason"], "invalid_json")
        self.assertTrue(error.exception.message.endswith(SUFFIX))
        self.assertEqual([event["type"] for event in events], ["started", "phase", "phase"])
        self.assertEqual(events[-1]["phase"], "checking")
        self.assertEqual(len(calls), 1)
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)
        self.assertEqual(state, before)

    async def test_outline_route_empty_or_non_dict_result_is_empty_output(self):
        for label, override in (("none", lambda result: None),
                                ("empty", lambda result: {"prompt": "  "}),
                                ("non-dict", lambda result: "not a dict")):
            with self.subTest(result=label):
                helper, services, calls, unloads = self.harness()
                events = []
                with self.assertRaises(ModelError) as error:
                    await self.execute(outline_request(self.route_state()), services, events, override=override)
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
                self.assertEqual(error.exception.details["reason"], "empty_output")
                self.assertEqual([event["type"] for event in events], ["started", "phase", "phase"])
                self.assertEqual(len(calls), 1)
                self.assertEqual(unloads, ["batch"])
                self.assertEqual(helper.releases, ["lease"])
                self.assertFalse(ACTIVE_OPERATIONS)

    async def test_outline_route_timing_conflict_fails_before_generation(self):
        helper, services, calls, unloads = self.harness()
        state = make_state(2, brief="At 21 seconds she turns.", default_duration=10)
        state["automation"] = {"structure": "exact", "count": 2, "durations": False, "directions": True}
        before = copy.deepcopy(state)
        original_prepare = services._prepare_generation_runtime
        prepared = []

        async def prepare(*args):
            prepared.append(args)
            return await original_prepare(*args)

        services._prepare_generation_runtime = prepare
        events = []
        with self.assertRaises(ModelError) as error:
            await self.execute(outline_request(state), services, events)
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["reason"], "timing_conflict")
        self.assertEqual(error.exception.details["maximum_seconds"], 20)
        self.assertEqual(error.exception.details["required_seconds"], 21)
        self.assertEqual([event["type"] for event in events], ["started"])
        self.assertEqual(calls, [])
        self.assertEqual(prepared, [])
        self.assertEqual(unloads, [])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)
        self.assertEqual(state, before)

    async def test_outline_route_cancel_before_generation_stops_without_calling_model(self):
        helper, services, calls, unloads = self.harness()
        events = []

        async def emit(event):
            events.append(event)
            if event.get("phase") == "planning":
                helper.cancelled = True

        with self.assertRaises(ModelError) as error:
            await run_sequence(outline_request(self.route_state()), services, emit)
        self.assertEqual(error.exception.code, "GENERATION_CANCELLED")
        self.assertEqual([event["type"] for event in events], ["started", "phase"])
        self.assertEqual(calls, [])
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)

    async def test_outline_route_cancel_after_model_result_stops_before_outline(self):
        helper, services, calls, unloads = self.harness()
        original = services._run_thread_worker

        async def worker(function, *args, **kwargs):
            result, cancel = await original(function, *args, **kwargs)
            item = args[1] if len(args) > 1 else None
            if isinstance(item, dict) and item.get("sequence_stage") == "outline":
                helper.cancelled = True
                result = {"prompt": json.dumps(self.ROUTE_OUTLINE)}
            return result, cancel

        services._run_thread_worker = worker
        events = []

        async def emit(event):
            events.append(event)

        with self.assertRaises(ModelError) as error:
            await run_sequence(outline_request(self.route_state()), services, emit)
        self.assertEqual(error.exception.code, "GENERATION_CANCELLED")
        self.assertEqual([event["type"] for event in events], ["started", "phase"])
        self.assertEqual(len(calls), 1)
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)

    async def test_outline_route_never_turns_parse_failure_into_a_chunk_error(self):
        helper, services, calls, unloads = self.harness()
        events = []
        with self.assertRaises(ModelError) as error:
            await self.execute(outline_request(self.route_state()), services, events,
                               override=lambda result: {"prompt": json.dumps({"scenes": []})})
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertNotIn("Chunk", error.exception.message)
        self.assertEqual(error.exception.details["reason"], "scene_count")
        self.assertFalse(any(event["type"] == "chunk" for event in events))
        self.assertFalse(any(event["type"] == "outline" for event in events))
        self.assertFalse(any(event["type"] == "warning" for event in events))

    async def test_outline_route_busy_lease_raises_before_start(self):
        helper, services, calls, unloads = self.harness()
        services._claim_generation_request = lambda: None
        events = []

        async def emit(event):
            events.append(event)

        with self.assertRaises(ModelError) as error:
            await run_sequence(outline_request(self.route_state()), services, emit)
        self.assertEqual(error.exception.code, "GENERATION_BUSY")
        self.assertEqual(events, [])
        self.assertEqual(calls, [])
        self.assertEqual(helper.releases, [])
        self.assertFalse(ACTIVE_OPERATIONS)

    async def test_outline_route_generation_error_cleans_up(self):
        helper, services, calls, unloads = self.harness()
        original = services._run_thread_worker

        async def worker(function, *args, **kwargs):
            item = args[1] if len(args) > 1 else None
            if isinstance(item, dict) and item.get("sequence_stage") == "outline":
                raise ModelError("CONNECTION_FAILED", "Provider disconnected")
            return await original(function, *args, **kwargs)

        services._run_thread_worker = worker
        events = []

        async def emit(event):
            events.append(event)

        with self.assertRaises(ModelError) as error:
            await run_sequence(outline_request(self.route_state()), services, emit)
        self.assertEqual(error.exception.code, "CONNECTION_FAILED")
        self.assertEqual([event["type"] for event in events], ["started", "phase"])
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)

    async def test_outline_route_respects_unload_after_false(self):
        helper, services, calls, unloads = self.harness()
        events = []
        await self.execute(outline_request(self.route_state(), unload_after=False), services, events,
                           override=lambda result: {"prompt": json.dumps(self.ROUTE_OUTLINE)})
        self.assertEqual(events[-1]["type"], "outline")
        self.assertEqual(calls[0][2]["unload_after"], False)
        self.assertEqual(unloads, [])
        self.assertEqual(helper.releases, ["lease"])
        self.assertFalse(ACTIVE_OPERATIONS)


class OutlinePipelineFailureTests(unittest.TestCase):
    def setUp(self):
        self.request = outline_request(parse_state())
        state = validate_sequence(self.request)
        self.item = assemble_outline(state, self.request)

    def response(self, content, finish_reason):
        return {
            "choices": [{"finish_reason": finish_reason, "message": {"role": "assistant", "content": content}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 2},
        }

    def pipeline(self, response):
        return run_h3_pipeline(
            {"family": "external", "capabilities": {}},
            self.item, SESSION_ID,
            {"context_tokens": 65536, "max_output_tokens": 2048},
            complete=lambda **kwargs: response,
            count_text_tokens=lambda _: 50,
            is_cancelled=lambda: False,
            thinking=False, seed=None,
        )

    def test_incomplete_outline_uses_the_storyboard_error_code(self):
        with self.assertRaises(ModelError) as error:
            self.pipeline(self.response('{"scenes":', "length"))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["stage"], "outline")
        self.assertEqual(error.exception.details["reason"], "incomplete_response")
        self.assertEqual(error.exception.details["finish_reason"], "length")
        self.assertIn("Nothing was applied", str(error.exception))

    def test_empty_outline_uses_the_storyboard_error_code(self):
        with self.assertRaises(ModelError) as error:
            self.pipeline(self.response("", "stop"))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["stage"], "outline")
        self.assertEqual(error.exception.details["reason"], "empty_output")
        self.assertIn("Nothing was applied", str(error.exception))


class CompoundTimingTests(unittest.TestCase):
    BRIEF = "At 1 minute 30 seconds she leaves."

    def test_required_seconds_recognizes_compound_minute_second_phrases(self):
        cases = [
            ("At 1 minute 30 seconds she leaves.", 90),
            ("At 2 minutes and 5 seconds she leaves.", 125),
            ("At 1.5 minutes 30 seconds she leaves.", 120),
            ("At 1 min, 30 s she leaves.", 90),
            ("At 1 minute 30 seconds, then at 2:10 she returns.", 130),
        ]
        for brief, expected in cases:
            with self.subTest(brief=brief):
                self.assertEqual(required_seconds(brief), expected)

    def test_compound_time_rejects_impossible_settings_before_generation(self):
        state = make_state(2, brief=self.BRIEF, default_duration=10,
                           automation_value=auto(structure="exact", count=4, durations=True, directions=False))
        request = outline_request(state)
        validated = validate_sequence(request)
        with self.assertRaises(ModelError) as error:
            assemble_outline(validated, request)
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["stage"], "outline")
        self.assertEqual(error.exception.details["reason"], "timing_conflict")
        self.assertEqual(error.exception.details["required_seconds"], 90)
        self.assertLess(error.exception.details["maximum_seconds"], 90)
        self.assertIn("90 seconds", str(error.exception))
        self.assertIn("Nothing was applied", str(error.exception))

    def test_compound_time_rejects_an_outline_that_previously_passed_at_sixty_seconds(self):
        state = make_state(2, brief=self.BRIEF, default_duration=10,
                           automation_value=auto(structure="exact", count=8, durations=True, directions=False))
        request = outline_request(state)
        validated = validate_sequence(request)
        outline = {"scenes": [{"duration": 10} for _ in range(8)]}
        with self.assertRaises(ModelError) as error:
            parse_outline(json.dumps(outline), validated)
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(error.exception.details["stage"], "outline")
        self.assertEqual(error.exception.details["reason"], "timing_conflict")
        self.assertEqual(error.exception.details["required_seconds"], 90)
        self.assertEqual(error.exception.details["total_seconds"], 80)
        self.assertIn("Nothing was applied", str(error.exception))


if __name__ == "__main__":
    unittest.main()
