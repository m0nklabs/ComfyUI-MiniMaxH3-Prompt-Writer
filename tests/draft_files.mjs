import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { draftFile, draftFilename, parseDraft } from "../web/draft_files.js";
import { DEFAULT_SEQUENCE_INSTRUCTIONS, COMPACT_SEQUENCE_INSTRUCTIONS, LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS, LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS, newSequence, addChunk, DEFAULT_AUTOMATION, DEFAULT_OUTLINE_INSTRUCTIONS, DEFAULT_MAX_CHUNKS } from "../web/sequence_state.js";
import { buildGeneratePayload, buildRefinePayload } from "../web/studio_state.js";

test("draft filenames identify the workspace and local save time",()=>{
  const now = new Date(2026,8,21,14,3,8);
  assert.equal(draftFilename("sequence",now),"h3-sequence-2026-09-21_14-03-08.json");
  assert.equal(draftFilename("single",now),"h3-single-2026-09-21_14-03-08.json");
});

test("Save downloads a loadable draft with a timestamp and no model configuration",async()=>{
  const source=await readFile(new URL("../web/main.js",import.meta.url),"utf8");
  const saveSource=source.slice(source.indexOf("function saveTextDraft("),source.indexOf("async function loadTextDraft("));
  for(const kind of ["single","sequence"]) {
    let blob,clicked=false;
    const link={click(){clicked=true;}};
    const sequenceState=newSequence();
    if(kind === "sequence") sequenceState.chunks[0].directives=[
      {type:"frame_anchor",role:"first",asset:"a"},{type:"frame_anchor",role:"last",asset:"a"},
    ];
    const state={mode:"Reference",assets:[{id:"a",mode:"Reference",reference:"<Picture 1>",filename:"portrait.png"}],
      sequence:{active:kind === "sequence",state:sequenceState},customSystemPrompts:{reference:"Custom instructions"},
      durationSeconds:8,aspectRatio:"9:16",apiKey:"not exported"};
    const save=new Function("studio","currentDraftFields","draftFile","draftFilename","Blob","URL","document","setTimeout","showToast",saveSource+";return saveTextDraft;")(
      state,()=>({brief:"Test brief",prompt:"Test prompt"}),draftFile,draftFilename,Blob,
      {createObjectURL(value){blob=value;return "blob:test";},revokeObjectURL(){}},
      {createElement(){return link;}},fn=>fn(),()=>assert.fail("Save must succeed"));
    save();
    assert.equal(clicked,true);
    assert.match(link.download,new RegExp(`^h3-${kind}-\\d{4}-\\d{2}-\\d{2}_\\d{2}-\\d{2}-\\d{2}\\.json$`));
    const encoded=await blob.text(), loaded=parseDraft(encoded);
    assert.equal(loaded.kind,kind);
    assert.deepEqual(loaded.media, kind === "sequence"
      ? ["<Picture 1>: portrait.png","Chunk 1 first frame: portrait.png","Chunk 1 last frame: portrait.png"]
      : ["<Picture 1>: portrait.png"]);
    assert.ok(!encoded.includes("not exported"));
    if(kind === "sequence") {
      assert.deepEqual(loaded.content.chunks[0].directives,[]);
      assert.equal(encoded.includes("frame_anchor"),false);
      assert.equal(encoded.includes('"asset"'),false);
    }
  }
});

test("portable Sequence drafts preserve text and timing but strip live media and history",()=>{
  const state=newSequence(); state.first="old-asset";state.references=["old-asset"];
  state.chunks[0].additions=["old-asset"];state.chunks[0].prompt="Use <Picture 1>";state.chunks[0].undo=["old"];
  const loaded=parseDraft(JSON.stringify(draftFile("sequence",state,["First frame: portrait.png"])));
  assert.equal(loaded.content.chunks[0].prompt,state.chunks[0].prompt);
  assert.equal(loaded.content.first,null);assert.deepEqual(loaded.content.references,[]);
  assert.deepEqual(loaded.content.chunks[0].additions,[]);assert.deepEqual(loaded.content.chunks[0].undo,[]);
  assert.notEqual(loaded.content.chunks[0].id,state.chunks[0].id);
  assert.deepEqual(loaded.media,["First frame: portrait.png"]);
});
test("Single drafts preserve instructions and validate before replacing anything",()=>{
  const content={mode:"Reference",aspectRatio:"9:16",duration:10,brief:"Hello",prompt:"Prompt",instructions:"Keep it brief",api_key:"secret"};
  const loaded=draftFile("single",content);
  assert.equal(loaded.content.instructions,"Keep it brief");assert.equal(loaded.content.api_key,undefined);
  assert.throws(()=>parseDraft('{broken'));
  assert.throws(()=>draftFile("single",{...content,duration:0}));
  assert.throws(()=>draftFile("single",{...content,mode:"bogus"}));
  assert.throws(()=>parseDraft(" ".repeat(2_000_001)));
  assert.equal(draftFile("single",{...content,instructions:"x".repeat(32000)}).content.instructions.length,32000);
});

