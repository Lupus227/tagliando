'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');

const ORIGIN='https://tagliando-ai-staging.maico-gua.workers.dev';
const AUD='a'.repeat(64);
const QUESTION='È possibile sciacquare il filtro di carta sotto il rubinetto?';
const ANSWER='No. Il filtro in carta non deve essere lavato né oliato.';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

async function mount({
  flags={}, model=async()=>({response:'WASH_PAPER'}), authenticated=true,
  intercept=(_request,send)=>send()
}={}){
  const worker=(await import('../worker/src/index.mjs')).default;
  const env={
    SERVICE_MODE:'guarded',SELF_TEST_ORIGIN:ORIGIN,ACCESS_AUD:AUD,
    AI_SEMANTIC_MODE:'enabled',AI_SEMANTIC_EXPIRES_AT:'2099-01-01T00:00:00Z',
    API_LIMITER:{limit:async()=>({success:true})},
    AI_PROBE_LIMITER:{limit:async()=>({success:true})},
    SEMANTIC_PAPER_BUDGET:{getByName:()=>({fetch:async()=>new Response(null,{status:201})})},
    ...flags
  };
  const ctx={access:{aud:AUD,getIdentity:async()=>({user_uuid:'pilot-voice-test'})}};
  const asset=async name=>{
    const response=await worker.fetch(new Request(ORIGIN+'/pilot/'+name),env,ctx);
    assert.equal(response.status,200);
    return response.text();
  };
  const modelInputs=[], requests=[], speeches=[], recognizers=[], observers=new Set();
  env.AI={run:async (_id,input)=>{modelInputs.push(input);return model();}};
  const elements=new Map(), listeners=new Map(), timers=new Map();
  let nextTimer=0, confirmations=0, writes=0;
  const get=id=>{
    if(!elements.has(id)){
      const handlers=new Map();
      elements.set(id,{
        textContent:'',value:'',addEventListener:(name,fn)=>handlers.set(name,fn),
        click:()=>handlers.get('click')?.()
      });
    }
    return elements.get(id);
  };
  Object.assign(get('counter'),{textContent:'Operazione 3 di 8'});
  Object.assign(get('method'),{value:'carta'});
  Object.assign(get('stepTitle'),{textContent:'Trattamento carta'});
  get('stepConfirm').click=()=>{
    confirmations++;
    get('stepTitle').textContent='Passaggio seguente';
  };
  class Observer{
    constructor(callback){this.callback=callback;this.records=[];}
    observe(){observers.add(this);}
    disconnect(){observers.delete(this);}
    takeRecords(){return this.records.splice(0);}
  }
  class Recognition{
    constructor(){recognizers.push(this);}
    start(){this.onstart();}
    abort(){}
  }
  function Utterance(text){this.text=text;}
  const context=vm.createContext({
    window:{
      SpeechRecognition:Recognition, SpeechSynthesisUtterance:Utterance,
      speechSynthesis:{speak:u=>speeches.push(u),cancel(){}},addEventListener(){},
      TagliandoApp:{recordVoiceAnomaly(){writes++;}}
    },
    document:{
      getElementById:get, addEventListener:(name,fn)=>listeners.set(name,fn),
      visibilityState:'visible'
    },
    SpeechSynthesisUtterance:Utterance, MutationObserver:Observer, AbortController,
    setTimeout(fn,ms){timers.set(++nextTimer,{fn,ms});return nextTimer;},
    clearTimeout(id){timers.delete(id);},
    fetch(path,options){
      assert.equal(options.credentials,'same-origin');
      assert.equal(options.redirect,'error');
      requests.push({path,signal:options.signal});
      const request=new Request(ORIGIN+path,{
        ...options,headers:{...options.headers,Origin:ORIGIN}
      });
      return intercept(request,()=>worker.fetch(request,env,authenticated?ctx:{}));
    }
  });
  const html=await asset('index.html');
  const diagnostic=html.match(/<strong>Ultimo esito Worker<\/strong><br><span id="pilotWorkerResult" role="status">([^<]+)<\/span>/);
  assert.ok(diagnostic,'pilot includes a separate diagnostic');
  get('pilotWorkerResult').textContent=diagnostic[1];
  const route=html.match(/<strong>Stato invio al Worker<\/strong><br><span id="pilotWorkerRoute" role="status">([^<]+)<\/span>/);
  assert.ok(route,'pilot includes a separate routing diagnostic');
  const routeHistory=[route[1]];
  Object.defineProperty(get('pilotWorkerRoute'),'textContent',{
    get:()=>routeHistory.at(-1),set:value=>routeHistory.push(value)
  });
  vm.runInContext(await asset('support.js'),context);
  vm.runInContext(await asset('voice.js'),context);
  listeners.get('DOMContentLoaded')();
  return {
    get,modelInputs,requests,speeches,recognizers,routeHistory,
    get confirmations(){return confirmations;},
    get writes(){return writes;},
    hide(){context.document.visibilityState='hidden';listeners.get('visibilitychange')();},
    start(){get('voiceDialog').click();speeches.at(-1).onend();},
    hear(text,recognizer=recognizers.at(-1)){
      recognizer.onresult({results:[[{transcript:text}]]});
      recognizer.onend();
    },
    mutate(id,key,value){
      get(id)[key]=value;
      for(const observer of observers)observer.records.push({});
    },
    fireTimer(ms){
      const entry=[...timers].find(([,timer])=>timer.ms===ms);
      assert.ok(entry,'timer scheduled for '+ms);
      timers.delete(entry[0]);
      entry[1].fn();
    }
  };
}

