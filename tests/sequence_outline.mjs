import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_AUTOMATION, DEFAULT_OUTLINE_INSTRUCTIONS, OUTLINE_MAX_TOTAL_SECONDS, newChunk, newSequence, normalizeSequence, sequenceInputs,
} from "../web/sequence_state.js";
import {
  applyOutlineReview, isKeepChunk, outlineTargetRange, planBlockReason, reviewFromOutline, reviewWarning,
} from "../web/sequence_outline.js";

function fixture() {
  const state = newSequence();
  state.chunks = [newChunk(6), newChunk(5), newChunk(4)];
  const [a, b, c] = state.chunks;
  a.id = "a"; b.id = "b"; c.id = "c";
  a.instruction = "Accepted direction";
  a.prompt = "An accepted complete prompt";
  b.instruction = "Move slowly";
  c.locked = true;
  return state;
}

function snapshot(value) { return JSON.parse(JSON.stringify(value)); }

test("P1 state defaults, normalizers and sequenceInputs", () => {
  const state = newSequence();
  assert.deepEqual(state.automation, DEFAULT_AUTOMATION);
  assert.equal(state.outlineInstructions, DEFAULT_OUTLINE_INSTRUCTIONS);
  assert.equal(state.chunks[0].locked, false);
  assert.equal(state.chunks[0].instructionSource, "manual");

  const legacy = newSequence();
  delete legacy.automation;
  delete legacy.outlineInstructions;
  for (const chunk of legacy.chunks) { delete chunk.locked; delete chunk.instructionSource; }
  const loaded = normalizeSequence(legacy);
  assert.deepEqual(loaded.automation, DEFAULT_AUTOMATION);
  assert.equal(loaded.outlineInstructions, DEFAULT_OUTLINE_INSTRUCTIONS);
  assert.equal(loaded.chunks[0].locked, false);
  assert.equal(loaded.chunks[0].instructionSource, "manual");

  const custom = normalizeSequence({
    ...newSequence(),
    outlineInstructions: "Custom outline instructions",
    automation: { structure: "exact", count: 99, min: 9, max: 2, durations: "yes", directions: true },
    chunks: [{ ...newChunk(4), id: "x", locked: true, instructionSource: "outline" }],
  });
  assert.equal(custom.outlineInstructions, "Custom outline instructions");
  assert.deepEqual(custom.automation, { structure: "exact", count: DEFAULT_AUTOMATION.count, min: 2, max: 8, durations: false, directions: true, totalSeconds: null, autoApply: false });
  assert.equal(custom.chunks[0].locked, true);
  assert.equal(custom.chunks[0].instructionSource, "outline");

  const empty = normalizeSequence({ ...newSequence(), outlineInstructions: "" });
  assert.equal(empty.outlineInstructions, "");

  const inputs = sequenceInputs(fixture());
  assert.equal(inputs.outlineInstructions, DEFAULT_OUTLINE_INSTRUCTIONS);
  assert.deepEqual(inputs.automation, DEFAULT_AUTOMATION);
  assert.equal(inputs.chunks[0].instructionSource, "manual");
  assert.equal(inputs.chunks[0].locked, false);
  assert.equal(inputs.chunks[2].locked, true);
  const sourced = fixture();
  sourced.chunks[0].instructionSource = "outline";
  assert.equal(sequenceInputs(sourced).chunks[0].instructionSource, "outline");
});

test("KEEP follows non-empty prompt or manual lock, never whitespace", () => {
  assert.equal(isKeepChunk({ instruction: "x", prompt: "", locked: false }), false);
  assert.equal(isKeepChunk({ instruction: "x", prompt: "   \n", locked: false }), false);
  assert.equal(isKeepChunk({ instruction: "", prompt: "Accepted", locked: false }), true);
  assert.equal(isKeepChunk({ instruction: "", prompt: "", locked: true }), true);
  assert.equal(isKeepChunk(null), false);
});

