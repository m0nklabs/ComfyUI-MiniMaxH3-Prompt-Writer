import copy
import json
import unittest

from backend.assembly import AssemblyError
from backend.models.contract import ModelError
from backend.sequence import validate_sequence
from backend.sequence_outline import (DEFAULT_AUTOMATION, OUTLINE_MAX_TOTAL_SECONDS, assemble_outline,
                                      format_target_segments, normalize_automation, parse_outline, target_range,
                                      target_reachable, target_segments)
from tests.test_sequence import body
from tests.test_sequence_p1 import auto, make_state, outline_json, outline_request

SUFFIX = " Nothing was applied. Adjust the storyboard settings or regenerate."
VALID_EXACT = {"scenes": [{"keep_id": "c0"}, {"duration": 5, "instruction": "Walk to the window."}]}


def set_durations(state, seconds):
    for chunk, value in zip(state["chunks"], seconds):
        chunk["duration"] = value
    return state


class AutomationFieldTests(unittest.TestCase):
    def test_defaults_include_total_seconds_and_auto_apply(self):
        self.assertEqual(OUTLINE_MAX_TOTAL_SECONDS, 1500)
        self.assertEqual(DEFAULT_AUTOMATION, {"structure": "keep", "count": 4, "min": 2, "max": 8,
                                              "durations": False, "directions": False,
                                              "totalSeconds": None, "autoApply": False})
        self.assertEqual(normalize_automation(None), DEFAULT_AUTOMATION)
        self.assertEqual(normalize_automation({}), DEFAULT_AUTOMATION)

    def test_normalize_accepts_new_fields_and_keeps_missing_defaults(self):
        self.assertEqual(normalize_automation({"totalSeconds": 45, "autoApply": True}),
                         {**DEFAULT_AUTOMATION, "totalSeconds": 45, "autoApply": True})
        self.assertEqual(normalize_automation({"totalSeconds": None}),
                         {**DEFAULT_AUTOMATION, "totalSeconds": None})
        self.assertEqual(normalize_automation({"autoApply": False}),
                         {**DEFAULT_AUTOMATION, "autoApply": False})
        for value in (1, 1500):
            with self.subTest(totalSeconds=value):
                self.assertEqual(normalize_automation({"totalSeconds": value})["totalSeconds"], value)
        for value in (True, False):
            with self.subTest(autoApply=value):
                self.assertEqual(normalize_automation({"autoApply": value})["autoApply"], value)

    def test_invalid_total_seconds_uses_the_exact_message(self):
        expected = "Storyboard total duration must be a whole number from 1 to 1500 seconds, or null."
        for bad in (0, 1501, -1, 2.0, "30", [], {}, True, False):
            with self.subTest(bad=bad), self.assertRaises(ValueError) as error:
                normalize_automation({"totalSeconds": bad})
            self.assertEqual(str(error.exception), expected)

    def test_invalid_auto_apply_uses_the_boolean_message(self):
        for bad in ("yes", 1, 0, None, [], {}):
            with self.subTest(bad=bad), self.assertRaises(ValueError) as error:
                normalize_automation({"autoApply": bad})
            self.assertEqual(str(error.exception), "Storyboard autoApply must be true or false.")

    def test_unknown_keys_and_existing_messages_are_unchanged(self):
        for bad, message in (
            ({"extra": 1}, "Storyboard automation has unsupported keys: extra."),
            ({"min": 9, "max": 8}, "Storyboard minimum scenes cannot exceed the maximum."),
            ({"durations": 1}, "Storyboard durations must be true or false."),
            ({"directions": "false"}, "Storyboard directions must be true or false."),
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError) as error:
                normalize_automation(bad)
            self.assertEqual(str(error.exception), message)