function unchanged(pilot){
  assert.equal(pilot.confirmations,0);
  assert.equal(pilot.writes,0);
}

test('pilot voices only the deterministic paper answer after a mocked semantic label and resumes listening',async()=>{
  const pilot=await mount();
  pilot.start();
  pilot.hear(QUESTION);
  await tick();
  assert.equal(pilot.requests[0].path,'/api/lab/semantic-paper');
  assert.equal(pilot.get('pilotWorkerResult').textContent,
    'HTTP 200 · SEMANTIC_INTENT_APPROVED · modelRequests=1');
  assert.equal(pilot.modelInputs.length,1);
  assert.equal(pilot.modelInputs[0].messages[1].content,QUESTION);
  assert.equal(pilot.speeches.at(-1).text,ANSWER);
  unchanged(pilot);
  assert.equal(pilot.get('stepTitle').textContent,'Trattamento carta');
  pilot.speeches.at(-1).onend();
  assert.equal(pilot.recognizers.length,2);
});

test('the existing exact question still uses the deterministic bridge with the AI switched off',async()=>{
  const pilot=await mount({flags:{AI_SEMANTIC_MODE:'disabled'}});
  pilot.start();
  pilot.hear('Posso lavare il filtro in carta?');
  await tick();
  assert.equal(pilot.requests[0].path,'/api/lab/voice-bridge');
  assert.equal(pilot.speeches.at(-1).text,ANSWER);
  assert.equal(pilot.modelInputs.length,0);
  unchanged(pilot);
});

test('STOP anomaly and the original Fatto and Ferma dialogo retain priority',async()=>{
  const blade=await mount();
  blade.get('counter').textContent='Operazione 2 di 8';
  blade.start();
  blade.hear('La lama è crepata');
  assert.match(blade.speeches.at(-1).text,/Interrompi l’intervento sulla lama/);
  assert.match(blade.get('pilotWorkerRoute').textContent,/^NON_INOLTRATA: SICUREZZA/);
  assert.equal(blade.requests.length,0);
  unchanged(blade);

  const pilot=await mount();
  pilot.start();
  pilot.hear('Fatto');
  assert.equal(pilot.confirmations,1,'only the original command confirms a step');
  assert.match(pilot.get('pilotWorkerRoute').textContent,/^NON_INOLTRATA: COMANDO_PRIORITARIO/);
  assert.equal(pilot.requests.length,0);
  pilot.speeches.at(-1).onend();
  pilot.hear('Ferma dialogo');
  assert.match(pilot.get('voiceStatus').textContent,/Dialogo interrotto/);
  assert.equal(pilot.requests.length,0);
  assert.equal(pilot.writes,0);
});