test("Plan blocker reports all-off and excess KEEP counts", () => {
  const state = fixture();
  assert.match(planBlockReason(state), /Choose a scene structure/);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 1 };
  assert.match(planBlockReason(state), /2 kept scenes exceed the exact 1-scene storyboard/);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 1, max: 1 };
  assert.match(planBlockReason(state), /maximum of 1 scene/);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3 };
  assert.equal(planBlockReason(state), null);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 2, max: 3 };
  assert.equal(planBlockReason(state), null);
  state.automation = { ...DEFAULT_AUTOMATION, directions: true };
  assert.equal(planBlockReason(state), null);
  state.maxChunks = 2;
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3 };
  assert.match(planBlockReason(state), /up to 3 scenes, above the configured maximum of 2/);
  assert.equal(state.maxChunks, 2);
});

test("Apply refuses a storyboard above the configured scene maximum", () => {
  const state = fixture();
  state.maxChunks = 2;
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3 };
  const before = snapshot(state);
  assert.throws(() => applyOutlineReview(state, {
    automation: state.automation,
    scenes: [
      { keep: true, keepId: "a", duration: 6, instruction: "" },
      { keep: false, duration: 5, instruction: "" },
      { keep: true, keepId: "c", duration: 4, instruction: "" },
    ],
  }), /above the configured maximum of 2/);
  assert.equal(JSON.stringify(state), JSON.stringify(before));
});

test("reviewFromOutline resolves KEEP display and keeps operator edits ephemeral", () => {
  const state = fixture();
  state.automation = { ...DEFAULT_AUTOMATION, structure: "range", durations: true, directions: true };
  const before = snapshot(state);
  const review = reviewFromOutline(state, {
    automation: state.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 7, instruction: "A new action" }, { keep_id: "c" }],
    total_seconds: 17,
    required_seconds: 6,
  });
  assert.equal(JSON.stringify(state), JSON.stringify(before));
  assert.deepEqual(review.scenes[0], { keep: true, keepId: "a", duration: 6, instruction: "Accepted direction" });
  assert.deepEqual(review.scenes[1], {
    keep: false, duration: 7, instruction: "A new action", initialInstruction: "A new action", aiInstruction: true, durationEdited: false,
  });
  assert.deepEqual(review.scenes[2], { keep: true, keepId: "c", duration: 4, instruction: "" });
  assert.equal(review.totalSeconds, 17);
  assert.equal(review.requiredSeconds, 6);
  assert.equal(review.automation.directions, true);
  assert.deepEqual(review.durationRange, { min: 1, max: 15 });

  const aiOff = reviewFromOutline(state, {
    automation: { ...state.automation, directions: false },
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 3, instruction: "" }, { keep_id: "c" }],
    total_seconds: 13,
    required_seconds: null,
  });
  assert.equal(aiOff.scenes[1].aiInstruction, false);
  assert.equal(aiOff.requiredSeconds, null);
});

test("reviewFromOutline prefers the active duration range over the outline snapshot", () => {
  const state = fixture();
  state.durationRange = { min: 1, max: 10 };
  state.defaultDuration = 3;
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: true };
  const review = reviewFromOutline(state, {
    automation: state.automation,
    duration_range: { min: 1, max: 5 },
    scenes: [{ keep_id: "a" }, { duration: 7, instruction: "New action" }, { keep_id: "c" }],
    total_seconds: 17,
    required_seconds: null,
  });
  assert.deepEqual(review.durationRange, { min: 1, max: 10 });
  assert.equal(review.scenes[1].duration, 7);
  applyOutlineReview(state, review);
  assert.equal(state.chunks.length, 3);
  assert.equal(state.chunks[0].prompt, "An accepted complete prompt");
  assert.equal(state.chunks[1].duration, 7);
  assert.equal(state.chunks[1].instruction, "New action");
  assert.equal(state.chunks[2].locked, true);
});

test("reviewWarning lists dropped chunks and cleared start anchors", () => {
  const state = fixture();
  state.chunks[2].directives = [{ type: "start_anchor", target: "b" }, { type: "camera" }];
  const review = {
    scenes: [{ keep: true, keepId: "a" }, { keep: false, duration: 8, instruction: "new" }, { keep: true, keepId: "c" }],
  };
  const warning = reviewWarning(state, review);
  assert.deepEqual(warning.droppedIds, ["b"]);
  assert.deepEqual(warning.clearedAnchors, ["c"]);
  assert.match(warning.message, /drop 1 current chunk \(Chunk 2\)/);
  assert.match(warning.message, /1 start-anchor directive on kept chunk will be cleared/);

  const complete = reviewWarning(state, { scenes: state.chunks.map(chunk => ({ keep: true, keepId: chunk.id })) });
  assert.deepEqual(complete.droppedIds, []);
  assert.equal(complete.message, "");
});

