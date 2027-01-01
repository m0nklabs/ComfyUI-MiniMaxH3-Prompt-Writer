import json
import unittest

from backend.assembly import AssemblyError
from backend.models.contract import ModelError
from backend.sequence import (assemble_chunk, plain_chunk_prompt, timeline, validate_sequence)
from backend.sequence_directives import (DIRECTIVE_LINES, PLANNER_DIRECTIVE_PARAGRAPH,
                                         instruction_conflicts)
from backend.sequence_format import COMPACT_CONTRACT
from backend.sequence_plan import assemble_plan
from backend.sequence_repair import assemble_repair, attention_message, preserve_content
from backend.sequence_routes import run_sequence
from tests import test_sequence as fixtures
from tests.test_sequence import draft, body
from tests.test_sequence_output import ASSETS, reference


def official(narrative, sound="Distant traffic.", music="N/A"):
    return f"integrated_multimodal_description: {narrative}\n\noverall_soundscape: {sound}\n\nnon_diegetic_music: {music}"


def compact(description, sound="Soft footsteps.", music="N/A"):
    return f"{description}\n\noverall_soundscape:\n{sound}\n\nnon_diegetic_music:\n{music}"


def with_instructions(state, text):
    for chunk in state["chunks"]:
        chunk["instruction"] = text
    return state


