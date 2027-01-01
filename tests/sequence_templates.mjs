import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPACT_SEQUENCE_INSTRUCTIONS, DEFAULT_AUTOMATION, DEFAULT_SEQUENCE_INSTRUCTIONS, newSequence,
} from "../web/sequence_state.js";
import {
  BUILTIN_TEMPLATES, TEMPLATE_LIMIT, TEMPLATE_NAME_MAX, TEMPLATE_TEXT_MAX,
  applyTemplate, normalizeTemplate, normalizeTemplates, templateChanges, templateFromState,
} from "../web/sequence_templates.js";

function custom(overrides = {}) {
  return {
    id: "custom-one", name: "Lantern story", brief: "A lantern crosses a dark square.",
    instructions: "Keep the lantern in every scene.", structure: "range", count: 5, min: 3, max: 7,
    ...overrides,
  };
}

test("Built-in templates are frozen, valid and carry scene-count defaults", () => {
  assert.equal(BUILTIN_TEMPLATES.length, 3);
  assert.ok(Object.isFrozen(BUILTIN_TEMPLATES));
  for (const template of BUILTIN_TEMPLATES) {
    assert.ok(Object.isFrozen(template));
    assert.match(template.id, /^builtin-/);
    assert.deepEqual(normalizeTemplate(template), template);
    assert.equal(template.instructions, DEFAULT_SEQUENCE_INSTRUCTIONS);
  }
  assert.deepEqual(BUILTIN_TEMPLATES.map(t => [t.name, t.structure, t.count, t.min, t.max]), [
    ["Character vignette", "exact", 3, 2, 6],
    ["Product showcase", "exact", 4, 2, 8],
    ["Ambient journey", "range", 4, 3, 6],
  ]);
});

test("normalizeTemplate validates every field and normalizeTemplates filters, dedupes and caps", () => {
  assert.deepEqual(normalizeTemplate(custom()), custom());
  assert.deepEqual(normalizeTemplate(custom({ name: "  Spaced  " })).name, "Spaced");
  for (const bad of [
    null, [], "x", 5, custom({ id: "" }), custom({ id: 5 }), custom({ name: "" }), custom({ name: "   " }),
    custom({ name: "x".repeat(TEMPLATE_NAME_MAX + 1) }), custom({ brief: "" }), custom({ brief: "  " }),
    custom({ brief: "x".repeat(TEMPLATE_TEXT_MAX + 1) }), custom({ instructions: 5 }),
    custom({ instructions: "x".repeat(TEMPLATE_TEXT_MAX + 1) }), custom({ structure: "auto" }),
    custom({ count: 0 }), custom({ count: 13 }), custom({ count: 2.5 }), custom({ count: "4" }),
    custom({ min: 0 }), custom({ max: 13 }), custom({ min: 9, max: 8 }),
  ]) {
    assert.equal(normalizeTemplate(bad), null, JSON.stringify(bad)?.slice(0, 80));
  }
  assert.deepEqual(normalizeTemplates(null), []);
  assert.deepEqual(normalizeTemplates("x"), []);
  assert.deepEqual(normalizeTemplates([custom(), custom({ name: "Duplicate id" }), null, custom({ id: "custom-two" })])
    .map(t => t.id), ["custom-one", "custom-two"]);
  const many = Array.from({ length: TEMPLATE_LIMIT + 5 }, (_, index) => custom({ id: `t-${index}`, name: `Template ${index}` }));
  assert.equal(normalizeTemplates(many).length, TEMPLATE_LIMIT);
});