test("Apply preserves KEEP chunks in place and creates empty new chunks", () => {
  const state = fixture();
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: true };
  state.chunks[2].directives = [{ type: "start_anchor", target: "b" }, { type: "camera" }];
  const [a, b, c] = state.chunks;
  const review = {
    automation: state.automation,
    scenes: [
      { keep: true, keepId: "a", duration: 6, instruction: "Accepted direction" },
      { keep: false, duration: 8, instruction: "AI direction", initialInstruction: "AI direction", aiInstruction: true },
      { keep: true, keepId: "c", duration: 4, instruction: "" },
    ],
  };
  const applied = applyOutlineReview(state, review);
  assert.deepEqual(applied, { count: 3, droppedIds: ["b"], clearedAnchors: ["c"] });
  assert.equal(state.chunks.length, 3);
  assert.equal(state.chunks[0], a);
  assert.equal(state.chunks[0].prompt, "An accepted complete prompt");
  assert.equal(state.chunks[0].instruction, "Accepted direction");
  assert.equal(state.chunks[2], c);
  assert.equal(state.chunks[2].locked, true);
  assert.deepEqual(state.chunks[2].directives, [{ type: "camera" }]);
  const fresh = state.chunks[1];
  assert.notEqual(fresh.id, b.id);
  assert.equal(fresh.prompt, "");
  assert.equal(fresh.duration, 8);
  assert.equal(fresh.instruction, "AI direction");
  assert.equal(fresh.instructionSource, "outline");
  assert.equal(fresh.locked, false);
  assert.deepEqual(fresh.directives, []);
  assert.deepEqual(fresh.additions, []);
  assert.deepEqual(fresh.exclusions, []);
  assert.deepEqual(fresh.undo, []);
  assert.deepEqual(fresh.redo, []);
  assert.ok(!state.chunks.includes(b));
});

test("Apply marks only unedited AI directions as outline provenance", () => {
  const state = fixture();
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: true };
  const review = (instruction, initialInstruction, aiInstruction = true) => ({
    automation: state.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 4, instruction, initialInstruction, aiInstruction },
      { keep: true, keepId: "c" },
    ],
  });
  applyOutlineReview(state, review("Operator text", "AI text"));
  assert.equal(state.chunks[1].instruction, "Operator text");
  assert.equal(state.chunks[1].instructionSource, "manual");

  const second = fixture();
  second.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: false };
  applyOutlineReview(second, {
    automation: second.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 4, instruction: "", initialInstruction: "", aiInstruction: false },
      { keep: true, keepId: "c" },
    ],
  });
  assert.equal(second.chunks[1].instructionSource, "manual");
});

test("Apply supports exact and range outlines and drops unlocked leftovers", () => {
  const state = fixture();
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3, durations: true, directions: true };
  const applied = applyOutlineReview(state, {
    automation: state.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 5, instruction: "", initialInstruction: "", aiInstruction: false },
      { keep: true, keepId: "c" },
    ],
  });
  assert.equal(applied.count, 3);
  assert.deepEqual(applied.droppedIds, ["b"]);
  assert.equal(state.chunks[0].prompt, "An accepted complete prompt");
  assert.equal(state.chunks[1].prompt, "");
  assert.equal(state.chunks[2].prompt, "");

  const ranged = fixture();
  ranged.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 2, max: 4, durations: true, directions: false };
  const ok = applyOutlineReview(ranged, {
    automation: ranged.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 4, instruction: "", initialInstruction: "", aiInstruction: false },
      { keep: true, keepId: "c" },
    ],
  });
  assert.equal(ok.count, 3);
});

