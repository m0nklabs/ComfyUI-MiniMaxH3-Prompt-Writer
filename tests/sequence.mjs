import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { DEFAULT_SEQUENCE_INSTRUCTIONS, COMPACT_SEQUENCE_INSTRUCTIONS, LEGACY_SEQUENCE_INSTRUCTIONS, LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS, LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS, newSequence, addChunk, deleteChunk, timeline, effectiveMedia, aggregate, saveSequence, loadSequence, duration, replacePrompt, revisePrompt, assignReference, removeReference, reconcileMedia, sequenceInputs, normalizeDurationRange, applyDurationRange, normalizeSequence, directiveConflict, instructionConflicts, validateChunkDirectives, validateSequenceDirectives, addDirective, removeDirective, DIRECTIVE_TYPES } from "../web/sequence_state.js";
import { createSequenceController } from "../web/sequence_controller.js";
import { createSequenceWorkspace, displaySeparator, parseSeparator } from "../web/sequence_workspace.js";
import { DEFAULT_AUTOMATION, DEFAULT_OUTLINE_INSTRUCTIONS } from "../web/sequence_outline.js";
import { BUILTIN_TEMPLATES, TEMPLATE_LIMIT } from "../web/sequence_templates.js";

const deferred = () => { let resolve; const promise=new Promise(r=>resolve=r); return {promise,resolve}; };
const deferredWithReject = () => { let resolve,reject; const promise=new Promise((res,rej)=>{resolve=res;reject=rej;}); return {promise,resolve,reject}; };
const customTemplate = (overrides = {}) => ({
  id: "custom-one", name: "Lantern story", brief: "A lantern crosses a dark square.",
  instructions: "Keep the lantern in every scene.", structure: "range", count: 5, min: 3, max: 7,
  ...overrides,
});
const main=await readFile(new URL("../web/main.js",import.meta.url),"utf8");
const transport=await readFile(new URL("../web/api/sequence.js",import.meta.url),"utf8");
const transportContext=vm.createContext({TextDecoder,Uint8Array,readApiResponse:()=>{throw Error("HTTP failure");}});
vm.runInContext(transport.match(/^export async function readSequenceStream\([^]*?^}/m)[0].replace("export ",""),transportContext);

test("stream only delivers whole chunk messages, requires terminal completion",async()=>{
  for(const end of ["",'{"type":"chunk","prompt":"partial', '{"type":"done"}\n']) {
    const events=[];
    const text='{"type":"chunk","chunk_id":"c0","prompt":"completed"}\n'+end;
    const response=new Response(new ReadableStream({start(controller){
      for(const piece of [text.slice(0,15),text.slice(15)])controller.enqueue(new TextEncoder().encode(piece));controller.close();
    }}));
    const result=transportContext.readSequenceStream(response,event=>events.push(event));
    if(end.includes('"done"')) await result; else await assert.rejects(result,/before completion/);
    assert.deepEqual(events.filter(e=>e.type==="chunk").map(e=>e.prompt),["completed"]);
  }
});

test("Writer can create chunks and target a run on HTTP without crypto.randomUUID",async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,"crypto");
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  Object.defineProperty(globalThis,"crypto",{configurable:true,value:{getRandomValues}});
  try {
    const state = newSequence();
    addChunk(state);
    const ids = state.chunks.map(c => c.id);
    const controller = createSequenceController({
      state, snapshot:() => ({}), prepare:async () => true,
      run:async ({operation_id},emit) => {
        ids.push(operation_id);
        for (const c of state.chunks) emit({type:"chunk",chunk_id:c.id,operation_id,prompt:"Done"});
      },
      error:assert.fail,
    });
    await controller.start();
    assert.equal(new Set(ids).size,3);
    for (const id of ids) assert.match(id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  } finally {
    Object.defineProperty(globalThis,"crypto",descriptor);
  }
});

test("early cancellation is re-sent on lease acquisition and commits only owned chunks",async()=>{
  const state=newSequence();addChunk(state);let emit,payload;const done=deferred();const cancelled=[];
  const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,
    run:(p,cb)=>{payload=p;emit=cb;return done.promise;},cancel:id=>cancelled.push(id)});
  const operation=controller.start("generate",state.chunks[1].id);await Promise.resolve();
  emit({type:"chunk",operation_id:payload.operation_id,chunk_id:state.chunks[0].id,prompt:"wrong chunk"});
  assert.equal(state.chunks[0].prompt,"");
  controller.cancel();emit({type:"started",operation_id:payload.operation_id});done.resolve();await operation;
  assert.deepEqual(cancelled,[payload.operation_id,payload.operation_id]);
});

test("Sequence timeline, minimum one chunk, persistence and request-local media",()=>{
  const s=newSequence(); assert.equal(s.chunks.length,1);
  s.defaultDuration=14; addChunk(s); addChunk(s); s.chunks[1].duration=8;
  assert.deepEqual(timeline(s).map(c=>[c.start,c.end]),[[0,10],[10,18],[18,32]]);
  s.first="f"; s.last="l"; s.references=["a","b"];
  s.chunks[1].exclusions=["a"]; s.chunks[1].additions=["c"];
  const assets=["f","l","a","b","c"].map(id=>({id,type:"image"}));
  assert.deepEqual(effectiveMedia(s,s.chunks[1].id,assets).map(m=>[m.assetId,m.tag]),[["b","<Picture 1>"],["c","<Picture 2>"]]);
  assert.equal(effectiveMedia(s,s.chunks[0].id,assets)[0].role,"First frame");
  assert.equal(effectiveMedia(s,s.chunks[2].id,assets).at(-1).role,"Last frame");
  s.chunks[1].instruction="At 15s stand"; s.chunks[1].prompt="manual";
  const storage=new Map(); const io={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
  saveSequence(io,s); assert.deepEqual(loadSequence(io),s);
  assert.equal(aggregate(s),"manual");
  assert.equal(aggregate(s,{format:"headings"}),"Chunk 2 · 10–18s\nmanual");
  deleteChunk(s,s.chunks[0].id); assert.equal(s.chunks[0].prompt,"manual");
  deleteChunk(s,s.chunks[0].id); deleteChunk(s,s.chunks[0].id); assert.equal(s.chunks.length,1);
  assert.equal(duration(99),15);
});

test("late callbacks, cancel, workspace leave, replacement and config snapshots",async()=>{
  const state=newSequence(); addChunk(state);
  let config={model_id:"A"}, calls=[], busy=[], errors=[];
  const controller=createSequenceController({state,snapshot:()=>config,prepare:async()=>true,
    run:(payload,emit)=>{const pending=deferred();calls.push({payload,emit,pending});return pending.promise;},
    cancel:async()=>{},busyChanged:b=>busy.push(b),error:e=>errors.push(e)});
  const first=controller.start(); await Promise.resolve();
  config.model_id="B"; assert.equal(calls[0].payload.model_id,"A");
  const send=(call,index,text)=>call.emit({type:"chunk",operation_id:call.payload.operation_id,chunk_id:state.chunks[index].id,prompt:text});
  send(calls[0],0,"completed"); controller.cancel(); send(calls[0],1,"late");
  calls[0].pending.resolve(); await first; assert.equal(state.chunks[0].prompt,"completed"); assert.equal(state.chunks[1].prompt,"");
  const second=controller.start("generate",state.chunks[0].id); await Promise.resolve();
  send(calls[1],0,"new"); calls[1].pending.resolve(); await second;
  send(calls[0],0,"old"); assert.equal(state.chunks[0].prompt,"new");
  const third=controller.start(); await Promise.resolve(); controller.leave(); send(calls[2],1,"stale view");calls[2].pending.resolve();await third;
  assert.equal(state.chunks[1].prompt,"");assert.deepEqual(busy,[true,false,true,false,true,false]);assert.deepEqual(errors,[]);
});

test("snapshot failure and cancelled preparation release ownership",async()=>{
  let fail=true, errors=[]; const ready=deferred(); let runs=0;
  const c=createSequenceController({state:newSequence(),snapshot:()=>{if(fail)throw Error("no model");return{};},prepare:()=>ready.promise,run:()=>runs++,cancel:()=>{},error:e=>errors.push(e)});
  await c.start();assert.equal(c.busy,false);assert.equal(errors.length,1);
  fail=false;const pending=c.start();c.cancel();ready.resolve(true);await pending;assert.equal(runs,0);assert.equal(c.busy,false);
});

test("real DOM Add/Delete, shell sync and repeated workspace switches preserve DOM owners",async()=>{
  const window=new Window(); globalThis.document=window.document;
  const root=document.createElement("div");document.body.append(root);
  root.innerHTML=`<div data-workspace="video"></div><div data-video-modes></div><div data-image-modes></div><div data-music-inputs></div><div data-image-inputs><div class="h3ps-section-heading"></div></div><span data-output-label></span><span data-output-mobile-label></span><textarea data-output>Single prompt</textarea><span data-copy-label></span><span data-refine-media-note></span><span data-refine-title></span><span data-refine-helper></span><textarea data-refine-instruction></textarea><div class="h3ps-workspace"><div data-video-inputs><div class="h3ps-section-actions"><div data-clear-control><button data-draft-save></button></div></div><div data-h3ps-media><div tabindex="0" data-asset-id="a"></div><div tabindex="0" data-asset-id="b"></div></div></div></div><button data-generate><span data-generate-label>Generate prompt</span></button>`;
  const studio={root,mode:"T2VA"};
  const context=vm.createContext({studio,rememberReferenceInsertTarget(){},toggleLyricsRefine(){},setMusicSystemPromptExpanded(){},syncModeAvailability(){}});
  vm.runInContext(main.match(/^function syncWorkspace\([^]*?^}/m)[0],context);
  const errors=[]; let busy=false, copied="";
  const assets=[{id:"a",filename:"portrait.png",type:"image",reference:"<Picture 7>"},{id:"b",filename:"room.png",type:"image",reference:"<Picture 8>"}];
  const pending=deferred();let callback,payload;
  const workspace=createSequenceWorkspace({root,icon:()=>"",storage:window.localStorage,assets:()=>assets,snapshot:()=>({model_id:"A"}),
    prepare:async()=>true,run:(p,cb)=>{payload=p;callback=cb;return pending.promise;},cancel:()=>{},isBusy:()=>busy,
    busy:b=>{busy=b;context.syncWorkspace();},refresh:()=>context.syncWorkspace(),copy:async text=>{copied=text;},error:e=>errors.push(e)});
  const label=root.querySelector("[data-generate-label]");
  const click=selector=>root.querySelector(selector).click();
  click('[data-seq-action="sequence"]');
  for(let i=0;i<3;i++){click('[data-seq-action="add"]');workspace.refresh();context.syncWorkspace();}
  assert.equal(workspace.state.chunks.length,4);
  click('[data-seq-action="delete"]');assert.equal(workspace.state.chunks.length,3);
  for(let i=0;i<3;i++){click('[data-seq-action="single"]');click('[data-seq-action="sequence"]');}
  assert.equal(workspace.active,true); assert.equal(root.querySelector("[data-generate-label]"),label);
  assert.equal(root.querySelector("[data-output]").value,"Single prompt");
  assert.equal(workspace.insert("a"),true); assert.match(errors.pop().message,/cursor/); assert.equal(workspace.state.brief,newSequence().brief);
  assert.equal(root.querySelector('[data-seq-action="copy-all"]').disabled,true);
  const input=(selector,value)=>{const el=root.querySelector(selector);el.value=value;el.dispatchEvent(new window.Event("input",{bubbles:true}));return el;};
  input('[data-seq-default]',"15");
  click('[data-seq-action="add"]');assert.equal(workspace.state.chunks.at(-1).duration,15);assert.equal(workspace.state.chunks[0].duration,10);
  for(let i=0;i<8;i++) click('[data-seq-action="increase"]');
  assert.equal(workspace.state.chunks[0].duration,15);
  click('[data-seq-global-media] [data-key="references"] [data-seq-action="select-media"]'); click('[data-asset-id="a"]');
  assert.deepEqual(workspace.state.references,["a"]);
  click('.h3ps-sequence-conditioning [data-seq-action="remove-media"]');assert.deepEqual(workspace.state.chunks[0].exclusions,["a"]);
  click('.h3ps-sequence-conditioning [data-seq-action="select-media"]'); click('[data-asset-id="a"]');
  assert.deepEqual(workspace.state.chunks[0].exclusions,[]);
  const drop=new window.Event("drop",{bubbles:true});drop.dataTransfer={getData:()=>"b"};
  root.querySelector('.h3ps-sequence-conditioning [data-asset="a"]').dispatchEvent(drop);
  assert.deepEqual(effectiveMedia(workspace.state,workspace.state.chunks[0].id,assets).map(m=>m.assetId),["b"]);
  assert.deepEqual(workspace.state.references,["a"]);
  const first=workspace.state.chunks[0];
  first.undo=["<Picture 1>"]; first.redo=["redo <Picture 1>"];
  input("[data-seq-prompt]","<Picture 1> stays");
  input("[data-seq-instruction]","move <Picture 1>");
  input("[data-seq-refine-instruction]","keep <Picture 1>");
  click('[data-seq-global-media] [data-key="first"] [data-seq-action="select-media"]'); click('[data-asset-id="b"]');
  assert.equal(first.prompt,"<Picture 2> stays");
  assert.equal(first.instruction,"move <Picture 2>");
  assert.equal(root.querySelector("[data-seq-refine-instruction]").value,"keep <Picture 2>");
  assert.deepEqual(first.undo,["<Picture 2>"]); assert.deepEqual(first.redo,["redo <Picture 2>"]);
  click('.h3ps-sequence-conditioning [data-seq-action="remove-media"]');
  assert.equal(first.prompt,"<Missing Picture 2> stays");
  await workspace.controller.start("refine",first.id,"go");
  assert.equal(errors.pop().chunkId,first.id); assert.equal(payload,undefined);
  input("[data-seq-instruction]","");
  const oldEditor=input('[data-seq-prompt]',"manual current text");workspace.refresh();
  assert.equal(root.querySelector("[data-seq-prompt]"),oldEditor);
  oldEditor.focus();oldEditor.selectionStart=4;workspace.refresh();assert.equal(document.activeElement,oldEditor);assert.equal(oldEditor.selectionStart,4);
  click('[data-seq-action="copy"]');await Promise.resolve();assert.equal(copied,"manual current text");
  click('[data-seq-action="reader"]');assert.equal(workspace.reader,true);assert.equal(root.querySelector("[data-seq-reader-text]").textContent,workspace.state.chunks[0].prompt);
  assert.equal(root.querySelector("dialog"),null);assert.equal(root.querySelector("[data-seq-prompt]"),oldEditor);
  const escapeKey=new window.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true});oldEditor.dispatchEvent(escapeKey);assert.equal(workspace.reader,false);assert.equal(escapeKey.defaultPrevented,true);

  click(`[data-chunk="${first.id}"] [data-seq-field-lock="prompt"]`);
  click('[data-seq-action="refine-open"]');input('[data-seq-refine-instruction]',"Slow down");workspace.refresh();
  assert.equal(root.querySelector('[data-seq-refine-instruction]').value,"Slow down");assert.equal(root.querySelector('[data-seq-refine]').hidden,false);
  click('[data-seq-action="instructions"]');assert.equal(root.querySelector('[data-seq-instructions-panel]').hidden,false);
  click('[data-seq-action="instructions"]');assert.equal(root.querySelector('[data-seq-instructions-panel]').hidden,true);
  const promptNode=root.querySelector("[data-seq-prompt]");
  const operation=workspace.controller.start();await Promise.resolve();
  assert.equal(root.querySelector("[data-seq-prompt]"),promptNode);
  const shortcut=new window.KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true,cancelable:true});promptNode.dispatchEvent(shortcut);assert.equal(shortcut.defaultPrevented,true);
  const nativeUndo=new window.KeyboardEvent("keydown",{key:"z",ctrlKey:true,bubbles:true,cancelable:true});promptNode.dispatchEvent(nativeUndo);assert.equal(nativeUndo.defaultPrevented,false);
  // The busy selector refuses to leave Sequence, so the run stays active.
  click('[data-seq-action="single"]');assert.equal(workspace.active,true);assert.equal(workspace.controller.busy,true);
  // A chunk outside this run is ignored; finish the requested chunks normally.
  callback({type:"chunk",operation_id:payload.operation_id,chunk_id:workspace.state.chunks[0].id,prompt:"late"});
  const targets=workspace.state.chunks.filter(chunk=>chunk.id!==workspace.state.chunks[0].id);
  for(const chunk of targets) callback({type:"chunk",operation_id:payload.operation_id,chunk_id:chunk.id,prompt:"AI "+chunk.id});
  pending.resolve();await operation;
  assert.equal(workspace.state.chunks[0].prompt,"manual current text");assert.deepEqual(targets.map(chunk=>chunk.prompt),targets.map(chunk=>"AI "+chunk.id));
  assert.equal(workspace.active,true);assert.equal(workspace.controller.busy,false);assert.deepEqual(errors,[]);
  click('[data-seq-action="single"]');assert.equal(workspace.active,false);
  click('[data-seq-action="sequence"]');assert.equal(workspace.active,true);
  await window.happyDOM.close();
});

test("AI revisions retain exact manual versions and fork redo only on a successful replacement",()=>{
  const s=newSequence(), c=s.chunks[0]; c.prompt="manual before\n  spacing";
  replacePrompt(c,"AI one");c.prompt="manual after AI";
  revisePrompt(c,"undo");assert.equal(c.prompt,"manual before\n  spacing");
  assert.deepEqual(c.redo,["manual after AI"]);
  c.prompt="manual after undo";revisePrompt(c,"redo");assert.equal(c.prompt,"manual after AI");
  revisePrompt(c,"undo");assert.equal(c.prompt,"manual after undo");
  replacePrompt(c,"AI new branch");assert.deepEqual(c.redo,[]);
  revisePrompt(c,"undo");assert.equal(c.prompt,"manual after undo");
  const storage=new Map(),io={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
  saveSequence(io,s);assert.deepEqual(loadSequence(io),s);
});

test("serializer is prompts-only by default and export/history never enter inference",()=>{
  const s=newSequence();addChunk(s);s.chunks[0].prompt="  exact first\nline  ";s.chunks[1].prompt="second";
  assert.equal(aggregate(s),"  exact first\nline  \n\nsecond");
  assert.equal(aggregate(s,{format:"custom",template:"--- {index} {start}-{end}s ({duration}) ---\n{prompt}"}),"--- 1 0-10s (10) ---\n  exact first\nline  \n\n--- 2 10-20s (10) ---\nsecond");
  s.exportFormat="custom";s.exportTemplate="SECRET EXPORT";s.chunks[0].undo=["SECRET HISTORY"];
  assert.doesNotMatch(JSON.stringify(sequenceInputs(s)),/SECRET|export|undo|redo/);
  assert.equal(s.chunks[1].prompt,"second");
});

test("media reconciliation clears dangling assignments, ordinary Add restores shared references",()=>{
  const s=newSequence(),c=s.chunks[0];s.references=["a","missing"];s.first="gone";s.last="b";
  c.additions=["lost"];removeReference(s,c,"a");assert.deepEqual(c.exclusions,["a"]);
  assignReference(s,c,"a");assert.deepEqual(c.exclusions,[]);assert.deepEqual(c.additions,["lost"]);
  assignReference(s,c,"b","a");assert.deepEqual(c.exclusions,["a"]);
  assert.deepEqual(c.additions,["lost","b"]);
  assert.equal(reconcileMedia(s,[{id:"a"},{id:"b"}]),true);
  assert.equal(s.first,null);assert.equal(s.last,"b");assert.deepEqual(s.references,["a"]);assert.deepEqual(c.additions,["b"]);
  assert.equal(reconcileMedia(s,[{id:"a"},{id:"b"}]),false);
});

test("Generate preserves existing prompts; all and refine commit revisions only for completed owned results",async()=>{
  const state=newSequence();addChunk(state);state.chunks[0].prompt="manual first";
  let request,deliver; const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,cancel:()=>{},
    run:async(payload,emit)=>{request=payload;deliver=emit;for(const c of payload.sequence.chunks) emit({type:"chunk",operation_id:payload.operation_id,chunk_id:c.id,prompt:"new "+c.id});}});
  await controller.start();assert.equal(state.chunks[0].prompt,"manual first");assert.deepEqual(state.chunks[0].undo,[]);
  const originals=state.chunks.map(c=>c.prompt);await controller.start("all");
  assert.deepEqual(state.chunks.map(c=>c.undo),originals.map(x=>[x]));
  const c=state.chunks[0];c.prompt="manual to refine";await controller.start("refine",c.id,"Slow down");
  assert.equal(request.sequence.chunks[0].prompt,"manual to refine");assert.equal(c.undo.at(-1),"manual to refine");
  deliver({type:"chunk",operation_id:request.operation_id,chunk_id:c.id,prompt:"late"});assert.notEqual(c.prompt,"late");
});

test("completed work survives transport failure, missing output, cancellation and manual edits",async()=>{
  for (const failure of ["transport", "missing", "cancel", "edit"]) {
    const state=newSequence();addChunk(state);state.chunks.forEach((c,i)=>{c.prompt=`manual ${i}`;c.undo=[`older ${i}`];});
    const before=structuredClone(state);const errors=[];let changes=0;
    const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,cancel:async()=>{},changed:()=>changes++,error:e=>errors.push(e),
      run:async(payload,emit)=>{
        const send=c=>emit({type:"chunk",operation_id:payload.operation_id,chunk_id:c.id,prompt:"replacement"});
        send(state.chunks[0]);
        assert.equal(state.chunks[0].prompt,"replacement");
        assert.equal(state.chunks[1].prompt,"manual 1");
        if(failure==="transport") throw Error("connection lost");
        if(failure==="missing") return;
        if(failure==="cancel") controller.cancel();
        if(failure==="edit") state.chunks[1].prompt="late manual edit";
        send(state.chunks[1]);
      }});
    await controller.start("all");
    assert.equal(state.chunks[0].prompt,"replacement");
    assert.equal(state.chunks[1].prompt,failure==="edit"?"late manual edit":"manual 1");
    assert.equal(state.chunks[0].undo.at(-1),before.chunks[0].prompt);
    assert.deepEqual(state.chunks[1].undo,before.chunks[1].undo);
    assert.equal(changes,1);assert.equal(controller.busy,false);
    assert.equal(errors.length,failure==="cancel"?0:1);
  }
});

test("shared Aspect and split controls keep independent values and keyboard-facing state",async()=>{
  const {aspectRatioMarkup,bindAspectRatio,splitMenuMarkup,setSplitMenuOpen}=await import("../web/writer_controls.js");
  const w=new Window(),root=w.document.createElement("div");root.className="h3ps-root";w.document.body.append(root);
  root.innerHTML=aspectRatioMarkup(()=>"")+aspectRatioMarkup(()=>"","sequence-aspect")+'<div class="h3ps-clear-control">'+splitMenuMarkup(()=>"",{label:"Actions",primary:"data-primary",toggle:"data-toggle",menu:"data-menu",contents:"",ariaLabel:"Actions"})+'</div>';
  const [single,sequence]=root.querySelectorAll(".h3ps-choice"),values=[];
  bindAspectRatio(single,"16:9",v=>values.push(["single",v]));bindAspectRatio(sequence,"9:16",v=>values.push(["sequence",v]));
  sequence.querySelector("[data-choice-toggle]").click();assert.equal(sequence.querySelector("[data-choice-menu]").hidden,false);
  sequence.querySelector('[data-aspect="1:1"]').click();assert.equal(single.querySelector("[data-aspect-label]").textContent,"16:9");
  assert.equal(sequence.querySelector("[data-choice-toggle]").getAttribute("aria-expanded"),"false");assert.deepEqual(values,[["sequence","1:1"]]);
  const split=root.querySelector(".h3ps-clear-control");setSplitMenuOpen(split,true);
  assert.equal(split.querySelector("[data-menu]").hidden,false);assert.ok([...split.querySelectorAll("button")].every(b=>b.getAttribute("aria-expanded")==="true"));
  setSplitMenuOpen(split,false);assert.equal(split.querySelector("[data-menu]").hidden,true);
  await w.happyDOM.close();
});