class TargetRangeTests(unittest.TestCase):
    def test_without_a_target_range_is_none(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2))
        self.assertIsNone(target_range(state, auto(structure="exact", count=2)))
        state["automation"] = auto(structure="exact", count=2, totalSeconds=15)
        self.assertEqual(target_range(state), target_range(state, state["automation"]))

    def test_keep_structure_uses_non_keep_count_and_keep_total(self):
        state = make_state(4, duration_range={"min": 2, "max": 4},
                           automation_value=auto(structure="keep", durations=True, totalSeconds=17))
        set_durations(state, [5, 3, 10, 6])
        state["chunks"][0]["prompt"] = "fixed"
        state["chunks"][1].update(instruction="Hold the angle.", instructionLocked=True)
        state["chunks"][3]["locked"] = True
        low, high = target_range(state, auto(structure="keep", durations=True, totalSeconds=17))
        self.assertEqual((low, high), (14 + 2, 14 + 4))

    def test_exact_and_range_structures_subtract_keep_scenes(self):
        state = make_state(4, duration_range={"min": 2, "max": 4})
        set_durations(state, [5, 3, 10, 6])
        state["chunks"][0]["prompt"] = "fixed"
        state["chunks"][1].update(instruction="Hold the angle.", instructionLocked=True)
        state["chunks"][3]["locked"] = True
        self.assertEqual(target_range(state, auto(structure="exact", count=5, totalSeconds=20)), (14 + 4, 14 + 8))
        self.assertEqual(target_range(state, auto(structure="range", min=2, max=6, totalSeconds=20)), (14 + 0, 14 + 12))

    def test_exact_below_keep_count_clamps_to_keep_total(self):
        state = make_state(2, duration_range={"min": 2, "max": 4})
        set_durations(state, [5, 6])
        state["chunks"][0]["prompt"] = "fixed"
        state["chunks"][1]["locked"] = True
        self.assertEqual(target_range(state, auto(structure="exact", count=1, totalSeconds=11)), (11, 11))

    def test_default_duration_range_is_used(self):
        state = make_state(2)
        state["chunks"][0]["prompt"] = "fixed"
        self.assertEqual(target_range(state, auto(structure="exact", count=2, totalSeconds=20)), (10 + 1, 10 + 15))

    def test_reachable_segments_merge_and_detect_gaps(self):
        state = make_state(2, default_duration=10, duration_range={"min": 10, "max": 10},
                           automation_value=auto(structure="range", min=2, max=3, durations=True, totalSeconds=25))
        set_durations(state, [10, 10])
        automation = auto(structure="range", min=2, max=3, durations=True, totalSeconds=25)
        self.assertEqual(target_segments(state, automation), [(20, 20), (30, 30)])
        self.assertEqual(target_range(state, automation), (20, 30))
        self.assertEqual(format_target_segments(target_segments(state, automation)), "20 or 30")
        self.assertFalse(target_reachable(state, automation))
        for target in (20, 30):
            self.assertTrue(target_reachable(
                state, auto(structure="range", min=2, max=3, durations=True, totalSeconds=target)))

        contiguous = make_state(2, default_duration=3, duration_range={"min": 2, "max": 4},
                                automation_value=auto(structure="range", min=1, max=3, durations=True, totalSeconds=6))
        set_durations(contiguous, [3, 3])
        self.assertEqual(target_segments(contiguous), [(2, 12)])
        self.assertEqual(format_target_segments(target_segments(contiguous)), "2–12")

    def test_gap_targets_with_keep_scenes_and_multiple_gaps(self):
        kept = make_state(2, default_duration=5, duration_range={"min": 5, "max": 10},
                          automation_value=auto(structure="range", min=2, max=3, durations=True, totalSeconds=12))
        set_durations(kept, [5, 5])
        kept["chunks"][0]["prompt"] = "fixed one"
        kept["chunks"][1]["locked"] = True
        self.assertEqual(target_segments(kept), [(10, 10), (15, 20)])
        self.assertEqual(format_target_segments(target_segments(kept)), "10 or 15–20")
        self.assertFalse(target_reachable(kept))

        multi = make_state(1, default_duration=10, duration_range={"min": 8, "max": 10},
                           automation_value=auto(structure="range", min=1, max=3, durations=True, totalSeconds=12))
        set_durations(multi, [10])
        self.assertEqual(target_segments(multi), [(8, 10), (16, 20), (24, 30)])
        self.assertEqual(format_target_segments(target_segments(multi)), "8–10, 16–20 or 24–30")
        self.assertEqual(target_range(multi), (8, 30))
        self.assertFalse(target_reachable(multi))