test("Apply rejects stale, duplicated, unknown, misordered or invalid outlines without mutation", () => {
  const fresh = () => {
    const state = fixture();
    state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: true };
    state.chunks[2].directives = [{ type: "start_anchor", target: "b" }];
    return state;
  };
  const baseReview = (state) => ({
    automation: state.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 8, instruction: "New", initialInstruction: "New", aiInstruction: true },
      { keep: true, keepId: "c" },
    ],
  });
  const expectError = (state, review, pattern) => {
    const before = snapshot(state);
    assert.throws(() => applyOutlineReview(state, review), pattern);
    assert.equal(JSON.stringify(state), JSON.stringify(before));
  };
  let state = fresh();
  expectError(state, { ...baseReview(state), scenes: [{ keep: true, keepId: "a" }, { keep: true, keepId: "a" }, { keep: true, keepId: "c" }] }, /repeats a kept scene/);
  expectError(state, { ...baseReview(state), scenes: [{ keep: true, keepId: "missing" }, { keep: false, duration: 8, instruction: "New" }, { keep: true, keepId: "c" }] }, /no longer fixed/);
  expectError(state, { ...baseReview(state), scenes: [{ keep: true, keepId: "a" }, { keep: true, keepId: "b" }, { keep: true, keepId: "c" }] }, /no longer fixed/);
  expectError(state, { ...baseReview(state), scenes: [{ keep: true, keepId: "a" }, { keep: false, duration: 8, instruction: "New" }, { keep: false, duration: 8, instruction: "Other" }] }, /every kept scene/);
  expectError(state, { ...baseReview(state), scenes: [{ keep: true, keepId: "c" }, { keep: false, duration: 8, instruction: "New" }, { keep: true, keepId: "a" }] }, /order of kept scenes/);
  expectError(state, { ...baseReview(state), scenes: [{ keep: true, keepId: "a" }, { keep: true, keepId: "c" }, { keep: false, duration: 8, instruction: "New" }] }, /current scene order/);
  expectError(state, { ...baseReview(state), scenes: [{ keep: true, keepId: "a" }, { keep: false, duration: 99, instruction: "New" }, { keep: true, keepId: "c" }] }, /whole number from 1 to 15/);
  expectError(state, { ...baseReview(state), automation: { ...state.automation, directions: false } }, /settings changed/);

  const exact = fixture();
  exact.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 2, durations: true, directions: true };
  expectError(exact, {
    automation: exact.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 8, instruction: "New", initialInstruction: "New", aiInstruction: true },
      { keep: true, keepId: "c" },
    ],
  }, /exact count is 2/);
  expectError(exact, {
    automation: { ...exact.automation, structure: "range", min: 2, max: 3 },
    scenes: [
      { keep: true, keepId: "a" },
      { keep: true, keepId: "c" },
    ],
  }, /settings changed/);
  exact.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 2, max: 2, durations: true, directions: true };
  expectError(exact, {
    automation: exact.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 8, instruction: "New", initialInstruction: "New", aiInstruction: true },
      { keep: true, keepId: "c" },
    ],
  }, /outside the 2–2 range/);
});

test("Apply refuses review edits that shorten the outline below a required absolute time", () => {
  const state = fixture();
  state.brief = "Around 20 seconds she leaves.";
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: true };
  const before = snapshot(state);
  const review = reviewFromOutline(state, {
    automation: state.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 12, instruction: "A new action" }, { keep_id: "c" }],
    total_seconds: 22,
    required_seconds: 20,
  });
  review.scenes[1].duration = 5;
  assert.throws(() => applyOutlineReview(state, review), /totals 15 seconds.*20 seconds.*Nothing was applied/i);
  assert.equal(JSON.stringify(state), JSON.stringify(before));

  const shortenedKeep = fixture();
  shortenedKeep.brief = "Around 20 seconds she leaves.";
  shortenedKeep.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: true };
  const keepReview = reviewFromOutline(shortenedKeep, {
    automation: shortenedKeep.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 12, instruction: "A new action" }, { keep_id: "c" }],
    total_seconds: 22,
    required_seconds: 20,
  });
  shortenedKeep.chunks[0].duration = 2;
  const shortenedBefore = snapshot(shortenedKeep);
  assert.throws(() => applyOutlineReview(shortenedKeep, keepReview), /20 seconds/);
  assert.equal(JSON.stringify(shortenedKeep), JSON.stringify(shortenedBefore));

  const changedBrief = fixture();
  changedBrief.brief = "Around 20 seconds she leaves.";
  changedBrief.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, directions: true };
  const briefReview = reviewFromOutline(changedBrief, {
    automation: changedBrief.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 12, instruction: "A new action" }, { keep_id: "c" }],
    total_seconds: 22,
    required_seconds: 20,
  });
  changedBrief.brief = "Around 30 seconds she leaves.";
  const briefBefore = snapshot(changedBrief);
  assert.throws(() => applyOutlineReview(changedBrief, briefReview), /Creative Brief changed/);
  assert.equal(JSON.stringify(changedBrief), JSON.stringify(briefBefore));
});

