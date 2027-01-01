import { promptHighlightMarkup, createPromptMirrorHighlighter } from "./prompt_highlights.js";
import { loadSequence, saveSequence, addChunk, deleteChunk, timeline, effectiveMedia, aggregate, duration, MAX_CHUNK_DURATION, sequenceInstructionDefault, setSequenceFormat, revisePrompt, assignReference, removeReference, reconcileMedia, syncChunkLabels, missingReference, applyDurationRange, normalizeDurationRange, normalizeSequence, directiveConflict, instructionConflicts, addDirective, removeDirective, DIRECTIVE_TYPES } from "./sequence_state.js";
import { createSequenceController } from "./sequence_controller.js";
import { DEFAULT_OUTLINE_INSTRUCTIONS, OUTLINE_MAX_SCENES, OUTLINE_MIN_SCENES, applyOutlineReview, normalizeAutomation, planBlockReason, resolvedReviewDuration, reviewFromOutline, reviewWarning } from "./sequence_outline.js";
import { mediaVisualDescriptor } from "./media_visual.js";
import { fitTextarea, formatChoiceMarkup, generationButtonMarkup, aspectRatioMarkup, bindAspectRatio, splitMenuMarkup, setSplitMenuOpen, copyButtonMarkup } from "./writer_controls.js";

export const displaySeparator = value => value.replace(/\\/g,"\\\\").replace(/\n/g,"\\n").replace(/\r/g,"\\r").replace(/\t/g,"\\t");
export const parseSeparator = value => value.replace(/\\([\\nrt])/g,(_, char)=>({n:"\n",r:"\r",t:"\t","\\":"\\"}[char]));

const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const button = (action, label, extra = "") => `<button type="button" class="h3ps-text-button" data-seq-action="${action}" ${extra}>${label}</button>`;
const paths = { undo:'<path d="M9 5 4 10l5 5M4 10h9a6 6 0 0 1 6 6v3"/>', redo:'<path d="m15 5 5 5-5 5m5-5h-9a6 6 0 0 0-6 6v3"/>', reader:'<path d="M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3zM12 6v15"/>', minus:'<path d="M5 12h14"/>', plus:'<path d="M5 12h14M12 5v14"/>' };
const DIRECTIVE_LABELS = { start_anchor:"Opens on the last frame of scene", camera:"Static camera", shots:"Single continuous shot", dialogue:"No spoken dialogue", music:"No non-diegetic music", text:"No on-screen text", end_hold:"End on held pose" };
const rangeOptions = Array.from({length: MAX_CHUNK_DURATION}, (_, index) => `<option value="${index + 1}">${index + 1}s</option>`).join("");
const directiveMarkup = () => DIRECTIVE_TYPES.map(type => type === "start_anchor"
  ? `<span class="h3ps-sequence-directive h3ps-sequence-anchor"><label><input type="checkbox" data-seq-directive="start_anchor" aria-label="${DIRECTIVE_LABELS.start_anchor}"><span>${DIRECTIVE_LABELS.start_anchor}</span></label><select data-seq-directive-anchor aria-label="Earlier scene for the opening anchor"></select></span>`
  : `<label class="h3ps-sequence-directive"><input type="checkbox" data-seq-directive="${type}" aria-label="${DIRECTIVE_LABELS[type]}"><span>${DIRECTIVE_LABELS[type]}</span></label>`).join("");