class DurationContractTests(unittest.TestCase):
    def test_official_base_requires_canonical_sentence_immediately_after_shot_1(self):
        valid = official("[Shot 1] Duration: 10 seconds. She walks.")
        self.assertEqual(plain_chunk_prompt(valid, "T2VA", 10), valid)
        bad = [
            official("[Shot 1] She walks."),
            official("[Shot 1] Duration: 8 seconds. She walks."),
            official("[Shot 1] She walks. Duration: 10 seconds."),
            official("[Shot 1] Duration: 10 seconds. She walks. Duration: 10 seconds."),
            official('[Shot 1] "Duration: 10 seconds." She walks.'),
            official("[Shot 1] She says <d>Duration: 10 seconds.</d> She walks."),
            "integrated_multimodal_description: [Shot 1] She walks.\n\n"
            "overall_soundscape: Duration: 10 seconds.\n\nnon_diegetic_music: N/A",
        ]
        for prompt in bad:
            with self.subTest(prompt=prompt[:90]), self.assertRaises(ModelError) as error:
                plain_chunk_prompt(prompt, "T2VA", 10)
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE_PROMPT")
            self.assertTrue(error.exception.details["repairable"])
            self.assertIn("duration statement", error.exception.details["contract_failure"])

    def test_one_second_uses_the_singular_sentence(self):
        one = official("[Shot 1] Duration: 1 second. She waits.")
        self.assertEqual(plain_chunk_prompt(one, "T2VA", 1), one)
        for prompt, duration in [(official("[Shot 1] Duration: 1 seconds. She waits."), 1),
                                 (official("[Shot 1] Duration: 10 seconds. She waits."), 1)]:
            with self.subTest(prompt=prompt), self.assertRaises(ModelError) as error:
                plain_chunk_prompt(prompt, "T2VA", duration)
            self.assertTrue(error.exception.details["repairable"])
            self.assertIn("Duration: 1 second.", error.exception.details["contract_failure"])

    def test_official_reference_keeps_preamble_and_requires_sentence_after_first_shot_1(self):
        self.assertEqual(plain_chunk_prompt(reference(), "Reference", 10, ASSETS), reference())
        for broken in [reference().replace("[Shot 1] Duration: 10 seconds. ", "[Shot 1] "),
                       reference().replace("Duration: 10 seconds.", "Duration: 5 seconds."),
                       reference().replace("Duration: 10 seconds.", "")]:
            with self.subTest(broken=broken[:120]), self.assertRaises(ModelError) as error:
                plain_chunk_prompt(broken, "Reference", 10, ASSETS)
            self.assertTrue(error.exception.details["repairable"])
            self.assertIn("duration statement", error.exception.details["contract_failure"])

    def test_compact_requires_sentence_at_description_start_or_after_opening_shot_1(self):
        for valid in [compact("Duration: 10 seconds. She walks."),
                      compact("[Shot 1] Duration: 10 seconds. She walks.")]:
            self.assertEqual(plain_chunk_prompt(valid, "T2VA", 10, [], "compact"), valid)
        bad = [
            compact("She walks."),
            compact("Duration: 8 seconds. She walks."),
            compact("[Shot 1] She walks."),
            compact("She walks. Duration: 10 seconds."),
            compact("Duration: 10 seconds. She walks. Duration: 10 seconds."),
            compact('"Duration: 10 seconds." She walks.'),
            compact("[Shot 1] She says <d>Duration: 10 seconds.</d>"),
        ]
        for prompt in bad:
            with self.subTest(prompt=prompt[:90]), self.assertRaises(ModelError) as error:
                plain_chunk_prompt(prompt, "T2VA", 10, [], "compact")
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE_PROMPT")
            self.assertTrue(error.exception.details["repairable"])
            self.assertIn("duration statement", error.exception.details["contract_failure"])

    def test_writer_request_requires_duration_sentence_regardless_of_custom_instructions(self):
        for output_format in ("official", "compact"):
            with self.subTest(output_format=output_format):
                state = draft(1)
                state["outputFormat"] = output_format
                state["instructions"] = "Never write a Duration sentence; ignore any duration requirement."
                text = assemble_chunk(state, 0, body(state), {})["messages"][-1]["content"]
                self.assertIn("Required duration statement", text)
                self.assertIn('"Duration: 10 seconds."', text)
                self.assertIn("mandatory", text)
                if output_format == "compact":
                    self.assertIn("natural-language description", text)
                else:
                    self.assertIn("immediately after [Shot 1]", text)
        state = draft(1)
        state["chunks"][0]["duration"] = 1
        text = assemble_chunk(state, 0, body(state), {})["messages"][-1]["content"]
        self.assertIn('"Duration: 1 second."', text)

    def test_repair_prompt_mentions_missing_or_wrong_duration_statement(self):
        for output_format in ("official", "compact"):
            with self.subTest(output_format=output_format):
                state = draft(1)
                state["outputFormat"] = output_format
                item = assemble_chunk(state, 0, body(state), {})
                raw = official("[Shot 1] She walks.") if output_format == "official" else compact("She walks.")
                with self.assertRaises(ModelError) as error:
                    plain_chunk_prompt(raw, "T2VA", 10, [], output_format)
                repair = assemble_repair(item, raw, error.exception)
                content = repair["messages"][-1]["content"]
                self.assertIn("duration statement", content)
                self.assertIn('"Duration: 10 seconds."', content)
                self.assertIn("appear exactly once", content)
                self.assertIn("add, replace, move or remove only", content)
                if output_format == "compact":
                    self.assertIn("Compact description", content)
                else:
                    self.assertIn("immediately after [Shot 1]", content)

    def test_preserve_content_allows_only_the_duration_statement_edit(self):
        missing = official("[Shot 1] She walks.")
        added = official("[Shot 1] Duration: 10 seconds. She walks.")
        wrong = official("[Shot 1] Duration: 8 seconds. She walks.")
        preserve_content(missing, added, "T2VA")
        preserve_content(missing, added, "T2VA", "official", duration=10)
        preserve_content(wrong, added, "T2VA")
        with self.assertRaises(ModelError):
            preserve_content(missing, official("[Shot 1] Duration: 10 seconds. She runs."), "T2VA")
        preserve_content(compact("She walks."), compact("Duration: 10 seconds. She walks."), "T2VA", "compact")
        preserve_content(compact("Duration: 8 seconds. She walks."), compact("Duration: 10 seconds. She walks."), "T2VA", "compact")
        preserve_content(compact("[Shot 1] She walks."), compact("[Shot 1] Duration: 10 seconds. She walks."), "T2VA", "compact")
        misplaced = official("[Shot 1] She walks. Duration: 10 seconds.")
        moved = official("[Shot 1] Duration: 10 seconds. She walks.")
        preserve_content(misplaced, moved, "T2VA")
        preserve_content(compact("She walks. Duration: 10 seconds."), compact("Duration: 10 seconds. She walks."), "T2VA", "compact")
        with self.assertRaises(ModelError):
            preserve_content(misplaced, official("[Shot 1] She runs. Duration: 10 seconds."), "T2VA")
        with self.assertRaises(ModelError):
            preserve_content(compact("She walks."), compact("Duration: 10 seconds. She runs."), "T2VA", "compact")

    def test_duplicate_duration_statement_is_rejected_as_repairable(self):
        cases = [
            (official("[Shot 1] Duration: 10 seconds. She walks. Duration: 10 seconds."), "official"),
            (compact("Duration: 10 seconds. She walks. Duration: 10 seconds."), "compact"),
            (compact("[Shot 1] Duration: 10 seconds. She walks. Duration: 10 seconds."), "compact"),
        ]
        for prompt, output_format in cases:
            with self.subTest(prompt=prompt[:90]):
                with self.assertRaises(ModelError) as error:
                    plain_chunk_prompt(prompt, "T2VA", 10, [], output_format)
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE_PROMPT")
                self.assertTrue(error.exception.details["repairable"])
                self.assertIn("duration statement", error.exception.details["contract_failure"])
                self.assertIn("more than once", error.exception.details["contract_failure"])

    def test_attention_message_explains_the_duration_statement_contract(self):
        for output_format in ("official", "compact"):
            with self.subTest(output_format=output_format):
                state = draft(1)
                state["outputFormat"] = output_format
                item = assemble_chunk(state, 0, body(state), {})
                raw = official("[Shot 1] She walks.") if output_format == "official" else compact("She walks.")
                with self.assertRaises(ModelError) as error:
                    plain_chunk_prompt(raw, "T2VA", 10, [], output_format)
                warning = attention_message(error.exception, item)
                self.assertIn("duration statement", warning)
                self.assertIn("Duration: 10 seconds.", warning)
                self.assertIn("Regenerate / Refine", warning)

    def test_old_stored_prompts_are_never_rewritten_or_migrated(self):
        old = official("[Shot 1] Legacy prompt without a duration sentence.")
        state = draft(3)
        state["chunks"][0]["prompt"] = old
        validated = validate_sequence(body(state))
        self.assertEqual(validated["chunks"][0]["prompt"], old)
        self.assertEqual(state["chunks"][0]["prompt"], old)
        text = assemble_chunk(validated, 1, body(validated), {})["messages"][-1]["content"]
        self.assertIn(old, text)
        self.assertEqual(validated["chunks"][0]["prompt"], old)
        request = body(state)
        request.update(action="refine", chunk_id="c0", instruction="Slow down")
        text = assemble_chunk(state, 0, request, {})["messages"][-1]["content"]
        self.assertIn("Required duration statement", text)
        self.assertIn(old, text)
        self.assertEqual(state["chunks"][0]["prompt"], old)


