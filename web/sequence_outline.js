import {
  DEFAULT_AUTOMATION, DEFAULT_OUTLINE_INSTRUCTIONS, OUTLINE_MAX_SCENES, OUTLINE_MIN_SCENES,
  clearConflictingFrameAnchors, duration, isKeepChunk, maxChunksFor, newChunk, normalizeAutomation, normalizeDurationRange,
} from "./sequence_state.js";

export {
  DEFAULT_AUTOMATION, DEFAULT_OUTLINE_INSTRUCTIONS, OUTLINE_MAX_SCENES, OUTLINE_MIN_SCENES,
  isKeepChunk, normalizeAutomation,
};

// Plain-language reason the Storyboard Plan action is unavailable, or null.
export function planBlockReason(state) {
  const automation = normalizeAutomation(state?.automation);
  if (automation.totalSeconds !== null && !automation.durations) {
    return "Turn on AI durations to use a total duration target.";
  }
  const active = automation.structure !== "keep" || automation.durations || automation.directions;
  if (!active) return "Choose a scene structure, AI durations or AI directions to plan a storyboard.";
  const kept = (Array.isArray(state?.chunks) ? state.chunks : []).filter(isKeepChunk).length;
  const scenes = kept === 1 ? "scene" : "scenes";
  const verb = kept === 1 ? "exceeds" : "exceed";
  if (automation.structure === "exact" && kept > automation.count) {
    return `${kept} kept ${scenes} ${verb} the exact ${automation.count}-scene storyboard. Unlock a scene or raise the count.`;
  }
  if (automation.structure === "range" && kept > automation.max) {
    return `${kept} kept ${scenes} ${verb} the maximum of ${automation.max} scene${automation.max === 1 ? "" : "s"}. Unlock a scene or raise the maximum.`;
  }
  const limit = maxChunksFor(state);
  const planned = automation.structure === "exact" ? automation.count : automation.structure === "range" ? automation.max : 0;
  if (planned > limit) {
    return `Storyboard planning can create up to ${planned} scenes, above the configured maximum of ${limit}. Raise the maximum scenes or lower the storyboard scene count.`;
  }
  const target = outlineTargetRange(state, automation);
  if (target && !target.reachable) {
    return `The total duration target of ${target.target} seconds is not reachable: with the current structure, duration range and fixed KEEP scenes, the storyboard can total ${formatTargetSegments(target.segments)} seconds. Adjust the target, scene count or duration range.`;
  }
  return null;
}

