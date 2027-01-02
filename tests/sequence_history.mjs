import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { currentWork, mediaRefs, newBook, snapshot, fromSnapshot, matchingEntries, recordSequenceRun, clone, withoutPlanPreview, RECENT_LIMIT } from "../web/writer_book.js";
import { frameLabel, workContents } from "../web/book_ui.js";
import { newSequence, addChunk } from "../web/sequence_state.js";
import { createSequenceController } from "../web/sequence_controller.js";
import { createSequenceWorkspace } from "../web/sequence_workspace.js";
import { createBookHistory } from "../web/book_history.js";
import { draftFile, parseDraft } from "../web/draft_files.js";
import { sequenceHostBusy, settleSequenceRun } from "../web/sequence_host.js";
import { isTextOnlyDirectModel, isGenerationModeAvailable } from "../web/studio_state.js";

const mainSource = await readFile(new URL("../web/main.js", import.meta.url), "utf8");

const uid = () => crypto.randomUUID();
const store = () => {
  const values = new Map();
  return { getItem:key => values.get(key) || null, setItem:(key,v) => values.set(key,v), removeItem:key => values.delete(key) };
};
const book = () => newBook({mode:"Reference", modeDrafts:{Reference:{brief:"alpha",prompt:"one"}}},store(),uid);

const assets = [
  { id:"asset-first", type:"image", filename:"first.png", mode:"Reference", reference:"First frame", version_key:"v-first" },
  { id:"asset-last", type:"image", filename:"last.png", mode:"Reference", reference:"Last frame", version_key:"v-last" },
  { id:"asset-ref-1", type:"image", filename:"ref-one.png", mode:"Reference", reference:"<Picture 1>", version_key:"v-ref-1" },
  { id:"asset-ref-2", type:"video", filename:"ref-two.mp4", mode:"Reference", reference:"<Video 1>", version_key:"v-ref-2" },
  { id:"asset-add", type:"audio", filename:"add-three.wav", mode:"Reference", reference:"<Audio 1>", version_key:"v-add" },
];

function sequenceFixture() {
  const b = book(), work = currentWork(b);
  const seq = newSequence();
  addChunk(seq);
  seq.brief = "A singing character crosses the whole square.";
  seq.instructions = "CUSTOM SEQUENCE INSTRUCTION TOKEN";
  seq.outlineInstructions = "STORYBOARD LANTERN CHOREOGRAPHY";
  seq.automation = { structure:"range", count:6, min:3, max:9, durations:true, directions:false };
  seq.outputFormat = "compact";
  seq.defaultDuration = 8;
  seq.aspectRatio = "9:16";
  seq.maxChunks = 37;
  seq.first = "asset-first";
  seq.last = "asset-last";
  seq.references = ["asset-ref-1", "asset-ref-2"];
  seq.chunks[0].duration = 6;
  seq.chunks[0].instruction = "Opens with a slow pan";
  seq.chunks[0].prompt = "Opening prompt text";
  seq.chunks[0].locked = true;
  seq.chunks[0].instructionSource = "outline";
  seq.chunks[0].instructionLocked = true;
  seq.chunks[0].additions = ["asset-add"];
  seq.chunks[0].exclusions = ["asset-ref-1"];
  seq.chunks[0].undo = ["older opening"];
  seq.chunks[0].redo = ["newer opening"];
  seq.chunks[0].undoSource = ["manual"];
  seq.chunks[0].redoSource = ["ai"];
  seq.chunks[1].duration = 9;
  seq.chunks[1].instruction = "Dance at the fountain";
  seq.chunks[1].prompt = "Fountain prompt text";
  seq.chunks[1].locked = false;
  seq.chunks[1].instructionSource = "manual";
  seq.chunks[1].instructionLocked = false;
  seq.chunks[1].promptSource = "ai";
  seq.chunks[1].promptLocked = true;
  seq.chunks[1].directives = [
    { type:"frame_anchor", role:"first", asset:"asset-first" },
    { type:"camera" },
  ];
  seq.planPreview = [
    { chunkId:seq.chunks[0].id, progression:"Sky lanterns rise; PLANPREVIEWPROGRESSION", ending:"Settle above the square; PLANPREVIEWENDING" },
    { chunkId:seq.chunks[1].id, progression:"Fountain spray widens.", ending:"Fountain settles." },
  ];
  // Fields added by parallel Sequence work must survive through the generic clone.
  seq.directives = { global:["keep the rhythm"] };
  seq.chunks[0].directives = ["hold the framing"];
  seq.chunks[0].durationRange = { min:2, max:8 };
  seq.chunks[1].durationRange = { min:4, max:12 };
  work.name = "Sequence work";
  work.inSequence = true;
  work.sequence = clone(seq);
  work.media = mediaRefs(assets);
  // Single-mode drafts must never be the source for a saved Sequence.
  work.drafts.Reference = { brief:"SINGLE DRAFT BRIEF", prompt:"SINGLE DRAFT PROMPT", lyrics:"" };
  return { b, work, seq };
}

