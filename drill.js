// 英語ドリルの計算：採点・出し直しの段階・出す問題の選び方。画面から独立した計算だけを置く。

const DRILL_INTERVALS = [3, 7, 14]; // ○が続いたときの次に出す日（日後）。この先は「覚えた」
const DRILL_COUNTS = [5, 10, 15, 20];
const DRILL_DEFAULT_COUNT = 10;
const DRILL_SETTINGS_KEY = 'study_drill_settings_v1';

// 答えの比べ方：大文字・小文字、前後と重なった空白、文末の . ? ! は区別しない
function normalizeAnswer(s) {
  return String(s || '')
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.?!]+$/, '')
    .trim()
    .toLowerCase();
}

function isDrillCorrect(question, answer) {
  const a = normalizeAnswer(answer);
  if (!a) return false;
  return [question.en].concat(question.alt || []).some((x) => normalizeAnswer(x) === a);
}

// 問題（自分で足した問題 → 基本の問題の順）。消したものは除く
function drillQuestions(banks, type) {
  const order = (b) => (b.id === BANK_PREFIX + 'user' ? 0 : 1);
  const out = [];
  const seen = new Set();
  banks
    .slice()
    .sort((a, b) => order(a) - order(b))
    .forEach((b) =>
      (b.items || []).forEach((q) => {
        if (q.deleted || (type && q.type !== type) || seen.has(q.id)) return;
        seen.add(q.id);
        out.push(q);
      })
    );
  return out;
}

// これまでの回答から、問題ごとの段階を出す。box：○が続いた回数（4で「覚えた」）、due：次に出す日
function drillState(drills) {
  const state = {};
  drills
    .filter((d) => !d.deleted)
    .slice()
    .sort((a, b) => (a.finishedAt < b.finishedAt ? -1 : a.finishedAt > b.finishedAt ? 1 : 0))
    .forEach((d) =>
      d.items.forEach((it) => {
        const s = (state[it.qid] = state[it.qid] || { box: 0, due: null, wrong: 0, seen: 0, last: null, mastered: false });
        const ok = it.type === 'write' ? it.grade === 'ok' : it.correct === true && !it.skipped;
        s.seen++;
        s.last = d.date;
        if (ok) {
          s.box++;
          s.mastered = s.box > DRILL_INTERVALS.length;
          s.due = s.mastered ? null : shiftDate(d.date, DRILL_INTERVALS[s.box - 1]);
        } else {
          s.box = 0;
          s.wrong++;
          s.mastered = false;
          s.due = shiftDate(d.date, 1);
        }
      })
    );
  return state;
}

// 今日出す問題：出す日になった問題（古い順）を先に、残りを新しい問題で埋める
function pickDrillQuestions(questions, state, today, count) {
  const due = questions
    .filter((q) => state[q.id] && !state[q.id].mastered && state[q.id].due && state[q.id].due <= today)
    .sort((a, b) => (state[a.id].due < state[b.id].due ? -1 : state[a.id].due > state[b.id].due ? 1 : 0));
  const fresh = questions
    .filter((q) => !state[q.id])
    .map((q, i) => ({ q, i }))
    .sort((a, b) => (a.q.source === 'user' ? 0 : 1) - (b.q.source === 'user' ? 0 : 1) || (a.q.level || 9) - (b.q.level || 9) || a.i - b.i)
    .map((x) => x.q);
  return due.concat(fresh).slice(0, count);
}

function dueDrillCount(questions, state, today) {
  return questions.filter((q) => state[q.id] && !state[q.id].mastered && state[q.id].due && state[q.id].due <= today).length;
}

function masteredDrillCount(state) {
  return Object.values(state).filter((s) => s.mastered).length;
}

// 端末ごとの設定（1回の問題数）
function loadDrillSettings() {
  const s = readJson(DRILL_SETTINGS_KEY, {});
  return { count: DRILL_COUNTS.includes(s.count) ? s.count : DRILL_DEFAULT_COUNT };
}

function saveDrillSettings(patch) {
  localStorage.setItem(DRILL_SETTINGS_KEY, JSON.stringify(Object.assign(loadDrillSettings(), patch)));
}

// 1回のドリルの保存データ
function newDrillSession(now) {
  const id = DRILL_PREFIX + makeRecordId(now);
  const iso = localIso(now);
  return { schemaVersion: SCHEMA_VERSION, id, date: formatDate(now), startedAt: iso, finishedAt: iso, count: 0, items: [], device: getDevice(), createdAt: iso, updatedAt: iso, deleted: false };
}
