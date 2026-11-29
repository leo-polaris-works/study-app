// 英語ドリルの画面：1問1ページで答え、その場で○×を出す。終わったら（途中でやめても）回答を保存する。
// リスニングは端末の読み上げ機能で英語を流す。設定（問題数・種類・速さ）と、管理用の「英語ドリルの単語」もここ。計算は drill.js。

let drill = null; // { session, questions, index, answered, spokenIndex, view（question／settings）, saved }

const DRILL_TYPE_LABELS = { spell: 'つづり', listen: 'リスニング', write: '英文を書く' };

function drillToday() {
  return formatDate(new Date());
}

// 読み上げ（端末の機能。外部には送らない）
function canSpeak() {
  return typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
}

function speakEnglish(text) {
  if (!canSpeak()) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US';
  u.rate = DRILL_RATES[loadDrillSettings().rate];
  const voice = pickVoice(deviceVoices(), loadDrillSettings().voice);
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
}

function deviceVoices() {
  return canSpeak() && typeof speechSynthesis.getVoices === 'function' ? speechSynthesis.getVoices() || [] : [];
}

// 声の一覧は、ブラウザによってはあとから届く。設定を開いていれば描き直す
if (canSpeak() && typeof speechSynthesis.addEventListener === 'function') {
  speechSynthesis.addEventListener('voiceschanged', () => {
    if (drill && drill.view === 'settings' && currentScreen === 'screen-drill') renderDrill();
  });
}

// いま出せる種類（読み上げができない端末では、つづりだけ）
function drillTypes() {
  const types = loadDrillSettings().types.filter((t) => t !== 'listen' || canSpeak());
  return types.length ? types : ['spell'];
}

// TOP のボタン：記録する端末で、問題があるときだけ出す
function renderTopDrill() {
  const btn = $('menu-drill');
  const questions = drillQuestions(loadBanks(), drillTypes());
  btn.hidden = isReadOnly() || !questions.length;
  if (btn.hidden) return;
  const due = dueDrillCount(questions, drillState(loadActiveDrills()), drillToday());
  btn.innerHTML = '';
  btn.appendChild(el('span', null, '英語ドリル'));
  if (due) btn.appendChild(el('small', 'menu-sub', `今日の出し直し ${due}問`));
}

function startDrill() {
  if (isReadOnly()) return;
  const questions = drillQuestions(loadBanks(), drillTypes());
  const picked = pickDrillQuestions(questions, drillState(loadActiveDrills()), drillToday(), loadDrillSettings().count);
  if (!picked.length) return;
  drill = { session: newDrillSession(new Date()), questions: picked, index: 0, answered: false, spokenIndex: -1, view: 'question' };
  drill.session.count = picked.length;
  renderDrill();
  showScreen('screen-drill');
}

function saveDrillProgress() {
  if (!drill || !drill.session.items.length || drill.saved) return;
  const now = localIso();
  Object.assign(drill.session, { finishedAt: now, updatedAt: now });
  saveDrill(drill.session);
  drill.saved = true;
  kickSync();
}

function answerDrill(text, skipped) {
  const q = drill.questions[drill.index];
  const correct = !skipped && isDrillCorrect(q, text);
  drill.session.items.push({ qid: q.id, type: q.type, answer: skipped ? '' : String(text || '').trim(), correct, skipped: !!skipped });
  drill.answered = true;
  renderDrill();
}

function nextDrill() {
  drill.index++;
  drill.answered = false;
  if (drill.index >= drill.questions.length) saveDrillProgress();
  renderDrill();
}

