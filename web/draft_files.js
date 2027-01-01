import { newSequence, newChunk, DEFAULT_DURATION_RANGE, MIN_CHUNK_DURATION, MAX_CHUNK_DURATION, DEFAULT_MAX_CHUNKS, MAX_SEQUENCE_CHUNKS, normalizeSequenceInstructions, validateChunkDirectives, normalizeAutomation, OUTLINE_MIN_SCENES, OUTLINE_MAX_SCENES, OUTLINE_MAX_TOTAL_SECONDS, DEFAULT_AUTOMATION, DEFAULT_OUTLINE_INSTRUCTIONS } from "./sequence_state.js";

const MODES = ["T2VA", "I2VA", "FL2VA", "L2VA", "Reference", "H3Image"];
const RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9", "21:9"];
function text(value, max = 8000) {
  if (typeof value !== "string" || value.length > max) throw Error("Invalid or oversized draft text.");
  return value;
}
function seconds(value, min, max, label = "duration") {
  if (!Number.isInteger(value) || value < min || value > max) throw Error(`Invalid ${label}: expected a whole number of seconds from ${min} to ${max}.`);
  return value;
}
function sequenceDurationRange(value) {
  if (value === undefined) return { ...DEFAULT_DURATION_RANGE };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid Sequence duration range.");
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("min") || !keys.includes("max")) throw Error("Invalid Sequence duration range: use exactly min and max.");
  const { min, max } = value;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < MIN_CHUNK_DURATION || max > MAX_CHUNK_DURATION || min > max) throw Error(`Invalid Sequence duration range: use whole seconds from ${MIN_CHUNK_DURATION} to ${MAX_CHUNK_DURATION} with min no larger than max.`);
  return { min, max };
}
function draftDirectives(value, earlierIds) {
  if (value === undefined) return [];
  return validateChunkDirectives(value, earlierIds);
}
const AUTOMATION_KEYS = ["structure", "count", "min", "max", "durations", "directions", "totalSeconds", "autoApply"];
function outlineInstructionsText(value) {
  if (value === undefined) return DEFAULT_OUTLINE_INSTRUCTIONS;
  if (typeof value !== "string" || value.length > 32000) throw Error("Invalid Sequence outline instructions: expected text of at most 32000 characters.");
  return value;
}
function automationCount(value, key, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < OUTLINE_MIN_SCENES || value > OUTLINE_MAX_SCENES)
    throw Error(`Invalid Sequence automation ${key}: expected a whole number from ${OUTLINE_MIN_SCENES} to ${OUTLINE_MAX_SCENES}.`);
  return value;
}
function sequenceAutomation(value) {
  if (value === undefined) return normalizeAutomation({ ...DEFAULT_AUTOMATION });
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid Sequence automation settings.");
  const unknown = Object.keys(value).find(key => !AUTOMATION_KEYS.includes(key));
  if (unknown !== undefined) throw Error(`Invalid Sequence automation settings: unknown field "${unknown}".`);
  let structure = DEFAULT_AUTOMATION.structure;
  if (value.structure !== undefined) {
    if (!["keep", "exact", "range"].includes(value.structure)) throw Error("Invalid Sequence automation structure: expected keep, exact or range.");
    structure = value.structure;
  }
  const count = automationCount(value.count, "count", DEFAULT_AUTOMATION.count);
  const min = automationCount(value.min, "min", DEFAULT_AUTOMATION.min);
  const max = automationCount(value.max, "max", DEFAULT_AUTOMATION.max);
  if (min > max) throw Error(`Invalid Sequence automation range: min ${min} must not be larger than max ${max}.`);
  for (const key of ["durations", "directions", "autoApply"])
    if (value[key] !== undefined && typeof value[key] !== "boolean") throw Error(`Invalid Sequence automation ${key}: expected true or false.`);
  const durations = value.durations === undefined ? DEFAULT_AUTOMATION.durations : value.durations;
  const directions = value.directions === undefined ? DEFAULT_AUTOMATION.directions : value.directions;
  const autoApply = value.autoApply === undefined ? DEFAULT_AUTOMATION.autoApply : value.autoApply;
  let totalSeconds = DEFAULT_AUTOMATION.totalSeconds;
  if (value.totalSeconds !== undefined) {
    if (value.totalSeconds !== null && (!Number.isInteger(value.totalSeconds) || value.totalSeconds < 1 || value.totalSeconds > OUTLINE_MAX_TOTAL_SECONDS))
      throw Error(`Invalid Sequence automation totalSeconds: expected a whole number from 1 to ${OUTLINE_MAX_TOTAL_SECONDS}, or null.`);
    totalSeconds = value.totalSeconds;
  }
  return normalizeAutomation({ structure, count, min, max, durations, directions, totalSeconds, autoApply });
}
function draftLocked(value) {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw Error("Invalid draft chunk lock: expected true or false.");
  return value;
}
function draftInstructionSource(value) {
  if (value === undefined) return "manual";
  if (value !== "manual" && value !== "outline") throw Error('Invalid draft chunk instruction source: expected "manual" or "outline".');
  return value;
}
function draftMaxChunks(value, chunkCount) {
  if (value === undefined) return Math.max(DEFAULT_MAX_CHUNKS, chunkCount);
  if (!Number.isInteger(value) || value < 1 || value > MAX_SEQUENCE_CHUNKS)
    throw Error(`Invalid Sequence maximum scenes: expected a whole number from 1 to ${MAX_SEQUENCE_CHUNKS}.`);
  if (value < chunkCount)
    throw Error(`Invalid Sequence maximum scenes: ${value} is smaller than the ${chunkCount} chunks in this draft.`);
  return value;
}
function draftInstructionLocked(value, instruction) {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw Error("Invalid draft chunk instruction lock: expected true or false.");
  if (value && !instruction.trim()) throw Error("A locked chunk instruction cannot be blank.");
  return value;
}
function draftPromptSource(value) {
  if (value === undefined) return "manual";
  if (value !== "manual" && value !== "ai") throw Error('Invalid draft chunk prompt source: expected "manual" or "ai".');
  return value;
}
function draftPromptLocked(value, prompt) {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw Error("Invalid draft chunk prompt lock: expected true or false.");
  if (value && !prompt.trim()) throw Error("A locked chunk prompt cannot be blank.");
  return value;
}
function draftPlanPreview(value, idMap) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || !value.length) throw Error("Invalid Sequence plan preview: expected a non-empty list.");
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("Invalid Sequence plan preview item.");
    const keys = Object.keys(item);
    if (keys.length !== 3 || !keys.includes("chunkId") || !keys.includes("progression") || !keys.includes("ending"))
      throw Error("Invalid Sequence plan preview item: use exactly chunkId, progression and ending.");
    const { chunkId, progression, ending } = item;
    if (typeof chunkId !== "string" || !chunkId || !idMap.has(chunkId))
      throw Error("Invalid Sequence plan preview chunk: expected a chunk id from this draft.");
    if (seen.has(chunkId)) throw Error("Invalid Sequence plan preview: duplicate chunk id.");
    seen.add(chunkId);
    for (const [key, textValue] of [["progression", progression], ["ending", ending]]) {
      if (typeof textValue !== "string" || !textValue.trim() || textValue.length > 4000)
        throw Error(`Invalid Sequence plan preview ${key}: expected non-empty text of at most 4000 characters.`);
    }
    return { chunkId: idMap.get(chunkId), progression, ending };
  });
}

