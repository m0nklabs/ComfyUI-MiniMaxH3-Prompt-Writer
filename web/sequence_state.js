import { referenceTextRemapper } from "./reference_labels.js";
import { createSessionId } from "./compat.js";

export const SEQUENCE_STORAGE_KEY = "h3ps-sequence-v1";
export const DEFAULT_SEQUENCE_INSTRUCTIONS = `Write only this target clip as a complete standalone MiniMax H3 prompt using the supplied official guide. Keep its required sections, local 0-to-duration timing, and request-local shot numbering starting at [Shot 1] without an opening cut timestamp. Sequence intervals are context, never output labels.
The brief and explicit instructions govern intent. Use current effective media for visual evidence and reference roles, and actual accepted neighbors for continuity. Continue the preceding ending without replaying completed events; approach a following accepted opening. Re-establish the scene and subjects so this prompt works independently. Only current media labels exist in this request. First and Last constrain only their assigned boundary; an appearance reference supplies the requested traits, not a new setting.
Use the temporal plan to allocate the requested development, including speech, atmosphere, sustained activity or physical change. Preserve explicit event timing. A boundary does not require a pause, cut, new action or conclusion. Reach a requested endpoint at its assigned time; without one, leave a natural continuing state. Keep short actions naturally paced instead of stretching them over intervals.
Add modest, concrete natural behavior and transitions within the brief, not new story, people, consequential props, locations or motivations. Honor requested cuts, camera behavior and style; otherwise preserve the viewpoint and style without inventing camera moves. Avoid repetitive filler.
Chunk Direction governs this interval. For refinement, apply the requested change to the current prompt while considering the accepted neighbors. State the local duration in the narrative field immediately after [Shot 1] as Duration: N seconds. with the exact integer duration, using Duration: 1 second. for a one-second clip; this sentence is required in every prompt regardless of other instructions. Return only the full final H3 prompt, without commentary, planning or JSON.`;

export const COMPACT_SEQUENCE_INSTRUCTIONS = `Write this interval as a complete standalone descriptive video prompt in natural language. Keep concrete scene context, useful request-local media labels and local timing where needed.
The brief and explicit directions govern intent. Current media and the visible neighboring prompts supply scene evidence. First and Last constrain only their assigned boundary. An appearance reference supplies requested traits, not a new setting. Continue the preceding ending without replaying completed actions and approach any following opening.
Use the temporal plan to allocate development, speech, atmosphere and sustained activity. Preserve explicit timing and dialogue. Boundaries do not require pauses, cuts or new actions. Reach a requested endpoint at its assigned time; otherwise allow a natural continuing state.
Add modest natural behavior, not new story, people, consequential props, locations or motivations. Honor requested camera and style; otherwise invent no camera moves or cuts. Chunk Direction governs this interval. For Refine, apply the requested change to the current visible prompt. State the local duration at the start of the description as Duration: N seconds. with the exact integer duration, using Duration: 1 second. for a one-second clip, or immediately after [Shot 1] when the description starts with it; this sentence is required in every prompt regardless of other instructions. End with overall_soundscape: and a short description of scene-grounded audible sounds, then non_diegetic_music: and N/A unless music is requested. Describe requested music briefly; honor explicit no-music requests. Keep sounds modest and natural. Return only the final prompt.`;
export const sequenceInstructionDefault = format => format === "compact" ? COMPACT_SEQUENCE_INSTRUCTIONS : DEFAULT_SEQUENCE_INSTRUCTIONS;

// Old untouched defaults migrate to the current defaults; custom instructions stay verbatim.
export const LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS = `Write only this target clip as a complete standalone MiniMax H3 prompt using the supplied official guide. Keep its required sections, local 0-to-duration timing, and request-local shot numbering starting at [Shot 1] without an opening cut timestamp. Sequence intervals are context, never output labels.
The brief and explicit instructions govern intent. Use current effective media for visual evidence and reference roles, and actual accepted neighbors for continuity. Continue the preceding ending without replaying completed events; approach a following accepted opening. Re-establish the scene and subjects so this prompt works independently. Only current media labels exist in this request. First and Last constrain only their assigned boundary; an appearance reference supplies the requested traits, not a new setting.
Use the temporal plan to allocate the requested development, including speech, atmosphere, sustained activity or physical change. Preserve explicit event timing. A boundary does not require a pause, cut, new action or conclusion. Reach a requested endpoint at its assigned time; without one, leave a natural continuing state. Keep short actions naturally paced instead of stretching them over intervals.
Add modest, concrete natural behavior and transitions within the brief, not new story, people, consequential props, locations or motivations. Honor requested cuts, camera behavior and style; otherwise preserve the viewpoint and style without inventing camera moves. Avoid repetitive filler.
Chunk Direction governs this interval. For refinement, apply the requested change to the current prompt while considering the accepted neighbors. Return only the full final H3 prompt, without commentary, planning or JSON.`;