test("a saved sequence snapshots and restores the complete work, including new fields", () => {
  const { b, work, seq } = sequenceFixture();
  const entry = snapshot(work, { uid, name:"Saved sequence" });
  assert.equal(entry.type, "sequence");
  assert.equal(entry.space, "video");
  assert.equal(entry.mode, "Reference");
  assert.equal(entry.name, "Saved sequence");
  assert.equal(entry.brief, seq.brief);
  assert.equal(entry.prompt, "");
  assert.equal(entry.inSequence, true);
  assert.deepEqual(entry.sequence, seq);
  assert.deepEqual(entry.media, clone(work.media));
  assert.deepEqual(entry.sequence.directives, { global:["keep the rhythm"] });
  assert.deepEqual(entry.sequence.chunks[0].directives, ["hold the framing"]);
  assert.deepEqual(entry.sequence.chunks[1].durationRange, { min:4, max:12 });
  assert.equal(entry.sequence.outlineInstructions, "STORYBOARD LANTERN CHOREOGRAPHY");
  assert.deepEqual(entry.sequence.automation, { structure:"range", count:6, min:3, max:9, durations:true, directions:false });
  assert.deepEqual(entry.sequence.chunks.map(c => [c.locked, c.instructionSource]), [[true,"outline"],[false,"manual"]]);

  // Snapshot data is immutable, including prompts, revisions and media refs.
  work.sequence.chunks[0].prompt = "changed after snapshot";
  work.sequence.directives.global.push("changed later");
  work.sequence.outlineInstructions = "changed outline";
  work.sequence.automation.durations = false;
  work.sequence.chunks[0].locked = false;
  work.sequence.chunks[0].instructionSource = "manual";
  work.media[0].version_key = "changed";
  assert.equal(entry.sequence.chunks[0].prompt, "Opening prompt text");
  assert.deepEqual(entry.sequence.directives, { global:["keep the rhythm"] });
  assert.equal(entry.sequence.outlineInstructions, "STORYBOARD LANTERN CHOREOGRAPHY");
  assert.equal(entry.sequence.automation.durations, true);
  assert.deepEqual(entry.sequence.chunks[0].locked, true);
  assert.equal(entry.sequence.chunks[0].instructionSource, "outline");
  assert.equal(entry.media[0].version_key, "v-first");

  // A sequence never degrades into a brief-only snapshot.
  const briefRequest = snapshot(work, { uid, type:"brief" });
  assert.equal(briefRequest.type, "sequence");
  assert.equal(briefRequest.prompt, "");
  assert.equal(briefRequest.media.length, work.media.length);
  assert.equal(briefRequest.sequence.chunks.length, 2);

  const restored = fromSnapshot(b, entry, uid);
  assert.notEqual(restored.id, work.id);
  assert.equal(restored.name, "Saved sequence");
  assert.equal(restored.mode, "Reference");
  assert.equal(restored.inSequence, true);
  assert.deepEqual(restored.sequence, entry.sequence);
  assert.deepEqual(restored.sequence.chunks.map(c => [c.id, c.duration, c.instruction, c.prompt]), [
    [seq.chunks[0].id, 6, "Opens with a slow pan", "Opening prompt text"],
    [seq.chunks[1].id, 9, "Dance at the fountain", "Fountain prompt text"],
  ]);
  assert.deepEqual(restored.media, entry.media);
  assert.deepEqual(restored.media.map(a => a.id), assets.map(a => a.id));
  // Missing media stays a placeholder binding by id; Sequence references keep it.
  assert.equal(restored.sequence.first, "asset-first");
  assert.equal(restored.sequence.last, "asset-last");
  assert.deepEqual(restored.sequence.references, ["asset-ref-1", "asset-ref-2"]);
  assert.deepEqual(restored.sequence.chunks[0].additions, ["asset-add"]);
  assert.deepEqual(restored.sequence.chunks[0].exclusions, ["asset-ref-1"]);
  assert.equal(restored.sequence.outlineInstructions, "STORYBOARD LANTERN CHOREOGRAPHY");
  assert.deepEqual(restored.sequence.automation, { structure:"range", count:6, min:3, max:9, durations:true, directions:false });
  assert.deepEqual(restored.sequence.chunks.map(c => [c.locked, c.instructionSource]), [[true,"outline"],[false,"manual"]]);
  // Single-mode draft fields are not borrowed into the restored Sequence tab.
  assert.equal(restored.drafts.Reference.prompt, "");
  assert.equal(restored.drafts.Reference.brief, "");

  // Single work keeps the existing single snapshot contract, even with hidden Sequence state.
  const single = currentWork(book());
  single.inSequence = false;
  single.sequence.chunks[0].prompt = "hidden sequence text";
  const singleEntry = snapshot(single, { uid });
  assert.equal(singleEntry.type, "work");
  assert.equal(singleEntry.sequence, undefined);
  assert.equal(singleEntry.prompt, "one");
});

test("sequence history search matches name, brief, instructions, directions, prompts and media", () => {
  const { b, work } = sequenceFixture();
  const entry = snapshot(work, { uid, name:"Saved sequence" });
  b.saved = [entry];
  b.recent = [entry];
  const hits = query => matchingEntries(b, "saved", query).map(item => item.id);
  for (const query of [
    "SAVED SEQUENCE", "singing character", "CUSTOM SEQUENCE INSTRUCTION", "STORYBOARD LANTERN",
    "slow pan", "Fountain prompt", "first.png", "first singing", "hold the framing",
  ]) assert.deepEqual(hits(query), [entry.id], query);
  assert.deepEqual(hits("singing nonexistent-token"), []);
  assert.deepEqual(hits(""), [entry.id]);

  const oldBook = book(), oldWork = currentWork(oldBook);
  oldWork.drafts.Reference = { brief:"Legacy brief", prompt:"solar prompt", lyrics:"" };
  oldWork.media = [{ mode:"Reference", filename:"old.png", version_key:"old" }];
  const legacy = snapshot(oldWork, { uid, name:"Legacy single" });
  oldBook.saved = [legacy, entry];
  assert.equal(matchingEntries(oldBook, "saved", "solar").length, 1);
  oldBook.space = "image";
  assert.equal(matchingEntries(oldBook, "saved", "").length, 0);
});

test("P1 outline settings, locks and provenance survive Save work, History restore and Recent", () => {
  const { b, work, seq } = sequenceFixture();
  const saved = snapshot(work, { uid, name:"Outline saved" });
  const stored = JSON.parse(JSON.stringify(saved));
  const restored = fromSnapshot(b, stored, uid);
  assert.deepEqual(restored.sequence.automation, seq.automation);
  assert.equal(restored.sequence.outlineInstructions, seq.outlineInstructions);
  assert.deepEqual(restored.sequence.chunks.map(c => [c.locked, c.instructionSource]), [[true,"outline"],[false,"manual"]]);
  restored.sequence.automation.directions = true;
  restored.sequence.outlineInstructions = "edited";
  restored.sequence.chunks[0].locked = false;
  restored.sequence.chunks[0].instructionSource = "manual";
  assert.deepEqual(saved.sequence.automation, seq.automation);
  assert.equal(saved.sequence.outlineInstructions, seq.outlineInstructions);
  assert.deepEqual(saved.sequence.chunks.map(c => [c.locked, c.instructionSource]), [[true,"outline"],[false,"manual"]]);

  b.saved = [saved];
  assert.deepEqual(matchingEntries(b, "saved", "storyboard lantern").map(e => e.id), [saved.id]);
  assert.deepEqual(matchingEntries({ ...b, saved:[saved, { ...saved, id:"other", sequence:{ ...saved.sequence, outlineInstructions:"different text" } }] }, "saved", "STORYBOARD LANTERN").map(e => e.id), [saved.id]);

  const recent = recordSequenceRun(b, work, { uid, status:"complete" });
  const recentStored = JSON.parse(JSON.stringify(recent));
  assert.deepEqual(recentStored.sequence.automation, seq.automation);
  assert.equal(recentStored.sequence.outlineInstructions, seq.outlineInstructions);
  assert.deepEqual(recentStored.sequence.chunks.map(c => [c.locked, c.instructionSource]), [[true,"outline"],[false,"manual"]]);
  assert.deepEqual(matchingEntries(b, "recent", "LANTERN CHOREOGRAPHY").map(e => e.id), [recent.id]);
  assert.equal(recentStored.sequence.planPreview, null);
  assert.deepEqual(fromSnapshot(b, recentStored, uid).sequence, withoutPlanPreview(clone(work)).sequence);
});