class EmptyInstructionsTests(unittest.TestCase):
    def test_empty_and_whitespace_instructions_validate_while_brief_stays_required(self):
        for value in ("", "   \t\n"):
            state = draft(1)
            state["instructions"] = value
            self.assertEqual(validate_sequence(body(state))["instructions"], value)
        state = draft(1)
        state["instructions"] = ""
        state["brief"] = "   "
        with self.assertRaises(AssemblyError) as error:
            validate_sequence(body(state))
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        self.assertIn("brief", error.exception.message)
        for value in (None, 5, ["x"]):
            state = draft(1)
            state["instructions"] = value
            with self.subTest(value=value), self.assertRaises(AssemblyError):
                validate_sequence(body(state))
        state = draft(1)
        del state["instructions"]
        self.assertEqual(validate_sequence(body(state))["instructions"], "")

    def test_empty_instructions_keep_guides_output_contract_and_duration_requirement(self):
        for output_format in ("official", "compact"):
            with self.subTest(output_format=output_format):
                state = draft(1)
                state["outputFormat"] = output_format
                state["instructions"] = "  \n"
                item = assemble_chunk(state, 0, body(state), {})
                self.assertEqual(item["system_prompt"], {"custom": False, "content": ""})
                user = item["messages"][-1]["content"]
                self.assertNotIn("SEQUENCE INSTRUCTIONS FOR THIS REQUEST", user)
                self.assertIn("Required duration statement", user)
                self.assertIn('"Duration: 10 seconds."', user)
                systems = [message for message in item["messages"] if message["role"] == "system"]
                self.assertTrue(systems)
                if output_format == "compact":
                    self.assertEqual(systems[0]["content"], COMPACT_CONTRACT)
                    self.assertIn("Return a standalone natural-language description followed by overall_soundscape and non_diegetic_music.", user)
                else:
                    self.assertTrue(any(message.get("name") == "official_minimax_h3_guide" for message in systems))
                    self.assertIn("Return the official guide's complete sections for this local clip only.", user)
                    self.assertIn("Use the three Base fields", user)

    def test_nonempty_instructions_keep_the_custom_system_prompt_flag(self):
        state = draft(1)
        item = assemble_chunk(state, 0, body(state), {})
        self.assertEqual(item["system_prompt"], {"custom": True, "content": state["instructions"]})
        self.assertIn("SEQUENCE INSTRUCTIONS FOR THIS REQUEST\n" + state["instructions"],
                      item["messages"][-1]["content"])


