/*
 * Fase 14.4 — Worker sperimentale: nessuna integrazione AI o chiave API.
 * Anche se distribuito per errore, SERVICE_MODE=disabled blocca /api/assist.
 * Richieste abilitate SOLO dopo Access + rate limit + revisione configurazione.
 */
// Deployment retrigger 2026-11-16: no runtime changes; all experimental AI gates remain OFF.
import {verifyWorkerAccess} from './access.mjs';
import {evaluateSafety} from './policy.mjs';
import {testPage, testRunner} from './test-page.mjs';
import {servePilot} from './pilot.mjs';
import {auditCanonicalKnowledge,canonicalKnowledgeStatus} from './canonical-knowledge.mjs';
import {auditReviewLedger} from './review-ledger.mjs';
import {CANONICAL_KNOWLEDGE} from './canonical-knowledge.mjs';
import {filterLabAnswer,filterLabReady} from './filter-lab.mjs';
import {filterLabPage,filterLabClient} from './filter-lab-ui.mjs';
import {serveM4Probe} from './m4-probe-route.mjs';
import {serveChatLab} from './m4-chat-lab.mjs';
import {serveFreeLab} from './m4-free-chat.mjs';
import {serveApprovedVoiceBridge} from './m456-approved-voice-bridge.mjs';
import {serveSemanticPaper} from './m458-semantic-intent.mjs';

