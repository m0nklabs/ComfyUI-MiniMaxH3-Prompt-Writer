import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MAX_CHUNKS, MAX_SEQUENCE_CHUNKS, addChunk, addDirective, deleteChunk, effectiveMedia, loadSequence,
  newSequence, normalizeMaxChunks, normalizeSequence, reconcileMedia, removeDirective, replacePrompt, revisePrompt,
  sequenceInputs, validateChunkDirectives, canAddChunk, maxChunksFor,
} from "../web/sequence_state.js";
import {
  clampDurations, duplicateChunk, moveChunk, scaleDurationsToTotal, setAllDurations,
} from "../web/sequence_timeline.js";

const assets = [
  { id: "a", type: "image", filename: "a.png", mode: "Reference", reference: "First frame", version_key: "va" },
  { id: "b", type: "image", filename: "b.png", mode: "Reference", reference: "Last frame", version_key: "vb" },
  { id: "g", type: "image", filename: "g.png", mode: "Reference", reference: "First frame", version_key: "vg" },
  { id: "h", type: "image", filename: "h.png", mode: "Reference", reference: "Last frame", version_key: "vh" },
  { id: "v", type: "video", filename: "v.mp4", mode: "Reference", reference: "<Video 1>", version_key: "vv" },
];

function chunks(...durations) {
  const state = newSequence();
  state.chunks = durations.map(seconds => {
    const chunk = structuredClone(state.chunks[0]);
    chunk.id = crypto.randomUUID();
    chunk.duration = seconds;
    return chunk;
  });
  return state;
}

test("scene limit defaults, normalization and guard", () => {
  const state = newSequence();
  assert.equal(state.maxChunks, DEFAULT_MAX_CHUNKS);
  assert.equal(DEFAULT_MAX_CHUNKS, 24);
  assert.equal(MAX_SEQUENCE_CHUNKS, 100);
  assert.equal(normalizeMaxChunks(12), 12);
  for (const bad of [0, -1, 101, 1.5, "24", null, undefined, NaN]) assert.equal(normalizeMaxChunks(bad), 24);
  state.maxChunks = 2;
  assert.equal(canAddChunk(state), true);
  addChunk(state);
  assert.equal(canAddChunk(state), false);
  const before = structuredClone(state);
  assert.throws(() => addChunk(state), /Scene limit of 2 reached/);
  assert.throws(() => duplicateChunk(state, state.chunks[0].id), /Scene limit of 2 reached/);
  assert.deepEqual(state, before);
  state.maxChunks = 3;
  assert.equal(canAddChunk(state), true);
  addChunk(state);
  assert.equal(state.chunks.length, 3);
  const loaded = loadSequence({ getItem: () => JSON.stringify({ ...state, maxChunks: 1 }) });
  assert.equal(loaded.chunks.length, 3);
  assert.equal(loaded.maxChunks, 3);
  assert.equal(maxChunksFor({ ...state, maxChunks: undefined }), 24);
  const normalized = normalizeSequence({ ...state, maxChunks: 101 });
  assert.equal(normalized.maxChunks, 24);
  const hard = normalizeSequence({ ...newSequence(), maxChunks: 100 });
  assert.equal(hard.maxChunks, 100);
});

test("frame anchors validate roles, assets and duplicate roles", () => {
  const chunk = newSequence().chunks[0];
  assert.deepEqual(addDirective(chunk, { type: "frame_anchor", role: "last", asset: "b" }), [{ type: "frame_anchor", role: "last", asset: "b" }]);
  assert.deepEqual(addDirective(chunk, { type: "frame_anchor", role: "first", asset: "a" }), [
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "frame_anchor", role: "last", asset: "b" },
  ]);
  assert.deepEqual(validateChunkDirectives([
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "frame_anchor", role: "last", asset: "b" },
    { type: "camera" },
  ]), [
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "frame_anchor", role: "last", asset: "b" },
    { type: "camera" },
  ]);
  for (const bad of [
    { type: "frame_anchor" },
    { type: "frame_anchor", role: "middle", asset: "a" },
    { type: "frame_anchor", role: "first", asset: "" },
    { type: "frame_anchor", role: "first", asset: "a", extra: true },
  ]) assert.throws(() => validateChunkDirectives([bad]), /frame_anchor|role|asset/i);
  assert.throws(() => validateChunkDirectives([
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "frame_anchor", role: "first", asset: "b" },
  ]), /Duplicate frame_anchor.*first/);
  addDirective(chunk, { type: "frame_anchor", role: "first", asset: "c" });
  assert.equal(chunk.directives.find(item => item.role === "first").asset, "c");
  removeDirective(chunk, "frame_anchor", "last");
  assert.deepEqual(chunk.directives, [{ type: "frame_anchor", role: "first", asset: "c" }]);
  removeDirective(chunk, "frame_anchor");
  assert.deepEqual(chunk.directives, []);
});