test("Apply resolves untoggled Keep-slot durations from current chunks unless edited in review", () => {
  const state = fixture();
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: false, directions: true };
  state.chunks[1].duration = 5;
  const review = reviewFromOutline(state, {
    automation: state.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 5, instruction: "AI direction" }, { keep_id: "c" }],
    total_seconds: 15,
    required_seconds: null,
  });
  assert.equal(review.scenes[1].durationEdited, false);
  state.chunks[1].duration = 6;
  const applied = applyOutlineReview(state, review);
  assert.equal(applied.count, 3);
  assert.equal(state.chunks[1].duration, 6);
  assert.equal(state.chunks[1].instruction, "AI direction");
  assert.equal(state.chunks[1].instructionSource, "outline");
  assert.equal(state.chunks[0].prompt, "An accepted complete prompt");

  const override = fixture();
  override.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: false, directions: true };
  override.chunks[1].duration = 6;
  const overrideReview = reviewFromOutline(override, {
    automation: override.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 5, instruction: "AI direction" }, { keep_id: "c" }],
    total_seconds: 15,
    required_seconds: null,
  });
  overrideReview.scenes[1].duration = 7;
  overrideReview.scenes[1].durationEdited = true;
  applyOutlineReview(override, overrideReview);
  assert.equal(override.chunks[1].duration, 7);
  assert.equal(override.chunks[1].instructionSource, "outline");

  const timed = fixture();
  timed.brief = "Around 16 seconds she leaves.";
  timed.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: false, directions: true };
  timed.chunks[1].duration = 5;
  const timedReview = reviewFromOutline(timed, {
    automation: timed.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 5, instruction: "AI direction" }, { keep_id: "c" }],
    total_seconds: 15,
    required_seconds: 16,
  });
  const timedBefore = snapshot(timed);
  assert.throws(() => applyOutlineReview(timed, timedReview), /totals 15 seconds.*16 seconds/);
  assert.equal(JSON.stringify(timed), JSON.stringify(timedBefore));
  timed.chunks[1].duration = 6;
  applyOutlineReview(timed, timedReview);
  assert.equal(timed.chunks[1].duration, 6);
});

test("Apply clears boundary frame anchors shadowed by global First/Last and reports it", () => {
  const state = fixture();
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: false, directions: false };
  state.first = "global-first";
  state.last = "global-last";
  state.chunks[0].directives = [
    { type: "frame_anchor", role: "first", asset: "scene-first" },
    { type: "start_anchor", target: "b" },
  ];
  state.chunks[2].directives = [
    { type: "frame_anchor", role: "last", asset: "scene-last" },
    { type: "camera" },
  ];
  state.planPreview = [{ chunkId: "a", progression: "walk", ending: "stop" }];
  const review = {
    automation: state.automation,
    scenes: [
      { keep: true, keepId: "a", duration: 6, instruction: "Accepted direction" },
      { keep: false, duration: 5, instruction: "" },
      { keep: true, keepId: "c", duration: 4, instruction: "" },
    ],
  };
  const warning = reviewWarning(state, review);
  assert.deepEqual(warning.clearedFrames, [
    { chunkId: "a", role: "first" },
    { chunkId: "c", role: "last" },
  ]);
  assert.match(warning.message, /2 scene frame anchors will be cleared/);
  const applied = applyOutlineReview(state, review);
  assert.deepEqual(applied, {
    count: 3,
    droppedIds: ["b"],
    clearedAnchors: ["a"],
    clearedFrames: [
      { chunkId: "a", role: "first" },
      { chunkId: "c", role: "last" },
    ],
  });
  assert.deepEqual(state.chunks[0].directives, []);
  assert.deepEqual(state.chunks[2].directives, [{ type: "camera" }]);
  assert.equal(state.planPreview, null);
  assert.equal(state.chunks[1].instructionLocked, false);

  const manual = fixture();
  manual.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: false, directions: true };
  applyOutlineReview(manual, {
    automation: manual.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 5, instruction: "Manual operator direction" },
      { keep: true, keepId: "c" },
    ],
  });
  assert.equal(manual.chunks[1].instructionSource, "manual");
  assert.equal(manual.chunks[1].instructionLocked, true);
});