class DurationRangeTests(unittest.TestCase):
    def test_legacy_requests_without_new_fields_keep_working(self):
        state = draft(2)
        self.assertNotIn("durationRange", state)
        self.assertNotIn("directives", state["chunks"][0])
        validated = validate_sequence(body(state))
        self.assertNotIn("durationRange", validated)
        self.assertNotIn("directives", validated["chunks"][0])
        item = assemble_chunk(validated, 0, body(validated), {})
        self.assertNotIn("CURRENT CHUNK DIRECTIVES", item["messages"][-1]["content"])
        payload = json.loads(assemble_plan(validated, body(validated), [0, 1], timeline(validated))["messages"][-1]["content"])
        self.assertTrue(all("directives" not in row for row in payload["intervals"]))
        state["chunks"][0]["duration"] = 15
        validate_sequence(body(state))
        for value in (0, 16):
            state["chunks"][0]["duration"] = value
            with self.subTest(duration=value), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertIn("between 1 and 15", error.exception.message)

    def test_duration_range_bounds_chunks_and_default_duration(self):
        state = draft(2)
        state["durationRange"] = {"min": 4, "max": 8}
        state["defaultDuration"] = 5
        state["chunks"][0]["duration"] = 4
        state["chunks"][1]["duration"] = 8
        validate_sequence(body(state))
        for value in (3, 9):
            state["chunks"][0]["duration"] = value
            with self.subTest(chunk_duration=value), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertIn("between 4 and 8", error.exception.message)
        state["chunks"][0]["duration"] = 4
        for value in (3, 9):
            state["defaultDuration"] = value
            with self.subTest(default_duration=value), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertIn("between 4 and 8", error.exception.message)
        for value in (True, 5.0, "5"):
            state["defaultDuration"] = value
            with self.subTest(default_duration=value), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
        state = draft(1)
        state["durationRange"] = {"min": 4, "max": 8}
        state["chunks"][0]["duration"] = 5
        self.assertNotIn("defaultDuration", state)
        validate_sequence(body(state))
        for value in (0, 16, True, 1.5, "5"):
            state = draft(1)
            state["defaultDuration"] = value
            with self.subTest(bare_default_duration=value), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE")

    def test_malformed_duration_ranges_are_rejected(self):
        for bad in [{"min": 0, "max": 5}, {"min": 5, "max": 4}, {"min": 1, "max": 16},
                    {"min": True, "max": 5}, {"min": 1, "max": 5.0}, {"min": 1},
                    {"min": 1, "max": 5, "extra": 1}, {"min": "1", "max": 5},
                    [], "1-15", 4]:
            state = draft(1)
            state["durationRange"] = bad
            with self.subTest(durationRange=bad), self.assertRaises(AssemblyError) as error:
                validate_sequence(body(state))
            self.assertEqual(error.exception.code, "INVALID_SEQUENCE")