test("effectiveMedia combines global and scene frame anchors without replacing global roles", () => {
  const state = chunks(5, 5, 5);
  state.first = "g";
  state.last = "h";
  state.chunks[1].directives = [
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "frame_anchor", role: "last", asset: "b" },
  ];
  assert.deepEqual(effectiveMedia(state, state.chunks[0].id, assets).map(item => [item.assetId, item.role, item.tag]), [
    ["g", "First frame", "<Picture 1>"],
  ]);
  assert.deepEqual(effectiveMedia(state, state.chunks[1].id, assets).map(item => [item.assetId, item.role, item.tag]), [
    ["a", "First frame", "<Picture 1>"],
    ["b", "Last frame", "<Picture 2>"],
  ]);
  assert.deepEqual(effectiveMedia(state, state.chunks[2].id, assets).map(item => [item.assetId, item.role, item.tag]), [
    ["h", "Last frame", "<Picture 1>"],
  ]);
  state.chunks[0].directives = [{ type: "frame_anchor", role: "first", asset: "a" }];
  assert.deepEqual(effectiveMedia(state, state.chunks[0].id, assets).map(item => item.assetId), ["g"]);
  state.first = null;
  assert.deepEqual(effectiveMedia(state, state.chunks[0].id, assets).map(item => item.assetId), ["a"]);
});

test("reconcileMedia drops missing, stale and non-image frame anchors", () => {
  const state = chunks(5, 5);
  state.chunks[0].directives = [
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "frame_anchor", role: "last", asset: "v" },
  ];
  assert.equal(reconcileMedia(state, assets), true);
  assert.deepEqual(state.chunks[0].directives, [{ type: "frame_anchor", role: "first", asset: "a" }]);
  assert.equal(reconcileMedia(state, assets), false);
  state.chunks[0].directives.push({ type: "frame_anchor", role: "last", asset: "missing" });
  assert.equal(reconcileMedia(state, assets), true);
  assert.deepEqual(state.chunks[0].directives, [{ type: "frame_anchor", role: "first", asset: "a" }]);
});

test("normalization clears frame anchors conflicting with global boundaries and remaps plan preview", () => {
  const state = chunks(5, 5, 5);
  state.first = "g";
  state.last = "h";
  state.chunks[0].directives = [
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "frame_anchor", role: "last", asset: "b" },
  ];
  state.chunks[1].directives = [{ type: "frame_anchor", role: "first", asset: "a" }];
  state.chunks[2].directives = [{ type: "frame_anchor", role: "last", asset: "b" }];
  state.planPreview = [
    { chunkId: state.chunks[0].id, progression: "walks", ending: "stops" },
    { chunkId: state.chunks[2].id, progression: "turns", ending: "smiles" },
    { chunkId: "missing", progression: "jump", ending: "land" },
  ];
  const normalized = normalizeSequence(state);
  assert.deepEqual(normalized.chunks.map(chunk => chunk.directives), [
    [{ type: "frame_anchor", role: "last", asset: "b" }],
    [{ type: "frame_anchor", role: "first", asset: "a" }],
    [],
  ]);
  assert.deepEqual(normalized.planPreview.map(step => step.chunkId), [state.chunks[0].id, state.chunks[2].id]);
  const empty = normalizeSequence({ ...state, planPreview: [] });
  assert.equal(empty.planPreview, null);
  const invalid = normalizeSequence({ ...state, planPreview: [{ chunkId: state.chunks[0].id, progression: "", ending: "x" }] });
  assert.equal(invalid.planPreview, null);
});