test("P2 fields survive Save work and History restore; plan preview stays out of automatic Recent", () => {
  const { b, work, seq } = sequenceFixture();
  const saved = snapshot(work, { uid, name:"P2 saved" });
  const stored = JSON.parse(JSON.stringify(saved));
  const restored = fromSnapshot(b, stored, uid);
  assert.equal(restored.sequence.maxChunks, 37);
  assert.deepEqual(restored.sequence.planPreview, seq.planPreview);
  assert.deepEqual(restored.sequence.chunks.map(c => [c.instructionLocked, c.promptSource, c.promptLocked]),
    [[true, "manual", false], [false, "ai", true]]);
  assert.deepEqual(restored.sequence.chunks[0].directives, ["hold the framing"]);
  assert.deepEqual(restored.sequence.chunks[1].directives,
    [{ type:"frame_anchor", role:"first", asset:"asset-first" }, { type:"camera" }]);
  assert.deepEqual(restored.sequence.chunks[0].undoSource, ["manual"]);
  assert.deepEqual(restored.sequence.chunks[0].redoSource, ["ai"]);

  // Mutating the restored copy never mutates the snapshot.
  restored.sequence.maxChunks = 50;
  restored.sequence.planPreview[0].progression = "edited";
  restored.sequence.chunks[1].promptLocked = false;
  restored.sequence.chunks[1].directives[0].asset = "changed";
  restored.sequence.chunks[0].undoSource.push("changed");
  assert.equal(saved.sequence.maxChunks, 37);
  assert.equal(saved.sequence.planPreview[0].progression, seq.planPreview[0].progression);
  assert.equal(saved.sequence.chunks[1].promptLocked, true);
  assert.equal(saved.sequence.chunks[1].directives[0].asset, "asset-first");
  assert.deepEqual(saved.sequence.chunks[0].undoSource, ["manual"]);

  b.saved = [saved];
  // Search matches plan preview progression and ending text, never chunk ids.
  assert.deepEqual(matchingEntries(b, "saved", "planpreviewprogression").map(e => e.id), [saved.id]);
  assert.deepEqual(matchingEntries(b, "saved", "planpreviewending").map(e => e.id), [saved.id]);
  assert.deepEqual(matchingEntries(b, "saved", seq.chunks[0].id), []);

  const recent = recordSequenceRun(b, work, { uid, status:"complete" });
  const recentStored = JSON.parse(JSON.stringify(recent));
  assert.equal(recentStored.sequence.maxChunks, 37);
  assert.equal(recentStored.sequence.planPreview, null);
  assert.deepEqual(work.sequence.planPreview, seq.planPreview);
  assert.deepEqual(recentStored.sequence.chunks.map(c => [c.instructionLocked, c.promptSource, c.promptLocked]),
    [[true, "manual", false], [false, "ai", true]]);
  assert.deepEqual(recentStored.sequence.chunks[1].directives,
    [{ type:"frame_anchor", role:"first", asset:"asset-first" }, { type:"camera" }]);
  assert.deepEqual(recentStored.sequence.chunks[0].undoSource, ["manual"]);
  assert.deepEqual(recentStored.sequence.chunks[0].redoSource, ["ai"]);
  assert.deepEqual(matchingEntries(b, "recent", "planpreviewending").map(e => e.id), []);
});

test("sequence work summarizes chunks, prompts and files for History", () => {
  const { work } = sequenceFixture();
  const entry = snapshot(work, { uid });
  assert.equal(frameLabel(entry), "Sequence");
  assert.equal(workContents(entry), "Sequence · 2 chunks · 2 prompts · 5 files");
  const one = { ...entry, sequence:{ ...entry.sequence, chunks:[{ duration:5, prompt:"only" }] }, media:[{ filename:"x" }] };
  assert.equal(workContents(one), "Sequence · 1 chunk · 1 prompt · 1 file");
  const empty = { ...entry, sequence:{ ...entry.sequence, chunks:[{ duration:5, prompt:"  " }] }, media:[] };
  assert.equal(workContents(empty), "Sequence · 1 chunk");
});

test("completed sequence runs add exactly one Recent entry; other terminal states add none", () => {
  const { b, work } = sequenceFixture();
  const run = status => recordSequenceRun(b, work, { uid, status });
  for (const status of ["failed", "attention", "cancelled", "incomplete"]) {
    assert.equal(run(status), null, status);
    assert.equal(b.recent.length, 0, status);
  }
  const first = run("complete");
  assert.equal(b.recent.length, 1);
  assert.equal(b.recent[0], first);
  assert.equal(first.type, "sequence");
  assert.equal(first.name, work.name);
  assert.equal(first.sequence.planPreview, null);
  assert.ok(Array.isArray(work.sequence.planPreview));
  assert.deepEqual(first.sequence, withoutPlanPreview(work).sequence);
  assert.deepEqual(first.media, clone(work.media));
  assert.equal(first.brief, work.sequence.brief);
  assert.equal(run("complete").type, "sequence");
  assert.equal(b.recent.length, 2);

  // A single-mode work never records a sequence run.
  const single = currentWork(book());
  assert.equal(recordSequenceRun(b, single, { uid, status:"complete" }), null);

  for (let i = 0; i < 60; i++) run("complete");
  assert.equal(RECENT_LIMIT, 50);
  assert.equal(b.recent.length, 50);
  assert.equal(b.recent[0].type, "sequence");
  assert.equal(b.recent.at(-1).type, "sequence");
  assert.equal(b.saved.length, 0);
});

test("legacy single entries and brief templates keep working", () => {
  const b = book();
  const legacy = { id:"old", time:123, space:"video", mode:"Reference", imageTask:"describe",
    name:"Old saved", type:"work", brief:"old brief", prompt:"old prompt",
    media:[{ mode:"Reference", type:"image", filename:"old.png", version_key:"old" }] };
  const restored = fromSnapshot(b, legacy, uid);
  assert.notEqual(restored.id, legacy.id);
  assert.equal(restored.inSequence, false);
  assert.equal(restored.mode, "Reference");
  assert.equal(restored.drafts.Reference.brief, "old brief");
  assert.equal(restored.drafts.Reference.prompt, "old prompt");
  assert.deepEqual(restored.media, legacy.media);

  const briefEntry = { id:"brief", time:1, space:"video", mode:"Reference", name:"Brief", type:"brief",
    brief:"just brief", prompt:"", media:[] };
  const fromBrief = fromSnapshot(b, briefEntry, uid);
  assert.equal(fromBrief.drafts.Reference.brief, "just brief");
  assert.equal(fromBrief.drafts.Reference.prompt, "");
  assert.equal(frameLabel(legacy), "Reference");
  assert.equal(workContents({ ...legacy, brief:"  ", media:[{}], duration:8, ratio:"16:9" }), "Prompt · 1 file · 8s · 16:9");
  assert.equal(matchingEntries({ ...b, saved:[legacy] }, "saved", "old prompt").length, 1);
});

