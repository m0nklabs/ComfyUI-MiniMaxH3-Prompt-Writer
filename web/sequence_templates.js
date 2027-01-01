// Portable story/prompt templates and their scene-count defaults.
import {
  COMPACT_SEQUENCE_INSTRUCTIONS, DEFAULT_SEQUENCE_INSTRUCTIONS, OUTLINE_MAX_SCENES, OUTLINE_MIN_SCENES,
  normalizeAutomation, sequenceInstructionDefault,
} from "./sequence_state.js";

export const TEMPLATE_LIMIT = 50;
export const TEMPLATE_NAME_MAX = 80;
export const TEMPLATE_TEXT_MAX = 32000;

export const BUILTIN_TEMPLATES = Object.freeze([
  Object.freeze({
    id: "builtin-character-vignette",
    name: "Character vignette",
    brief: "A lone animated character stands in a softly lit studio and looks around.\nAround 5 seconds, the character begins a small playful dance and holds the final pose through the end.",
    instructions: DEFAULT_SEQUENCE_INSTRUCTIONS,
    structure: "exact", count: 3, min: 2, max: 6,
  }),
  Object.freeze({
    id: "builtin-product-showcase",
    name: "Product showcase",
    brief: "A sleek ceramic coffee cup sits on a wooden table in a bright kitchen.\nAround 6 seconds, the camera pushes in as steam rises and a hand lifts the cup for a slow turn.",
    instructions: DEFAULT_SEQUENCE_INSTRUCTIONS,
    structure: "exact", count: 4, min: 2, max: 8,
  }),
  Object.freeze({
    id: "builtin-ambient-journey",
    name: "Ambient journey",
    brief: "A calm drone flight glides over a misty mountain lake at dawn.\nAround 8 seconds, the camera passes a small wooden dock and continues over the still water toward the far shore.",
    instructions: DEFAULT_SEQUENCE_INSTRUCTIONS,
    structure: "range", count: 4, min: 3, max: 6,
  }),
]);

export function normalizeTemplate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!id || !name || name.length > TEMPLATE_NAME_MAX) return null;
  if (typeof value.brief !== "string" || !value.brief.trim() || value.brief.length > TEMPLATE_TEXT_MAX) return null;
  if (typeof value.instructions !== "string" || value.instructions.length > TEMPLATE_TEXT_MAX) return null;
  if (!["keep", "exact", "range"].includes(value.structure)) return null;
  const integer = raw => Number.isInteger(raw) && raw >= OUTLINE_MIN_SCENES && raw <= OUTLINE_MAX_SCENES;
  if (!integer(value.count) || !integer(value.min) || !integer(value.max) || value.min > value.max) return null;
  return { id, name, brief: value.brief, instructions: value.instructions, structure: value.structure, count: value.count, min: value.min, max: value.max };
}

export function normalizeTemplates(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set(), out = [];
  for (const raw of value) {
    const template = normalizeTemplate(raw);
    if (!template || seen.has(template.id)) continue;
    seen.add(template.id);
    out.push(template);
    if (out.length >= TEMPLATE_LIMIT) break;
  }
  return out;
}

export function templateFromState(state, name, id) {
  const cleanName = typeof name === "string" ? name.trim() : "";
  if (!cleanName) throw Error("Enter a template name.");
  if (cleanName.length > TEMPLATE_NAME_MAX) throw Error(`Template name must be ${TEMPLATE_NAME_MAX} characters or fewer.`);
  const brief = typeof state?.brief === "string" ? state.brief : "";
  if (!brief.trim()) throw Error("Write a Creative Brief before saving it as a template.");
  if (brief.length > TEMPLATE_TEXT_MAX) throw Error(`Creative Brief must be ${TEMPLATE_TEXT_MAX} characters or fewer.`);
  const instructions = typeof state?.instructions === "string" ? state.instructions : "";
  if (instructions.length > TEMPLATE_TEXT_MAX) throw Error(`Sequence Instructions must be ${TEMPLATE_TEXT_MAX} characters or fewer.`);
  const automation = normalizeAutomation(state?.automation);
  const template = normalizeTemplate({
    id, name: cleanName, brief, instructions,
    structure: automation.structure, count: automation.count, min: automation.min, max: automation.max,
  });
  if (!template) throw Error("Invalid template.");
  return template;
}

function resolvedInstructions(state, template) {
  if (!template.instructions) return null;
  if (template.instructions === DEFAULT_SEQUENCE_INSTRUCTIONS || template.instructions === COMPACT_SEQUENCE_INSTRUCTIONS) {
    return sequenceInstructionDefault(state?.outputFormat === "compact" ? "compact" : "official");
  }
  return template.instructions;
}

export function templateChanges(state, template) {
  const normalized = normalizeTemplate(template);
  if (!normalized) throw Error("Invalid template.");
  const automation = normalizeAutomation(state?.automation);
  const instructions = resolvedInstructions(state, normalized);
  return {
    brief: normalized.brief !== (typeof state?.brief === "string" ? state.brief : ""),
    instructions: instructions !== null && instructions !== (typeof state?.instructions === "string" ? state.instructions : ""),
    sceneCounts: automation.structure !== normalized.structure || automation.count !== normalized.count
      || automation.min !== normalized.min || automation.max !== normalized.max,
  };
}

export function applyTemplate(state, template) {
  const normalized = normalizeTemplate(template);
  if (!normalized) throw Error("Invalid template.");
  const current = normalizeAutomation(state.automation);
  state.brief = normalized.brief;
  const instructions = resolvedInstructions(state, normalized);
  if (instructions !== null) state.instructions = instructions;
  state.automation = { ...current, structure: normalized.structure, count: normalized.count, min: normalized.min, max: normalized.max };
  return state;
}
