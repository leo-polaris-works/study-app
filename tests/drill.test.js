// 英語ドリル（drill.js・data.js・sync.js）のテスト。実行：node app/tests/drill.test.js
// 通信は偽の GitHub だけ。日付は固定し、個人情報は入れない。

const assert = require('assert');
const { FakeGitHub, makeDevice } = require('./harness');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const TOKEN_W = 'github_pat_' + 'W'.repeat(60);
const TOKEN_R = 'github_pat_' + 'R'.repeat(60);
function newWorld() {
  const server = new FakeGitHub();
  server.addToken(TOKEN_W, 'write');
  server.addToken(TOKEN_R, 'read');
  return server;
}
async function connected(server, kind, token, mode) {
  const dev = makeDevice(server, kind);
  const r = await dev.ctx.connectWithToken({ token: token || TOKEN_W, mode: mode || 'write' });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  return dev;
}

const { ctx } = makeDevice(new FakeGitHub(), 'iPad');
const q = (id, en, extra) => Object.assign({ id, type: 'spell', ja: id, en, level: 1, source: 'base' }, extra || {});
const answer = (qid, correct, extra) => Object.assign({ qid, type: 'spell', answer: correct ? 'x' : 'y', correct, skipped: false }, extra || {});
function session(date, items, n) {
  return { schemaVersion: 1, id: `drill-${date.replace(/-/g, '')}-12000${n || 0}-test`, date, startedAt: `${date}T12:00:00+09:00`, finishedAt: `${date}T12:0${n || 0}:30+09:00`, count: items.length, items, device: { id: 'test', kind: 'iPad' }, createdAt: `${date}T12:00:00+09:00`, updatedAt: `${date}T12:00:00+09:00`, deleted: false };
}

test('採点：大文字・小文字、前後と重なった空白、文末の . ? ! は区別しない。別の答えも正解。空欄は×', () => {
  const library = q('a', 'library');
  ['library', ' Library ', 'LIBRARY.', 'library!'].forEach((a) => assert.ok(ctx.isDrillCorrect(library, a), a));
  ['librery', '', '   ', 'libraries'].forEach((a) => assert.ok(!ctx.isDrillCorrect(library, a), a));
  const color = q('b', 'color', { alt: ['colour'] });
  assert.ok(ctx.isDrillCorrect(color, 'colour'));
  assert.ok(ctx.isDrillCorrect(q('c', 'post office'), 'post   office'));
  assert.ok(ctx.isDrillCorrect(q('d', "don't"), 'don’t'));
});

test('出し直し：×は翌日。○が続くと3日後・1週間後・2週間後、4回続けて○で「覚えた」。×で最初に戻る', () => {
  const s1 = ctx.drillState([session('2026-12-01', [answer('a', false)])]);
  assert.deepStrictEqual(plain(s1.a), { box: 0, due: '2026-12-02', wrong: 1, seen: 1, last: '2026-12-01', mastered: false });
  const days = ['2026-12-02', '2026-12-05', '2026-12-12', '2026-12-26'];
  const list = [session('2026-12-01', [answer('a', false)])];
  const dues = [];
  days.forEach((d, i) => {
    list.push(session(d, [answer('a', true)], i + 1));
    dues.push(ctx.drillState(list).a.due);
  });
  assert.deepStrictEqual(dues, ['2026-12-05', '2026-12-12', '2026-12-26', null]);
  assert.ok(ctx.drillState(list).a.mastered);
  list.push(session('2026-12-27', [answer('a', false)], 9));
  const back = ctx.drillState(list).a;
  assert.ok(!back.mastered && back.box === 0 && back.due === '2026-12-28' && back.wrong === 2);
  // 「わからない」は×と同じ
  assert.strictEqual(ctx.drillState([session('2026-12-01', [answer('z', true, { skipped: true })])]).z.due, '2026-12-02');
});