test("every completed Sequence action records one Recent entry and non-complete runs record none", async () => {
  const runAction = async (action) => {
    const b = book(), work = currentWork(b), state = newSequence();
    addChunk(state);
    state.brief = "Controller sequence brief";
    if (action === "missing") state.chunks[0].prompt = "keep first";
    if (action === "refine") state.chunks[1].prompt = "Manual second";
    work.name = "Run " + action;
    work.inSequence = true;
    work.sequence = clone(state);
    work.media = mediaRefs(assets.slice(0, 1));
    const changed = () => { work.sequence = clone(state); };
    const controller = createSequenceController({
      state, snapshot: () => ({}), prepare: async () => true, cancel: async () => {},
      changed,
      run: async (payload, emit) => {
        const targets = action === "all" ? payload.sequence.chunks
          : action === "missing" ? payload.sequence.chunks.filter(c => !c.prompt.trim())
          : payload.sequence.chunks.filter(c => c.id === payload.chunk_id);
        for (const chunk of targets) {
          emit({ type:"chunk", operation_id:payload.operation_id, chunk_id:chunk.id, prompt:"AI "+(chunk.prompt || chunk.id) });
          if (action === "refine") state.chunks[0].prompt = "kept manual";
          changed();
        }
      },
      settled: status => { if (status === "complete") recordSequenceRun(b, work, { uid, status }); },
    });
    await controller.start(action, action === "refine" ? state.chunks[1].id : null,
      action === "refine" ? "Make it slower" : "");
    return { b, work };
  };
  for (const [action, aiPrompts] of [["missing", 1], ["all", 2], ["refine", 1]]) {
    const { b, work } = await runAction(action);
    assert.equal(b.recent.length, 1, action);
    assert.equal(b.recent[0].type, "sequence");
    assert.equal(b.recent[0].name, work.name);
    assert.equal(b.recent[0].brief, "Controller sequence brief");
    assert.equal(b.recent[0].sequence.brief, "Controller sequence brief");
    assert.equal(b.recent[0].sequence.chunks.filter(c => c.prompt.startsWith("AI ")).length, aiPrompts, action);
    assert.deepEqual(b.recent[0].media, clone(work.media));
    if (action === "refine") assert.equal(b.recent[0].sequence.chunks[0].prompt, "kept manual");
  }
  for (const mode of ["failed", "attention", "cancelled"]) {
    const b = book(), work = currentWork(b), state = newSequence();
    state.brief = "Controller sequence brief";
    work.inSequence = true;
    work.sequence = clone(state);
    const controller = createSequenceController({
      state, snapshot: () => ({}), prepare: async () => true, cancel: async () => {},
      changed: () => { work.sequence = clone(state); },
      run: async (payload, emit) => {
        if (mode === "cancelled") { controller.cancel(); return; }
        if (mode === "failed") throw Error("offline");
        emit({ type:"chunk", operation_id:payload.operation_id, chunk_id:state.chunks[0].id,
          prompt:"Needs review", attention:{ reason:"format" } });
      },
      settled: status => { recordSequenceRun(b, work, { uid, status }); },
    });
    await controller.start("all");
    assert.equal(b.recent.length, 0, mode);
  }
});

test("Sequence History and Save work are wired through the Sequence header and open a Sequence tab", async t => {
  const { Window } = await import("happy-dom");
  const { createBookHistory } = await import("../web/book_history.js");
  const win = new Window(), dom = win.document, root = dom.body;
  const previous = new Map(["window","document","ResizeObserver"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis,k)]));
  try {
    Object.assign(globalThis, { window:win, document:dom, ResizeObserver:win.ResizeObserver });
    root.innerHTML = `<div class="h3ps-workspace"><div class="h3ps-output-panel">
      <div class="h3ps-output-toolbar"><b>Output</b><div class="h3ps-tabline"></div></div>
      <div class="h3ps-output-mobile-toolbar"><span data-output-mobile-label>Generated prompt</span></div>
      <div class="h3ps-output-actions"><div class="h3ps-editor-wrap"><textarea data-output></textarea></div><button data-copy></button></div>
      <div class="h3ps-additional-settings"></div></div>
      <section class="h3ps-sequence-output"><header><strong>Generated sequence</strong><span data-seq-count>2 chunks</span>
        <button type="button" data-seq-action="reader"></button><button type="button" data-seq-action="copy-all"></button></header></section>
      </div>`;
    const q = sel => root.querySelector(sel);
    const { b, work } = sequenceFixture();
    const entry = snapshot(work, { uid, name:"Saved sequence" });
    const legacyWork = currentWork(book());
    legacyWork.drafts.Reference = { brief:"Legacy brief", prompt:"legacy prompt", lyrics:"" };
    legacyWork.media = [{ mode:"Reference", filename:"old.png", version_key:"vold" }];
    const legacy = snapshot(legacyWork, { uid, name:"Legacy single" });
    b.space = "video";
    b.saved = [entry, legacy];
    b.recent = [entry];
    let writes = 0, captured = work;
    const opened = [], copies = [];
    const studio = { root, sequence:{ active:true } };
    const history = createBookHistory({
      host: {
        studio, uid, icon:() => "", escape:String,
        toast(){},
        copy: (text, kind, button) => copies.push([text, kind, Boolean(button)]),
        brief: () => null,
      },
      storage: { historySection:"saved" }, book:b,
      visible: () => false, historyVisible: () => true,
      ready: () => true,
      capture: () => captured,
      changed: () => { writes++; return true; },
      thumbnails(){},
      openWork: item => { opened.push(item); return true; },
    });
    history.sync();
    const toolbar = q(".h3ps-output-toolbar"), sequenceHeader = q(".h3ps-sequence-output>header");
    const toggle = q(".h3ps-history-toggle"), save = q(".h3ps-history-save"), copyButton = q("[data-copy]");
    assert.equal(toggle.parentElement, sequenceHeader);
    assert.equal(save.parentElement, sequenceHeader);
    assert.equal(toggle.parentElement === toolbar, false);
    assert.match(toggle.textContent, /History/);

    // The Sequence header is resolved on every mount: replacing the workspace
    // markup must not leave the controls attached to a detached header.
    const replacement = dom.createElement("section");
    replacement.className = "h3ps-sequence-output";
    replacement.innerHTML = `<header><strong>Generated sequence</strong><span data-seq-count>2 chunks</span>
      <button type="button" data-seq-action="reader"></button><button type="button" data-seq-action="copy-all"></button></header>`;
    q(".h3ps-sequence-output").replaceWith(replacement);
    history.sync();
    assert.equal(toggle.parentElement, q(".h3ps-sequence-output>header"));
    assert.equal(save.parentElement, q(".h3ps-sequence-output>header"));
    assert.equal(toggle.parentElement === toolbar, false);

    history.open("saved");
    assert.equal(q(".h3ps-history").hidden, false);
    assert.equal(root.classList.contains("is-history-open"), true);
    assert.equal(q(".h3ps-output-panel").classList.contains("is-browsing"), true);
    const names = () => Array.from(root.querySelectorAll("[data-history-entry] strong"), el => el.textContent);
    assert.deepEqual(names(), ["Saved sequence", "Legacy single"]);
    const itemMeta = Array.from(root.querySelectorAll(".h3ps-history-item small"), el => el.textContent);
    assert.equal(itemMeta[0], "Sequence · 2 chunks · 5 files");

    const search = q("[data-history-search]");
    search.value = "fountain prompt";
    search.dispatchEvent(new win.Event("input"));
    assert.deepEqual(names(), ["Saved sequence"]);
    search.value = "";
    search.dispatchEvent(new win.Event("input"));
    assert.deepEqual(names(), ["Saved sequence", "Legacy single"]);

    q(`[data-history-entry="${entry.id}"]`).click();
    const detail = q(".h3ps-history-detail");
    assert.match(detail.textContent, /Sequence brief/);
    assert.match(detail.textContent, /singing character/);
    assert.match(detail.textContent, /Sequence chunks/);
    assert.match(detail.textContent, /Chunk 1 · 6s/);
    assert.match(detail.textContent, /Opens with a slow pan/);
    assert.match(detail.textContent, /Opening prompt text/);
    assert.match(detail.textContent, /Chunk 2 · 9s/);
    assert.match(detail.textContent, /Fountain prompt text/);
    assert.equal(q('[data-history="use"]'), null);
    assert.equal(q('[data-history="editor"]').textContent.trim(), "Editor");
    q('[data-history="copySequence"]').click();
    assert.deepEqual(copies.at(-1), ["Opening prompt text\n\nFountain prompt text", "prompt", true]);

    q('[data-history="open"]').click();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].inSequence, true);
    assert.equal(opened[0].mode, "Reference");
    assert.deepEqual(opened[0].sequence, entry.sequence);
    assert.deepEqual(opened[0].media, entry.media);
    assert.notEqual(opened[0].id, entry.id);

    q('[data-history="editor"]').click();
    assert.equal(q(".h3ps-history").hidden, true);
    assert.equal(root.classList.contains("is-history-open"), false);
    assert.equal(q(".h3ps-output-panel").classList.contains("is-browsing"), false);

    // Legacy single detail keeps its own prompt / brief actions.
    history.open("saved");
    q(`[data-history-entry="${legacy.id}"]`).click();
    assert.match(q(".h3ps-history-detail").textContent, /Creative brief/);
    assert.match(q(".h3ps-history-detail").textContent, /Generated prompt/);
    assert.ok(q('[data-history="use"]'));
    q('[data-history="back"]').click();
    q('[data-history="editor"]').click();
    assert.equal(q(".h3ps-history").hidden, true);

    // Sequence Save form stores the full sequence and hides brief-only.
    save.click();
    const form = q("form"), nameInput = q('[aria-label="Name"]');
    assert.equal(q('.h3ps-save-brief'), null);
    assert.equal(q('form [type="checkbox"]'), null);
    assert.equal(nameInput.value, "Sequence work");
    assert.equal(q(".h3ps-save-contents").textContent, "Full sequence · Sequence · 2 chunks · 2 prompts · 5 files");
    nameInput.value = "Saved from Sequence";
    const writesBefore = writes;
    await form.onsubmit({ preventDefault(){} });
    assert.equal(writes, writesBefore + 1);
    assert.equal(b.saved[0].name, "Saved from Sequence");
    assert.equal(b.saved[0].type, "sequence");
    assert.deepEqual(b.saved[0].sequence, entry.sequence);
    assert.deepEqual(b.saved[0].media, entry.media);
    assert.equal(q(".h3ps-history").hidden, true);

    // Leaving Sequence restores the normal toolbar/action placement.
    studio.sequence.active = false;
    captured = legacyWork;
    history.open("saved");
    history.sync();
    assert.equal(q(".h3ps-history-toggle").parentElement, toolbar);
    assert.equal(q(".h3ps-history-save").parentElement, copyButton.parentElement);
    assert.equal(q(".h3ps-history-save").nextElementSibling, copyButton);
    history.close(false);
    q(".h3ps-history-save").click();
    assert.ok(q('.h3ps-save-brief input[type="checkbox"]'));
    assert.equal(q(".h3ps-save-contents").textContent.startsWith("Full work · "), true);
    q('[data-history="dismiss"]').click();
    assert.equal(q(".h3ps-history").hidden, true);
  } finally {
    for (const [k,d] of previous) if (d) Object.defineProperty(globalThis,k,d); else delete globalThis[k];
    await win.happyDOM.close();
  }
});