export const LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS = `Write this interval as a complete standalone descriptive video prompt in natural language. Keep concrete scene context, useful request-local media labels and local timing where needed.
The brief and explicit directions govern intent. Current media and the visible neighboring prompts supply scene evidence. First and Last constrain only their assigned boundary. An appearance reference supplies requested traits, not a new setting. Continue the preceding ending without replaying completed actions and approach any following opening.
Use the temporal plan to allocate development, speech, atmosphere and sustained activity. Preserve explicit timing and dialogue. Boundaries do not require pauses, cuts or new actions. Reach a requested endpoint at its assigned time; otherwise allow a natural continuing state.
Add modest natural behavior, not new story, people, consequential props, locations or motivations. Honor requested camera and style; otherwise invent no camera moves or cuts. Chunk Direction governs this interval. For Refine, apply the requested change to the current visible prompt. End with overall_soundscape: and a short description of scene-grounded audible sounds, then non_diegetic_music: and N/A unless music is requested. Describe requested music briefly; honor explicit no-music requests. Keep sounds modest and natural. Return only the final prompt.`;

const PREVIOUS_SEQUENCE_INSTRUCTIONS = `Write only the requested target clip as a complete MiniMax H3 prompt in the supplied official guide's format. Keep all required sections. Sequence metadata is planning context, never output prose: target time starts at zero and ends at the local duration. Translate an absolute event time by subtracting this clip's global start; events outside its interval belong elsewhere. Shot numbering restarts at [Shot 1] in every target clip, with no timestamp on its first shot.
By default this is one continuous scene. A chunk boundary is not a cut or a new setup. Honor the user's requested cuts, camera behavior and style; otherwise preserve the existing viewpoint and visual style without inventing camera moves. Continue the predecessor's terminal physical state and ongoing motion; do not replay its approach or completed actions. Restate only the concrete scene and subject information needed to make the target clip usable independently. Predecessor media labels belong to its request, not this one: use only the current effective conditioning and its labels.
Read the whole brief and horizon. Advance a plausible portion of the main action for this interval, leaving meaningful action for the remaining clips. Reserve the brief's terminal action and final pose for the final clip unless the user explicitly places them earlier; middle clips must develop the action rather than finish it and idle. A first frame constrains only the start where supplied; a last frame constrains only the end where supplied. Appearance references provide the requested traits, not a new setting or costume.
Expand behavior, not story: make the requested action physically specific with modest natural spontaneity and believable transitions. Do not invent people, consequential props, locations, motivations, major emotional events or a new camera/style concept. Avoid repetitive filler and decorative restatement; use the shortest clear prompt that still preserves the official structure, motion, scene, reference relationships and timing.
The current Chunk Direction governs this interval. For refinement apply the requested change to the current prompt, considering the supplied neighbors. Return only the complete final H3 prompt, without commentary, planning, JSON or instructions to another writer.`;

// Migrate only the untouched prototype default; preserve every user-authored instruction.
export const LEGACY_SEQUENCE_INSTRUCTIONS = `Write consecutive parts of one MiniMax H3 video sequence. Chunk boundaries are technical generation boundaries, not shot cuts. Read the whole Creative Brief and outline, including absolute time ranges, but write only the requested chunk as a complete, self-contained H3 prompt using the official guide supplied with the request.
Continue naturally from the previous prompt: preserve subjects, environment, lighting, camera trajectory and ongoing motion unless the user requests a change. Reintroduce the necessary context so each prompt can be used independently. Respect events at absolute sequence times and leave room for events belonging to later chunks instead of completing the entire brief in the opening chunk.
The current chunk's instruction takes priority for that interval. Explicit user requests for cuts or other changes are ordinary creative instructions. For refinement, apply the requested change to the current prompt while considering the supplied neighbors; output only the complete revised prompt. Return plain prompt text, without commentary, JSON, or an intermediate plan.`;

const OFFICIAL_LEGACY_INSTRUCTIONS = new Set([LEGACY_SEQUENCE_INSTRUCTIONS, PREVIOUS_SEQUENCE_INSTRUCTIONS, LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS]);
const ALL_DEFAULT_INSTRUCTIONS = new Set([...OFFICIAL_LEGACY_INSTRUCTIONS, LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS, DEFAULT_SEQUENCE_INSTRUCTIONS, COMPACT_SEQUENCE_INSTRUCTIONS]);