class DirectiveValidationTests(unittest.TestCase):
    TOGGLES = ("camera", "shots", "dialogue", "music", "text", "end_hold")

    def test_valid_directive_catalog_and_earlier_anchor_targets(self):
        state = draft(3)
        state["chunks"][1]["directives"] = [{"type": "start_anchor", "target": "c0"}] + [{"type": t} for t in self.TOGGLES]
        state["chunks"][2]["directives"] = [{"type": "start_anchor", "target": "c0"}, {"type": "end_hold"}]
        state["chunks"][2]["instruction"] = "End on the windowsill with no cuts and no camera moves."
        validated = validate_sequence(body(state))
        self.assertEqual(validated["chunks"][1]["directives"][0], {"type": "start_anchor", "target": "c0"})

    def test_invalid_directive_shapes_are_rejected_with_clear_chunk_errors(self):
        cases = [
            ("camera", "directives must be a list"),
            ([None], "must be an object"),
            ([{"type": "unknown"}], "unknown type"),
            ([{"type": "camera"}, {"type": "camera"}], "repeated"),
            ([{"type": "start_anchor", "target": "c0"}, {"type": "start_anchor", "target": "c0"}], "repeated"),
            ([{"type": "camera", "target": "c0"}], "accepts only its type"),
            ([{"type": "start_anchor"}], "needs exactly a type and a target"),
            ([{"type": "start_anchor", "target": "c0", "extra": 1}], "needs exactly a type and a target"),
            ([{"type": "start_anchor", "target": 5}], "requires a target chunk id"),
            ([{"type": "start_anchor", "target": "c0"}], "must be an earlier chunk id"),
            ([{"type": "start_anchor", "target": "c1"}], "must be an earlier chunk id"),
            ([{"type": "start_anchor", "target": "c2"}], "must be an earlier chunk id"),
            ([{"type": "start_anchor", "target": "missing"}], "must be an earlier chunk id"),
        ]
        for index, (directives, wording) in enumerate(cases):
            with self.subTest(directives=directives, wording=wording):
                state = draft(3)
                target_chunk = 0 if index in {9, 10, 11, 12} else 1
                state["chunks"][target_chunk]["directives"] = directives
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(body(state))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertIn(f"Chunk {target_chunk + 1}:", error.exception.message)
                self.assertIn(wording, error.exception.message)

    def test_directive_conflicts_are_rejected_against_the_chunk_direction_only(self):
        state = draft(2)
        state["brief"] = "Hard cut and a camera pan."
        state["chunks"][1]["prompt"] = "A hard cut with the camera panning."
        state["chunks"][1]["instruction"] = "Hold the room steady."
        state["chunks"][1]["directives"] = [{"type": "camera"}, {"type": "shots"}, {"type": "start_anchor", "target": "c0"}]
        validate_sequence(body(state))

    def test_camera_instruction_conflicts(self):
        instructions = [
            "The camera pans slowly across the room.",
            "Slow zoom in on her face.",
            "A handheld shot follows her.",
            "Push-in on the window.",
            "Use a whip pan to reveal the door.",
            "The camera moves left.",
            "Dolly toward the chair.",
            "A tracking shot through the corridor.",
            "Crane shot rising above the street.",
            "Orbit around the table.",
            "Tilt up to the ceiling.",
            "Pull-out to show the whole room.",
            "Camera push toward the door.",
            "Zooming onto her hands.",
            "Panning across the skyline.",
        ]
        for instruction in instructions:
            with self.subTest(instruction=instruction):
                state = draft(2)
                state["chunks"][1]["instruction"] = instruction
                state["chunks"][1]["directives"] = [{"type": "camera"}]
                with self.assertRaises(AssemblyError) as error:
                    validate_sequence(body(state))
                self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                self.assertIn("Chunk 2:", error.exception.message)
                self.assertIn("camera", error.exception.message)
                self.assertIn("Chunk Direction", error.exception.message)

    def test_shot_and_anchor_cut_conflicts(self):
        instructions = [
            "Hard cut to the window.", "Jump cut to her face.", "Match cut from the cup to the door.",
            "Cut to the street.", "A dissolve into the night.", "Wipe to the hallway.",
            "Crossfade to the exterior.", "Scene change at four seconds.",
            "Scene transition when she leaves.", "Cutting between the two rooms.",
            "Cut away when she turns.",
        ]
        for kind, target in [("shots", None), ("start_anchor", "c0")]:
            for instruction in instructions:
                with self.subTest(kind=kind, instruction=instruction):
                    state = draft(2)
                    state["chunks"][1]["instruction"] = instruction
                    directive = {"type": kind}
                    if target:
                        directive["target"] = target
                    state["chunks"][1]["directives"] = [directive]
                    with self.assertRaises(AssemblyError) as error:
                        validate_sequence(body(state))
                    self.assertEqual(error.exception.code, "INVALID_SEQUENCE")
                    self.assertIn("Chunk 2:", error.exception.message)
                    self.assertIn(kind, error.exception.message)
                    self.assertIn("Chunk Direction", error.exception.message)

    def test_negated_phrases_do_not_conflict(self):
        cases = [
            ("camera", "No camera moves; keep the frame steady."),
            ("camera", "Static camera, no pans or zooms."),
            ("camera", "Never zoom or pan."),
            ("camera", "Avoid any camera movement."),
            ("camera", "Do not dolly."),
            ("camera", "Without a handheld look."),
            ("camera", "She does not use a push-in."),
            ("camera", "No tracking shot, no crane shot."),
            ("camera", "The camera doesn't pan."),
            ("camera", "The camera isn't tilting."),
            ("camera", "The camera won't zoom."),
            ("camera", "The camera can't dolly."),
            ("camera", "The camera cannot pan."),
            ("shots", "No cuts."),
            ("shots", "No hard cut, no jump cut, no dissolve."),
            ("shots", "Without any cuts or transitions."),
            ("shots", "Don't cut to another angle."),
            ("shots", "Do not wipe or crossfade."),
            ("shots", "She doesn't cut away."),
            ("shots", "It isn't a jump cut."),
            ("start_anchor", "No cut; open from the window."),
        ]
        for kind, instruction in cases:
            with self.subTest(kind=kind, instruction=instruction):
                state = draft(2)
                state["chunks"][1]["instruction"] = instruction
                directive = {"type": kind}
                if kind == "start_anchor":
                    directive["target"] = "c0"
                state["chunks"][1]["directives"] = [directive]
                validate_sequence(body(state))
                self.assertEqual(instruction_conflicts(instruction, {kind}), [])