export function createSequenceWorkspace(host) {
  const { root } = host, state = loadSequence(host.storage);
  const highlights = createPromptMirrorHighlighter(root.ownerDocument);
  let enabled = false, reader = false, selection = null, activeTarget = null;
  let outlineReview = null, reviewBuilt = null, planningOutline = false;
  let reviewRows = [];
  const chunks = new Map(), refineDrafts = new Map(), promptCarets = new Map();
  const svg = name => paths[name] ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>` : host.icon(name,15);
  const iconButton = (action, label, name, extra = "") => `<button type="button" class="h3ps-icon-button" data-seq-action="${action}" title="${label}" aria-label="${label}" ${extra}>${svg(name)}</button>`;
  const generateButton = document.createElement("button");
  generateButton.type = "button"; generateButton.className = "h3ps-primary-button"; generateButton.dataset.seqGenerate = "";
  root.querySelector("[data-generate]").after(generateButton);
  const selector = document.createElement("div");
  selector.className = "h3ps-clear-control h3ps-sequence-selector";
  selector.innerHTML = splitMenuMarkup(host.icon, {label:"Single", primary:"data-seq-selector", toggle:"data-seq-selector-caret", menu:"data-seq-menu", ariaLabel:"Writer workspace", contents:`${button("single","<strong>Single</strong><small>DEFAULT H3</small>")}${button("sequence","<strong>Sequence</strong><small>CHUNKED PROMPTS</small>")}`});
  root.querySelector(".h3ps-section-actions").prepend(selector);
  const left = document.createElement("div"); left.className = "h3ps-sequence-inputs";
  left.innerHTML = `<div class="h3ps-control-grid"><label class="h3ps-field h3ps-duration-field" title="Applies to the next Add chunk; existing chunks keep their durations"><span>New chunk duration <b data-seq-default-label></b></span><div><input type="range" min="1" max="${MAX_CHUNK_DURATION}" step="1" data-seq-default><i></i></div></label><div class="h3ps-field h3ps-duration-range-field" title="Clamps every chunk duration, the new chunk slider and the chunk steppers"><span>Chunk duration range</span><div class="h3ps-duration-range"><label><span>Min</span><select data-seq-range-min aria-label="Minimum chunk duration">${rangeOptions}</select></label><span aria-hidden="true">–</span><label><span>Max</span><select data-seq-range-max aria-label="Maximum chunk duration">${rangeOptions}</select></label></div></div>${aspectRatioMarkup(host.icon,"sequence-aspect")}</div>
    <section class="h3ps-sequence-media"><strong title="Add a first frame, last frame, or references to guide the sequence. In the Creative Brief, refer to them as first frame, last frame, or reference 1; inside chunks, use the shown &lt;Picture N&gt; tag.">Sequence media</strong><div data-seq-global-media></div></section>
    <label class="h3ps-brief"><span><strong>Creative brief</strong><small>Describe the whole sequence, including absolute times</small></span><textarea spellcheck="false" data-seq-brief placeholder="At around 15 seconds she stands up…"></textarea><small class="h3ps-char-count" data-seq-brief-count></small></label>
    <section class="h3ps-music-system-prompt"><button type="button" class="h3ps-music-system-prompt-toggle" data-seq-action="instructions" aria-expanded="false"><strong>Sequence Instructions</strong><span>${host.icon("chevron",12)}</span></button><div data-seq-instructions-panel hidden><div class="h3ps-system-prompt-panel"><textarea spellcheck="false" maxlength="32000" data-seq-instructions aria-label="Sequence Instructions"></textarea><footer class="h3ps-sequence-instructions-footer">${formatChoiceMarkup("Sequence output format",[["format-official","Official"],["format-compact","Compact"]],"format-"+state.outputFormat)}${button("reset", "Restore default")}</footer></div><small class="h3ps-sequence-contract-hint" data-seq-contract></small></div></section>
    <section class="h3ps-music-system-prompt h3ps-outline-instructions"><button type="button" class="h3ps-music-system-prompt-toggle" data-seq-action="outline-instructions" aria-expanded="false"><strong>Outline Instructions</strong><span>${host.icon("chevron",12)}</span></button><div data-seq-outline-instructions-panel hidden><div class="h3ps-system-prompt-panel"><textarea spellcheck="false" maxlength="32000" data-seq-outline-instructions aria-label="Outline Instructions"></textarea><footer class="h3ps-sequence-instructions-footer">${button("outline-reset","Restore default")}</footer></div><small class="h3ps-sequence-contract-hint">Used only when AI plans the storyboard. Sequence Instructions and the generated prompts are unaffected.</small></div></section>
    <section class="h3ps-music-system-prompt h3ps-storyboard"><button type="button" class="h3ps-music-system-prompt-toggle" data-seq-action="storyboard" aria-expanded="false"><strong>Storyboard</strong><span>${host.icon("chevron",12)}</span></button><div data-seq-storyboard-panel hidden><div class="h3ps-storyboard-panel"><div class="h3ps-storyboard-controls"><label class="h3ps-field"><span>Scene structure</span><select data-outline-structure aria-label="Storyboard scene structure"><option value="keep">Keep current scenes</option><option value="exact">AI chooses an exact count</option><option value="range">AI chooses a range</option></select></label><label class="h3ps-field h3ps-outline-count-field"><span>Scene count</span><input type="number" data-outline-count min="1" max="12" step="1" aria-label="Storyboard scene count"></label><label class="h3ps-field h3ps-outline-min-field"><span>Minimum scenes</span><input type="number" data-outline-min min="1" max="12" step="1" aria-label="Storyboard minimum scenes"></label><label class="h3ps-field h3ps-outline-max-field"><span>Maximum scenes</span><input type="number" data-outline-max min="1" max="12" step="1" aria-label="Storyboard maximum scenes"></label></div><div class="h3ps-storyboard-toggles"><label class="h3ps-sequence-directive"><input type="checkbox" data-outline-durations><span>AI durations</span></label><label class="h3ps-sequence-directive"><input type="checkbox" data-outline-directions><span>AI scene directions</span></label></div><small class="h3ps-outline-hint">Kept scenes are fixed: a chunk with a prompt, or a locked chunk. Lock a chunk to keep its direction. AI durations and new scene durations use the Chunk duration range.</small><p class="h3ps-sequence-notice h3ps-outline-blocker" data-outline-blocker hidden></p><div class="h3ps-outline-plan-row"><button type="button" class="h3ps-secondary-button" data-seq-action="outline-plan">Plan storyboard</button><small class="h3ps-sequence-progress" data-outline-status role="status" aria-live="polite"></small></div><section class="h3ps-outline-review" data-outline-review hidden aria-label="Storyboard review"><header><strong>Review storyboard</strong><small data-outline-total></small></header><div class="h3ps-outline-scenes" data-outline-scenes></div><p class="h3ps-sequence-notice h3ps-outline-warning" data-outline-warning hidden></p><div class="h3ps-outline-actions">${button("outline-apply", "Apply to sequence")}${button("outline-regenerate", "Regenerate")}${button("outline-discard", "Discard")}</div></section></div></div></section>`;
  root.querySelector("[data-video-inputs]").append(left);
  left.querySelector("[data-seq-brief]").value = state.brief;
  left.querySelector("[data-seq-instructions]").value = state.instructions;
  left.querySelector("[data-seq-outline-instructions]").value = state.outlineInstructions;
  left.querySelector("[data-seq-default]").value = state.defaultDuration;
  const aspectControl = bindAspectRatio(left.querySelector(".h3ps-choice"), state.aspectRatio, value => { state.aspectRatio = value; persist(); });
  const right = document.createElement("section"); right.className = "h3ps-sequence-output"; right.setAttribute("aria-label","Generated sequence");
  right.innerHTML = `<header><strong>Generated sequence</strong><span data-seq-count></span>${iconButton("reader","Reader","reader",'aria-pressed="false"')}${copyButtonMarkup(host.icon,'data-seq-action="copy-all" title="Copy all prompts" aria-label="Copy all prompts"', "", true)}</header><section class="h3ps-sequence-copy-format" data-seq-copy-format hidden aria-label="Copy format">
    <div class="h3ps-sequence-copy-options"><span>Copy format</span>${formatChoiceMarkup("Copy format",[["copy-default","Default"],["copy-custom","Custom"]],"copy-default")}<small data-seq-copy-default>Prompts only</small></div>
    <div class="h3ps-sequence-copy-editor" data-seq-copy-custom hidden><div class="h3ps-sequence-copy-heading"><span>Shape your copied text</span>${button("copy-reset","Reset")}</div>
      <div class="h3ps-sequence-copy-examples" aria-label="Format examples">${button("copy-divider","Divider")}${button("copy-times","Time ranges")}${button("copy-numbered","Numbered")}${button("copy-chapters","Chapters")}</div>
      <label class="h3ps-field"><span>For each chunk</span><textarea spellcheck="false" data-seq-copy-template maxlength="8000" rows="2" spellcheck="false" aria-label="Chunk template"></textarea></label>
      <label class="h3ps-field"><span>Between chunks <small>Use \\n for a line break</small></span><input type="text" data-seq-copy-separator maxlength="2000" spellcheck="false" aria-label="Between chunks" placeholder="Nothing added"></label>
      <small class="h3ps-sequence-copy-tokens">{prompt} <span>text</span> · {index} <span>number</span> · {start} / {end} / {duration} <span>seconds</span></small>
    </div>
    </section><pre class="h3ps-sequence-reader-text" data-seq-copy-preview hidden></pre><small class="h3ps-sequence-progress" data-seq-progress role="status"></small><p class="h3ps-sequence-notice" data-seq-notice role="status" aria-live="polite" hidden></p><div class="h3ps-sequence-chunks"></div><div class="h3ps-sequence-add" data-seq-chrome><button type="button" class="h3ps-secondary-button" data-seq-action="add">${svg("plus")} Add chunk</button></div>`;
  root.querySelector(".h3ps-workspace").append(right);
  right.querySelector("[data-seq-copy-template]").value=state.copyFormat.template;
  right.querySelector("[data-seq-copy-separator]").value=displaySeparator(state.copyFormat.separator);
  const persist = () => { try { if (host.ownsWorkspace) host.onPersist?.(); else saveSequence(host.storage,state); } catch(e) { host.error(e); } };
  const showNotice = message => { const notice=right.querySelector("[data-seq-notice]"); if(!notice) return; notice.textContent=message || ""; notice.hidden=!message; };
  const earlierIds = chunk => { const index=state.chunks.findIndex(item=>item.id===chunk.id); return index>0 ? state.chunks.slice(0,index).map(item=>item.id) : []; };
  const conflictError = (type, conflict) => new Error(`${DIRECTIVE_LABELS[type] || type} (${type}) conflicts with this chunk's direction, which requests ${conflict.category}: "${conflict.phrase}".`);
  let labels;
  function syncMedia() {
    const assets = host.assets();
    const removed = reconcileMedia(state, assets);
    labels = syncChunkLabels(state, assets, labels, (id, remap) => {
      const field = chunks.get(id)?.querySelector("[data-seq-refine-instruction]");
      if (field) field.value = remap(field.value);
    });
    return removed;
  }
  const changed = () => { syncMedia(); persist(); render(); };
  const controller = createSequenceController({state, snapshot:host.snapshot, prepare:host.prepare, run:host.run, cancel:host.cancel,
    changed, progressChanged:render, error:host.error, settled:host.settled, busyChanged(busy) { if(busy) selection=null; host.busy(busy); left.inert=busy; render(); } });
  function fit(editor) {
    if (!editor || editor.closest("[hidden]")) return;
    fitTextarea(editor, editor.matches("[data-seq-copy-template]") ? 56 : editor.matches("[data-outline-instruction]") ? 64 : editor.value ? 90 : 52);
  }
  function updateAutomation(el) {
    const current = normalizeAutomation(state.automation), field = selector => left.querySelector(selector);
    const clamp = (value, fallback) => {
      if (value === "" || value === null || value === undefined) return fallback;
      const number = Number(value);
      return Number.isFinite(number) ? Math.max(OUTLINE_MIN_SCENES, Math.min(OUTLINE_MAX_SCENES, Math.round(number))) : fallback;
    };
    const structure = field("[data-outline-structure]").value;
    const next = {
      structure: ["keep", "exact", "range"].includes(structure) ? structure : current.structure,
      count: clamp(field("[data-outline-count]").value, current.count),
      min: clamp(field("[data-outline-min]").value, current.min),
      max: clamp(field("[data-outline-max]").value, current.max),
      durations: field("[data-outline-durations]").checked,
      directions: field("[data-outline-directions]").checked,
    };
    if (next.min > next.max) {
      if (el?.matches?.("[data-outline-min]")) next.max = next.min;
      else if (el?.matches?.("[data-outline-max]")) next.min = next.max;
      else { const low = Math.min(next.min, next.max), high = Math.max(next.min, next.max); next.min = low; next.max = high; }
    }
    state.automation = normalizeAutomation(next);
    persist();
    render();
  }
  function syncOutline() {
    const automation = normalizeAutomation(state.automation), field = selector => left.querySelector(selector);
    const structure = field("[data-outline-structure]");
    structure.value = automation.structure;
    structure.disabled = controller.busy;
    for (const [selector, visible, value] of [
      ["[data-outline-count]", automation.structure === "exact", automation.count],
      ["[data-outline-min]", automation.structure === "range", automation.min],
      ["[data-outline-max]", automation.structure === "range", automation.max],
    ]) {
      const input = field(selector);
      input.hidden = !visible;
      const container = input.closest(".h3ps-field");
      if (container) container.hidden = !visible;
      if (input.value !== String(value)) input.value = String(value);
      input.disabled = controller.busy;
    }
    for (const [selector, checked] of [["[data-outline-durations]", automation.durations], ["[data-outline-directions]", automation.directions]]) {
      const box = field(selector);
      box.checked = checked;
      box.disabled = controller.busy;
    }
    const outlineInstructions = field("[data-seq-outline-instructions]");
    const text = typeof state.outlineInstructions === "string" ? state.outlineInstructions : DEFAULT_OUTLINE_INSTRUCTIONS;
    if (outlineInstructions.value !== text) outlineInstructions.value = text;
    const reason = planBlockReason(state);
    const blocker = field("[data-outline-blocker]");
    blocker.textContent = reason || "";
    blocker.hidden = !reason;
    field('[data-seq-action="outline-plan"]').disabled = controller.busy || !!reason;
    field("[data-outline-status]").textContent = planningOutline ? controller.phase : "";
    syncOutlineReview(reason);
  }
  function buildReview() {
    const list = left.querySelector("[data-outline-scenes]");
    list.replaceChildren();
    reviewRows = [];
    if (!outlineReview) return;
    const range = normalizeDurationRange(state.durationRange);
    outlineReview.durationRange = range;
    (Array.isArray(outlineReview.scenes) ? outlineReview.scenes : []).forEach((scene, index) => {
      const row = document.createElement("div");
      row.className = `h3ps-outline-scene ${scene.keep ? "is-keep" : "is-new"}`;
      row.dataset.outlineScene = "";
      row.dataset.outlineIndex = String(index);
      if (scene.keep) {
        row.innerHTML = `<header><span class="h3ps-outline-keep" data-outline-keep>KEEP</span><strong data-outline-label></strong><small data-outline-read-duration></small></header><p class="h3ps-outline-read-instruction" data-outline-read-instruction></p>`;
      } else {
        row.innerHTML = `<header><strong data-outline-label></strong><label class="h3ps-outline-duration-field"><span>Seconds</span><input type="number" data-outline-duration step="1" min="${range.min}" max="${range.max}" aria-label="Scene ${index + 1} duration"></label></header><textarea spellcheck="false" data-outline-instruction placeholder="Optional scene direction…" aria-label="Scene ${index + 1} direction"></textarea>`;
      }
      list.append(row);
      reviewRows.push({ scene, row });
    });
  }
  function syncOutlineReview(reason) {
    const box = left.querySelector("[data-outline-review]");
    if (reviewBuilt !== outlineReview) { buildReview(); reviewBuilt = outlineReview; }
    const hasReview = !!outlineReview;
    box.hidden = !hasReview;
    const warningBox = box.querySelector("[data-outline-warning]");
    if (hasReview) {
      const range = normalizeDurationRange(state.durationRange);
      outlineReview.durationRange = range;
      outlineReview.scenes.forEach(scene => {
        if (!scene?.keep && Number.isInteger(scene?.duration)) {
          scene.duration = Math.max(range.min, Math.min(range.max, scene.duration));
        }
      });
      const chunksById = new Map(state.chunks.map((chunk, index) => [chunk.id, { chunk, index }]));
      reviewRows.forEach(({ scene, row }, index) => {
        const label = row.querySelector("[data-outline-label]");
        if (scene.keep) {
          const found = chunksById.get(scene.keepId);
          label.textContent = found ? `Keeps current scene ${found.index + 1}` : "Keeps a current scene";
          row.querySelector("[data-outline-read-duration]").textContent = `${found ? found.chunk.duration : scene.duration}s`;
          const direction = found ? found.chunk.instruction : scene.instruction;
          row.querySelector("[data-outline-read-instruction]").textContent = direction || "No direction";
        } else {
          label.textContent = `New scene ${index + 1}`;
          const seconds = resolvedReviewDuration(state, outlineReview, scene, index);
          const durationInput = row.querySelector("[data-outline-duration]");
          durationInput.min = String(range.min); durationInput.max = String(range.max);
          durationInput.disabled = controller.busy;
          if (durationInput.value !== String(seconds)) durationInput.value = String(seconds);
          const instructionInput = row.querySelector("[data-outline-instruction]");
          instructionInput.disabled = controller.busy;
          if (instructionInput.value !== scene.instruction) instructionInput.value = scene.instruction;
        }
      });
      const warning = reviewWarning(state, outlineReview);
      warningBox.textContent = warning.message;
      warningBox.hidden = !warning.message;
      const total = outlineReview.scenes.reduce((sum, scene, index) => {
        const seconds = resolvedReviewDuration(state, outlineReview, scene, index);
        return sum + (Number.isFinite(seconds) ? seconds : 0);
      }, 0);
      box.querySelector("[data-outline-total]").textContent = `${outlineReview.scenes.length} scene${outlineReview.scenes.length === 1 ? "" : "s"} · ${total}s total`
        + (Number.isFinite(outlineReview.requiredSeconds) ? ` · must cover ${outlineReview.requiredSeconds}s` : "");
    } else {
      warningBox.textContent = "";
      warningBox.hidden = true;
    }
    box.querySelector('[data-seq-action="outline-apply"]').disabled = controller.busy || !hasReview;
    box.querySelector('[data-seq-action="outline-regenerate"]').disabled = controller.busy || !hasReview || !!reason;
    box.querySelector('[data-seq-action="outline-discard"]').disabled = controller.busy || !hasReview;
  }
  function reviewEntry(el) {
    const row = el.closest("[data-outline-scene]");
    return row ? reviewRows.find(entry => entry.row === row) || null : null;
  }
  function updateReviewDuration(el) {
    const entry = reviewEntry(el);
    if (!entry || entry.scene.keep || !outlineReview) return;
    const range = normalizeDurationRange(state.durationRange);
    const raw = Number(el.value);
    const next = el.value !== "" && Number.isFinite(raw) ? Math.round(raw) : entry.scene.duration;
    entry.scene.duration = Number.isFinite(next)
      ? Math.max(range.min, Math.min(range.max, next))
      : range.min;
    entry.scene.durationEdited = true;
    el.value = String(entry.scene.duration);
    render();
  }
  function updateReviewInstruction(el) {
    const entry = reviewEntry(el);
    if (!entry || entry.scene.keep) return;
    entry.scene.instruction = el.value;
  }
  async function runOutlinePlan() {
    if (controller.busy || planBlockReason(state)) return;
    planningOutline = true;
    render();
    let outline = null;
    try { outline = await controller.planOutline(); }
    finally { planningOutline = false; }
    if (outline) outlineReview = reviewFromOutline(state, outline);
    render();
  }
  function sync() {
    left.querySelector("[data-seq-brief-count]").textContent=`${state.brief.length.toLocaleString()} characters`;
    root.classList.toggle("is-sequence",enabled); root.classList.toggle("is-sequence-reader",enabled && reader);
    root.classList.toggle("is-sequence-selecting",enabled && !!selection);
    left.hidden=right.hidden=!enabled;
    selector.querySelector("[data-seq-selector]").textContent=enabled ? "Sequence" : "Single";
    generateButton.hidden=!enabled;
    const markup=generationButtonMarkup(host.icon,controller.busy,primaryAction()==="all" ? "Regenerate sequence" : "Generate sequence");
    setMarkup(generateButton,markup);
    generateButton.classList.toggle("is-cancel",controller.busy);
    generateButton.disabled=false;
    const range=normalizeDurationRange(state.durationRange), slider=left.querySelector("[data-seq-default]");
    left.querySelector("[data-seq-default-label]").textContent=`${state.defaultDuration}s`;
    slider.min=String(range.min); slider.max=String(range.max); slider.step="1"; slider.value=String(state.defaultDuration);
    slider.style.setProperty("--h3ps-range",`${range.max===range.min?100:(state.defaultDuration-range.min)/(range.max-range.min)*100}%`);
    left.querySelector("[data-seq-range-min]").value=String(range.min);
    left.querySelector("[data-seq-range-max]").value=String(range.max);
    left.querySelectorAll('[data-seq-action^="format-"]').forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.seqAction==="format-"+state.outputFormat)));
    left.querySelector('[data-seq-contract]').textContent=(state.outputFormat==="compact"
      ? "Compact writes standalone natural-language video descriptions followed by overall_soundscape and non_diegetic_music. Media roles and local timing still apply. "
      : "Official writes full standalone MiniMax H3 prompts using the Base guide or Reference guide for the effective media. ")
      + "Multi-chunk generation uses one internal semantic planning call, then one generation call per requested chunk. Continuity comes from current neighboring prompts. Format issues get at most one correction. Previous versions stay in Undo.";
    syncSelection();
    syncOutline();
    right.querySelector("[data-seq-copy-format]").hidden=!reader;
    right.querySelector("[data-seq-copy-format]").inert=controller.busy;
    const custom=state.copyFormat.format==="custom", preview=reader && custom && !state.chunks.some(c=>c.attention || missingReference(c.prompt) || missingReference(c.instruction));
    right.querySelector("[data-seq-copy-custom]").hidden=!custom;
    right.querySelector("[data-seq-copy-default]").hidden=custom;
    right.querySelector("[data-seq-copy-preview]").hidden=!preview;
    right.querySelector("[data-seq-copy-preview]").textContent=reader && custom ? aggregate(state) : "";
    right.querySelector(".h3ps-sequence-chunks").hidden=preview;
    right.querySelector('[data-seq-action="copy-default"]').setAttribute("aria-pressed",String(!custom));
    right.querySelector('[data-seq-action="copy-custom"]').setAttribute("aria-pressed",String(custom));
    right.querySelector('[data-seq-action="reader"]').setAttribute("aria-pressed",String(reader));
    right.querySelector('[data-seq-action="reader"]').disabled=controller.busy;
    right.querySelector('[data-seq-action="copy-all"]').disabled=!state.chunks.some(c=>c.prompt.trim());
  }
  const primaryAction = () => state.chunks.every(c=>c.prompt.trim() && !c.attention) ? "all" : "missing";
  function setReader(value) { reader=value; selection=null; activeTarget=null; render(); }
  function syncSelection() {
    let found=false;
    root.querySelectorAll("[data-seq-slot]").forEach(el=>{
      const target=slotTarget(el), active=enabled && !!selection && target.key===selection.key && target.chunk===selection.chunk && target.previous===selection.previous;
      el.classList.toggle("is-selecting",active);
      const cancel=el.querySelector('[data-seq-action="selection-cancel"]');if(cancel) cancel.hidden=!active;
      const add=el.querySelector('[data-seq-action="select-media"]');if(add) add.setAttribute("aria-pressed",String(active));
      found ||= active;
    });
    if(!found) selection=null;
    root.classList.toggle("is-sequence-selecting",!!selection);
    root.querySelectorAll('[data-h3ps-media] [data-asset-id]').forEach(card=>{
      const asset=host.assets().find(a=>a.id===card.dataset.assetId);
      card.classList.toggle("is-sequence-selectable",!!selection && !!asset && asset.status!=="needs_edit" && (selection.key==="references" || asset.type==="image"));
    });
  }
  function setEnabled(value) {
    if(value===enabled || (!enabled && host.isBusy())) return;
    if(!value) { controller.leave(); outlineReview=null; planningOutline=false; }
    enabled=value; reader=false; selection=null; activeTarget=null;
    if(enabled && syncMedia()) persist();
    render(); host.refresh();
  }
  function slot(key, assetId = "", tag = "", chunkId = "", editable = true) {
    const asset=host.assets().find(a=>a.id===assetId), src=asset?.preview_url || (asset ? mediaVisualDescriptor(asset)?.src : null);
    const label=asset ? tag || {image:"Image",video:"Video",audio:"Audio"}[asset.type] : "Add media";
    const insertable=!!asset && !!chunkId;
    const element=asset && !insertable ? "span" : "button";
    const identity=`data-key="${key}" data-asset="${escape(assetId)}" data-slot-chunk="${escape(chunkId)}"`;
    return `<span class="h3ps-sequence-slot" ${editable ? "data-seq-slot" : "data-seq-anchor"} ${identity}><${element} ${insertable ? 'type="button" data-seq-action="insert-media"' : asset ? "" : 'type="button" data-seq-action="select-media" aria-pressed="false"'} class="h3ps-add-asset" title="${escape(asset ? asset.filename || label : 'Choose from Media Store or drop media here')}" ${asset ? "" : `aria-label="Add ${key === 'references' ? 'reference' : key + ' frame'}"`}>${asset ? src ? `<img src="${escape(src)}" alt="">` : svg(asset.type === "audio" ? "audio" : "image") : svg("plus")}<span>${escape(label)}</span></${element}>${asset && editable ? iconButton("remove-media","Remove media from here","close") : !asset ? button("selection-cancel","Cancel","hidden") : ""}</span>`;
  }
  function setMarkup(el, markup) { if(el._sequenceMarkup!==markup) { el.innerHTML=markup; el._sequenceMarkup=markup; } }
  function chunkElement(c) {
    const section=document.createElement("section"); section.className="h3ps-sequence-chunk"; section.dataset.chunk=c.id;
    section.innerHTML=`<header><strong data-seq-heading></strong><small class="h3ps-sequence-progress" data-seq-status role="status"></small><details class="h3ps-sequence-attention" data-seq-attention hidden><summary aria-label="Prompt needs attention" aria-describedby="h3ps-seq-help-${escape(c.id)}" title="Chunk needs review"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v5m0 3v1"/></svg></summary><div><strong data-seq-issue></strong><p data-seq-help id="h3ps-seq-help-${escape(c.id)}"></p></div></details><button type="button" class="h3ps-text-button h3ps-sequence-lock" data-seq-lock data-seq-chrome aria-pressed="false" title="Keep this scene when an AI storyboard is applied" aria-label="Keep this scene in AI storyboards">Keep</button><div class="h3ps-sequence-duration" data-seq-chrome>${iconButton("decrease","Shorten chunk by one second","minus")}<span data-seq-duration></span>${iconButton("increase","Lengthen chunk by one second","plus")}</div>${iconButton("delete","Delete chunk","close",'data-seq-chrome')}</header>
      <input spellcheck="false" class="h3ps-sequence-instruction" data-seq-instruction data-seq-chrome placeholder="Optional direction for this chunk…" title="Used whenever AI writes or refines this chunk.">
      <section class="h3ps-sequence-directives" data-seq-directives data-seq-chrome aria-label="Scene directives"><strong>Scene directives</strong><div class="h3ps-sequence-directive-chips">${directiveMarkup()}</div></section>
      <div class="h3ps-sequence-conditioning" data-seq-chrome aria-label="Chunk conditioning"></div>
      <div class="h3ps-sequence-editor" data-seq-chrome><div class="h3ps-editor-highlight h3ps-sequence-highlights" data-seq-highlights aria-hidden="true"></div><textarea spellcheck="false" class="h3ps-sequence-prompt" data-seq-prompt data-seq-chrome placeholder="The generated H3 prompt will appear here"></textarea></div><pre class="h3ps-sequence-reader-text h3ps-editor-highlight" data-seq-reader-text hidden></pre>
      <div class="h3ps-sequence-chunk-actions" data-seq-chrome>${button("refine-open","Refine")}${button("generate","Regenerate")}${copyButtonMarkup(host.icon,'data-seq-action="copy" title="Copy prompt" aria-label="Copy prompt"')}${iconButton("undo","Undo AI replacement","undo")}${iconButton("redo","Redo AI replacement","redo")}</div>
      <div class="h3ps-refine" data-seq-refine data-seq-chrome hidden><div class="h3ps-refine-heading"><span><strong data-seq-refine-title></strong><small>Describe only what should change</small></span></div><textarea spellcheck="false" data-seq-refine-instruction placeholder="Describe only what should change"></textarea><div class="h3ps-refine-actions">${button("refine-close","Cancel")}<button type="button" class="h3ps-refine-submit" data-seq-action="refine">${host.icon("write",13)} Refine</button></div></div>`;
    return section;
  }
  function render() {
    highlights.clear();
    const scroll=right.scrollTop, rows=timeline(state), list=right.querySelector(".h3ps-sequence-chunks");
    const range=normalizeDurationRange(state.durationRange);
    const ids=new Set(rows.map(c=>c.id));
    for(const [id,el] of chunks) if(!ids.has(id)) { el.remove(); chunks.delete(id); refineDrafts.delete(id); }
    setMarkup(left.querySelector("[data-seq-global-media]"), ["first","last","references"].map(key=>`<div class="h3ps-sequence-media-row" data-media-role="${key}"><span>${{first:"First frame",references:"References",last:"Last frame"}[key]}</span><div>${(key==="references" ? state.references : state[key] ? [state[key]] : []).map(id=>slot(key,id)).join("")}${key==="references" || !state[key] ? slot(key) : ""}</div></div>`).join(""));
    right.querySelector("[data-seq-count]").textContent=`${rows.length} chunk${rows.length===1?"":"s"} · ${rows.at(-1).end}s`;
    right.querySelector("[data-seq-progress]").textContent=controller.phase;
    rows.forEach((c,rowIndex)=>{
      let el=chunks.get(c.id); if(!el) { el=chunkElement(c); chunks.set(c.id,el); list.append(el); }
      const earlier=rowIndex ? rows.slice(0,rowIndex).map(row=>row.id) : [];
      el.querySelector("[data-seq-heading]").textContent=`${String(c.index).padStart(2,"0")} · ${c.start}–${c.end}s`;
      const status=controller.progress.get(c.id);
      el.querySelector("[data-seq-status]").textContent=({queued:"Queued",generating:"Generating…",checking:"Checking…",repairing:"Repairing…",failed:"Failed",not_started:"Not started",cancelled:"Cancelled",stopped:"Stopped"})[status] || "";
      const attention=el.querySelector("[data-seq-attention]");
      const missing=missingReference(c.prompt) || missingReference(c.instruction);
      attention.hidden=!c.attention && !missing;
      if(attention.hidden) attention.open=false;
      el.querySelector("[data-seq-issue]").textContent=missing ? "Missing media reference" : "The model could not finish formatting this prompt";
      el.querySelector("[data-seq-help]").textContent=missing ? "Replace or remove the missing tag in this chunk." : c.attention || "";
      el.querySelector("[data-seq-duration]").textContent=`${c.duration}s`;
      el.querySelector("[data-seq-lock]").setAttribute("aria-pressed",String(c.locked===true));
      for(const [selector,value] of [["[data-seq-instruction]",c.instruction],["[data-seq-prompt]",c.prompt]]) { const input=el.querySelector(selector); if(input.value!==value) input.value=value; input.setAttribute("aria-label",`Chunk ${c.index} ${selector.includes("prompt")?"prompt":"direction"}`); }
      const anchorSelect=el.querySelector("[data-seq-directive-anchor]"), optionsKey=earlier.join("|");
      if(anchorSelect._sequenceOptions!==optionsKey) { anchorSelect.innerHTML=earlier.map((id,index)=>`<option value="${escape(id)}">Scene ${index+1}</option>`).join(""); anchorSelect._sequenceOptions=optionsKey; }
      const activeDirectives=new Set((c.directives || []).map(directive=>directive.type)), anchor=(c.directives || []).find(directive=>directive.type==="start_anchor");
      for(const box of el.querySelectorAll("[data-seq-directive]")) box.checked=activeDirectives.has(box.dataset.seqDirective);
      anchorSelect.value=anchor && earlier.includes(anchor.target) ? anchor.target : earlier.at(-1) || "";
      // Reader is a projection of the canonical prompt, never a separately edited draft.
      highlights.paint(el.querySelector("[data-seq-highlights]"),promptHighlightMarkup(el.querySelector("[data-seq-prompt]").value,state.outputFormat) + "\n");
      setMarkup(el.querySelector("[data-seq-reader-text]"),promptHighlightMarkup(c.prompt,state.outputFormat));
      el.querySelector("[data-seq-reader-text]").hidden=!reader;
      setMarkup(el.querySelector(".h3ps-sequence-conditioning"), effectiveMedia(state,c.id,host.assets()).map(m=>m.role==="Reference" ? slot("references",m.assetId,m.tag,c.id) : slot(m.role==="First frame"?"first":"last",m.assetId,m.tag===m.role ? m.role : `${m.role} · ${m.tag}`,c.id,false)).join("")+slot("references","","",c.id));
      el.querySelector("[data-seq-refine-title]").textContent=`Refine chunk ${String(c.index).padStart(2,"0")}`;
      el.querySelector("[data-seq-refine]").hidden=!refineDrafts.get(c.id)?.open;
      el.querySelectorAll("button,input,textarea").forEach(b=>b.disabled=controller.busy && !b.matches('[data-seq-action="copy"]'));
      const disable=(action,condition)=>el.querySelector(`[data-seq-action="${action}"]`).disabled=controller.busy || condition;
      disable("delete",rows.length===1); disable("decrease",c.duration<=range.min); disable("increase",c.duration>=range.max);
      disable("undo",!c.undo.length); disable("redo",!c.redo.length); disable("refine-open",!c.prompt.trim());
      el.querySelector('[data-seq-action="copy"]').disabled=!c.prompt.trim();
      el.querySelector('[data-seq-action="generate"]').textContent=c.prompt.trim()?"Regenerate":"Generate";
      for(const box of el.querySelectorAll("[data-seq-directive]")) box.disabled=controller.busy || (box.dataset.seqDirective==="start_anchor" && !earlier.length);
      anchorSelect.disabled=controller.busy || !earlier.length;
    });
    for(const action of ["add"]) right.querySelector(`[data-seq-action="${action}"]`).disabled=controller.busy;
    sync(); fit(left.querySelector("[data-seq-brief]")); if(!reader) right.querySelectorAll("[data-seq-prompt]").forEach(fit);
    right.scrollTop=scroll;
  }
  function assign(target,id) {
    const asset=host.assets().find(a=>a.id===id);
    if(!asset || asset.status==="needs_edit" || (target.key!=="references" && asset.type!=="image")) { host.error(new Error("Choose a ready image for frames, or ready media for references.")); return; }
    const c=state.chunks.find(c=>c.id===target.chunk);
    if(target.chunk && !c) return;
    if(c) assignReference(state,c,id,target.previous);
    else if(target.key==="references") state.references=[...new Set(state.references.map(x=>x===target.previous?id:x).concat(id))];
    else state[target.key]=id;
    selection=null; changed();
  }
  const slotTarget = el => ({key:el.dataset.key,previous:el.dataset.asset,chunk:el.dataset.slotChunk});
  async function action(event) {
    const lock=event.target.closest("[data-seq-lock]");
    if(lock) {
      const section=lock.closest("[data-chunk]"), chunk=state.chunks.find(c=>c.id===section?.dataset.chunk);
      if(chunk && !controller.busy && !lock.disabled) { chunk.locked=!chunk.locked; changed(); }
      return;
    }
    const el=event.target.closest("[data-seq-action]"); if(!el || el.disabled) return;
    const name=el.dataset.seqAction, section=el.closest("[data-chunk]"), c=state.chunks.find(c=>c.id===section?.dataset.chunk);
    try {
      if(name==="single" || name==="sequence") { setSplitMenuOpen(selector,false); setEnabled(name==="sequence"); }
      else if(name==="copy" || name==="copy-all") {
        const index=state.chunks.findIndex(c=>c.attention || missingReference(c.prompt));
        if(name==="copy-all" && index>=0) { host.error(Object.assign(new Error(`Chunk ${index+1} needs attention. Edit, Refine or Regenerate it before Copy All.`),{severity:"warning",chunkId:state.chunks[index].id})); return; }
        await host.copy(name==="copy"?c.prompt:aggregate(state));
      }
      else if(!controller.busy) {
        if(name==="format-official" || name==="format-compact") { setSequenceFormat(state,name.slice(7));left.querySelector('[data-seq-instructions]').value=state.instructions;persist();render();fit(left.querySelector('[data-seq-instructions]'));return; }
        if(name==="reader") { setReader(!reader); return; }
        if(name==="instructions") { const panel=left.querySelector("[data-seq-instructions-panel]"); panel.hidden=!panel.hidden; el.setAttribute("aria-expanded",String(!panel.hidden)); el.classList.toggle("is-open",!panel.hidden); fit(left.querySelector("[data-seq-instructions]")); return; }
        if(name==="outline-instructions") { const panel=left.querySelector("[data-seq-outline-instructions-panel]"); panel.hidden=!panel.hidden; el.setAttribute("aria-expanded",String(!panel.hidden)); el.classList.toggle("is-open",!panel.hidden); fit(left.querySelector("[data-seq-outline-instructions]")); return; }
        if(name==="storyboard") { const panel=left.querySelector("[data-seq-storyboard-panel]"); panel.hidden=!panel.hidden; el.setAttribute("aria-expanded",String(!panel.hidden)); el.classList.toggle("is-open",!panel.hidden); return; }
        if(name==="select-media") { selection=slotTarget(el.closest("[data-seq-slot]")); sync(); root.querySelector('[data-h3ps-media] .is-sequence-selectable')?.focus({preventScroll:true}); return; }
        if(name==="selection-cancel") { selection=null; sync(); return; }
        if(name==="copy-default" || name==="copy-custom") { state.copyFormat.format=name==="copy-custom"?"custom":"prompts"; persist(); sync(); fit(right.querySelector("[data-seq-copy-template]")); return; }
        if(["copy-reset","copy-divider","copy-times","copy-numbered","copy-chapters"].includes(name)) {
          state.copyFormat.template=name==="copy-chapters" ? "## {index} · {start}–{end}s\n\n{prompt}" : name==="copy-times" ? "[{start}-{end}s]\n{prompt}" : name==="copy-numbered" ? "{index}. {prompt}" : "{prompt}";
          state.copyFormat.separator=name==="copy-divider" ? "\n\n---\n\n" : name==="copy-reset" ? "" : "\n\n";
          right.querySelector("[data-seq-copy-template]").value=state.copyFormat.template;
          right.querySelector("[data-seq-copy-separator]").value=displaySeparator(state.copyFormat.separator);
          persist();sync();fit(right.querySelector("[data-seq-copy-template]"));return;
        }
        if(name==="insert-media") {
          const holder=el.closest("[data-slot-chunk]");
          insertInto(holder.dataset.asset,{chunk:holder.dataset.slotChunk,field:"prompt"},promptCarets.get(holder.dataset.slotChunk));return;
        }
        if(name==="remove-media") { const t=slotTarget(el.closest("[data-seq-slot]")); if(c) removeReference(state,c,t.previous); else if(t.key==="references") state.references=state.references.filter(x=>x!==t.previous); else state[t.key]=null; }
        else if(name==="add") addChunk(state);
        else if(name==="delete") {
          const index=state.chunks.findIndex(item=>item.id===c.id)+1, result=deleteChunk(state,c.id), cleared=result.clearedAnchors.length;
          showNotice(cleared ? `Deleted scene ${index}. Cleared ${cleared} scene anchor directive${cleared===1?"":"s"} that referenced it.` : "");
        }
        else if(name==="increase" || name==="decrease") { const limits=normalizeDurationRange(state.durationRange); c.duration=Math.max(limits.min,Math.min(limits.max,c.duration+(name==="increase"?1:-1))); }
        else if(name==="undo" || name==="redo") revisePrompt(c,name);
        else if(name==="reset") { state.instructions=sequenceInstructionDefault(state.outputFormat); left.querySelector("[data-seq-instructions]").value=state.instructions; fit(left.querySelector("[data-seq-instructions]")); }
        else if(name==="outline-reset") { state.outlineInstructions=DEFAULT_OUTLINE_INSTRUCTIONS; const field=left.querySelector("[data-seq-outline-instructions]"); field.value=state.outlineInstructions; fit(field); }
        else if(name==="outline-plan") { await runOutlinePlan(); return; }
        else if(name==="outline-regenerate") { if(outlineReview) await runOutlinePlan(); return; }
        else if(name==="outline-apply") {
          if(!outlineReview) return;
          const applied=applyOutlineReview(state,outlineReview);
          outlineReview=null;
          const parts=[`Applied the storyboard: ${applied.count} scene${applied.count===1?"":"s"}.`];
          if(applied.droppedIds.length) parts.push(`Dropped ${applied.droppedIds.length} unlocked ${applied.droppedIds.length===1?"chunk":"chunks"}.`);
          if(applied.clearedAnchors.length) parts.push(`Cleared ${applied.clearedAnchors.length} start-anchor ${applied.clearedAnchors.length===1?"directive":"directives"}.`);
          showNotice(parts.join(" "));
          changed(); return;
        }
        else if(name==="outline-discard") { outlineReview=null; render(); return; }
        else if(name==="generate") { controller.start("generate",c.id); return; }
        else if(name==="refine-open" || name==="refine-close") { refineDrafts.set(c.id,{open:name==="refine-open"}); section.querySelector("[data-seq-refine]").hidden=name==="refine-close"; return; }
        else if(name==="refine") { controller.start("refine",c.id,section.querySelector("[data-seq-refine-instruction]").value); return; }
        changed();
      }
    } catch(error) { host.error(error); }
  }
  selector.querySelectorAll(":scope > button").forEach(b=>b.onclick=()=>setSplitMenuOpen(selector,selector.querySelector("[data-seq-menu]").hidden));
  root.addEventListener("click",event=>{ if(!selector.contains(event.target)) setSplitMenuOpen(selector,false); action(event); });
  right.addEventListener("input",event=>{
    if(controller.busy) return;
    if(event.target.matches("[data-seq-copy-template], [data-seq-copy-separator]")) {
      const template=event.target.matches("[data-seq-copy-template]");
      state.copyFormat[template?"template":"separator"]=template?event.target.value:parseSeparator(event.target.value);
      persist();sync();fit(right.querySelector("[data-seq-copy-template]"));return;
    }
    const c=state.chunks.find(c=>c.id===event.target.closest("[data-chunk]")?.dataset.chunk); if(!c) return;
    if(event.target.matches("[data-seq-prompt]")) { c.prompt=event.target.value; delete c.attention; controller.progress.delete(c.id); fit(event.target); persist(); render(); }
    if(event.target.matches("[data-seq-instruction]")) {
      const conflicts=instructionConflicts(event.target.value,c.directives || []);
      if(conflicts.length) { host.error(conflictError(conflicts[0].directive,conflicts[0])); event.target.value=c.instruction; render(); return; }
      c.instruction=event.target.value; c.instructionSource="manual"; persist(); render();
    }
  });
  right.addEventListener("change",event=>{
    if(controller.busy || !enabled || reader) return;
    const el=event.target, c=state.chunks.find(item=>item.id===el.closest("[data-chunk]")?.dataset.chunk); if(!c) return;
    if(el.matches("[data-seq-directive]")) {
      const type=el.dataset.seqDirective, earlier=earlierIds(c);
      if(el.checked) {
        const conflict=directiveConflict(type,c.instruction);
        if(conflict) { host.error(conflictError(type,conflict)); render(); return; }
        let target;
        if(type==="start_anchor") {
          target=el.closest("[data-seq-directives]")?.querySelector("[data-seq-directive-anchor]")?.value;
          if(!earlier.includes(target)) target=earlier.at(-1);
          if(!target) { host.error(new Error("The first scene cannot open on an earlier scene.")); render(); return; }
        }
        try { addDirective(c,type==="start_anchor" ? {type,target} : {type},earlier); }
        catch(error) { host.error(error); render(); return; }
      } else removeDirective(c,type);
      changed();
      return;
    }
    if(el.matches("[data-seq-directive-anchor]")) {
      const earlier=earlierIds(c), target=el.value;
      if(!earlier.includes(target)) { host.error(new Error("Choose an earlier scene for the opening anchor.")); render(); return; }
      const conflict=directiveConflict("start_anchor",c.instruction);
      if(conflict) { host.error(conflictError("start_anchor",conflict)); render(); return; }
      try { addDirective(c,{type:"start_anchor",target},earlier); }
      catch(error) { host.error(error); render(); return; }
      changed();
    }
  });
  function updateDurationRangeControl(el) {
    const current=normalizeDurationRange(state.durationRange), minControl=el.matches("[data-seq-range-min]");
    let min=minControl?Number(el.value):current.min, max=minControl?current.max:Number(el.value);
    min=Number.isInteger(min)?Math.max(1,Math.min(MAX_CHUNK_DURATION,min)):current.min;
    max=Number.isInteger(max)?Math.max(1,Math.min(MAX_CHUNK_DURATION,max)):current.max;
    if(min>max) { if(minControl) max=min; else min=max; }
    applyDurationRange(state,{min,max});
    persist();
    render();
  }
  left.addEventListener("input",event=>{
    if(controller.busy) return;
    const el=event.target;
    if(el.matches("[data-seq-brief]")) {state.brief=el.value;fit(el);}
    if(el.matches("[data-seq-instructions]")) { state.instructions=el.value; fit(el); }
    if(el.matches("[data-seq-outline-instructions]")) { state.outlineInstructions=el.value.slice(0,32000); fit(el); }
    if(el.matches("[data-seq-default]")) state.defaultDuration=duration(el.value,state.durationRange);
    if(el.matches("[data-seq-range-min],[data-seq-range-max]")) { updateDurationRangeControl(el); return; }
    if(el.matches("[data-outline-structure],[data-outline-count],[data-outline-min],[data-outline-max],[data-outline-durations],[data-outline-directions]")) { updateAutomation(el); return; }
    if(el.matches("[data-outline-duration]")) { updateReviewDuration(el); return; }
    if(el.matches("[data-outline-instruction]")) { updateReviewInstruction(el); fit(el); return; }
    persist(); sync();
  });
  left.addEventListener("change",event=>{
    if(controller.busy) return;
    if(event.target.matches("[data-seq-range-min],[data-seq-range-max]")) updateDurationRangeControl(event.target);
    else if(event.target.matches("[data-outline-structure],[data-outline-count],[data-outline-min],[data-outline-max],[data-outline-durations],[data-outline-directions]")) updateAutomation(event.target);
    else if(event.target.matches("[data-outline-duration]")) updateReviewDuration(event.target);
    else if(event.target.matches("[data-outline-instruction]")) updateReviewInstruction(event.target);
  });
  root.addEventListener("click",event=>{
    if(!enabled) return;
    const el=event.target;
    if(selection && !controller.busy) {
      const card=el.closest('[data-h3ps-media] [data-asset-id]');
      if(card) { event.preventDefault(); event.stopImmediatePropagation(); assign(selection,card.dataset.assetId); return; }
      if(!el.closest('[data-h3ps-media]') && !el.closest('[data-seq-slot].is-selecting')) { selection=null; sync(); }
    }
    if(el.closest("[data-seq-generate]")) { event.stopImmediatePropagation(); controller.busy ? controller.cancel() : controller.start(primaryAction()); }
    if(!host.ownsWorkspace && el.closest("[data-workspace]")) setEnabled(false);
    if(el.closest("[data-clear-prompts], [data-clear-all]")) {
      event.stopImmediatePropagation(); if(controller.busy) return;
      state.brief=""; state.chunks.forEach(c=>{c.prompt="";delete c.attention;c.undo=[];c.redo=[];}); left.querySelector("[data-seq-brief]").value=""; changed();
      if(el.closest("[data-clear-all]")) host.clearMedia();
    }
    if(controller.busy && el.closest("[data-open-settings], [data-open-settings-header], .h3ps-generation-options, [data-model-picker]")) event.stopImmediatePropagation();
  },true);
  function rememberTarget(event) {
    if(!enabled || reader) return;
    const el=event.target, chunk=el.closest("[data-chunk]")?.dataset.chunk;
    if(el.matches("[data-seq-brief]")) activeTarget={field:"brief"};
    else if(chunk && el.matches("[data-seq-prompt],[data-seq-instruction],[data-seq-refine-instruction]")) {
      activeTarget={chunk,field:el.matches("[data-seq-prompt]")?"prompt":el.matches("[data-seq-instruction]")?"instruction":"refine-instruction"};
      if(activeTarget.field==="prompt") promptCarets.set(chunk,el.selectionStart);
    } else if(el.matches("textarea,input,[contenteditable=true]")) activeTarget=null;
  }
  for(const type of ["focusin","input","select","keyup","click"]) root.addEventListener(type,rememberTarget);
  root.addEventListener("pointerdown",event=>{if(event.target.closest('[data-seq-action="insert-media"]'))event.preventDefault();});
  function insertInto(assetId,target,caret) {
    if(!target) {host.error(new Error("Place the cursor in a chunk field or Creative Brief first."));return;}
    if(target.field==="brief") {
      const tag=state.first===assetId?"first frame":state.last===assetId?"last frame":state.references.includes(assetId)?`reference ${state.references.indexOf(assetId)+1}`:null;
      if(!tag){host.error(new Error("Add this media to Sequence Media first."));return;}
      host.insert(left.querySelector("[data-seq-brief]"),tag);return;
    }
    const c=state.chunks.find(c=>c.id===target.chunk), editor=chunks.get(target.chunk)?.querySelector(`[data-seq-${target.field}]`);
    if(!c || !editor?.isConnected || !root.contains(editor) || editor.closest("[hidden]")) {host.error(new Error("Place the cursor in a chunk field first."));return;}
    const item=effectiveMedia(state,c.id,host.assets()).find(m=>m.assetId===assetId);
    if(!item){host.error(new Error("Add this media to the current chunk first."));return;}
    if(Number.isInteger(caret))editor.setSelectionRange(caret,caret);
    host.insert(editor,item.tag);
  }
  root.addEventListener("keydown",event=>{
    if(enabled && event.key==="Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault(); event.stopImmediatePropagation();
      if(controller.busy) return;
      const section=event.target.closest("[data-chunk]");
      if(event.target.closest("[data-seq-refine]")) controller.start("refine",section.dataset.chunk,section.querySelector("[data-seq-refine-instruction]").value);
      else controller.start(primaryAction());
      return;
    }
    if(event.key==="Escape") {
      if(reader || selection || !selector.querySelector("[data-seq-menu]").hidden) { event.preventDefault(); event.stopImmediatePropagation(); setSplitMenuOpen(selector,false); selection=null; setReader(false); }
    } else if(selection && ["Enter"," "].includes(event.key) && event.target.matches('[data-asset-id]')) { event.preventDefault(); event.stopImmediatePropagation(); assign(selection,event.target.dataset.assetId); }
  },true);
  for(const type of ["dragover","drop"]) root.addEventListener(type,event=>{
    const slot=event.target.closest("[data-seq-slot]"); if(!enabled || !slot) return;
    event.preventDefault(); event.stopImmediatePropagation(); if(controller.busy) return;
    if(type==="dragover") event.dataTransfer.dropEffect="move";
    else { const id=event.dataTransfer.getData("application/x-h3ps-asset"); if(id) assign(slotTarget(slot),id); }
  },true);
  // Resize only measures existing editors; it never reconstructs the document.
  if(typeof ResizeObserver!=="undefined") { const observer=new ResizeObserver(()=>{if(enabled && !reader) right.querySelectorAll("[data-seq-prompt]").forEach(fit);}); observer.observe(right); }
  render();
  return { get active(){return enabled;}, get reader(){return reader;}, state, controller, setActive:setEnabled,
    loadDraft(value, activate = true){
      if(controller.busy) return;
      labels=null;
      promptCarets.clear();
      outlineReview=null; planningOutline=false;
      for(const el of chunks.values()) el.querySelector("[data-seq-refine-instruction]").value="";
      Object.assign(state,normalizeSequence(value)); aspectControl.update(state.aspectRatio); refineDrafts.clear(); selection=null; activeTarget=null;
      showNotice("");
      left.querySelector("[data-seq-brief]").value=state.brief;
      left.querySelector("[data-seq-instructions]").value=state.instructions;
      left.querySelector("[data-seq-outline-instructions]").value=state.outlineInstructions;
      fit(left.querySelector("[data-seq-outline-instructions]"));
      left.querySelector("[data-seq-default]").value=state.defaultDuration;
      right.querySelector("[data-seq-copy-template]").value=state.copyFormat.template;
      right.querySelector("[data-seq-copy-separator]").value=displaySeparator(state.copyFormat.separator);
      syncMedia(); setReader(false); persist(); setEnabled(activate); render();
    },
    mediaMode:mode=>enabled?"Reference":mode,
    refresh(){
      if(!controller.busy && (enabled || host.editingVideo?.()) && syncMedia()) persist();
      render();
    },
    onHide(){setReader(false);highlights.clear();},
    insert(assetId){
      if(!enabled) return false;
      if(controller.busy || reader || selection) return true;
      insertInto(assetId,activeTarget);
      return true;
    },
  };
}