const MAX_BODY_BYTES = 2048;
const MAX_QUESTION_CHARS = 500;
const baseHeaders = {
  'Content-Type':'application/json; charset=utf-8',
  'Cache-Control':'no-store, max-age=0',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'X-Robots-Tag':'noindex, nofollow',
  'Vary':'Origin'
};
function respond(status, data, origin = null) {
  const headers = {...baseHeaders};
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(JSON.stringify(data), {status,headers});
}
function error(status, code, origin = null) {
  return respond(status, {ok:false,code,aiEnabled:false}, origin);
}
async function readLimitedJson(request) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(request.headers.get('content-type') || ''))
    return {error:'UNSUPPORTED_CONTENT_TYPE'};
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return {error:'BODY_TOO_LARGE'};
  const reader = request.body?.getReader();
  if (!reader) return {error:'BAD_BODY'};
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        return {error:'BODY_TOO_LARGE'};
      }
      chunks.push(value);
    }
    const buffer = new Uint8Array(length);
    let offset=0;
    for (const chunk of chunks) {buffer.set(chunk, offset);offset += chunk.length;}
    const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(buffer));
    if (data === null || Array.isArray(data) || typeof data !== 'object') return {error:'BAD_BODY'};
    const keys = Object.keys(data);
    if (!keys.length || keys.some(k=>!['question','operationId'].includes(k))) return {error:'BAD_BODY'};
    if (typeof data.question !== 'string' ||
      !data.question.trim() || data.question.length > MAX_QUESTION_CHARS ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(data.question)) return {error:'BAD_QUESTION'};
    if (data.operationId !== undefined &&
      (!Number.isInteger(data.operationId) || data.operationId < 1 || data.operationId > 8))
      return {error:'BAD_OPERATION'};
    return {data:{question:data.question, operationId:data.operationId ?? null}};
  } catch (_) {
    return {error:'BAD_BODY'};
  } finally {
    try {reader.releaseLock();} catch (_) {}
  }
}
const worker = {
  async fetch(request, env = {}, ctx = {}) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return respond(200, {ok:true,service:'tagliando-ai-gateway',
        stage:'14.4',aiEnabled:false,modelRequests:0});
    }
    // Diagnostic endpoint: verifies the signed Access assertion inside the Worker.
    // Does not disclose tokens, identities, email or Access configuration.
    // Intentionally independent from SERVICE_MODE so AI stays disabled.
    if (url.pathname === '/api/auth-check') {
      if (request.method !== 'GET') return error(405,'METHOD_NOT_ALLOWED');
      try {
        await verifyWorkerAccess(request, env, ctx);
      } catch (_) {
        return error(401,'ACCESS_VERIFICATION_FAILED');
      }
      return respond(200, {ok:true, accessVerified:true,
        aiEnabled:false, modelRequests:0, sessionChanged:false});
    }
    // Fase 14.9 — Metadati di sola lettura. Non espone procedure né istruzioni.
    if (url.pathname === '/api/knowledge-status') {
      if (request.method !== 'GET') return error(405,'METHOD_NOT_ALLOWED');
      if (env.SERVICE_MODE !== 'guarded') return error(503,'SERVICE_DISABLED');
      try { await verifyWorkerAccess(request,env,ctx); }
      catch (_) { return error(401,'UNAUTHORIZED'); }
      try { return respond(200,{ok:true,...canonicalKnowledgeStatus()}); }
      catch (_) { return error(503,'KNOWLEDGE_INVALID'); }
    }
    // M3 — laboratorio filtro aria, Access-protetto e NON collegato ad AI.
    // Non altera /api/assist né la PWA pubblica, non espone dati senza Access.
    if (url.pathname === '/lab/filtro-aria' ||
        url.pathname === '/lab/filtro-aria/' ||
        url.pathname === '/lab/filtro-aria/client.js') {
      if(request.method!=='GET')return error(405,'METHOD_NOT_ALLOWED');
      if(env.SERVICE_MODE!=='guarded')return error(503,'SERVICE_DISABLED');
      if(url.origin!=='https://tagliando-ai-staging.maico-gua.workers.dev' ||
         env.SELF_TEST_ORIGIN!==url.origin)return error(403,'TEST_ORIGIN_DENIED');
      try{await verifyWorkerAccess(request,env,ctx);}catch(_){return error(401,'UNAUTHORIZED');}
      if(!filterLabReady())return error(503,'KNOWLEDGE_INVALID');
      const js=url.pathname.endsWith('client.js');
      return new Response(js?filterLabClient:filterLabPage,{status:200,headers:{
        ...baseHeaders,'Content-Type':js?'application/javascript; charset=utf-8':'text/html; charset=utf-8',
        'X-Frame-Options':'DENY',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      }});
    }
    if(url.pathname==='/api/lab/filtro-aria'){
      if(request.method!=='POST')return error(405,'METHOD_NOT_ALLOWED');
      if(env.SERVICE_MODE!=='guarded')return error(503,'SERVICE_DISABLED');
      if(url.origin!=='https://tagliando-ai-staging.maico-gua.workers.dev' ||
         env.SELF_TEST_ORIGIN!==url.origin ||
         request.headers.get('origin')!==url.origin)return error(403,'TEST_ORIGIN_DENIED');
      let actor;
      try{actor=await verifyWorkerAccess(request,env,ctx,true);}catch(_){return error(401,'UNAUTHORIZED');}
      if(!env.API_LIMITER || typeof env.API_LIMITER.limit!=='function')
        return error(503,'RATE_LIMITER_REQUIRED');
      let limit;
      try{limit=await env.API_LIMITER.limit({key:'filterlab:'+actor.sub});}
      catch(_){return error(503,'RATE_LIMITER_UNAVAILABLE');}
      if(limit?.success!==true)return error(429,'RATE_LIMITED');
      if(!/^application\/json(?:\s*;.*)?$/i.test(request.headers.get('content-type')||''))
        return error(415,'UNSUPPORTED_CONTENT_TYPE');
      // Stream-guard: never allocate arbitrary-sized user input.
      const reader=request.body?.getReader();
      if(!reader)return error(400,'BAD_BODY');
      const chunks=[];let total=0;
      try{
        while(true){
          const next=await reader.read();
          if(next.done)break;
          total+=next.value.byteLength;
          if(total>1700){await reader.cancel();return error(413,'BODY_TOO_LARGE');}
          chunks.push(next.value);
        }
      }catch(_){return error(400,'BAD_BODY');}
      finally{try{reader.releaseLock();}catch(_){}}
      let payload;
      try{
        const bytes=new Uint8Array(total);let offset=0;
        for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
        payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      }catch(_){return error(400,'BAD_BODY');}
      const answer=filterLabAnswer(payload);
      const {httpStatus,...result}=answer;
      return respond(httpStatus??503,result);
    }

    // M4.5.6 — existing PWA pilot, isolated single approved spoken response.
    // Always Access-protected, strictly staging, no model or session mutation.
    if(url.pathname==='/api/lab/voice-bridge')
      return serveApprovedVoiceBridge(request,env,ctx,verifyWorkerAccess);

    // M4.5.8: semantic INTENT pilot, independent OFF+expiry, Access protected;
    // the model sees only the user's question, never KB nor technical answers.
    if(url.pathname==='/api/lab/semantic-paper')
      return serveSemanticPaper(request,env,ctx,verifyWorkerAccess);

    // M4.2.2: fixed staged AI experiment, separately gated and read-only.
    // No arbitrary user question; no changes to /api/assist or public PWA.
    if (url.pathname==='/lab/ai-probe'||url.pathname==='/lab/ai-probe/'||
        url.pathname==='/lab/ai-probe/client.js'||url.pathname==='/api/lab/ai-probe')
      return serveM4Probe(request,env,ctx,verifyWorkerAccess);

    // M4.3 — isolated read-only conversational test; public /api/assist unchanged.
    if (url.pathname==='/lab/ai-chat'||url.pathname==='/lab/ai-chat/'||
        url.pathname==='/lab/ai-chat/client.js'||url.pathname==='/api/lab/ai-chat')
      return serveChatLab(request,env,ctx,verifyWorkerAccess);

    // M4.4: free-form Italian conversation, Access only and nontechnical;
    // AI_FREE_MODE stays OFF, without changes to public PWA or /api/assist.
    if (url.pathname==='/lab/ai-free'||url.pathname==='/lab/ai-free/'||
        url.pathname==='/lab/ai-free/client.js'||url.pathname==='/api/lab/ai-free')
      return serveFreeLab(request,env,ctx,verifyWorkerAccess);

    // Fase 14.7 — PWA snapshot isolated behind Access on the same origin.
    // No changes to the public PWA, existing API, or voice command handlers.
    if (url.pathname === '/pilot' || url.pathname.startsWith('/pilot/'))
      return servePilot(request, env, ctx, verifyWorkerAccess);

    // Same-origin staging console, never reachable without signed Access identity.
    // Not an API bypass: it can only call the ordinary guarded /api/assist route.
    if (url.pathname === '/test' || url.pathname === '/test/runner.js') {
      if (request.method !== 'GET') return error(405,'METHOD_NOT_ALLOWED');
      if (env.SERVICE_MODE !== 'guarded') return error(503,'SERVICE_DISABLED');
      if (env.SELF_TEST_ORIGIN !== url.origin ||
          env.SELF_TEST_ORIGIN !== 'https://tagliando-ai-staging.maico-gua.workers.dev')
        return error(403,'TEST_ORIGIN_DENIED');
      try { await verifyWorkerAccess(request,env,ctx); }
      catch (_) { return error(401,'UNAUTHORIZED'); }
      const js=url.pathname === '/test/runner.js';
      return new Response(js ? testRunner : testPage, {
        status:200,
        headers:{...baseHeaders,
          'Content-Type':js?'application/javascript; charset=utf-8':'text/html; charset=utf-8',
          'X-Frame-Options':'DENY',
          'Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        }
      });
    }
    if (url.pathname !== '/api/assist') return error(404,'NOT_FOUND');
    if (!['POST','OPTIONS'].includes(request.method)) return error(405,'METHOD_NOT_ALLOWED');

    // Origin is NOT authentication. It only reduces cross-site browser exposure.
    const origin = request.headers.get('origin');
    const configuredApp = env.ALLOWED_ORIGIN === 'https://lupus227.github.io';
    const appOrigin = configuredApp && origin === env.ALLOWED_ORIGIN;
    // The Access-protected test console may submit same-origin POST requests.
    // Never accept a self-test origin derived from arbitrary Host/Origin headers.
    const selfTestOrigin = env.SERVICE_MODE === 'guarded' &&
      env.SELF_TEST_ORIGIN === 'https://tagliando-ai-staging.maico-gua.workers.dev' &&
      env.SELF_TEST_ORIGIN === url.origin && origin === url.origin;
    if (!configuredApp || !(appOrigin || selfTestOrigin))
      return error(403,'ORIGIN_DENIED');
    if (request.method === 'OPTIONS') {
      const headers = {...baseHeaders,'Access-Control-Allow-Origin':origin,
        'Access-Control-Allow-Methods':'POST, OPTIONS',
        'Access-Control-Allow-Headers':'Content-Type',
        'Access-Control-Max-Age':'300'};
      return new Response(null, {status:204,headers});
    }
    if (env.SERVICE_MODE !== 'guarded') return error(503,'SERVICE_DISABLED',origin);
    let actor;
    try {
      actor = await verifyWorkerAccess(request, env, ctx, true);
    } catch (_) {
      return error(401,'UNAUTHORIZED',origin);
    }
    // Fail closed without a configured per-actor limiter. This limiter is approximate,
    // NOT a strict global cost budget. No upstream AI calls exist in this version.
    if (!env.API_LIMITER || typeof env.API_LIMITER.limit !== 'function')
      return error(503,'RATE_LIMITER_REQUIRED',origin);
    let limited;
    try {limited = await env.API_LIMITER.limit({key: 'assist:' + actor.sub});}
    catch (_) {return error(503,'RATE_LIMITER_UNAVAILABLE',origin);}
    if (!limited || limited.success !== true) return error(429,'RATE_LIMITED',origin);

    const body = await readLimitedJson(request);
    if (body.error) return error(body.error === 'BODY_TOO_LARGE' ? 413 : 400,body.error,origin);
    // Un catalogo non coerente blocca tutte le risposte prima della policy.
    if (!auditCanonicalKnowledge().ok || !auditReviewLedger(CANONICAL_KNOWLEDGE).ok)
      return error(503,'KNOWLEDGE_INVALID',origin);
    const result = evaluateSafety(body.data.question);
    const status = result.decision === 'PENDING_VALIDATION' ? 503 : 200;
    return respond(status,{ok:status === 200,decision:result.decision,
      message:result.message,operationId:body.data.operationId,
      aiEnabled:false,canGenerate:false,sessionChanged:false,
      references:[]},origin);
  }
};
export {SemanticPaperBudget} from './semantic-paper-budget.mjs';
export default worker;