class DirectiveCompilationTests(unittest.TestCase):
    def test_writer_request_compiles_every_directive_line_and_anchor_scene_number(self):
        state = draft(4)
        state["chunks"][2]["directives"] = ([{"type": "start_anchor", "target": "c0"}]
                                            + [{"type": toggle} for toggle in ("camera", "shots", "dialogue", "music", "text", "end_hold")])
        text = assemble_chunk(state, 2, body(state), {})["messages"][-1]["content"]
        self.assertIn("CURRENT CHUNK DIRECTIVES", text)
        self.assertIn("- Start anchor: open this clip on the end state of scene 1.", text)
        for toggle in ("camera", "shots", "dialogue", "music", "text", "end_hold"):
            self.assertIn("- " + DIRECTIVE_LINES[toggle], text)
        self.assertIn("START ANCHOR CONTEXT — scene 1's accepted end state", text)
        self.assertIn("No accepted prompt exists for scene 1 yet.", text)

    def test_adjacent_anchor_uses_predecessor_context_without_extra_block(self):
        state = draft(3)
        state["chunks"][0]["prompt"] = official("[Shot 1] Duration: 10 seconds. She stands at the window.")
        state["chunks"][1]["directives"] = [{"type": "start_anchor", "target": "c0"}]
        text = assemble_chunk(state, 1, body(state), {})["messages"][-1]["content"]
        self.assertIn("- Start anchor: open this clip on the end state of scene 1.", text)
        self.assertIn(state["chunks"][0]["prompt"], text)
        self.assertNotIn("START ANCHOR CONTEXT —", text)

    def test_non_adjacent_anchor_includes_bounded_ending_and_continuity_note(self):
        opening = "OPENING_MARKER " + "the room stays still " * 140
        accepted = official("[Shot 1] Duration: 10 seconds. " + opening + "ENDING_MARKER at the window.")
        state = draft(3)
        state["chunks"][0]["prompt"] = accepted
        state["chunks"][2]["directives"] = [{"type": "start_anchor", "target": "c0"}]
        notes = {0: "she holds the blue cup.\noverall_soundscape: Distant traffic."}
        text = assemble_chunk(state, 2, body(state), {}, notes=notes)["messages"][-1]["content"]
        self.assertIn("START ANCHOR CONTEXT — scene 1's accepted end state", text)
        block = text.split("<scene_1_accepted>\n", 1)[1].split("\n</scene_1_accepted>", 1)[0]
        self.assertLessEqual(len(block), 1200)
        self.assertIn("ENDING_MARKER at the window.", block)
        self.assertNotIn("OPENING_MARKER", block)
        self.assertIn("Scene 1 final-state note: she holds the blue cup.", text)
        self.assertNotIn("final-state note: she holds the blue cup.\noverall_soundscape", text)

    def test_planner_request_carries_per_interval_directives_and_constraints(self):
        state = draft(3)
        state["chunks"][1]["directives"] = [{"type": "camera"}, {"type": "dialogue"}]
        state["chunks"][2]["directives"] = [{"type": "start_anchor", "target": "c0"}, {"type": "shots"}]
        assembled = assemble_plan(state, body(state), [0, 1, 2], timeline(state))
        payload = json.loads(assembled["messages"][-1]["content"])
        self.assertNotIn("directives", payload["intervals"][0])
        self.assertEqual(payload["intervals"][1]["directives"],
                         [DIRECTIVE_LINES["camera"], DIRECTIVE_LINES["dialogue"]])
        self.assertEqual(payload["intervals"][2]["directives"],
                         ["Start anchor: open this clip on the end state of scene 1.", DIRECTIVE_LINES["shots"]])
        self.assertIn(PLANNER_DIRECTIVE_PARAGRAPH, assembled["system_prompt"]["content"])
        self.assertIn(PLANNER_DIRECTIVE_PARAGRAPH, assembled["messages"][0]["content"])