test("a failed draft import leaves the workspace and prompts intact",async()=>{
  const source=await readFile(new URL("../web/main.js",import.meta.url),"utf8");
  const loadSource=source.slice(source.indexOf("async function loadTextDraft("),source.indexOf("function updateBriefLayout("));
  const phases=[],notices=[];
  const state={sessionId:"test",assets:[{id:"keep"}],book:{importDraft:async()=>{throw Error("Read failed");}},sequence:{setActive(){assert.fail("Must not enter Sequence on failure");}}};
  const load=new Function("studio","clearMedia","setGenerationState","showToast",loadSource+";return loadTextDraft;")(
    state,async()=>{throw Error("Clear failed");},phase=>phases.push(phase),(...notice)=>notices.push(notice));
  await load({kind:"sequence"});
  assert.deepEqual(state.assets,[{id:"keep"}]);
  assert.deepEqual(phases,[]);
  assert.deepEqual(notices,[["Load draft","Read failed"]]);
});
test("Ollama Generate and Refine carry manual output budget without Direct-only settings",()=>{
  const state={mode:"Reference",customSystemPrompts:{},selectedModel:{family:"ollama",remote_model:"test"},generationBudget:"custom",generationBudgetTokens:6000};
  for(const payload of [buildGeneratePayload(state,{creativeBrief:"x"}),buildRefinePayload(state,{currentPrompt:"y",instruction:"z"})]) {
    assert.equal(payload.generation_budget,6000);assert.equal(payload.context_tokens,undefined);assert.equal(payload.reasoning_effort,undefined);
  }
});


test("portable Single and Sequence drafts preserve long briefs",()=>{
  const brief="A quiet scene. ".repeat(3000);
  const single={mode:"T2VA",aspectRatio:"16:9",duration:10,brief,prompt:"",instructions:null};
  const sequence={...newSequence(),brief};
  for(const [kind,content] of [["single",single],["sequence",sequence]]) {
    assert.equal(parseDraft(JSON.stringify(draftFile(kind,content))).content.brief,brief);
  }
});

test("Sequence drafts round-trip duration range and scene directives with fresh chunk ids",()=>{
  const state=newSequence();
  state.durationRange={min:3,max:9}; state.defaultDuration=7;
  state.chunks[0].duration=4; addChunk(state); state.chunks[1].duration=8;
  state.chunks[1].directives=[{type:"start_anchor",target:state.chunks[0].id},{type:"camera"},{type:"end_hold"}];
  state.chunks[1].undo=["old"]; state.chunks[1].additions=["asset"]; state.first="frame";
  const draft=draftFile("sequence",state,["Reference: portrait.png"]);
  assert.deepEqual(draft.content.durationRange,{min:3,max:9});
  assert.equal(draft.content.defaultDuration,7);
  assert.deepEqual(draft.content.chunks[0].directives,[]);
  assert.deepEqual(draft.content.chunks[1].directives.map(directive=>directive.type),["start_anchor","camera","end_hold"]);
  assert.equal(draft.content.chunks[1].directives[0].target,draft.content.chunks[0].id);
  assert.notEqual(draft.content.chunks[1].directives[0].target,state.chunks[0].id);
  assert.notEqual(draft.content.chunks[0].id,state.chunks[0].id);
  assert.deepEqual(draft.content.chunks[1].undo,[]);
  assert.deepEqual(draft.content.chunks[1].additions,[]);
  assert.equal(draft.content.first,null);
  assert.deepEqual(draft.media,["Reference: portrait.png"]);
  const loaded=parseDraft(JSON.stringify(draft));
  assert.deepEqual(loaded.content.durationRange,{min:3,max:9});
  assert.deepEqual(loaded.content.chunks.map(chunk=>chunk.duration),[4,8]);
  assert.deepEqual(loaded.content.chunks[0].directives,[]);
  assert.deepEqual(loaded.content.chunks[1].directives.map(directive=>directive.type),["start_anchor","camera","end_hold"]);
  assert.equal(loaded.content.chunks[1].directives[0].target,loaded.content.chunks[0].id);
  assert.notEqual(loaded.content.chunks[1].directives[0].target,draft.content.chunks[0].id);
  assert.deepEqual(loaded.content.chunks[1].undo,[]);
  assert.deepEqual(loaded.media,["Reference: portrait.png"]);
});