function renderDrill() {
  const body = $('drill-body');
  body.innerHTML = '';
  $('btn-drill-settings').hidden = drill.view === 'settings';
  if (drill.view === 'settings') {
    $('drill-progress').textContent = '設定';
    renderDrillSettings(body);
    return;
  }
  const total = drill.questions.length;
  if (drill.index >= total) {
    $('drill-progress').textContent = '';
    renderDrillResult(body);
    return;
  }
  $('drill-progress').textContent = `${drill.index + 1} / ${total}`;
  const q = drill.questions[drill.index];
  const listen = q.type === 'listen';
  const card = el('div', 'drill-card');
  card.appendChild(el('div', 'drill-type', DRILL_TYPE_LABELS[q.type]));
  if (listen) {
    const play = el('button', 'btn drill-play', '🔊 もう一度聞く');
    play.type = 'button';
    play.addEventListener('click', () => speakEnglish(q.en));
    card.appendChild(el('div', 'drill-ja', '聞こえた英語を書こう'));
    card.appendChild(play);
  } else {
    card.appendChild(el('div', 'drill-ja', q.ja));
    if (q.hint) card.appendChild(el('div', 'drill-hint', q.hint));
  }
  body.appendChild(card);

  if (!drill.answered) {
    const input = el('input', 'drill-input');
    input.type = 'text';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('aria-label', '英語で答える');
    input.placeholder = '英語で入力';
    body.appendChild(input);
    const send = el('button', 'btn btn-primary btn-big', '答える');
    send.type = 'button';
    send.addEventListener('click', () => answerDrill(input.value, false));
    input.addEventListener('keydown', (e) => {
      if (e && e.key === 'Enter') answerDrill(input.value, false);
    });
    body.appendChild(send);
    body.appendChild(smallButton('わからない', () => answerDrill('', true), 'btn-link'));
    // リスニングは、問題を出したときに1回流す（ボタンを押した流れの中で流すので、スマホでも鳴る）
    if (listen && drill.spokenIndex !== drill.index) {
      drill.spokenIndex = drill.index;
      speakEnglish(q.en);
    }
    if (input.focus) input.focus();
    return;
  }

  const it = drill.session.items[drill.session.items.length - 1];
  const result = el('div', 'drill-result' + (it.correct ? ' is-ok' : ' is-ng'));
  result.appendChild(el('div', 'drill-mark', it.correct ? '○ 正解' : '× 答え'));
  result.appendChild(el('div', 'drill-answer', q.en));
  if (listen) result.appendChild(el('div', 'drill-hint', q.ja));
  if (!it.correct && it.answer) result.appendChild(el('div', 'drill-yours', `あなたの答え：${it.answer}`));
  body.appendChild(result);
  const next = el('button', 'btn btn-primary btn-big', drill.index + 1 >= total ? '結果を見る' : '次へ');
  next.type = 'button';
  next.addEventListener('click', nextDrill);
  body.appendChild(next);
}

function renderDrillResult(body) {
  const items = drill.session.items;
  const ok = items.filter((x) => x.correct).length;
  const minutes = Math.max(1, Math.round((Date.parse(drill.session.finishedAt) - Date.parse(drill.session.startedAt)) / 60000) || 1);
  const head = el('div', 'drill-summary');
  head.appendChild(el('div', 'drill-score', `${items.length}問中 ${ok}問 ○`));
  head.appendChild(el('div', 'field-note', `${minutes}分`));
  body.appendChild(head);
  const wrong = items.filter((x) => !x.correct);
  if (wrong.length) {
    body.appendChild(el('h3', 'plan-heading', 'あした、もう一度出る問題'));
    const list = el('ul', 'drill-wrong');
    wrong.forEach((x) => {
      const q = drill.questions.find((y) => y.id === x.qid);
      list.appendChild(el('li', null, `${q.type === 'listen' ? '（聞く）' : ''}${q.ja}　${q.en}`));
    });
    body.appendChild(list);
  } else body.appendChild(el('div', 'review-facts', '全部できました'));
  const top = el('button', 'btn btn-big', 'TOPへ');
  top.type = 'button';
  top.addEventListener('click', () => goTo('screen-top'));
  body.appendChild(top);
}

// --- 設定（端末ごと。次のドリルから変わる） ---
function renderDrillSettings(body) {
  const s = loadDrillSettings();
  const group = (label, options, selected, onPick) => {
    body.appendChild(el('div', 'field-label', label));
    const chips = el('div', 'chips');
    options.forEach(([value, text, disabled]) => {
      const chip = makeChip(text, selected(value), () => {
        onPick(value);
        renderDrill();
      });
      if (disabled) chip.disabled = true;
      chips.appendChild(chip);
    });
    body.appendChild(chips);
  };
  group('1回の問題数', DRILL_COUNTS.map((n) => [n, `${n}問`]), (v) => v === s.count, (v) => saveDrillSettings({ count: v }));
  const speakable = canSpeak();
  const typeKey = s.types.length === 2 ? 'both' : s.types[0];
  group(
    '出す問題',
    [
      ['both', '両方', !speakable],
      ['spell', 'つづり'],
      ['listen', 'リスニング', !speakable],
    ],
    (v) => v === typeKey,
    (v) => saveDrillSettings({ types: v === 'both' ? DRILL_TYPES.slice() : [v] })
  );
  group(
    '読み上げの速さ',
    [
      ['slower', 'とてもゆっくり', !speakable],
      ['slow', 'ゆっくり', !speakable],
      ['normal', 'ふつう', !speakable],
    ],
    (v) => v === s.rate,
    (v) => {
      saveDrillSettings({ rate: v });
      speakEnglish('library');
    }
  );
  // 声：聞き取りやすい順に最大6つ。押すと、その声で読む
  const voices = englishVoices(deviceVoices()).slice(0, 6);
  if (speakable && voices.length) {
    const current = pickVoice(deviceVoices(), s.voice);
    group(
      '声（押すと、その声で読みます）',
      voices.map((v) => [v.voiceURI, v.name]),
      (v) => !!current && v === current.voiceURI,
      (v) => {
        saveDrillSettings({ voice: v });
        speakEnglish('library');
      }
    );
  }
  if (speakable) body.appendChild(smallButton('🔊 聞いてみる', () => speakEnglish('This is a pen.')));
  else body.appendChild(el('div', 'field-note', 'この端末では読み上げが使えないので、つづりだけ出します'));
  body.appendChild(el('div', 'field-note', '問題数と出す問題は、次のドリルから変わります'));
  const back = el('button', 'btn btn-primary btn-big', 'もどる');
  back.type = 'button';
  back.addEventListener('click', () => {
    drill.view = 'question';
    if (!drill.questions.length) goTo('screen-top');
    else renderDrill();
  });
  body.appendChild(back);
}