export function normalizeSequenceInstructions(value, format = "official") {
  const outputFormat = format === "compact" ? "compact" : "official";
  if (typeof value !== "string") return sequenceInstructionDefault(outputFormat);
  if (OFFICIAL_LEGACY_INSTRUCTIONS.has(value)) return sequenceInstructionDefault(outputFormat);
  if (value === LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS) return COMPACT_SEQUENCE_INSTRUCTIONS;
  return value;
}

export function setSequenceFormat(state, format) {
  if (!["official", "compact"].includes(format)) return;
  const untouched = ALL_DEFAULT_INSTRUCTIONS.has(state.instructions);
  state.outputFormat = format;
  if (untouched) state.instructions = sequenceInstructionDefault(format);
}

export const MAX_CHUNK_DURATION = 15;
export const MIN_CHUNK_DURATION = 1;
export const DEFAULT_DURATION_RANGE = Object.freeze({ min: MIN_CHUNK_DURATION, max: MAX_CHUNK_DURATION });
export const DEFAULT_MAX_CHUNKS = 24;
export const MAX_SEQUENCE_CHUNKS = 100;

export const OUTLINE_MIN_SCENES = 1;
export const OUTLINE_MAX_SCENES = 12;
export const OUTLINE_MAX_TOTAL_SECONDS = 1500;
export const DEFAULT_AUTOMATION = Object.freeze({
  structure: "keep", count: 4, min: 2, max: 8, durations: false, directions: false, totalSeconds: null, autoApply: false,
});
export const DEFAULT_OUTLINE_INSTRUCTIONS = `Break the story into a scene sequence for AI prompt writing. Follow the Creative Brief closely and preserve its explicit events and timing. Use the supplied structure, duration and direction controls: fill only the parts the operator enabled, and leave untoggled fields untouched.
Write each new scene direction in English as a concise, concrete, filmable development for that scene, without adding story, people, consequential props, locations or motivations. Honor kept scenes as fixed evidence and fit new scenes around their actual prompts and directions. Do not include media labels, pixel coordinates or H3 prompt formatting. Return only the JSON outline required by the contract.`;

// Tolerant reader for stored/draft state. The API validates strictly rather than clamping.
export function normalizeAutomation(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const integer = (raw, fallback) => Number.isInteger(raw) && raw >= OUTLINE_MIN_SCENES && raw <= OUTLINE_MAX_SCENES ? raw : fallback;
  const structure = ["keep", "exact", "range"].includes(source.structure) ? source.structure : DEFAULT_AUTOMATION.structure;
  const count = integer(source.count, DEFAULT_AUTOMATION.count);
  let min = integer(source.min, DEFAULT_AUTOMATION.min);
  let max = integer(source.max, DEFAULT_AUTOMATION.max);
  if (min > max) { min = DEFAULT_AUTOMATION.min; max = DEFAULT_AUTOMATION.max; }
  const totalSeconds = Number.isInteger(source.totalSeconds) && source.totalSeconds >= 1 && source.totalSeconds <= OUTLINE_MAX_TOTAL_SECONDS ? source.totalSeconds : null;
  return { structure, count, min, max, durations: source.durations === true, directions: source.directions === true, totalSeconds, autoApply: source.autoApply === true };
}
export function normalizeOutlineInstructions(value) {
  return typeof value === "string" ? value.slice(0, 32000) : DEFAULT_OUTLINE_INSTRUCTIONS;
}
export const isKeepChunk = chunk => Boolean(chunk && (chunk.locked
  || (typeof chunk.prompt === "string" && chunk.prompt.trim())
  || (chunk.instructionLocked === true && typeof chunk.instruction === "string" && chunk.instruction.trim())));