function formatTargetSegments(segments) {
  const parts = segments.map(segment => segment.min === segment.max ? String(segment.min) : `${segment.min}–${segment.max}`);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} or ${parts.at(-1)}`;
}

// Reachable total-duration set for the current chunks, KEEP scenes and duration range.
// Range structure allows each new-scene count; only totals inside a merged interval are reachable.
export function outlineTargetRange(state, automation) {
  const settings = normalizeAutomation(automation ?? state?.automation);
  if (settings.totalSeconds === null) return null;
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  const kept = chunks.filter(isKeepChunk);
  const keepTotal = kept.reduce((sum, chunk) => sum + (Number.isInteger(chunk.duration) ? chunk.duration : 0), 0);
  const keepCount = kept.length;
  const range = normalizeDurationRange(state?.durationRange);
  let newMin, newMax;
  if (settings.structure === "keep") {
    newMin = newMax = Math.max(0, chunks.length - keepCount);
  } else if (settings.structure === "exact") {
    newMin = newMax = Math.max(0, settings.count - keepCount);
  } else {
    newMin = Math.max(0, settings.min - keepCount);
    newMax = Math.max(0, settings.max - keepCount);
  }
  const segments = [];
  for (let count = newMin; count <= newMax; count++) {
    const low = keepTotal + count * range.min;
    const high = keepTotal + count * range.max;
    const last = segments.at(-1);
    if (last && low <= last.max + 1) last.max = Math.max(last.max, high);
    else segments.push({ min: low, max: high });
  }
  const min = segments[0]?.min ?? keepTotal;
  const max = segments.at(-1)?.max ?? keepTotal;
  return {
    target: settings.totalSeconds,
    min,
    max,
    segments,
    reachable: segments.some(segment => settings.totalSeconds >= segment.min && settings.totalSeconds <= segment.max),
  };
}

// Ephemeral review model: the operator may edit new scenes before an explicit Apply.
export function reviewFromOutline(state, outline) {
  const automation = normalizeAutomation(outline?.automation ?? state?.automation);
  const durationRange = normalizeDurationRange(state?.durationRange ?? outline?.duration_range);
  const chunks = new Map((Array.isArray(state?.chunks) ? state.chunks : []).map(chunk => [chunk.id, chunk]));
  const scenes = (Array.isArray(outline?.scenes) ? outline.scenes : []).map(scene => {
    if (scene && typeof scene.keep_id === "string") {
      const chunk = chunks.get(scene.keep_id);
      return { keep: true, keepId: scene.keep_id, duration: chunk?.duration ?? 0, instruction: chunk?.instruction ?? "" };
    }
    const instruction = typeof scene?.instruction === "string" ? scene.instruction : "";
    return {
      keep: false,
      duration: Number.isInteger(scene?.duration) ? scene.duration : duration(state?.defaultDuration, durationRange),
      instruction,
      initialInstruction: instruction,
      aiInstruction: automation.directions,
      durationEdited: false,
    };
  });
  const totalSeconds = Number.isFinite(outline?.total_seconds)
    ? outline.total_seconds
    : scenes.reduce((sum, scene) => sum + scene.duration, 0);
  return {
    scenes,
    automation,
    durationRange,
    brief: typeof state?.brief === "string" ? state.brief : "",
    requiredSeconds: Number.isFinite(outline?.required_seconds) ? outline.required_seconds : null,
    totalSeconds,
  };
}

// Duration Apply will actually use: explicit review edits win; otherwise untoggled
// Keep slots follow the current chunk (and off-duration count modes the current default).
export function resolvedReviewDuration(state, review, scene, index) {
  const automation = normalizeAutomation(review?.automation ?? state?.automation);
  const range = normalizeDurationRange(state?.durationRange);
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  if (scene?.keep) {
    const chunk = chunks.find(item => item.id === scene.keepId);
    return Number.isInteger(chunk?.duration) ? chunk.duration : 0;
  }
  if (scene?.durationEdited === true || automation.durations) return scene?.duration;
  if (automation.structure === "keep") {
    const current = chunks[index];
    return Number.isInteger(current?.duration) ? current.duration : scene?.duration;
  }
  return duration(state?.defaultDuration, range);
}

// What Apply would remove or clear, so the review can warn before the operator commits.
export function reviewWarning(state, review) {
  const current = Array.isArray(state?.chunks) ? state.chunks : [];
  const keptIds = new Set((Array.isArray(review?.scenes) ? review.scenes : []).filter(scene => scene?.keep).map(scene => scene.keepId));
  const dropped = current.filter(chunk => !keptIds.has(chunk.id));
  const droppedIds = dropped.map(chunk => chunk.id);
  const droppedSet = new Set(droppedIds);
  const clearedAnchors = current
    .filter(chunk => keptIds.has(chunk.id) && (Array.isArray(chunk.directives) ? chunk.directives : [])
      .some(directive => directive?.type === "start_anchor" && droppedSet.has(directive.target)))
    .map(chunk => chunk.id);
  const scenes = Array.isArray(review?.scenes) ? review.scenes : [];
  const first = scenes[0]?.keep ? current.find(chunk => chunk.id === scenes[0].keepId) : null;
  const last = scenes.at(-1)?.keep ? current.find(chunk => chunk.id === scenes.at(-1).keepId) : null;
  const clearedFrames = [];
  if (state?.first && (first?.directives || []).some(directive => directive?.type === "frame_anchor" && directive.role === "first")) {
    clearedFrames.push({ chunkId: first.id, role: "first" });
  }
  if (state?.last && (last?.directives || []).some(directive => directive?.type === "frame_anchor" && directive.role === "last")) {
    clearedFrames.push({ chunkId: last.id, role: "last" });
  }
  const parts = [];
  if (dropped.length) {
    const labels = dropped.map(chunk => `Chunk ${current.indexOf(chunk) + 1}`).join(", ");
    parts.push(`Apply will drop ${dropped.length} current ${dropped.length === 1 ? "chunk" : "chunks"} (${labels}). Their prompts and directions are not kept.`);
  }
  if (clearedAnchors.length) {
    parts.push(`${clearedAnchors.length} start-anchor directive${clearedAnchors.length === 1 ? "" : "s"} on kept ${clearedAnchors.length === 1 ? "chunk" : "chunks"} will be cleared.`);
  }
  if (clearedFrames.length) {
    parts.push(`${clearedFrames.length} scene frame anchor${clearedFrames.length === 1 ? "" : "s"} will be cleared because the global First/Last frame takes precedence on the new boundary.`);
  }
  return { droppedIds, clearedAnchors, clearedFrames, message: parts.join(" ") };
}

// Explicit Apply: preserve KEEP objects and order, replace unlocked scenes, clear stale anchors.
export function applyOutlineReview(state, review) {
  const chunks = Array.isArray(state?.chunks) ? state.chunks : [];
  const scenes = Array.isArray(review?.scenes) ? review.scenes : [];
  if (!scenes.length) throw Error("The storyboard has no scenes.");
  const range = normalizeDurationRange(state?.durationRange);
  const automation = normalizeAutomation(review?.automation ?? state?.automation);
  const currentAutomation = normalizeAutomation(state?.automation);
  if (JSON.stringify(automation) !== JSON.stringify(currentAutomation)) {
    throw Error("Storyboard settings changed since this outline was planned. Plan again.");
  }
  if (review.brief !== undefined && review.brief !== (typeof state?.brief === "string" ? state.brief : "")) {
    throw Error("The Creative Brief changed since this outline was planned. Plan again.");
  }
  const byId = new Map(chunks.map(chunk => [chunk.id, chunk]));
  const currentKeep = chunks.filter(isKeepChunk);
  const currentKeepIds = new Set(currentKeep.map(chunk => chunk.id));
  const keepSeen = new Set();
  const keepOrder = [];
  scenes.forEach((scene, index) => {
    if (!scene || typeof scene !== "object" || Array.isArray(scene)) throw Error(`Storyboard scene ${index + 1} is unreadable.`);
    if (scene.keep) {
      const id = scene.keepId;
      if (typeof id !== "string" || !byId.has(id) || !currentKeepIds.has(id)) {
        throw Error(`Storyboard scene ${index + 1} keeps a scene that is no longer fixed. Plan again.`);
      }
      if (keepSeen.has(id)) throw Error(`Storyboard scene ${index + 1} repeats a kept scene. Plan again.`);
      keepSeen.add(id);
      keepOrder.push(id);
      return;
    }
    const seconds = resolvedReviewDuration(state, review, scene, index);
    if (!Number.isInteger(seconds) || seconds < range.min || seconds > range.max) {
      throw Error(`Storyboard scene ${index + 1} duration must be a whole number from ${range.min} to ${range.max} seconds.`);
    }
    if (typeof scene.instruction !== "string") throw Error(`Storyboard scene ${index + 1} direction must be text.`);
  });
  for (const chunk of currentKeep) {
    if (!keepSeen.has(chunk.id)) throw Error("The storyboard no longer includes every kept scene. Plan again.");
  }
  if (keepOrder.join("|") !== currentKeep.map(chunk => chunk.id).join("|")) {
    throw Error("The storyboard changed the order of kept scenes. Plan again.");
  }
  if (automation.structure === "exact" && scenes.length !== automation.count) {
    throw Error(`The storyboard has ${scenes.length} scenes, but the exact count is ${automation.count}. Plan again.`);
  }
  if (automation.structure === "range" && (scenes.length < automation.min || scenes.length > automation.max)) {
    throw Error(`The storyboard has ${scenes.length} scenes, outside the ${automation.min}–${automation.max} range. Plan again.`);
  }
  const limit = maxChunksFor(state);
  if (scenes.length > limit) {
    throw Error(`The storyboard has ${scenes.length} scenes, above the configured maximum of ${limit}. Raise the maximum scenes or plan again.`);
  }
  if (automation.structure === "keep") {
    if (scenes.length !== chunks.length) throw Error("The storyboard no longer matches the current scene count. Plan again.");
    chunks.forEach((chunk, index) => {
      const kept = isKeepChunk(chunk);
      if (kept !== Boolean(scenes[index].keep) || (kept && scenes[index].keepId !== chunk.id)) {
        throw Error("The storyboard no longer matches the current scene order. Plan again.");
      }
    });
  }
  const totalSeconds = scenes.reduce((sum, scene, index) => sum + resolvedReviewDuration(state, review, scene, index), 0);
  if (Number.isFinite(review.requiredSeconds) && totalSeconds < review.requiredSeconds) {
    throw Error(`The storyboard totals ${totalSeconds} seconds, but the Creative Brief references an explicit event at ${review.requiredSeconds} seconds. Nothing was applied; increase the review durations or regenerate.`);
  }
  if (automation.totalSeconds !== null && totalSeconds !== automation.totalSeconds) {
    throw Error(`The storyboard totals ${totalSeconds} seconds, but the total duration target is ${automation.totalSeconds} seconds. Adjust the review durations or plan again.`);
  }
  const droppedSet = new Set(chunks.filter(chunk => !keepSeen.has(chunk.id)).map(chunk => chunk.id));
  const clearedAnchors = [];
  const next = scenes.map((scene, index) => {
    if (scene.keep) {
      const chunk = byId.get(scene.keepId);
      const directives = Array.isArray(chunk.directives) ? chunk.directives : [];
      if (directives.some(directive => directive?.type === "start_anchor" && droppedSet.has(directive.target))) {
        chunk.directives = directives.filter(directive => !(directive?.type === "start_anchor" && droppedSet.has(directive.target)));
        clearedAnchors.push(chunk.id);
      }
      return chunk;
    }
    const chunk = newChunk(resolvedReviewDuration(state, review, scene, index), range);
    chunk.instruction = scene.instruction;
    chunk.instructionSource = scene.aiInstruction && scene.instruction.trim() && scene.instruction === scene.initialInstruction
      ? "outline" : "manual";
    chunk.instructionLocked = chunk.instructionSource === "manual" && chunk.instruction.trim() !== "";
    return chunk;
  });
  const droppedIds = chunks.filter(chunk => droppedSet.has(chunk.id)).map(chunk => chunk.id);
  state.chunks = next;
  const clearedFrames = clearConflictingFrameAnchors(state);
  state.planPreview = null;
  return clearedFrames.length ? { count: next.length, droppedIds, clearedAnchors, clearedFrames } : { count: next.length, droppedIds, clearedAnchors };
}