test("provenance source follows prompt replacement and undo/redo", () => {
  const chunk = newSequence().chunks[0];
  chunk.prompt = "manual first";
  chunk.promptLocked = true;
  replacePrompt(chunk, "AI one");
  assert.equal(chunk.promptSource, "ai");
  assert.equal(chunk.promptLocked, false);
  assert.deepEqual(chunk.undo, ["manual first"]);
  assert.deepEqual(chunk.undoSource, ["manual"]);
  replacePrompt(chunk, "AI two");
  assert.deepEqual(chunk.undo, ["manual first", "AI one"]);
  assert.deepEqual(chunk.undoSource, ["manual", "ai"]);
  chunk.prompt = "manual second";
  chunk.promptSource = "manual";
  revisePrompt(chunk, "undo");
  assert.equal(chunk.prompt, "AI one");
  assert.equal(chunk.promptSource, "ai");
  assert.equal(chunk.promptLocked, false);
  assert.deepEqual(chunk.redo, ["manual second"]);
  revisePrompt(chunk, "redo");
  assert.equal(chunk.prompt, "manual second");
  assert.equal(chunk.promptSource, "manual");
  assert.equal(chunk.promptLocked, true);
  replacePrompt(chunk, "AI three");
  assert.equal(chunk.promptLocked, false);
  assert.deepEqual(chunk.redo, []);
  assert.deepEqual(chunk.redoSource, []);
  const normalized = normalizeSequence({
    ...newSequence(),
    chunks: [{ ...chunk, prompt: "kept", undo: ["old"], undoSource: ["ai"], redo: ["new"], redoSource: ["ai"] }],
  });
  assert.equal(normalized.chunks[0].promptSource, "ai");
  assert.deepEqual(normalized.chunks[0].undoSource, ["ai"]);
  assert.deepEqual(normalized.chunks[0].redoSource, ["ai"]);
  const legacyChunk = structuredClone(newSequence().chunks[0]);
  legacyChunk.prompt = "legacy prompt";
  delete legacyChunk.promptSource;
  delete legacyChunk.promptLocked;
  delete legacyChunk.instructionLocked;
  delete legacyChunk.undoSource;
  delete legacyChunk.redoSource;
  const legacy = normalizeSequence({ ...newSequence(), chunks: [legacyChunk] });
  assert.equal(legacy.chunks[0].promptSource, "manual");
  assert.equal(legacy.chunks[0].promptLocked, false);
  assert.equal(legacy.chunks[0].instructionLocked, false);
  assert.deepEqual(legacy.chunks[0].undoSource, []);
  assert.deepEqual(legacy.chunks[0].redoSource, []);
});

test("sequenceInputs carries scene limit and lock provenance but excludes plan preview and history", () => {
  const state = chunks(5, 5);
  state.maxChunks = 9;
  state.planPreview = [{ chunkId: state.chunks[0].id, progression: "walks", ending: "stops" }];
  state.chunks[0].instruction = "Manual direction";
  state.chunks[0].instructionLocked = true;
  state.chunks[0].prompt = "Manual prompt";
  state.chunks[0].promptSource = "manual";
  state.chunks[0].promptLocked = true;
  state.chunks[1].prompt = "AI prompt";
  state.chunks[1].promptSource = "ai";
  state.chunks[1].undo = ["old"];
  state.chunks[1].undoSource = ["manual"];
  const inputs = sequenceInputs(state);
  assert.equal(inputs.maxChunks, 9);
  assert.equal(inputs.chunks[0].instructionLocked, true);
  assert.equal(inputs.chunks[0].promptLocked, true);
  assert.equal(inputs.chunks[0].promptSource, "manual");
  assert.equal(inputs.chunks[1].promptSource, "ai");
  assert.equal(inputs.chunks[1].promptLocked, false);
  const serialized = JSON.stringify(inputs);
  assert.doesNotMatch(serialized, /planPreview|walks|undo|redo/);
});