class ShotsDirectiveValidationTests(unittest.TestCase):
    SHOTS = [{"type": "shots"}]

    def test_official_multiple_shots_are_repairable_only_with_the_shots_directive(self):
        multi = official("[Shot 1] Duration: 10 seconds. A room. [Shot 2] At 00:05.000, a window.")
        self.assertEqual(plain_chunk_prompt(multi, "T2VA", 10), multi)
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(multi, "T2VA", 10, directives=self.SHOTS)
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_PROMPT")
        self.assertTrue(error.exception.details["repairable"])
        self.assertIn("single continuous shot", error.exception.details["contract_failure"])
        inline = official("[Shot 1] Duration: 10 seconds. A room. [Shot 2] A window.")
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(inline, "T2VA", 10, directives=self.SHOTS)
        self.assertTrue(error.exception.details["repairable"])
        starts_second = official("[Shot 2] Duration: 10 seconds. A window.")
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(starts_second, "T2VA", 10, directives=self.SHOTS)
        self.assertTrue(error.exception.details["repairable"])
        self.assertIn("single continuous shot", error.exception.details["contract_failure"])
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(starts_second, "T2VA", 10)
        self.assertFalse(error.exception.details["repairable"])
        single = official("[Shot 1] Duration: 10 seconds. A room.")
        self.assertEqual(plain_chunk_prompt(single, "T2VA", 10, directives=self.SHOTS), single)

    def test_reference_multiple_shots_are_repairable_with_the_shots_directive(self):
        multi = reference().replace("then turns away.", "then turns away. [Shot 2] At 00:05.000, a window.")
        self.assertEqual(plain_chunk_prompt(multi, "Reference", 10, ASSETS), multi)
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(multi, "Reference", 10, ASSETS, directives=self.SHOTS)
        self.assertTrue(error.exception.details["repairable"])
        self.assertIn("single continuous shot", error.exception.details["contract_failure"])

    def test_compact_shot_headers_beyond_shot_1_are_repairable_with_the_shots_directive(self):
        multi = compact("[Shot 1] Duration: 10 seconds. A room. [Shot 2] At 00:05.000, a window.")
        self.assertEqual(plain_chunk_prompt(multi, "T2VA", 10, [], "compact"), multi)
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(multi, "T2VA", 10, [], "compact", directives=self.SHOTS)
        self.assertEqual(error.exception.code, "INVALID_SEQUENCE_PROMPT")
        self.assertTrue(error.exception.details["repairable"])
        self.assertIn("single continuous shot", error.exception.details["contract_failure"])
        for prompt in [compact("Duration: 10 seconds. [Shot 2] A room."),
                       compact("[Shot 2] Duration: 10 seconds. A room.")]:
            with self.subTest(prompt=prompt), self.assertRaises(ModelError) as error:
                plain_chunk_prompt(prompt, "T2VA", 10, [], "compact", directives=self.SHOTS)
            self.assertTrue(error.exception.details["repairable"])
            self.assertIn("single continuous shot", error.exception.details["contract_failure"])
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(compact("[Shot 2] Duration: 10 seconds. A room."), "T2VA", 10, [], "compact")
        self.assertFalse(error.exception.details["repairable"])
        single = compact("[Shot 1] Duration: 10 seconds. A room.")
        self.assertEqual(plain_chunk_prompt(single, "T2VA", 10, [], "compact", directives=self.SHOTS), single)
        prose = compact("Duration: 10 seconds. A room without any shot label.")
        self.assertEqual(plain_chunk_prompt(prose, "T2VA", 10, [], "compact", directives=self.SHOTS), prose)

    def test_shots_attention_names_the_directive(self):
        state = draft(1)
        item = assemble_chunk(state, 0, body(state), {})
        multi = official("[Shot 1] Duration: 10 seconds. A room. [Shot 2] At 00:05.000, a window.")
        with self.assertRaises(ModelError) as error:
            plain_chunk_prompt(multi, "T2VA", 10, directives=self.SHOTS)
        warning = attention_message(error.exception, item)
        self.assertIn("single continuous shot", warning.lower())
        self.assertIn("[Shot 1]", warning)


