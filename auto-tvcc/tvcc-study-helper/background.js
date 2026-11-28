// v3.2: durable next-question handoff survives Canvas page navigations and MV3 worker suspension.
const JOB_KEY = 'tvccActiveJob';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const send = (id, payload) => chrome.tabs.sendMessage(id, payload);
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
async function job() { return (await chrome.storage.local.get(JOB_KEY))[JOB_KEY] || null; }
async function saveJob(next) { await chrome.storage.local.set({[JOB_KEY]:next}); }
async function clearJob() { await chrome.storage.local.remove(JOB_KEY); }
async function status(j, msg) {
  await chrome.storage.local.set({tvccLastStatus:msg});
  if(j?.tvccTab) try { await send(j.tvccTab,{type:'TVCC_STATUS',message:msg}); } catch {}
}
async function backToTVCC(j) {
  if (!j?.tvccTab) return;
  const tab = await chrome.tabs.get(j.tvccTab);
  await chrome.windows.update(tab.windowId, {focused:true});
  await chrome.tabs.update(j.tvccTab,{active:true});
}
async function fail(j, error) {
  await status(j,'Stopped: '+String(error?.message || error));
  await clearJob();
  await backToTVCC(j);
}
async function safeSend(id, payload, attempts=18) {
  let err;
  for(let i=0;i<attempts;i++) {
    try { return await send(id,payload); }
    catch(e) { err=e; await sleep(300); }
  }
  throw Error('Could not message tab: '+(err?.message||'unknown error'));
}
async function findGPT() {
  const tabs=await chrome.tabs.query({url:'https://chatgpt.com/*'});
  return tabs.find(t=>t.status==='complete') || tabs[0] || chrome.tabs.create({url:'https://chatgpt.com/',active:true});
}
async function ensureBridge(id) {
  try { if ((await send(id,{type:'GPT_PING'}))?.ok) return; } catch {}
  await chrome.scripting.executeScript({target:{tabId:id},files:['chatgpt.js']});
  if (!(await safeSend(id,{type:'GPT_PING'}))?.ok) throw Error('Could not initialize ChatGPT helper');
}
function questionSignature(q) { return [q.url,q.heading,q.prompt].join('|'); }
function makePrompt(q) { return `Type: ${q.type==='checkbox'?'multiple_select':'multiple_choice'}\nQuestion: ${q.prompt}\nOptions:\n${q.options.map((x,i)=>`${i+1}. ${x.text}`).join('\n')}\n\nIMPORTANT: Your answer must EXACTLY match one of the above options. Do not include numbers in your answer. If there are periods, include them.\n\nIMPORTANT: Your answer should be in a JSON code block.\n\nPlease provide your answer in JSON format with keys "answer" and "explanation". Explanations should be no more than one sentence. DO NOT acknowledge the correction in your response, only answer the new question.`; }
function matchAnswer(data,q) {
  const v=data?.answer;
  if(typeof v!=='string' || !v.trim()) throw Error('JSON response has no answer text');
  const ix=q.options.findIndex(o=>clean(o.text)===clean(v));
  if(ix<0) throw Error('Answer text not found among current options: '+clean(v).slice(0,100));
  return [q.options[ix].letter];
}
async function startStep(j) {
  const fresh=await job();
  if(!fresh || fresh.id!==j.id || fresh.stage==='stopped') return;
  const item=await safeSend(j.tvccTab,{type:'TVCC_QUESTION'});
  if(!item?.ok) throw Error(item?.error||'Cannot read TVCC question');
  const q=item.question;
  const signature=questionSignature(q);
  if(j.lastSignature===signature) throw Error('Question did not change after Next');
  const gpt=await findGPT();
  const updated={...j, gptTab:gpt.id, question:q, stage:'asking', requestId:crypto.randomUUID(), lastSignature:j.lastSignature||null};
  await saveJob(updated);
  await status(updated,'Asking ChatGPT about '+q.heading+'...');
  await chrome.tabs.update(gpt.id,{active:true});
  await ensureBridge(gpt.id);
  // GPT_ASK now immediately acknowledges. The eventual result arrives via
  // chrome.runtime.sendMessage({type:'GPT_RESULT'}), waking the worker afresh.
  const ack=await safeSend(gpt.id,{type:'GPT_ASK',prompt:makePrompt(q),jobId:j.id,requestId:updated.requestId});
  if(!ack?.ok) throw Error(ack?.error||'ChatGPT request was not accepted');
  if ((await job())?.requestId===updated.requestId && (await job())?.stage==='asking') await status(updated,'Prompt sent. Waiting for ChatGPT JSON...');
}
async function receiveResult(msg,sender) {
  const j=await job();
  if(!j || j.id!==msg.jobId || j.stage!=='asking' || msg.requestId!==j.requestId || (sender?.tab && sender.tab.id!==j.gptTab)) return;
  if(!msg.ok) {await fail(j,msg.error||'ChatGPT did not return JSON');return;}
  await status(j,'JSON received. Switching to TVCC...');
  try {
    const letters=matchAnswer(msg.data,j.question);
    // Mark stage before doing any long operation to reject duplicate results.
    await saveJob({...j,stage:'applying'});
    await status(j,'ChatGPT returned '+letters.join(', ')+'. Returning to TVCC...');
    await backToTVCC(j);
    const applied=await safeSend(j.tvccTab,{type:'TVCC_APPLY',letters,expectedPrompt:j.question.prompt});
    if(!applied?.ok) throw Error(applied?.error||'Could not click the selected option');
    // Persist the continuation state BEFORE clicking Next, because Canvas may
    // perform a full-page navigation which destroys the original content script.
    const navigating={...j,stage:'navigating',lastSignature:questionSignature(j.question),
      question:null, requestId:null, count:(j.count||0)+1, navigatedAt:Date.now()};
    await saveJob(navigating);
    await status(navigating,'Selected '+letters.join(', ')+' for '+j.question.heading+'. Waiting for next question...');
    const next=await safeSend(j.tvccTab,{type:'TVCC_NEXT'});
    if(!next?.ok) {
      await status(navigating,'No next question ('+(next?.error||'Next unavailable')+'). Final submission is manual.');
      await clearJob(); return;
    }
    // Do not immediately read the question: Canvas navigation is asynchronous.
    // The newly loaded TVCC page sends CHECK_AUTO, or tabs.onUpdated wakes this
    // service worker, and resumeNavigation waits for a *different* question.
    resumeNavigation().catch(e=>console.error('TVCC next-question resume:',e));
  } catch(e) { await fail(j,e); }
}
// At most one navigation resume at a time. The state lives in chrome.storage,
// not in service-worker memory, so a reloaded TVCC page can restart the loop.
let resuming = false;
async function resumeNavigation() {
  if(resuming) return;
  resuming = true;
  try {
    const j=await job();
    if(!j || j.stage!=='navigating') return;
    let current;
    try { current=await chrome.tabs.sendMessage(j.tvccTab,{type:'TVCC_QUESTION'}); }
    catch { return; } // Content script may still be loading; retry next poll.
    if(!current?.ok || !current.question) return;
    const sig=questionSignature(current.question);
    if(sig===j.lastSignature) {
      if(Date.now()-(j.navigatedAt||Date.now())>20000)
        await fail(j,'Next was clicked, but Canvas still shows the previous question.');
      return;
    }
    // Claim this new question before any async ChatGPT actions. The next poll
    // will see stage='starting' and will not send a duplicate prompt.
    const claimed={...j,stage:'starting'};
    await saveJob(claimed);
    await status(claimed,'Next question detected: '+current.question.heading+'. Continuing automatically...');
    try { await startStep(claimed); } catch(e) { await fail(claimed,e); }
  } finally { resuming=false; }
}
chrome.tabs.onUpdated.addListener((tabId,change)=>{
  if(change.status==='complete') resumeNavigation().catch(e=>console.error(e));
});
// Poll initiated from the TVCC content script. This provides a second path to receive
// completed answers if ChatGPT's outgoing result event or the MV3 worker was interrupted.
let polling = false;
async function pollAnswer() {
  if (polling) return;
  polling = true;
  try {
    const j = await job();
    if (!j || j.stage !== 'asking' || !j.gptTab || !j.requestId) return;
    let reply;
    try { reply = await chrome.tabs.sendMessage(j.gptTab,{type:'GPT_CHECK', jobId:j.id, requestId:j.requestId}); }
    catch { return; }
    if (!reply || reply.requestId !== j.requestId) return;
    if (reply.ok && reply.data) await receiveResult({jobId:j.id,requestId:j.requestId,ok:true,data:reply.data});
    else if (reply.error && reply.terminal) await receiveResult({jobId:j.id,requestId:j.requestId,ok:false,error:reply.error});
  } finally { polling = false; }
}
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if(msg.type==='CHECK_AUTO') { respond({ok:true}); pollAnswer().catch(e=>console.error('TVCC poll failed',e)); resumeNavigation().catch(e=>console.error('TVCC resume failed',e)); return; }
  if(msg.type==='START_AUTO') {
    if(!sender.tab?.url?.startsWith('https://ecourses.tvcc.edu/')) {
      respond({message:'Start from a TVCC quiz tab'});return;
    }
    (async()=>{
      const existing=await job();
      if(existing) return {message:'Already running. Use Stop to reset.'};
      const j={id:crypto.randomUUID(),tvccTab:sender.tab.id,stage:'starting',count:0};
      await saveJob(j);
      startStep(j).catch(e=>fail(j,e));
      return {message:'Starting. Switching to ChatGPT...'};
    })().then(respond,e=>respond({message:e.message}));
    return true;
  }
  if(msg.type==='STOP_AUTO') {
    (async()=>{const j=await job();await clearJob();await status(j,'Stopped by user.');return {message:'Stopped.'};})().then(respond);
    return true;
  }
  if(msg.type==='GPT_PROGRESS') {
    respond({ok:true});
    (async()=>{const j=await job();if(j && j.id===msg.jobId && j.stage==='asking' && sender.tab?.id===j.gptTab) await status(j,msg.message);})().catch(()=>{});
    return;
  }
  if(msg.type==='GPT_RESULT') {
    // Always ACK immediately to avoid any dependency on worker lifespan.
    respond({ok:true});
    receiveResult(msg,sender).catch(async e=>{const j=await job();if(j)await fail(j,e);});
  }
});
