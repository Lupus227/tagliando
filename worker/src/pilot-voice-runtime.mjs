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
const REQUEST_STATE=String.raw`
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
     const semanticQuestion=!exactQuestion && window.TagliandoContextHelp &&
       /\b(carta|cartaceo|cartacea)\b/.test(words) &&
       /\b(filtro|cartuccia|elemento filtrante)\b/.test(words) &&
       currentOperation()===3 && $('method')?.value==='carta' &&
       $('stepTitle')?.textContent?.trim()==='Trattamento carta';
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
         setStatus('Domanda al Worker non inviata: contesto filtro carta non selezionato.');
         vocalize('La risposta sul filtro in carta è disponibile soltanto al passaggio Trattamento carta, nell operazione Filtro aria. Nessun passaggio è stato modificato.');
         return;
       }
       const controller=new AbortController();
       pendingWorkerReply=controller;
       // Rendering any of these fields invalidates the response, even if the
       // operator leaves and returns to the same step before the fetch resolves.
       const observer=new MutationObserver(()=>{
         if(pendingWorkerReply===controller)cancelWorkerReply();
       });
       for(const id of ['counter','method','stepTitle']){
         observer.observe($(id),{childList:true,characterData:true,subtree:true});
       }
       const watchdog=setTimeout(()=>controller.abort(),8000);
       const current=()=>{
         if(observer.takeRecords().length>0 && pendingWorkerReply===controller)
           cancelWorkerReply();
         return same() && pendingWorkerReply===controller;
       };
       setStatus('Verifico la tua domanda nel Worker, senza cambiare il passaggio.');
       const options={
         method:'POST',credentials:'same-origin',redirect:'error',
         headers:{'Content-Type':'application/json'},
         body:JSON.stringify({...before,question:transcript}),
         signal:controller.signal
       };
       const request=semanticQuestion
         ? fetch('/api/lab/semantic-paper',options)
         : fetch('/api/lab/voice-bridge',options);
       const unavailable=()=>{
         if(!current())return;
         setStatus('Risposta tecnica non disponibile: nessuna azione eseguita.');
         vocalize('Non ho una risposta verificata per questa richiesta. Il passaggio non è stato modificato.');
       };
       request.then(async response=>{
         if(!current())return;
         if(!response.ok){unavailable();return;}
         const data=await response.json();
         if(!current())return;
         const accepted=semanticQuestion
           ? data?.decision==='SEMANTIC_INTENT_APPROVED' &&
             data.intent==='WASH_PAPER' && data.intentAiUsed===true && data.modelRequests===1
           : data?.decision==='STAGING_APPROVED_REPLY' && data.modelRequests===0;
         if(!controller.signal.aborted && accepted && data.ok===true &&
           data.aiEnabled===false && data.canGenerate===false &&
           data.sessionChanged===false && data.allowCompletion===false &&
           data.maySendToModel===false && data.authorizesMaintenance===false &&
           data.requiresOperatorVerification===true &&
           data.source?.stepId==='RASA-OP-03-P03' &&
           data.source?.revision==='F15.18-R2' &&
           data.source?.status==='EXPERT_APPROVED_TEXT_ONLY' &&
           data.answer==='No. Il filtro in carta non deve essere lavato né oliato.'){
           setStatus('Risposta approvata dal Worker; il passaggio resta da confermare.');
           vocalize(data.answer);
         }else unavailable();
       }).catch(unavailable).finally(()=>{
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
    original.includes('M4.5.7: SINGLE approved question'))
    throw new Error('PILOT_VOICE_SOURCE_CHANGED');
  let enhanced=original.replace(ANCHOR,ENTRY+ANCHOR)
    .replace(LIFECYCLE[0],' let pendingWorkerReply=null;\n'+REQUEST_STATE+LIFECYCLE[0]);
  for(const anchor of LIFECYCLE)
    enhanced=enhanced.replace(anchor,anchor+'\n   cancelWorkerReply();');
  return enhanced;
}