test("moveChunk swaps scenes, clears invalid start anchors and boundary frame conflicts", () => {
  const state = chunks(4, 5, 6);
  const [a, b, c] = state.chunks;
  a.prompt = "first prompt";
  b.instruction = "second direction";
  c.additions = ["a"];
  c.directives = [
    { type: "start_anchor", target: a.id },
    { type: "frame_anchor", role: "last", asset: "b" },
    { type: "camera" },
  ];
  b.directives = [{ type: "start_anchor", target: a.id }];
  state.planPreview = [c, b].map((chunk, index) => ({ chunkId: chunk.id, progression: `p${index}`, ending: `e${index}` }));
  const result = moveChunk(state, c.id, -2);
  assert.deepEqual(result, { moved: true, clearedAnchors: [c.id], clearedFrames: [] });
  assert.deepEqual(state.chunks.map(chunk => chunk.id), [c.id, a.id, b.id]);
  assert.deepEqual(c.directives, [{ type: "frame_anchor", role: "last", asset: "b" }, { type: "camera" }]);
  assert.equal(a.prompt, "first prompt");
  assert.equal(b.instruction, "second direction");
  assert.deepEqual(c.additions, ["a"]);
  assert.deepEqual(state.planPreview.map(step => step.chunkId), [c.id, b.id]);
  const stable = structuredClone(state);
  assert.deepEqual(moveChunk(state, a.id, -2), { moved: false, clearedAnchors: [], clearedFrames: [] });
  assert.deepEqual(moveChunk(state, "missing", 1), { moved: false, clearedAnchors: [], clearedFrames: [] });
  assert.deepEqual(state, stable);
  state.first = "g";
  c.directives.push({ type: "frame_anchor", role: "first", asset: "a" });
  const moved = moveChunk(state, a.id, 1);
  assert.deepEqual(moved, { moved: true, clearedAnchors: [b.id], clearedFrames: [{ chunkId: c.id, role: "first" }] });
  assert.deepEqual(c.directives, [{ type: "frame_anchor", role: "last", asset: "b" }, { type: "camera" }]);
  assert.deepEqual(b.directives, []);
  assert.deepEqual(state.chunks.map(chunk => chunk.id), [c.id, b.id, a.id]);
});

test("duplicateChunk copies scene content under a fresh id and resets history", () => {
  const state = chunks(5, 5, 5);
  const source = state.chunks[1];
  source.instruction = "walk";
  source.instructionSource = "outline";
  source.instructionLocked = true;
  source.prompt = "AI prompt";
  source.promptSource = "ai";
  source.promptLocked = true;
  source.locked = true;
  source.additions = ["a"];
  source.exclusions = ["v"];
  source.directives = [
    { type: "frame_anchor", role: "first", asset: "a" },
    { type: "start_anchor", target: state.chunks[0].id },
  ];
  source.undo = ["old"];
  source.undoSource = ["manual"];
  source.redo = ["new"];
  source.redoSource = ["ai"];
  source.attention = "fix";
  const result = duplicateChunk(state, source.id);
  assert.equal(state.chunks.length, 4);
  assert.equal(state.chunks[2].id, result.id);
  assert.equal(result.id, result.chunk.id);
  const copy = result.chunk;
  assert.notEqual(copy.id, source.id);
  assert.equal(copy.instruction, "walk");
  assert.equal(copy.instructionSource, "outline");
  assert.equal(copy.instructionLocked, true);
  assert.equal(copy.prompt, "AI prompt");
  assert.equal(copy.promptSource, "ai");
  assert.equal(copy.promptLocked, true);
  assert.equal(copy.locked, true);
  assert.deepEqual(copy.additions, ["a"]);
  assert.deepEqual(copy.exclusions, ["v"]);
  assert.deepEqual(copy.directives, source.directives);
  assert.notEqual(copy.directives, source.directives);
  assert.notEqual(copy.directives[0], source.directives[0]);
  assert.equal(copy.directives[1].target, state.chunks[0].id);
  assert.deepEqual(copy.undo, []);
  assert.deepEqual(copy.undoSource, []);
  assert.deepEqual(copy.redo, []);
  assert.deepEqual(copy.redoSource, []);
  assert.equal("attention" in copy, false);
  assert.equal(source.attention, "fix");
  copy.directives[0].asset = "b";
  assert.equal(source.directives[0].asset, "a");
  assert.throws(() => duplicateChunk(state, "missing"), /no longer exists/);
});