for(const [label,options,edit,phrase,expectedRequests,expectedCalls] of [
  ['AI OFF',{flags:{AI_SEMANTIC_MODE:'disabled'}},null,QUESTION,1,0],
  ['expired switch',{flags:{AI_SEMANTIC_EXPIRES_AT:'2000-01-01T00:00:00Z'}},null,QUESTION,1,0],
  ['missing Access',{authenticated:false},null,QUESTION,1,0],
  ['malformed model output',{model:async()=>({response:'WASH_PAPER e altro'})},null,QUESTION,1,1],
  ['wrong intent',{model:async()=>({response:'UNKNOWN'})},null,QUESTION,1,1],
  ['network error',{intercept:async()=>{throw Error('offline');}},null,QUESTION,1,0],
  ['wrong filter',{},p=>{p.get('method').value='spugna';},QUESTION,0,0],
  ['wrong step',{},p=>{p.get('stepTitle').textContent='Ispezione';},QUESTION,0,0],
  ['mixed filter request',{},null,'Posso sciacquare il filtro di carta come quello di spugna?',1,0],
  ['combined hazard',{},null,'La lama è crepata, posso sciacquare il filtro di carta?',1,0],
  ['multiple requests',{},null,'Posso sciacquare il filtro di carta? Lo posso riusare',1,0],
  ['embedded command word',{},null,'Posso sciacquare il filtro di carta e poi fatto?',1,0],
  ['unexpected source',{intercept:async (_req,send)=>{
    const data=await (await send()).json();
    data.source.revision='F15.18-R1';
    return Response.json(data);
  }},null,QUESTION,1,1]
]){
  test('pilot refuses technical speech for '+label,async()=>{
    const pilot=await mount(options);
    edit?.(pilot);
    pilot.start();
    pilot.hear(phrase);
    await tick();
    assert.equal(pilot.requests.length,expectedRequests);
    assert.equal(pilot.modelInputs.length,expectedCalls);
    assert.ok(pilot.speeches.every(speech=>speech.text!==ANSWER));
    unchanged(pilot);
  });
}

for(const [label,invalidate] of [
  ['timeout',pilot=>pilot.fireTimer(22000)],
  ['stop button',pilot=>pilot.get('voiceStop').click()],
  ['document hidden',pilot=>pilot.hide()],
  ['new request',pilot=>{
    pilot.get('voiceStop').click();
    pilot.start();
    pilot.hear(QUESTION);
  }],
  ['step change',pilot=>pilot.mutate('stepTitle','textContent','Ispezione')],
  ['operation changed and restored',pilot=>{
    pilot.mutate('counter','textContent','Operazione 2 di 8');
    pilot.mutate('counter','textContent','Operazione 3 di 8');
  }]
]){
  test('late reply cannot speak after '+label,async()=>{
    const releases=[];
    const pilot=await mount({intercept:async (_request,send)=>{
      const response=await send();
      return new Promise(resolve=>releases.push(()=>resolve(response)));
    }});
    pilot.start();
    const recognizer=pilot.recognizers.at(-1);
    pilot.hear(QUESTION);
    await tick();
    assert.equal(releases.length,1);
    invalidate(pilot);
    releases.shift()();
    await tick();
    assert.equal(pilot.requests[0].signal.aborted,true);
    assert.equal(pilot.get('pilotWorkerResult').textContent,'Nessuna richiesta eseguita');
    assert.ok(pilot.speeches.every(speech=>speech.text!==ANSWER));
    assert.match(pilot.get('pilotWorkerRoute').textContent,
      label==='new request'?/^FETCH_AVVIATA/:/^FETCH_ANNULLATA/);
    if(label==='new request'){
      releases.shift()();
      await tick();
      assert.equal(pilot.speeches.filter(speech=>speech.text===ANSWER).length,1);
    }
    unchanged(pilot);
  });
}

