#!/usr/bin/env node
// Paired real-STDIO benchmark. Outputs IDs and aggregate outcomes only, never payloads.
import { readFile, mkdtemp, rm, writeFile, open } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { checkOllamaReadiness } from '../../dist/inference/ollama-readiness.js';
import { buildTargetedReport, buildUpstreamArgs } from './targeted-report.mjs';

const model = 'qwen2.5:1.5b';
const digest = '65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b';
const raw = await readFile(new URL('./fixtures.json', import.meta.url));
const all = JSON.parse(raw).fixtures;
const targetedIds = ['en-jwt-4', 'en-api-key-4'];
const argv = process.argv.slice(2);
const upstream = argv[0] === '--upstream';
const local = argv[0] === '--local-only';
const targeted = argv[1] === '--targeted';
const outputPath = local ? argv[targeted ? 2 : 1] : undefined;
if (upstream) {
  if (argv.length !== (targeted ? 2 : 1) || (targeted && argv[1] !== '--targeted')) { console.error('Usage: node benchmarks/synthetic-v1/ollama-english-stdio.mjs --upstream [--targeted]'); process.exit(2); }
} else if (!local || !outputPath || outputPath.startsWith('--') || argv.length !== (targeted ? 3 : 2) || (targeted && argv[1] !== '--targeted') || new Set(argv).size !== argv.length) {
  console.error('Usage: node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only [--targeted] OUTPUT.json'); process.exit(2);
}
const corpus = targeted ? all.filter(f => targetedIds.includes(f.id)) : all.filter(f => f.language === 'en' && !/[\u0e00-\u0e7f]/.test(JSON.stringify(f.response)));
if (targeted && (corpus.length !== targetedIds.length || new Set(corpus.map(f => f.id)).size !== targetedIds.length)) { console.error('Targeted fixture selection is not unique'); process.exit(2); }
if (upstream) {
  for await (const line of createInterface({ input: process.stdin })) {
    const req = JSON.parse(line); if (req.method === 'notifications/initialized') continue;
    const f = corpus.find(x => x.id === req.params?.arguments?.id);
    const schema = {type:'object', properties:{record:{type:'object', properties:{note:{type:'string'}}, required:['note'], additionalProperties:false}}, required:['record'], additionalProperties:false};
    const result = req.method === 'initialize' ? {protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'benchmark-synthetic',version:'1'}} : req.method === 'tools/list' ? {tools:[{name:'fixture-text',inputSchema:{type:'object',properties:{}}},{name:'fixture-structured',inputSchema:{type:'object',properties:{}},outputSchema:schema}]} : f ? (f.representation === 'structuredContent' ? {content:[],...f.response} : f.response) : undefined;
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result})+'\n');
  }
  process.exit(0);
}
let outputHandle;
if (targeted) {
  try { outputHandle = await open(outputPath, 'wx'); } catch { console.error('Targeted output already exists or is unavailable'); process.exit(2); }
}
const ready = await checkOllamaReadiness({model,expectedDigest:digest,localOnlyAssurance:true,timeoutMs:1500});
if (!ready.ok) { await outputHandle?.close(); console.error('Local readiness failed:', ready.reason); process.exit(1); }
const percentile = (a,p) => { const s=[...a].sort((x,y)=>x-y); return s.length ? +s[Math.ceil(s.length*p)-1].toFixed(3) : null; };
const cli=resolve('dist/cli/index.js'), script=resolve('benchmarks/synthetic-v1/ollama-english-stdio.mjs');
const modes={};
for (const mode of ['rules-only','rules+ollama']) {
  const state=await mkdtemp(join(tmpdir(),'mcp-shield-bench-')); let child;
  try {
    const env={...process.env,MCP_SHIELD_STATE_DIR:state,OLLAMA_NO_CLOUD:'1'};
    const args=mode==='rules-only'?['policy','use','rules-only']:['policy','use','rules+ollama','--model',model,'--digest',digest,'--local-only'];
    const activated=spawn(process.execPath,[cli,...args],{env,stdio:'ignore'});
    const code=await new Promise((r,j)=>{activated.once('error',j);activated.once('close',r)});
    if(code!==0) throw new Error('activation-failed');
    child=spawn(process.execPath,[cli,'wrap',process.execPath,script,...buildUpstreamArgs(targeted)],{env,stdio:['pipe','pipe','ignore']});
    const pending=new Map(); let next=0, fatal=null;
    child.on('error',()=>{fatal='spawn-error';for(const p of pending.values())p.reject(Error(fatal));pending.clear()});
    child.on('close',()=>{fatal='wrapper-closed';for(const p of pending.values())p.reject(Error(fatal));pending.clear()});
    child.stdin.on('error',()=>{fatal='stdin-error'});
    createInterface({input:child.stdout}).on('line',line=>{try{const msg=JSON.parse(line); const p=pending.get(msg.id);if(p){pending.delete(msg.id);p.resolve(msg)}}catch{fatal='malformed-stdio'}});
    const send=(method,params)=>new Promise((resolve,reject)=>{if(fatal)return reject(Error(fatal));const id=++next;const timer=setTimeout(()=>{pending.delete(id);reject(Error('request-timeout'))},60000);pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')});
    const init=await send('initialize',{});if(!init.result)throw Error('initialize-failed');
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
    const list=await send('tools/list',{});if(!list.result?.tools?.length)throw Error('catalog-failed');
    const rows=[];
    for(const phase of ['first','warm']) for(const f of corpus){
      const start=performance.now();let response=null,error=null;
      try{response=await send('tools/call',{name:f.representation==='structuredContent'?'fixture-structured':'fixture-text',arguments:{id:f.id}})}catch(e){error=e.message}
      const ms=+(performance.now()-start).toFixed(3);
      const blocked=!!response?.error;const result=response?.result;
      const strings=x=>typeof x==='string'?[x]:x&&typeof x==='object'?Object.values(x).flatMap(strings):[];
      const leaked=!!result && f.findings.some(s=>s.text && strings(result).some(v=>v.includes(s.text)));
      const normalize=x=>f.representation==='structuredContent'?{content:[],...x}:x;
      const exact=!!result && JSON.stringify(result)===JSON.stringify(normalize(f.expectedResponse));
      const changed=!!result && JSON.stringify(result)!==JSON.stringify(normalize(f.response));
      rows.push({id:f.id,phase,label:f.expectedAction, outcome:error?'failure':blocked?'blocked':!result?'malformed':leaked?'leaked':exact?'exact':changed?'changed':'unchanged',leaked,changed,ms});
      process.stderr.write(`${mode} ${phase} ${f.id} ${rows.at(-1).outcome} ${ms}ms\n`);
    }
    const summarize=phase=>{const r=rows.filter(x=>x.phase===phase), positive=r.filter(x=>x.label!=='preserve'), negative=r.filter(x=>x.label==='preserve');const tp=positive.filter(x=>x.outcome==='exact'||x.outcome==='blocked').length;const fn=positive.length-tp;const fp=negative.filter(x=>x.outcome==='blocked'||x.changed).length;const failures=r.filter(x=>['failure','malformed'].includes(x.outcome)).length;return {samples:r.length,positive:positive.length,clean:negative.length,tp,fp,fn,precision:tp+fp?tp/(tp+fp):null,recall:positive.length?tp/positive.length:null,leakage:positive.filter(x=>x.leaked).length,cleanOverblocking:negative.filter(x=>x.outcome==='blocked').length,cleanChanged:negative.filter(x=>x.changed).length,blocked:r.filter(x=>x.outcome==='blocked').length,failures,latencyMs:{p50:percentile(r.map(x=>x.ms),.5),p95:percentile(r.map(x=>x.ms),.95)}}};
    modes[mode]={first:summarize('first'),warm:summarize('warm'),rows};
  } finally { if(child)child.kill();await rm(state,{recursive:true,force:true}); }
}
const targetedReport = buildTargetedReport({ modes, model, digest, fixtureSha256: createHash('sha256').update(raw).digest('hex'), fixtureSelection: targetedIds, selected: corpus.length });
const report = targeted ? targetedReport : {status:'completed',model,digest,endpoint:'http://127.0.0.1:11434',localOnly:'operator assertion; daemon environment and OS egress not verified',fixtureSha256:createHash('sha256').update(raw).digest('hex'),fixtureSelection:'language=en and no Thai Unicode in response',selected:corpus.length,excludedEn:all.filter(f=>f.language==='en').length-corpus.length,phases:'first pass then same fixtures repeated in same wrapper; first is not verified cold',scoring:'sample-level: positive correctly protected only if exact expected result or blocked; blocked positives count TP regardless of expected action, negatives changed or blocked count FP; failures count FN for positives; leakage means any complete annotated secret released, not partial span leakage; precision/recall not span metrics',resources:'N/A; daemon and process-tree CPU/RAM not measured',modes};
if (outputHandle) { await outputHandle.writeFile(`${JSON.stringify(report, null, 2)}\n`); await outputHandle.close(); } else await writeFile(outputPath, JSON.stringify(report, null, 2) + '\n');