class OutlineGuardTests(unittest.TestCase):
    def test_outline_total_target_requires_durations(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2, durations=False,
                                                    directions=True, totalSeconds=20))
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        self.assertEqual(error.exception.message, "Turn on AI durations to use a total duration target.")
        validate_sequence(body(state))

    def test_outline_unreachable_target_message(self):
        state = set_durations(make_state(2, default_duration=3, duration_range={"min": 2, "max": 4},
                                         automation_value=auto(structure="exact", count=3, totalSeconds=20)),
                              [3, 3])
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        self.assertEqual(error.exception.message,
                         "The total duration target of 20 seconds is not reachable: with the current structure, "
                         "duration range and fixed KEEP scenes, the storyboard can total 6–12 seconds. "
                         "Adjust the target, scene count or duration range.")

    def test_outline_reachable_target_boundaries(self):
        state = set_durations(make_state(2, default_duration=3, duration_range={"min": 2, "max": 4},
                                         automation_value=auto(structure="exact", count=3, totalSeconds=6)),
                              [3, 3])
        validate_sequence(outline_request(state))
        state["automation"] = auto(structure="exact", count=3, totalSeconds=12)
        validate_sequence(outline_request(state))
        for bad in (5, 13):
            state["automation"] = auto(structure="exact", count=3, totalSeconds=bad)
            with self.subTest(target=bad), self.assertRaises(AssemblyError) as error:
                validate_sequence(outline_request(state))
            self.assertIn("is not reachable", error.exception.message)

    def test_outline_reachability_with_keep_scenes(self):
        state = set_durations(make_state(3, default_duration=3, duration_range={"min": 2, "max": 4},
                                         automation_value=auto(structure="exact", count=3, totalSeconds=10)),
                              [3, 3, 3])
        state["chunks"][0]["prompt"] = "fixed"
        validate_sequence(outline_request(state))
        state["automation"] = auto(structure="exact", count=3, totalSeconds=12)
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertEqual(error.exception.message,
                         "The total duration target of 12 seconds is not reachable: with the current structure, "
                         "duration range and fixed KEEP scenes, the storyboard can total 7–11 seconds. "
                         "Adjust the target, scene count or duration range.")
        for value in (7, 11):
            state["automation"] = auto(structure="exact", count=3, totalSeconds=value)
            validate_sequence(outline_request(state))

    def test_outline_gap_targets_are_rejected_with_feasible_totals(self):
        state = make_state(2, default_duration=10, duration_range={"min": 10, "max": 10},
                           automation_value=auto(structure="range", min=2, max=3, durations=True, totalSeconds=25))
        set_durations(state, [10, 10])
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        self.assertEqual(error.exception.message,
                         "The total duration target of 25 seconds is not reachable: with the current structure, "
                         "duration range and fixed KEEP scenes, the storyboard can total 20 or 30 seconds. "
                         "Adjust the target, scene count or duration range.")
        for target in (20, 30):
            state["automation"] = auto(structure="range", min=2, max=3, durations=True, totalSeconds=target)
            validate_sequence(outline_request(state))

        kept = make_state(2, default_duration=5, duration_range={"min": 5, "max": 10},
                          automation_value=auto(structure="range", min=2, max=3, durations=True, totalSeconds=12))
        set_durations(kept, [5, 5])
        kept["chunks"][0]["prompt"] = "fixed one"
        kept["chunks"][1]["locked"] = True
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(kept))
        self.assertIn("can total 10 or 15–20 seconds", error.exception.message)

    def test_outline_keep_count_precedes_reachability(self):
        state = set_durations(make_state(2, default_duration=3, duration_range={"min": 2, "max": 4},
                                         automation_value=auto(structure="exact", count=1, totalSeconds=40)),
                              [3, 3])
        state["chunks"][0]["prompt"] = "fixed one"
        state["chunks"][1]["prompt"] = "fixed two"
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertIn("keeps 2 fixed scenes", error.exception.message)

    def test_durations_required_precedes_planning_off(self):
        state = make_state(2, automation_value=auto(structure="keep", durations=False, directions=False,
                                                    totalSeconds=10))
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertEqual(error.exception.message, "Turn on AI durations to use a total duration target.")

    def test_auto_apply_never_activates_planning(self):
        state = make_state(2, automation_value=auto(structure="keep", durations=False, directions=False,
                                                    autoApply=True))
        state["chunks"][0]["prompt"] = "fixed"
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(outline_request(state))
        self.assertIn("Storyboard planning is off", error.exception.message)
        validated = validate_sequence(body(state))
        self.assertTrue(validated["automation"]["autoApply"])
        self.assertFalse(validated["automation"]["durations"])
        self.assertFalse(validated["automation"]["directions"])
        self.assertIsNone(validated["automation"]["totalSeconds"])

    def test_normal_actions_accept_total_seconds_with_or_without_durations(self):
        for durations in (False, True):
            with self.subTest(durations=durations):
                state = make_state(2, automation_value=auto(structure="exact", count=2, durations=durations,
                                                            directions=True, totalSeconds=300))
                requests = []
                for action, extra in (("missing", {}), ("all", {}), ("generate", {"chunk_id": "c1"}),
                                      ("refine", {"chunk_id": "c1", "instruction": "Slow down"})):
                    request = body(state)
                    request.update(action=action, **extra)
                    requests.append(request)
                for request in requests:
                    with self.subTest(action=request["action"]):
                        validated = validate_sequence(request)
                        self.assertEqual(validated["automation"]["totalSeconds"], 300)
                        self.assertFalse(validated["automation"]["autoApply"])

    def test_normal_actions_still_validate_total_seconds(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2, totalSeconds=1501))
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(body(state))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        self.assertIn("total duration", error.exception.message)
        state["automation"] = auto(structure="exact", count=2, autoApply="yes")
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(body(state))
        self.assertIn("autoApply", error.exception.message)