// 途中でやめる：ここまでの答えは保存する
$('btn-drill-quit').addEventListener('click', () => {
  if (drill && drill.index < drill.questions.length && drill.session.items.length) {
    if (!confirm('ここでやめますか？ここまでの答えは保存します')) return;
    saveDrillProgress();
  }
  goTo('screen-top');
});

$('btn-drill-settings').addEventListener('click', () => {
  if (!drill) return;
  drill.view = 'settings';
  renderDrill();
});

$('menu-drill').addEventListener('click', startDrill);

// --- 英語ドリルの単語（管理用。自分で足した問題を drill-bank/bank-user.json に保存する） ---
function renderDrillWords(error) {
  const body = $('drill-words-body');
  body.innerHTML = '';
  const form = el('div', 'drill-word-form');
  const field = (label, placeholder) => {
    form.appendChild(el('div', 'field-label', label));
    const input = el('input', 'plan-input');
    input.type = 'text';
    input.placeholder = placeholder;
    input.setAttribute('autocomplete', 'off');
    form.appendChild(input);
    return input;
  };
  const ja = field('日本語', '例：図書館');
  const en = field('英語', '例：library');
  en.setAttribute('autocapitalize', 'off');
  en.setAttribute('autocorrect', 'off');
  en.setAttribute('spellcheck', 'false');
  const hint = field('ヒント（なくてよい）', '例：名詞');
  if (error) form.appendChild(el('div', 'field-warn', error));
  const add = el('button', 'btn btn-primary', '足す');
  add.type = 'button';
  add.addEventListener('click', () => addDrillWord(ja.value, en.value, hint.value));
  form.appendChild(add);
  body.appendChild(form);

  const items = userBank().items.filter((q) => !q.deleted);
  body.appendChild(el('h3', 'plan-heading', `足した単語（${items.length}）`));
  if (!items.length) body.appendChild(el('div', 'field-note', 'まだありません。基本の単語は、保存先の問題のファイルから読み込みます'));
  items
    .slice()
    .reverse()
    .forEach((q) => {
      const row = el('div', 'drill-word-row');
      row.appendChild(el('span', 'drill-word-ja', q.ja));
      row.appendChild(el('span', 'drill-word-en', q.en));
      row.appendChild(smallButton('消す', () => removeDrillWord(q.id), 'btn-link'));
      body.appendChild(row);
    });
}

function addDrillWord(ja, en, hint) {
  const error = checkDrillWord(ja, en);
  if (error) {
    renderDrillWords(error);
    return;
  }
  const bank = userBank();
  const q = { id: 'u-' + Date.now().toString(36), type: 'spell', ja: ja.trim(), en: en.trim().replace(/\s+/g, ' '), source: 'user' };
  if (String(hint || '').trim()) q.hint = hint.trim();
  bank.items.push(q);
  saveBank(bank);
  kickSync();
  renderDrillWords();
}

// 消すは印だけ（これまでの回答の意味が変わらないように）
function removeDrillWord(id) {
  const bank = userBank();
  const q = bank.items.find((x) => x.id === id);
  if (!q || !confirm(`「${q.ja}　${q.en}」を消しますか？`)) return;
  q.deleted = true;
  saveBank(bank);
  kickSync();
  renderDrillWords();
}

