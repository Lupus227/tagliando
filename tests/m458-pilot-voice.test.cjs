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
  vm.runInContext(await asset('support.js'),context);
  vm.runInContext(await asset('voice.js'),context);
  listeners.get('DOMContentLoaded')();
  return {
    get,modelInputs,requests,speeches,recognizers,
    get confirmations(){return confirmations;},
    get writes(){return writes;},
    start(){get('voiceDialog').click();speeches.at(-1).onend();},
    hear(text,recognizer=recognizers.at(-1)){
      recognizer.onresult({results:[[{transcript:text}]]});
      recognizer.onend();
    },
    mutate(id,key,value){
      get(id)[key]=value;
      for(const observer of observers)observer.records.push({});
    },
    fireTimeout(){[...timers.values()].find(timer=>timer.ms===8000).fn();}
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
  assert.equal(blade.requests.length,0);
  unchanged(blade);

  const pilot=await mount();
  pilot.start();
  pilot.hear('Fatto');
  assert.equal(pilot.confirmations,1,'only the original command confirms a step');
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
  ['timeout',pilot=>pilot.fireTimeout()],
  ['stop button',pilot=>pilot.get('voiceStop').click()],
  ['spoken pause', (pilot,recognizer)=>pilot.hear('Aspetta',recognizer)],
  ['new request', (pilot,recognizer)=>pilot.hear(QUESTION,recognizer)],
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
    invalidate(pilot,recognizer);
    releases.shift()();
    await tick();
    assert.equal(pilot.requests[0].signal.aborted,true);
    assert.ok(pilot.speeches.every(speech=>speech.text!==ANSWER));
    if(label==='new request'){
      releases.shift()();
      await tick();
      assert.equal(pilot.speeches.filter(speech=>speech.text===ANSWER).length,1);
    }
    unchanged(pilot);
  });
}