async function sequenceFixture(overrides = {}) {
  const window=new Window();globalThis.document=window.document;
  const root=document.createElement("div");root.className="h3ps-root";document.body.append(root);
  const assets=[{id:"a",type:"image",reference:"<Picture 7>"},{id:"b",type:"image",reference:"<Picture 8>"},{id:"v",type:"video",reference:"<Video 9>"},{id:"n",type:"image",status:"needs_edit",reference:null}];
  root.innerHTML=`<div class="h3ps-workspace"><div class="h3ps-input-panel"><div data-video-inputs><div class="h3ps-section-actions"><div data-clear-control><button data-draft-save></button></div></div><div data-h3ps-media>${assets.map(a=>`<div tabindex="0" data-asset-id="${a.id}"><button data-media-tag="${a.reference || ''}">${a.reference || ''}</button></div>`).join("")}</div></div></div><div class="h3ps-output-panel"><textarea data-output>Single unchanged</textarea></div></div><footer class="h3ps-footer"><button data-generate><span data-generate-label></span></button></footer>`;
  const errors=[],requests=[],copies=[];
  const { templates: templatesOverride, ...hostOverrides } = overrides;
  const templateList = Array.isArray(templatesOverride) ? templatesOverride : null;
  const templateHost = templateList ? {
    templates: () => templateList,
    saveTemplate: async template => { templateList.push(template); },
    deleteTemplate: async id => { const index=templateList.findIndex(item=>item.id===id); if(index>=0) templateList.splice(index,1); },
  } : typeof templatesOverride === "function" ? { templates: templatesOverride } : {};
  const {insertReferenceAtCaret:sharedInsert}=await import("../web/compat.js");
  const insertReferenceAtCaret=(...args)=>{
    const prior=globalThis.Event;globalThis.Event=window.Event;
    try{return sharedInsert(...args);}finally{globalThis.Event=prior;}
  };
  const workspace=createSequenceWorkspace({root,storage:window.localStorage,assets:()=>assets,icon:()=>"",isBusy:()=>false,
    snapshot:()=>({model_id:"current-model"}),prepare:async()=>true,busy(){},refresh(){},cancel(){},
    run:async(p,emit)=>{requests.push(p);for(const c of p.sequence.chunks.filter(c=>p.action==="all" || (p.action==="missing"?!c.prompt.trim():c.id===p.chunk_id)))emit({type:"chunk",operation_id:p.operation_id,chunk_id:c.id,prompt:"AI "+c.id});},
    error:e=>errors.push(e.message),copy:async t=>copies.push(t),insert:insertReferenceAtCaret,...templateHost,...hostOverrides});
  const context=vm.createContext({studio:{root,sequence:workspace},insertReferenceAtCaret,referenceInsertTarget:null,rememberReferenceInsertTarget(){}});
  vm.runInContext(main.match(/^function insertSelectedReference\([^]*?^}/m)[0],context);
  root.querySelectorAll("[data-media-tag]").forEach(b=>b.addEventListener("click",()=>context.insertSelectedReference(b.dataset.mediaTag,b.closest("[data-asset-id]").dataset.assetId)));
  const click=selector=>root.querySelector(selector).click();
  const input=(selector,value)=>{const el=typeof selector==="string"?root.querySelector(selector):selector;el.value=value;el.dispatchEvent(new window.Event("input",{bubbles:true}));return el;};
  const flush=async()=>{await new Promise(resolve=>setImmediate(resolve));};
  click('[data-seq-action="sequence"]');
  return {window,root,workspace,assets,errors,requests,copies,click,input,flush,templateList};
}

test("closing Writer keeps active Sequence generation and its results", async (t) => {
  const pending = deferred(), cancelled = [];
  let payload, emit;
  const { window, root, workspace } = await sequenceFixture({
    run: (request, onEvent) => { payload = request; emit = onEvent; return pending.promise; },
    cancel: id => cancelled.push(id),
    error: assert.fail,
  });
  t.after(() => window.happyDOM.close());
  root.classList.add("is-open");
  const modal = window.document.createElement("section");
  modal.className = "h3ps-modal";
  root.append(modal);
  const scope = vm.createContext({
    studio: { root, sequence: workspace }, document: window.document,
    HOST_CAPABILITIES: { windowed: true }, mediaPanelRequest: 0, studioFocusEpoch: 0,
    studioReturnFocus: null, focusAvailableControl: () => true,
    setSettingsOpen() {}, setOtherModelsPopover() {},
  });
  vm.runInContext(main.match(/^function closeStudio\([^]*?^}/m)[0], scope);
  const operation = workspace.controller.start();
  await Promise.resolve();
  scope.closeStudio();
  assert.equal(modal.hidden, true);
  assert.equal(workspace.active, true);
  assert.equal(workspace.controller.busy, true);
  assert.deepEqual(cancelled, []);
  emit({ type: "chunk", operation_id: payload.operation_id, chunk_id: workspace.state.chunks[0].id, prompt: "Finished while hidden" });
  pending.resolve();
  await operation;
  assert.equal(loadSequence(window.localStorage).chunks[0].prompt, "Finished while hidden");
  assert.equal(workspace.controller.busy, false);
});

test("selection ends on choose, same assignment, Cancel, Escape and outside click without replacing filled-slot clicks",async()=>{
  const {window,root,workspace,click}=await sequenceFixture();
  const add='[data-seq-global-media] [data-key="references"] [data-seq-action="select-media"]';
  click(add);assert.ok(root.querySelector('[data-seq-slot].is-selecting'));
  assert.ok(root.querySelector('[data-asset-id="a"]').classList.contains("is-sequence-selectable"));
  assert.equal(root.querySelector('[data-asset-id="n"]').classList.contains("is-sequence-selectable"),false);
  click('[data-asset-id="a"]');assert.deepEqual(workspace.state.references,["a"]);assert.equal(root.classList.contains("is-sequence-selecting"),false);
  click(add);click('[data-asset-id="a"]');assert.deepEqual(workspace.state.references,["a"]);assert.equal(root.classList.contains("is-sequence-selecting"),false);
  click('[data-seq-global-media] [data-asset="a"] .h3ps-add-asset');assert.equal(root.classList.contains("is-sequence-selecting"),false);
  click(add);click('.is-selecting [data-seq-action="selection-cancel"]');assert.equal(root.classList.contains("is-sequence-selecting"),false);
  click(add);root.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Escape",bubbles:true}));assert.equal(root.classList.contains("is-sequence-selecting"),false);
  click(add);click('[data-seq-brief]');assert.equal(root.classList.contains("is-sequence-selecting"),false);
  assert.equal(root.querySelector('[data-seq-selection]'),null);
  await window.happyDOM.close();
});

test("contextual insertion uses the active chunk's First-reference-Last mapping and rejects stale/unassigned targets",async()=>{
  const {window,root,workspace,assets,click,input,errors}=await sequenceFixture(),state=workspace.state;
  addChunk(state);addChunk(state);state.first="a";state.last="b";state.references=["b","v"];
  workspace.refresh();
  const [first,middle,last]=root.querySelectorAll("[data-seq-prompt]");
  assert.deepEqual(effectiveMedia(state,state.chunks[0].id,assets).map(m=>[m.assetId,m.tag]),[["a","<Picture 1>"],["b","<Picture 2>"],["v","<Video 1>"]]);
  assert.deepEqual(effectiveMedia(state,state.chunks[2].id,assets).map(m=>m.tag),["<Picture 1>","<Video 1>","<Picture 2>"]);
  assert.match(root.querySelector('[data-seq-anchor]').textContent,/First frame · <Picture 1>/);
  assert.equal(root.querySelector('[data-seq-anchor] [data-seq-action="remove-media"]'),null);
  assert.doesNotMatch(root.querySelector('[data-seq-global-media]').textContent,/<Picture/);
  input(first,"left right");first.focus();first.setSelectionRange(5,5);workspace.refresh();click('[data-asset-id="b"] [data-media-tag]');
  assert.equal(first.value,"left <Picture 2>right");assert.equal(state.chunks[0].prompt,first.value);
  middle.focus();click('[data-asset-id="b"] [data-media-tag]');assert.equal(middle.value,"<Picture 1>");
  click('[data-asset-id="a"] [data-media-tag]');assert.equal(middle.value,"<Picture 1>");assert.match(errors.pop(),/Add this media/);
  last.focus();click('[data-asset-id="v"] [data-media-tag]');assert.equal(last.value,"<Video 1>");
  state.references=[];workspace.refresh();first.focus();first.setSelectionRange(0,0);click('[data-asset-id="a"] [data-media-tag]');assert.ok(first.value.startsWith("<Picture 1>"));
  const old=state.chunks[0].prompt;deleteChunk(state,state.chunks[0].id);workspace.refresh();click('[data-asset-id="a"] [data-media-tag]');assert.match(errors.pop(),/cursor/);assert.equal(first.value,old);
  const brief=root.querySelector('[data-seq-brief]');input(brief,"");brief.focus();click('[data-asset-id="b"] [data-media-tag]');assert.equal(brief.value,"last frame");
  brief.focus();click('[data-asset-id="v"] [data-media-tag]');assert.match(errors.pop(),/Sequence Media/);
  assert.equal(root.querySelector('[data-output]').value,"Single unchanged");
  await window.happyDOM.close();
});

test("primary CTA fills missing prompts then regenerates all current inputs while retaining manual revisions",async()=>{
  const {window,root,workspace,click,input,requests,flush}=await sequenceFixture(),state=workspace.state;
  addChunk(state);state.chunks[0].prompt="manual original";workspace.refresh();
  const editor=root.querySelector('[data-seq-prompt]'),cta=root.querySelector('[data-seq-generate]');
  assert.equal(cta.textContent,"Generate sequence");click('[data-seq-generate]');await flush();
  assert.equal(requests[0].action,"missing");assert.equal(state.chunks[0].prompt,"manual original");
  assert.equal(cta.textContent,"Regenerate sequence");assert.equal(cta.disabled,false);assert.equal(root.querySelector('[data-seq-action="all"]'),null);
  input(editor,"manual before all");state.brief="current brief";state.instructions="current instructions";state.aspectRatio="9:16";state.first="a";state.chunks[0].instruction="current direction";state.chunks[1].additions=["b"];
  assert.equal(state.chunks[0].promptLocked,true);
  click(`[data-chunk="${state.chunks[0].id}"] [data-seq-field-lock="prompt"]`);
  assert.equal(state.chunks[0].promptLocked,false);
  const originals=state.chunks.map(c=>c.prompt);click('[data-seq-generate]');await flush();
  assert.equal(requests[1].action,"all");assert.equal(requests[1].sequence.chunks[0].prompt,"manual before all");
  assert.equal(requests[1].sequence.chunks[0].instruction,"current direction");assert.equal(requests[1].sequence.first,"a");
  assert.deepEqual(requests[1].sequence.chunks[1].additions,["b"]);assert.equal(requests[1].sequence.aspectRatio,"9:16");
  assert.deepEqual(state.chunks.map(c=>c.undo.at(-1)),originals);assert.equal(root.querySelector('[data-seq-prompt]'),editor);
  await window.happyDOM.close();
});

test("Reader copy format persists separately, renders canonical text and never enters inference",async()=>{
  const {window,root,workspace,click,input,copies,requests,flush}=await sequenceFixture(),state=workspace.state;
  addChunk(state);state.chunks[0].prompt="first {index}";state.chunks[1].prompt="second";workspace.refresh();
  const canonical=state.chunks.map(c=>c.prompt),header=root.querySelector('.h3ps-sequence-output>header'),left=root.querySelector('.h3ps-input-panel'),editor=root.querySelector('[data-seq-prompt]');
  click('[data-seq-action="copy-all"]');await flush();assert.equal(copies.at(-1),"first {index}\n\nsecond");
  click('[data-seq-action="reader"]');assert.equal(workspace.reader,true);assert.equal(left.hidden,false);
  assert.equal(root.querySelector('.h3ps-sequence-output>header'),header);assert.equal(root.querySelector('[data-seq-prompt]'),editor);
  click('[data-seq-action="copy-custom"]');input('[data-seq-copy-template]',"[{start}-{end}s] PART {index} ({duration})\n{prompt}");input('[data-seq-copy-separator]',"\\n---\\n");
  click('[data-seq-action="copy-all"]');await flush();assert.equal(copies.at(-1),"[0-10s] PART 1 (10)\nfirst {index}\n---\n[10-20s] PART 2 (10)\nsecond");
  assert.deepEqual(state.chunks.map(c=>c.prompt),canonical);assert.equal(root.querySelector('[data-seq-copy-preview]').textContent,copies.at(-1));
  assert.deepEqual(loadSequence(window.localStorage).copyFormat,state.copyFormat);
  assert.equal(sequenceInputs(state).copyFormat,undefined);
  click('[data-seq-action="reader"]');assert.equal(workspace.reader,false);click('[data-seq-action="copy-all"]');await flush();assert.ok(copies.at(-1).startsWith("[0-10s]"));
  await workspace.controller.start("refine",state.chunks[0].id,"Refine now");assert.equal(requests.at(-1).sequence.copyFormat,undefined);
  click('[data-seq-action="reader"]');click('[data-seq-action="copy-default"]');assert.equal(state.copyFormat.format,"prompts");
  root.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Escape",bubbles:true}));assert.equal(workspace.reader,false);
  await window.happyDOM.close();
});


test("chunk chips insert at their own saved caret; Direction and Brief use their own reference scope",async()=>{
  const {window,root,workspace,click,input}=await sequenceFixture(),s=workspace.state;
  addChunk(s);s.first="a";s.last="b";s.references=["v"];workspace.refresh();
  const prompt=root.querySelector('[data-seq-prompt]');input(prompt,"left right");prompt.focus();prompt.setSelectionRange(5,5);prompt.dispatchEvent(new window.Event("select",{bubbles:true}));
  const direction=root.querySelector('[data-seq-instruction]');direction.focus();click('[data-asset-id="a"] [data-media-tag]');assert.equal(direction.value,"<Picture 1>");
  click('[data-seq-anchor] [data-seq-action="insert-media"]');assert.equal(prompt.value,"left <Picture 1>right");
  const brief=root.querySelector('[data-seq-brief]');input(brief,"");brief.focus();click('[data-asset-id="v"] [data-media-tag]');assert.equal(brief.value,"reference 1");
  click('[data-seq-action="reader"]');click('[data-seq-action="copy-custom"]');
  for(const name of ["divider","times","numbered","reset"]){click(`[data-seq-action="copy-${name}"]`);assert.equal(root.querySelector('[data-seq-copy-preview]').textContent,aggregate(s));}
  assert.equal(s.copyFormat.template,"{prompt}");assert.equal(s.copyFormat.separator,"");assert.equal(s.chunks[0].prompt,prompt.value);
  await window.happyDOM.close();
});


test("untouched old default instructions migrate while custom instructions stay verbatim",()=>{
  for(const [legacy,format,expected] of [
    [LEGACY_SEQUENCE_INSTRUCTIONS,"official",DEFAULT_SEQUENCE_INSTRUCTIONS],
    [LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS,"official",DEFAULT_SEQUENCE_INSTRUCTIONS],
    [LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS,"compact",COMPACT_SEQUENCE_INSTRUCTIONS],
    [LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS,"compact",COMPACT_SEQUENCE_INSTRUCTIONS],
  ]) {
    const s=newSequence();s.instructions=legacy;s.outputFormat=format;
    const storage={getItem:()=>JSON.stringify(s)};
    assert.equal(loadSequence(storage).instructions,expected);
  }
  const s=newSequence();const storage={getItem:()=>JSON.stringify(s)};
  s.instructions="My exact creative instructions";assert.equal(loadSequence(storage).instructions,s.instructions);
  s.instructions="";assert.equal(loadSequence(storage).instructions,"");
});


test("copy separators expose whitespace and preserve exact copied text",async()=>{
  for(const value of ["", "\n\n---\n\n", "\\n", "\t\r\n", "a\\b"])
    assert.equal(parseSeparator(displaySeparator(value)),value);
  const {window,root,workspace,click,input}=await sequenceFixture();
  addChunk(workspace.state);workspace.state.chunks[0].prompt="first";workspace.state.chunks[1].prompt="second";workspace.refresh();
  click('[data-seq-action="reader"]');click('[data-seq-action="copy-custom"]');click('[data-seq-action="copy-divider"]');
  assert.equal(root.querySelector('[data-seq-copy-separator]').value,String.raw`\n\n---\n\n`);
  input('[data-seq-copy-separator]',String.raw`\n***\n`);assert.equal(aggregate(workspace.state),"first\n***\nsecond");
  click('[data-seq-action="copy-chapters"]');assert.equal(root.querySelector('[data-seq-copy-preview]').textContent,aggregate(workspace.state));
  assert.match(aggregate(workspace.state),/^## 1 · 0–10s/);
  const separator='-'.repeat(1500);
  input('[data-seq-copy-separator]',separator);
  assert.equal(loadSequence(window.localStorage).copyFormat.separator,separator);
  assert.equal(aggregate(loadSequence(window.localStorage)),aggregate(workspace.state));
  await window.happyDOM.close();
});

test("visible working results, warning recovery, Reader and Copy remain coherent",async()=>{
  let send,payload,done=deferred();
  const f=await sequenceFixture({run:(p,emit)=>{payload=p;send=emit;return done.promise;}});
  const {workspace:w,root,click,input,window,flush,copies,errors}=f;
  addChunk(w.state);addChunk(w.state);w.state.chunks.forEach((c,i)=>c.prompt=`old ${i}`);w.refresh();
  const op=w.controller.start("all");await flush();
  assert.ok(root.querySelector('[data-seq-generate] .h3ps-spinner'));
  assert.deepEqual([...root.querySelectorAll('[data-seq-prompt]')].map(e=>e.value),['old 0','old 1','old 2']);
  assert.ok(w.state.chunks.every(c=>!c.undo.length));
  const emit=(type,index,extra={})=>send({type,chunk_id:w.state.chunks[index].id,operation_id:payload.operation_id,...extra});
  emit('phase',0,{phase:'generating'});assert.equal(root.querySelector('[data-seq-status]').textContent,'Generating…');
  emit('chunk',0,{prompt:'new first'});
  assert.equal(root.querySelector('[data-seq-prompt]').value,'new first');
  assert.equal(loadSequence(window.localStorage).chunks[0].prompt,'new first');
  emit('phase',1,{phase:'repairing'});assert.equal(root.querySelectorAll('[data-seq-status]')[1].textContent,'Repairing…');
  emit('chunk',1,{prompt:'model text to fix',attention:'The model omitted the frame definition. Suggested fix: add the supplied frame binding.',repair:'failed'});
  done.resolve();await op;
  assert.equal(root.querySelector('[data-seq-generate] .h3ps-spinner'),null);
  assert.equal(root.querySelector('[data-seq-generate]').textContent,'Generate sequence');
  assert.equal(root.querySelectorAll('[data-seq-status]')[2].textContent,'Not started');
  assert.deepEqual(w.state.chunks.map(c=>c.undo),[["old 0"],["old 1"],[]]);
  assert.equal(loadSequence(window.localStorage).chunks[2].prompt,"old 2");
  const second=root.querySelectorAll('[data-chunk]')[1];
  assert.equal(second.querySelector('[data-seq-attention]').hidden,false);
  assert.match(second.querySelector('[data-seq-help]').textContent,/model.*Suggested fix/);
  assert.equal(second.querySelector('[data-seq-action="generate"]').textContent,'Regenerate');
  click('[data-seq-action="reader"]');click('[data-seq-action="copy-custom"]');
  assert.equal(root.querySelector('.h3ps-sequence-chunks').hidden,false);
  assert.equal(second.querySelector('[data-seq-reader-text]').textContent,'model text to fix');
  click('[data-seq-action="copy-all"]');await flush();assert.equal(copies.length,0);assert.match(errors.at(-1),/Chunk 2 needs attention/);
  second.querySelector('[data-seq-action="copy"]').click();await flush();assert.equal(copies.at(-1),'model text to fix');
  click('[data-seq-action="reader"]');
  input(second.querySelector('[data-seq-prompt]'),'my corrected prompt');
  assert.equal(second.querySelector('[data-seq-attention]').hidden,true);
  assert.equal(w.state.chunks[1].attention,undefined);
  second.querySelector('[data-seq-field-lock="prompt"]').click();
  assert.equal(w.state.chunks[1].promptLocked,false);
  done=deferred();
  const next=w.controller.start('refine',w.state.chunks[1].id,'Keep this wording');await flush();
  assert.equal(payload.sequence.chunks[1].prompt,'my corrected prompt');
  assert.equal(payload.sequence.chunks[0].prompt,'new first');
  send({type:'chunk',chunk_id:w.state.chunks[1].id,operation_id:payload.operation_id,prompt:'refined'});done.resolve();await next;
  assert.equal(w.state.chunks[1].prompt,'refined');
  await window.happyDOM.close();
});

test("Generate touches only empty or warned chunks and cancel keeps completed prompts",async()=>{
  const done=deferred();let send,payload;
  const f=await sequenceFixture({run:(p,emit)=>{payload=p;send=emit;return done.promise;}});
  const {workspace:w,root,window,flush}=f;
  addChunk(w.state);addChunk(w.state);w.state.chunks[0].prompt='keep';w.state.chunks[1].prompt='needs work';w.state.chunks[1].attention='model warning';w.refresh();
  const op=w.controller.start();await flush();
  assert.deepEqual([...root.querySelectorAll('[data-seq-prompt]')].map(e=>e.value),['keep','needs work','']);
  send({type:'chunk',operation_id:payload.operation_id,chunk_id:w.state.chunks[1].id,prompt:'fixed'});
  w.controller.cancel();send({type:'chunk',operation_id:payload.operation_id,chunk_id:w.state.chunks[2].id,prompt:'late'});done.resolve();await op;
  assert.deepEqual(w.state.chunks.map(c=>c.prompt),['keep','fixed','']);
  assert.equal(root.querySelector('[data-seq-generate] .h3ps-spinner'),null);
  assert.equal(w.state.chunks[1].attention,undefined);
  await window.happyDOM.close();
});

test("Sequence severity uses the existing persistent toast and warning timeout",async()=>{
  const {sequenceNotificationOptions}=await import('../web/writer_controls.js');
  const w=new Window(),root=w.document.createElement('div');
  root.innerHTML='<div data-h3ps-toast><strong data-toast-title></strong><span data-toast-message></span><details data-toast-details><pre></pre></details><button data-toast-action></button></div>';
  const timers=[];let hidden=0;const studio={root};
  const context=vm.createContext({studio,setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},clearTimeout:()=>{},hideToast:()=>hidden++});
  vm.runInContext(main.match(/^function showToast\([^]*?^}/m)[0],context);
  context.showToast('Sequence','Runtime failed',null,null,sequenceNotificationOptions(new Error()));
  assert.deepEqual(timers.map(t=>t.ms),[0]);timers[0].fn();assert.equal(studio.toastDismissOnWorkspaceClick,true);
  assert.ok(root.querySelector('[data-h3ps-toast]').classList.contains('is-persistent'));
  timers.length=0;context.showToast('Sequence','Needs attention',null,null,sequenceNotificationOptions({severity:'warning'}));
  assert.deepEqual(timers.map(t=>t.ms),[0,8000]);timers[1].fn();assert.equal(hidden,1);
  await w.happyDOM.close();
});

test("shared prompt highlighting is lossless, escaped and preserves dialogue as one unit",async()=>{
  const {promptHighlightMarkup}=await import('../web/prompt_highlights.js');
  const w=new Window(),view=w.document.createElement('pre');
  const text='subject_definitions: <Subject 1> from <Picture 1>\nsummary: A room\ndetailed_description: [Shot 1] At 00:05.000, <Video 1> and <Audio 1>. <d>[English] Say <Picture 99> & \\"words\\".</d>\n<script>alert(1)</script>';
  view.innerHTML=promptHighlightMarkup(text);
  assert.equal(view.textContent,text);
  assert.equal(view.querySelector('script'),null);
  for(const kind of ['section','subject','image','video','audio','shot','time','dialogue'])assert.ok(view.querySelector('mark.is-'+kind),kind);
  assert.equal(view.querySelector('mark.is-dialogue mark'),null);
  assert.equal(view.querySelectorAll('mark.is-image').length,1);
  assert.equal(promptHighlightMarkup(''), '');
  await w.happyDOM.close();
});