class AssembleTargetTests(unittest.TestCase):
    def test_payload_and_output_fields_carry_target_and_contract_line(self):
        state = make_state(2, default_duration=7, duration_range={"min": 2, "max": 9},
                           automation_value=auto(structure="exact", count=2, totalSeconds=10))
        set_durations(state, [5, 5])
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        payload = json.loads(item["messages"][-1]["content"])
        self.assertEqual(payload["target_total_seconds"], 10)
        self.assertEqual(payload["output_fields"]["target_total_seconds"], 10)
        self.assertEqual(payload["automation"]["totalSeconds"], 10)
        self.assertFalse(payload["automation"]["autoApply"])
        self.assertIn("The total duration of all scenes, including KEEP scenes, must be exactly 10 seconds.",
                      item["system_prompt"]["content"])

    def test_target_fields_are_absent_without_a_target(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2))
        validated = validate_sequence(outline_request(state))
        item = assemble_outline(validated, outline_request(validated))
        payload = json.loads(item["messages"][-1]["content"])
        self.assertNotIn("target_total_seconds", payload)
        self.assertNotIn("target_total_seconds", payload["output_fields"])
        self.assertNotIn("must be exactly", item["system_prompt"]["content"])

    def test_target_below_required_seconds_is_a_timing_conflict(self):
        state = make_state(2, brief="At 30 seconds she waits.",
                           automation_value=auto(structure="exact", count=2, totalSeconds=20))
        validated = validate_sequence(outline_request(state))
        with self.assertRaises(ModelError) as error:
            assemble_outline(validated, outline_request(validated))
        failure = error.exception
        self.assertEqual(failure.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(failure.details["stage"], "outline")
        self.assertEqual(failure.details["reason"], "timing_conflict")
        self.assertEqual(failure.details["target_total_seconds"], 20)
        self.assertEqual(failure.details["required_seconds"], 30)
        self.assertIn("The total duration target of 20 seconds is below the brief's explicit event at 30 seconds "
                      "from sequence start. Raise the target or adjust the brief.", failure.message)
        self.assertTrue(failure.message.endswith(SUFFIX), failure.message)

    def test_assembled_unreachable_target_fails_with_target_unreachable(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2, totalSeconds=40))
        with self.assertRaises(ModelError) as error:
            assemble_outline(state, outline_request(state))
        failure = error.exception
        self.assertEqual(failure.details["reason"], "target_unreachable")
        self.assertEqual(failure.message,
                         "The total duration target of 40 seconds is not reachable: with the current structure, "
                         "duration range and fixed KEEP scenes, the storyboard can total 2–30 seconds. "
                         "Adjust the target, scene count or duration range." + SUFFIX)
        self.assertEqual(failure.details["target_total_seconds"], 40)
        self.assertEqual(failure.details["minimum_total_seconds"], 2)
        self.assertEqual(failure.details["maximum_total_seconds"], 30)

    def test_assembled_gap_target_fails_with_feasible_totals(self):
        state = make_state(2, default_duration=10, duration_range={"min": 10, "max": 10},
                           automation_value=auto(structure="range", min=2, max=3, durations=True, totalSeconds=25))
        set_durations(state, [10, 10])
        with self.assertRaises(ModelError) as error:
            assemble_outline(state, outline_request(state))
        failure = error.exception
        self.assertEqual(failure.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(failure.details["reason"], "target_unreachable")
        self.assertEqual(failure.details["target_total_seconds"], 25)
        self.assertEqual(failure.details["minimum_total_seconds"], 20)
        self.assertEqual(failure.details["maximum_total_seconds"], 30)
        self.assertEqual(failure.message,
                         "The total duration target of 25 seconds is not reachable: with the current structure, "
                         "duration range and fixed KEEP scenes, the storyboard can total 20 or 30 seconds. "
                         "Adjust the target, scene count or duration range." + SUFFIX)

    def test_assembled_target_requires_durations(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2, durations=False,
                                                    directions=True, totalSeconds=20))
        with self.assertRaises(ModelError) as error:
            assemble_outline(state, outline_request(state))
        failure = error.exception
        self.assertEqual(failure.details["reason"], "total_duration_requires_durations")
        self.assertEqual(failure.message, "Turn on AI durations to use a total duration target." + SUFFIX)


