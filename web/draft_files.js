import { newSequence, newChunk, DEFAULT_DURATION_RANGE, MIN_CHUNK_DURATION, MAX_CHUNK_DURATION, normalizeSequenceInstructions, validateChunkDirectives } from "./sequence_state.js";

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
    const sourceIds = new Set(), earlier = [], idMap = new Map();
    const chunks = d.chunks.map(c => {
      if (!c || typeof c !== "object" || Array.isArray(c)) throw Error("Invalid draft chunk.");
      if (typeof c.id !== "string" || !c.id) throw Error("Sequence chunks need identities.");
      if (sourceIds.has(c.id)) throw Error("Sequence chunks need unique identities.");
      sourceIds.add(c.id);
      const directives = draftDirectives(c.directives, earlier);
      const chunk = { ...newChunk(seconds(c.duration, range.min, range.max, "draft chunk duration"), range),
        instruction: text(c.instruction), prompt: text(c.prompt, 100000),
        ...(c.attention ? {attention:text(c.attention)} : {}),
        directives: directives.map(directive => directive.type === "start_anchor" ? { type:"start_anchor", target:idMap.get(directive.target) } : { type:directive.type }) };
      idMap.set(c.id, chunk.id);
      earlier.push(c.id);
      return chunk;
    });
    content = { ...newSequence(), brief: text(d.brief, Infinity), instructions: normalizeSequenceInstructions(text(d.instructions, 32000), d.outputFormat),
      aspectRatio: d.aspectRatio, defaultDuration: seconds(d.defaultDuration, range.min, range.max, "draft default duration"),
      durationRange: { ...range }, outputFormat: d.outputFormat, chunks,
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