// Headless Writer workspace: the real createWriterWorkspace and
// createSequenceWorkspace modules, a DOM root and a stubbed book transport.
let writerWorkspaceModule;
async function loadWriterWorkspace() {
  if (!writerWorkspaceModule) {
    // writer_workspace -> api/h3studio imports ComfyUI's browser path
    // /scripts/api.js, which Node cannot resolve. Serve a one-line adapter while
    // the module loads; it reads the per-fixture fetch stub at call time.
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === "/scripts/api.js") return { url:"virtual:h3ps-test-api", shortCircuit:true, format:"module" };
        return next(specifier, context);
      },
      load(url, context, next) {
        if (url === "virtual:h3ps-test-api") return {
          format:"module",
          source:"export const api = { fetchApi: (...args) => globalThis.__h3psTestApiFetch(...args) };",
          shortCircuit:true,
        };
        return next(url, context);
      },
    });
    try { writerWorkspaceModule = await import("../web/writer_workspace.js"); }
    finally { hooks.deregister(); }
  }
  return writerWorkspaceModule;
}

const mainSyncStart = mainSource.indexOf("function syncModeAvailability()");
const mainSyncEnd = mainSource.indexOf("function validSingleDuration()", mainSyncStart);
const draftWiringStart = mainSource.indexOf('const draftInput=root.querySelector("[data-draft-file]");');
const draftWiringEnd = mainSource.indexOf('root.querySelector("[data-restore-default-drafts]")', draftWiringStart);
const loadDraftStart = mainSource.indexOf("async function loadTextDraft(");
const loadDraftEnd = mainSource.indexOf("function updateBriefLayout(", loadDraftStart);

function syncModeAvailabilityFor(studio) {
  assert.ok(mainSyncStart > 0 && mainSyncEnd > mainSyncStart, "main.js syncModeAvailability must be extractable");
  return new Function("studio","isTextOnlyDirectModel","isGenerationModeAvailable",
    mainSource.slice(mainSyncStart, mainSyncEnd) + "; return syncModeAvailability;")(studio, isTextOnlyDirectModel, isGenerationModeAvailable);
}

const WORKSPACE_DOM = `<div class="h3ps-workspace">
  <div class="h3ps-input-panel">
    <div class="h3ps-workspaces"><button type="button" data-workspace="video"></button><button type="button" data-workspace="image"></button><button type="button" data-workspace="music"></button></div>
    <div class="h3ps-modes"><button type="button" data-mode="T2VA"></button><button type="button" data-mode="Reference"></button><button type="button" data-mode="H3Image"></button><button type="button" data-mode="Music3"></button></div>
    <div data-video-inputs>
      <div class="h3ps-section-actions"><div data-clear-control>
        <button type="button" data-draft-save></button><button type="button" data-draft-load></button>
        <input type="file" accept=".json,application/json" data-draft-file hidden>
      </div></div>
      <div data-h3ps-media></div>
    </div>
    <div data-image-inputs><div class="h3ps-section-heading"></div></div>
    <div data-music-inputs></div>
  </div>
  <div class="h3ps-output-panel">
    <div class="h3ps-output-toolbar"><b>Output</b><span data-output-label>Generated prompt</span></div>
    <div class="h3ps-output-mobile-toolbar"><span data-output-mobile-label>Generated prompt</span></div>
    <div class="h3ps-output-actions"><div class="h3ps-editor-wrap"><textarea data-output></textarea></div><button type="button" data-copy></button></div>
    <div class="h3ps-additional-settings"></div>
    <div class="h3ps-refine" data-refine-panel hidden><textarea data-refine-instruction></textarea><button type="button" data-refine-restore hidden></button></div>
    <div class="h3ps-reference-peek" data-reference-peek hidden></div>
    <input type="range" data-duration-slider><span data-duration-label></span><button type="button" data-duration-fix hidden></button>
  </div>
</div>
<div class="h3ps-modal"></div>
<footer class="h3ps-footer">
  <button type="button" data-generate><span data-generate-label></span></button>
  <span class="h3ps-generation-options"></span>
  <section data-settings-view hidden></section>
</footer>
<div class="h3ps-toast" data-h3ps-toast hidden>
  <span class="h3ps-toast-copy"><strong data-toast-title></strong><span data-toast-message></span></span>
  <button type="button" data-toast-action hidden></button>
</div>`;