test("P3 automation defaults and tolerant normalization of target and auto-run", () => {
  assert.equal(OUTLINE_MAX_TOTAL_SECONDS, 1500);
  assert.deepEqual(DEFAULT_AUTOMATION, {
    structure: "keep", count: 4, min: 2, max: 8, durations: false, directions: false, totalSeconds: null, autoApply: false,
  });
  assert.deepEqual(newSequence().automation, DEFAULT_AUTOMATION);
  assert.deepEqual(
    normalizeSequence({ ...newSequence(), automation: { totalSeconds: 30, autoApply: true } }).automation,
    { ...DEFAULT_AUTOMATION, totalSeconds: 30, autoApply: true },
  );
  for (const bad of [0, 1501, 1.5, "10", true, -5, null, undefined, Number.NaN]) {
    assert.equal(normalizeSequence({ ...newSequence(), automation: { ...DEFAULT_AUTOMATION, totalSeconds: bad } }).automation.totalSeconds, null, `totalSeconds ${JSON.stringify(bad)}`);
  }
  for (const bad of ["true", 1, 0, null, undefined]) {
    assert.equal(normalizeSequence({ ...newSequence(), automation: { ...DEFAULT_AUTOMATION, autoApply: bad } }).automation.autoApply, false, `autoApply ${JSON.stringify(bad)}`);
  }
  const inputs = sequenceInputs(fixture());
  assert.deepEqual(inputs.automation, DEFAULT_AUTOMATION);
  assert.equal(inputs.automation.totalSeconds, null);
  assert.equal(inputs.automation.autoApply, false);
});

test("outlineTargetRange computes reachable totals for keep, exact and range structures", () => {
  const state = fixture();
  state.durationRange = { min: 1, max: 15 };
  assert.equal(outlineTargetRange(state, DEFAULT_AUTOMATION), null);
  const base = { ...DEFAULT_AUTOMATION, durations: true, totalSeconds: 30 };
  assert.deepEqual(outlineTargetRange(state, base), { target: 30, min: 11, max: 25, segments: [{ min: 11, max: 25 }], reachable: false });
  assert.deepEqual(outlineTargetRange(state, { ...base, structure: "exact", count: 4 }), { target: 30, min: 12, max: 40, segments: [{ min: 12, max: 40 }], reachable: true });
  assert.deepEqual(outlineTargetRange(state, { ...base, structure: "range", min: 3, max: 5 }), { target: 30, min: 11, max: 55, segments: [{ min: 11, max: 55 }], reachable: true });
  state.durationRange = { min: 2, max: 8 };
  assert.deepEqual(outlineTargetRange(state, base), { target: 30, min: 12, max: 18, segments: [{ min: 12, max: 18 }], reachable: false });

  const allKept = fixture();
  allKept.chunks[1].prompt = "Accepted middle prompt";
  assert.deepEqual(outlineTargetRange(allKept, { ...base, totalSeconds: 15 }), { target: 15, min: 15, max: 15, segments: [{ min: 15, max: 15 }], reachable: true });
});