test("older Sequence drafts without new fields normalize with defaults and legacy defaults migrate",()=>{
  const legacy={format:"h3-writer-draft",version:1,kind:"sequence",content:{
    aspectRatio:"16:9",brief:"Old brief",instructions:LEGACY_DEFAULT_SEQUENCE_INSTRUCTIONS,defaultDuration:12,outputFormat:"official",
    chunks:[{id:"chunk-one",duration:10,instruction:"Old direction",prompt:"Old prompt"},{id:"chunk-two",duration:8,instruction:"",prompt:""}],
    copyFormat:{format:"prompts",template:"{prompt}",separator:"\n\n"},
  }};
  const loaded=parseDraft(JSON.stringify(legacy));
  assert.deepEqual(loaded.content.durationRange,{min:1,max:15});
  assert.deepEqual(loaded.content.chunks.map(chunk=>chunk.directives),[[],[]]);
  assert.equal(loaded.content.instructions,DEFAULT_SEQUENCE_INSTRUCTIONS);
  assert.deepEqual(loaded.content.chunks.map(chunk=>chunk.duration),[10,8]);
  assert.equal(loaded.content.chunks[0].instruction,"Old direction");
  assert.notEqual(loaded.content.chunks[0].id,"chunk-one");
  assert.equal(loaded.content.outlineInstructions,DEFAULT_OUTLINE_INSTRUCTIONS);
  assert.deepEqual(loaded.content.automation,DEFAULT_AUTOMATION);
  assert.deepEqual(loaded.content.chunks.map(chunk=>[chunk.locked,chunk.instructionSource]),[[false,"manual"],[false,"manual"]]);
  assert.equal(loaded.content.maxChunks,DEFAULT_MAX_CHUNKS);
  assert.equal(loaded.content.planPreview,null);
  assert.deepEqual(loaded.content.chunks.map(chunk=>[chunk.instructionLocked,chunk.promptSource,chunk.promptLocked]),[[false,"manual",false],[false,"manual",false]]);
  // Older drafts with manual non-empty text and no lock fields load unlocked.
  assert.equal(loaded.content.chunks[0].instruction,"Old direction");
  assert.equal(loaded.content.chunks[0].prompt,"Old prompt");
  const compact={...legacy,content:{...legacy.content,instructions:LEGACY_COMPACT_SEQUENCE_INSTRUCTIONS,outputFormat:"compact"}};
  assert.equal(parseDraft(JSON.stringify(compact)).content.instructions,COMPACT_SEQUENCE_INSTRUCTIONS);
  const custom={...legacy,content:{...legacy.content,instructions:"My exact instructions"}};
  assert.equal(parseDraft(JSON.stringify(custom)).content.instructions,"My exact instructions");
});