test("Sequence highlights follow editing and Undo while Reader and Copy retain exact text",async()=>{
  const f=await sequenceFixture(),{workspace:w,root,window,input,click,copies,flush}=f;
  const prompt='integrated_multimodal_description: [Shot 1] At 00:05.000 she turns to <Picture 1>.\n\noverall_soundscape: Quiet.';
  const editor=root.querySelector('[data-seq-prompt]');input(editor,prompt);
  editor.setSelectionRange(10,30);w.refresh();
  assert.equal(editor.selectionStart,10);assert.equal(editor.selectionEnd,30);
  const layer=root.querySelector('[data-seq-highlights]');
  assert.equal(layer.getAttribute('aria-hidden'),'true');assert.equal(layer.textContent,prompt+'\n');
  assert.ok(layer.querySelector('.is-time'));assert.ok(layer.querySelector('.is-image'));
  click('[data-seq-action="reader"]');const reader=root.querySelector('[data-seq-reader-text]');
  assert.equal(reader.textContent,prompt);assert.ok(reader.querySelector('.is-section'));
  click('[data-seq-action="copy"]');await flush();assert.equal(copies.at(-1),prompt);
  click('[data-seq-action="reader"]');replacePrompt(w.state.chunks[0],'new version');w.refresh();
  click('[data-seq-action="undo"]');assert.equal(editor.value,prompt);assert.equal(layer.textContent,prompt+'\n');
  input(editor,'');assert.equal(layer.querySelector('mark'),null);
  await window.happyDOM.close();
});

test("Official/Compact selector preserves custom instructions and uses the existing copy selector style",async()=>{
  const {COMPACT_SEQUENCE_INSTRUCTIONS,sequenceInstructionDefault}=await import('../web/sequence_state.js');
  const f=await sequenceFixture(),{workspace:w,root,window,click,input}=f;
  const instructions=root.querySelector('[data-seq-instructions]');
  const selector=root.querySelector('[aria-label="Sequence output format"]');
  assert.equal(selector.className,root.querySelector('[aria-label="Copy format"][role="group"]').className);
  assert.equal(w.state.outputFormat,'official');
  click('[data-seq-action="instructions"]');click('[data-seq-action="format-compact"]');
  assert.equal(w.state.outputFormat,'compact');assert.equal(instructions.value,COMPACT_SEQUENCE_INSTRUCTIONS);
  assert.match(root.querySelector('[data-seq-contract]').textContent,/Compact.*natural-language/);
  input(instructions,'My custom instructions stay unchanged');
  click('[data-seq-action="format-official"]');assert.equal(instructions.value,'My custom instructions stay unchanged');
  click('[data-seq-action="format-compact"]');assert.equal(instructions.value,'My custom instructions stay unchanged');
  assert.equal(loadSequence(window.localStorage).outputFormat,'compact');
  assert.equal(sequenceInputs(w.state).outputFormat,'compact');
  click('[data-seq-action="reset"]');assert.equal(instructions.value,sequenceInstructionDefault('compact'));
  click('[data-seq-action="format-official"]');assert.equal(instructions.value,DEFAULT_SEQUENCE_INSTRUCTIONS);
  await window.happyDOM.close();
});

test("Sequence transport retains structured planner diagnostics",async()=>{
  const diagnostics={stage:'planning',reason:'step_count',expected_steps:4,received_steps:3};
  const wire=JSON.stringify({type:'error',code:'INVALID_SEQUENCE_PLAN',message:'The model returned 3 of 4 required planning steps.',details:diagnostics})+'\n';
  const response=new Response(wire);
  await assert.rejects(transportContext.readSequenceStream(response,()=>{}),error=>error.details.reason==='step_count' && error.details.received_steps===3);
});

test("initial Sequence brief is an example only until the user saves or clears it",async()=>{
  const {INITIAL_SEQUENCE_BRIEF}=await import('../web/sequence_state.js');
  const storage=new Map(),io={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
  const fresh=loadSequence(io);
  assert.equal(fresh.brief,INITIAL_SEQUENCE_BRIEF);
  assert.ok(fresh.chunks.every(c=>c.prompt===''));
  for(const brief of ['', 'My own scene']) {
    fresh.brief=brief;saveSequence(io,fresh);assert.equal(loadSequence(io).brief,brief);
  }
  const {workspace:w,root,window,input,click}=await sequenceFixture();
  assert.equal(root.querySelector('[data-seq-brief]').value,INITIAL_SEQUENCE_BRIEF);
  input(root.querySelector('[data-seq-brief]'),'');
  click('[data-seq-action="format-compact"]');w.refresh();
  assert.equal(loadSequence(window.localStorage).brief,'');
  assert.equal(root.querySelector('[data-seq-brief]').value,'');
  await window.happyDOM.close();
});

test("Compact highlighting follows format selection without changing text or selection",async()=>{
  const {workspace:w,root,window,input,click}=await sequenceFixture();
  const prompt='She sees <Picture 1> beside a window. [Shot 1] At 00:05.000 she turns.\n\noverall_soundscape:\nQuiet room.\n\nnon_diegetic_music:\nN/A';
  const editor=root.querySelector('[data-seq-prompt]');input(editor,prompt);
  editor.setSelectionRange(3,12);
  click('[data-seq-action="format-compact"]');
  const layer=root.querySelector('[data-seq-highlights]');
  assert.equal(layer.textContent,prompt+'\n');assert.equal(editor.value,prompt);
  assert.equal(editor.selectionStart,3);assert.equal(editor.selectionEnd,12);
  assert.deepEqual([...layer.querySelectorAll('mark')].map(m=>m.textContent),['<Picture 1>','overall_soundscape:','non_diegetic_music:']);
  click('[data-seq-action="reader"]');
  assert.equal(root.querySelector('[data-seq-reader-text]').textContent,prompt);
  assert.equal(root.querySelectorAll('[data-seq-reader-text] mark').length,3);
  click('[data-seq-action="format-official"]');
  assert.ok(layer.querySelector('.is-time'));assert.ok(layer.querySelector('.is-shot'));
  await window.happyDOM.close();
});

test("Sequence text fields disable browser spelling underlines",async()=>{
  const {workspace:w,root,window,click}=await sequenceFixture();
  click('[data-seq-action="add"]');w.refresh();
  const fields=root.querySelectorAll('.h3ps-sequence-inputs textarea,.h3ps-sequence-output textarea,[data-seq-instruction]');
  assert.ok(fields.length>4);
  for(const field of fields)assert.equal(field.getAttribute('spellcheck'),'false');
  await window.happyDOM.close();
});

test("Sequence overlay and editor share shaping at every interface scale",async()=>{
  const css=await readFile(new URL('../web/styles/sequence.css',import.meta.url),'utf8');
  const shared=css.match(/:is\(\.h3ps-sequence-prompt,\.h3ps-sequence-highlights,\.h3ps-sequence-reader-text\)\{([^}]+)\}/)[1];
  for(const rule of ['font-kerning:none','font-variant-ligatures:none','letter-spacing:0','word-spacing:0','font-weight:400','text-rendering:geometricPrecision'])assert.ok(shared.includes(rule),rule);
  assert.match(css,/\.h3ps-sequence-chunk\{position:relative;z-index:0;/);
  for(const selector of [".h3ps-sequence-plan",".h3ps-sequence-provenance",".h3ps-sequence-field-lock",".h3ps-sequence-scene-tools",".h3ps-sequence-frame-controls"]) assert.ok(css.includes(selector),selector);
  const p2=css.slice(css.indexOf("/* P2"));
  assert.doesNotMatch(p2,/#[0-9a-f]{3,8}\b|\b(?:white|black)(?=\s*[;,)])/i);
  for(const declaration of p2.matchAll(/font-size\s*:\s*([^;}]*)/g)) assert.match(declaration[1].trim(),/var\(--h3ps-(?:font|toast-font|interface-scale)|^[-+]?\d*\.?\d+(?:em|rem|%)$/);
});

test("native highlight ranges keep one mirror text run and release obsolete ranges",async()=>{
  const {createPromptMirrorHighlighter,promptHighlightMarkup}=await import('../web/prompt_highlights.js');
  const w=new Window(),doc=w.document;
  Object.defineProperty(w,'CSS',{value:{highlights:new Map()},configurable:true});
  w.Highlight=class extends Set {};
  const painter=createPromptMirrorHighlighter(doc),a=doc.createElement('div'),b=doc.createElement('div');
  const text='[Shot 1] From <Picture 1>, <Subject 1> speaks. At 00:05.000 she sings.\n';
  painter.paint(a,promptHighlightMarkup(text));
  painter.paint(b,promptHighlightMarkup(text));
  assert.equal(a.childNodes.length,1);assert.equal(a.textContent,text);
  assert.equal(a.querySelector('mark'),null);
  const times=w.CSS.highlights.get('h3ps-sequence-time');
  assert.equal(times.size,2);
  for(const range of times) assert.equal(range.toString(),'00:05.000');
  painter.clear();assert.equal(w.CSS.highlights.size,0);
  painter.paint(a,promptHighlightMarkup(text,'compact'));
  assert.deepEqual([...w.CSS.highlights.keys()],['h3ps-sequence-image']);
  assert.equal(a.childNodes.length,1);assert.equal(a.textContent,text);
  painter.clear();
  painter.paint(a,promptHighlightMarkup(''));
  assert.equal(w.CSS.highlights.size,0);assert.equal(a.textContent,'');
  await w.happyDOM.close();
});


test("long Sequence brief has an informational count and survives storage",async()=>{
  const {window,root,input}=await sequenceFixture();
  const brief="A quiet scene. ".repeat(3000),editor=root.querySelector('[data-seq-brief]');
  assert.equal(editor.hasAttribute('maxlength'),false);
  input(editor,brief);
  assert.equal(root.querySelector('[data-seq-brief-count]').textContent,`${brief.length.toLocaleString()} characters`);
  assert.equal(loadSequence(window.localStorage).brief,brief);
  await window.happyDOM.close();
});

test("default Sequence instructions require the canonical duration sentence",()=>{
  for(const instructions of [DEFAULT_SEQUENCE_INSTRUCTIONS,COMPACT_SEQUENCE_INSTRUCTIONS]) {
    assert.ok(instructions.includes("Duration: N seconds."));
    assert.ok(instructions.includes("Duration: 1 second."));
  }
  assert.match(DEFAULT_SEQUENCE_INSTRUCTIONS,/narrative field immediately after \[Shot 1\]/);
  assert.match(COMPACT_SEQUENCE_INSTRUCTIONS,/start of the description/);
  assert.match(COMPACT_SEQUENCE_INSTRUCTIONS,/immediately after \[Shot 1\]/);
  assert.ok(!LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS.includes("Duration: N seconds."));
  assert.ok(!LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS.includes("Duration: N seconds."));
});

test("duration range defaults clamp chunks and defaultDuration while duration() keeps its old signature",()=>{
  const s=newSequence();
  assert.deepEqual(s.durationRange,{min:1,max:15});
  assert.deepEqual(s.chunks[0].directives,[]);
  assert.equal(duration(99),15); assert.equal(duration(1),1); assert.equal(duration(10),10);
  assert.equal(duration(12,{min:4,max:9}),9); assert.equal(duration(2,{min:4,max:9}),4); assert.equal(duration(6,{min:4,max:9}),6);
  assert.deepEqual(normalizeDurationRange({min:3,max:9}),{min:3,max:9});
  assert.deepEqual(normalizeDurationRange({min:9,max:3}),{min:1,max:15});
  assert.deepEqual(normalizeDurationRange({min:0,max:20}),{min:1,max:15});
  assert.deepEqual(normalizeDurationRange({min:3}),{min:3,max:15});
  s.defaultDuration=14; addChunk(s); s.chunks[0].duration=2; s.chunks[1].duration=13;
  applyDurationRange(s,{min:4,max:9});
  assert.deepEqual(s.durationRange,{min:4,max:9});
  assert.equal(s.defaultDuration,9); assert.deepEqual(s.chunks.map(c=>c.duration),[4,9]);
  addChunk(s); assert.equal(s.chunks[2].duration,9);
  s.defaultDuration=3; addChunk(s); assert.equal(s.chunks[3].duration,4);
  applyDurationRange(s,s.durationRange);
  assert.equal(s.defaultDuration,4);
  const storage=new Map(),io={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
  saveSequence(io,s);
  assert.deepEqual(loadSequence(io),s);
  const legacy={...s,durationRange:undefined,defaultDuration:15,chunks:[
    {...s.chunks[0],id:"legacy-a",duration:2,directives:undefined},
    {...s.chunks[1],id:"legacy-b",duration:12,directives:[{type:"camera"}]},
  ]};
  const loaded=loadSequence({getItem:()=>JSON.stringify(legacy)});
  assert.deepEqual(loaded.durationRange,{min:1,max:15});
  assert.equal(loaded.defaultDuration,15);
  assert.deepEqual(loaded.chunks.map(c=>c.duration),[2,12]);
  assert.deepEqual(loaded.chunks.map(c=>c.directives),[[],[{type:"camera"}]]);
  const ranged=loadSequence({getItem:()=>JSON.stringify({...s,durationRange:{min:5,max:10},defaultDuration:15,chunks:[
    {...s.chunks[0],id:"r-a",duration:2},{...s.chunks[1],id:"r-b",duration:12},
  ]})});
  assert.deepEqual(ranged.durationRange,{min:5,max:10});
  assert.equal(ranged.defaultDuration,10);
  assert.deepEqual(ranged.chunks.map(c=>c.duration),[5,10]);
  const clamped=loadSequence({getItem:()=>JSON.stringify({...s,durationRange:{min:3,max:8},defaultDuration:15,chunks:[
    {...s.chunks[0],id:"c-a",duration:2},{...s.chunks[1],id:"c-b",duration:12},
  ]})});
  assert.deepEqual(clamped.durationRange,{min:3,max:8});
  assert.equal(clamped.defaultDuration,8);
  assert.deepEqual(clamped.chunks.map(c=>c.duration),[3,8]);
});

test("scene directives validate the catalog and reach sequenceInputs without history",()=>{
  assert.deepEqual(DIRECTIVE_TYPES,["start_anchor","frame_anchor","camera","shots","dialogue","music","text","end_hold"]);
  assert.doesNotThrow(()=>validateChunkDirectives([{type:"camera"},{type:"shots"},{type:"dialogue"},{type:"music"},{type:"text"},{type:"end_hold"},{type:"start_anchor",target:"a"}],["a","b"]));
  for(const bad of [
    [{type:"frame_anchor"}], [{type:"camera",target:"a"}], [{type:"camera"},{type:"camera"}],
    [{type:"start_anchor"}], [{type:"start_anchor",target:"c"}], [{type:"start_anchor",target:"a",extra:true}], "nope",
  ]) assert.throws(()=>validateChunkDirectives(bad,["a","b"]));
  assert.throws(()=>validateChunkDirectives([{type:"start_anchor",target:"a"}],[]),/earlier/);
  assert.throws(()=>validateChunkDirectives([{type:"bogus"}],[]),/Unknown/);
  assert.throws(()=>validateChunkDirectives([{type:"camera"},{type:"camera"}],[]),/Duplicate/);
  assert.throws(()=>validateSequenceDirectives([{id:"a",directives:[{type:"start_anchor",target:"a"}]}]),/earlier/);
  const s=newSequence(); addChunk(s); addChunk(s);
  const [a,b,c]=s.chunks;
  addDirective(c,{type:"camera"});
  addDirective(c,{type:"camera"});
  assert.deepEqual(c.directives,[{type:"camera"}]);
  addDirective(c,{type:"start_anchor",target:b.id},[a.id,b.id]);
  assert.deepEqual(c.directives,[{type:"start_anchor",target:b.id},{type:"camera"}]);
  assert.throws(()=>addDirective(c,{type:"start_anchor",target:c.id},[a.id,b.id]),/earlier/);
  removeDirective(c,"camera"); assert.deepEqual(c.directives,[{type:"start_anchor",target:b.id}]);
  b.directives=[{type:"start_anchor",target:a.id},{type:"shots"}];
  const inputs=sequenceInputs(s);
  assert.deepEqual(inputs.durationRange,{min:1,max:15});
  assert.deepEqual(inputs.chunks.map(chunk=>chunk.directives),[[],[{type:"start_anchor",target:a.id},{type:"shots"}],[{type:"start_anchor",target:b.id}]]);
  assert.equal(inputs.chunks[2].prompt,c.prompt); assert.equal(inputs.chunks[2].instruction,c.instruction);
  c.directives=[{type:"start_anchor",target:"missing"},{type:"text"}];
  assert.deepEqual(sequenceInputs(s).chunks[2].directives,[{type:"text"}]);
  assert.equal(JSON.stringify(inputs).includes("undo"),false);
  // Unknown future state fields survive normalization; invalid directives are dropped.
  const future=normalizeSequence({...s,durationRange:{min:2,max:10},futureField:{kept:true},chunks:[
    {...a,directives:[{type:"camera"},{type:"camera"},{type:"unknown"},{type:"start_anchor",target:b.id}]},
    {...b,futureChunk:"keep",directives:[{type:"start_anchor",target:a.id}]},
  ]});
  assert.deepEqual(future.futureField,{kept:true});
  assert.equal(future.chunks[0].futureChunk,undefined);
  assert.equal(future.chunks[1].futureChunk,"keep");
  assert.deepEqual(future.chunks[0].directives,[{type:"camera"}]);
  assert.deepEqual(future.chunks[1].directives,[{type:"start_anchor",target:a.id}]);
});

test("deleting a scene clears start anchors that point at it and reports them",()=>{
  const s=newSequence(); addChunk(s); addChunk(s);
  const [a,b,c]=s.chunks;
  b.directives=[{type:"start_anchor",target:a.id},{type:"camera"}];
  c.directives=[{type:"start_anchor",target:b.id},{type:"shots"}];
  const result=deleteChunk(s,b.id);
  assert.deepEqual(result,{deleted:b.id,clearedAnchors:[c.id]});
  assert.deepEqual(c.directives,[{type:"shots"}]);
  assert.deepEqual(a.directives,[]);
  assert.deepEqual(s.chunks.map(chunk=>chunk.id),[a.id,c.id]);
  assert.deepEqual(deleteChunk(s,a.id),{deleted:a.id,clearedAnchors:[]});
  assert.equal(s.chunks.length,1);
  assert.deepEqual(deleteChunk(s,s.chunks[0].id),{deleted:null,clearedAnchors:[]});
});

test("directive conflicts follow the shared phrase sets and ignore negated requests",()=>{
  for(const sentence of [
    "camera move","camera moves","camera movement","camera motion","camera pan","camera pans","camera panning","camera tilt","camera tilts","camera tilting","camera zoom","camera zooms","camera zooming","camera dolly","camera track","camera tracks","camera tracking","camera orbit","camera orbits","camera orbiting","camera crane","camera cranes","camera push","camera pushes","camera pushing","camera pull","camera pulls","camera pulling",
    "Pan left slowly","pans","panning","zoom in","zooms","zooming","tilt up","tilts","tilting","dolly back","orbit","orbits","orbiting","handheld shot","whip pan","whip pans","push-in on her","pull-out slowly","tracking shot","crane shot",
  ]) assert.ok(directiveConflict("camera",sentence),sentence);
  for(const sentence of ["Static camera","no panning","not panning","do not zoom in","never use a camera move","without a dolly","avoid handheld","don't tilt","no slow zoom","no camera movement","The camera doesn't pan","The camera isn't tilting","The camera won't zoom","The camera can't dolly","The camera cannot pan"]) assert.equal(directiveConflict("camera",sentence),null,sentence);
  assert.ok(directiveConflict("camera","no wait then quickly pan"));
  for(const sentence of ["Hard cut to the door","jump cut","match cut","cut to the window","scene change","scene transition","dissolve","wipe","crossfade","cuts","cutting"]) assert.ok(directiveConflict("shots",sentence),sentence);
  for(const sentence of ["no cuts","not a cut","never use a hard cut","no use a hard cut","do not cut","don't crossfade","without dissolve","avoid a jump cut","no cut","She doesn't cut away","It isn't a jump cut"]) assert.equal(directiveConflict("shots",sentence),null,sentence);
  assert.ok(directiveConflict("start_anchor","Hard cut"));
  assert.equal(directiveConflict("dialogue","Hard cut"),null);
  assert.equal(directiveConflict("camera","Hard cut"),null);
  assert.equal(directiveConflict("shots","pan left"),null);
  assert.equal(directiveConflict("camera",""),null);
  const conflicts=instructionConflicts("Pan left then hard cut",[{type:"camera"},{type:"shots"},{type:"music"}]);
  assert.deepEqual(conflicts.map(c=>[c.directive,c.category]),[["camera","camera motion"],["shots","cut or transition"]]);
});

test("duration range controls clamp chunk durations, slider bounds and steppers",async()=>{
  const {window,root,workspace,click,input}=await sequenceFixture(),s=workspace.state;
  const minSelect=root.querySelector("[data-seq-range-min]"),maxSelect=root.querySelector("[data-seq-range-max]");
  assert.equal(minSelect.getAttribute("aria-label"),"Minimum chunk duration");
  assert.equal(maxSelect.getAttribute("aria-label"),"Maximum chunk duration");
  assert.equal(minSelect.options.length,15); assert.equal(maxSelect.options.length,15);
  assert.equal(minSelect.value,"1"); assert.equal(maxSelect.value,"15");
  addChunk(s); addChunk(s);
  s.chunks[0].duration=14; s.chunks[1].duration=2; s.chunks[2].duration=8;
  input("[data-seq-default]","12"); workspace.refresh();
  assert.equal(s.defaultDuration,12);
  const change=(el,value)=>{el.value=String(value);el.dispatchEvent(new window.Event("input",{bubbles:true}));};
  change(minSelect,4);
  assert.deepEqual(s.durationRange,{min:4,max:15});
  assert.deepEqual(s.chunks.map(c=>c.duration),[14,4,8]);
  change(maxSelect,8);
  assert.deepEqual(s.durationRange,{min:4,max:8});
  assert.equal(s.defaultDuration,8);
  assert.deepEqual(s.chunks.map(c=>c.duration),[8,4,8]);
  const slider=root.querySelector("[data-seq-default]");
  assert.equal(slider.min,"4"); assert.equal(slider.max,"8"); assert.equal(slider.value,"8");
  assert.equal(root.querySelector("[data-seq-default-label]").textContent,"8s");
  assert.deepEqual(loadSequence(window.localStorage).durationRange,{min:4,max:8});
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(c=>c.duration),[8,4,8]);
  const chunkEl=root.querySelectorAll("[data-chunk]")[0];
  assert.equal(chunkEl.querySelector('[data-seq-action="increase"]').disabled,true);
  assert.equal(chunkEl.querySelector('[data-seq-action="decrease"]').disabled,false);
  for(let i=0;i<5;i++) click('[data-seq-action="decrease"]');
  assert.equal(s.chunks[0].duration,4);
  assert.equal(chunkEl.querySelector('[data-seq-action="decrease"]').disabled,true);
  assert.equal(chunkEl.querySelector('[data-seq-action="increase"]').disabled,false);
  click('[data-seq-action="increase"]'); assert.equal(s.chunks[0].duration,5);
  change(minSelect,7);
  assert.deepEqual(s.durationRange,{min:7,max:8});
  assert.deepEqual(s.chunks.map(c=>c.duration),[7,7,8]);
  change(maxSelect,5);
  assert.deepEqual(s.durationRange,{min:5,max:5});
  assert.equal(s.defaultDuration,5); assert.ok(s.chunks.every(c=>c.duration===5));
  input("[data-seq-default]","15");
  assert.equal(s.defaultDuration,5);
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(c=>c.duration),[5,5,5]);
  await window.happyDOM.close();
});

test("scene directive chips update state deterministically and block contradictory directions",async()=>{
  const {window,root,workspace,click,input,errors}=await sequenceFixture(),s=workspace.state;
  addChunk(s); addChunk(s); workspace.refresh();
  const chunksEls=root.querySelectorAll("[data-chunk]");
  assert.equal(chunksEls.length,3);
  assert.equal(chunksEls[0].querySelector('[data-seq-directives]').getAttribute("aria-label"),"Scene directives");
  assert.ok(chunksEls[0].querySelector('[data-seq-directives]').textContent.includes("Scene directives"));
  assert.equal(chunksEls[0].querySelector('[data-seq-directive="start_anchor"]').disabled,true);
  assert.equal(chunksEls[0].querySelector("[data-seq-directive-anchor]").disabled,true);
  assert.equal(chunksEls[0].querySelector("[data-seq-directive-anchor]").options.length,0);
  for(const el of chunksEls[0].querySelectorAll("[data-seq-directive]")) assert.equal(el.checked,false);
  assert.equal(chunksEls[0].querySelector('[data-seq-directive="camera"]').getAttribute("aria-label"),"Static camera");
  for(const label of ["Opens on the last frame of scene","Static camera","Single continuous shot","No spoken dialogue","No non-diegetic music","No on-screen text","End on held pose"]) assert.ok(root.textContent.includes(label),label);
  const second=chunksEls[1],third=chunksEls[2];
  const secondAnchorSelect=second.querySelector("[data-seq-directive-anchor]");
  assert.deepEqual([...secondAnchorSelect.options].map(option=>option.value),[s.chunks[0].id]);
  assert.equal(secondAnchorSelect.value,s.chunks[0].id);
  assert.equal(second.querySelector('[data-seq-directive="start_anchor"]').disabled,false);
  assert.deepEqual([...third.querySelector("[data-seq-directive-anchor]").options].map(option=>option.value),[s.chunks[0].id,s.chunks[1].id]);
  const toggle=(el,checked)=>{el.checked=checked;el.dispatchEvent(new window.Event("change",{bubbles:true}));};
  const box=(chunkEl,type)=>chunkEl.querySelector(`[data-seq-directive="${type}"]`);
  toggle(box(second,"camera"),true);
  assert.deepEqual(s.chunks[1].directives,[{type:"camera"}]);
  assert.equal(loadSequence(window.localStorage).chunks[1].directives[0].type,"camera");
  toggle(box(second,"camera"),true);
  assert.deepEqual(s.chunks[1].directives,[{type:"camera"}]);
  toggle(box(second,"camera"),false);
  assert.deepEqual(s.chunks[1].directives,[]);
  assert.equal(box(second,"camera").checked,false);
  for(const type of ["music","text","dialogue","shots","end_hold"]) toggle(box(second,type),true);
  assert.deepEqual(s.chunks[1].directives.map(directive=>directive.type),["shots","dialogue","music","text","end_hold"]);
  for(const type of ["shots","dialogue","music","text","end_hold"]) toggle(box(second,type),false);
  assert.deepEqual(s.chunks[1].directives,[]);
  toggle(box(second,"start_anchor"),true);
  assert.deepEqual(s.chunks[1].directives,[{type:"start_anchor",target:s.chunks[0].id}]);
  const thirdAnchorSelect=third.querySelector("[data-seq-directive-anchor]");
  thirdAnchorSelect.value=s.chunks[1].id; thirdAnchorSelect.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.deepEqual(s.chunks[2].directives,[{type:"start_anchor",target:s.chunks[1].id}]);
  assert.equal(box(third,"start_anchor").checked,true);
  const thirdAnchorSelect2=third.querySelector("[data-seq-directive-anchor]");
  thirdAnchorSelect2.value=s.chunks[0].id; thirdAnchorSelect2.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.deepEqual(s.chunks[2].directives,[{type:"start_anchor",target:s.chunks[0].id}]);
  const instruction=second.querySelector("[data-seq-instruction]");
  input(instruction,"Pan left slowly");
  assert.equal(s.chunks[1].instruction,"Pan left slowly");
  toggle(box(second,"camera"),true);
  assert.match(errors.at(-1),/Static camera/); assert.match(errors.at(-1),/camera/);
  assert.deepEqual(s.chunks[1].directives,[{type:"start_anchor",target:s.chunks[0].id}]);
  assert.equal(box(second,"camera").checked,false);
  input(instruction,"No panning at all");
  toggle(box(second,"camera"),true);
  assert.deepEqual(s.chunks[1].directives.map(directive=>directive.type),["start_anchor","camera"]);
  input(instruction,"Pan right");
  assert.match(errors.at(-1),/Static camera/);
  assert.equal(s.chunks[1].instruction,"No panning at all");
  assert.equal(instruction.value,"No panning at all");
  toggle(box(second,"start_anchor"),false);
  input(instruction,"Hard cut to her face");
  toggle(box(second,"shots"),true);
  assert.match(errors.at(-1),/Single continuous shot/);
  assert.deepEqual(s.chunks[1].directives.map(directive=>directive.type),["camera"]);
  assert.equal(box(second,"shots").checked,false);
  input(instruction,"No hard cut, camera stays still");
  toggle(box(second,"shots"),true);
  assert.deepEqual(s.chunks[1].directives.map(directive=>directive.type),["camera","shots"]);
  toggle(box(third,"start_anchor"),false);
  input(third.querySelector("[data-seq-instruction]"),"Hard cut to the next room");
  toggle(box(third,"start_anchor"),true);
  assert.match(errors.at(-1),/Opens on the last frame of scene/);
  assert.deepEqual(s.chunks[2].directives,[]);
  const thirdSelect=third.querySelector("[data-seq-directive-anchor]");
  thirdSelect.value=s.chunks[0].id; thirdSelect.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.match(errors.at(-1),/anchor/i);
  assert.deepEqual(s.chunks[2].directives,[]);
  input(third.querySelector("[data-seq-instruction]"),"No hard cut, she turns");
  toggle(box(third,"start_anchor"),true);
  assert.deepEqual(s.chunks[2].directives,[{type:"start_anchor",target:s.chunks[1].id}]);
  assert.deepEqual(loadSequence(window.localStorage).chunks[2].directives,[{type:"start_anchor",target:s.chunks[1].id}]);
  await window.happyDOM.close();
});

test("scene directive controls stay disabled while the controller is busy",async()=>{
  let send,payload; const pending=deferred();
  const f=await sequenceFixture({run:(p,emit)=>{payload=p;send=emit;return pending.promise;}});
  const {window,root,workspace,flush}=f;
  addChunk(workspace.state); workspace.state.chunks[1].prompt="kept"; workspace.refresh();
  const firstChunk=root.querySelectorAll("[data-chunk]")[0],secondChunk=root.querySelectorAll("[data-chunk]")[1];
  assert.equal(firstChunk.querySelector('[data-seq-directive="start_anchor"]').disabled,true);
  assert.equal(firstChunk.querySelector('[data-seq-directive="camera"]').disabled,false);
  assert.equal(secondChunk.querySelector('[data-seq-directive="camera"]').disabled,false);
  const operation=workspace.controller.start(); await flush();
  assert.equal(workspace.controller.busy,true);
  assert.ok([...root.querySelectorAll("[data-seq-directive]")].every(box=>box.disabled));
  assert.ok([...root.querySelectorAll("[data-seq-directive-anchor]")].every(select=>select.disabled));
  assert.ok([...root.querySelectorAll("[data-seq-field-lock],[data-seq-action='move-up'],[data-seq-action='move-down'],[data-seq-action='duplicate'],[data-seq-frame-controls] [data-seq-action='select-media']")].every(button=>button.disabled));
  assert.equal(root.querySelector('[data-seq-action="set-all-durations"]').disabled,true);
  assert.equal(root.querySelector('[data-seq-action="clamp-durations"]').disabled,true);
  assert.equal(root.querySelector('[data-seq-action="scale-durations"]').disabled,true);
  const camera=secondChunk.querySelector('[data-seq-directive="camera"]');
  camera.checked=true; camera.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.deepEqual(workspace.state.chunks[1].directives,[]);
  send({type:"chunk",operation_id:payload.operation_id,chunk_id:workspace.state.chunks[0].id,prompt:"done"});
  pending.resolve(); await operation;
  assert.equal(workspace.controller.busy,false);
  assert.equal(root.querySelectorAll("[data-chunk]")[0].querySelector('[data-seq-directive="start_anchor"]').disabled,true);
  assert.equal(root.querySelectorAll("[data-chunk]")[0].querySelector('[data-seq-directive="camera"]').disabled,false);
  assert.equal(root.querySelectorAll("[data-chunk]")[1].querySelector('[data-seq-directive="camera"]').disabled,false);
  assert.equal(root.querySelectorAll("[data-chunk]")[1].querySelector("[data-seq-directive-anchor]").disabled,false);
  assert.equal(root.querySelectorAll("[data-chunk]")[1].querySelector('[data-seq-field-lock="prompt"]').disabled,false);
  assert.ok([...root.querySelectorAll('[data-seq-frame-controls] [data-seq-action="select-media"]')].every(button=>!button.disabled));
  assert.equal(root.querySelectorAll("[data-chunk]")[0].querySelector('[data-seq-action="move-up"]').disabled,true);
  assert.equal(root.querySelectorAll("[data-chunk]")[1].querySelector('[data-seq-action="move-up"]').disabled,false);
  assert.equal(root.querySelector('[data-seq-action="set-all-durations"]').disabled,false);
  await window.happyDOM.close();
});

test("deleting a chunk clears dependent anchors and shows the workspace notice",async()=>{
  const {window,root,workspace,click}=await sequenceFixture(),s=workspace.state;
  addChunk(s); addChunk(s); workspace.refresh();
  const [a,b,c]=s.chunks;
  b.directives=[{type:"start_anchor",target:a.id},{type:"camera"}];
  c.directives=[{type:"start_anchor",target:a.id}];
  workspace.refresh();
  const notice=root.querySelector("[data-seq-notice]");
  assert.equal(notice.getAttribute("role"),"status"); assert.equal(notice.hidden,true);
  click('[data-seq-action="delete"]');
  assert.deepEqual(s.chunks.map(chunk=>chunk.id),[b.id,c.id]);
  assert.deepEqual(b.directives,[{type:"camera"}]);
  assert.deepEqual(c.directives,[]);
  assert.equal(notice.hidden,false);
  assert.match(notice.textContent,/anchor/i); assert.match(notice.textContent,/2/);
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(chunk=>chunk.directives),[[{type:"camera"}],[]]);
  const els=root.querySelectorAll("[data-chunk]");
  assert.equal(els[0].querySelector('[data-seq-directive="start_anchor"]').disabled,true);
  assert.deepEqual([...els[1].querySelector("[data-seq-directive-anchor]").options].map(option=>option.value),[b.id]);
  assert.equal(els[1].querySelector('[data-seq-directive="start_anchor"]').disabled,false);
  assert.equal(els[1].querySelector('[data-seq-directive="start_anchor"]').checked,false);
  click('[data-seq-action="delete"]');
  assert.equal(notice.hidden,true);
  assert.equal(s.chunks.length,1);
  await window.happyDOM.close();
});