function workspaceBook(sequenceState, { inSequence = false, media = [] } = {}) {
  const b = newBook({ mode:"Reference", modeDrafts:{ Reference:{ brief:"", prompt:"", lyrics:"" } } }, store(), uid);
  const work = currentWork(b);
  work.name = "Workspace sequence";
  work.mode = "Reference";
  work.sequence = clone(sequenceState || newSequence());
  work.inSequence = inSequence;
  work.media = clone(media);
  b.space = "video";
  return b;
}

async function writerWorkspaceFixture(t, { sequenceState = newSequence(), inSequence = false, media = [], missing = false, run = null } = {}) {
  const { Window } = await import("happy-dom");
  const { createWriterWorkspace } = await loadWriterWorkspace();
  const win = new Window(), dom = win.document, root = dom.createElement("div");
  root.className = "h3ps-root";
  dom.body.append(root);
  root.innerHTML = WORKSPACE_DOM;
  const previous = new Map();
  for (const [key, value] of Object.entries({ window:win, document:dom, ResizeObserver:win.ResizeObserver,
    localStorage:win.localStorage, sessionStorage:win.sessionStorage })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.assign(globalThis, { [key]: value });
  }
  const previousFetch = Object.getOwnPropertyDescriptor(globalThis, "__h3psTestApiFetch");
  const serverBook = workspaceBook(sequenceState, { inSequence, media });
  let revision = 1, writes = 0;
  const respond = value => new Response(JSON.stringify(value), { status:200 });
  globalThis.__h3psTestApiFetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    if (payload.action === "read") return respond({ scope:"test", revision:1, epoch:1, token:"test-token", book:structuredClone(serverBook) });
    if (payload.action === "write") { writes++; return respond({ revision:++revision }); }
    if (payload.action === "restore") return respond({ session_id:"test-session", assets:payload.assets.map(asset => ({ ...asset, status:missing ? "missing" : "ready" })) });
    if (payload.action === "release") return respond({ ok:true });
    if (payload.action === "preview") return new Response(new Blob(["preview"]));
    throw Error("Unexpected workspace action: " + payload.action);
  };
  const toasts = [], notifications = [], errors = [], cancels = [];
  const toastNode = root.querySelector("[data-h3ps-toast]"), toastAction = root.querySelector("[data-toast-action]");
  const toast = (title, message, details = null, action = null, options = {}) => {
    toasts.push({ title, message, details, action, options });
    toastNode.hidden = false;
    toastNode.querySelector("[data-toast-title]").textContent = title;
    toastNode.querySelector("[data-toast-message]").textContent = message || "";
    toastAction.hidden = !action;
    toastAction.textContent = action?.label || "";
    toastAction.onclick = action ? () => { toastNode.hidden = true; action.onClick(); } : null;
    return true;
  };
  const studio = { root, mode:"Reference", imageTask:"describe", assets:[], modeDrafts:{ Reference:{ brief:"", prompt:"", lyrics:"" } },
    sessionId:"", selectedModel:null, lastVideoMode:"Reference", durationSeconds:10, aspectRatio:"16:9",
    lastModelPrompt:"", lastModelMeta:"", refineRestore:null, aspectControl:{ update(){} }, requestBusy:false,
    desktopNotifications:{ notify: message => notifications.push(message) } };
  const syncModeAvailability = syncModeAvailabilityFor(studio);
  const sequence = createSequenceWorkspace({
    root, icon:() => "", storage:win.localStorage, assets:() => studio.assets,
    get ownsWorkspace() { return Boolean(studio.book); },
    editingVideo: () => Boolean(studio.book) && !["H3Image","Music3"].includes(studio.mode),
    templates: () => studio.book?.templates?.() || [],
    saveTemplate: template => studio.book?.saveTemplate?.(template),
    deleteTemplate: id => studio.book?.deleteTemplate?.(id),
    onPersist: () => studio.book?.changed(true),
    isBusy: () => sequenceHostBusy(studio),
    snapshot: () => ({}), prepare: async () => true, run: run || (async () => {}), cancel: async id => { cancels.push(id); },
    busy: busy => {
      studio.requestBusy = busy;
      syncModeAvailability();
      studio.book?.changed(true);
    },
    refresh() { syncModeAvailability(); studio.book?.changed(true); },
    clearMedia: async () => true,
    settled: status => settleSequenceRun(studio, status),
    error: error => errors.push(error), copy: async () => {}, insert: () => {},
  });
  studio.sequence = sequence;
  let historyContext;
  const workspace = createWriterWorkspace({
    studio, icon:() => "", escape:value => String(value ?? ""), uid, toast, dismiss() {},
    fields: () => ({ brief:"Single brief", prompt:"Single prompt", lyrics:"" }), saveTextDraft() {}, hasCanvas:false,
    history: context => { historyContext = context; return createBookHistory(context); },
    brief: () => null, copy: async () => {}, clearPrompts: async () => true, clearMedia: async () => true,
    modified() {}, refine() {},
    refresh() { syncModeAvailability(); },
  });
  studio.book = workspace;
  const flush = async () => { await workspace.storage.flush(); await new Promise(resolve => setImmediate(resolve)); };
  const waitFor = async (predicate, message) => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail("Timed out waiting for " + message);
  };
  t.after(async () => {
    try { await workspace.storage.flush(); } catch { /* best effort */ }
    if (previousFetch) Object.defineProperty(globalThis, "__h3psTestApiFetch", previousFetch);
    else delete globalThis.__h3psTestApiFetch;
    for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    await win.happyDOM.close();
  });
  await workspace.open();
  await flush();
  return {
    win, root, dom, studio, sequence, workspace, toasts, notifications, errors, cancels, syncModeAvailability, flush, waitFor, toast,
    get book() { return historyContext?.book; },
    get writes() { return writes; },
    click: selector => root.querySelector(selector).click(),
  };
}