test("Sequence drafts round-trip outline instructions, automation and chunk provenance",()=>{
  const state=newSequence();
  state.outlineInstructions="Custom storyboard instructions: keep the lantern motif.";
  state.automation={structure:"range",count:6,min:3,max:9,durations:true,directions:true,totalSeconds:null,autoApply:false};
  state.chunks[0].locked=true; state.chunks[0].instructionSource="outline";
  addChunk(state); state.chunks[1].locked=false; state.chunks[1].instructionSource="manual";
  const draft=draftFile("sequence",state);
  assert.equal(draft.content.outlineInstructions,state.outlineInstructions);
  assert.deepEqual(draft.content.automation,state.automation);
  assert.deepEqual(draft.content.chunks.map(chunk=>[chunk.locked,chunk.instructionSource]),[[true,"outline"],[false,"manual"]]);
  const loaded=parseDraft(JSON.stringify(draft));
  assert.equal(loaded.content.outlineInstructions,state.outlineInstructions);
  assert.deepEqual(loaded.content.automation,state.automation);
  assert.deepEqual(loaded.content.chunks.map(chunk=>[chunk.locked,chunk.instructionSource]),[[true,"outline"],[false,"manual"]]);
  assert.notEqual(loaded.content.chunks[0].id,state.chunks[0].id);
  assert.equal(draftFile("sequence",{...state,outlineInstructions:""}).content.outlineInstructions,"");
  assert.equal(draftFile("sequence",{...state,outlineInstructions:"x".repeat(32000)}).content.outlineInstructions.length,32000);
  const partial=value=>draftFile("sequence",{...newSequence(),automation:value}).content.automation;
  assert.deepEqual(partial({}),DEFAULT_AUTOMATION);
  assert.deepEqual(partial({structure:"exact",count:7}),{structure:"exact",count:7,min:2,max:8,durations:false,directions:false,totalSeconds:null,autoApply:false});
  assert.deepEqual(partial({durations:true}),{structure:"keep",count:4,min:2,max:8,durations:true,directions:false,totalSeconds:null,autoApply:false});
  assert.deepEqual(partial({structure:"range",count:12,min:12,max:12,durations:true,directions:true}),
    {structure:"range",count:12,min:12,max:12,durations:true,directions:true,totalSeconds:null,autoApply:false});
  const legacyChunk=JSON.parse(JSON.stringify(draftFile("sequence",state)));
  delete legacyChunk.content.chunks[0].locked; delete legacyChunk.content.chunks[0].instructionSource;
  const legacyLoaded=parseDraft(JSON.stringify(legacyChunk)).content.chunks[0];
  assert.equal(legacyChunk.content.chunks[0].locked,undefined);
  assert.equal(legacyChunk.content.chunks[0].instructionSource,undefined);
  assert.deepEqual([legacyLoaded.locked,legacyLoaded.instructionSource],[false,"manual"]);
});

test("Sequence drafts reject invalid outline instructions, automation, locks and instruction sources without clamping",()=>{
  const base=()=>JSON.parse(JSON.stringify({format:"h3-writer-draft",version:1,kind:"sequence",content:{...newSequence(),media:[]}}));
  const mutate=fn=>{ const value=base(); fn(value.content); return ()=>parseDraft(JSON.stringify(value)); };
  assert.doesNotThrow(()=>parseDraft(JSON.stringify(base())));
  for(const bad of [5,null,{},[],true,"x".repeat(32001)]) {
    assert.throws(mutate(content=>{content.outlineInstructions=bad;}),/outline instructions/,`outlineInstructions ${JSON.stringify(bad)?.slice(0,20)}`);
  }
  for(const bad of [null,"keep",[],5]) assert.throws(mutate(content=>{content.automation=bad;}),/automation settings/,`automation ${JSON.stringify(bad)}`);
  assert.throws(mutate(content=>{content.automation={...DEFAULT_AUTOMATION,extra:true};}),/unknown field/);
  for(const bad of ["auto","",5,null,true]) assert.throws(mutate(content=>{content.automation={structure:bad};}),/automation structure/,`structure ${JSON.stringify(bad)}`);
  for(const key of ["count","min","max"]) {
    for(const bad of [0,13,2.5,"4",true,null,-1]) {
      assert.throws(mutate(content=>{content.automation={...DEFAULT_AUTOMATION,[key]:bad};}),new RegExp(`automation ${key}`),`${key} ${JSON.stringify(bad)}`);
    }
  }
  assert.throws(mutate(content=>{content.automation={min:9,max:8};}),/range/);
  assert.throws(mutate(content=>{content.automation={min:9};}),/range/);
  assert.throws(mutate(content=>{content.automation={max:1};}),/range/);
  for(const bad of ["true",1,0,null]) assert.throws(mutate(content=>{content.automation={durations:bad};}),/automation durations/,`durations ${JSON.stringify(bad)}`);
  for(const bad of ["false",1,0,null]) assert.throws(mutate(content=>{content.automation={directions:bad};}),/automation directions/,`directions ${JSON.stringify(bad)}`);
  for(const bad of ["true",1,null,{}]) assert.throws(mutate(content=>{content.chunks[0].locked=bad;}),/chunk lock/,`locked ${JSON.stringify(bad)}`);
  for(const bad of ["ai","AI","",1,null,true]) assert.throws(mutate(content=>{content.chunks[0].instructionSource=bad;}),/instruction source/,`instructionSource ${JSON.stringify(bad)}`);
});