test("a normalized Sequence draft loads its range and directives into the editor",async()=>{
  const {draftFile}=await import("../web/draft_files.js");
  const {window,root,workspace}=await sequenceFixture();
  const source=newSequence();
  source.outputFormat="compact"; source.instructions=COMPACT_SEQUENCE_INSTRUCTIONS;
  source.durationRange={min:3,max:9}; source.defaultDuration=7;
  source.chunks[0].duration=4; addChunk(source); source.chunks[1].duration=8;
  source.chunks[1].directives=[{type:"start_anchor",target:source.chunks[0].id},{type:"camera"},{type:"end_hold"}];
  const draft=draftFile("sequence",source);
  workspace.loadDraft(draft.content);
  const s=workspace.state;
  assert.deepEqual(s.durationRange,{min:3,max:9});
  assert.equal(s.defaultDuration,7);
  assert.deepEqual(s.chunks[0].directives,[]);
  assert.deepEqual(s.chunks[1].directives.map(directive=>directive.type),["start_anchor","camera","end_hold"]);
  assert.equal(s.chunks[1].directives[0].target,s.chunks[0].id);
  assert.equal(root.querySelector("[data-seq-range-min]").value,"3");
  assert.equal(root.querySelector("[data-seq-range-max]").value,"9");
  const slider=root.querySelector("[data-seq-default]");
  assert.equal(slider.min,"3"); assert.equal(slider.max,"9"); assert.equal(slider.value,"7");
  const els=root.querySelectorAll("[data-chunk]");
  assert.equal(els.length,2);
  assert.equal(els[1].querySelector('[data-seq-directive="camera"]').checked,true);
  assert.equal(els[1].querySelector('[data-seq-directive="end_hold"]').checked,true);
  assert.equal(els[1].querySelector('[data-seq-directive="start_anchor"]').checked,true);
  assert.equal(els[1].querySelector("[data-seq-directive-anchor]").value,s.chunks[0].id);
  assert.deepEqual(loadSequence(window.localStorage).durationRange,{min:3,max:9});
  assert.deepEqual(loadSequence(window.localStorage).chunks[1].directives.map(directive=>directive.type),["start_anchor","camera","end_hold"]);
  await window.happyDOM.close();
});

test("planOutline uses the outline action, streams mapped phases and never settles or mutates state",async()=>{
  const state=newSequence();addChunk(state);state.chunks[0].prompt="existing";
  state.outlineInstructions="Custom outline instructions";
  state.planPreview=[{chunkId:state.chunks[0].id,progression:"plan p",ending:"plan e"}];
  state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:3,durations:true};
  const before=JSON.stringify(state),done=deferred();
  let payload,emit,runs=0;const phases=[],errors=[],settled=[],busy=[];
  const controller=createSequenceController({state,snapshot:()=>({model_id:"M"}),prepare:async()=>true,
    run:(p,cb)=>{runs++;payload=p;emit=cb;return done.promise;},cancel:async()=>{},changed:()=>assert.fail("outline must not change state"),
    busyChanged:b=>busy.push(b),progressChanged:()=>phases.push(controller.phase),error:e=>errors.push(e),settled:()=>settled.push(1)});
  const outline={scenes:[{keep_id:state.chunks[0].id}],automation:state.automation,duration_range:{min:1,max:15},total_seconds:10,required_seconds:null};
  const pending=controller.planOutline();
  assert.equal(await controller.planOutline(),null);
  assert.equal(runs,1);
  await Promise.resolve();
  assert.equal(controller.busy,true);assert.equal(controller.phase,"Preparing…");
  assert.equal(payload.action,"outline");assert.equal(payload.chunk_id,undefined);
  assert.equal(payload.sequence.outlineInstructions,"Custom outline instructions");
  assert.deepEqual(payload.sequence.automation,state.automation);
  emit({type:"started",operation_id:payload.operation_id});
  emit({type:"phase",operation_id:payload.operation_id,phase:"preparing"});
  assert.equal(controller.phase,"Preparing…");
  emit({type:"phase",operation_id:payload.operation_id,phase:"planning"});
  assert.equal(controller.phase,"Planning storyboard…");
  emit({type:"phase",operation_id:payload.operation_id,phase:"checking"});
  assert.equal(controller.phase,"Checking…");
  emit({type:"outline",operation_id:payload.operation_id,outline});
  done.resolve();
  assert.deepEqual(await pending,outline);
  assert.equal(controller.busy,false);assert.equal(controller.phase,"");
  assert.deepEqual(phases,["Preparing…","Planning storyboard…","Checking…"]);
  assert.deepEqual(errors,[]);assert.deepEqual(settled,[]);assert.deepEqual(busy,[true,false]);
  assert.equal(JSON.stringify(state),before);
  assert.deepEqual(state.planPreview,[{chunkId:state.chunks[0].id,progression:"plan p",ending:"plan e"}]);
});

test("planOutline failures report errors, cancellation stays quiet and the busy guard is shared with start",async()=>{
  {
    const errors=[],settled=[];
    const controller=createSequenceController({state:newSequence(),snapshot:()=>({}),prepare:async()=>true,run:async()=>{},cancel:async()=>{},error:e=>errors.push(e),settled:()=>settled.push(1)});
    assert.equal(await controller.planOutline(),null);
    assert.equal(errors.length,1);assert.match(errors[0].message,/outline/i);assert.deepEqual(settled,[]);assert.equal(controller.busy,false);
  }
  {
    const errors=[];
    const controller=createSequenceController({state:newSequence(),snapshot:()=>{throw Error("no model");},prepare:async()=>true,run:async()=>{},cancel:async()=>{},error:e=>errors.push(e)});
    assert.equal(await controller.planOutline(),null);
    assert.equal(errors[0].message,"no model");assert.equal(controller.busy,false);
  }
  {
    let payload;const done=deferred(),errors=[],cancelled=[];
    const controller=createSequenceController({state:newSequence(),snapshot:()=>({}),prepare:async()=>true,
      run:p=>{payload=p;return done.promise;},cancel:id=>cancelled.push(id),error:e=>errors.push(e)});
    const pending=controller.planOutline();await Promise.resolve();
    controller.cancel();assert.equal(controller.phase,"Cancelling…");
    assert.deepEqual(cancelled,[payload.operation_id]);
    done.resolve();assert.equal(await pending,null);assert.deepEqual(errors,[]);assert.equal(controller.busy,false);
  }
  {
    const state=newSequence();const done=deferred(),errors=[];let payload,emit,runs=0;
    const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,
      run:(p,cb)=>{runs++;if(p.action!=="outline")return Promise.resolve();payload=p;emit=cb;return done.promise;},cancel:async()=>{},error:e=>errors.push(e)});
    const pending=controller.planOutline();await Promise.resolve();
    await controller.start("generate",state.chunks[0].id);
    assert.equal(runs,1);
    const outline={scenes:[{keep_id:state.chunks[0].id}],automation:state.automation,duration_range:{min:1,max:15}};
    emit({type:"outline",operation_id:payload.operation_id,outline});
    done.resolve();
    assert.deepEqual(await pending,outline);
    assert.deepEqual(errors,[]);
  }
  {
    const state=newSequence();const done=deferred(),errors=[];let runs=0;
    const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,
      run:(p)=>{runs++;if(p.action==="outline")return Promise.resolve();return done.promise;},cancel:()=>{},error:e=>errors.push(e)});
    const operation=controller.start();await Promise.resolve();
    assert.equal(await controller.planOutline(),null);
    assert.equal(runs,1);
    controller.cancel();done.resolve();await operation;
    assert.deepEqual(errors,[]);
  }
});