test("outlineTargetRange and planBlockReason reject gaps between feasible totals", () => {
  const state = newSequence();
  state.chunks = [newChunk(10), newChunk(10)];
  state.durationRange = { min: 10, max: 10 };
  state.defaultDuration = 10;
  state.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 2, max: 3, durations: true, totalSeconds: 25 };
  assert.deepEqual(outlineTargetRange(state, state.automation), {
    target: 25, min: 20, max: 30, segments: [{ min: 20, max: 20 }, { min: 30, max: 30 }], reachable: false,
  });
  assert.match(planBlockReason(state), /not reachable: .*can total 20 or 30 seconds/);
  for (const target of [20, 30]) {
    state.automation = { ...state.automation, totalSeconds: target };
    assert.equal(outlineTargetRange(state, state.automation).reachable, true);
    assert.equal(planBlockReason(state), null);
  }

  const kept = newSequence();
  kept.chunks = [newChunk(5), newChunk(5)];
  kept.chunks[0].prompt = "Fixed opening";
  kept.chunks[1].locked = true;
  kept.durationRange = { min: 5, max: 10 };
  kept.defaultDuration = 5;
  kept.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 2, max: 3, durations: true, totalSeconds: 12 };
  assert.deepEqual(outlineTargetRange(kept, kept.automation), {
    target: 12, min: 10, max: 20, segments: [{ min: 10, max: 10 }, { min: 15, max: 20 }], reachable: false,
  });
  assert.match(planBlockReason(kept), /can total 10 or 15–20 seconds/);
  for (const target of [10, 15, 20]) {
    kept.automation = { ...kept.automation, totalSeconds: target };
    assert.equal(outlineTargetRange(kept, kept.automation).reachable, true);
    assert.equal(planBlockReason(kept), null);
  }

  const multi = newSequence();
  multi.chunks = [newChunk(10)];
  multi.durationRange = { min: 8, max: 10 };
  multi.defaultDuration = 10;
  multi.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 1, max: 3, durations: true, totalSeconds: 12 };
  assert.deepEqual(outlineTargetRange(multi, multi.automation), {
    target: 12, min: 8, max: 30,
    segments: [{ min: 8, max: 10 }, { min: 16, max: 20 }, { min: 24, max: 30 }], reachable: false,
  });
  assert.match(planBlockReason(multi), /can total 8–10, 16–20 or 24–30 seconds/);
});

test("planBlockReason requires AI durations and checks total target reachability", () => {
  const state = fixture();
  state.durationRange = { min: 1, max: 15 };
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3, durations: false, totalSeconds: 20 };
  assert.equal(planBlockReason(state), "Turn on AI durations to use a total duration target.");
  state.automation = { ...DEFAULT_AUTOMATION, durations: false, totalSeconds: 20 };
  assert.equal(planBlockReason(state), "Turn on AI durations to use a total duration target.");

  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3, durations: true, totalSeconds: 10 };
  assert.match(planBlockReason(state), /total duration target of 10 seconds is not reachable: .*can total 11–25 seconds/);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3, durations: true, totalSeconds: 30 };
  assert.match(planBlockReason(state), /target of 30 seconds is not reachable: .*can total 11–25 seconds/);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "exact", count: 3, durations: true, totalSeconds: 20 };
  assert.equal(planBlockReason(state), null);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, totalSeconds: 11 };
  assert.equal(planBlockReason(state), null);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, totalSeconds: 25 };
  assert.equal(planBlockReason(state), null);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, totalSeconds: 26 };
  assert.match(planBlockReason(state), /target of 26 seconds is not reachable: .*can total 11–25 seconds/);
  state.automation = { ...DEFAULT_AUTOMATION, structure: "range", min: 2, max: 4, durations: true, totalSeconds: 100 };
  assert.match(planBlockReason(state), /target of 100 seconds is not reachable: .*can total 10–40 seconds/);
});

test("Apply enforces the total duration target without mutating state on mismatch", () => {
  const state = fixture();
  state.durationRange = { min: 1, max: 15 };
  state.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, totalSeconds: 15 };
  const review = reviewFromOutline(state, {
    automation: state.automation,
    duration_range: { min: 1, max: 15 },
    scenes: [{ keep_id: "a" }, { duration: 5, instruction: "New action" }, { keep_id: "c" }],
    total_seconds: 15,
    required_seconds: null,
  });
  const wrong = { ...review, scenes: review.scenes.map(scene => ({ ...scene })) };
  wrong.scenes[1].duration = 6;
  const before = snapshot(state);
  assert.throws(() => applyOutlineReview(state, wrong), /totals 16 seconds, but the total duration target is 15 seconds/);
  assert.equal(JSON.stringify(state), JSON.stringify(before));
  assert.equal(applyOutlineReview(state, review).count, 3);
  assert.equal(state.chunks[1].duration, 5);

  const staleTarget = fixture();
  staleTarget.automation = { ...DEFAULT_AUTOMATION, structure: "keep", durations: true, totalSeconds: 16 };
  const staleBefore = snapshot(staleTarget);
  assert.throws(() => applyOutlineReview(staleTarget, {
    automation: staleTarget.automation,
    scenes: [
      { keep: true, keepId: "a" },
      { keep: false, duration: 5, instruction: "New action" },
      { keep: true, keepId: "c" },
    ],
  }), /totals 15 seconds, but the total duration target is 16 seconds/);
  assert.equal(JSON.stringify(staleTarget), JSON.stringify(staleBefore));
});