$('menu-drill-words').addEventListener('click', () => {
  renderDrillWords();
  showScreen('screen-drill-words');
});

// --- 振り返りの観点「ドリル」（今週・月・テストまで） ---
// 何問やって何問○だったかのグラフ（今週は日ごと、月・テストまでは週ごと）、種類ごとの正答率、間違えた問題（ダイアログ）
function renderDrillView(c, range) {
  const drills = loadActiveDrills();
  if (!drills.length) {
    c.appendChild(el('div', 'field-note', '英語ドリルはまだやっていません'));
    return;
  }
  const byId = {};
  drillQuestions(loadBanks(), DRILL_TYPES.concat(['write'])).forEach((q) => (byId[q.id] = q));
  const st = drillStats(drills, range.from, range.to, byId);
  const ok = Object.values(st.byType).reduce((a, x) => a + x.ok, 0);
  c.appendChild(
    el('div', 'review-facts', st.count ? `英語ドリル　${st.days}日・${st.count}問・${st.minutes ? formatMinutes(st.minutes) : '1分未満'}　正答率 ${Math.round((ok / st.count) * 100)}%` : 'この期間は英語ドリルをやっていません')
  );

  const buckets = drillBuckets(drills, range, todayStr());
  const max = Math.max(1, ...buckets.map((b) => b.n));
  const chart = el('div', 'trend');
  buckets.forEach((b) => {
    const col = el('div', 'trend-col' + (b.current ? ' is-today' : '') + (b.future ? ' is-future' : ''));
    col.appendChild(el('div', 'trend-value', b.n ? `${b.ok}/${b.n}` : ''));
    const box = el('div', 'trend-box');
    [
      ['drill-trend-ok', b.ok],
      ['drill-trend-ng', b.n - b.ok],
    ].forEach(([cls, n]) => {
      if (!n) return;
      const seg = el('div', `trend-seg ${cls}`);
      seg.style.height = `${(n / max) * 100}%`;
      box.appendChild(seg);
    });
    col.appendChild(box);
    col.appendChild(el('div', 'trend-label', shortDate(b.from)));
    chart.appendChild(col);
  });
  c.appendChild(chart);
  const legend = el('div', 'trend-legend');
  [
    ['drill-trend-ok', '○'],
    ['drill-trend-ng', '×'],
  ].forEach(([cls, label]) => {
    const x = el('span', 'trend-legend-item');
    x.appendChild(el('span', `trend-dot ${cls}`));
    x.appendChild(el('span', null, label));
    legend.appendChild(x);
  });
  c.appendChild(legend);

  ['spell', 'listen'].forEach((t) => {
    const x = st.byType[t];
    if (!x) return;
    const row = el('div', 'subj-row drill-stat-row');
    row.appendChild(el('span', 'drill-stat-name', DRILL_TYPE_LABELS[t]));
    row.appendChild(progressBar(x.ok / x.n));
    row.appendChild(el('span', 'subj-row-value', `${Math.round((x.ok / x.n) * 100)}%（${x.ok}/${x.n}）`));
    c.appendChild(row);
  });
  if (st.hard.length) {
    const btn = el('button', 'btn drill-miss-btn', `間違えた問題 ${st.hard.length}問を見る`);
    btn.type = 'button';
    btn.addEventListener('click', () => openDrillMissDialog(st.hard));
    c.appendChild(btn);
  }
  c.appendChild(el('div', 'field-note', 'グラフの数字は ○の数/問題数。正答率は、この期間に答えた問題のうち○の割合'));
}

// 間違えた問題：この期間に間違えた回数の多い順。今までの回数が多ければ添える
function openDrillMissDialog(hard) {
  const body = $('drill-miss-body');
  body.innerHTML = '';
  hard.forEach((h) => {
    const row = el('div', 'drill-hard');
    row.appendChild(el('span', null, `${h.q.type === 'listen' ? '（聞く）' : ''}${h.q.ja}　${h.q.en}`));
    row.appendChild(el('span', 'drill-hard-n', `×${h.wrong}${h.total > h.wrong ? `（今まで×${h.total}）` : ''}${h.mastered ? '（覚えた）' : ''}`));
    body.appendChild(row);
  });
  body.appendChild(el('div', 'field-note', '×は、この期間に間違えた回数'));
  $('drill-miss-dialog').hidden = false;
}

$('btn-drill-miss-close').addEventListener('click', () => ($('drill-miss-dialog').hidden = true));
$('drill-miss-dialog').addEventListener('click', (e) => {
  if (e.target === $('drill-miss-dialog')) $('drill-miss-dialog').hidden = true;
});