test("storyboard automation is off by default, blocks Plan and normal generation never calls outline",async()=>{
  const {window,root,workspace,click,requests,flush,errors}=await sequenceFixture(),state=workspace.state;
  const storyboardToggle=root.querySelector('[data-seq-action="storyboard"]');
  assert.equal(storyboardToggle.getAttribute("aria-expanded"),"false");
  assert.equal(root.querySelector("[data-seq-storyboard-panel]").hidden,true);
  assert.equal(root.querySelector("[data-seq-outline-instructions-panel]").hidden,true);
  assert.equal(root.querySelector("[data-seq-outline-instructions]").getAttribute("maxlength"),"32000");
  assert.deepEqual(state.automation,DEFAULT_AUTOMATION);
  const blocker=root.querySelector("[data-outline-blocker]");
  assert.equal(blocker.hidden,false);assert.match(blocker.textContent,/Choose a scene structure/);
  const plan=root.querySelector('[data-seq-action="outline-plan"]');
  assert.equal(plan.disabled,true);assert.equal(plan.textContent,"Plan storyboard");
  const review=root.querySelector("[data-outline-review]");
  assert.equal(review.hidden,true);
  assert.ok(review.querySelector('[data-seq-action="outline-apply"]'));
  assert.ok(review.querySelector('[data-seq-action="outline-regenerate"]'));
  assert.ok(review.querySelector('[data-seq-action="outline-discard"]'));
  assert.ok(root.querySelector("[data-outline-warning]"));
  click('[data-seq-generate]');await flush();
  assert.equal(requests.length,1);assert.equal(requests[0].action,"missing");
  assert.equal(requests.some(request=>request.action==="outline"),false);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("storyboard automation controls persist, clamp 1..12 and Plan sends the normalized state",async()=>{
  const done=deferred();let payload,emit;
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:async()=>{},
  });
  const state=workspace.state;
  const change=(selector,value)=>{const el=root.querySelector(selector);el.value=String(value);el.dispatchEvent(new window.Event("change",{bubbles:true}));return el;};
  const input=(selector,value)=>{const el=root.querySelector(selector);el.value=String(value);el.dispatchEvent(new window.Event("input",{bubbles:true}));return el;};
  assert.equal(root.querySelector("[data-outline-count]").hidden,true);
  assert.equal(root.querySelector("[data-outline-min]").hidden,true);
  assert.equal(root.querySelector("[data-outline-max]").hidden,true);
  click('[data-seq-action="storyboard"]');
  assert.equal(root.querySelector("[data-seq-storyboard-panel]").hidden,false);
  assert.equal(root.querySelector('[data-seq-action="storyboard"]').getAttribute("aria-expanded"),"true");
  change("[data-outline-structure]","exact");
  assert.equal(state.automation.structure,"exact");
  assert.equal(root.querySelector("[data-outline-count]").hidden,false);
  assert.equal(root.querySelector("[data-outline-min]").hidden,true);
  assert.equal(root.querySelector("[data-outline-max]").hidden,true);
  input("[data-outline-count]","99");
  assert.equal(state.automation.count,12);
  assert.equal(root.querySelector("[data-outline-count]").value,"12");
  input("[data-outline-count]","0");
  assert.equal(state.automation.count,1);
  change("[data-outline-structure]","range");
  assert.equal(root.querySelector("[data-outline-count]").hidden,true);
  assert.equal(root.querySelector("[data-outline-min]").hidden,false);
  assert.equal(root.querySelector("[data-outline-max]").hidden,false);
  input("[data-outline-min]","0");
  assert.equal(state.automation.min,1);
  input("[data-outline-max]","99");
  assert.equal(state.automation.max,12);
  input("[data-outline-min]","9");
  assert.equal(state.automation.min,9);assert.equal(state.automation.max,12);
  input("[data-outline-max]","5");
  assert.ok(state.automation.min<=state.automation.max);
  assert.ok(state.automation.min>=1 && state.automation.max<=12);
  assert.deepEqual(loadSequence(window.localStorage).automation,state.automation);
  input("[data-outline-min]","3");input("[data-outline-max]","6");
  const durations=root.querySelector("[data-outline-durations]"),directions=root.querySelector("[data-outline-directions]");
  durations.checked=true;durations.dispatchEvent(new window.Event("change",{bubbles:true}));
  directions.checked=true;directions.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.deepEqual(state.automation,{structure:"range",count:1,min:3,max:6,durations:true,directions:true,totalSeconds:null,autoApply:false});
  assert.equal(loadSequence(window.localStorage).automation.directions,true);
  input("[data-seq-outline-instructions]","Custom outline instructions");
  assert.equal(root.querySelector("[data-outline-blocker]").hidden,true);
  const plan=root.querySelector('[data-seq-action="outline-plan"]');
  assert.equal(plan.disabled,false);
  click('[data-seq-action="outline-plan"]');
  await flush();
  assert.equal(plan.disabled,true);
  assert.equal(payload.action,"outline");
  assert.equal(payload.chunk_id,undefined);
  assert.equal(payload.sequence.outlineInstructions,"Custom outline instructions");
  assert.deepEqual(payload.sequence.automation,state.automation);
  assert.equal(typeof payload.operation_id,"string");
  const outline={automation:payload.sequence.automation,duration_range:{min:1,max:15},scenes:[{duration:5,instruction:"New"}],total_seconds:5,required_seconds:null};
  emit({type:"outline",operation_id:payload.operation_id,outline});
  done.resolve();
  await flush();
  assert.equal(workspace.controller.busy,false);
  assert.equal(root.querySelector("[data-outline-review]").hidden,false);
  assert.equal(root.querySelectorAll("[data-outline-scene]").length,1);
  assert.equal(plan.disabled,false);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("Plan storyboard streams phases and the global Generate button cancels an outline request",async()=>{
  const done=deferred();let payload,emit;const cancelled=[];
  const {window,root,workspace,click,flush,errors}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:id=>cancelled.push(id),
  });
  const directions=root.querySelector("[data-outline-directions]");
  directions.checked=true;directions.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.equal(workspace.state.automation.directions,true);
  const plan=root.querySelector('[data-seq-action="outline-plan"]'),status=root.querySelector("[data-outline-status]");
  click('[data-seq-action="outline-plan"]');
  assert.equal(workspace.controller.busy,true);
  assert.equal(status.textContent,"Preparing…");
  assert.equal(plan.disabled,true);
  assert.equal(root.querySelector("[data-seq-generate]").textContent,"Cancel");
  await flush();
  const send=(type,extra={})=>emit({type,operation_id:payload.operation_id,...extra});
  send("started");
  send("phase",{phase:"preparing"});assert.equal(status.textContent,"Preparing…");
  send("phase",{phase:"planning"});assert.equal(status.textContent,"Planning storyboard…");
  send("phase",{phase:"checking"});assert.equal(status.textContent,"Checking…");
  click("[data-seq-generate]");
  assert.deepEqual(cancelled,[payload.operation_id]);
  assert.equal(status.textContent,"Cancelling…");
  send("outline",{outline:{scenes:[{duration:5,instruction:"Late"}],automation:workspace.state.automation,duration_range:{min:1,max:15},total_seconds:5,required_seconds:null}});
  done.resolve();
  await flush();
  assert.equal(workspace.controller.busy,false);
  assert.equal(root.querySelector("[data-outline-review]").hidden,true);
  assert.equal(status.textContent,"");
  assert.equal(plan.disabled,false);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("storyboard review shows KEEP badges, clamps new durations, warns and Apply maps the sequence",async()=>{
  const done=deferred();let payload,emit;
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:async()=>{},
  });
  const state=workspace.state;
  addChunk(state);addChunk(state);
  const [a,b,c]=state.chunks;
  a.prompt="Accepted prompt";a.duration=6;a.instruction="Accepted direction";
  b.instruction="Move slowly";b.duration=5;
  c.locked=true;c.duration=4;c.directives=[{type:"start_anchor",target:b.id},{type:"camera"}];
  state.automation={structure:"range",count:4,min:2,max:8,durations:true,directions:true};
  workspace.refresh();
  const before=JSON.stringify(state);
  click('[data-seq-action="storyboard"]');
  click('[data-seq-action="outline-plan"]');
  await flush();
  const outline={automation:state.automation,duration_range:{min:1,max:15},scenes:[{keep_id:a.id},{duration:7,instruction:"AI direction"},{duration:5,instruction:"Second AI"},{keep_id:c.id}],total_seconds:22,required_seconds:null};
  emit({type:"outline",operation_id:payload.operation_id,outline});
  done.resolve();
  await flush();
  assert.equal(JSON.stringify(state),before);
  const review=root.querySelector("[data-outline-review]");
  assert.equal(review.hidden,false);
  const rows=[...review.querySelectorAll("[data-outline-scene]")];
  assert.equal(rows.length,4);
  assert.equal(rows[0].querySelector("[data-outline-keep]").textContent,"KEEP");
  assert.match(rows[0].textContent,/Accepted direction/);assert.match(rows[0].textContent,/6s/);
  assert.equal(rows[0].querySelector("[data-outline-duration]"),null);
  assert.equal(rows[1].querySelector("[data-outline-keep]"),null);
  const firstDuration=rows[1].querySelector("[data-outline-duration]");
  assert.equal(firstDuration.getAttribute("min"),"1");assert.equal(firstDuration.getAttribute("max"),"15");assert.equal(firstDuration.value,"7");
  assert.equal(rows[1].querySelector("[data-outline-instruction]").value,"AI direction");
  assert.equal(rows[2].querySelector("[data-outline-instruction]").value,"Second AI");
  assert.equal(rows[3].querySelector("[data-outline-keep]").textContent,"KEEP");
  assert.match(rows[3].textContent,/4s/);assert.match(rows[3].textContent,/No direction/);
  const warning=review.querySelector("[data-outline-warning]");
  assert.equal(warning.hidden,false);
  assert.match(warning.textContent,/drop 1 current chunk \(Chunk 2\)/);
  assert.match(warning.textContent,/start-anchor directive/);
  const total=review.querySelector("[data-outline-total]");
  assert.match(total.textContent,/22s total/);
  const setDuration=value=>{firstDuration.value=String(value);firstDuration.dispatchEvent(new window.Event("input",{bubbles:true}));};
  setDuration("99");
  assert.equal(firstDuration.value,"15");assert.match(total.textContent,/30s total/);
  setDuration("0");assert.equal(firstDuration.value,"1");assert.match(total.textContent,/16s total/);
  setDuration("7");assert.match(total.textContent,/22s total/);
  const firstDirection=rows[1].querySelector("[data-outline-instruction]");
  firstDirection.value="Operator text";firstDirection.dispatchEvent(new window.Event("input",{bubbles:true}));
  assert.equal(JSON.stringify(state),before);
  // Planning and review edits stay ephemeral until the explicit Apply.
  assert.equal(loadSequence(window.localStorage).chunks.length,1);
  state.planPreview=[{chunkId:c.id,progression:"plan",ending:"end"}];
  click('[data-seq-action="outline-apply"]');
  assert.equal(state.planPreview,null);
  assert.equal(loadSequence(window.localStorage).planPreview,null);
  assert.equal(review.hidden,true);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,0);
  assert.equal(state.chunks.length,4);
  assert.equal(state.chunks[0],a);assert.equal(a.prompt,"Accepted prompt");assert.equal(a.instruction,"Accepted direction");
  assert.equal(state.chunks[3],c);assert.equal(c.locked,true);
  assert.deepEqual(c.directives,[{type:"camera"}]);
  const manual=state.chunks[1],ai=state.chunks[2];
  assert.equal(manual.duration,7);assert.equal(manual.instruction,"Operator text");assert.equal(manual.instructionSource,"manual");assert.equal(manual.prompt,"");assert.equal(manual.locked,false);
  assert.equal(ai.duration,5);assert.equal(ai.instruction,"Second AI");assert.equal(ai.instructionSource,"outline");assert.equal(ai.prompt,"");
  assert.deepEqual(state.chunks.map(chunk=>chunk.id),[a.id,manual.id,ai.id,c.id]);
  assert.notEqual(manual.id,b.id);
  const persisted=loadSequence(window.localStorage);
  assert.deepEqual(persisted.chunks.map(chunk=>chunk.instructionSource),["manual","manual","outline","manual"]);
  assert.deepEqual(persisted.chunks.map(chunk=>chunk.locked),[false,false,false,true]);
  assert.equal(persisted.chunks[1].instruction,"Operator text");
  assert.equal(persisted.chunks[2].instruction,"Second AI");
  await flush();
  const notice=root.querySelector("[data-seq-notice]");
  assert.equal(notice.hidden,false);
  assert.match(notice.textContent,/Applied the storyboard: 4 scenes\./);
  assert.match(notice.textContent,/Dropped 1 unlocked chunk\./);
  assert.match(notice.textContent,/Cleared 1 start-anchor directive\./);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("storyboard review follows the active duration range changed after planning",async()=>{
  const done=deferred();let payload,emit;
  const {window,root,workspace,click,input,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:async()=>{},
  });
  const state=workspace.state;
  addChunk(state);
  const [a,b]=state.chunks;
  a.prompt="Accepted prompt";a.instruction="Accepted direction";
  a.duration=5;b.duration=5;
  state.durationRange={min:1,max:5};state.defaultDuration=4;
  state.automation={structure:"keep",count:4,min:2,max:8,durations:true,directions:true};
  workspace.refresh();
  click('[data-seq-action="storyboard"]');
  click('[data-seq-action="outline-plan"]');
  await flush();
  assert.deepEqual(payload.sequence.durationRange,{min:1,max:5});
  const outline={automation:state.automation,duration_range:{min:1,max:5},
    scenes:[{keep_id:a.id},{duration:5,instruction:"New scene"}],total_seconds:10,required_seconds:null};
  emit({type:"outline",operation_id:payload.operation_id,outline});
  done.resolve();
  await flush();
  const review=root.querySelector("[data-outline-review]");
  const durationInput=review.querySelector("[data-outline-duration]");
  assert.equal(durationInput.min,"1");assert.equal(durationInput.max,"5");assert.equal(durationInput.value,"5");
  input("[data-seq-range-max]","10");
  assert.deepEqual(state.durationRange,{min:1,max:10});
  assert.equal(durationInput.min,"1");assert.equal(durationInput.max,"10");
  input(durationInput,"7");
  assert.equal(durationInput.value,"7");
  input("[data-seq-range-min]","6");
  assert.deepEqual(state.durationRange,{min:6,max:10});
  assert.equal(durationInput.min,"6");assert.equal(durationInput.max,"10");assert.equal(durationInput.value,"7");
  assert.equal(a.duration,6);
  click('[data-seq-action="outline-apply"]');
  assert.equal(review.hidden,true);
  assert.equal(state.chunks.length,2);
  assert.equal(state.chunks[0],a);assert.equal(a.prompt,"Accepted prompt");assert.equal(a.duration,6);
  assert.equal(state.chunks[1].duration,7);
  assert.equal(state.chunks[1].instruction,"New scene");
  assert.equal(state.chunks[1].instructionSource,"outline");
  assert.equal(state.chunks[1].prompt,"");
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("storyboard Apply follows a Keep-slot duration changed after planning",async()=>{
  const done=deferred();let payload,emit;
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:async()=>{},
  });
  const state=workspace.state;
  addChunk(state);
  const [a,b]=state.chunks;
  a.prompt="Accepted prompt";a.duration=6;
  b.duration=5;
  state.automation={structure:"keep",count:4,min:2,max:8,durations:false,directions:true};
  workspace.refresh();
  click('[data-seq-action="storyboard"]');
  click('[data-seq-action="outline-plan"]');
  await flush();
  const outline={automation:state.automation,duration_range:{min:1,max:15},
    scenes:[{keep_id:a.id},{duration:5,instruction:"AI direction"}],total_seconds:11,required_seconds:null};
  emit({type:"outline",operation_id:payload.operation_id,outline});
  done.resolve();
  await flush();
  const review=root.querySelector("[data-outline-review]");
  const durationInput=review.querySelector("[data-outline-duration]");
  const total=review.querySelector("[data-outline-total]");
  assert.equal(durationInput.value,"5");
  assert.match(total.textContent,/11s total/);
  click(`[data-chunk="${b.id}"] [data-seq-action="increase"]`);
  assert.equal(b.duration,6);
  assert.equal(durationInput.value,"6");
  assert.match(total.textContent,/12s total/);
  click('[data-seq-action="outline-apply"]');
  assert.equal(review.hidden,true);
  assert.equal(state.chunks.length,2);
  assert.equal(state.chunks[0],a);
  assert.equal(a.prompt,"Accepted prompt");
  assert.equal(state.chunks[1].duration,6);
  assert.equal(state.chunks[1].instruction,"AI direction");
  assert.equal(state.chunks[1].instructionSource,"outline");
  assert.equal(state.chunks[1].prompt,"");
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("storyboard review total follows the current KEEP chunk durations",async()=>{
  const done=deferred();let payload,emit;
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:async()=>{},
  });
  const state=workspace.state;
  addChunk(state);
  const [a,b]=state.chunks;
  a.prompt="Accepted prompt";a.duration=6;
  b.instruction="Move slowly";b.duration=5;
  state.automation={structure:"keep",count:4,min:2,max:8,durations:true,directions:true};
  workspace.refresh();
  click('[data-seq-action="storyboard"]');
  click('[data-seq-action="outline-plan"]');
  await flush();
  const outline={automation:state.automation,duration_range:{min:1,max:15},
    scenes:[{keep_id:a.id},{duration:7,instruction:"AI direction"}],total_seconds:13,required_seconds:13};
  emit({type:"outline",operation_id:payload.operation_id,outline});
  done.resolve();
  await flush();
  const review=root.querySelector("[data-outline-review]");
  const total=review.querySelector("[data-outline-total]");
  assert.equal(review.hidden,false);
  assert.match(total.textContent,/13s total/);
  assert.match(total.textContent,/must cover 13s/);
  const changeDuration=(action,times=1)=>{for(let i=0;i<times;i++)click(`[data-chunk="${a.id}"] [data-seq-action="${action}"]`);};
  changeDuration("increase");
  assert.equal(a.duration,7);
  assert.match(total.textContent,/14s total/);
  changeDuration("decrease",2);
  assert.equal(a.duration,5);
  assert.match(total.textContent,/12s total/);
  click('[data-seq-action="outline-apply"]');
  assert.equal(review.hidden,false);
  assert.equal(state.chunks.length,2);
  assert.equal(state.chunks[1],b);
  assert.equal(errors.length,1);
  assert.match(errors[0],/13 seconds/);
  assert.match(errors[0],/Nothing was applied/);
  changeDuration("increase");
  assert.equal(a.duration,6);
  assert.match(total.textContent,/13s total/);
  click('[data-seq-action="outline-apply"]');
  assert.equal(review.hidden,true);
  assert.equal(state.chunks.length,2);
  assert.equal(state.chunks[0],a);
  assert.equal(a.prompt,"Accepted prompt");
  assert.equal(state.chunks[1].duration,7);
  assert.equal(state.chunks[1].instruction,"AI direction");
  assert.equal(state.chunks[1].instructionSource,"outline");
  assert.equal(state.chunks[1].prompt,"");
  await window.happyDOM.close();
});

test("storyboard failures and Discard preserve the prior review, state and persistence",async()=>{
  const queue=[];
  const wait=()=>{let resolve,reject;const promise=new Promise((res,rej)=>{resolve=res;reject=rej;});return {promise,resolve,reject};};
  const {window,root,workspace,click,input,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action!=="outline")return Promise.resolve();const done=wait();queue.push({payload:p,emit:cb,done});return done.promise;},
    cancel:async()=>{},
  });
  const state=workspace.state;
  addChunk(state);
  const [a]=state.chunks;
  a.duration=6;
  state.automation={structure:"range",count:4,min:1,max:8,durations:true,directions:true};
  workspace.refresh();
  input("[data-seq-prompt]","Fixed scene");
  const before=JSON.stringify(state),review=root.querySelector("[data-outline-review]");
  click('[data-seq-action="outline-plan"]');await flush();
  queue[0].done.reject(new Error("Model offline"));await flush();
  assert.equal(errors.at(-1),"Model offline");
  assert.equal(workspace.controller.busy,false);
  assert.equal(review.hidden,true);
  assert.equal(JSON.stringify(state),before);
  const plan=async(index,outline,action="outline-plan")=>{
    click(`[data-seq-action="${action}"]`);await flush();
    queue[index].emit({type:"outline",operation_id:queue[index].payload.operation_id,outline});
    queue[index].done.resolve();await flush();
  };
  const outline1={automation:state.automation,duration_range:{min:1,max:15},scenes:[{keep_id:a.id},{duration:6,instruction:"First new"}],total_seconds:12,required_seconds:null};
  await plan(1,outline1);
  assert.equal(review.hidden,false);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,2);
  assert.equal(review.querySelector("[data-outline-instruction]").value,"First new");
  assert.equal(JSON.stringify(state),before);
  click('[data-seq-action="outline-regenerate"]');await flush();
  assert.equal(workspace.controller.busy,true);
  queue[2].done.reject(new Error("Regenerate failed"));await flush();
  assert.equal(errors.at(-1),"Regenerate failed");
  assert.equal(review.hidden,false);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,2);
  assert.equal(review.querySelector("[data-outline-instruction]").value,"First new");
  assert.equal(JSON.stringify(state),before);
  const outline2={automation:state.automation,duration_range:{min:1,max:15},scenes:[{keep_id:a.id},{duration:4,instruction:"Second new"},{duration:3,instruction:"Third new"}],total_seconds:13,required_seconds:null};
  await plan(3,outline2,"outline-regenerate");
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,3);
  assert.equal(review.querySelector("[data-outline-instruction]").value,"Second new");
  assert.equal(JSON.stringify(state),before);
  click('[data-seq-action="outline-discard"]');
  assert.equal(review.hidden,true);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,0);
  assert.equal(JSON.stringify(state),before);
  await plan(4,outline2);
  assert.equal(review.hidden,false);
  state.chunks[0].prompt="";
  const stale=JSON.stringify(state);
  click('[data-seq-action="outline-apply"]');await flush();
  assert.match(errors.at(-1),/no longer fixed|Plan again/);
  assert.equal(review.hidden,false);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,3);
  assert.equal(JSON.stringify(state),stale);
  assert.equal(loadSequence(window.localStorage).chunks[0].prompt,"Fixed scene");
  assert.equal(root.querySelector("[data-seq-notice]").hidden,true);
  click('[data-seq-action="outline-discard"]');
  assert.equal(review.hidden,true);
  assert.equal(JSON.stringify(state),stale);
  await window.happyDOM.close();
});

test("KEEP lock toggles chunk.locked, persists, renders pressed state and feeds the KEEP count blocker",async()=>{
  const {window,root,workspace,click,input,errors}=await sequenceFixture(),state=workspace.state;
  addChunk(state);addChunk(state);workspace.refresh();
  const locks=[...root.querySelectorAll("[data-seq-lock]")];
  assert.equal(locks.length,3);
  for(const lock of locks) {
    assert.equal(lock.tagName,"BUTTON");
    assert.equal(lock.getAttribute("aria-pressed"),"false");
    assert.ok(lock.title);
  }
  locks[1].click();
  assert.equal(state.chunks[1].locked,true);
  assert.equal(locks[1].getAttribute("aria-pressed"),"true");
  assert.equal(loadSequence(window.localStorage).chunks[1].locked,true);
  input("[data-seq-prompt]","accepted prompt");
  assert.equal(state.chunks[0].locked,false);
  assert.equal(root.querySelectorAll("[data-seq-lock]")[0].getAttribute("aria-pressed"),"false");
  assert.equal(root.querySelectorAll("[data-seq-lock]")[1].getAttribute("aria-pressed"),"true");
  state.automation={structure:"exact",count:1,min:2,max:8,durations:false,directions:false};
  workspace.refresh();
  const blocker=root.querySelector("[data-outline-blocker]");
  assert.equal(root.querySelector("[data-outline-count]").hidden,false);
  assert.equal(blocker.hidden,false);
  assert.match(blocker.textContent,/2 kept scenes exceed the exact 1-scene storyboard/);
  assert.equal(root.querySelector('[data-seq-action="outline-plan"]').disabled,true);
  root.querySelectorAll("[data-seq-lock]")[1].click();
  assert.equal(state.chunks[1].locked,false);
  assert.equal(root.querySelectorAll("[data-seq-lock]")[1].getAttribute("aria-pressed"),"false");
  assert.equal(blocker.hidden,true);
  assert.equal(root.querySelector('[data-seq-action="outline-plan"]').disabled,false);
  assert.equal(loadSequence(window.localStorage).chunks[1].locked,false);
  click('[data-seq-action="add"]');
  assert.equal(state.chunks.at(-1).locked,false);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("Outline Instructions persist separately from Sequence Instructions and survive format switches",async()=>{
  const {window,root,workspace,click,input,errors}=await sequenceFixture(),state=workspace.state;
  const toggle=root.querySelector('[data-seq-action="outline-instructions"]');
  const panel=root.querySelector("[data-seq-outline-instructions-panel]");
  const field=root.querySelector("[data-seq-outline-instructions]");
  assert.equal(toggle.getAttribute("aria-expanded"),"false");
  assert.equal(panel.hidden,true);
  assert.equal(field.getAttribute("maxlength"),"32000");
  assert.equal(field.value,DEFAULT_OUTLINE_INSTRUCTIONS);
  click('[data-seq-action="outline-instructions"]');
  assert.equal(panel.hidden,false);assert.equal(toggle.getAttribute("aria-expanded"),"true");
  const sequenceInstructions=root.querySelector("[data-seq-instructions]"),before=state.instructions;
  input(field,"Plan three acts only");
  assert.equal(state.outlineInstructions,"Plan three acts only");
  assert.equal(state.instructions,before);
  assert.equal(loadSequence(window.localStorage).outlineInstructions,"Plan three acts only");
  assert.equal(sequenceInputs(state).outlineInstructions,"Plan three acts only");
  click('[data-seq-action="format-compact"]');
  assert.equal(state.outputFormat,"compact");
  assert.equal(state.outlineInstructions,"Plan three acts only");
  assert.equal(field.value,"Plan three acts only");
  assert.equal(sequenceInstructions.value,state.instructions);
  input(sequenceInstructions,"Custom writing instructions");
  assert.equal(state.outlineInstructions,"Plan three acts only");
  assert.equal(loadSequence(window.localStorage).outlineInstructions,"Plan three acts only");
  click('[data-seq-action="outline-reset"]');
  assert.equal(field.value,DEFAULT_OUTLINE_INSTRUCTIONS);
  assert.equal(state.outlineInstructions,DEFAULT_OUTLINE_INSTRUCTIONS);
  assert.equal(state.instructions,"Custom writing instructions");
  assert.equal(loadSequence(window.localStorage).outlineInstructions,DEFAULT_OUTLINE_INSTRUCTIONS);
  click('[data-seq-action="outline-instructions"]');
  assert.equal(panel.hidden,true);assert.equal(toggle.getAttribute("aria-expanded"),"false");
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("manual direction edits set manual provenance and new chunks start manual and empty",async()=>{
  const {window,root,workspace,click,input,errors}=await sequenceFixture(),state=workspace.state;
  assert.equal(state.chunks[0].instructionSource,"manual");
  addChunk(state);
  const second=state.chunks[1];
  second.instruction="AI direction";second.instructionSource="outline";
  workspace.refresh();
  const field=root.querySelectorAll("[data-seq-instruction]")[1];
  assert.equal(field.value,"AI direction");
  input(field,"Operator direction");
  assert.equal(second.instruction,"Operator direction");
  assert.equal(second.instructionSource,"manual");
  assert.equal(loadSequence(window.localStorage).chunks[1].instructionSource,"manual");
  assert.equal(sequenceInputs(state).chunks[1].instructionSource,"manual");
  click('[data-seq-action="add"]');
  assert.equal(state.chunks[2].instruction,"");
  assert.equal(state.chunks[2].instructionSource,"manual");
  assert.equal(state.chunks[2].locked,false);
  assert.equal(loadSequence(window.localStorage).chunks[2].instructionSource,"manual");
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("ephemeral outline review clears on draft load and when Sequence is deactivated",async()=>{
  const queue=[];
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action!=="outline")return Promise.resolve();const done=deferred();queue.push({payload:p,emit:cb,done});return done.promise;},
    cancel:async()=>{},
  });
  const state=workspace.state;
  state.chunks[0].locked=true;
  state.automation={structure:"keep",count:4,min:2,max:8,durations:true,directions:true};
  workspace.refresh();
  const outline={automation:state.automation,duration_range:{min:1,max:15},scenes:[{keep_id:state.chunks[0].id}],total_seconds:10,required_seconds:null};
  const plan=async()=>{
    click('[data-seq-action="outline-plan"]');await flush();
    const item=queue[queue.length-1];
    item.emit({type:"outline",operation_id:item.payload.operation_id,outline});
    item.done.resolve();await flush();
  };
  const review=root.querySelector("[data-outline-review]");
  await plan();
  assert.equal(review.hidden,false);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,1);
  click('[data-seq-action="single"]');
  assert.equal(workspace.active,false);
  assert.equal(review.hidden,true);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,0);
  click('[data-seq-action="sequence"]');
  assert.equal(workspace.active,true);
  assert.equal(review.hidden,true);
  await plan();
  assert.equal(review.hidden,false);
  workspace.loadDraft(newSequence());
  assert.equal(review.hidden,true);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,0);
  assert.equal(root.querySelector("[data-outline-status]").textContent,"");
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("scene frame anchors assign ready images, reject invalid media and respect global boundaries", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture(), s=workspace.state;
  addChunk(s); addChunk(s); workspace.refresh();
  const [a,b,c]=s.chunks;
  assert.equal(root.querySelectorAll('[data-seq-directive="frame_anchor"]').length,0);
  assert.ok(root.querySelectorAll("[data-seq-directive]").length>0);
  assert.ok([...root.querySelectorAll("[data-seq-directive]")].every(box=>box.dataset.seqDirective!=="frame_anchor"));
  const middle=root.querySelector(`[data-chunk="${b.id}"]`);
  middle.querySelector('[data-key="scene-first"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="a"]');
  middle.querySelector('[data-key="scene-last"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="b"]');
  assert.deepEqual(b.directives,[{type:"frame_anchor",role:"first",asset:"a"},{type:"frame_anchor",role:"last",asset:"b"}]);
  assert.equal(loadSequence(window.localStorage).chunks[1].directives.length,2);
  assert.match(middle.querySelector(".h3ps-sequence-conditioning").textContent,/Scene first frame · <Picture 1>/);
  assert.match(middle.querySelector(".h3ps-sequence-conditioning").textContent,/Scene last frame · <Picture 2>/);
  middle.querySelector('[data-key="scene-first"] [data-seq-action="remove-media"]').click();
  assert.deepEqual(b.directives,[{type:"frame_anchor",role:"last",asset:"b"}]);
  const before=structuredClone(b.directives);
  middle.querySelector('[data-key="scene-first"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="v"]');
  assert.match(errors.at(-1),/Choose a ready image/);
  middle.querySelector('[data-key="scene-first"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="n"]');
  assert.match(errors.at(-1),/Choose a ready image/);
  const drop=new window.Event("drop",{bubbles:true}); drop.dataTransfer={getData:()=>"missing"};
  middle.querySelector('[data-key="scene-first"]').dispatchEvent(drop);
  assert.match(errors.at(-1),/Choose a ready image/);
  assert.deepEqual(b.directives,before);
  const first=root.querySelector(`[data-chunk="${a.id}"]`);
  first.querySelector('[data-key="scene-first"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="a"]');
  assert.deepEqual(a.directives,[{type:"frame_anchor",role:"first",asset:"a"}]);
  click('[data-seq-global-media] [data-key="first"] [data-seq-action="select-media"]');
  click('[data-asset-id="b"]');
  assert.equal(s.first,"b");
  assert.deepEqual(a.directives,[]);
  const notice=root.querySelector("[data-seq-notice]");
  assert.equal(notice.hidden,false);
  assert.match(notice.textContent,/global First frame/);
  assert.match(notice.textContent,/cleared 1 scene frame anchor/);
  assert.equal(loadSequence(window.localStorage).chunks[0].directives.length,0);
  const firstAgain=root.querySelector(`[data-chunk="${a.id}"] [data-key="scene-first"] [data-seq-action="select-media"]`);
  assert.equal(firstAgain.disabled,true);
  assert.match(firstAgain.title,/global First frame takes precedence/i);
  assert.equal(root.querySelector(`[data-chunk="${b.id}"] [data-key="scene-first"] [data-seq-action="select-media"]`).disabled,false);
  const last=root.querySelector(`[data-chunk="${c.id}"]`);
  last.querySelector('[data-key="scene-last"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="a"]');
  assert.deepEqual(c.directives,[{type:"frame_anchor",role:"last",asset:"a"}]);
  click('[data-seq-global-media] [data-key="last"] [data-seq-action="select-media"]');
  click('[data-asset-id="b"]');
  assert.equal(s.last,"b");
  assert.deepEqual(c.directives,[]);
  assert.match(root.querySelector("[data-seq-notice]").textContent,/global Last frame/);
  assert.match(root.querySelector("[data-seq-notice]").textContent,/cleared 1 scene frame anchor/);
  const cSelect=root.querySelector(`[data-chunk="${c.id}"] [data-key="scene-last"] [data-seq-action="select-media"]`);
  assert.equal(cSelect.disabled,true);
  assert.match(cSelect.title,/global Last frame takes precedence/i);
  assert.match(root.querySelector('[data-media-role="first"]').textContent,/First frame/);
  assert.match(root.querySelector('[data-media-role="last"]').textContent,/Last frame/);
  assert.deepEqual(errors.filter(message=>!/Choose a ready image/.test(message)),[]);
  await window.happyDOM.close();
});

