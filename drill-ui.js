// 英語ドリルの画面：1問1ページで答え、その場で○×を出す。終わったら（途中でやめても）回答を保存する。計算は drill.js。

let drill = null; // { session, questions, index, answered（今の問題に答えたか）, startedMs }

const DRILL_TYPE_LABELS = { spell: 'つづり', listen: 'リスニング', write: '英文を書く' };

function drillToday() {
  return formatDate(new Date());
}

// TOP のボタン：記録する端末で、問題があるときだけ出す
function renderTopDrill() {
  const btn = $('menu-drill');
  const questions = drillQuestions(loadBanks(), 'spell');
  btn.hidden = isReadOnly() || !questions.length;
  if (btn.hidden) return;
  const due = dueDrillCount(questions, drillState(loadActiveDrills()), drillToday());
  btn.innerHTML = '';
  btn.appendChild(el('span', null, '英語ドリル'));
  btn.appendChild(el('small', 'menu-sub', due ? `今日の出し直し ${due}問` : '新しい単語から'));
}

function startDrill() {
  if (isReadOnly()) return;
  const questions = drillQuestions(loadBanks(), 'spell');
  const today = drillToday();
  const picked = pickDrillQuestions(questions, drillState(loadActiveDrills()), today, loadDrillSettings().count);
  if (!picked.length) return;
  drill = { session: newDrillSession(new Date()), questions: picked, index: 0, answered: false };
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
  const total = drill.questions.length;
  if (drill.index >= total) {
    $('drill-progress').textContent = '';
    renderDrillResult(body);
    return;
  }
  $('drill-progress').textContent = `${drill.index + 1} / ${total}`;
  const q = drill.questions[drill.index];
  const card = el('div', 'drill-card');
  card.appendChild(el('div', 'drill-type', DRILL_TYPE_LABELS[q.type]));
  card.appendChild(el('div', 'drill-ja', q.ja));
  if (q.hint) card.appendChild(el('div', 'drill-hint', q.hint));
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
    if (input.focus) input.focus();
    return;
  }

  const it = drill.session.items[drill.session.items.length - 1];
  const result = el('div', 'drill-result' + (it.correct ? ' is-ok' : ' is-ng'));
  result.appendChild(el('div', 'drill-mark', it.correct ? '○ 正解' : '× 答え'));
  result.appendChild(el('div', 'drill-answer', q.en));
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
      list.appendChild(el('li', null, `${q.ja}　${q.en}`));
    });
    body.appendChild(list);
  } else body.appendChild(el('div', 'review-facts', '全部できました'));
  const top = el('button', 'btn btn-big', 'TOPへ');
  top.type = 'button';
  top.addEventListener('click', () => goTo('screen-top'));
  body.appendChild(top);
}

// 途中でやめる：ここまでの答えは保存する
$('btn-drill-quit').addEventListener('click', () => {
  if (drill && drill.index < drill.questions.length && drill.session.items.length) {
    if (!confirm('ここでやめますか？ここまでの答えは保存します')) return;
    saveDrillProgress();
  }
  goTo('screen-top');
});

$('menu-drill').addEventListener('click', startDrill);