export function normalizeMaxChunks(value) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_SEQUENCE_CHUNKS ? value : DEFAULT_MAX_CHUNKS;
}
export function maxChunksFor(state) {
  return normalizeMaxChunks(state?.maxChunks);
}
export function canAddChunk(state) {
  return Array.isArray(state?.chunks) && state.chunks.length < maxChunksFor(state);
}
export function normalizePlanPreview(value, chunkIds = null) {
  if (!Array.isArray(value)) return null;
  const allowed = chunkIds instanceof Set ? chunkIds : Array.isArray(chunkIds) ? new Set(chunkIds) : null;
  const seen = new Set(), steps = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const chunkId = typeof item.chunkId === "string" && item.chunkId ? item.chunkId : null;
    const progression = typeof item.progression === "string" ? item.progression.slice(0, 4000) : "";
    const ending = typeof item.ending === "string" ? item.ending.slice(0, 4000) : "";
    if (!chunkId || !progression.trim() || !ending.trim() || seen.has(chunkId) || (allowed && !allowed.has(chunkId))) continue;
    seen.add(chunkId);
    steps.push({ chunkId, progression, ending });
  }
  return steps.length ? steps : null;
}
export function prunePlanPreview(state) {
  if (!state || typeof state !== "object") return null;
  state.planPreview = normalizePlanPreview(state.planPreview, (Array.isArray(state.chunks) ? state.chunks : []).map(chunk => chunk?.id));
  return state.planPreview;
}
export function clearConflictingFrameAnchors(state) {
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  if (!chunks.length) return [];
  const cleared = [];
  const remove = (chunk, role) => {
    if (!chunk || !Array.isArray(chunk.directives)) return;
    const directives = chunk.directives.filter(item => !(item?.type === "frame_anchor" && item.role === role));
    if (directives.length === chunk.directives.length) return;
    chunk.directives = directives;
    cleared.push({ chunkId: chunk.id, role });
  };
  if (state.first) remove(chunks[0], "first");
  if (state.last) remove(chunks[chunks.length - 1], "last");
  return cleared;
}

export function normalizeDurationRange(value) {
  const integer = (raw, fallback) => Number.isInteger(raw) && raw >= MIN_CHUNK_DURATION && raw <= MAX_CHUNK_DURATION ? raw : fallback;
  const min = integer(value?.min, DEFAULT_DURATION_RANGE.min);
  const max = integer(value?.max, DEFAULT_DURATION_RANGE.max);
  return min <= max ? { min, max } : { ...DEFAULT_DURATION_RANGE };
}
export const duration = (value, range = DEFAULT_DURATION_RANGE) => {
  const { min, max } = normalizeDurationRange(range);
  return Math.max(min, Math.min(max, Math.round(Number(value) || 10)));
};
export function applyDurationRange(state, value) {
  const range = normalizeDurationRange(value);
  state.durationRange = range;
  state.defaultDuration = duration(state.defaultDuration, range);
  for (const chunk of state.chunks || []) chunk.duration = duration(chunk.duration, range);
  return range;
}

export const DIRECTIVE_TYPES = Object.freeze(["start_anchor", "frame_anchor", "camera", "shots", "dialogue", "music", "text", "end_hold"]);
export const FRAME_ANCHOR_ROLES = Object.freeze(["first", "last"]);
const DIRECTIVE_TYPE_SET = new Set(DIRECTIVE_TYPES);
const copyDirective = directive => {
  if (directive.type === "start_anchor") return { type: "start_anchor", target: directive.target };
  if (directive.type === "frame_anchor") return { type: "frame_anchor", role: directive.role, asset: directive.asset };
  return { type: directive.type };
};
const directiveKey = directive => directive.type === "frame_anchor" ? `frame_anchor:${directive.role}` : directive.type;