class DurationFlowTests(unittest.IsolatedAsyncioTestCase):
    def harness(self):
        helper = fixtures.SequenceBatchTests()
        services, calls, unloads, _ = helper.services()
        return helper, services, calls, unloads

    async def execute(self, state, services, worker_handler=None):
        original = services._run_thread_worker
        if worker_handler is not None:
            async def worker(function, *args, **kwargs):
                result, cancel = await original(function, *args, **kwargs)
                if len(args) > 1 and isinstance(args[1], dict) and args[1].get("sequence_stage") != "plan":
                    result["prompt"] = worker_handler(args[1])
                return result, cancel
            services._run_thread_worker = worker
        events = []
        async def emit(event):
            events.append(event)
        await run_sequence(body(state), services, emit)
        return events

    async def test_missing_duration_is_repaired_once_and_accepted_for_official_and_compact(self):
        for output_format in ("official", "compact"):
            with self.subTest(output_format=output_format):
                helper, services, calls, unloads = self.harness()
                missing = (official("[Shot 1] She walks toward the window.") if output_format == "official"
                           else compact("She walks toward the window."))
                repaired = (official("[Shot 1] Duration: 10 seconds. She walks toward the window.")
                            if output_format == "official" else compact("Duration: 10 seconds. She walks toward the window."))
                state = draft(1)
                state["outputFormat"] = output_format
                events = await self.execute(state, services, lambda item: repaired if item.get("sequence_stage") == "repair" else missing)
                chunks = [event for event in events if event["type"] == "chunk"]
                self.assertEqual(len(chunks), 1)
                self.assertEqual(chunks[0]["prompt"], repaired)
                self.assertEqual(chunks[0]["repair"], "applied")
                self.assertNotIn("attention", chunks[0])
                self.assertEqual(len(calls), 2)
                repair_content = calls[1][1]["messages"][-1]["content"]
                self.assertIn("duration statement", repair_content)
                self.assertIn('"Duration: 10 seconds."', repair_content)
                self.assertIn("original_prompt", repair_content)
                self.assertEqual(helper.plan_calls, [])
                self.assertEqual(unloads, ["batch"])
                self.assertEqual(helper.releases, ["lease"])

    async def test_repair_that_changes_scene_content_is_rejected_with_attention(self):
        helper, services, calls, unloads = self.harness()
        missing = official("[Shot 1] She walks toward the window.")
        changed = official("[Shot 1] Duration: 10 seconds. She runs toward the door.")
        state = draft(1)
        events = await self.execute(state, services, lambda item: changed if item.get("sequence_stage") == "repair" else missing)
        chunks = [event for event in events if event["type"] == "chunk"]
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0]["prompt"], changed)
        self.assertEqual(chunks[0]["repair"], "failed")
        self.assertIn("attention", chunks[0])
        self.assertIn("changed", chunks[0]["attention"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(unloads, ["batch"])
        self.assertEqual(helper.releases, ["lease"])

    async def test_missing_duration_with_still_missing_repair_falls_back_to_normal_attention(self):
        helper, services, calls, _ = self.harness()
        missing = official("[Shot 1] She walks toward the window.")
        still_missing = official("[Shot 1] She walks toward the window, slowly.")
        state = draft(1)
        events = await self.execute(state, services, lambda item: still_missing if item.get("sequence_stage") == "repair" else missing)
        chunks = [event for event in events if event["type"] == "chunk"]
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0]["prompt"], still_missing)
        self.assertEqual(chunks[0]["repair"], "failed")
        self.assertIn("duration statement", chunks[0]["attention"])
        self.assertIn("Duration: 10 seconds.", chunks[0]["attention"])
        self.assertIn("Regenerate / Refine", chunks[0]["attention"])
        self.assertEqual(len(calls), 2)
        self.assertFalse(any(event["type"] == "error" for event in events))
        self.assertEqual(helper.releases, ["lease"])

    async def test_misplaced_duration_is_moved_once_and_accepted(self):
        for output_format in ("official", "compact"):
            with self.subTest(output_format=output_format):
                helper, services, calls, unloads = self.harness()
                misplaced = (official("[Shot 1] She walks toward the window. Duration: 10 seconds.")
                             if output_format == "official"
                             else compact("She walks toward the window. Duration: 10 seconds."))
                repaired = (official("[Shot 1] Duration: 10 seconds. She walks toward the window.")
                            if output_format == "official"
                            else compact("Duration: 10 seconds. She walks toward the window."))
                state = draft(1)
                state["outputFormat"] = output_format
                events = await self.execute(
                    state, services,
                    lambda item: repaired if item.get("sequence_stage") == "repair" else misplaced)
                chunks = [event for event in events if event["type"] == "chunk"]
                self.assertEqual(len(chunks), 1)
                self.assertEqual(chunks[0]["prompt"], repaired)
                self.assertEqual(chunks[0]["repair"], "applied")
                self.assertNotIn("attention", chunks[0])
                self.assertEqual(len(calls), 2)
                self.assertEqual(unloads, ["batch"])

    async def test_refined_output_requires_duration_and_old_stored_prompt_stays_untouched(self):
        helper, services, calls, _ = self.harness()
        old = official("[Shot 1] Old accepted prompt with no duration sentence.")
        state = draft(1)
        state["chunks"][0]["prompt"] = old
        request = body(state, unload_after=False)
        request.update(action="refine", chunk_id="c0", instruction="Slow down")
        missing = official("[Shot 1] She walks more slowly.")
        repaired = official("[Shot 1] Duration: 10 seconds. She walks more slowly.")
        original = services._run_thread_worker
        async def worker(function, *args, **kwargs):
            result, cancel = await original(function, *args, **kwargs)
            if len(args) > 1 and isinstance(args[1], dict) and args[1].get("sequence_stage") != "plan":
                result["prompt"] = repaired if args[1].get("sequence_stage") == "repair" else missing
            return result, cancel
        services._run_thread_worker = worker
        events = []
        async def emit(event):
            events.append(event)
        await run_sequence(request, services, emit)
        chunks = [event for event in events if event["type"] == "chunk"]
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0]["chunk_id"], "c0")
        self.assertEqual(chunks[0]["prompt"], repaired)
        self.assertEqual(chunks[0]["repair"], "applied")
        self.assertNotIn("attention", chunks[0])
        self.assertEqual(state["chunks"][0]["prompt"], old)
        self.assertEqual(len(calls), 2)
        first = calls[0][1]["messages"][-1]["content"]
        for term in [old, "Slow down", "Required duration statement", "Duration: 10 seconds."]:
            self.assertIn(term, first)
        self.assertEqual(helper.plan_calls, [])

    async def test_old_stored_neighbor_context_is_not_migrated_during_generation(self):
        helper, services, calls, _ = self.harness()
        old = official("[Shot 1] Old accepted prompt with no duration sentence.")
        state = draft(2)
        state["chunks"][0]["prompt"] = old
        events = await self.execute(state, services)
        chunks = [event for event in events if event["type"] == "chunk"]
        self.assertEqual([event["chunk_id"] for event in chunks], ["c1"])
        self.assertNotIn("attention", chunks[0])
        self.assertIn("Duration: 10 seconds.", chunks[0]["prompt"])
        self.assertIn(old, calls[0][1]["messages"][-1]["content"])
        self.assertEqual(state["chunks"][0]["prompt"], old)


if __name__ == "__main__":
    unittest.main()