class ParseTargetTests(unittest.TestCase):
    def parse_state(self, total_seconds):
        state = make_state(2, automation_value=auto(structure="exact", count=2, totalSeconds=total_seconds))
        state["chunks"][0]["prompt"] = "Fixed prompt."
        return state

    def test_mismatch_reports_the_total_seconds_reason(self):
        with self.assertRaises(ModelError) as error:
            parse_outline(outline_json(VALID_EXACT), self.parse_state(20))
        failure = error.exception
        self.assertEqual(failure.code, "INVALID_SEQUENCE_OUTLINE")
        self.assertEqual(failure.details["stage"], "outline")
        self.assertEqual(failure.details["reason"], "total_seconds")
        self.assertEqual(failure.details["total_seconds"], 15)
        self.assertEqual(failure.details["target_total_seconds"], 20)
        self.assertEqual(failure.message,
                         "The storyboard totals 15 seconds, but the total duration target is 20 seconds." + SUFFIX)

    def test_matching_target_succeeds_and_keeps_automation_fields(self):
        event = parse_outline(outline_json(VALID_EXACT), self.parse_state(15))
        self.assertEqual(event["type"], "outline")
        outline = event["outline"]
        self.assertEqual(outline["total_seconds"], 15)
        self.assertEqual(outline["automation"]["totalSeconds"], 15)
        self.assertFalse(outline["automation"]["autoApply"])
        self.assertEqual(outline["scenes"], [{"keep_id": "c0"},
                                             {"duration": 5, "instruction": "Walk to the window."}])
        json.dumps(event)

    def test_matching_target_with_keep_scenes(self):
        state = set_durations(make_state(3, duration_range={"min": 2, "max": 4},
                                         automation_value=auto(structure="exact", count=3, totalSeconds=10)),
                              [3, 3, 3])
        state["chunks"][0]["prompt"] = "Fixed prompt."
        raw = outline_json({"scenes": [{"keep_id": "c0"},
                                       {"duration": 3, "instruction": "A"},
                                       {"duration": 4, "instruction": "B"}]})
        outline = parse_outline(raw, state)["outline"]
        self.assertEqual(outline["total_seconds"], 10)
        self.assertEqual(outline["automation"]["totalSeconds"], 10)

    def test_required_seconds_check_precedes_the_target_mismatch(self):
        state = self.parse_state(20)
        state["brief"] = "At 30 seconds she waits."
        with self.assertRaises(ModelError) as error:
            parse_outline(outline_json(VALID_EXACT), state)
        failure = error.exception
        self.assertEqual(failure.details["reason"], "timing_conflict")
        self.assertEqual(failure.details["total_seconds"], 15)
        self.assertEqual(failure.details["required_seconds"], 30)
        self.assertIn("totals 15 seconds", failure.message)

    def test_unreachable_target_fails_before_reading_the_payload(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2, totalSeconds=40))
        state["chunks"][0]["prompt"] = "Fixed prompt."
        with self.assertRaises(ModelError) as error:
            parse_outline("not json", state)
        self.assertEqual(error.exception.details["reason"], "target_unreachable")

    def test_unreachable_target_with_keep_scenes_uses_the_keep_total(self):
        state = set_durations(make_state(3, default_duration=3, duration_range={"min": 2, "max": 4},
                                         automation_value=auto(structure="exact", count=3, totalSeconds=12)),
                              [3, 3, 3])
        state["chunks"][0]["prompt"] = "Fixed prompt."
        with self.assertRaises(ModelError) as error:
            parse_outline("not json", state)
        failure = error.exception
        self.assertEqual(failure.details["reason"], "target_unreachable")
        self.assertEqual(failure.details["target_total_seconds"], 12)
        self.assertEqual(failure.details["minimum_total_seconds"], 7)
        self.assertEqual(failure.details["maximum_total_seconds"], 11)
        self.assertIn("can total 7–11 seconds", failure.message)

    def test_parse_target_requires_durations(self):
        state = make_state(2, automation_value=auto(structure="exact", count=2, durations=False,
                                                    directions=True, totalSeconds=20))
        state["chunks"][0]["prompt"] = "Fixed prompt."
        with self.assertRaises(ModelError) as error:
            parse_outline("not json", state)
        self.assertEqual(error.exception.details["reason"], "total_duration_requires_durations")

    def test_parse_gap_target_fails_before_reading_the_payload(self):
        state = make_state(2, default_duration=10, duration_range={"min": 10, "max": 10},
                           automation_value=auto(structure="range", min=2, max=3, durations=True, totalSeconds=25))
        set_durations(state, [10, 10])
        with self.assertRaises(ModelError) as error:
            parse_outline(outline_json({"scenes": []}), state)
        self.assertEqual(error.exception.details["reason"], "target_unreachable")
        self.assertIn("can total 20 or 30 seconds", error.exception.message)

    def test_parse_does_not_mutate_state_with_a_target(self):
        state = self.parse_state(15)
        before = copy.deepcopy(state)
        parse_outline(outline_json(VALID_EXACT), state)
        self.assertEqual(state, before)


if __name__ == "__main__":
    unittest.main()