test("scene frame anchors preserve an existing start anchor", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture(), s=workspace.state;
  addChunk(s); workspace.refresh();
  const [a,b]=s.chunks;
  b.directives=[{type:"start_anchor",target:a.id}];
  workspace.refresh();
  const middle=root.querySelector(`[data-chunk="${b.id}"]`);
  middle.querySelector('[data-key="scene-first"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="a"]');
  assert.deepEqual(b.directives,[
    {type:"start_anchor",target:a.id},
    {type:"frame_anchor",role:"first",asset:"a"},
  ]);
  assert.equal(middle.querySelector('[data-seq-directive="start_anchor"]').checked,true);
  middle.querySelector('[data-key="scene-last"] [data-seq-action="select-media"]').click();
  click('[data-asset-id="b"]');
  assert.deepEqual(b.directives,[
    {type:"start_anchor",target:a.id},
    {type:"frame_anchor",role:"first",asset:"a"},
    {type:"frame_anchor",role:"last",asset:"b"},
  ]);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("clearing prompts resets history provenance stacks before a later reload", async () => {
  const {window,root,workspace,input}=await sequenceFixture(), s=workspace.state, c=s.chunks[0];
  c.prompt="old prompt"; c.promptSource="ai";
  c.undo=["older prompt"]; c.undoSource=["ai"];
  c.redo=["redo prompt"]; c.redoSource=["manual"];
  workspace.refresh();
  const clear=window.document.createElement("button");
  clear.dataset.clearPrompts=""; root.append(clear); clear.click();
  assert.equal(c.prompt,""); assert.equal(c.promptSource,"manual"); assert.equal(c.promptLocked,false);
  assert.deepEqual([c.undo,c.undoSource,c.redo,c.redoSource],[[],[],[],[]]);
  input(root.querySelector(`[data-chunk="${c.id}"] [data-seq-prompt]`),"manual after clear");
  replacePrompt(c,"AI after clear");
  const reloaded=loadSequence({getItem:()=>JSON.stringify(s)}).chunks[0];
  assert.deepEqual(reloaded.undo,["manual after clear"]);
  assert.deepEqual(reloaded.undoSource,["manual"]);
  revisePrompt(reloaded,"undo");
  assert.equal(reloaded.prompt,"manual after clear");
  assert.equal(reloaded.promptSource,"manual");
  assert.equal(reloaded.promptLocked,true);
  await window.happyDOM.close();
});

test("plan controller events map snake-case steps, filter malformed entries and leave prompts alone", async () => {
  const state=newSequence(); addChunk(state); state.chunks.forEach((c,i)=>{c.prompt=`keep ${i}`;});
  const pending=deferred(); let payload,emit; const changes=[], errors=[];
  const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,cancel:async()=>{},
    changed:()=>changes.push(JSON.stringify(state.planPreview)),
    run:(p,cb)=>{payload=p;emit=cb;return pending.promise;},error:e=>errors.push(e)});
  const operation=controller.start("all"); await Promise.resolve();
  emit({type:"plan",operation_id:payload.operation_id,steps:[{chunk_id:state.chunks[0].id,chunk_index:0,progression:"Walks",ending:"Stops"},{chunk_id:state.chunks[1].id,chunk_index:1,progression:"Turns",ending:"Smiles"}]});
  assert.deepEqual(state.planPreview,[{chunkId:state.chunks[0].id,progression:"Walks",ending:"Stops"},{chunkId:state.chunks[1].id,progression:"Turns",ending:"Smiles"}]);
  assert.ok(changes.length>=1);
  assert.equal(state.chunks[0].prompt,"keep 0"); assert.equal(state.chunks[1].prompt,"keep 1");
  emit({type:"plan",operation_id:payload.operation_id,steps:[{chunk_id:state.chunks[1].id,progression:"Only",ending:"One"},"junk",{chunk_id:"missing",progression:"x",ending:"y"},{chunk_id:state.chunks[0].id,progression:"",ending:"z"}]});
  assert.deepEqual(state.planPreview,[{chunkId:state.chunks[1].id,progression:"Only",ending:"One"}]);
  assert.equal(state.chunks[0].prompt,"keep 0");
  emit({type:"chunk",operation_id:payload.operation_id,chunk_id:state.chunks[0].id,prompt:"new 0"});
  emit({type:"chunk",operation_id:payload.operation_id,chunk_id:state.chunks[1].id,prompt:"new 1"});
  pending.resolve(); await operation;
  assert.equal(state.chunks[0].prompt,"new 0"); assert.equal(controller.busy,false);
  assert.deepEqual(state.planPreview,[{chunkId:state.chunks[1].id,progression:"Only",ending:"One"}]);
  assert.deepEqual(errors,[]);
});

test("empty-prompt completion records AI provenance and remains unlocked", async () => {
  const state=newSequence(); const chunk=state.chunks[0];
  chunk.prompt=""; chunk.promptSource="manual"; chunk.promptLocked=false;
  const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,cancel:async()=>{},
    run:async(payload,emit)=>{emit({type:"chunk",operation_id:payload.operation_id,chunk_id:chunk.id,prompt:"AI done"});}});
  await controller.start("generate",chunk.id);
  assert.equal(chunk.prompt,"AI done");
  assert.equal(chunk.promptSource,"ai");
  assert.equal(chunk.promptLocked,false);
});

test("workspace shows a read-only plan preview, reflects scene order and clears when generation starts", async () => {
  const {window,root,workspace,click,flush}=await sequenceFixture();
  const s=workspace.state; addChunk(s);
  const [a,b]=s.chunks;
  workspace.refresh();
  assert.equal(root.querySelector("[data-seq-plan]").hidden,true);
  s.planPreview=[{chunkId:a.id,progression:"Walks in",ending:"Sits down"},{chunkId:b.id,progression:"Turns",ending:"Leaves"}];
  workspace.refresh();
  const panel=root.querySelector("[data-seq-plan]");
  assert.equal(panel.hidden,false);
  assert.equal(panel.getAttribute("aria-label"),"Read-only plan preview");
  assert.equal(panel.querySelectorAll("input,textarea,select,[contenteditable]").length,0);
  assert.match(panel.textContent,/Read-only/);
  assert.match(panel.textContent,/ephemeral/i);
  const items=[...panel.querySelectorAll("[data-plan-chunk]")];
  assert.equal(items.length,2);
  assert.match(items[0].textContent,/Scene 1 · 0–10s/);
  assert.match(items[0].textContent,/Progression: Walks in/);
  assert.match(items[0].textContent,/Ending: Sits down/);
  assert.match(items[1].textContent,/Scene 2 · 10–20s/);
  s.chunks[0].prompt="written"; s.chunks[1].prompt="also written"; workspace.refresh();
  const panelAfter=root.querySelector("[data-seq-plan]");
  assert.equal(panelAfter.hidden,false);
  assert.equal(panelAfter.querySelectorAll("li").length,2);
  root.querySelector(`[data-chunk="${b.id}"] [data-seq-action="move-up"]`).click();
  assert.deepEqual(s.chunks.map(chunk=>chunk.id),[b.id,a.id]);
  const moved=[...root.querySelector("[data-seq-plan]").querySelectorAll("[data-plan-chunk]")];
  assert.equal(moved[0].dataset.planChunk,b.id);
  assert.match(moved[0].textContent,/Scene 1 · 0–10s/);
  assert.match(moved[1].textContent,/Scene 2 · 10–20s/);
  click('[data-seq-generate]'); await flush();
  assert.equal(s.planPreview,null);
  assert.equal(root.querySelector("[data-seq-plan]").hidden,true);
  assert.equal(root.querySelector("[data-seq-plan]").querySelectorAll("li").length,0);
  assert.equal(loadSequence(window.localStorage).planPreview,null);
  await window.happyDOM.close();
});

test("opening saved work keeps its plan preview live while automatic persistence drops it", async () => {
  const {window,root,workspace}=await sequenceFixture();
  const saved=structuredClone(workspace.state);
  saved.planPreview=[{chunkId:saved.chunks[0].id,progression:"Saved progression",ending:"Saved ending"}];
  workspace.loadDraft(saved);
  assert.deepEqual(workspace.state.planPreview,saved.planPreview);
  assert.equal(root.querySelector("[data-seq-plan]").hidden,false);
  assert.match(root.querySelector("[data-seq-plan]").textContent,/Saved progression/);
  assert.equal(loadSequence(window.localStorage).planPreview,null);
  await window.happyDOM.close();
});

test("provenance badges and field locks follow manual edits, AI sources, blank fields and busy state", async () => {
  const pending=deferred(); let payload,send;
  const {window,root,workspace,click,input,errors,flush}=await sequenceFixture({run:(p,emit)=>{payload=p;send=emit;return pending.promise;},cancel:async()=>{}});
  const s=workspace.state; addChunk(s); const [a,b]=s.chunks;
  s.chunks[0].instruction="outline direction"; s.chunks[0].instructionSource="outline";
  s.chunks[0].prompt="ai prompt"; s.chunks[0].promptSource="ai";
  workspace.refresh();
  const first=root.querySelector(`[data-chunk="${a.id}"]`);
  assert.equal(first.querySelector('[data-seq-source="instruction"]').textContent,"AI");
  assert.equal(first.querySelector('[data-seq-source="prompt"]').textContent,"AI");
  assert.equal(root.querySelector(`[data-chunk="${b.id}"] [data-seq-source="instruction"]`).textContent,"Manual");
  let lock=first.querySelector('[data-seq-field-lock="prompt"]');
  assert.equal(lock.getAttribute("aria-pressed"),"false");
  assert.match(lock.title,/AI/); assert.match(lock.title,/overwrite/); assert.match(lock.title,/lock/i);
  assert.ok(lock.getAttribute("aria-label"));
  lock.click();
  assert.equal(s.chunks[0].promptLocked,true);
  assert.equal(lock.getAttribute("aria-pressed"),"true");
  assert.equal(loadSequence(window.localStorage).chunks[0].promptLocked,true);
  lock.click(); assert.equal(s.chunks[0].promptLocked,false);
  const dirLock=first.querySelector('[data-seq-field-lock="instruction"]');
  dirLock.click(); assert.equal(s.chunks[0].instructionLocked,true);
  dirLock.click(); assert.equal(s.chunks[0].instructionLocked,false);
  const second=root.querySelector(`[data-chunk="${b.id}"]`);
  assert.equal(second.querySelector('[data-seq-field-lock="prompt"]').disabled,true);
  assert.equal(second.querySelector('[data-seq-field-lock="instruction"]').disabled,true);
  const dirField=first.querySelector("[data-seq-instruction]");
  input(dirField,"Manual direction");
  assert.equal(s.chunks[0].instructionSource,"manual");
  assert.equal(s.chunks[0].instructionLocked,true);
  assert.equal(first.querySelector('[data-seq-source="instruction"]').textContent,"Manual");
  assert.equal(first.querySelector('[data-seq-field-lock="instruction"]').getAttribute("aria-pressed"),"true");
  input(dirField,"");
  assert.equal(s.chunks[0].instructionLocked,false);
  assert.equal(first.querySelector('[data-seq-field-lock="instruction"]').disabled,true);
  const promptField=first.querySelector("[data-seq-prompt]");
  input(promptField,"Manual prompt");
  assert.equal(s.chunks[0].promptSource,"manual");
  assert.equal(s.chunks[0].promptLocked,true);
  assert.equal(first.querySelector('[data-seq-source="prompt"]').textContent,"Manual");
  input(promptField,"");
  assert.equal(s.chunks[0].promptLocked,false);
  assert.equal(first.querySelector('[data-seq-field-lock="prompt"]').disabled,true);
  input(promptField,"Busy prompt");
  root.querySelector(`[data-chunk="${a.id}"] [data-seq-field-lock="prompt"]`).click();
  assert.equal(s.chunks[0].promptLocked,false);
  const operation=workspace.controller.start("all"); await flush();
  assert.equal(workspace.controller.busy,true);
  const busyChunk=root.querySelector(`[data-chunk="${a.id}"]`);
  assert.equal(busyChunk.querySelector('[data-seq-field-lock="prompt"]').disabled,true);
  assert.equal(busyChunk.querySelector('[data-seq-action="generate"]').disabled,true);
  const before=structuredClone(s.chunks[0]);
  busyChunk.querySelector('[data-seq-field-lock="prompt"]').click();
  assert.deepEqual(s.chunks[0],before);
  send({type:"chunk",operation_id:payload.operation_id,chunk_id:a.id,prompt:"AI busy"});
  send({type:"chunk",operation_id:payload.operation_id,chunk_id:b.id,prompt:"AI second"});
  pending.resolve(); await operation;
  assert.equal(s.chunks[0].prompt,"AI busy");
  assert.equal(s.chunks[0].promptSource,"ai");
  assert.equal(s.chunks[0].promptLocked,false);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("locked prompts block per-chunk Generate and Refine and controller skips them with warnings", async () => {
  const {window,root,workspace,click}=await sequenceFixture();
  const s=workspace.state; addChunk(s); const [a,b]=s.chunks;
  s.chunks[0].prompt="locked prompt"; s.chunks[0].promptSource="manual"; s.chunks[0].promptLocked=true;
  s.chunks[1].prompt="free prompt"; s.chunks[1].promptSource="ai"; s.chunks[1].promptLocked=false;
  workspace.refresh();
  const locked=root.querySelector(`[data-chunk="${a.id}"]`), free=root.querySelector(`[data-chunk="${b.id}"]`);
  assert.equal(locked.querySelector('[data-seq-action="generate"]').disabled,true);
  assert.equal(locked.querySelector('[data-seq-action="refine-open"]').disabled,true);
  assert.equal(locked.querySelector('[data-seq-action="refine"]').disabled,true);
  assert.match(locked.querySelector('[data-seq-action="generate"]').title,/locked/i);
  assert.match(locked.querySelector('[data-seq-action="refine-open"]').title,/locked/i);
  assert.match(locked.querySelector('[data-seq-action="refine"]').title,/locked/i);
  assert.equal(free.querySelector('[data-seq-action="generate"]').disabled,false);
  assert.equal(free.querySelector('[data-seq-action="refine-open"]').disabled,false);
  assert.equal(locked.querySelector("[data-seq-lock]").disabled,false);
  locked.querySelector('[data-seq-action="generate"]').click();
  assert.equal(workspace.controller.busy,false);
  locked.querySelector('[data-seq-field-lock="prompt"]').click();
  assert.equal(s.chunks[0].promptLocked,false);
  assert.equal(root.querySelector(`[data-chunk="${a.id}"] [data-seq-action="generate"]`).disabled,false);
  assert.equal(root.querySelector(`[data-chunk="${a.id}"] [data-seq-action="refine-open"]`).disabled,false);
  await window.happyDOM.close();
  const state=newSequence(); addChunk(state);
  const [x,y]=state.chunks;
  x.prompt="fixed prompt"; x.promptSource="manual"; x.promptLocked=true;
  y.prompt=""; y.promptLocked=false;
  const requests=[], errors=[];
  const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,cancel:async()=>{},error:e=>errors.push(e),
    run:async(p,cb)=>{requests.push(p);for(const c of p.sequence.chunks)cb({type:"chunk",operation_id:p.operation_id,chunk_id:c.id,prompt:"AI "+c.id});}});
  await controller.start("generate",x.id);
  await controller.start("refine",x.id,"change");
  assert.equal(requests.length,0);
  assert.equal(errors.length,2);
  assert.ok(errors.every(e=>e.severity==="warning"));
  assert.match(errors[0].message,/locked prompt/i); assert.match(errors[0].message,/unlock/i);
  await controller.start("all");
  assert.equal(requests.length,1);
  assert.equal(requests[0].action,"all"); assert.equal(requests[0].chunk_id,null);
  assert.equal(errors.length,3);
  assert.equal(errors[2].severity,"warning");
  assert.match(errors[2].message,/1 locked prompt was skipped/);
  assert.match(errors[2].message,/Unlock it to regenerate/);
  assert.equal(x.prompt,"fixed prompt"); assert.equal(x.promptLocked,true);
  assert.equal(y.prompt,"AI "+y.id);
  const state2=newSequence(); const only=state2.chunks[0];
  only.prompt="locked prompt"; only.promptLocked=true; only.attention="needs review";
  const runs=[], warnings=[];
  const quiet=createSequenceController({state:state2,snapshot:()=>({}),prepare:async()=>true,cancel:async()=>{},error:e=>warnings.push(e),run:async()=>{runs.push(1);}});
  await quiet.start("missing");
  assert.equal(runs.length,0);
  assert.equal(warnings.length,1);
  assert.equal(warnings[0].severity,"warning");
  assert.match(warnings[0].message,/1 locked prompt was skipped/);
  await quiet.start("all");
  assert.equal(runs.length,0);
  assert.equal(warnings.length,2);
  assert.match(warnings[1].message,/1 locked prompt was skipped/);
});

test("locked retained prompts with missing media tags stop all and missing runs", async () => {
  for (const action of ["all","missing"]) {
    const state=newSequence(); addChunk(state);
    const [free,locked]=state.chunks;
    free.prompt=""; free.promptSource="manual"; free.promptLocked=false;
    locked.prompt="<Missing Picture 2> stays"; locked.promptSource="manual"; locked.promptLocked=true;
    if (action==="missing") locked.attention="needs review";
    const errors=[], requests=[];
    const controller=createSequenceController({state,snapshot:()=>({}),prepare:async()=>true,cancel:async()=>{},error:e=>errors.push(e),
      run:async p=>{requests.push(p);}});
    await controller.start(action);
    assert.equal(requests.length,0,action);
    assert.match(errors.at(-1).message,/Chunk 2 has missing media tags/,action);
    assert.equal(errors.at(-1).severity,undefined);
    assert.equal(locked.prompt,"<Missing Picture 2> stays");
  }
});

test("scene reorder controls move scenes, preserve content and report cleared anchors", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture();
  const s=workspace.state; addChunk(s); addChunk(s);
  const [a,b,c]=s.chunks;
  a.prompt="Prompt A"; c.prompt="Prompt C"; c.instruction="Direction C"; c.additions=["v"]; c.exclusions=["a"]; c.directives=[{type:"camera"}];
  b.directives=[{type:"start_anchor",target:a.id},{type:"frame_anchor",role:"first",asset:"a"}];
  s.first="a";
  workspace.refresh();
  const order=()=>[...root.querySelectorAll("[data-chunk]")].map(el=>el.dataset.chunk);
  assert.deepEqual(order(),[a.id,b.id,c.id]);
  assert.equal(root.querySelector(`[data-chunk="${a.id}"] [data-seq-action="move-up"]`).disabled,true);
  assert.equal(root.querySelector(`[data-chunk="${c.id}"] [data-seq-action="move-down"]`).disabled,true);
  root.querySelector(`[data-chunk="${b.id}"] [data-seq-action="move-up"]`).click();
  assert.deepEqual(s.chunks.map(chunk=>chunk.id),[b.id,a.id,c.id]);
  assert.deepEqual(b.directives,[]);
  assert.deepEqual(order(),[b.id,a.id,c.id]);
  assert.equal(a.prompt,"Prompt A"); assert.equal(c.prompt,"Prompt C"); assert.equal(c.instruction,"Direction C"); assert.deepEqual(c.additions,["v"]); assert.deepEqual(c.exclusions,["a"]); assert.deepEqual(c.directives,[{type:"camera"}]);
  const notice=root.querySelector("[data-seq-notice]");
  assert.equal(notice.hidden,false);
  assert.match(notice.textContent,/start-anchor/);
  assert.match(notice.textContent,/scene frame anchor/);
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(chunk=>chunk.id),[b.id,a.id,c.id]);
  root.querySelector(`[data-chunk="${b.id}"] [data-seq-action="move-down"]`).click();
  assert.deepEqual(s.chunks.map(chunk=>chunk.id),[a.id,b.id,c.id]);
  assert.deepEqual(order(),[a.id,b.id,c.id]);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("duplicate scene inserts a full copy after its source and respects the scene limit", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture();
  const s=workspace.state; addChunk(s);
  const [a,b]=s.chunks;
  a.instruction="Direction A"; a.instructionSource="outline"; a.instructionLocked=true;
  a.prompt="Prompt A"; a.promptSource="ai"; a.promptLocked=true; a.locked=true;
  a.additions=["v"]; a.exclusions=["a"];
  a.directives=[{type:"frame_anchor",role:"first",asset:"a"},{type:"camera"}];
  a.undo=["old"]; a.undoSource=["manual"]; a.redo=["new"]; a.redoSource=["ai"]; a.attention="fix";
  workspace.refresh();
  root.querySelector(`[data-chunk="${a.id}"] [data-seq-action="duplicate"]`).click();
  assert.equal(s.chunks.length,3);
  const copy=s.chunks[1];
  assert.notEqual(copy.id,a.id); assert.equal(s.chunks[0],a); assert.equal(s.chunks[2],b);
  assert.equal(copy.instruction,"Direction A"); assert.equal(copy.instructionSource,"outline"); assert.equal(copy.instructionLocked,true);
  assert.equal(copy.prompt,"Prompt A"); assert.equal(copy.promptSource,"ai"); assert.equal(copy.promptLocked,true); assert.equal(copy.locked,true);
  assert.deepEqual(copy.additions,["v"]); assert.deepEqual(copy.exclusions,["a"]); assert.deepEqual(copy.directives,[{type:"frame_anchor",role:"first",asset:"a"},{type:"camera"}]);
  assert.deepEqual(copy.undo,[]); assert.deepEqual(copy.redo,[]); assert.equal(copy.attention,"fix");
  assert.equal(root.querySelector(`[data-chunk="${copy.id}"] [data-seq-attention]`).hidden,false);
  assert.match(root.querySelector(`[data-chunk="${copy.id}"] [data-seq-help]`).textContent,/fix/);
  assert.deepEqual([...root.querySelectorAll("[data-chunk]")].map(el=>el.dataset.chunk),s.chunks.map(c=>c.id));
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(c=>c.id),s.chunks.map(c=>c.id));
  s.maxChunks=3; workspace.refresh();
  const addButton=root.querySelector('[data-seq-action="add"]');
  const duplicateButton=root.querySelector(`[data-chunk="${a.id}"] [data-seq-action="duplicate"]`);
  assert.equal(addButton.disabled,true); assert.equal(duplicateButton.disabled,true);
  assert.match(addButton.title,/Scene limit of 3 reached/);
  assert.match(duplicateButton.title,/Scene limit of 3 reached/);
  click('[data-seq-action="add"]');
  assert.equal(s.chunks.length,3);
  duplicateButton.disabled=false; duplicateButton.click();
  assert.match(errors.at(-1),/Scene limit of 3 reached/);
  assert.equal(s.chunks.length,3);
  addButton.disabled=false; addButton.click();
  assert.match(errors.at(-1),/Scene limit of 3 reached/);
  assert.equal(s.chunks.length,3);
  s.maxChunks=4; workspace.refresh();
  assert.equal(root.querySelector('[data-seq-action="add"]').disabled,false);
  assert.equal(root.querySelector(`[data-chunk="${a.id}"] [data-seq-action="duplicate"]`).disabled,false);
  assert.equal(errors.length,2);
  await window.happyDOM.close();
});