export function directiveError(directive, earlierIds = []) {
  if (!directive || typeof directive !== "object" || Array.isArray(directive)) return "Each scene directive must be an object.";
  const keys = Object.keys(directive);
  if (typeof directive.type !== "string" || !DIRECTIVE_TYPE_SET.has(directive.type)) return `Unknown scene directive type: ${typeof directive.type === "string" ? directive.type : "(missing)"}.`;
  if (directive.type === "start_anchor") {
    if (keys.length !== 2 || !keys.includes("type") || !keys.includes("target")) return "The start_anchor directive accepts only type and target.";
    if (typeof directive.target !== "string" || !directive.target) return "The start_anchor directive needs a target scene id.";
    if (!earlierIds.includes(directive.target)) return "The start_anchor target must be a scene strictly earlier in the sequence.";
    return null;
  }
  if (directive.type === "frame_anchor") {
    if (keys.length !== 3 || !keys.includes("type") || !keys.includes("role") || !keys.includes("asset")) return "The frame_anchor directive accepts only type, role and asset.";
    if (!FRAME_ANCHOR_ROLES.includes(directive.role)) return 'The frame_anchor role must be "first" or "last".';
    if (typeof directive.asset !== "string" || !directive.asset) return "The frame_anchor directive needs a media asset id.";
    return null;
  }
  if (keys.length !== 1 || keys[0] !== "type") return `The ${directive.type} directive accepts only type.`;
  return null;
}
export function validateChunkDirectives(directives, earlierIds = []) {
  if (!Array.isArray(directives)) throw Error("Scene directives must be a list.");
  const seen = new Set();
  return directives.map(directive => {
    const error = directiveError(directive, earlierIds);
    if (error) throw Error(error);
    const key = directiveKey(directive);
    if (seen.has(key)) throw Error(directive.type === "frame_anchor"
      ? `Duplicate frame_anchor directive for the ${directive.role} frame.`
      : `Duplicate scene directive type "${directive.type}".`);
    seen.add(key);
    return copyDirective(directive);
  });
}
export function validateSequenceDirectives(chunks) {
  if (!Array.isArray(chunks)) throw Error("Sequence chunks must be a list.");
  const earlier = [];
  return chunks.map(chunk => {
    const directives = validateChunkDirectives(chunk?.directives ?? [], earlier);
    earlier.push(chunk?.id);
    return directives;
  });
}
export function sanitizeChunkDirectives(directives, earlierIds = []) {
  if (!Array.isArray(directives)) return [];
  const seen = new Set(), result = [];
  for (const directive of directives) {
    if (!directive || directiveError(directive, earlierIds)) continue;
    const key = directiveKey(directive);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(copyDirective(directive));
  }
  return result;
}
export function addDirective(chunk, directive, earlierIds = []) {
  const error = directiveError(directive, earlierIds);
  if (error) throw Error(error);
  const current = Array.isArray(chunk.directives) ? chunk.directives : [];
  const next = current.filter(item => item?.type !== directive.type
    || (directive.type === "frame_anchor" && item?.role !== directive.role));
  next.push(copyDirective(directive));
  chunk.directives = sanitizeChunkDirectives(next, earlierIds).sort((a, b) =>
    DIRECTIVE_TYPES.indexOf(a.type) - DIRECTIVE_TYPES.indexOf(b.type)
    || (a.type === "frame_anchor" ? FRAME_ANCHOR_ROLES.indexOf(a.role) - FRAME_ANCHOR_ROLES.indexOf(b.role) : 0));
  return chunk.directives;
}
export function removeDirective(chunk, type, role = null) {
  const current = Array.isArray(chunk.directives) ? chunk.directives : [];
  chunk.directives = current.filter(item => item?.type !== type
    || (type === "frame_anchor" && FRAME_ANCHOR_ROLES.includes(role) && item.role !== role));
  return chunk.directives;
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrasePattern = phrases => phrases.slice().sort((a, b) => b.length - a.length).map(phrase => phrase.split(/\s+/).map(escapeRegExp).join("\\s+")).join("|");
const CUT_TRANSITION_PATTERN = new RegExp(`\\b(?:${phrasePattern(["cut", "cuts", "cutting", "hard cut", "jump cut", "match cut", "cut to", "scene change", "scene transition", "dissolve", "wipe", "crossfade"])})\\b`, "gi");
const CAMERA_MOTION_PATTERN = new RegExp(`\\b(?:${phrasePattern([
  "camera move", "camera moves", "camera movement", "camera motion",
  "camera pan", "camera pans", "camera panning", "camera tilt", "camera tilts", "camera tilting",
  "camera zoom", "camera zooms", "camera zooming", "camera dolly",
  "camera track", "camera tracks", "camera tracking", "camera orbit", "camera orbits", "camera orbiting",
  "camera crane", "camera cranes", "camera push", "camera pushes", "camera pushing",
  "camera pull", "camera pulls", "camera pulling",
  "pan", "pans", "panning", "zoom", "zooms", "zooming", "dolly", "tracking shot", "crane shot",
  "orbit", "orbits", "orbiting", "tilt", "tilts", "tilting", "handheld", "whip pan", "whip pans", "push-in", "pull-out",
])})\\b`, "gi");
const NEGATION_WORDS = new Set(["no", "not", "never", "without", "avoid",
  "don't", "doesn't", "isn't", "aren't", "wasn't", "weren't", "won't", "can't", "cannot",
  "couldn't", "shouldn't", "wouldn't", "didn't"]);
function negatedBefore(text, index) {
  const tokens = text.slice(0, index).toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) || [];
  return tokens.slice(-3).some(token => NEGATION_WORDS.has(token));
}
function unnegatedPhrase(text, pattern) {
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (!match[0]) { pattern.lastIndex++; continue; }
    if (!negatedBefore(text, match.index)) return match[0];
  }
  return null;
}
export function directiveConflict(type, instruction) {
  const kind = type && typeof type === "object" ? type.type : type;
  if (typeof instruction !== "string" || !instruction.trim()) return null;
  if (kind === "camera") {
    const phrase = unnegatedPhrase(instruction, CAMERA_MOTION_PATTERN);
    if (phrase) return { directive: kind, category: "camera motion", phrase };
  } else if (kind === "shots" || kind === "start_anchor") {
    const phrase = unnegatedPhrase(instruction, CUT_TRANSITION_PATTERN);
    if (phrase) return { directive: kind, category: "cut or transition", phrase };
  }
  return null;
}
export function instructionConflicts(instruction, directives = []) {
  if (!Array.isArray(directives)) return [];
  return directives.map(directive => directiveConflict(directive?.type, instruction)).filter(Boolean);
}

