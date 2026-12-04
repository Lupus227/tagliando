/*
 * Add the read-only Worker replies after the existing command, anomaly and
 * contextual checks of the Access-protected pilot. The bundled snapshot and
 * public PWA are left untouched.
 */
const ANCHOR="     setStatus('Frase riconosciuta ma non prevista: nessuna azione eseguita.');";
const PRECHECKS=[
  'if(anomalyFlow){handleAnomalyResponse(transcript);return;}',
  'const uncertain=ambiguousIntent(transcript);',
  'const c=commandFor(transcript);',
  'const contextual=riskFor(transcript);',
  'if(contextual){',
  ANCHOR
];
const LIFECYCLE=[
  " function stopAll(message='Dialogo interrotto. Puoi ripartire quando vuoi.'){",
  ' function handle(transcript,automatic){',
  ' function listen(automatic){'
];
const ROUTE_HOOKS=[
  ['lastResult=true;', "lastResult=true; setWorkerRoute('ASR_RICEVUTO');"],
  ['r.onresult=event=>{\n       if(cycle!==turn)return;',
    'r.onresult=event=>{\n       if(cycle!==turn||recognition!==r)return;'],
  ['r.onend=()=>{\n       if(cycle!==turn)return;',
    'r.onend=()=>{\n       if(cycle!==turn||recognition!==r)return;'],
  ['if(anomalyFlow){handleAnomalyResponse(transcript);return;}',
    "if(anomalyFlow){workerNotSent('ANOMALIA');handleAnomalyResponse(transcript);return;}"],
  ['if(uncertain){',"if(uncertain){\n     workerNotSent('INTENTO_AMBIGUO');"],
  ['const c=commandFor(transcript);',
    "const c=commandFor(transcript);\n   if(c)workerNotSent('COMANDO_PRIORITARIO');"],
  ['if(contextual){',
    "if(contextual){\n       workerNotSent(contextual.kind==='stop'?'SICUREZZA':'RISPOSTA_CONTESTUALE');"]
];
const REQUEST_STATE=String.raw`
 const semanticDecisions=new Set([
   'SEMANTIC_DISABLED','SEMANTIC_EXPIRED','INVALID_CONTEXT','SERVICE_DISABLED',
   'ORIGIN_DENIED','UNAUTHORIZED','METHOD_NOT_ALLOWED','UNSUPPORTED_CONTENT_TYPE',
   'BODY_TOO_LARGE','BAD_BODY','RATE_LIMITER_REQUIRED','RATE_LIMITER_UNAVAILABLE',
   'RATE_LIMITED','AI_RATE_LIMITED','AI_LIMITER_UNAVAILABLE','AI_BINDING_UNAVAILABLE',
   'BUDGET_EXHAUSTED','BUDGET_UNAVAILABLE','SOURCE_INTEGRITY_FAILED',
   'FILTER_CONTEXT_NOT_EXPLICIT','MULTI_OR_UNSAFE_INTENT','WASH_SCOPE_NOT_EXPLICIT',
   'SAFETY_STOP','OPERATOR_STOP','COMMAND','MODEL_REQUIRED','OUT_OF_SCOPE',
   'QUESTION_NOT_COVERED','INVALID_INPUT','FILTER_TYPE_REQUIRED','KNOWLEDGE_INVALID',
   'NOT_APPLICABLE','SAFETY_PREFLIGHT_FAILED','REQUEST_ABORTED','MODEL_TIMEOUT',
   'MODEL_UNAVAILABLE','MODEL_OUTPUT_REJECTED','INTENT_NOT_CONFIRMED'
 ]);
 function semanticDiagnostic(status,data,noJson,approved=false){
   if(!Number.isInteger(status) || status<100 || status>599)
     return 'NETWORK_ERROR · modelRequests=ignoto';
   const http='HTTP '+status;
   if(noJson)return http+' · HTTP_'+status+'_NO_JSON · modelRequests=ignoto';
   const known=approved || semanticDecisions.has(data?.decision);
   const count=known && (data.modelRequests===0 || data.modelRequests===1)
     ? data.modelRequests : 'ignoto';
   return http+' · '+(known?data.decision:'UNVERIFIED_RESPONSE')+' · modelRequests='+count;
 }
 function workerContext(){
   return {
     op3:currentOperation()===3,
     carta:$('method')?.value==='carta',
     trattamento:$('stepTitle')?.textContent?.trim()==='Trattamento carta'
   };
 }
 function setWorkerRoute(phase){
   const {op3,carta,trattamento}=workerContext();
   $('pilotWorkerRoute').textContent=phase+
     ' · op3='+op3+', carta='+carta+', trattamento='+trattamento;
 }
 function workerNotSent(code){setWorkerRoute('NON_INOLTRATA: '+code);}
 function cancelWorkerReply(){
   pendingWorkerReply?.abort();
   pendingWorkerReply=null;
 }
`;
const ENTRY=String.raw`
     // M4.5.7: SINGLE approved question in the normal voice loop, pilot only.
     // Preserve the deterministic path before offering semantic classification.
     const words=normalize(transcript);
     const exactQuestion=[
       'posso lavare il filtro in carta',
       'posso lavare filtro in carta',
       'il filtro in carta si puo lavare'
     ].includes(words);
     const {op3,carta,trattamento}=workerContext();
     const block=!active?'DIALOGO_INATTIVO':paused?'DIALOGO_IN_PAUSA':
       exactQuestion?'BRIDGE_DETERMINISTICO':
       !window.TagliandoContextHelp?'SUPPORTO_NON_PRONTO':
       !/\b(carta|cartaceo|cartacea)\b/.test(words) ||
       !/\b(filtro|cartuccia|elemento filtrante)\b/.test(words)?'FUORI_PERIMETRO':
       !op3||!carta||!trattamento?'CONTESTO_NON_VALIDO':null;
     const semanticQuestion=block===null;
     if(block)workerNotSent(block);
     if(active && !paused && (exactQuestion || semanticQuestion)){
       const scopedTurn=turn;
       const before={
         operationId:currentOperation(),
         filterType:$('method')?.value||'',
         currentStep:$('stepTitle')?.textContent?.trim()||''
       };
       const same=()=>active && !paused && turn===scopedTurn &&
         currentOperation()===before.operationId &&
         ($('method')?.value||'')===before.filterType &&
         ($('stepTitle')?.textContent?.trim()||'')===before.currentStep;
       const vocalize=(message)=>{
         if(!same())return;
         say(message,()=>{
           if(automatic && same())listen(true);
         });
       };
       if(before.operationId!==3||before.filterType!=='carta'||
          before.currentStep!=='Trattamento carta'){
         workerNotSent('CONTESTO_NON_VALIDO');
         setStatus('Domanda al Worker non inviata: contesto filtro carta non selezionato.');
         vocalize('La risposta sul filtro in carta è disponibile soltanto al passaggio Trattamento carta, nell operazione Filtro aria. Nessun passaggio è stato modificato.');
         return;
       }
       const controller=new AbortController();
       pendingWorkerReply=controller;
       const traceAbort=()=>{
         if(pendingWorkerReply===controller)setWorkerRoute('FETCH_ANNULLATA');
       };
       if(semanticQuestion)controller.signal.addEventListener('abort',traceAbort,{once:true});
       // Rendering any of these fields invalidates the response, even if the
       // operator leaves and returns to the same step before the fetch resolves.
       const observer=new MutationObserver(()=>{
         if(pendingWorkerReply===controller)cancelWorkerReply();
       });
       for(const id of ['counter','method','stepTitle']){
         observer.observe($(id),{childList:true,characterData:true,subtree:true});
       }
       // Allow the 15 s semantic model timeout plus time for transport and JSON.
       const watchdog=setTimeout(()=>controller.abort(),semanticQuestion?22000:8000);
       const current=()=>{
         if(pendingWorkerReply!==controller || controller.signal.aborted)return false;
         if(!same() || observer.takeRecords().length>0){
           cancelWorkerReply();
           return false;
         }
         return true;
       };
       setStatus('Verifico la tua domanda nel Worker, senza cambiare il passaggio.');
       const options={
         method:'POST',credentials:'same-origin',redirect:'error',
         headers:{'Content-Type':'application/json'},
         body:JSON.stringify({...before,question:transcript}),
         signal:controller.signal
       };
       if(semanticQuestion)setWorkerRoute('FETCH_AVVIATA · semantic-paper');
       const request=semanticQuestion
         ? fetch('/api/lab/semantic-paper',options)
         : fetch('/api/lab/voice-bridge',options);
       const unavailable=(diagnostic)=>{
         if(!current())return;
         controller.signal.removeEventListener('abort',traceAbort);
         if(semanticQuestion)$('pilotWorkerResult').textContent=diagnostic;
         setStatus('Risposta tecnica non disponibile: nessuna azione eseguita.');
         vocalize('Non ho una risposta verificata per questa richiesta. Il passaggio non è stato modificato.');
       };
       request.then(async response=>{
         if(!current())return;
         if(semanticQuestion && Number.isInteger(response.status) &&
           response.status>=100 && response.status<=599)
           setWorkerRoute('RISPOSTA_RICEVUTA · HTTP '+response.status);
         if(!semanticQuestion && !response.ok){unavailable();return;}
         let data;
         try{data=await response.json();}
         catch(_){unavailable(semanticDiagnostic(response.status,null,true));return;}
         if(!current())return;
         const accepted=semanticQuestion
           ? data?.decision==='SEMANTIC_INTENT_APPROVED' &&
             data.intent==='WASH_PAPER' && data.intentAiUsed===true && data.modelRequests===1
           : data?.decision==='STAGING_APPROVED_REPLY' && data.modelRequests===0;
         if(response.ok && !controller.signal.aborted && accepted && data.ok===true &&
           data.aiEnabled===false && data.canGenerate===false &&
           data.sessionChanged===false && data.allowCompletion===false &&
           data.maySendToModel===false && data.authorizesMaintenance===false &&
           data.requiresOperatorVerification===true &&
           data.source?.stepId==='RASA-OP-03-P03' &&
           data.source?.revision==='F15.18-R2' &&
           data.source?.status==='EXPERT_APPROVED_TEXT_ONLY' &&
           data.answer==='No. Il filtro in carta non deve essere lavato né oliato.'){
           controller.signal.removeEventListener('abort',traceAbort);
           if(semanticQuestion)
             $('pilotWorkerResult').textContent=semanticDiagnostic(response.status,data,false,true);
           setStatus('Risposta approvata dal Worker; il passaggio resta da confermare.');
           vocalize(data.answer);
         }else unavailable(semanticDiagnostic(response.status,data,false));
       }).catch(error=>{
         if(!current())return;
         if(error?.name==='AbortError'){
           if(semanticQuestion)setWorkerRoute('FETCH_ANNULLATA');
           return;
         }
         if(semanticQuestion)setWorkerRoute('ERRORE_RETE');
         unavailable(semanticDiagnostic());
       }).finally(()=>{
         controller.signal.removeEventListener('abort',traceAbort);
         clearTimeout(watchdog);
         observer.disconnect();
         if(pendingWorkerReply===controller)pendingWorkerReply=null;
       });
       return;
     }
`;
export function pilotVoiceWithReadOnlyWorkerBridge(original){
  if(typeof original!=='string'||!original.startsWith('/* v0.12.1')||
    original.split(ANCHOR).length!==2 ||
    PRECHECKS.some((anchor,index)=>original.indexOf(anchor)<0 ||
      (index>0 && original.indexOf(anchor)<=original.indexOf(PRECHECKS[index-1]))) ||
    LIFECYCLE.some(anchor=>original.split(anchor).length!==2) ||
    ROUTE_HOOKS.some(([anchor])=>original.split(anchor).length!==2) ||
    original.includes('M4.5.7: SINGLE approved question'))
    throw new Error('PILOT_VOICE_SOURCE_CHANGED');
  let enhanced=original.replace(ANCHOR,ENTRY+ANCHOR)
    .replace(LIFECYCLE[0],' let pendingWorkerReply=null;\n'+REQUEST_STATE+LIFECYCLE[0]);
  for(const anchor of LIFECYCLE)
    enhanced=enhanced.replace(anchor,anchor+'\n   cancelWorkerReply();');
  enhanced=enhanced.replace(LIFECYCLE[1]+'\n   cancelWorkerReply();',
    LIFECYCLE[1]+"\n   cancelWorkerReply();\n   setWorkerRoute('HANDLE_AVVIATO');");
  for(const [anchor,replacement] of ROUTE_HOOKS)
    enhanced=enhanced.replace(anchor,replacement);
  return enhanced;
}