test("duplicating a prompt that needs attention keeps it queued for missing retries", async () => {
  const {window,root,workspace,click,flush,requests}=await sequenceFixture({run:async(p,emit)=>{
    requests.push(p);
    for(const c of p.sequence.chunks.filter(c=>p.action==="all"||(p.action==="missing"&&(!c.prompt.trim()||c.attention))||c.id===p.chunk_id))
      emit({type:"chunk",operation_id:p.operation_id,chunk_id:c.id,prompt:"AI "+c.id});
  }});
  const s=workspace.state; addChunk(s);
  const [a,b]=s.chunks;
  a.prompt="needs a retry"; a.promptSource="ai"; a.attention="fix"; b.prompt="";
  workspace.refresh();
  click(`[data-chunk="${a.id}"] [data-seq-action="duplicate"]`);
  const copy=s.chunks[1];
  assert.equal(copy.attention,"fix");
  click('[data-seq-generate]'); await flush();
  assert.equal(requests.at(-1).action,"missing");
  assert.equal(a.prompt,"AI "+a.id);
  assert.equal(copy.prompt,"AI "+copy.id);
  assert.equal("attention" in copy,false);
  assert.equal(root.querySelector(`[data-chunk="${copy.id}"] [data-seq-attention]`).hidden,true);
  await window.happyDOM.close();
});

test("bulk duration controls set, clamp and scale scenes with clear errors", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture();
  const s=workspace.state; addChunk(s); addChunk(s);
  assert.equal(root.querySelector("[data-seq-set-all]").getAttribute("aria-label"),"Seconds for every scene");
  assert.equal(root.querySelector("[data-seq-scale-total]").getAttribute("aria-label"),"Total seconds for all scenes");
  const setValue=(selector,value)=>{root.querySelector(selector).value=String(value);};
  setValue("[data-seq-set-all]",9);
  click('[data-seq-action="set-all-durations"]');
  assert.deepEqual(s.chunks.map(chunk=>chunk.duration),[9,9,9]);
  assert.equal(root.querySelector("[data-seq-set-all]").value,"9");
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(chunk=>chunk.duration),[9,9,9]);
  setValue("[data-seq-set-all]",20);
  click('[data-seq-action="set-all-durations"]');
  assert.deepEqual(s.chunks.map(chunk=>chunk.duration),[15,15,15]);
  assert.equal(root.querySelector("[data-seq-set-all]").value,"15");
  setValue("[data-seq-set-all]","abc");
  click('[data-seq-action="set-all-durations"]');
  assert.match(errors.at(-1),/whole number/);
  assert.deepEqual(s.chunks.map(chunk=>chunk.duration),[15,15,15]);
  s.durationRange={min:2,max:9};
  s.chunks[0].duration=1; s.chunks[1].duration=20; s.chunks[2].duration=5;
  workspace.refresh();
  assert.equal(root.querySelector("[data-seq-set-all]").min,"2"); assert.equal(root.querySelector("[data-seq-set-all]").max,"9");
  click('[data-seq-action="clamp-durations"]');
  assert.deepEqual(s.chunks.map(chunk=>chunk.duration),[2,9,5]);
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(chunk=>chunk.duration),[2,9,5]);
  s.chunks.forEach(chunk=>{chunk.duration=5;});
  workspace.refresh();
  assert.equal(root.querySelector("[data-seq-scale-total]").min,"6");
  assert.equal(root.querySelector("[data-seq-scale-total]").max,"27");
  setValue("[data-seq-scale-total]",10);
  click('[data-seq-action="scale-durations"]');
  assert.deepEqual(s.chunks.map(chunk=>chunk.duration),[4,3,3]);
  assert.deepEqual(loadSequence(window.localStorage).chunks.map(chunk=>chunk.duration),[4,3,3]);
  setValue("[data-seq-scale-total]",5);
  click('[data-seq-action="scale-durations"]');
  assert.match(errors.at(-1),/Total duration must be between 6 and 27 seconds for 3 scenes/);
  assert.deepEqual(s.chunks.map(chunk=>chunk.duration),[4,3,3]);
  setValue("[data-seq-scale-total]","x");
  click('[data-seq-action="scale-durations"]');
  assert.match(errors.at(-1),/whole total duration/);
  assert.deepEqual(s.chunks.map(chunk=>chunk.duration),[4,3,3]);
  await window.happyDOM.close();
});

test("maximum scenes control validates 1..100, respects the current count and gates Add and Duplicate", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture();
  const s=workspace.state; addChunk(s); addChunk(s);
  workspace.refresh();
  const field=root.querySelector("[data-seq-max-chunks]");
  assert.equal(field.getAttribute("aria-label"),"Maximum scenes");
  assert.equal(field.min,"1"); assert.equal(field.max,"100");
  assert.equal(s.maxChunks,24); assert.equal(field.value,"24");
  const changeField=(value,type)=>{field.value=String(value);field.dispatchEvent(new window.Event(type,{bubbles:true}));};
  changeField("10","input");
  assert.equal(s.maxChunks,10); assert.equal(loadSequence(window.localStorage).maxChunks,10);
  changeField("2","change");
  assert.match(errors.at(-1),/Maximum scenes cannot be lower than the current 3 scenes/);
  assert.equal(s.maxChunks,10); assert.equal(field.value,"10");
  changeField("0","change");
  assert.match(errors.at(-1),/whole number between 1 and 100/);
  assert.equal(field.value,"10");
  changeField("101","change");
  assert.match(errors.at(-1),/whole number between 1 and 100/);
  assert.equal(s.maxChunks,10); assert.equal(field.value,"10");
  changeField("abc","change");
  assert.match(errors.at(-1),/whole number between 1 and 100/);
  assert.equal(field.value,"10");
  changeField("5","input");
  assert.equal(s.maxChunks,5);
  assert.equal(loadSequence(window.localStorage).maxChunks,5);
  click('[data-seq-action="add"]'); click('[data-seq-action="add"]');
  assert.equal(s.chunks.length,5);
  const addButton=root.querySelector('[data-seq-action="add"]');
  assert.equal(addButton.disabled,true);
  assert.match(addButton.title,/Scene limit of 5 reached/);
  const dupButton=root.querySelector(`[data-chunk="${s.chunks[0].id}"] [data-seq-action="duplicate"]`);
  assert.equal(dupButton.disabled,true);
  assert.match(dupButton.title,/Scene limit of 5 reached/);
  changeField("6","input");
  assert.equal(s.maxChunks,6);
  assert.equal(root.querySelector('[data-seq-action="add"]').disabled,false);
  assert.equal(root.querySelector(`[data-chunk="${s.chunks[0].id}"] [data-seq-action="duplicate"]`).disabled,false);
  await window.happyDOM.close();
});

test("sequence requests carry maxChunks and field provenance while plan preview stays local", async () => {
  const {window,root,workspace,click,requests,flush}=await sequenceFixture();
  const s=workspace.state; addChunk(s);
  s.maxChunks=7;
  s.chunks[0].instruction="Outline direction"; s.chunks[0].instructionSource="outline"; s.chunks[0].instructionLocked=true;
  s.chunks[0].prompt="Locked prompt"; s.chunks[0].promptSource="manual"; s.chunks[0].promptLocked=true;
  s.chunks[1].prompt="AI prompt"; s.chunks[1].promptSource="ai"; s.chunks[1].promptLocked=false;
  s.planPreview=[{chunkId:s.chunks[1].id,progression:"Progress",ending:"Ending"}];
  workspace.refresh();
  assert.equal(root.querySelector("[data-seq-plan]").hidden,false);
  click('[data-seq-generate]'); await flush();
  assert.equal(s.planPreview,null);
  assert.equal(root.querySelector("[data-seq-plan]").hidden,true);
  const payload=requests.at(-1);
  assert.equal(payload.action,"all");
  assert.equal(payload.sequence.maxChunks,7);
  assert.equal(payload.sequence.chunks[0].instructionLocked,true);
  assert.equal(payload.sequence.chunks[0].instructionSource,"outline");
  assert.equal(payload.sequence.chunks[0].promptSource,"manual");
  assert.equal(payload.sequence.chunks[0].promptLocked,true);
  assert.equal(payload.sequence.chunks[1].promptSource,"ai");
  assert.equal(payload.sequence.chunks[1].promptLocked,false);
  assert.equal("planPreview" in payload.sequence,false);
  assert.doesNotMatch(JSON.stringify(payload.sequence),/Progress|Ending/);
  assert.equal(s.chunks[0].prompt,"Locked prompt");
  assert.equal(s.chunks[1].prompt,"AI "+s.chunks[1].id);
  await window.happyDOM.close();
});

test("plan events stay live through generation without automatic persistence", async () => {
  const pending=deferred(); let payload,send;
  const {window,root,workspace,click,flush}=await sequenceFixture({run:(p,cb)=>{payload=p;send=cb;return pending.promise;},cancel:async()=>{}});
  const s=workspace.state; addChunk(s);
  s.chunks[0].prompt="first"; s.chunks[1].prompt="second";
  workspace.refresh();
  const operation=workspace.controller.start("all"); await flush();
  send({type:"plan",operation_id:payload.operation_id,steps:[{chunk_id:s.chunks[0].id,progression:"Opens",ending:"Closes"}]});
  assert.deepEqual(s.planPreview,[{chunkId:s.chunks[0].id,progression:"Opens",ending:"Closes"}]);
  const panel=root.querySelector("[data-seq-plan]");
  assert.equal(panel.hidden,false);
  assert.match(panel.textContent,/Progression: Opens/);
  assert.match(panel.textContent,/only Save work and Save text draft keep it/);
  assert.equal(loadSequence(window.localStorage).planPreview,null);
  send({type:"chunk",operation_id:payload.operation_id,chunk_id:s.chunks[0].id,prompt:"one"});
  assert.equal(s.chunks[0].prompt,"one");
  assert.equal(root.querySelector("[data-seq-plan]").hidden,false);
  send({type:"chunk",operation_id:payload.operation_id,chunk_id:s.chunks[1].id,prompt:"two"});
  pending.resolve(); await operation;
  assert.equal(workspace.controller.busy,false);
  assert.deepEqual(s.planPreview,[{chunkId:s.chunks[0].id,progression:"Opens",ending:"Closes"}]);
  assert.equal(root.querySelector("[data-seq-plan]").hidden,false);
  assert.match(root.querySelector("[data-seq-plan]").textContent,/Progression: Opens/);
  assert.equal(loadSequence(window.localStorage).planPreview,null);
  assert.equal(loadSequence(window.localStorage).chunks[0].prompt,"one");
  await window.happyDOM.close();
});

test("storyboard total duration target validates 1..1500, persists, syncs and disables while busy", async () => {
  const pending=deferred(); let payload,send;
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,emit)=>{payload=p;send=emit;return pending.promise;},cancel:async()=>{},
  });
  const state=workspace.state;
  const field=root.querySelector("[data-outline-total]");
  assert.ok(field);
  assert.equal(field.getAttribute("min"),"1");
  assert.equal(field.getAttribute("max"),"1500");
  assert.equal(field.getAttribute("step"),"1");
  assert.equal(field.getAttribute("placeholder"),"Any");
  assert.equal(field.value,"");
  assert.equal(state.automation.totalSeconds,null);
  const input=value=>{field.value=String(value);field.dispatchEvent(new window.Event("input",{bubbles:true}));};
  const change=value=>{field.value=String(value);field.dispatchEvent(new window.Event("change",{bubbles:true}));};
  input("30");
  assert.equal(state.automation.totalSeconds,30);
  assert.equal(loadSequence(window.localStorage).automation.totalSeconds,30);
  assert.equal(field.value,"30");
  assert.deepEqual(state.automation,{...DEFAULT_AUTOMATION,totalSeconds:30});
  input("");
  assert.equal(state.automation.totalSeconds,null);
  assert.equal(loadSequence(window.localStorage).automation.totalSeconds,null);
  assert.equal(field.value,"");
  input("25");
  assert.equal(state.automation.totalSeconds,25);
  input("0");
  assert.equal(state.automation.totalSeconds,25);
  assert.equal(field.value,"0");
  change("0");
  assert.equal(errors.at(-1),"Total duration target must be a whole number between 1 and 1500 seconds, or empty.");
  assert.equal(field.value,"25");
  assert.equal(state.automation.totalSeconds,25);
  for(const invalid of ["1501","1.5"]){
    change(invalid);
    assert.equal(errors.at(-1),"Total duration target must be a whole number between 1 and 1500 seconds, or empty.");
    assert.equal(field.value,"25");
    assert.equal(state.automation.totalSeconds,25);
  }
  change("1500");
  assert.equal(state.automation.totalSeconds,1500);
  assert.equal(loadSequence(window.localStorage).automation.totalSeconds,1500);
  assert.equal(field.value,"1500");
  change("1");
  assert.equal(state.automation.totalSeconds,1);
  assert.equal(field.value,"1");
  change("");
  assert.equal(state.automation.totalSeconds,null);
  assert.equal(field.value,"");
  state.automation={...state.automation,totalSeconds:45};
  workspace.refresh();
  assert.equal(field.value,"45");
  workspace.loadDraft({...state,automation:{...DEFAULT_AUTOMATION,totalSeconds:null}});
  assert.equal(field.value,"");
  workspace.loadDraft({...workspace.state,automation:{...DEFAULT_AUTOMATION,totalSeconds:90}});
  assert.equal(field.value,"90");
  workspace.loadDraft({...workspace.state,automation:{...DEFAULT_AUTOMATION}});
  const operation=workspace.controller.start("all"); await flush();
  assert.equal(workspace.controller.busy,true);
  assert.equal(field.disabled,true);
  assert.equal(root.querySelector("[data-outline-structure]").disabled,true);
  send({type:"chunk",operation_id:payload.operation_id,chunk_id:state.chunks[0].id,prompt:"Done"});
  pending.resolve(); await operation; await flush();
  assert.equal(field.disabled,false);
  assert.equal(state.chunks[0].prompt,"Done");
  assert.equal(errors.length,3);
  assert.ok(errors.every(message=>message==="Total duration target must be a whole number between 1 and 1500 seconds, or empty."));
  await window.happyDOM.close();
});

test("storyboard plan blocker reports the total target requirements and reachability in the UI", async () => {
  const {window,root,workspace,click,input,errors}=await sequenceFixture();
  const state=workspace.state;
  state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:3,min:2,max:6,totalSeconds:30};
  workspace.refresh();
  const blocker=root.querySelector("[data-outline-blocker]");
  const plan=root.querySelector('[data-seq-action="outline-plan"]');
  assert.equal(blocker.hidden,false);
  assert.equal(blocker.textContent,"Turn on AI durations to use a total duration target.");
  assert.equal(plan.disabled,true);
  const durations=root.querySelector("[data-outline-durations]");
  durations.checked=true;durations.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.equal(state.automation.durations,true);
  assert.equal(state.automation.totalSeconds,30);
  input("[data-outline-total]","60");
  assert.equal(state.automation.totalSeconds,60);
  assert.equal(blocker.hidden,false);
  assert.match(blocker.textContent,/The total duration target of 60 seconds is not reachable/);
  assert.match(blocker.textContent,/3–45 seconds/);
  assert.equal(plan.disabled,true);
  input("[data-outline-total]","30");
  assert.equal(blocker.hidden,true);
  assert.equal(plan.disabled,false);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("storyboard review header shows the total target and Apply enforces it", async () => {
  const done=deferred(); let payload,emit;
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:async()=>{},
  });
  const state=workspace.state;
  state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,directions:false,totalSeconds:20};
  workspace.refresh();
  assert.equal(root.querySelector("[data-outline-blocker]").hidden,true);
  click('[data-seq-action="outline-plan"]'); await flush();
  assert.equal(payload.sequence.automation.totalSeconds,20);
  const outline={automation:payload.sequence.automation,duration_range:{min:1,max:15},scenes:[{duration:10,instruction:"First"},{duration:10,instruction:"Second"}],total_seconds:20,required_seconds:12};
  emit({type:"outline",operation_id:payload.operation_id,outline});
  done.resolve(); await flush();
  const review=root.querySelector("[data-outline-review]");
  assert.equal(review.hidden,false);
  const total=review.querySelector("[data-outline-total]");
  assert.match(total.textContent,/2 scenes · 20s total/);
  assert.match(total.textContent,/must cover 12s/);
  assert.match(total.textContent,/ · target 20s/);
  const durations=review.querySelectorAll("[data-outline-duration]");
  durations[1].value="9"; durations[1].dispatchEvent(new window.Event("input",{bubbles:true}));
  assert.match(total.textContent,/19s total/);
  const before=JSON.stringify(state);
  click('[data-seq-action="outline-apply"]');
  assert.equal(errors.length,1);
  assert.equal(errors[0],"The storyboard totals 19 seconds, but the total duration target is 20 seconds. Adjust the review durations or plan again.");
  assert.equal(review.hidden,false);
  assert.equal(JSON.stringify(state),before);
  durations[1].value="10"; durations[1].dispatchEvent(new window.Event("input",{bubbles:true}));
  click('[data-seq-action="outline-apply"]');
  assert.equal(review.hidden,true);
  assert.equal(state.chunks.length,2);
  assert.deepEqual(state.chunks.map(chunk=>chunk.duration),[10,10]);
  assert.deepEqual(state.chunks.map(chunk=>chunk.instruction),["First","Second"]);
  assert.equal(loadSequence(window.localStorage).chunks.length,2);
  assert.equal(root.querySelector("[data-seq-notice]").hidden,false);
  assert.match(root.querySelector("[data-seq-notice]").textContent,/Applied the storyboard: 2 scenes\./);
  assert.equal(errors.length,1);
  await window.happyDOM.close();
});

test("auto-run toggle defaults off, persists and stays in sync with draft state", async () => {
  const {window,root,workspace}=await sequenceFixture();
  const state=workspace.state;
  const auto=root.querySelector("[data-outline-auto]");
  assert.ok(auto);
  assert.equal(auto.closest("label").textContent.trim(),"Auto-run outline without review");
  assert.equal(auto.checked,false);
  assert.equal(state.automation.autoApply,false);
  auto.checked=true; auto.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.equal(state.automation.autoApply,true);
  assert.equal(loadSequence(window.localStorage).automation.autoApply,true);
  workspace.loadDraft({...state,automation:{...state.automation,autoApply:false}});
  assert.equal(auto.checked,false);
  workspace.loadDraft({...workspace.state,automation:{...workspace.state.automation,autoApply:true}});
  assert.equal(auto.checked,true);
  await window.happyDOM.close();
});

test("auto-run outline applies before global generation without showing review", async () => {
  const seen=[],queue=[],cancelled=[];
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{seen.push(p);const done=deferred();queue.push({payload:p,emit:cb,done});return done.promise;},
    cancel:async id=>cancelled.push(id),
  });
  const state=workspace.state;
  state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:8,durations:true,directions:true,totalSeconds:20,autoApply:true};
  workspace.refresh();
  assert.equal(root.querySelector("[data-outline-auto]").checked,true);
  const review=root.querySelector("[data-outline-review]");
  click('[data-seq-generate]');
  assert.equal(workspace.controller.busy,true);
  assert.equal(root.querySelector("[data-outline-status]").textContent,"Preparing…");
  assert.equal(review.hidden,true);
  await flush();
  assert.equal(seen.length,1);
  assert.equal(seen[0].action,"outline");
  assert.equal(seen[0].sequence.automation.totalSeconds,20);
  assert.equal(root.querySelector("[data-seq-generate]").textContent,"Cancel");
  const outline={automation:seen[0].sequence.automation,duration_range:{min:1,max:15},scenes:[{duration:10,instruction:"One"},{duration:10,instruction:"Two"}],total_seconds:20,required_seconds:20};
  queue[0].emit({type:"outline",operation_id:queue[0].payload.operation_id,outline});
  queue[0].done.resolve(); await flush();
  assert.equal(review.hidden,true);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,0);
  assert.deepEqual(state.chunks.map(chunk=>chunk.duration),[10,10]);
  assert.deepEqual(state.chunks.map(chunk=>chunk.instruction),["One","Two"]);
  assert.equal(loadSequence(window.localStorage).chunks.length,2);
  assert.match(root.querySelector("[data-seq-notice]").textContent,/Applied the storyboard: 2 scenes\./);
  assert.equal(seen.length,2);
  assert.equal(seen[1].action,"missing");
  assert.deepEqual(seen[1].sequence.chunks.map(chunk=>chunk.instruction),["One","Two"]);
  assert.equal(workspace.controller.busy,true);
  const generation=queue[1];
  for(const chunk of state.chunks) generation.emit({type:"chunk",operation_id:generation.payload.operation_id,chunk_id:chunk.id,prompt:"AI "+chunk.id});
  generation.done.resolve(); await flush();
  assert.equal(workspace.controller.busy,false);
  assert.deepEqual(state.chunks.map(chunk=>chunk.prompt),["AI "+state.chunks[0].id,"AI "+state.chunks[1].id]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(cancelled,[]);
  await window.happyDOM.close();
});

test("auto-run blocked plan reports the blocker and sends no request", async () => {
  for(const [automation,expected] of [
    [{...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:false,directions:false,totalSeconds:20,autoApply:true},"Turn on AI durations to use a total duration target."],
    [{...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,directions:false,totalSeconds:60,autoApply:true},"The total duration target of 60 seconds is not reachable: with the current structure, duration range and fixed KEEP scenes, the storyboard can total 2–30 seconds. Adjust the target, scene count or duration range."],
  ]){
    const {window,root,workspace,click,errors,requests}=await sequenceFixture();
    workspace.state.automation=automation;
    workspace.refresh();
    click('[data-seq-generate]');
    assert.equal(workspace.controller.busy,false);
    assert.equal(requests.length,0);
    assert.equal(errors.length,1);
    assert.equal(errors[0],expected);
    assert.equal(root.querySelector("[data-outline-review]").hidden,true);
    await window.happyDOM.close();
  }
});