test("Sequence drafts reject invalid duration ranges, durations and scene directives",()=>{
  const base=()=>{ const state=newSequence(); addChunk(state); return JSON.parse(JSON.stringify({format:"h3-writer-draft",version:1,kind:"sequence",content:{...state,media:[]}})); };
  assert.doesNotThrow(()=>parseDraft(JSON.stringify(base())));
  const mutate=fn=>{ const value=base(); fn(value.content); return ()=>parseDraft(JSON.stringify(value)); };
  for(const bad of [
    {min:0,max:15},{min:1,max:16},{min:2.5,max:8},{min:9,max:3},{min:3},{min:1,max:15,extra:1},"1-15",null,
  ]) assert.throws(mutate(content=>{content.durationRange=bad;}),Error,`durationRange ${JSON.stringify(bad)}`);
  assert.throws(mutate(content=>{content.defaultDuration=16;}),/default duration/);
  assert.throws(mutate(content=>{content.durationRange={min:3,max:9};content.defaultDuration=5;content.chunks[0].duration=1;content.chunks[1].duration=5;}),/chunk duration/);
  assert.throws(mutate(content=>{content.durationRange={min:3,max:9};content.defaultDuration=5;content.chunks[0].duration=5;content.chunks[1].duration=10;}),/chunk duration/);
  assert.throws(mutate(content=>{content.chunks[1].directives=[{type:"unknown"}];}),/Unknown/);
  assert.throws(mutate(content=>{content.chunks[1].directives=[{type:"camera"},{type:"camera"}];}),/Duplicate/);
  assert.throws(mutate(content=>{content.chunks[1].directives=[{type:"camera",target:content.chunks[0].id}];}),/only type/);
  assert.throws(mutate(content=>{content.chunks[1].directives=[{type:"start_anchor",target:content.chunks[1].id}];}),/earlier/);
  assert.throws(mutate(content=>{content.chunks[1].directives=[{type:"start_anchor",target:"missing"}];}),/earlier/);
  assert.throws(mutate(content=>{content.chunks[0].directives=[{type:"start_anchor",target:content.chunks[1].id}];}),/earlier/);
  assert.throws(mutate(content=>{content.chunks[1].directives="camera";}),/list/);
  assert.throws(mutate(content=>{content.chunks[1].directives=[null];}),/object/);
  assert.throws(mutate(content=>{content.chunks[0].id=content.chunks[1].id;}),/unique/);
  const valid=base(); valid.content.chunks[1].directives=[{type:"start_anchor",target:valid.content.chunks[0].id},{type:"shots"}];
  assert.doesNotThrow(()=>parseDraft(JSON.stringify(valid)));
  const tooMany=base(),chunk=tooMany.content.chunks[0];
  tooMany.content.chunks=Array.from({length:101},(_,index)=>({...chunk,id:`chunk-${index}`,directives:[]}));
  assert.throws(()=>parseDraft(JSON.stringify(tooMany)),/1-100/);
});