test("templateFromState captures name, brief, instructions and scene-count defaults", () => {
  const state = newSequence();
  state.brief = "A lantern crosses a dark square.";
  state.instructions = "Keep the lantern visible.";
  state.automation = { ...DEFAULT_AUTOMATION, structure: "range", count: 5, min: 3, max: 7, durations: true, totalSeconds: 30, autoApply: true };
  const template = templateFromState(state, "  Lantern story  ", "custom-one");
  assert.deepEqual(template, {
    id: "custom-one", name: "Lantern story", brief: "A lantern crosses a dark square.",
    instructions: "Keep the lantern visible.", structure: "range", count: 5, min: 3, max: 7,
  });
  assert.throws(() => templateFromState(state, "   ", "custom-one"), /Enter a template name/);
  assert.throws(() => templateFromState(state, "x".repeat(TEMPLATE_NAME_MAX + 1), "custom-one"), /Template name must be 80 characters or fewer/);
  const blank = { ...state, brief: "  \n " };
  assert.throws(() => templateFromState(blank, "Name", "custom-one"), /Write a Creative Brief/);
  assert.throws(() => templateFromState({ ...state, brief: "x".repeat(TEMPLATE_TEXT_MAX + 1) }, "Name", "custom-one"), /Creative Brief must be 32000 characters or fewer/);
  assert.throws(() => templateFromState({ ...state, instructions: "x".repeat(TEMPLATE_TEXT_MAX + 1) }, "Name", "custom-one"), /Sequence Instructions must be 32000 characters or fewer/);
  assert.throws(() => templateFromState(state, "Name", ""), /Invalid template/);
});

test("templateChanges reports brief, instructions and scene-count differences", () => {
  const state = newSequence();
  state.brief = "Old brief";
  state.instructions = DEFAULT_SEQUENCE_INSTRUCTIONS;
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3, min: 2, max: 6 };
  const builtin = BUILTIN_TEMPLATES[0];
  assert.deepEqual(templateChanges(state, builtin), { brief: true, instructions: false, sceneCounts: false });
  state.automation = { ...DEFAULT_AUTOMATION };
  assert.deepEqual(templateChanges(state, builtin), { brief: true, instructions: false, sceneCounts: true });
  const prompt = custom({ instructions: "Custom prompt instructions" });
  assert.deepEqual(templateChanges(state, prompt), { brief: true, instructions: true, sceneCounts: true });
  state.brief = prompt.brief;
  state.instructions = prompt.instructions;
  state.automation = { ...state.automation, structure: "range", count: 5, min: 3, max: 7 };
  assert.deepEqual(templateChanges(state, prompt), { brief: false, instructions: false, sceneCounts: false });
  assert.throws(() => templateChanges(state, { ...prompt, brief: "" }), /Invalid template/);
});

test("applyTemplate sets brief, instructions and scene counts while preserving automation options", () => {
  const state = newSequence();
  state.brief = "Old brief";
  state.automation = { ...DEFAULT_AUTOMATION, durations: true, directions: true, totalSeconds: 30, autoApply: true };
  applyTemplate(state, BUILTIN_TEMPLATES[0]);
  assert.equal(state.brief, BUILTIN_TEMPLATES[0].brief);
  assert.equal(state.instructions, DEFAULT_SEQUENCE_INSTRUCTIONS);
  assert.deepEqual(state.automation, {
    structure: "exact", count: 3, min: 2, max: 6, durations: true, directions: true, totalSeconds: 30, autoApply: true,
  });

  const prompt = custom({ instructions: "Custom prompt instructions" });
  applyTemplate(state, prompt);
  assert.equal(state.instructions, "Custom prompt instructions");
  assert.deepEqual(state.automation, {
    structure: "range", count: 5, min: 3, max: 7, durations: true, directions: true, totalSeconds: 30, autoApply: true,
  });

  const emptyInstructions = custom({ instructions: "", brief: "New brief" });
  applyTemplate(state, emptyInstructions);
  assert.equal(state.instructions, "Custom prompt instructions");
  assert.equal(state.brief, "New brief");

  const compact = newSequence();
  compact.outputFormat = "compact";
  compact.instructions = DEFAULT_SEQUENCE_INSTRUCTIONS;
  assert.equal(templateChanges(compact, BUILTIN_TEMPLATES[0]).instructions, true);
  applyTemplate(compact, BUILTIN_TEMPLATES[0]);
  assert.equal(compact.instructions, COMPACT_SEQUENCE_INSTRUCTIONS);
  assert.equal(templateChanges(compact, BUILTIN_TEMPLATES[0]).instructions, false);

  const keep = newSequence();
  applyTemplate(keep, custom({ structure: "keep", count: 2, min: 1, max: 4 }));
  assert.equal(keep.automation.structure, "keep");
  assert.equal(keep.automation.count, 2);

  const before = JSON.stringify(state);
  assert.throws(() => applyTemplate(state, { ...prompt, name: "" }), /Invalid template/);
  assert.equal(JSON.stringify(state), before);
});