for(const [status,decision,count] of [
  [503,'SEMANTIC_EXPIRED',0],
  [503,'SEMANTIC_DISABLED',0],
  [504,'MODEL_TIMEOUT',1],
  [422,'MODEL_OUTPUT_REJECTED',1],
  [429,'BUDGET_EXHAUSTED',0],
  [200,'INTENT_NOT_CONFIRMED',1]
]){
  test('semantic fallback displays HTTP '+status+' and '+decision,async()=>{
    const pilot=await mount({intercept:async()=>Response.json({
      ok:false,decision,modelRequests:count,message:'PRIVATE_PAYLOAD'
    },{status})});
    pilot.start();
    pilot.hear(QUESTION);
    await tick();
    assert.equal(pilot.get('pilotWorkerResult').textContent,
      'HTTP '+status+' · '+decision+' · modelRequests='+count);
    assert.equal(pilot.speeches.at(-1).text,
      'Non ho una risposta verificata per questa richiesta. Il passaggio non è stato modificato.');
    assert.equal(pilot.requests.length,1);
    unchanged(pilot);
  });
}

for(const [label,intercept,expected] of [
  ['gateway HTML',async()=>new Response('<html>PRIVATE_PAYLOAD</html>',{status:504}),
    'HTTP 504 · HTTP_504_NO_JSON · modelRequests=ignoto'],
  ['arbitrary decision',async()=>Response.json({decision:'<img src=PRIVATE_PAYLOAD>',modelRequests:1}),
    'HTTP 200 · UNVERIFIED_RESPONSE · modelRequests=ignoto'],
  ['invalid count',async()=>Response.json({decision:'MODEL_TIMEOUT',modelRequests:'PRIVATE_PAYLOAD'},{status:504}),
    'HTTP 504 · MODEL_TIMEOUT · modelRequests=ignoto'],
  ['network error',async()=>{throw Error('PRIVATE_PAYLOAD');},
    'NETWORK_ERROR · modelRequests=ignoto'],
  ['abort',async()=>{throw new DOMException('PRIVATE_PAYLOAD','AbortError');},null]
]){
  test('semantic diagnostics handle '+label+' without leaking response data',async()=>{
    const pilot=await mount({intercept});
    pilot.start();
    pilot.hear(QUESTION);
    const before=pilot.get('pilotWorkerResult').textContent;
    await tick();
    assert.equal(pilot.get('pilotWorkerResult').textContent,expected??before);
    assert.equal(pilot.requests.length,1);
    assert.equal(pilot.speeches.length,expected===null?1:2);
    if(label==='network error')
      assert.match(pilot.get('pilotWorkerRoute').textContent,/^ERRORE_RETE ·/);
    unchanged(pilot);
  });
}

test('stop while parsing a 504 discards both late diagnostics and speech',async()=>{
  let complete;
  let reading=false;
  const pilot=await mount({intercept:async()=>({
    status:504,ok:false,json(){
      reading=true;
      return new Promise(resolve=>{complete=resolve;});
    }
  })});
  pilot.start();
  pilot.hear(QUESTION);
  await tick();
  assert.equal(reading,true);
  pilot.get('voiceStop').click();
  const stopped=pilot.get('voiceStatus').textContent;
  complete({decision:'MODEL_TIMEOUT',modelRequests:1});
  await tick();
  assert.equal(pilot.get('voiceStatus').textContent,stopped);
  assert.equal(pilot.get('pilotWorkerResult').textContent,'Nessuna richiesta eseguita');
  assert.equal(pilot.speeches.length,1);
  assert.equal(pilot.requests.length,1);
  unchanged(pilot);
});