export function newChunk(seconds = 10, range = DEFAULT_DURATION_RANGE) {
  return { id: createSessionId(), duration: duration(seconds, range), instruction: "", instructionSource: "manual", instructionLocked: false, prompt: "", promptSource: "manual", promptLocked: false, additions: [], exclusions: [], undo: [], undoSource: [], redo: [], redoSource: [], directives: [], locked: false };
}
export const INITIAL_SEQUENCE_BRIEF = `An animated character sings while moving naturally through a simple scene.
Around 6 seconds, the character starts a small dance and keeps singing through the end.`;
export function newSequence() {
  return { version: 1, outputFormat: "official", brief: INITIAL_SEQUENCE_BRIEF, instructions: DEFAULT_SEQUENCE_INSTRUCTIONS, outlineInstructions: DEFAULT_OUTLINE_INSTRUCTIONS, automation: { ...DEFAULT_AUTOMATION }, defaultDuration: 10, durationRange: { ...DEFAULT_DURATION_RANGE }, maxChunks: DEFAULT_MAX_CHUNKS, planPreview: null, aspectRatio: "16:9", first: null, last: null, references: [], chunks: [newChunk()], copyFormat: { format: "prompts", template: "{prompt}", separator: "\n\n" } };
}
export function timeline(state) {
  let start = 0;
  return state.chunks.map((chunk, index) => {
    const end = start + chunk.duration;
    const item = { ...chunk, index: index + 1, start, end };
    start = end;
    return item;
  });
}
export function addChunk(state) {
  if (!canAddChunk(state)) throw Error(`Scene limit of ${maxChunksFor(state)} reached. Raise the maximum scenes before adding more.`);
  const chunk = newChunk(state.defaultDuration, state.durationRange);
  state.chunks.push(chunk);
  return chunk;
}
export function deleteChunk(state, id) {
  if (state.chunks.length <= 1 || !state.chunks.some(c => c.id === id)) return { deleted: null, clearedAnchors: [] };
  state.chunks = state.chunks.filter(c => c.id !== id);
  const clearedAnchors = [];
  for (const chunk of state.chunks) {
    if (!Array.isArray(chunk.directives) || !chunk.directives.some(d => d?.type === "start_anchor" && d.target === id)) continue;
    chunk.directives = chunk.directives.filter(d => !(d?.type === "start_anchor" && d.target === id));
    clearedAnchors.push(chunk.id);
  }
  prunePlanPreview(state);
  const clearedFrames = clearConflictingFrameAnchors(state);
  return clearedFrames.length ? { deleted: id, clearedAnchors, clearedFrames } : { deleted: id, clearedAnchors };
}
export function effectiveMedia(state, id, assets) {
  const index = state.chunks.findIndex(c => c.id === id);
  const chunk = state.chunks[index];
  if (!chunk) return [];
  const selected = [...new Set([...state.references.filter(a => !chunk.exclusions.includes(a)), ...chunk.additions])];
  const items = selected.map(assetId => ({ assetId, role: "Reference" }));
  const directives = Array.isArray(chunk.directives) ? chunk.directives : [];
  const scoped = role => directives.find(directive => directive?.type === "frame_anchor" && directive.role === role)?.asset;
  const first = index === 0 && state.first ? state.first : scoped("first");
  const last = index === state.chunks.length - 1 && state.last ? state.last : scoped("last");
  if (first) items.unshift({ assetId: first, role: "First frame" });
  if (last) items.push({ assetId: last, role: "Last frame" });
  const counters = { image: 0, video: 0, audio: 0 };
  return items.map(item => {
    const asset = assets.find(a => a.id === item.assetId);
    const type = asset?.type || "image";
    const tag = `<${{image:"Picture",video:"Video",audio:"Audio"}[type]} ${++counters[type]}>`;
    return { ...item, asset, tag };
  });
}
export const missingReference = text => /<Missing (Picture|Video|Audio) \d+>/.test(text);