test("bulk duration controls set, clamp and scale within the active range", () => {
  const state = chunks(1, 20, 5);
  state.durationRange = { min: 2, max: 9 };
  assert.equal(setAllDurations(state, "12"), 9);
  assert.deepEqual(state.chunks.map(chunk => chunk.duration), [9, 9, 9]);
  assert.equal(setAllDurations(state, 0.4), 2);
  assert.deepEqual(state.chunks.map(chunk => chunk.duration), [2, 2, 2]);
  assert.equal(setAllDurations(state, 6), 6);
  for (const bad of ["", "nan", "Infinity", null, undefined, "x"]) assert.throws(() => setAllDurations(state, bad), /whole number/);
  state.chunks.forEach((chunk, index) => { chunk.duration = [1, 20, 5][index]; });
  assert.deepEqual(clampDurations(state), [2, 9, 5]);
  assert.deepEqual(state.chunks.map(chunk => chunk.duration), [2, 9, 5]);
  state.chunks.forEach(chunk => { chunk.duration = 5; });
  assert.deepEqual(scaleDurationsToTotal(state, 10), [4, 3, 3]);
  assert.deepEqual(state.chunks.map(chunk => chunk.duration), [4, 3, 3]);
  assert.deepEqual(scaleDurationsToTotal(state, 27), [9, 9, 9]);
  assert.deepEqual(scaleDurationsToTotal(state, 6), [2, 2, 2]);
  state.chunks.forEach(chunk => { chunk.duration = 9; });
  assert.deepEqual(scaleDurationsToTotal(state, 12), [4, 4, 4]);
  assert.equal(scaleDurationsToTotal(state, 12).reduce((left, right) => left + right, 0), 12);
  for (const bad of [5, 28, 9.5, "", null, "x", NaN]) assert.throws(() => scaleDurationsToTotal(state, bad), /Total duration|whole total/);
  const single = chunks(5);
  single.durationRange = { min: 2, max: 9 };
  assert.deepEqual(scaleDurationsToTotal(single, 7), [7]);
  assert.throws(() => scaleDurationsToTotal(chunks(), 5), /Add at least one scene/);
});

test("deleteChunk prunes plan preview and reports boundary frame conflicts", () => {
  const state = chunks(4, 5, 6);
  const [a, b, c] = state.chunks;
  b.directives = [{ type: "frame_anchor", role: "first", asset: "a" }];
  c.directives = [{ type: "frame_anchor", role: "last", asset: "b" }, { type: "camera" }];
  state.planPreview = [a, b, c].map(chunk => ({ chunkId: chunk.id, progression: "p", ending: "e" }));
  state.first = "g";
  state.last = "h";
  const result = deleteChunk(state, a.id);
  assert.deepEqual(result, {
    deleted: a.id,
    clearedAnchors: [],
    clearedFrames: [{ chunkId: b.id, role: "first" }, { chunkId: c.id, role: "last" }],
  });
  assert.deepEqual(state.chunks.map(chunk => chunk.id), [b.id, c.id]);
  assert.deepEqual(b.directives, []);
  assert.deepEqual(c.directives, [{ type: "camera" }]);
  assert.deepEqual(state.planPreview.map(step => step.chunkId), [b.id, c.id]);
  const plain = chunks(4, 5);
  plain.planPreview = [{ chunkId: plain.chunks[0].id, progression: "p", ending: "e" }];
  const deletedId = plain.chunks[0].id;
  assert.deepEqual(deleteChunk(plain, deletedId), { deleted: deletedId, clearedAnchors: [] });
  assert.equal(plain.planPreview, null);
});
