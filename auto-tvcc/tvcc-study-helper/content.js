(() => {
  'use strict';
  if (window.__tvccStudyHelperLoaded) return;
  window.__tvccStudyHelperLoaded = true;

  const UI_ID = 'tvcc-study-helper-root';
  const clean = text => (text || '').replace(/\s+/g, ' ').trim();
  const textOf = el => clean(el?.innerText || el?.textContent || '');
  const safeClosest = (el, selector) => el?.closest?.(selector);
  const isVisible = el => Boolean(el && el.getClientRects().length);
  const letterToIndex = s => String(s).trim().toUpperCase().charCodeAt(0) - 65;

  function getQuestion() {
    // Canvas Classic quizzes typically use one .question per page; New Quizzes differs.
    const all = [...document.querySelectorAll('.question, .quiz_question')].filter(el =>
      !el.closest('#' + UI_ID) && (el.getClientRects().length > 0));
    const box = all.find(el => el.querySelector('input[type=radio], input[type=checkbox], .question_text')) || all[0];
    if (!box) return null;
    const heading = box.querySelector('.header .name, .question_name, .question_header, .header');
    const promptEl = box.querySelector('.question_text, .question_text .user_content, .question-content, .question-content-text');
    const prompt = textOf(promptEl) || textOf(box.querySelector('.question_text'));

    // One option per real input; traversing .answer wrappers sometimes duplicates
    // nested labels or includes unrelated radio inputs.
    const inputs = [...box.querySelectorAll('input[type="radio"],input[type="checkbox"]')].filter(isVisible);
    let options = inputs.map(input => {
      const row = input.closest('.answer, .answer_row, li, tr') || input.parentElement;
      const label = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
      const display = label || row?.querySelector('.answer_text, .answer_label, label') || row;
      return { input, text: textOf(display) || clean(input.value) };
    });
    // Avoid duplicate labels from Canvas nested wrappers.
    const seen = new Set();
    options = options.filter(opt => {
      if (!opt.input || seen.has(opt.input)) return false;
      seen.add(opt.input);
      return true;
    });
    return {
      heading: textOf(heading) || 'Current question',
      type: inputs.some(i=>i.type==='checkbox') ? 'checkbox' : 'radio',
      prompt,
      options,
      box
    };
  }

  const root = document.createElement('aside');
  root.id = UI_ID;
  root.innerHTML = `
    <div class="tvcc-header">
      <strong>TVCC Study Helper</strong>
      <button type="button" id="tvcc-toggle" aria-label="Collapse helper">−</button>
    </div>
    <div class="tvcc-body">
      <div id="tvcc-status" role="status">Ready to read the current question.</div>
      <div class="tvcc-controls">
        <button type="button" id="tvcc-read">Read question</button>
        <button type="button" id="tvcc-copy">Copy for AI</button>
      </div>
      <div class="tvcc-controls tvcc-main-controls">
        <button type="button" id="tvcc-open-gpt" hidden>Open ChatGPT</button>
        <button type="button" id="tvcc-start">Start</button>
        <button type="button" id="tvcc-stop">Stop</button>
      </div>
      <div class="tvcc-preview" id="tvcc-preview">No question loaded.</div>
      <label class="tvcc-label" for="tvcc-answer">Select your answer to apply it to the quiz:</label>
      <select id="tvcc-answer"><option value="">— Choose after reviewing —</option></select>
      <button type="button" id="tvcc-apply">Select on page</button>
      <p class="tvcc-note">Experimental: switches to ChatGPT, chooses answers, and advances. Never clicks Submit Quiz. AI answers can be wrong; check course policies.</p>
    </div>`;
  document.body.appendChild(root);
  const $ = id => root.querySelector('#' + id);
  const state = { question: null };
  const setStatus = msg => { $('tvcc-status').textContent = msg; };

  function read() {
    const q = getQuestion();
    state.question = q;
    const select = $('tvcc-answer');
    select.replaceChildren(new Option('— Choose after reviewing —', ''));
    if (!q) {
      $('tvcc-preview').textContent = 'No compatible quiz question found. Open a question in the quiz.';
      setStatus('Question not detected.');
      return;
    }
    const lines = [q.heading, q.prompt, ...q.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o.text}`)];
    $('tvcc-preview').textContent = lines.join('\n\n');
    q.options.forEach((o, i) => select.add(new Option(`${String.fromCharCode(65 + i)}. ${o.text.slice(0, 90)}`, String(i))));
    setStatus(`Found ${q.options.length} choice(s).`);
  }

  $('tvcc-read').addEventListener('click', read);
  $('tvcc-copy').addEventListener('click', async () => {
    if (!state.question) read();
    const q = state.question;
    if (!q) return;
    const text = `Help me study this history question. Explain the reasoning and identify the strongest choice, including any uncertainty.\n\n${q.heading}\n${q.prompt}\n${q.options.map((o,i) => `${String.fromCharCode(65+i)}. ${o.text}`).join('\n')}`;
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied question. Paste into your preferred AI assistant.');
    } catch {
      setStatus('Clipboard unavailable. Copy the question from the preview.');
    }
  });
  $('tvcc-apply').addEventListener('click', () => {
    const q = state.question;
    if (!q || !document.contains(q.box)) { setStatus('Question changed. Click Read question.'); return; }
    const index = Number($('tvcc-answer').value);
    if ($('tvcc-answer').value === '' || !q.options[index]) {
      setStatus('Choose an answer first.'); return;
    }
    const input = q.options[index].input;
    if (!input || !document.contains(input)) { setStatus('Page changed. Read the question again.'); return; }
    input.click();
    setStatus('Selected your chosen answer on the page. Not submitted.');
  });
  $('tvcc-toggle').addEventListener('click', () => {
    const collapsed = root.classList.toggle('tvcc-collapsed');
    $('tvcc-toggle').textContent = collapsed ? '+' : '−';
  });
  const letter = i => String.fromCharCode(65 + i);
  const nextButton = () => [...document.querySelectorAll('a,button,input[type=button],input[type=submit]')]
    .find(el => {
      if (el.closest('#' + UI_ID) || el.disabled || !isVisible(el)) return false;
      const name = clean(el.innerText || el.value || el.getAttribute('aria-label'));
      return /^next(?:\s+question)?(?:\s*[›»>▸▶→►])?$/i.test(name)
        || el.matches('a.next_question_link,button.next_question_link')
        || el.id === 'next-question';
    });
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'TVCC_QUESTION') {
      const q = getQuestion();
      sendResponse(q ? {ok:true,question:{heading:q.heading,prompt:q.prompt,type:q.type,options:q.options.map((o,i)=>({letter:letter(i),text:o.text})),url:location.href}} : {ok:false,error:'No supported visible question'});
    } else if (msg.type === 'TVCC_APPLY') {
      const q = getQuestion();
      if (!q) {sendResponse({ok:false,error:'Question vanished'});return;}
      if (msg.expectedPrompt && clean(msg.expectedPrompt) !== q.prompt) {
        sendResponse({ok:false,error:'Visible question changed before answer selection'});return;
      }
      const indices = Array.isArray(msg.letters) ? msg.letters.map(letterToIndex) : [];
      if (!indices.length || indices.some(i => i < 0 || !q.options[i])) {
        sendResponse({ok:false,error:'AI answer letter does not match visible question choices'});return;
      }
      const isCheckbox = q.options.some(o=>o.input.type==='checkbox');
      if (!isCheckbox && indices.length!==1) {sendResponse({ok:false,error:'Radio question needs exactly one choice'});return;}
      const selected = new Set(indices);
      for (let i=0;i<q.options.length;i++) {
        const input = q.options[i].input;
        if (!document.contains(input)) {sendResponse({ok:false,error:'Question input detached during selection'});return;}
        const wanted = selected.has(i);
        if (input.checked !== wanted) {
          if (isCheckbox || wanted) input.click();
          // Canvas uses change events to autosave answers; clicking ordinarily triggers both.
        }
      }
      const verified = q.options.every((o,i) => o.input.checked === selected.has(i));
      if (!verified) {
        sendResponse({ok:false,error:'Could not verify selected answer. Canvas may have blocked the click.'});return;
      }
      setStatus('Verified answer ' + indices.map(letter).join(', ') + ' selected.');
      sendResponse({ok:true,selected:indices.map(letter)});
    } else if (msg.type === 'TVCC_NEXT') {
      const button=nextButton();
      if (!button) {sendResponse({ok:false,error:'Next button not detected; check Canvas navigation'});return;}
      button.click();sendResponse({ok:true});
    } else if(msg.type === 'TVCC_STATUS') {setStatus(msg.message); sendResponse({ok:true});}
    return false;
  });
  // Presentation-only addition: the existing automation messages are unchanged.
  // Show Open ChatGPT only when no ChatGPT browser tab exists.
  let checkingChatGPT = false;
  async function updateChatGPTButton() {
    if (checkingChatGPT) return;
    checkingChatGPT = true;
    try {
      const tabs = await chrome.tabs.query({url:'https://chatgpt.com/*'});
      $('tvcc-open-gpt').hidden = tabs.length > 0;
    } catch (error) {
      // Fail quietly if the extension is reloaded while the page stays open.
    } finally { checkingChatGPT = false; }
  }
  $('tvcc-open-gpt').addEventListener('click', async () => {
    try {
      await chrome.tabs.create({url:'https://chatgpt.com/', active:true});
      $('tvcc-open-gpt').hidden = true;
      setStatus('Opened ChatGPT. Sign in if needed, then return here and click Start.');
    } catch (error) { setStatus('Could not open ChatGPT: ' + error.message); }
  });
  updateChatGPTButton();
  setInterval(updateChatGPTButton, 3500);
  $('tvcc-start').addEventListener('click',()=>chrome.runtime.sendMessage({type:'START_AUTO'},r=>setStatus(r?.message||chrome.runtime.lastError?.message||'Requested start')));
  $('tvcc-stop').addEventListener('click',()=>chrome.runtime.sendMessage({type:'STOP_AUTO'},r=>setStatus(r?.message||'Stop requested')));
  chrome.storage.local.get('tvccLastStatus').then(v => { if (v.tvccLastStatus) setStatus(v.tvccLastStatus); }).catch(()=>{});
  read();
  // Wake the MV3 worker to poll the ChatGPT page while this quiz is open.
  setInterval(() => {
    chrome.runtime.sendMessage({type:'CHECK_AUTO'}).catch(()=>{});
  }, 1800);
})();
