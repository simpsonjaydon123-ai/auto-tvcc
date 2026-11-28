(() => {
  if (window.__tvccChatGPTBridge) return;
  window.__tvccChatGPTBridge = true;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const text = node => (node?.innerText || node?.textContent || '').trim();
  // Prefer JSON code blocks, which are the most stable part of ChatGPT's
  // rendered output. Also support plain-text JSON inside assistant turns.
  // Capture both element identity AND text before sending; only newer/changed
  // content qualifies as a reply to the current prompt.
  const responseCandidates = () => {
    const candidates = [
      ...document.querySelectorAll('pre code'),
      ...document.querySelectorAll('[data-message-author-role="assistant"]'),
      ...document.querySelectorAll('[data-testid^="conversation-turn-"]')
    ];
    return [...new Set(candidates)].filter(el =>
      !el.closest('#prompt-textarea, [data-testid="composer-input"], form') &&
      !el.closest('[data-message-author-role="user"]') &&
      // Skip user conversation turns even if the text happens to contain JSON.
      !(el.matches('[data-testid^="conversation-turn-"]') &&
        el.querySelector('[data-message-author-role="user"]'))
    );
  };
  const getResponseText = el => {
    if (!el) return '';
    if (el.matches('pre code')) return (el.textContent || '').trim();
    const code = [...el.querySelectorAll('pre code')].map(e => e.textContent?.trim() || '').filter(Boolean);
    return code.length ? code.at(-1) : (el.innerText || el.textContent || '').trim();
  };
  let active = null;
  function inspectActive(jobId, requestId) {
    if (!active || active.jobId !== jobId || active.requestId !== requestId) return {ok:false, requestId};
    const nodes = responseCandidates();
    for (let i=nodes.length-1; i>=0; i--) {
      const node=nodes[i], value=getResponseText(node);
      if (!value || value.length > 12000) continue;
      const old=active.before.get(node);
      if (old === value) continue;
      try {
        const data=parseJSON(value);
        if (!data || typeof data.answer !== 'string' || !data.answer.trim()) continue;
        const key=JSON.stringify(data);
        // A complete fenced JSON result needs only one observation; for bare
        // JSON require two reads (avoids accepting mid-stream text).
        const codeNode=node.matches('pre code') || !!node.querySelector('pre code');
        if (active.candidate===key) active.stable++;
        else {active.candidate=key;active.stable=1;}
        if (codeNode || active.stable >= 2) return {ok:true,data,requestId};
      } catch (_) { /* response may still be streaming */ }
    }
    return {ok:false,requestId};
  }
  const users = () => [...document.querySelectorAll('[data-message-author-role="user"]')];
  const visible = el => !!(el && el.getClientRects().length);
  const composerSelectors = [
    '#prompt-textarea[contenteditable="true"]',
    '[data-testid="composer-input"][contenteditable="true"]',
    'div[contenteditable="true"][data-lexical-editor="true"]',
    '#prompt-textarea',
    '[data-testid="composer-input"]',
    'textarea[placeholder*="Message"]',
    'div[contenteditable="true"][role="textbox"]',
    '[data-testid="composer-input"] [contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]'
  ];
  const composer = () => composerSelectors.map(s => [...document.querySelectorAll(s)].find(visible)).find(Boolean);
  const sendButton = () => [
    '[data-testid="send-button"]',
    'button[aria-label="Send prompt"]',
    'button[aria-label="Send message"]',
    'button[data-testid="composer-send-button"]',
    'button[type="submit"]'
  ].map(s => [...document.querySelectorAll(s)].find(visible)).find(Boolean);
  const isDisabled = el => !!(el?.disabled || el?.getAttribute('aria-disabled') === 'true');
  function parseJSON(raw) {
    let s = raw.trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    try { return JSON.parse(s); } catch {}
    const start = s.indexOf('{'), end = s.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(s.slice(start, end + 1));
    throw Error('ChatGPT answered, but did not return valid JSON');
  }
  function editorValue(el) {
    return String(el?.value ?? el?.innerText ?? el?.textContent ?? '').replace(/\u200b/g, '').trim();
  }
  // Rich-text editors often convert newlines into paragraph boundaries and may
  // insert whitespace between inline nodes. Compare normalized content, not an
  // exact prefix taken from the original multiline prompt.
  const compact = s => String(s || '').replace(/[\u200b\u00a0]/g, ' ').replace(/\s+/g, ' ').trim();
  function hasPrompt(el, prompt) {
    const actual = compact(editorValue(el));
    const wanted = compact(prompt);
    if (!actual || !wanted) return false;
    if (actual.includes(wanted)) return true;
    // Allow editor differences in formatting, while ensuring the question,
    // options, and final instruction are all present before sending.
    const parts = [wanted.slice(0, 80), wanted.slice(Math.max(0, Math.floor(wanted.length / 2) - 40), Math.floor(wanted.length / 2) + 40), wanted.slice(-80)];
    return actual.length >= wanted.length * 0.90 && parts.every(part => actual.includes(part));
  }
  function editableTarget(el) {
    if (el?.isContentEditable) return el;
    const child = el?.querySelector?.('[contenteditable="true"]');
    return child || el;
  }
  async function setPrompt(editor, prompt) {
    const el = editableTarget(editor);
    el.focus();
    if (el.matches('textarea,input')) {
      const proto = el.matches('textarea') ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (!setter) throw Error('Could not set ChatGPT text input');
      setter.call(el, prompt);
      el.dispatchEvent(new InputEvent('input', { bubbles:true, inputType:'insertText', data:prompt }));
      el.dispatchEvent(new Event('change', { bubbles:true }));
    } else if (el.isContentEditable) {
      // ProseMirror/Lexical needs an editing operation, not a simple innerHTML change.
      const selectAll = () => {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      };
      selectAll();
      try { document.execCommand('insertText', false, prompt); } catch {}
      await sleep(80);
      if (!hasPrompt(el, prompt)) {
        // Fallback for editors where insertText is refused by the browser.
        selectAll();
        try { document.execCommand('delete', false); } catch {}
        const chunks = prompt.split('\n');
        for (let i=0; i<chunks.length; i++) {
          try { document.execCommand('insertText', false, chunks[i]); } catch {}
          if (i<chunks.length-1) {
            try { document.execCommand('insertParagraph', false); } catch {}
          }
        }
      }
      await sleep(100);
    } else {
      throw Error('ChatGPT composer is not an editable input (found '+el.tagName.toLowerCase()+')');
    }
    if (!hasPrompt(el, prompt)) {
      throw Error('Prompt verification failed (observed='+editorValue(el).length+' chars, expected='+prompt.length+'; prefix='+JSON.stringify(editorValue(el).slice(0, 70))+').');
    }
    return el;
  }
  async function waitForComposer() {
    for (let i = 0; i < 45; i++) {
      const el = composer();
      if (el) return el;
      await sleep(400);
    }
    throw Error('ChatGPT message box not found. Open a regular ChatGPT conversation and refresh it.');
  }
  const publish = (jobId, type, props = {}) => {
    // Send progress/completion from the ChatGPT content script. Retry because
    // the MV3 service worker may be waking up after a dormant period.
    const packet = { type, jobId, ...props };
    return (async () => {
      let lastError;
      for (let i = 0; i < 5; i++) {
        try {
          const ack = await chrome.runtime.sendMessage(packet);
          if (ack?.ok) return true;
          lastError = 'background did not acknowledge';
        } catch (e) { lastError = e?.message || String(e); }
        await sleep(500 * (i + 1));
      }
      console.error('TVCC: could not deliver', type, lastError);
      return false;
    })();
  };
  async function ask(prompt, jobId, requestId) {
    const el = await waitForComposer();
    const prior = responseCandidates();
    active={jobId,requestId,before:new Map(prior.map(el=>[el,getResponseText(el)])),candidate:null,stable:0};
    const target = await setPrompt(el, prompt);
    if (!hasPrompt(target, prompt)) throw Error('Prompt was not inserted into the ChatGPT editor');
    let sent = false;
    for (let i = 0; i < 20; i++) {
      await sleep(250);
      const btn = sendButton();
      if (btn && !isDisabled(btn)) { btn.click(); sent = true; break; }
    }
    if (!sent) throw Error('Text entered, but ChatGPT Send button is unavailable');
    await publish(jobId, 'GPT_PROGRESS', {message:'Prompt sent. Waiting for ChatGPT JSON...'});
    for (let i = 0; i < 240; i++) {
      await sleep(300);
      const result = inspectActive(jobId,requestId);
      if (result.ok) {
        await publish(jobId, 'GPT_PROGRESS', {requestId,message:'JSON detected in ChatGPT. Returning to TVCC...'});
        return result.data;
      }
    }
    throw Error('ChatGPT JSON was not detected. Check response DOM or conversation tab.');
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if(message.type === 'GPT_PING'){respond({ok:true,editorFound:!!composer()});return;}
    if(message.type === 'GPT_CHECK'){respond(inspectActive(message.jobId,message.requestId));return;}
    if (message.type !== 'GPT_ASK') return;
    // Return an immediate acknowledgement. A separate completion message wakes
    // the MV3 background worker even after a long generation or tab switch.
    const jobId = message.jobId, requestId = message.requestId;
    ask(message.prompt, jobId, requestId).then(
      data => publish(jobId, 'GPT_RESULT', {requestId,ok:true,data}),
      err => publish(jobId, 'GPT_RESULT', {requestId,ok:false,error:err.message || String(err)})
    ).catch(err => console.error('TVCC GPT result delivery failed:', err));
    respond({ok:true,started:true});
    return false;
  });
})();
