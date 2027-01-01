import { createSessionId } from "./compat.js";
import {
  applyDurationRange, canAddChunk, clearConflictingFrameAnchors, maxChunksFor, newChunk, normalizeDurationRange, prunePlanPreview,
} from "./sequence_state.js";

const cloneDirective = directive => {
  if (directive.type === "start_anchor") return { type: "start_anchor", target: directive.target };
  if (directive.type === "frame_anchor") return { type: "frame_anchor", role: directive.role, asset: directive.asset };
  return { type: directive.type };
};

export function clearInvalidStartAnchors(state) {
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  const cleared = [];
  chunks.forEach((chunk, index) => {
    if (!Array.isArray(chunk.directives)) return;
    const earlier = new Set(chunks.slice(0, index).map(item => item.id));
    const directives = chunk.directives.filter(directive =>
      directive?.type !== "start_anchor" || (typeof directive.target === "string" && earlier.has(directive.target)));
    if (directives.length === chunk.directives.length) return;
    chunk.directives = directives;
    cleared.push(chunk.id);
  });
  return cleared;
}

export function moveChunk(state, id, offset) {
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  const index = chunks.findIndex(chunk => chunk.id === id);
  const target = index + offset;
  if (!Number.isInteger(offset) || offset === 0 || index < 0 || target < 0 || target >= chunks.length) {
    return { moved: false, clearedAnchors: [], clearedFrames: [] };
  }
  const [chunk] = chunks.splice(index, 1);
  chunks.splice(target, 0, chunk);
  const clearedAnchors = clearInvalidStartAnchors(state);
  const clearedFrames = clearConflictingFrameAnchors(state);
  prunePlanPreview(state);
  return { moved: true, clearedAnchors, clearedFrames };
}

export function duplicateChunk(state, id) {
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  const index = chunks.findIndex(chunk => chunk.id === id);
  if (index < 0) throw Error("That scene no longer exists.");
  if (!canAddChunk(state)) {
    throw Error(`Scene limit of ${maxChunksFor(state)} reached. Raise the maximum scenes before duplicating.`);
  }
  const source = chunks[index];
  const copy = {
    ...newChunk(source.duration, state.durationRange),
    id: createSessionId(),
    instruction: typeof source.instruction === "string" ? source.instruction : "",
    instructionSource: source.instructionSource === "outline" ? "outline" : "manual",
    instructionLocked: source.instructionLocked === true,
    prompt: typeof source.prompt === "string" ? source.prompt : "",
    promptSource: source.promptSource === "ai" ? "ai" : "manual",
    promptLocked: source.promptLocked === true,
    ...(typeof source.attention === "string" && source.attention ? { attention: source.attention.slice(0, 8000) } : {}),
    additions: [...(Array.isArray(source.additions) ? source.additions : [])],
    exclusions: [...(Array.isArray(source.exclusions) ? source.exclusions : [])],
    directives: (Array.isArray(source.directives) ? source.directives : []).map(cloneDirective),
    locked: source.locked === true,
  };
  chunks.splice(index + 1, 0, copy);
  prunePlanPreview(state);
  return { id: copy.id, chunk: copy };
}

export function setAllDurations(state, value) {
  const range = normalizeDurationRange(state?.durationRange);
  const number = Number(value);
  if (value === "" || value === null || value === undefined || !Number.isFinite(number)) {
    throw Error("Enter a whole number of seconds to set every scene duration.");
  }
  const seconds = Math.max(range.min, Math.min(range.max, Math.round(number)));
  for (const chunk of state?.chunks || []) chunk.duration = seconds;
  return seconds;
}

export function clampDurations(state) {
  applyDurationRange(state, state.durationRange);
  return (state?.chunks || []).map(chunk => chunk.duration);
}

export function scaleDurationsToTotal(state, value) {
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  if (!chunks.length) throw Error("Add at least one scene before scaling durations.");
  const total = Number(value);
  if (value === "" || value === null || value === undefined || !Number.isFinite(total) || !Number.isInteger(total)) {
    throw Error("Enter a whole total duration in seconds.");
  }
  const range = normalizeDurationRange(state.durationRange);
  const minimum = chunks.length * range.min, maximum = chunks.length * range.max;
  if (total < minimum || total > maximum) {
    throw Error(`Total duration must be between ${minimum} and ${maximum} seconds for ${chunks.length} scene${chunks.length === 1 ? "" : "s"}.`);
  }
  const current = chunks.map(chunk => Math.max(range.min, Math.min(range.max, Math.round(Number(chunk.duration) || range.min))));
  const sum = current.reduce((left, right) => left + right, 0);
  const raw = current.map(duration => duration * total / sum);
  const next = raw.map(ideal => Math.max(range.min, Math.min(range.max, Math.round(ideal))));
  let delta = total - next.reduce((left, right) => left + right, 0);
  const error = index => raw[index] - next[index];
  let guard = 0;
  while (delta !== 0) {
    if (++guard > 10000) throw Error("Could not scale every duration to the requested total.");
    let pick = -1;
    if (delta > 0) {
      for (let index = 0; index < next.length; index++) {
        if (next[index] >= range.max) continue;
        if (pick < 0 || error(index) > error(pick)) pick = index;
      }
      if (pick < 0) throw Error("Could not scale every duration to the requested total.");
      next[pick]++;
      delta--;
    } else {
      for (let index = 0; index < next.length; index++) {
        if (next[index] <= range.min) continue;
        if (pick < 0 || error(index) < error(pick)) pick = index;
      }
      if (pick < 0) throw Error("Could not scale every duration to the requested total.");
      next[pick]--;
      delta++;
    }
  }
  chunks.forEach((chunk, index) => { chunk.duration = next[index]; });
  return next.slice();
}