// Keep the previous labels even after an asset leaves the media panel. Each
// chunk numbers its own media and one image may occupy two different roles.
export function syncChunkLabels(state, assets, previous, updateRefine) {
  const next = new Map();
  for (const c of state.chunks) {
    const labels = effectiveMedia(state, c.id, assets).map(m => ({
      id: m.role + ":" + m.assetId, type: m.asset?.type || "image", reference: m.tag, mode: "Reference",
    }));
    next.set(c.id, labels);
    const before = previous?.get(c.id);
    if (!before?.length || before.every((v,i) => v.id === labels[i]?.id && v.type === labels[i]?.type)) continue;
    const remap = referenceTextRemapper(before, labels);
    c.prompt = remap(c.prompt);
    c.instruction = remap(c.instruction);
    c.undo = (c.undo || []).map(remap);
    c.redo = (c.redo || []).map(remap);
    updateRefine(c.id, remap);
  }
  return next;
}

// Export metadata belongs here, never in stored prompts or inference inputs.
export function aggregate(state, { format = "prompts", template = "{prompt}", separator = "\n\n" } = state.copyFormat || {}) {
  return timeline(state).filter(c => c.prompt.trim()).map(c => {
    if (format === "custom") return template.replace(/\{(prompt|index|start|end|duration)\}/g, (_, key) => String(c[key]));
    if (format === "headings") return `Chunk ${c.index} · ${c.start}–${c.end}s\n${c.prompt}`;
    return c.prompt;
  }).join(format === "custom" ? separator : "\n\n");
}
export function replacePrompt(chunk, prompt) {
  (chunk.undo ||= []).push(chunk.prompt);
  (chunk.undoSource ||= []).push(chunk.promptSource === "ai" ? "ai" : "manual");
  chunk.redo = []; chunk.redoSource = [];
  chunk.prompt = prompt;
  chunk.promptSource = "ai";
  chunk.promptLocked = false;
  delete chunk.attention;
}
export function revisePrompt(chunk, direction) {
  const source = chunk[direction];
  if (!source?.length) return;
  const opposite = direction === "undo" ? "redo" : "undo";
  const sources = direction === "undo" ? (chunk.undoSource ||= []) : (chunk.redoSource ||= []);
  const oppositeSources = direction === "undo" ? (chunk.redoSource ||= []) : (chunk.undoSource ||= []);
  oppositeSources.push(chunk.promptSource === "ai" ? "ai" : "manual");
  (chunk[opposite] ||= []).push(chunk.prompt);
  chunk.prompt = source.pop();
  chunk.promptSource = sources.length && sources.pop() === "ai" ? "ai" : "manual";
  chunk.promptLocked = chunk.promptSource === "manual" && chunk.prompt.trim() !== "";
  delete chunk.attention;
}
export function removeReference(state, chunk, id) {
  chunk.additions = chunk.additions.filter(x => x !== id);
  if (state.references.includes(id)) chunk.exclusions = [...new Set([...chunk.exclusions, id])];
}
export function assignReference(state, chunk, id, previous = null) {
  if (previous && previous !== id) removeReference(state, chunk, previous);
  chunk.exclusions = chunk.exclusions.filter(x => x !== id);
  if (!state.references.includes(id)) chunk.additions = [...new Set([...chunk.additions, id])];
}
export function reconcileMedia(state, assets) {
  const available = new Set(assets.map(a => a.id));
  const images = new Set(assets.filter(a => a.type === "image").map(a => a.id));
  const fingerprint = () => JSON.stringify([state.first, state.last, state.references,
    state.chunks.map(c => [c.additions, c.exclusions, (c.directives || []).map(d => d?.type === "frame_anchor" ? [d.role, d.asset] : null)])]);
  const before = fingerprint();
  for (const key of ["first", "last"]) if (!available.has(state[key])) state[key] = null;
  state.references = state.references.filter(id => available.has(id));
  for (const c of state.chunks) {
    for (const key of ["additions", "exclusions"]) c[key] = c[key].filter(id => available.has(id));
    if (Array.isArray(c.directives)) {
      const directives = c.directives.filter(d => !(d?.type === "frame_anchor" && (!available.has(d.asset) || !images.has(d.asset))));
      if (directives.length !== c.directives.length) c.directives = directives;
    }
  }
  return before !== fingerprint();
}
export function sequenceInputs(state) {
  const {version, brief, instructions, outlineInstructions, automation, defaultDuration, durationRange, maxChunks, aspectRatio, first, last, references, outputFormat} = state;
  const earlier = [];
  const chunks = state.chunks.map(({id,duration,instruction,instructionSource,instructionLocked,prompt,promptSource,promptLocked,additions,exclusions,attention,directives,locked}) => {
    const item = {id,duration,instruction,instructionSource:instructionSource === "outline" ? "outline" : "manual",instructionLocked:instructionLocked === true,prompt,promptSource:promptSource === "ai" ? "ai" : "manual",promptLocked:promptLocked === true,additions,exclusions,directives:sanitizeChunkDirectives(directives, earlier),locked:locked === true,...(attention ? {attention} : {})};
    earlier.push(id);
    return item;
  });
  return {version, brief, instructions, outlineInstructions:normalizeOutlineInstructions(outlineInstructions), automation:normalizeAutomation(automation), defaultDuration, durationRange:normalizeDurationRange(durationRange), maxChunks:normalizeMaxChunks(maxChunks), aspectRatio, first, last, references, outputFormat:outputFormat || "official", chunks};
}
export function saveSequence(storage, state) {
  // The plan preview is live workspace state; only explicit saves keep it.
  const saved = state && typeof state === "object" ? { ...state } : state;
  if (saved && typeof saved === "object") delete saved.planPreview;
  storage?.setItem(SEQUENCE_STORAGE_KEY, JSON.stringify(saved));
}
function normalizeStoredSequence(value, fallback) {
  if (value?.version !== 1 || !Array.isArray(value.chunks) || !value.chunks.length) return fallback;
  const strings = a => Array.isArray(a) ? [...new Set(a.filter(x => typeof x === "string"))] : [];
  const outputFormat = value.outputFormat === "compact" ? "compact" : "official";
  const range = normalizeDurationRange(value.durationRange);
  const ids = new Set(), earlier = [];
  const chunks = value.chunks.map(c => {
    const source = c && typeof c === "object" && !Array.isArray(c) ? c : {};
    const id = typeof source.id === "string" && source.id && !ids.has(source.id) ? source.id : newChunk(undefined, range).id;
    ids.add(id);
    const undo = Array.isArray(source.undo) ? source.undo.filter(x => typeof x === "string") : [];
    const redo = Array.isArray(source.redo) ? source.redo.filter(x => typeof x === "string") : [];
    const sources = (raw, length) => Array.from({ length }, (_, index) => raw?.[index] === "ai" ? "ai" : "manual");
    const chunk = { ...newChunk(undefined, range), ...source, id, duration: duration(source.duration, range),
      instruction: typeof source.instruction === "string" ? source.instruction : "", prompt: typeof source.prompt === "string" ? source.prompt : "",
      instructionSource: source.instructionSource === "outline" ? "outline" : "manual",
      instructionLocked: source.instructionLocked === true,
      promptSource: source.promptSource === "ai" ? "ai" : "manual",
      promptLocked: source.promptLocked === true,
      additions: strings(source.additions), exclusions: strings(source.exclusions),
      undo, undoSource: sources(source.undoSource, undo.length),
      redo, redoSource: sources(source.redoSource, redo.length),
      directives: sanitizeChunkDirectives(source.directives, earlier),
      locked: source.locked === true };
    if (typeof source.attention === "string" && source.attention) chunk.attention = source.attention.slice(0, 8000);
    else delete chunk.attention;
    earlier.push(id);
    return chunk;
  });
  const clean = { ...fallback, ...value, version: 1, outputFormat, brief: typeof value.brief === "string" ? value.brief : "",
    instructions: normalizeSequenceInstructions(value.instructions, outputFormat),
    outlineInstructions: normalizeOutlineInstructions(value.outlineInstructions),
    automation: normalizeAutomation(value.automation),
    defaultDuration: duration(value.defaultDuration, range), durationRange: range,
    aspectRatio: ["1:1","2:3","3:2","3:4","4:3","9:16","16:9","21:9"].includes(value.aspectRatio) ? value.aspectRatio : fallback.aspectRatio,
    first: typeof value.first === "string" ? value.first : null, last: typeof value.last === "string" ? value.last : null,
    references: strings(value.references),
    copyFormat: { format: value.copyFormat?.format === "custom" ? "custom" : "prompts",
      template: typeof value.copyFormat?.template === "string" ? value.copyFormat.template.slice(0,8000) : "{prompt}",
      separator: typeof value.copyFormat?.separator === "string" ? value.copyFormat.separator.slice(0,2000) : "\n\n" },
    chunks };
  clean.maxChunks = Math.min(MAX_SEQUENCE_CHUNKS, Math.max(normalizeMaxChunks(value.maxChunks), chunks.length));
  clean.planPreview = normalizePlanPreview(value.planPreview, chunks.map(chunk => chunk.id));
  clearConflictingFrameAnchors(clean);
  return clean;
}
export function normalizeSequence(value) {
  return normalizeStoredSequence(value, newSequence());
}
export function loadSequence(storage) {
  const fallback = newSequence();
  try {
    const value = JSON.parse(storage?.getItem(SEQUENCE_STORAGE_KEY) || "null");
    return normalizeStoredSequence(value, fallback);
  } catch { return fallback; }
}