test("the Writer workspace records exactly one Recent entry for a completed Sequence run and none for other outcomes", async t => {
  const state = newSequence();
  addChunk(state);
  state.brief = "Recorded sequence brief";
  state.chunks[0].prompt = "First finished prompt";
  state.chunks[1].prompt = "Second finished prompt";
  const f = await writerWorkspaceFixture(t, { sequenceState: state });
  const book = f.book;
  assert.equal(f.sequence.active, false);
  assert.equal(f.workspace.recordSequenceRun("complete"), null);
  assert.equal(book.recent.length, 0);

  f.click('[data-seq-action="sequence"]');
  await f.flush();
  assert.equal(f.sequence.active, true);
  for (const status of ["attention", "failed", "cancelled", "incomplete"]) {
    assert.equal(f.workspace.recordSequenceRun(status), null, status);
    assert.equal(book.recent.length, 0, status);
  }
  const entry = f.workspace.recordSequenceRun("complete");
  assert.ok(entry);
  assert.equal(book.recent.length, 1);
  assert.equal(book.recent[0], entry);
  assert.equal(book.saved.length, 0);
  assert.equal(entry.type, "sequence");
  assert.equal(entry.name, "Workspace sequence");
  assert.equal(entry.brief, state.brief);
  assert.equal(entry.prompt, "");
  assert.equal(entry.sequence.planPreview, null);
  assert.deepEqual(entry.sequence.chunks.map(chunk => chunk.prompt), ["First finished prompt", "Second finished prompt"]);

  // The main.js settled callback: a completed run is recorded before the
  // notification reports it; other terminal states only notify.
  book.recent.length = 0;
  settleSequenceRun(f.studio, "complete");
  await f.flush();
  assert.equal(book.recent.length, 1);
  assert.equal(book.recent[0].type, "sequence");
  assert.equal(f.notifications.at(-1), "Sequence generation finished.");
  for (const status of ["attention", "failed", "cancelled"]) {
    book.recent.length = 0;
    settleSequenceRun(f.studio, status);
    assert.equal(book.recent.length, 0, status);
    assert.equal(f.notifications.at(-1), "Sequence needs attention. Open Writer for details.", status);
  }

  // A stub/captured book pins the callback contract independently of the DOM.
  const recorded = [], notices = [];
  const stub = {
    book: { recordSequenceRun: status => { recorded.push(status); return { id:"stub-" + status }; } },
    desktopNotifications: { notify: message => notices.push(message) },
  };
  settleSequenceRun(stub, "complete");
  assert.deepEqual(recorded, ["complete"]);
  assert.deepEqual(notices, ["Sequence generation finished."]);
  for (const status of ["attention", "failed", "cancelled"]) {
    recorded.length = 0;
    notices.length = 0;
    settleSequenceRun(stub, status);
    assert.deepEqual(recorded, [], status);
    assert.deepEqual(notices, ["Sequence needs attention. Open Writer for details."], status);
  }
  notices.length = 0;
  settleSequenceRun({ book:null, desktopNotifications:stub.desktopNotifications }, "complete");
  assert.deepEqual(notices, ["Sequence generation finished."]);

  // A Sequence run never records while the book is in another workspace.
  await f.workspace.activate("music");
  await f.flush();
  assert.equal(book.space, "music");
  f.sequence.setActive(true);
  assert.equal(f.sequence.active, true);
  assert.equal(f.workspace.recordSequenceRun("complete"), null);
  assert.equal(book.recent.length, 0);
});

test("the Writer workspace renders History classes, Sequence header placement and the missing-source warning", async t => {
  const media = [{ id:"missing-asset", type:"image", filename:"missing.png", mode:"Reference", reference:"<Picture 1>", version_key:"v-missing" }];
  const f = await writerWorkspaceFixture(t, { missing: true, media });
  const { root, studio, workspace, sequence } = f;
  const book = f.book;
  const q = selector => root.querySelector(selector);
  assert.equal(studio.assets.length, 1);
  assert.equal(studio.assets[0].status, "missing");
  assert.equal(q("[data-h3ps-toast]").hidden, false);
  assert.equal(q("[data-toast-title]").textContent, "Missing source");
  assert.match(q("[data-toast-message]").textContent, /relink/);
  assert.equal(root.classList.contains("has-history-tools"), true);
  assert.equal(root.classList.contains("has-work-tabs"), true);
  const toggle = q(".h3ps-history-toggle"), save = q(".h3ps-history-save"), copy = q("[data-copy]");
  const toolbar = q(".h3ps-output-toolbar"), panel = q(".h3ps-output-panel");
  assert.ok(toggle && save);
  assert.equal(toggle.parentElement, toolbar);
  assert.equal(save.parentElement, copy.parentElement);
  assert.equal(save.nextElementSibling, copy);
  assert.match(toggle.textContent, /History/);
  assert.equal(q(".h3ps-history").hidden, true);

  toggle.click();
  assert.equal(q(".h3ps-history").hidden, false);
  assert.equal(root.classList.contains("is-history-open"), true);
  assert.equal(panel.classList.contains("is-browsing"), true);
  toggle.click();
  assert.equal(q(".h3ps-history").hidden, true);
  assert.equal(root.classList.contains("is-history-open"), false);
  assert.equal(panel.classList.contains("is-browsing"), false);

  // Entering Sequence keeps History tools but moves them into the Sequence
  // header and hides the book tab strip.
  f.click('[data-seq-action="sequence"]');
  await f.flush();
  assert.equal(sequence.active, true);
  assert.equal(root.classList.contains("is-sequence"), true);
  assert.equal(root.classList.contains("has-history-tools"), true);
  assert.equal(root.classList.contains("has-work-tabs"), false);
  assert.equal(q(".h3ps-tabline").hidden, true);
  const sequenceHeader = q(".h3ps-sequence-output>header");
  assert.ok(sequenceHeader);
  assert.equal(toggle.parentElement, sequenceHeader);
  assert.equal(save.parentElement, sequenceHeader);

  // History over Sequence carries both root classes; CSS uses them to swap
  // the output panel and the Sequence output.
  toggle.click();
  assert.equal(root.classList.contains("is-history-open"), true);
  assert.equal(root.classList.contains("is-sequence"), true);
  assert.equal(panel.classList.contains("is-browsing"), true);
  toggle.click();

  // Leaving Sequence restores the normal toolbar placement and the tab strip.
  f.click('[data-seq-action="single"]');
  await f.flush();
  assert.equal(sequence.active, false);
  assert.equal(root.classList.contains("is-sequence"), false);
  assert.equal(q(".h3ps-tabline").hidden, false);
  assert.equal(toggle.parentElement, toolbar);
  assert.equal(save.nextElementSibling, copy);

  // Music has no History tools, so the workspace drops the class.
  await workspace.activate("music");
  await f.flush();
  assert.equal(book.space, "music");
  assert.equal(root.classList.contains("has-history-tools"), false);
  assert.equal(q(".h3ps-tabline").hidden, true);
});