test("Sequence drafts round-trip maxChunks, plan preview, locks and provenance while stripping frame anchors",()=>{
  const state=newSequence();
  state.maxChunks=40;
  state.chunks[0].instruction="Locked direction";
  state.chunks[0].instructionLocked=true;
  state.chunks[0].instructionSource="outline";
  state.chunks[0].prompt="Locked prompt";
  state.chunks[0].promptSource="ai";
  state.chunks[0].promptLocked=true;
  state.chunks[0].directives=[{type:"frame_anchor",role:"first",asset:"asset-first"},{type:"frame_anchor",role:"last",asset:"asset-last"},{type:"camera"}];
  addChunk(state);
  state.chunks[1].instruction="Second direction";
  state.chunks[1].instructionSource="manual";
  state.chunks[1].instructionLocked=false;
  state.chunks[1].prompt="Second prompt";
  state.chunks[1].promptSource="manual";
  state.chunks[1].promptLocked=false;
  state.chunks[1].directives=[{type:"start_anchor",target:state.chunks[0].id},{type:"frame_anchor",role:"first",asset:"asset-other"},{type:"shots"}];
  state.planPreview=[
    {chunkId:state.chunks[1].id,progression:"Second progression text",ending:"Second ending text"},
    {chunkId:state.chunks[0].id,progression:"First progression text",ending:"First ending text"},
  ];
  const draft=draftFile("sequence",state);
  assert.equal(draft.content.maxChunks,40);
  assert.deepEqual(draft.content.planPreview,[
    {chunkId:draft.content.chunks[1].id,progression:"Second progression text",ending:"Second ending text"},
    {chunkId:draft.content.chunks[0].id,progression:"First progression text",ending:"First ending text"},
  ]);
  assert.notEqual(draft.content.planPreview[0].chunkId,state.chunks[1].id);
  assert.deepEqual(draft.content.chunks[0].directives,[{type:"camera"}]);
  assert.deepEqual(draft.content.chunks[1].directives.map(directive=>directive.type),["start_anchor","shots"]);
  assert.equal(draft.content.chunks[1].directives[0].target,draft.content.chunks[0].id);
  assert.deepEqual(draft.content.chunks.map(chunk=>[chunk.instructionLocked,chunk.instructionSource,chunk.promptSource,chunk.promptLocked]),
    [[true,"outline","ai",true],[false,"manual","manual",false]]);
  const loaded=parseDraft(JSON.stringify(draft));
  assert.equal(loaded.content.maxChunks,40);
  assert.deepEqual(loaded.content.planPreview,[
    {chunkId:loaded.content.chunks[1].id,progression:"Second progression text",ending:"Second ending text"},
    {chunkId:loaded.content.chunks[0].id,progression:"First progression text",ending:"First ending text"},
  ]);
  assert.notEqual(loaded.content.planPreview[0].chunkId,draft.content.chunks[1].id);
  assert.deepEqual(loaded.content.chunks[0].directives,[{type:"camera"}]);
  assert.deepEqual(loaded.content.chunks[1].directives.map(directive=>directive.type),["start_anchor","shots"]);
  assert.equal(loaded.content.chunks[1].directives[0].target,loaded.content.chunks[0].id);
  assert.deepEqual(loaded.content.chunks.map(chunk=>[chunk.instructionLocked,chunk.instructionSource,chunk.promptSource,chunk.promptLocked]),
    [[true,"outline","ai",true],[false,"manual","manual",false]]);
});

test("legacy Sequence drafts without maxChunks use 24 or the chunk count",()=>{
  const legacy=count=>({format:"h3-writer-draft",version:1,kind:"sequence",content:{
    aspectRatio:"16:9",brief:"Legacy brief",instructions:"Legacy instructions",defaultDuration:10,outputFormat:"official",
    chunks:Array.from({length:count},(_,index)=>({id:`chunk-${index}`,duration:10,instruction:"",prompt:""})),
  }});
  assert.equal(parseDraft(JSON.stringify(legacy(1))).content.maxChunks,24);
  assert.equal(parseDraft(JSON.stringify(legacy(24))).content.maxChunks,24);
  assert.equal(parseDraft(JSON.stringify(legacy(25))).content.maxChunks,25);
  assert.equal(parseDraft(JSON.stringify(legacy(100))).content.maxChunks,100);
  assert.throws(()=>parseDraft(JSON.stringify(legacy(101))),/1-100/);
  const explicit=legacy(2); explicit.content.maxChunks=2;
  assert.equal(parseDraft(JSON.stringify(explicit)).content.maxChunks,2);
});

