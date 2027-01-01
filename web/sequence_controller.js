import { createSessionId } from "./compat.js";
import { replacePrompt, sequenceInputs, missingReference, normalizePlanPreview } from "./sequence_state.js";

const OUTLINE_PHASES = { preparing: "Preparing…", planning: "Planning storyboard…", checking: "Checking…" };

// Only complete, owned responses replace the working text. Progress is ephemeral.
export function createSequenceController({ state, snapshot, prepare, run, cancel, changed = () => {}, busyChanged = () => {}, progressChanged = () => {}, error = () => {}, settled = () => {} }) {
  let active = null, session = 0;
  const progress = new Map();
  let phase = "";
  const current = op => active === op && op.session === session && !op.cancelled;
  const sendCancel = op => Promise.resolve(cancel(op.id)).catch(failure => {
    if (active === op && op.session === session) error(failure);
  });
  return {
    get busy() { return active !== null; },
    get progress() { return progress; },
    get phase() { return phase; },
    async start(action = "missing", chunkId = null, instruction = "") {
      if (active) return;
      if (state.planPreview != null) { state.planPreview = null; changed(); }
      const requested = state.chunks.filter(c => action === "all" || (action === "missing" ? !c.prompt.trim() || c.attention : c.id === chunkId));
      if (action === "generate" || action === "refine") {
        const locked = requested.find(c => c.promptLocked === true);
        if (locked) {
          error(Object.assign(new Error(`Chunk ${state.chunks.indexOf(locked) + 1} has a locked prompt. Unlock the prompt before generating or refining it.`), { severity: "warning", chunkId: locked.id }));
          return;
        }
      }
      const skipped = action === "all" || action === "missing" ? requested.filter(c => c.promptLocked === true) : [];
      if (skipped.length) {
        error(Object.assign(new Error(`${skipped.length} locked prompt${skipped.length === 1 ? " was" : "s were"} skipped. Unlock ${skipped.length === 1 ? "it" : "them"} to regenerate.`), { severity: "warning" }));
      }
      const targets = skipped.length ? requested.filter(c => c.promptLocked !== true) : requested;
      if (!targets.length) return;
      const op = { id: createSessionId(), session, cancelled: false, sent: false };
      let expected, pending, stoppedForAttention = false;
      try {
        const broken = state.chunks.find(c => missingReference(c.instruction) ||
          (missingReference(c.prompt) && (action === "refine" || !requested.includes(c))));
        if (broken || missingReference(instruction)) {
          const id = broken?.id || chunkId;
          const index = state.chunks.findIndex(c => c.id === id);
          throw Object.assign(new Error("Chunk " + (index + 1) + " has missing media tags. Remove or replace them first."), { chunkId: id });
        }
        const payload = structuredClone({ ...snapshot(), sequence: sequenceInputs(state), action, chunk_id: chunkId, instruction, operation_id: op.id });
        expected = JSON.stringify(sequenceInputs(state));
        pending = new Set(targets.map(c => c.id));
        active = op;
        progress.clear(); phase = "Preparing…";
        targets.forEach(c => progress.set(c.id, "queued"));
        busyChanged(true);
        if (!await prepare() || !current(op)) return;
        if (JSON.stringify(sequenceInputs(state)) !== expected) throw new Error("Sequence changed during preparation. Your edits were kept.");
        op.sent = true;
        await run(payload, event => {
          if (active === op && event.operation_id === op.id && event.type === "started" && op.cancelled) sendCancel(op);
          if (!current(op) || event.operation_id !== op.id) return;
          if (event.type === "warning") error(Object.assign(new Error(event.message), { severity: "warning" }));
          if (event.type === "phase") {
            if (pending.has(event.chunk_id)) progress.set(event.chunk_id, event.phase);
            phase = event.phase === "planning" ? "Planning…" : "";
            progressChanged();
          }
          if (event.type === "plan") {
            const steps = Array.isArray(event.steps) ? event.steps.map(step =>
              step && typeof step === "object" && !Array.isArray(step) ? { chunkId: step.chunk_id, progression: step.progression, ending: step.ending } : null) : [];
            const next = normalizePlanPreview(steps, state.chunks.map(chunk => chunk.id));
            if (state.planPreview !== next) { state.planPreview = next; changed(); }
          }
          if (event.type === "chunk") {
            const chunk = state.chunks.find(c => c.id === event.chunk_id);
            if (!chunk || !pending.has(chunk.id) || typeof event.prompt !== "string" || !event.prompt.trim()) return;
            if (JSON.stringify(sequenceInputs(state)) !== expected) throw new Error("Sequence changed during generation. Your edits were kept.");
            if (chunk.prompt || chunk.attention) replacePrompt(chunk, event.prompt);
            else { chunk.prompt = event.prompt; chunk.promptSource = "ai"; chunk.promptLocked = false; }
            if (event.attention) chunk.attention = event.attention;
            pending.delete(chunk.id);
            progress.delete(chunk.id);
            expected = JSON.stringify(sequenceInputs(state));
            changed();
            if (event.attention) {
              stoppedForAttention = true;
              error(Object.assign(new Error(`Chunk ${state.chunks.indexOf(chunk) + 1} model output needs review${event.repair === "failed" ? " after repair" : ""}. The model output is available to edit.`), { severity: "warning", chunkId: chunk.id }));
            }
          }
        });
        if (current(op) && pending.size && !stoppedForAttention) throw new Error("Sequence connection ended before all requested chunks completed. Finished prompts were kept.");
        if (current(op)) settled(stoppedForAttention ? "attention" : "complete");
      } catch (failure) {
        if (!active || current(op)) {
          const id = [...progress].find(([, status]) => ["generating", "checking", "repairing", "failed"].includes(status))?.[0];
          if (id && !failure.message.startsWith("Chunk ")) {
            failure.message = `Chunk ${state.chunks.findIndex(c => c.id === id) + 1} failed: ${failure.message}`;
            progress.set(id, "failed");
          }
          error(failure);
          if (op.sent && failure.code !== "GENERATION_CANCELLED") settled("failed");
          if (active === op && op.sent) await sendCancel(op);
        }
      } finally {
        if (active === op) {
          active = null; phase = "";
          for (const [id, status] of progress) progress.set(id, status === "queued" ? "not_started" : op.cancelled ? "cancelled" : status === "failed" ? "failed" : "stopped");
          busyChanged(false);
        }
      }
    },
    // Outline planning shares the generation lease and cancel path but never edits prompts.
    async planOutline() {
      if (active) return null;
      const op = { id: createSessionId(), session, cancelled: false, sent: false };
      let outline = null, resolved = false, expected;
      try {
        const payload = structuredClone({ ...snapshot(), sequence: sequenceInputs(state), action: "outline", operation_id: op.id });
        expected = JSON.stringify(sequenceInputs(state));
        active = op;
        progress.clear(); phase = "Preparing…";
        busyChanged(true);
        if (!await prepare() || !current(op)) return null;
        if (JSON.stringify(sequenceInputs(state)) !== expected) throw new Error("Sequence changed during preparation. Your edits were kept.");
        op.sent = true;
        await run(payload, event => {
          if (active === op && event.operation_id === op.id && event.type === "started" && op.cancelled) sendCancel(op);
          if (!current(op) || event.operation_id !== op.id) return;
          if (event.type === "warning") error(Object.assign(new Error(event.message), { severity: "warning" }));
          if (event.type === "phase") {
            phase = OUTLINE_PHASES[event.phase] || "";
            progressChanged();
          }
          if (event.type === "outline") {
            if (!event.outline || typeof event.outline !== "object" || Array.isArray(event.outline)) throw new Error("The storyboard outline is missing. Nothing was applied.");
            outline = event.outline;
          }
        });
        if (current(op)) {
          if (!outline) throw new Error("The storyboard connection ended before the outline arrived. Nothing was applied.");
          resolved = true;
        }
      } catch (failure) {
        if (!active || current(op)) {
          error(failure);
          if (active === op && op.sent) await sendCancel(op);
        }
      } finally {
        if (active === op) {
          active = null; phase = "";
          busyChanged(false);
        }
      }
      return resolved ? outline : null;
    },
    cancel() {
      if (!active) return;
      active.cancelled = true; phase = "Cancelling…"; progressChanged();
      if (active.sent) sendCancel(active);
    },
    leave() { session++; this.cancel(); },
  };
}