test("a busy Sequence run blocks workspace switching, disables controls and still records one Recent entry", async t => {
  const state = newSequence();
  state.brief = "Busy run brief";
  let runCall = null;
  const run = (payload, emit) => new Promise(resolve => { runCall = { payload, emit, resolve }; });
  const f = await writerWorkspaceFixture(t, { sequenceState: state, run });
  const { root, studio, workspace, sequence, syncModeAvailability } = f;
  const book = f.book;
  const q = selector => root.querySelector(selector);
  const modeButtons = Array.from(root.querySelectorAll("[data-mode]"));
  const workspaceButtons = Array.from(root.querySelectorAll("[data-workspace]"));
  assert.ok(modeButtons.length && workspaceButtons.length);
  assert.equal(sequence.active, false);
  assert.ok(modeButtons.every(button => !button.disabled));
  assert.ok(workspaceButtons.every(button => !button.disabled));

  // Single -> Sequence is refused while a Writer request or queue is busy.
  studio.requestBusy = true;
  syncModeAvailability();
  assert.ok(modeButtons.every(button => button.disabled));
  assert.ok(workspaceButtons.every(button => button.disabled));
  f.click('[data-seq-action="sequence"]');
  assert.equal(sequence.active, false);
  assert.equal(q("[data-seq-selector]").textContent, "Single");
  studio.requestBusy = false;
  syncModeAvailability();
  assert.ok(modeButtons.every(button => !button.disabled));
  assert.ok(workspaceButtons.every(button => !button.disabled));

  f.click('[data-seq-action="sequence"]');
  await f.flush();
  assert.equal(sequence.active, true);
  assert.equal(q(".h3ps-tabline").hidden, true);

  // A real Sequence run: busyChanged -> host.busy -> studio.requestBusy.
  const operation = sequence.controller.start("missing");
  assert.equal(sequence.controller.busy, true);
  assert.equal(studio.requestBusy, true);
  for (let i = 0; i < 20 && !runCall; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(runCall, "Sequence run must start");
  assert.ok(modeButtons.every(button => button.disabled));
  assert.ok(workspaceButtons.every(button => button.disabled));
  assert.equal(q(".h3ps-tabline").hidden, true);

  // Sequence -> Single is refused while the run is busy: the selector cannot
  // leave Sequence or cancel the in-flight request.
  q("[data-seq-selector-caret]").click();
  assert.equal(q(".h3ps-sequence-selector .h3ps-clear-menu").hidden, false);
  f.click('[data-seq-action="single"]');
  assert.equal(sequence.active, true);
  assert.equal(q("[data-seq-selector]").textContent, "Sequence");
  assert.equal(sequence.controller.busy, true);
  assert.equal(studio.requestBusy, true);
  assert.deepEqual(f.cancels, []);

  // Workspace switches go through writer_workspace.ready() and are refused.
  const space = book.space, activeTab = book.groups.video.active;
  assert.equal(await workspace.activate("image"), undefined);
  assert.equal(book.space, space);
  assert.equal(book.groups.video.active, activeTab);
  assert.equal(q("[data-toast-title]").textContent, "Please wait");

  // Complete the run while requestBusy is still held: the refused Single
  // click kept the run active, and settled records the Recent entry before
  // busyChanged(false) clears the request state.
  runCall.emit({ type:"chunk", operation_id:runCall.payload.operation_id,
    chunk_id:sequence.state.chunks[0].id, prompt:"Busy run finished prompt" });
  runCall.resolve();
  await operation;
  assert.equal(studio.requestBusy, false);
  assert.equal(sequence.active, true);
  assert.equal(book.space, "video");
  assert.equal(book.recent.length, 1);
  assert.equal(book.recent[0].type, "sequence");
  assert.equal(book.recent[0].name, "Workspace sequence");
  assert.equal(book.recent[0].brief, "Busy run brief");
  assert.equal(book.recent[0].sequence.chunks[0].prompt, "Busy run finished prompt");
  assert.equal(f.notifications.at(-1), "Sequence generation finished.");
  assert.ok(modeButtons.every(button => !button.disabled));
  assert.ok(workspaceButtons.every(button => !button.disabled));

  // The single-queue and request flags feed the same host busy guard.
  assert.equal(sequenceHostBusy({ requestBusy:true, book:{ queue:{ busy:false } } }), true);
  assert.equal(sequenceHostBusy({ requestBusy:false, book:{ queue:{ busy:true } } }), true);
  assert.equal(sequenceHostBusy({ requestBusy:false, book:{ queue:{ busy:false } } }), false);
  assert.equal(sequenceHostBusy({ requestBusy:false }), false);
});

test("Actions -> Load text draft imports a Sequence draft with range, directives and remapped anchors", async t => {
  const source = newSequence();
  addChunk(source);
  source.brief = "Draft brief";
  source.durationRange = { min:3, max:9 };
  source.defaultDuration = 7;
  source.chunks[0].duration = 4;
  source.chunks[0].instruction = "Opening direction";
  source.chunks[0].prompt = "Opening draft prompt";
  source.chunks[1].duration = 8;
  source.chunks[1].instruction = "Second direction";
  source.chunks[1].prompt = "Second draft prompt";
  source.chunks[1].directives = [{ type:"start_anchor", target:source.chunks[0].id }, { type:"camera" }, { type:"end_hold" }];
  const sourceText = JSON.stringify(draftFile("sequence", source, []), null, 2);
  const sourceIds = source.chunks.map(chunk => chunk.id);
  const f = await writerWorkspaceFixture(t);
  const { root, studio, workspace, sequence } = f;
  const book = f.book;
  assert.ok(draftWiringStart > 0 && draftWiringEnd > draftWiringStart, "main.js draft import wiring must be extractable");
  assert.ok(loadDraftStart > 0 && loadDraftEnd > loadDraftStart, "main.js loadTextDraft must be extractable");
  const loadTextDraft = new Function("studio","clearMedia","setGenerationState","showToast",
    mainSource.slice(loadDraftStart, loadDraftEnd) + "; return loadTextDraft;")(studio, async () => true, () => {}, f.toast);
  const draftInput = new Function("root","studio","parseDraft","showToast","loadTextDraft","setClearMenuOpen",
    mainSource.slice(draftWiringStart, draftWiringEnd) + '; return root.querySelector("[data-draft-file]");'
  )(root, studio, parseDraft, f.toast, loadTextDraft, () => {});
  draftInput.files = [new f.win.File([sourceText], "sequence-draft.json", { type:"application/json" })];
  // A headless browser cannot show the file picker; opening it selects the file.
  draftInput.click = () => draftInput.dispatchEvent(new f.win.Event("change"));
  root.querySelector("[data-draft-load]").click();
  await f.waitFor(() => f.toasts.some(notice => notice.title === "Load text draft?"), "draft confirmation toast");
  const confirmation = f.toasts.findLast(notice => notice.title === "Load text draft?");
  assert.equal(confirmation.action?.label, "Load draft");
  const actionButton = root.querySelector("[data-toast-action]");
  assert.equal(actionButton.hidden, false);
  assert.equal(actionButton.textContent, "Load draft");
  assert.equal(sequence.active, false);
  assert.equal(book.groups.video.tabs.length, 1);

  actionButton.click();
  await f.waitFor(() => f.toasts.some(notice => notice.title === "Opened in a new tab"), "draft import toast");
  await f.flush();
  assert.equal(sequence.active, true);
  assert.equal(book.groups.video.tabs.length, 2);
  const imported = currentWork(book);
  assert.notEqual(imported.id, book.groups.video.tabs[0].id);
  assert.equal(book.groups.video.active, imported.id);
  assert.equal(imported.inSequence, true);
  const state = sequence.state;
  assert.equal(state.brief, "Draft brief");
  assert.deepEqual(state.durationRange, { min:3, max:9 });
  assert.equal(state.defaultDuration, 7);
  assert.deepEqual(state.chunks.map(chunk => chunk.duration), [4, 8]);
  assert.deepEqual(state.chunks.map(chunk => chunk.prompt), ["Opening draft prompt", "Second draft prompt"]);
  assert.deepEqual(state.chunks.map(chunk => chunk.instruction), ["Opening direction", "Second direction"]);
  assert.deepEqual(state.chunks[0].directives, []);
  assert.deepEqual(state.chunks[1].directives.map(directive => directive.type), ["start_anchor", "camera", "end_hold"]);
  assert.equal(state.chunks[1].directives[0].target, state.chunks[0].id);
  assert.notEqual(state.chunks[1].directives[0].target, sourceIds[0]);
  assert.ok(state.chunks.every(chunk => !sourceIds.includes(chunk.id)), "chunk ids must be regenerated");
  assert.deepEqual(imported.sequence, state);
  const opened = f.toasts.findLast(notice => notice.title === "Opened in a new tab");
  assert.match(opened.message, /Media is not included/);
});