test("Sequence drafts reject invalid maxChunks, locks, provenance and plan preview without clamping",()=>{
  const base=()=>JSON.parse(JSON.stringify({format:"h3-writer-draft",version:1,kind:"sequence",content:{...newSequence(),media:[]}}));
  const twoChunks=()=>{const value=base(); value.content.chunks.push({...value.content.chunks[0],id:"chunk-two"}); return value;};
  const mutate=(value,fn)=>{fn(value.content); return ()=>parseDraft(JSON.stringify(value));};
  assert.doesNotThrow(()=>parseDraft(JSON.stringify(base())));
  for(const bad of [0,101,-1,2.5,"24",true,false,null,{},[]]) {
    assert.throws(mutate(base(),content=>{content.maxChunks=bad;}),/maximum scenes/,`maxChunks ${JSON.stringify(bad)}`);
  }
  assert.throws(mutate(twoChunks(),content=>{content.maxChunks=1;}),/maximum scenes/);
  assert.doesNotThrow(mutate(twoChunks(),content=>{content.maxChunks=2;}));
  assert.doesNotThrow(mutate(twoChunks(),content=>{content.maxChunks=100;}));
  for(const bad of ["true",1,0,null,{}]) {
    assert.throws(mutate(base(),content=>{content.chunks[0].instructionLocked=bad;}),/instruction lock/,`instructionLocked ${JSON.stringify(bad)}`);
    assert.throws(mutate(base(),content=>{content.chunks[0].promptLocked=bad;}),/prompt lock/,`promptLocked ${JSON.stringify(bad)}`);
  }
  for(const blank of ["","   ","\n\t"]) {
    assert.throws(mutate(base(),content=>{content.chunks[0].instructionLocked=true;content.chunks[0].instruction=blank;}),/instruction cannot be blank/);
    assert.throws(mutate(base(),content=>{content.chunks[0].promptLocked=true;content.chunks[0].prompt=blank;}),/prompt cannot be blank/);
  }
  assert.doesNotThrow(mutate(base(),content=>{content.chunks[0].instruction="";content.chunks[0].prompt="";content.chunks[0].instructionLocked=false;content.chunks[0].promptLocked=false;}));
  assert.doesNotThrow(mutate(base(),content=>{content.chunks[0].instruction="Locked direction";content.chunks[0].instructionLocked=true;content.chunks[0].prompt="Locked prompt";content.chunks[0].promptLocked=true;}));
  for(const bad of ["ai ","AI","","auto",1,null,true]) {
    assert.throws(mutate(base(),content=>{content.chunks[0].promptSource=bad;}),/prompt source/,`promptSource ${JSON.stringify(bad)}`);
  }
  assert.doesNotThrow(mutate(base(),content=>{content.chunks[0].promptSource="ai";content.chunks[0].prompt="Prompt";}));

  const withPreview=preview=>{const value=twoChunks(); value.content.planPreview=preview; return value;};
  for(const bad of ["x",5,{},true,[]]) {
    assert.throws(()=>parseDraft(JSON.stringify(withPreview(bad))),/plan preview/,`planPreview ${JSON.stringify(bad)}`);
  }
  assert.equal(parseDraft(JSON.stringify(withPreview(null))).content.planPreview,null);
  const absent=twoChunks(); delete absent.content.planPreview;
  assert.equal(parseDraft(JSON.stringify(absent)).content.planPreview,null);
  for(const bad of [null,"x",5,[],{}]) {
    assert.throws(()=>parseDraft(JSON.stringify(withPreview([bad]))),/plan preview/,`plan preview item ${JSON.stringify(bad)}`);
  }
  const mutatePreview=fn=>{const value=twoChunks(); fn(value.content,value.content.chunks); return ()=>parseDraft(JSON.stringify(value));};
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:first.id,progression:"Grow"}];}),/plan preview/);
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:first.id,progression:"Grow",ending:"Rest",extra:true}];}),/plan preview/);
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:first.id,progression:"Grow",ending:"Rest",other:null}];}),/plan preview/);
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:"missing",progression:"Grow",ending:"Rest"}];}),/chunk id/);
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:"",progression:"Grow",ending:"Rest"}];}),/chunk id/);
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:5,progression:"Grow",ending:"Rest"}];}),/chunk id/);
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:null,progression:"Grow",ending:"Rest"}];}),/chunk id/);
  assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:first.id,progression:"Grow",ending:"Rest"},{chunkId:first.id,progression:"Again",ending:"Again"}];}),/duplicate/);
  for(const key of ["progression","ending"]) {
    for(const bad of ["","   ",5,null,true,{}]) {
      assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:first.id,progression:"Grow",ending:"Rest",[key]:bad}];}),/plan preview/,`plan preview ${key} ${JSON.stringify(bad)}`);
    }
    assert.throws(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:first.id,progression:"Grow",ending:"Rest",[key]:"x".repeat(4001)}];}),/4000/,`plan preview ${key} oversized`);
  }
  assert.doesNotThrow(mutatePreview((content,[first])=>{content.planPreview=[{chunkId:first.id,progression:"x".repeat(4000),ending:"   padded   "}];}));
});

