/* Case home: drop papers + explain (type or speak) → review → generate.
   Uses globals from index.html. All model output is inserted with textContent. */
(function () {
  'use strict';
  const EXTRACT_URL = 'https://ininmjjxnemjyvqhrhup.supabase.co/functions/v1/extract-doc';
  const $ = id => document.getElementById(id);
  let files = [];      // { name, type, data, facts }
  let plan = null;
  let busy = false;
  let recognition = null;

  function el(tag, cls, content) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (content !== undefined) node.textContent = content;
    return node;
  }
  function status(message) { $('ch-status').textContent = message || ''; }
  function remaining() { return Math.max(0, getPlanLimit() - monthlyGenCount); }

  /* ── papers ── */
  function addFiles(list) {
    Array.from(list).forEach(file => {
      const readable = /^image\/|^application\/pdf$/.test(file.type) || /\.pdf$/i.test(file.name);
      if (!readable) return showToast('Only PDF and photo files can be read: ' + file.name, 'err');
      if (file.size > 4194304) return showToast('File too large (max 4MB): ' + file.name, 'err');
      if (files.length >= 5) return showToast('Maximum 5 papers', 'err');
      if (files.some(f => f.name === file.name)) return;
      const entry = { name: file.name, type: file.type || 'application/pdf', data: null, facts: null };
      files.push(entry);
      const reader = new FileReader();
      reader.onload = e => { entry.data = e.target.result.split(',')[1]; renderFiles(); };
      reader.readAsDataURL(file);
    });
    renderFiles();
  }
  function renderFiles() {
    const box = $('ch-files');
    box.textContent = '';
    files.forEach((file, i) => {
      const chip = el('span', 'ch-chip', file.name + ' ');
      const remove = el('button', '', '✕');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + file.name);
      remove.onclick = () => { if (!busy) { files.splice(i, 1); renderFiles(); } };
      chip.appendChild(remove);
      box.appendChild(chip);
    });
  }
  async function readPaper(file) {
    const response = await fetch(EXTRACT_URL, {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({
        tool: 'case', toolTitle: 'Case intake',
        fields: { fieldSchema: JSON.stringify({ facts: 'Every party name, parentage, address, date, amount, FIR or case number, police station, court, legal section and event stated in this paper, as plain text' }) },
        attachedFiles: [{ name: file.name, type: file.type, data: file.data }]
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not read the file');
    const facts = data.extracted && data.extracted.facts;
    if (!facts) throw new Error('Nothing readable was found');
    return typeof facts === 'string' ? facts : JSON.stringify(facts);
  }

  /* ── voice (built into the browser; no key, no cost) ── */
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  function stopMic() { if (recognition) recognition.stop(); }
  function toggleMic() {
    if (recognition) return stopMic();
    const box = $('ch-explain');
    recognition = new Speech();
    recognition.lang = $('ch-mic-lang').value;
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = e => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) box.value = (box.value.trim() + ' ' + e.results[i][0].transcript.trim()).trim();
      }
    };
    recognition.onerror = e => showToast(e.error === 'not-allowed'
      ? 'Allow microphone access to speak'
      : 'Voice input stopped. You can type instead.', 'err');
    recognition.onend = () => { recognition = null; $('ch-mic').classList.remove('on'); $('ch-mic').setAttribute('aria-pressed', 'false'); };
    recognition.start();
    $('ch-mic').classList.add('on');
    $('ch-mic').setAttribute('aria-pressed', 'true');
  }

  /* ── step 1: discuss ── */
  async function analyse() {
    if (busy) return;
    stopMic();
    const explanation = $('ch-explain').value.trim();
    if (!explanation && !files.length) return showToast('Explain the case or drop a paper first', 'err');
    if (files.some(f => !f.data)) return showToast('Still loading the file, try again in a moment', 'err');
    busy = true;
    $('ch-go').disabled = true;
    $('ch-review').hidden = true;
    $('ch-results').textContent = '';
    try {
      const failed = [];
      for (const file of files) {
        if (file.facts) continue;
        status('Reading ' + file.name + '…');
        try { file.facts = await readPaper(file); }
        catch (err) { failed.push(file.name + ' (' + err.message + ')'); }
      }
      if (failed.length) {
        if (!explanation && failed.length === files.length) throw new Error('Could not read: ' + failed.join(', ') + '. Please explain the case in the box.');
        if (!confirm('Could not read: ' + failed.join(', ') + '.\n\nContinue without these papers?')) { status(''); return; }
      }
      status('Understanding the case…');
      const papers = files.map(f => f.facts).filter(Boolean).map(f => f.slice(0, 6000));
      const response = await fetch('/api/intake', {
        method: 'POST', headers: await authHeaders(),
        body: JSON.stringify({ explanation, papers })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      plan = { ...data, explanation, papers };
      renderReview();
      status('');
    } catch (err) {
      status('');
      showToast(err.message, 'err');
    } finally {
      busy = false;
      $('ch-go').disabled = false;
    }
  }

  /* ── step 2: the lawyer chooses; nothing is charged yet ── */
  function documentRow(doc, checked) {
    const row = el('label', 'ch-doc');
    const box = el('input');
    box.type = 'checkbox';
    box.value = doc.type;
    box.checked = checked;
    box.onchange = updateCost;
    const words = el('span');
    words.appendChild(el('strong', '', doc.title));
    if (doc.why) words.appendChild(el('small', '', doc.why));
    row.append(box, words);
    return row;
  }
  function renderReview() {
    $('ch-summary').textContent = plan.summary;
    for (const [id, priority] of [['ch-needed', 'needed'], ['ch-suggested', 'suggested']]) {
      const box = $(id);
      box.textContent = '';
      const docs = plan.documents.filter(d => d.priority === priority);
      docs.forEach(d => box.appendChild(documentRow(d, priority === 'needed')));
      box.previousElementSibling.hidden = !docs.length;
    }
    const other = $('ch-other');
    other.textContent = '';
    other.add(new Option('Add another document…', ''));
    Object.keys(TOOLS)
      .filter(type => !plan.documents.some(d => d.type === type))
      .forEach(type => other.add(new Option(TOOLS[type].title, type)));

    const questions = $('ch-questions');
    questions.textContent = '';
    plan.questions.forEach((q, i) => {
      const label = el('label', 'ch-q');
      label.appendChild(el('span', '', q));
      const input = el('input');
      input.type = 'text';
      input.id = 'ch-answer-' + i;
      input.dir = 'auto';
      label.appendChild(input);
      questions.appendChild(label);
    });
    $('ch-review').hidden = false;
    updateCost();
    $('ch-review').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function addOther() {
    const type = $('ch-other').value;
    if (!type) return;
    $('ch-needed').previousElementSibling.hidden = false;
    $('ch-needed').appendChild(documentRow({ type, title: TOOLS[type].title }, true));
    $('ch-other').selectedOptions[0].remove();
    updateCost();
  }
  function selected() {
    return Array.from(document.querySelectorAll('#ch-review .ch-doc input:checked')).map(b => b.value);
  }
  function updateCost() {
    const count = selected().length;
    const left = remaining();
    const noun = n => n + (n === 1 ? ' document' : ' documents');
    $('ch-cost').textContent = 'This will use ' + noun(count) + ' from your plan. You have ' + left + ' left this month.';
    $('ch-cost').classList.toggle('over', count > left);
    $('ch-create').disabled = !count || count > left;
    $('ch-create').textContent = count ? 'Create ' + noun(count) : 'Choose a document';
  }

  /* ── step 3: draft ── */
  async function draftOne(type, fields, lang, row) {
    const title = TOOLS[type].title;
    row.textContent = '';
    row.appendChild(el('span', '', title + ' — drafting…'));
    try {
      const response = await fetch('/api/generate', {
        method: 'POST', headers: await authHeaders(),
        body: JSON.stringify({ tool: type, toolTitle: title, lang, fields })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Generation failed');
      monthlyGenCount += 1;
      updateUsageDisplay();

      const record = { user_id: currentUser.id, tool_type: type, title: (title + ' — ' + plan.case_title).slice(0, 80), html_content: data.html, created_at: new Date().toISOString() };
      const { data: saved } = await sb.from('documents').insert(record).select().single();
      if (saved) { docCount += 1; updateDocCount(); renderDocCard(saved); }
      row.textContent = '';
      row.appendChild(el('span', '', title + (saved ? ' — ready and saved' : ' — ready, but NOT saved. Open it and export now.')));
      const open = el('button', 'ch-small', 'Open');
      open.type = 'button';
      open.onclick = () => openSavedDoc({ ...(saved || record), lang });
      row.appendChild(open);
    } catch (err) {
      row.textContent = '';
      row.appendChild(el('span', 'over', title + ' — not created: ' + err.message));
      const retry = el('button', 'ch-small', 'Try again');
      retry.type = 'button';
      retry.onclick = () => draftOne(type, fields, lang, row);
      row.appendChild(retry);
    }
  }
  async function create() {
    if (busy) return;
    const types = selected();
    if (!types.length || types.length > remaining()) return updateCost();
    const answers = plan.questions
      .map((q, i) => { const a = $('ch-answer-' + i).value.trim(); return a ? q + '\n' + a : ''; })
      .filter(Boolean).join('\n\n');
    const fields = {
      'Matter as explained by the advocate': plan.explanation,
      'Facts read from case papers': plan.papers.join('\n\n'),
      'Advocate answers to follow-up questions': answers
    };
    const lang = $('ch-lang').value;
    busy = true;
    $('ch-create').disabled = true;
    $('ch-go').disabled = true;
    const results = $('ch-results');
    results.textContent = '';
    const rows = types.map(type => {
      const row = el('div', 'ch-result');
      row.appendChild(el('span', '', TOOLS[type].title + ' — waiting'));
      results.appendChild(row);
      return row;
    });
    status('Drafting. Keep this page open; each document can take a few minutes.');
    for (let i = 0; i < types.length; i++) await draftOne(types[i], fields, lang, rows[i]);
    status('');
    busy = false;
    $('ch-go').disabled = false;
    $('ch-review').hidden = true;   // prevents an accidental second charge
  }

  function reset() {
    if (busy) return;
    stopMic();
    files = [];
    plan = null;
    renderFiles();
    $('ch-explain').value = '';
    $('ch-results').textContent = '';
    $('ch-review').hidden = true;
    status('');
  }

  const zone = $('ch-drop');
  const input = $('ch-file');
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('drag'); addFiles(e.dataTransfer.files); });
  if (Speech) $('ch-mic').addEventListener('click', toggleMic);
  else { $('ch-mic').hidden = true; $('ch-mic-lang').hidden = true; $('ch-mic-note').textContent = 'Voice input needs Chrome, Edge or Safari. You can type instead.'; }
  $('ch-go').addEventListener('click', analyse);
  $('ch-other').addEventListener('change', addOther);
  $('ch-create').addEventListener('click', create);
  window.newCase = reset;
})();