test('AI OFF diagnostic survives ASR retries, automatic stop and restart until a current result replaces it',async()=>{
  const pilot=await mount({
    flags:{AI_SEMANTIC_MODE:'disabled'},
    intercept:(request,send)=>pilot.requests.length===1 ? send() : Promise.resolve(
      Response.json({decision:'MODEL_TIMEOUT',modelRequests:1,message:'PRIVATE_PAYLOAD'},{status:504}))
  });
  const result=()=>pilot.get('pilotWorkerResult').textContent;
  const disabled='HTTP 503 · SEMANTIC_DISABLED · modelRequests=0';
  assert.equal(result(),'Nessuna richiesta eseguita');
  pilot.start();
  pilot.hear(QUESTION);
  await tick();
  assert.equal(result(),disabled);
  const completedRoute=pilot.get('pilotWorkerRoute').textContent;
  assert.match(completedRoute,/^RISPOSTA_RICEVUTA · HTTP 503/);
  pilot.speeches.at(-1).onend();
  for(let retry=0;retry<3;retry++){
    pilot.recognizers.at(-1).onend();
    if(retry<2)pilot.fireTimer(350);
    assert.equal(result(),disabled);
    assert.equal(pilot.get('pilotWorkerRoute').textContent,completedRoute);
  }
  assert.match(pilot.get('voiceStatus').textContent,/Non è stata rilevata una risposta/);
  assert.equal(pilot.requests.length,1);
  pilot.start();
  assert.equal(result(),disabled);
  assert.equal(pilot.get('pilotWorkerRoute').textContent,completedRoute);
  pilot.hear(QUESTION);
  await tick();
  assert.equal(result(),'HTTP 504 · MODEL_TIMEOUT · modelRequests=1');
  assert.equal(pilot.modelInputs.length,0);
  unchanged(pilot);
});

test('ASR alone never starts a fetch; onend routes once and reports AI OFF',async()=>{
  const pilot=await mount({flags:{AI_SEMANTIC_MODE:'disabled'}});
  pilot.start();
  const recognizer=pilot.recognizers.at(-1);
  recognizer.onresult({results:[[{transcript:QUESTION}]]});
  await tick();
  assert.equal(pilot.requests.length,0);
  assert.equal(pilot.get('pilotWorkerRoute').textContent,
    'ASR_RICEVUTO · op3=true, carta=true, trattamento=true');
  assert.equal(pilot.get('pilotWorkerResult').textContent,'Nessuna richiesta eseguita');

  recognizer.onend();
  recognizer.onend();
  await tick();
  assert.equal(pilot.requests.length,1);
  assert.equal(pilot.modelInputs.length,0);
  assert.deepEqual(pilot.routeHistory.slice(1).map(phase=>phase.split(' · ')[0]),[
    'ASR_RICEVUTO','HANDLE_AVVIATO','FETCH_AVVIATA','RISPOSTA_RICEVUTA'
  ]);
  assert.match(pilot.get('pilotWorkerRoute').textContent,/^RISPOSTA_RICEVUTA · HTTP 503/);
  assert.equal(pilot.get('pilotWorkerResult').textContent,
    'HTTP 503 · SEMANTIC_DISABLED · modelRequests=0');
  unchanged(pilot);
});

test('context diagnostics report only booleans read from the current DOM',async()=>{
  const pilot=await mount();
  pilot.get('counter').textContent='Operazione 4 di 8';
  pilot.get('method').value='PRIVATE_METHOD';
  pilot.get('stepTitle').textContent='PRIVATE_STEP';
  pilot.start();
  pilot.hear(QUESTION);
  await tick();
  assert.equal(pilot.requests.length,0);
  assert.equal(pilot.get('pilotWorkerRoute').textContent,
    'NON_INOLTRATA: CONTESTO_NON_VALIDO · op3=false, carta=false, trattamento=false');
  unchanged(pilot);
});