test('出す問題：出す日になった問題を古い順に先に出し、残りを新しい問題で埋める（自分で足した問題 → 中1 → 中2）。覚えた問題は出さない', () => {
  const questions = ctx.drillQuestions(
    [
      { id: 'bank-base', items: [q('b1', 'one'), q('b2', 'two', { level: 2 }), q('b3', 'three'), q('b4', 'four'), q('bx', 'x', { deleted: true })] },
      { id: 'bank-user', items: [q('u1', 'you', { source: 'user', level: 2 })] },
    ],
    'spell'
  );
  assert.deepStrictEqual(plain(questions.map((x) => x.id)), ['u1', 'b1', 'b2', 'b3', 'b4'], '自分で足した問題が先。消した問題は出さない');
  const state = {
    b3: { due: '2026-12-03', mastered: false },
    b4: { due: '2026-12-01', mastered: false },
    b2: { due: null, mastered: true },
    b1: { due: '2026-12-09', mastered: false },
  };
  assert.deepStrictEqual(plain(ctx.pickDrillQuestions(questions, state, '2026-12-05', 10).map((x) => x.id)), ['b4', 'b3', 'u1']);
  assert.deepStrictEqual(plain(ctx.pickDrillQuestions(questions, state, '2026-12-05', 1).map((x) => x.id)), ['b4'], '出し直しが多いときは新しい問題を出さない');
  assert.strictEqual(ctx.dueDrillCount(questions, state, '2026-12-05'), 2);
});

test('設定：1回の問題数は既定10。5・10・15・20から選べ、それ以外は10', () => {
  assert.strictEqual(ctx.loadDrillSettings().count, 10);
  ctx.saveDrillSettings({ count: 15 });
  assert.strictEqual(ctx.loadDrillSettings().count, 15);
  ctx.saveDrillSettings({ count: 7 });
  assert.strictEqual(ctx.loadDrillSettings().count, 10);
});

test('同期：保存先の drill-bank/ の問題と drills/ の回答を取り込み、回答は drills/YYYY-MM/ に送る。records/ などは書き換えない', async () => {
  const server = newWorld();
  const a = await connected(server, 'Android');
  const b = await connected(server, 'iPad');
  const bank = { schemaVersion: 1, id: 'bank-base', items: [q('w-0001', 'library')], updatedAt: '2026-12-01T10:00:00+09:00' };
  server.putFile('drill-bank/bank-base.json', JSON.stringify(bank));
  await a.ctx.syncNow({ force: true });
  assert.strictEqual(a.ctx.findBank('bank-base').items[0].en, 'library', '問題を取り込む');

  const s = a.ctx.newDrillSession(new Date('2026-12-02T07:00:00+09:00'));
  s.items.push({ qid: 'w-0001', type: 'spell', answer: 'library', correct: true, skipped: false });
  s.count = 1;
  a.ctx.saveDrill(s);
  await a.ctx.syncNow({ force: true });
  const p = `drills/2026-12/${s.id}.json`;
  assert.ok(server.files.has(p), [...server.files.keys()].join(','));
  assert.strictEqual(a.ctx.getSyncSummary().pending, 0);
  assert.ok([...server.files.keys()].every((k) => !k.startsWith('records/')), '記録のファイルは作らない');

  await b.ctx.syncNow({ force: true });
  assert.strictEqual(b.ctx.loadActiveDrills().length, 1, '別の端末に回答が届く');
  assert.ok(b.ctx.drillState(b.ctx.loadActiveDrills())['w-0001'].box === 1);
});

test('同期：形が違う問題ファイル・回答は取り込まない。見るだけの端末は回答を送らない', async () => {
  const server = newWorld();
  server.putFile('drill-bank/bank-bad.json', JSON.stringify({ schemaVersion: 1, id: 'bank-bad', items: [{ id: 'x' }], updatedAt: 'x' }));
  server.putFile('drills/2026-12/drill-20261202-070000-zzzz.json', '{"broken":');
  const a = await connected(server, 'Android');
  await a.ctx.syncNow({ force: true });
  assert.strictEqual(a.ctx.loadBanks().length, 0);
  assert.strictEqual(a.ctx.loadDrills().length, 0);
  // 見るだけの端末は送らない
  const r = await connected(server, 'iPad', TOKEN_R, 'read');
  const s = r.ctx.newDrillSession(new Date('2026-12-02T07:00:00+09:00'));
  s.items.push({ qid: 'w-0001', type: 'spell', answer: 'x', correct: false, skipped: false });
  r.ctx.saveDrill(s);
  await r.ctx.syncNow({ force: true });
  assert.ok(![...server.files.keys()].some((k) => k.includes(s.id)));
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log('OK   ' + t.name);
    } catch (e) {
      failed++;
      console.log('NG   ' + t.name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n     ') : e));
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} 件 OK`);
  process.exit(failed ? 1 : 0);
})();
