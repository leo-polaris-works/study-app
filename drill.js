// 英語ドリルの計算：採点・出し直しの段階・出す問題の選び方・設定。画面から独立した計算だけを置く。

const DRILL_INTERVALS = [3, 7, 14]; // ○が続いたときの次に出す日（日後）。この先は「覚えた」
const DRILL_COUNTS = [5, 10, 15, 20];
const DRILL_DEFAULT_COUNT = 10;
const DRILL_TYPES = ['spell', 'listen'];
const DRILL_RATES = { slower: 0.6, slow: 0.7, normal: 0.95 }; // 読み上げの速さ
const DRILL_SETTINGS_KEY = 'study_drill_settings_v1';
const LISTEN_SUFFIX = ':listen'; // つづりの単語から作るリスニングの問題の ID（段階を別に数える）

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

// 問題（自分で足した問題 → 基本の問題の順）。消したものは除く。
// リスニングは、つづりの単語を読み上げて出す（ID の後ろに :listen）。リスニング用の問題（type: listen）があればそれも出す
function drillQuestions(banks, types) {
  const want = Array.isArray(types) ? types : [types];
  const order = (b) => (b.id === BANK_PREFIX + 'user' ? 0 : 1);
  const out = [];
  const seen = new Set();
  const add = (q) => {
    if (seen.has(q.id)) return;
    seen.add(q.id);
    out.push(q);
  };
  banks
    .slice()
    .sort((a, b) => order(a) - order(b))
    .forEach((b) =>
      (b.items || []).forEach((q) => {
        if (q.deleted) return;
        if (q.type === 'spell') {
          if (want.includes('spell')) add(q);
          if (want.includes('listen')) add(Object.assign({}, q, { id: q.id + LISTEN_SUFFIX, type: 'listen', baseId: q.id }));
        } else if (want.includes(q.type)) add(q);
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

// 今日出す問題：出す日になった問題（古い順）を先に、残りを新しい問題で埋める。
// 新しい問題は、種類ごとに交互に出す。同じ単語を1回のうちに2回（つづりとリスニング）は出さない
function pickDrillQuestions(questions, state, today, count) {
  const baseOf = (q) => q.baseId || q.id;
  const used = new Set();
  const out = [];
  const take = (q) => {
    if (out.length >= count || used.has(baseOf(q))) return false;
    used.add(baseOf(q));
    out.push(q);
    return true;
  };
  questions
    .filter((q) => state[q.id] && !state[q.id].mastered && state[q.id].due && state[q.id].due <= today)
    .sort((a, b) => (state[a.id].due < state[b.id].due ? -1 : state[a.id].due > state[b.id].due ? 1 : 0))
    .forEach(take);
  const fresh = questions
    .filter((q) => !state[q.id])
    .map((q, i) => ({ q, i }))
    .sort((a, b) => (a.q.source === 'user' ? 0 : 1) - (b.q.source === 'user' ? 0 : 1) || (a.q.level || 0) - (b.q.level || 0) || a.i - b.i)
    .map((x) => x.q);
  const lanes = [...new Set(fresh.map((q) => q.type))].map((t) => fresh.filter((q) => q.type === t));
  const pos = lanes.map(() => 0);
  let moved = true;
  while (out.length < count && moved) {
    moved = false;
    lanes.forEach((lane, k) => {
      while (pos[k] < lane.length && out.length < count) {
        const q = lane[pos[k]++];
        moved = true;
        if (take(q)) break;
      }
    });
  }
  return out;
}

function dueDrillCount(questions, state, today) {
  return questions.filter((q) => state[q.id] && !state[q.id].mastered && state[q.id].due && state[q.id].due <= today).length;
}

// --- 集計（TOP・振り返り） ---
function drillsBetween(drills, from, to) {
  return drills.filter((d) => !d.deleted && d.date >= from && d.date <= to);
}

function drillMinutes(list) {
  return Math.round(list.reduce((a, d) => a + Math.max(0, Date.parse(d.finishedAt) - Date.parse(d.startedAt)), 0) / 60000);
}

const isDrillOk = (it) => it.correct === true && !it.skipped;

// TOP の「英ド」の行：今週の曜日ごとにやったか（月〜日）・問題数・時間・あき（最後にやった日から2日以上。やったことがなければ Infinity）
function drillWeek(drills, weekStart, today) {
  const list = drillsBetween(drills, weekStart, shiftDate(weekStart, 6));
  const dates = new Set(list.map((d) => d.date));
  const last = drills.filter((d) => !d.deleted && d.date <= today).reduce((a, d) => (d.date > a ? d.date : a), '');
  const gap = last ? daysUntil(last, today) : Infinity;
  return {
    days: [0, 1, 2, 3, 4, 5, 6].map((k) => dates.has(shiftDate(weekStart, k))),
    count: list.reduce((a, d) => a + d.items.length, 0),
    minutes: drillMinutes(list),
    gap: gap >= 2 ? gap : null,
  };
}

// 振り返りのグラフ：今週は日ごと、月・テストまでは週ごとの、問題数と○の数
function drillBuckets(drills, range, today) {
  const out = [];
  let from = range.from;
  while (from <= range.to) {
    const weekEnd = shiftDate(startOfWeekStr(parseDate(from)), 6);
    const to = range.kind === 'week' ? from : weekEnd < range.to ? weekEnd : range.to;
    const items = [].concat(...drillsBetween(drills, from, to).map((d) => d.items));
    out.push({ from, to, n: items.length, ok: items.filter(isDrillOk).length, future: from > today, current: from <= today && today <= to });
    from = shiftDate(to, 1);
  }
  return out;
}

// 振り返りのまとめ：日数・問題数・時間・種類ごとの正答率・この期間に間違えた問題（この期間と今までの×の回数。多い順）
function drillStats(drills, from, to, questionsById) {
  const list = drillsBetween(drills, from, to);
  const byType = {};
  const missed = {};
  list.forEach((d) =>
    d.items.forEach((it) => {
      const x = (byType[it.type] = byType[it.type] || { n: 0, ok: 0 });
      x.n++;
      if (isDrillOk(it)) x.ok++;
      else missed[it.qid] = (missed[it.qid] || 0) + 1;
    })
  );
  const upto = drillState(drills.filter((d) => !d.deleted && d.date <= to));
  const hard = Object.keys(missed)
    .filter((id) => upto[id] && questionsById[id])
    .map((id) => ({ q: questionsById[id], wrong: missed[id], total: upto[id].wrong, mastered: upto[id].mastered }))
    .sort((a, b) => b.wrong - a.wrong || b.total - a.total);
  return {
    days: new Set(list.map((d) => d.date)).size,
    count: list.reduce((a, d) => a + d.items.length, 0),
    minutes: drillMinutes(list),
    byType,
    hard,
  };
}

// 端末ごとの設定：1回の問題数・出す種類・読み上げの速さ
function loadDrillSettings() {
  const s = readJson(DRILL_SETTINGS_KEY, {});
  const types = Array.isArray(s.types) ? s.types.filter((t) => DRILL_TYPES.includes(t)) : [];
  return {
    count: DRILL_COUNTS.includes(s.count) ? s.count : DRILL_DEFAULT_COUNT,
    types: types.length ? types : DRILL_TYPES.slice(),
    rate: DRILL_RATES[s.rate] ? s.rate : 'slow',
    voice: typeof s.voice === 'string' ? s.voice : '', // 声（端末の声の voiceURI）。空なら自動で選ぶ
  };
}

// 読み上げの声：遊びの声（わざと変な抑揚の声）を外し、聞き取りやすい声を先に並べる
const NOVELTY_VOICES = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|junior|ralph|fred|kathy|grandma|grandpa|rocko|shelley|flo\b|eddy|reed|sandy/i;
const PREFERRED_VOICES = [/google us english/i, /samantha/i, /^alex/i, /microsoft (aria|jenny|guy)/i, /google uk english female/i, /daniel/i, /karen/i, /moira/i, /tessa/i];

function englishVoices(voices) {
  const rank = (v) => {
    const i = PREFERRED_VOICES.findIndex((re) => re.test(v.name || ''));
    return (i < 0 ? 50 : i) + (/^en[-_]US/i.test(v.lang) ? 0 : 0.5);
  };
  return (voices || []).filter((v) => /^en[-_](US|GB|AU|CA|IE|NZ)/i.test(v.lang || '') && !NOVELTY_VOICES.test(v.name || '')).sort((a, b) => rank(a) - rank(b));
}

function pickVoice(voices, voiceURI) {
  const list = englishVoices(voices);
  return list.find((v) => v.voiceURI === voiceURI) || list[0] || null;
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

// 自分で足す単語の入力チェック。戻り値はエラーの文（問題なければ null）
function checkDrillWord(ja, en) {
  if (!String(ja || '').trim()) return '日本語を入れてください';
  const e = String(en || '').trim();
  if (!e) return '英語を入れてください';
  if (!/^[A-Za-z][A-Za-z' .,-]*$/.test(e)) return '英語は半角の英字で入れてください';
  return null;
}