test("Sequence drafts validate frame anchors then omit them from exported and imported drafts",()=>{
  const state=newSequence(); addChunk(state);
  state.chunks[0].directives=[{type:"frame_anchor",role:"first",asset:"asset-first"},{type:"camera"}];
  state.chunks[1].directives=[{type:"start_anchor",target:state.chunks[0].id},{type:"frame_anchor",role:"last",asset:"asset-last"},{type:"end_hold"}];
  const exported=draftFile("sequence",state);
  assert.deepEqual(exported.content.chunks[0].directives,[{type:"camera"}]);
  assert.deepEqual(exported.content.chunks[1].directives.map(directive=>directive.type),["start_anchor","end_hold"]);
  assert.equal(exported.content.chunks[1].directives[0].target,exported.content.chunks[0].id);
  const raw=JSON.parse(JSON.stringify({format:"h3-writer-draft",version:1,kind:"sequence",content:{...state,media:[]}}));
  const imported=parseDraft(JSON.stringify(raw));
  assert.deepEqual(imported.content.chunks[0].directives,[{type:"camera"}]);
  assert.deepEqual(imported.content.chunks[1].directives.map(directive=>directive.type),["start_anchor","end_hold"]);
  assert.equal(imported.content.chunks[1].directives[0].target,imported.content.chunks[0].id);
  assert.equal(JSON.stringify(raw).includes("frame_anchor"),true);
  assert.equal(JSON.stringify(exported).includes("frame_anchor"),false);
  const rawDraft=directives=>{const value=newSequence(); value.chunks[0].directives=directives; return {format:"h3-writer-draft",version:1,kind:"sequence",content:{...value,media:[]}};};
  for(const [directives,pattern] of [
    [[{type:"frame_anchor",role:"first",asset:"asset-first"},{type:"frame_anchor",role:"first",asset:"asset-two"}],/Duplicate frame_anchor/],
    [[{type:"frame_anchor",role:"middle",asset:"asset-first"}],/frame_anchor role/],
    [[{type:"frame_anchor",role:"first",asset:""}],/frame_anchor directive needs a media asset id/],
    [[{type:"frame_anchor",role:"first"}],/frame_anchor/],
    [[{type:"frame_anchor",role:"first",asset:"asset-first",extra:1}],/frame_anchor/],
  ]) assert.throws(()=>parseDraft(JSON.stringify(rawDraft(directives))),pattern,JSON.stringify(directives));
  assert.doesNotThrow(()=>parseDraft(JSON.stringify(rawDraft([{type:"frame_anchor",role:"first",asset:"asset-first"}]))));
});

test("Sequence drafts round-trip duration targets and auto-apply without carrying a template library",()=>{
  const state=newSequence();
  state.automation={...DEFAULT_AUTOMATION,totalSeconds:30,autoApply:true};
  const draft=draftFile("sequence",state);
  assert.equal(draft.content.automation.totalSeconds,30);
  assert.equal(draft.content.automation.autoApply,true);
  const loaded=parseDraft(JSON.stringify(draft));
  assert.equal(loaded.content.automation.totalSeconds,30);
  assert.equal(loaded.content.automation.autoApply,true);
  const partial=value=>draftFile("sequence",{...newSequence(),automation:value}).content.automation;
  for(const automation of [partial({}),partial({structure:"exact",count:7})]) {
    assert.equal(automation.totalSeconds,null);
    assert.equal(automation.autoApply,false);
  }
  const base=()=>JSON.parse(JSON.stringify({format:"h3-writer-draft",version:1,kind:"sequence",content:{...newSequence(),media:[]}}));
  const mutate=fn=>{ const value=base(); fn(value.content); return ()=>parseDraft(JSON.stringify(value)); };
  for(const bad of [0,1501,1.5,"10",true,-5]) {
    assert.throws(mutate(content=>{content.automation={...DEFAULT_AUTOMATION,totalSeconds:bad};}),/automation totalSeconds/,`totalSeconds ${JSON.stringify(bad)}`);
  }
  for(const bad of ["true",1,0,null]) {
    assert.throws(mutate(content=>{content.automation={...DEFAULT_AUTOMATION,autoApply:bad};}),/automation autoApply/,`autoApply ${JSON.stringify(bad)}`);
  }
  assert.doesNotThrow(mutate(content=>{content.automation={...DEFAULT_AUTOMATION,totalSeconds:1500,autoApply:true};}));
  const exported=draftFile("sequence",{...state,templates:[{id:"custom-one",name:"Lantern story"}]});
  assert.equal(Object.hasOwn(exported,"templates"),false);
  assert.equal(Object.hasOwn(exported.content,"templates"),false);
  assert.equal(JSON.stringify(exported).includes('"templates"'),false);
  const single=draftFile("single",{mode:"Reference",aspectRatio:"16:9",duration:10,brief:"Brief",prompt:"Prompt",instructions:null,templates:[{id:"custom-one"}]});
  assert.equal(Object.hasOwn(single,"templates"),false);
  assert.equal(Object.hasOwn(single.content,"templates"),false);
});