// Portable text only. Never restore session IDs, paths, credentials or asset bindings.
export function normalizeDraft(value) {
  if (value?.format !== "h3-writer-draft" || value.version !== 1) throw Error("Choose a supported H3 Writer draft JSON file.");
  const d = value.content;
  if (!d || !RATIOS.includes(d.aspectRatio)) throw Error("Invalid draft settings.");
  let content;
  if (value.kind === "sequence") {
    if (!Array.isArray(d.chunks) || !d.chunks.length || d.chunks.length > 100) throw Error("A draft must contain 1-100 chunks.");
    if (!["official", "compact"].includes(d.outputFormat)) throw Error("Invalid Sequence output format.");
    const range = sequenceDurationRange(d.durationRange);
    const maxChunks = draftMaxChunks(d.maxChunks, d.chunks.length);
    const sourceIds = new Set(), earlier = [], idMap = new Map();
    const chunks = d.chunks.map(c => {
      if (!c || typeof c !== "object" || Array.isArray(c)) throw Error("Invalid draft chunk.");
      if (typeof c.id !== "string" || !c.id) throw Error("Sequence chunks need identities.");
      if (sourceIds.has(c.id)) throw Error("Sequence chunks need unique identities.");
      sourceIds.add(c.id);
      const directives = draftDirectives(c.directives, earlier);
      const instruction = text(c.instruction), prompt = text(c.prompt, 100000);
      const chunk = { ...newChunk(seconds(c.duration, range.min, range.max, "draft chunk duration"), range),
        instruction, prompt,
        locked: draftLocked(c.locked), instructionSource: draftInstructionSource(c.instructionSource),
        instructionLocked: draftInstructionLocked(c.instructionLocked, instruction),
        promptSource: draftPromptSource(c.promptSource),
        promptLocked: draftPromptLocked(c.promptLocked, prompt),
        ...(c.attention ? {attention:text(c.attention)} : {}),
        directives: directives.filter(directive => directive.type !== "frame_anchor").map(directive => directive.type === "start_anchor" ? { type:"start_anchor", target:idMap.get(directive.target) } : { type:directive.type }) };
      idMap.set(c.id, chunk.id);
      earlier.push(c.id);
      return chunk;
    });
    const planPreview = draftPlanPreview(d.planPreview, idMap);
    content = { ...newSequence(), brief: text(d.brief, Infinity), instructions: normalizeSequenceInstructions(text(d.instructions, 32000), d.outputFormat),
      outlineInstructions: outlineInstructionsText(d.outlineInstructions), automation: sequenceAutomation(d.automation),
      aspectRatio: d.aspectRatio, defaultDuration: seconds(d.defaultDuration, range.min, range.max, "draft default duration"),
      durationRange: { ...range }, outputFormat: d.outputFormat, maxChunks, planPreview, chunks,
      copyFormat: { format: d.copyFormat?.format === "custom" ? "custom" : "prompts",
        template: text(d.copyFormat?.template ?? "{prompt}"), separator: text(d.copyFormat?.separator ?? "\n\n", 2000) } };
  } else if (value.kind === "single" && MODES.includes(d.mode)) {
    content = { mode:d.mode, ...(d.mode === "H3Image" ? { imageTask:d.imageTask === "edit" ? "edit" : "describe" } : {}), aspectRatio:d.aspectRatio, duration:seconds(d.duration,1,20),
      brief:text(d.brief, Infinity), prompt:text(d.prompt,100000), instructions:d.instructions === null ? null : text(d.instructions, 32000) };
  } else throw Error("Unsupported draft type.");
  const media = Array.isArray(value.media) ? value.media.slice(0,100).map(n => text(n,2000)) : [];
  return { format:"h3-writer-draft", version:1, kind:value.kind, content, media };
}

export function parseDraft(source) {
  if (source.length > 2_000_000) throw Error("Draft file is too large (maximum 2 MB).");
  let value;
  try { value = JSON.parse(source); } catch { throw Error("The draft is not valid JSON."); }
  return normalizeDraft(value);
}

export function draftFile(kind, content, media = []) {
  const value = normalizeDraft({format:"h3-writer-draft", version:1, kind, content, media});
  if (new Blob([JSON.stringify(value,null,2)]).size > 2_000_000) throw Error("Draft file is too large (maximum 2 MB).");
  return value;
}

export function draftFilename(kind, now = new Date()) {
  const pad = value => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("-");
  return `h3-${kind === "sequence" ? "sequence" : "single"}-${date}_${time}.json`;
}