test("auto-run outline failure or cancel never starts generation", async () => {
  {
    const seen=[],queue=[];
    const {window,root,workspace,click,errors,flush}=await sequenceFixture({
      run:(p,cb)=>{seen.push(p);const done=deferredWithReject();queue.push({payload:p,emit:cb,done});return done.promise;},
      cancel:async()=>{},
    });
    workspace.state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,totalSeconds:20,autoApply:true};
    workspace.refresh();
    const before=JSON.stringify(workspace.state);
    click('[data-seq-generate]'); await flush();
    assert.equal(seen.length,1); assert.equal(seen[0].action,"outline");
    queue[0].done.reject(new Error("Model offline")); await flush();
    assert.equal(errors.at(-1),"Model offline");
    assert.equal(seen.length,1);
    assert.equal(workspace.controller.busy,false);
    assert.equal(JSON.stringify(workspace.state),before);
    assert.equal(root.querySelector("[data-outline-review]").hidden,true);
    await window.happyDOM.close();
  }
  {
    const seen=[],queue=[],cancelled=[];
    const {window,root,workspace,click,errors,flush}=await sequenceFixture({
      run:(p,cb)=>{seen.push(p);const done=deferredWithReject();queue.push({payload:p,emit:cb,done});return done.promise;},
      cancel:async id=>cancelled.push(id),
    });
    workspace.state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,totalSeconds:20,autoApply:true};
    workspace.refresh();
    const before=JSON.stringify(workspace.state);
    click('[data-seq-generate]'); await flush();
    assert.equal(seen.length,1); assert.equal(seen[0].action,"outline");
    click('[data-seq-generate]');
    assert.deepEqual(cancelled,[queue[0].payload.operation_id]);
    queue[0].emit({type:"outline",operation_id:queue[0].payload.operation_id,outline:{automation:workspace.state.automation,duration_range:{min:1,max:15},scenes:[{duration:10,instruction:"One"},{duration:10,instruction:"Two"}],total_seconds:20,required_seconds:null}});
    queue[0].done.resolve(); await flush();
    assert.equal(seen.length,1);
    assert.equal(workspace.controller.busy,false);
    assert.equal(JSON.stringify(workspace.state),before);
    assert.equal(root.querySelector("[data-outline-review]").hidden,true);
    assert.deepEqual(errors,[]);
    await window.happyDOM.close();
  }
});

test("auto-run apply errors report and never start generation", async () => {
  const seen=[],queue=[];
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{seen.push(p);const done=deferred();queue.push({payload:p,emit:cb,done});return done.promise;},
    cancel:async()=>{},
  });
  workspace.state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,totalSeconds:20,autoApply:true};
  workspace.refresh();
  const before=JSON.stringify(workspace.state);
  click('[data-seq-generate]'); await flush();
  assert.equal(seen.length,1); assert.equal(seen[0].action,"outline");
  queue[0].emit({type:"outline",operation_id:queue[0].payload.operation_id,outline:{automation:seen[0].sequence.automation,duration_range:{min:1,max:15},scenes:[{duration:7,instruction:"One"},{duration:8,instruction:"Two"}],total_seconds:15,required_seconds:null}});
  queue[0].done.resolve(); await flush();
  assert.equal(seen.length,1);
  assert.equal(workspace.controller.busy,false);
  assert.equal(errors.at(-1),"The storyboard totals 15 seconds, but the total duration target is 20 seconds. Adjust the review durations or plan again.");
  assert.equal(JSON.stringify(workspace.state),before);
  assert.equal(root.querySelector("[data-outline-review]").hidden,true);
  await window.happyDOM.close();
});

test("inactive storyboard automation keeps global Generate unchanged when auto-run is on", async () => {
  const {window,root,workspace,click,requests,errors,flush}=await sequenceFixture();
  const state=workspace.state;
  state.automation={...DEFAULT_AUTOMATION,autoApply:true};
  workspace.refresh();
  assert.equal(root.querySelector("[data-outline-auto]").checked,true);
  click('[data-seq-generate]'); await flush();
  assert.deepEqual(requests.map(request=>request.action),["missing"]);
  assert.equal(errors.length,0);
  state.chunks[0].prompt=""; workspace.refresh();
  const shortcut=new window.KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true,cancelable:true});
  root.querySelector("[data-seq-brief]").dispatchEvent(shortcut);
  await flush();
  assert.equal(shortcut.defaultPrevented,true);
  assert.deepEqual(requests.map(request=>request.action),["missing","missing"]);
  assert.equal(errors.length,0);
  await window.happyDOM.close();
});

test("Ctrl+Enter uses auto-run when storyboard automation is active", async () => {
  const seen=[],queue=[];
  const {window,root,workspace,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{seen.push(p);const done=deferred();queue.push({payload:p,emit:cb,done});return done.promise;},
    cancel:async()=>{},
  });
  workspace.state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,totalSeconds:20,autoApply:true};
  workspace.refresh();
  const shortcut=new window.KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true,cancelable:true});
  root.querySelector("[data-seq-brief]").dispatchEvent(shortcut);
  await flush();
  assert.equal(shortcut.defaultPrevented,true);
  assert.equal(seen.length,1); assert.equal(seen[0].action,"outline");
  queue[0].emit({type:"outline",operation_id:queue[0].payload.operation_id,outline:{automation:seen[0].sequence.automation,duration_range:{min:1,max:15},scenes:[{duration:10,instruction:"One"},{duration:10,instruction:"Two"}],total_seconds:20,required_seconds:null}});
  queue[0].done.resolve(); await flush();
  assert.equal(seen.length,2); assert.equal(seen[1].action,"missing");
  assert.deepEqual(workspace.state.chunks.map(chunk=>chunk.instruction),["One","Two"]);
  assert.equal(root.querySelector("[data-outline-review]").hidden,true);
  const generation=queue[1];
  for(const chunk of workspace.state.chunks) generation.emit({type:"chunk",operation_id:generation.payload.operation_id,chunk_id:chunk.id,prompt:"AI "+chunk.id});
  generation.done.resolve(); await flush();
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("auto-run leaves per-chunk Generate, Refine, Refine shortcut and manual Plan alone", async () => {
  const seen=[],queue=[];
  const {window,root,workspace,click,input,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{seen.push(p);const done=deferred();queue.push({payload:p,emit:cb,done});return done.promise;},
    cancel:async()=>{},
  });
  const state=workspace.state;
  state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,totalSeconds:20,autoApply:true};
  state.chunks[0].prompt="Existing prompt"; state.chunks[0].promptSource="ai"; state.chunks[0].promptLocked=false;
  workspace.refresh();
  click(`[data-chunk="${state.chunks[0].id}"] [data-seq-action="generate"]`);
  await flush();
  assert.equal(seen.length,1); assert.equal(seen[0].action,"generate"); assert.equal(seen[0].chunk_id,state.chunks[0].id);
  queue[0].emit({type:"chunk",operation_id:queue[0].payload.operation_id,chunk_id:state.chunks[0].id,prompt:"Regenerated"});
  queue[0].done.resolve(); await flush();
  assert.equal(state.chunks[0].prompt,"Regenerated");
  click(`[data-chunk="${state.chunks[0].id}"] [data-seq-action="refine-open"]`);
  const refineField=root.querySelector(`[data-chunk="${state.chunks[0].id}"] [data-seq-refine-instruction]`);
  input(refineField,"Tighten it");
  click(`[data-chunk="${state.chunks[0].id}"] [data-seq-action="refine"]`);
  await flush();
  assert.equal(seen.length,2); assert.equal(seen[1].action,"refine"); assert.equal(seen[1].chunk_id,state.chunks[0].id); assert.equal(seen[1].instruction,"Tighten it");
  queue[1].emit({type:"chunk",operation_id:queue[1].payload.operation_id,chunk_id:state.chunks[0].id,prompt:"Refined"});
  queue[1].done.resolve(); await flush();
  assert.equal(state.chunks[0].prompt,"Refined");
  click(`[data-chunk="${state.chunks[0].id}"] [data-seq-action="refine-open"]`);
  const shortcutField=root.querySelector(`[data-chunk="${state.chunks[0].id}"] [data-seq-refine-instruction]`);
  shortcutField.value="Softer";
  const refineKey=new window.KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true,cancelable:true});
  shortcutField.dispatchEvent(refineKey);
  await flush();
  assert.equal(refineKey.defaultPrevented,true);
  assert.equal(seen.length,3); assert.equal(seen[2].action,"refine"); assert.equal(seen[2].instruction,"Softer");
  queue[2].emit({type:"chunk",operation_id:queue[2].payload.operation_id,chunk_id:state.chunks[0].id,prompt:"Softer prompt"});
  queue[2].done.resolve(); await flush();
  click('[data-seq-action="outline-plan"]'); await flush();
  assert.equal(seen.length,4); assert.equal(seen[3].action,"outline");
  const outline={automation:seen[3].sequence.automation,duration_range:{min:1,max:15},scenes:[{keep_id:state.chunks[0].id},{duration:10,instruction:"Second"}],total_seconds:20,required_seconds:null};
  queue[3].emit({type:"outline",operation_id:queue[3].payload.operation_id,outline});
  queue[3].done.resolve(); await flush();
  const review=root.querySelector("[data-outline-review]");
  assert.equal(review.hidden,false);
  assert.equal(state.chunks.length,1);
  assert.equal(seen.length,4);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("templates list builtins first, require confirmation and preserve automation options", async () => {
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({ templates: [customTemplate()] });
  const state=workspace.state;
  const toggle=root.querySelector('[data-seq-action="templates"]');
  const panel=root.querySelector("[data-seq-templates-panel]");
  assert.equal(toggle.getAttribute("aria-expanded"),"false");
  assert.equal(panel.hidden,true);
  click('[data-seq-action="templates"]');
  assert.equal(panel.hidden,false);
  assert.equal(toggle.getAttribute("aria-expanded"),"true");
  const select=root.querySelector("[data-seq-template-select]");
  const options=()=>[...select.options].map(option=>[option.value,option.textContent]);
  assert.deepEqual(options(),[
    [BUILTIN_TEMPLATES[0].id,"Character vignette"],
    [BUILTIN_TEMPLATES[1].id,"Product showcase"],
    [BUILTIN_TEMPLATES[2].id,"Ambient journey"],
    ["custom-one","Lantern story"],
  ]);
  assert.equal(select.value,BUILTIN_TEMPLATES[0].id);
  const summary=root.querySelector("[data-seq-template-summary]");
  assert.match(summary.textContent,/Built-in/);
  assert.match(summary.textContent,/Exact 3 scenes/);
  const remove=root.querySelector('[data-seq-action="template-delete"]');
  assert.equal(remove.hidden,true);
  assert.equal(remove.disabled,true);
  select.value="custom-one"; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.match(summary.textContent,/Custom/);
  assert.match(summary.textContent,/Range 3–7 scenes/);
  assert.equal(remove.hidden,false);
  assert.equal(remove.disabled,false);
  state.automation={...DEFAULT_AUTOMATION,structure:"keep",count:4,min:2,max:8,durations:true,directions:true,totalSeconds:30,autoApply:true};
  workspace.refresh();
  select.value=BUILTIN_TEMPLATES[0].id; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  const notice=root.querySelector("[data-seq-notice]");
  click('[data-seq-action="template-apply"]');
  assert.equal(state.brief,newSequence().brief);
  assert.equal(state.automation.structure,"keep");
  assert.equal(notice.hidden,false);
  assert.equal(notice.textContent,"Click Apply template again to replace the current brief and instructions.");
  select.value=BUILTIN_TEMPLATES[1].id; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  select.value=BUILTIN_TEMPLATES[0].id; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  click('[data-seq-action="template-apply"]');
  assert.equal(state.brief,newSequence().brief);
  click('[data-seq-action="template-apply"]');
  assert.equal(state.brief,BUILTIN_TEMPLATES[0].brief);
  assert.equal(state.instructions,DEFAULT_SEQUENCE_INSTRUCTIONS);
  assert.deepEqual(state.automation,{structure:"exact",count:3,min:2,max:6,durations:true,directions:true,totalSeconds:30,autoApply:true});
  assert.equal(root.querySelector("[data-seq-brief]").value,BUILTIN_TEMPLATES[0].brief);
  assert.equal(root.querySelector("[data-seq-instructions]").value,DEFAULT_SEQUENCE_INSTRUCTIONS);
  assert.equal(root.querySelector("[data-outline-structure]").value,"exact");
  assert.equal(root.querySelector("[data-outline-count]").value,"3");
  assert.equal(root.querySelector("[data-outline-total]").value,"30");
  assert.equal(root.querySelector("[data-outline-durations]").checked,true);
  assert.equal(root.querySelector("[data-outline-directions]").checked,true);
  assert.equal(root.querySelector("[data-outline-auto]").checked,true);
  assert.equal(loadSequence(window.localStorage).brief,BUILTIN_TEMPLATES[0].brief);
  assert.equal(loadSequence(window.localStorage).automation.totalSeconds,30);
  assert.equal(notice.textContent,'Applied template "Character vignette".');
  state.brief=""; workspace.refresh();
  select.value=BUILTIN_TEMPLATES[2].id; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  click('[data-seq-action="template-apply"]');
  assert.equal(state.brief,BUILTIN_TEMPLATES[2].brief);
  assert.equal(state.automation.structure,"range");
  assert.equal(state.automation.min,3); assert.equal(state.automation.max,6);
  assert.equal(state.automation.durations,true); assert.equal(state.automation.directions,true);
  assert.equal(state.automation.totalSeconds,30); assert.equal(state.automation.autoApply,true);
  assert.equal(notice.textContent,'Applied template "Ambient journey".');
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("template selection survives the browser input-before-change event order", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture({ templates: [customTemplate()] });
  click('[data-seq-action="templates"]');
  const select=root.querySelector("[data-seq-template-select]");
  const summary=root.querySelector("[data-seq-template-summary]");
  const notice=root.querySelector("[data-seq-notice]");
  // Browsers fire input before change on a select; input must not restore the old selection.
  select.value="custom-one";
  select.dispatchEvent(new window.Event("input",{bubbles:true}));
  assert.equal(select.value,"custom-one");
  assert.match(summary.textContent,/Custom/);
  assert.match(summary.textContent,/Range 3–7 scenes/);
  select.dispatchEvent(new window.Event("change",{bubbles:true}));
  assert.equal(select.value,"custom-one");
  click('[data-seq-action="template-apply"]');
  assert.equal(notice.textContent,"Click Apply template again to replace the current brief and instructions.");
  click('[data-seq-action="template-apply"]');
  assert.equal(workspace.state.brief,customTemplate().brief);
  assert.equal(workspace.state.instructions,customTemplate().instructions);
  assert.equal(workspace.state.automation.structure,"range");
  assert.equal(workspace.state.automation.count,5);
  assert.equal(select.value,"custom-one");
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("applying a template clears a stale storyboard review", async () => {
  const done=deferred(); let payload,emit;
  const {window,root,workspace,click,errors,flush}=await sequenceFixture({
    run:(p,cb)=>{if(p.action==="outline"){payload=p;emit=cb;return done.promise;}return Promise.resolve();},cancel:async()=>{},
  });
  const state=workspace.state;
  state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6,durations:true,totalSeconds:20};
  workspace.refresh();
  click('[data-seq-action="outline-plan"]'); await flush();
  emit({type:"outline",operation_id:payload.operation_id,outline:{automation:state.automation,duration_range:{min:1,max:15},scenes:[{duration:10,instruction:"One"},{duration:10,instruction:"Two"}],total_seconds:20,required_seconds:20}});
  done.resolve(); await flush();
  const review=root.querySelector("[data-outline-review]");
  assert.equal(review.hidden,false);
  click('[data-seq-action="templates"]');
  click('[data-seq-action="template-apply"]');
  assert.equal(review.hidden,false);
  click('[data-seq-action="template-apply"]');
  assert.equal(review.hidden,true);
  assert.equal(review.querySelectorAll("[data-outline-scene]").length,0);
  assert.equal(state.automation.structure,"exact");
  assert.equal(state.automation.count,3);
  assert.equal(state.automation.durations,true);
  assert.equal(state.automation.totalSeconds,20);
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("template apply confirms instruction replacement and applies count-only changes immediately", async () => {
  const {window,root,workspace,click,errors}=await sequenceFixture({ templates: [customTemplate()] });
  const state=workspace.state;
  const template=customTemplate();
  click('[data-seq-action="templates"]');
  const select=root.querySelector("[data-seq-template-select]");
  const notice=root.querySelector("[data-seq-notice]");
  select.value="custom-one"; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  state.brief=template.brief; state.instructions="Keep the current instructions."; workspace.refresh();
  click('[data-seq-action="template-apply"]');
  assert.equal(state.instructions,"Keep the current instructions.");
  assert.equal(notice.textContent,"Click Apply template again to replace the current brief and instructions.");
  click('[data-seq-action="template-apply"]');
  assert.equal(state.instructions,template.instructions);
  assert.equal(state.brief,template.brief);
  state.brief=template.brief; state.instructions=template.instructions;
  state.automation={...DEFAULT_AUTOMATION,structure:"exact",count:2,min:2,max:6};
  workspace.refresh();
  select.value="custom-one"; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  click('[data-seq-action="template-apply"]');
  assert.equal(state.automation.structure,"range");
  assert.equal(state.automation.count,5);
  assert.equal(notice.textContent,'Applied template "Lantern story".');
  assert.deepEqual(errors,[]);
  await window.happyDOM.close();
});

test("templates save, duplicate, limit, delete and confirmation resets", async () => {
  const {window,root,workspace,click,errors,flush,templateList}=await sequenceFixture({ templates: [] });
  click('[data-seq-action="templates"]');
  const select=root.querySelector("[data-seq-template-select]");
  const nameInput=root.querySelector("[data-seq-template-name]");
  const notice=root.querySelector("[data-seq-notice]");
  const options=()=>[...select.options].map(option=>[option.value,option.textContent]);
  assert.equal(nameInput.getAttribute("maxlength"),"80");
  assert.equal(options().length,3);
  click('[data-seq-action="template-save"]');
  await flush();
  assert.equal(errors.at(-1),"Enter a template name.");
  assert.equal(templateList.length,0);
  const state=workspace.state;
  state.brief="A lantern crosses a dark square.";
  state.instructions="Keep the lantern visible.";
  state.automation={...DEFAULT_AUTOMATION,structure:"range",count:5,min:3,max:7,durations:true,directions:true,totalSeconds:30,autoApply:true};
  workspace.refresh();
  nameInput.value="  Lantern story  ";
  click('[data-seq-action="template-save"]');
  await flush();
  assert.equal(templateList.length,1);
  assert.equal(templateList[0].name,"Lantern story");
  assert.equal(templateList[0].brief,"A lantern crosses a dark square.");
  assert.equal(templateList[0].instructions,"Keep the lantern visible.");
  assert.equal(templateList[0].structure,"range");
  assert.equal(templateList[0].count,5); assert.equal(templateList[0].min,3); assert.equal(templateList[0].max,7);
  assert.match(templateList[0].id,/^[a-f0-9-]{36}$/);
  assert.equal(nameInput.value,"");
  assert.deepEqual(options(),[
    [BUILTIN_TEMPLATES[0].id,"Character vignette"],
    [BUILTIN_TEMPLATES[1].id,"Product showcase"],
    [BUILTIN_TEMPLATES[2].id,"Ambient journey"],
    [templateList[0].id,"Lantern story"],
  ]);
  assert.equal(select.value,templateList[0].id);
  assert.equal(notice.textContent,'Saved template "Lantern story".');
  nameInput.value="lantern STORY";
  click('[data-seq-action="template-save"]');
  await flush();
  assert.equal(errors.at(-1),'A template named "lantern STORY" already exists. Choose another name.');
  assert.equal(templateList.length,1);
  nameInput.value="product showcase";
  click('[data-seq-action="template-save"]');
  await flush();
  assert.equal(errors.at(-1),'A template named "product showcase" already exists. Choose another name.');
  assert.equal(templateList.length,1);
  for(let index=1;index<TEMPLATE_LIMIT;index++) templateList.push(customTemplate({id:`custom-${index}`,name:`Custom ${index}`}));
  workspace.refresh();
  assert.equal(select.options.length,3+TEMPLATE_LIMIT);
  nameInput.value="One more";
  click('[data-seq-action="template-save"]');
  await flush();
  assert.equal(errors.at(-1),`Templates are limited to ${TEMPLATE_LIMIT}. Delete one before saving another.`);
  assert.equal(templateList.length,TEMPLATE_LIMIT);
  select.value=templateList[0].id; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  const remove=root.querySelector('[data-seq-action="template-delete"]');
  assert.equal(remove.hidden,false);
  click('[data-seq-action="template-delete"]');
  assert.equal(templateList.length,TEMPLATE_LIMIT);
  assert.equal(notice.textContent,'Click Delete template again to remove "Lantern story".');
  click('[data-seq-action="storyboard"]');
  click('[data-seq-action="template-delete"]');
  assert.equal(templateList.length,TEMPLATE_LIMIT);
  assert.equal(notice.textContent,'Click Delete template again to remove "Lantern story".');
  click('[data-seq-action="template-delete"]');
  await flush();
  assert.equal(templateList.length,TEMPLATE_LIMIT-1);
  assert.equal(notice.textContent,'Deleted template "Lantern story".');
  assert.equal(select.value,BUILTIN_TEMPLATES[0].id);
  assert.equal(remove.hidden,true);
  assert.equal(remove.disabled,true);
  assert.equal(select.options.length,3+TEMPLATE_LIMIT-1);
  select.value=templateList[0].id; select.dispatchEvent(new window.Event("change",{bubbles:true}));
  click('[data-seq-action="template-delete"]');
  assert.equal(notice.textContent,`Click Delete template again to remove "${templateList[0].name}".`);
  workspace.loadDraft(workspace.state);
  click('[data-seq-action="template-delete"]');
  assert.equal(templateList.length,TEMPLATE_LIMIT-1);
  assert.match(notice.textContent,/^Click Delete template again/);
  click('[data-seq-action="template-delete"]');
  await flush();
  assert.equal(templateList.length,TEMPLATE_LIMIT-2);
  assert.deepEqual(errors.slice(0,4),[
    "Enter a template name.",
    'A template named "lantern STORY" already exists. Choose another name.',
    'A template named "product showcase" already exists. Choose another name.',
    `Templates are limited to ${TEMPLATE_LIMIT}. Delete one before saving another.`,
  ]);
  await window.happyDOM.close();
});

test("template host callbacks absent still lists builtins and reports unavailable save/delete", async () => {
  {
    const {window,root,workspace,click,errors,flush}=await sequenceFixture();
    click('[data-seq-action="templates"]');
    const select=root.querySelector("[data-seq-template-select]");
    assert.deepEqual([...select.options].map(option=>option.textContent),BUILTIN_TEMPLATES.map(template=>template.name));
    const nameInput=root.querySelector("[data-seq-template-name]");
    nameInput.value="My template";
    click('[data-seq-action="template-save"]');
    await flush();
    assert.equal(errors.at(-1),"Templates are unavailable in this workspace.");
    const state=workspace.state;
    state.brief=""; workspace.refresh();
    click('[data-seq-action="template-apply"]');
    assert.equal(state.brief,BUILTIN_TEMPLATES[0].brief);
    await window.happyDOM.close();
  }
  {
    const {window,root,click,errors}=await sequenceFixture({ templates: () => [customTemplate()] });
    click('[data-seq-action="templates"]');
    const select=root.querySelector("[data-seq-template-select]");
    assert.equal(select.options.length,4);
    select.value="custom-one"; select.dispatchEvent(new window.Event("change",{bubbles:true}));
    const remove=root.querySelector('[data-seq-action="template-delete"]');
    assert.equal(remove.hidden,false);
    assert.equal(remove.disabled,false);
    click('[data-seq-action="template-delete"]');
    assert.equal(errors.at(-1),"Templates are unavailable in this workspace.");
    await window.happyDOM.close();
  }
});
