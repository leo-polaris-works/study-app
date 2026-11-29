// 画面（app.js）の論理テスト：鍵のロック・閲覧モード・保存状態の表示。実行：node app/tests/ui.test.js
// ブラウザは使わず、最小限の偽 DOM（index.html の id・class から作る）と偽 GitHub で動かす。

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { FakeGitHub, sampleRecord, APP_DIR } = require('./harness');

const TOKEN_W = 'github_pat_' + 'W'.repeat(60);
const TOKEN_W2 = 'github_pat_' + 'X'.repeat(60);
const TOKEN_R = 'github_pat_' + 'R'.repeat(60);
const FAR = '2099-12-31';

// --- 最小限の偽 DOM ---
class El {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this._text = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.classSet = new Set();
    this.attrs = {};
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  get className() {
    return [...this.classSet].join(' ');
  }
  set className(v) {
    this.classSet = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get classList() {
    const self = this;
    return {
      add: (...c) => c.forEach((x) => self.classSet.add(x)),
      remove: (...c) => c.forEach((x) => self.classSet.delete(x)),
      toggle: (c, force) => {
        const on = force === undefined ? !self.classSet.has(c) : !!force;
        if (on) self.classSet.add(c);
        else self.classSet.delete(c);
        return on;
      },
      contains: (c) => self.classSet.has(c),
    };
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v);
  }
  set innerHTML(v) {
    this.children = [];
    this._text = '';
  }
  appendChild(n) {
    this.children.push(n);
    return n;
  }
  append(...nodes) {
    nodes.forEach((n) => {
      if (typeof n === 'string') {
        const t = new El('#text');
        t._text = n;
        this.children.push(t);
      } else this.children.push(n);
    });
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get childNodes() {
    return this.children;
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  async click() {
    if (this.disabled) return;
    await Promise.all((this.listeners.click || []).map((f) => f({ target: this })));
  }
  focus() {}
}

function makeUi(server, extra) {
  const store = (extra && extra.store) || new Map(); // 端末の保存データ（別の ui から引き継げる）
  const html = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8');
  const byId = {};
  const screens = [];
  const gotos = [];
  const tagRe = /<(\w+)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    const attrs = m[2];
    const id = (/\bid="([^"]+)"/.exec(attrs) || [])[1];
    const cls = (/\bclass="([^"]*)"/.exec(attrs) || [])[1] || '';
    const goto = (/\bdata-goto="([^"]+)"/.exec(attrs) || [])[1];
    if (!id && !goto) continue;
    const e = new El(m[1]);
    e.className = cls;
    e.id = id || '';
    e.hidden = /\bhidden\b/.test(attrs.replace(/class="[^"]*"/, ''));
    if (id) byId[id] = e;
    if (cls.split(/\s+/).includes('screen')) screens.push(e);
    if (goto) {
      e.dataset.goto = goto;
      gotos.push(e);
    }
  }
  const docListeners = {};
  const winListeners = {};
  const state = { confirmAnswer: true, confirms: [] };
  const context = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url, init) => {
      if (state.offline) throw new TypeError('Failed to fetch');
      return server.handle(url, init);
    },
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    URL,
    console,
    setTimeout,
    clearTimeout,
    navigator: { userAgent: 'Android', maxTouchPoints: 5 },
    location: { search: (extra && extra.search) || '', hostname: (extra && extra.hostname) || 'leo-polaris-works.github.io' },
    alert: () => {},
    confirm: (msg) => {
      state.confirms.push(msg);
      return state.confirmAnswer;
    },
    prompt: () => null,
    document: {
      getElementById: (id) => {
        if (!byId[id]) throw new Error('id がありません: ' + id);
        return byId[id];
      },
      querySelectorAll: (sel) => (sel === '.screen' ? screens : sel === '[data-goto]' ? gotos : []),
      createElement: (tag) => new El(tag),
      createElementNS: (ns, tag) => new El(tag),
      addEventListener: (t, fn) => (docListeners[t] = docListeners[t] || []).push(fn),
      visibilityState: 'visible',
    },
    window: {
      scrollTo: () => {},
      addEventListener: (t, fn) => (winListeners[t] = winListeners[t] || []).push(fn),
    },
  };
  context.window.document = context.document;
  const ctx = vm.createContext(context);
  ['config.js', 'master.js', 'data.js', 'plan.js', 'review.js', 'drill.js', 'github.js', 'sync.js', 'messages.js', 'images.js', 'app.js', 'plan-ui.js', 'review-ui.js', 'drill-ui.js', 'review-detail-ui.js'].forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(APP_DIR, f), 'utf8'), ctx, { filename: f });
  });
  ctx.run = (code) => vm.runInContext(code, ctx);
  ctx.run('syncSleep = () => Promise.resolve()');
  const ui = {
    ctx,
    state,
    store,
    $: (id) => byId[id],
    visibleScreens: () => screens.filter((s) => !s.hidden).map((s) => Object.keys(byId).find((k) => byId[k] === s)),
    fire: async (target, type) => {
      const list = (target === 'doc' ? docListeners : winListeners)[type] || [];
      await Promise.all(list.map((f) => f({})));
    },
    // 同期が終わるまで待つ
    settle: async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    },
  };
  return ui;
}

function newServer() {
  const server = new FakeGitHub();
  server.addToken(TOKEN_W, 'write');
  server.addToken(TOKEN_W2, 'write');
  server.addToken(TOKEN_R, 'read');
  return server;
}

// 鍵の画面に入力して「つないで確認する」を押す
async function enterToken(ui, { token, mode }) {
  ui.$('sync-token').value = token;
  if (mode) ui.$('sync-mode').children[mode === 'write' ? 0 : 1].click();
  await ui.$('btn-sync-connect').click();
  await ui.settle();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('鍵がないと、鍵の画面以外は開かない（ロック）', async () => {
  const ui = makeUi(newServer());
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-sync']);
  assert.strictEqual(ui.$('sync-title').textContent, '鍵を入れてください');
  assert.ok(!ui.$('sync-lock-message').hidden);
  assert.ok(ui.$('sync-lock-message').textContent.includes('鍵を入れてください'));
  assert.ok(ui.$('btn-sync-back').hidden, 'ロック中は TOP へ戻れない');
  assert.ok(ui.$('sync-manage').hidden);

  // どのボタンからも入力・一覧・設定は開かない
  await ui.$('menu-record').click();
  await ui.$('menu-records').click();
  await ui.$('menu-settings').click();
  ui.ctx.startInput();
  ui.ctx.goTo('screen-top');
  ui.ctx.showScreen('screen-records');
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-sync']);
});

test('鍵の入力ミスの表示（空欄・形式）と、失敗のあともロックのまま', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: '' });
  assert.ok(ui.$('sync-err-token').textContent.includes('入力されていません'));
  assert.ok(ui.$('sync-err-mode').hidden, '使い方は初期から「記録する」が選ばれている');
  assert.ok(ui.$('sync-mode').children[0].classList.contains('selected'));
  assert.ok(!ui.$('sync-err-token').hidden);

  await enterToken(ui, { token: 'ghp_' + 'A'.repeat(50), mode: 'write' });
  assert.ok(ui.$('sync-err-token').textContent.includes('この形の鍵は使えません'));
  assert.ok(ui.$('sync-err-mode').hidden, '直したところのエラーは消える');

  await enterToken(ui, { token: 'github_pat_' + 'Z'.repeat(60), mode: 'write' });
  assert.ok(ui.$('sync-err-connect').textContent.includes('鍵が使えませんでした'));
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-sync']);
  assert.strictEqual(ui.ctx.loadSyncConfig(), null);
});

test('正しい鍵で TOP が開き、記録が送られ、状態行が「保存済み」になる。鍵の入力欄は空に戻る', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-top']);
  assert.strictEqual(ui.$('sync-token').value, '');
  assert.ok(!ui.$('menu-record').hidden && ui.$('menu-settings').hidden, '管理機能は初期は出ない');
  assert.ok(ui.$('sync-line').textContent.includes('保存済み'));

  // 登録の直後に送られ、結果画面に送信状態が出る
  const date = ui.ctx.run('formatDate(new Date())');
  const r = sampleRecord({ id: date.replace(/-/g, '') + '-193045-a3f9', date });
  ui.ctx.saveRecord(r);
  ui.ctx.renderDone(r, false);
  ui.ctx.showScreen('screen-done');
  ui.ctx.kickSync();
  await ui.settle();
  assert.strictEqual(ui.$('done-sync').textContent, '送信しました ✓');
  assert.strictEqual(server.files.size, 1);
});

test('通信できないとき：TOP の状態行は「未送信」、登録結果は「端末に保存しました」。ロックはしない', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  ui.state.offline = true;
  const date = ui.ctx.run('formatDate(new Date())');
  const r = sampleRecord({ id: date.replace(/-/g, '') + '-193045-a3f9', date });
  ui.ctx.saveRecord(r);
  ui.ctx.renderDone(r, false);
  ui.ctx.showScreen('screen-done');
  ui.ctx.kickSync();
  await ui.settle();
  assert.ok(ui.$('done-sync').textContent.startsWith('端末に保存しました。'));
  ui.ctx.goTo('screen-top');
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-top']);
  assert.ok(ui.$('sync-line').textContent.includes('未送信 1件'));
  assert.ok(ui.$('sync-line').classList.contains('warn'));

  ui.state.offline = false;
  await ui.fire('win', 'online');
  await ui.settle();
  assert.ok(ui.$('sync-line').textContent.includes('保存済み'));
});

test('使っている途中で鍵が無効になったら、鍵の画面に切り替わる（記録は端末に残る）', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const date = ui.ctx.run('formatDate(new Date())');
  ui.ctx.saveRecord(sampleRecord({ id: date.replace(/-/g, '') + '-193045-a3f9', date }));
  server.revokeToken(TOKEN_W);
  ui.ctx.kickSync();
  await ui.settle();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-sync']);
  assert.ok(ui.$('sync-lock-message').textContent.includes('鍵が使えなくなりました'));
  assert.strictEqual(ui.ctx.pendingIds().length, 1);

  await enterToken(ui, { token: TOKEN_W2, mode: 'write' });
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-top']);
  assert.strictEqual(ui.ctx.pendingIds().length, 0);
  assert.strictEqual(server.files.size, 1);
});

test('管理機能は、機能利用設定の「利用する／利用しない」で出し入れできる。設定は端末に残り、最初の鍵の画面でも選べる', async () => {
  const ui = makeUi(newServer());
  // 最初の鍵の画面（ロック中）から選べる
  assert.ok(!ui.$('sync-admin').hidden && ui.$('sync-admin').children.length === 2);
  assert.ok(ui.$('sync-admin').children[1].classList.contains('selected'), '初期は「利用しない」');
  await ui.$('sync-admin').children[0].click();
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  assert.ok(!ui.$('menu-plan').hidden && !ui.$('menu-settings').hidden && !ui.$('admin-menu').hidden && !ui.$('admin-heading').hidden);
  assert.ok(!ui.$('menu-record').hidden && !ui.$('menu-records').hidden && !ui.$('menu-review').hidden);

  await ui.$('sync-line').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-sync']);
  assert.strictEqual(ui.$('sync-title').textContent, '機能利用設定');
  assert.ok(ui.$('sync-admin').children[0].classList.contains('selected'));
  await ui.$('sync-admin').children[1].click();
  assert.ok(ui.$('sync-admin').children[1].classList.contains('selected'));
  ui.ctx.goTo('screen-top');
  assert.ok(ui.$('menu-plan').hidden && ui.$('menu-settings').hidden && ui.$('admin-menu').hidden && ui.$('admin-heading').hidden);
  assert.strictEqual(JSON.stringify(ui.ctx.loadFeatures()), JSON.stringify({ admin: false }));
});

test('鍵は一度入れたら再入力不要。使い方は鍵なしですぐ変えられ、鍵を消すと鍵の欄が戻る', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  await ui.$('sync-line').click();
  assert.ok(ui.$('sync-token-section').hidden && ui.$('btn-sync-connect').hidden && !ui.$('sync-manage').hidden);
  await ui.$('sync-mode').children[1].click();
  assert.strictEqual(ui.ctx.loadSyncConfig().mode, 'read');
  assert.ok(ui.$('sync-mode').children[1].classList.contains('selected'));
  ui.ctx.goTo('screen-top');
  assert.ok(ui.$('menu-record').hidden, '見るだけに変わった');
  await ui.$('sync-line').click();
  await ui.$('sync-mode').children[0].click();
  assert.strictEqual(ui.ctx.loadSyncConfig().mode, 'write');
  assert.ok(ui.ctx.loadSyncConfig().token, '鍵は残っている');
  await ui.$('btn-sync-disconnect').click();
  assert.ok(!ui.$('sync-token-section').hidden && !ui.$('btn-sync-connect').hidden, '鍵を消すと鍵の欄が出る');
});

test('見るだけ：記録・設定のボタンが出ず、開けない。一覧は見え、修正・削除は出ない', async () => {
  const server = newServer();
  const date = new Date().toISOString().slice(0, 10);
  const owner = makeUi(server);
  await enterToken(owner, { token: TOKEN_W, mode: 'write' });
  const d = owner.ctx.run('formatDate(new Date())');
  owner.ctx.saveRecord(sampleRecord({ id: d.replace(/-/g, '') + '-193045-a3f9', date: d }));
  owner.ctx.kickSync();
  await owner.settle();
  assert.ok(date);

  const mother = makeUi(server);
  await enterToken(mother, { token: TOKEN_R, mode: 'read' });
  assert.deepStrictEqual(mother.visibleScreens(), ['screen-top']);
  assert.ok(mother.$('menu-record').hidden);
  assert.ok(!mother.$('menu-records').hidden && !mother.$('menu-review').hidden, '一覧と振り返りは見られる');
  assert.ok(mother.$('admin-menu').hidden, '管理機能は初期は出ない');
  await mother.$('sync-line').click();
  await mother.$('sync-admin').children[0].click();
  mother.ctx.goTo('screen-top');
  assert.ok(!mother.$('menu-plan').hidden && !mother.$('menu-settings').hidden, '見るだけでも、利用するにすれば出る');
  assert.ok(mother.$('sync-line').textContent.includes('最新の記録を取り込みました'));

  await mother.$('menu-record').click();
  mother.ctx.startInput();
  assert.deepStrictEqual(mother.visibleScreens(), ['screen-top']);

  await mother.$('menu-records').click();
  assert.strictEqual(mother.$('records-note').textContent, '直近14日の記録');
  assert.strictEqual(mother.$('records-list').children.length, 1);
  await mother.$('records-list').children[0].click();
  assert.deepStrictEqual(mother.visibleScreens(), ['screen-record-detail']);
  assert.ok(mother.$('btn-detail-edit').hidden && mother.$('btn-detail-delete').hidden);
  mother.ctx.startEdit(mother.ctx.recentRecords()[0].id);
  await mother.$('btn-detail-delete').click();
  assert.strictEqual(mother.ctx.recentRecords().length, 1, '削除もできない');
  assert.strictEqual(server.requests('PUT').length, 1, '見るだけの端末は書き込まない');
});

test('記録する端末：一覧の説明・修正・削除が出る。鍵を消すと鍵の画面になり、確認メッセージに送信待ち件数が出る', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const d = ui.ctx.run('formatDate(new Date())');
  ui.ctx.saveRecord(sampleRecord({ id: d.replace(/-/g, '') + '-193045-a3f9', date: d }));
  ui.ctx.kickSync();
  await ui.settle();
  await ui.$('menu-records').click();
  assert.ok(ui.$('records-note').textContent.includes('修正・削除できます'));
  await ui.$('records-list').children[0].click();
  assert.ok(!ui.$('btn-detail-edit').hidden && !ui.$('btn-detail-delete').hidden);

  ui.state.offline = true;
  ui.ctx.saveRecord(sampleRecord({ id: d.replace(/-/g, '') + '-200000-a3f9', date: d }));
  ui.ctx.goTo('screen-top');
  await ui.$('sync-line').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-sync']);
  assert.ok(!ui.$('sync-manage').hidden);
  await ui.$('btn-sync-disconnect').click();
  assert.ok(ui.state.confirms[0].includes('送信待ちの記録が1件'));
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-sync']);
  assert.strictEqual(ui.$('sync-title').textContent, '鍵を入れてください');
  assert.strictEqual(ui.ctx.loadRecords().length, 1, '送信済みの控えは消え、送信待ちだけ残る');

  const again = makeUi(newServer());
  again.state.confirmAnswer = false;
  await enterToken(again, { token: TOKEN_W, mode: 'write' });
  await again.$('sync-line').click();
  await again.$('btn-sync-disconnect').click();
  assert.deepStrictEqual(again.visibleScreens(), ['screen-sync']);
  assert.ok(again.ctx.loadSyncConfig(), 'キャンセルしたら消さない');
});

// 入力の全ページを操作して、登録→送信まで通す（既存の入力の流れを壊していないことの確認）
function findAll(root, pred, out) {
  out = out || [];
  if (pred(root)) out.push(root);
  root.children.forEach((c) => findAll(c, pred, out));
  return out;
}
const chipByText = (root, text) => findAll(root, (e) => e.classSet.has('chip') && e.textContent === text)[0];
const buttonByText = (root, text) => findAll(root, (e) => e.tagName === 'button' && e.textContent === text)[0];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('入力の全ページ（いつ→やったこと・教科→量→課題→確認）を通して登録され、送信される。学習内容・正答率は入力しない', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const body = ui.$('step-body');
  await ui.$('menu-record').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-input']);

  await chipByText(body, '50分').click();
  await buttonByText(body, '次へ').click();
  await chipByText(body, 'テスト対策').click();
  await chipByText(body, '英語').click();
  await wait(250);
  assert.deepStrictEqual(findAll(ui.$('stepper'), (e) => e.classSet.has('step-label')).map((e) => e.textContent), ['いつ', 'やったこと', '量', '課題', '確認']);
  const firstQty = findAll(body, (e) => e.classSet.has('chip') && /^\d+$/.test(e.textContent))[0];
  await firstQty.click();
  await buttonByText(body, '次へ').click();
  await chipByText(body, '特になし').click();
  await wait(250);
  await buttonByText(body, '登録する').click();
  await ui.settle();

  assert.deepStrictEqual(ui.visibleScreens(), ['screen-done']);
  assert.strictEqual(ui.$('done-title').textContent, '登録しました');
  assert.strictEqual(ui.$('done-sync').textContent, '送信しました ✓');
  const [p, file] = [...server.files.entries()][0];
  const rec = JSON.parse(file.text);
  assert.ok(/^records\/\d{4}-\d{2}\/\d{8}-\d{6}-[a-z0-9]{4}\.json$/.test(p), p);
  assert.strictEqual(rec.subject, '英語');
  assert.strictEqual(rec.activity.label, 'テスト対策');
  assert.strictEqual(rec.totalMinutes, 50);
  assert.deepStrictEqual(rec.fields, []);
  assert.strictEqual(rec.accuracy, null);
  assert.deepStrictEqual(rec.issues, []);
  assert.strictEqual(rec.deleted, false);
  assert.strictEqual(rec.device.kind, 'Android');
  assert.strictEqual(ui.ctx.pendingIds().length, 0);
});

test('実機テスト用のサンプルボタンは ?dev=1 のときだけ出る', () => {
  assert.ok(makeUi(newServer()).$('dev-tools').hidden);
  assert.ok(!makeUi(newServer(), { search: '?dev=1' }).$('dev-tools').hidden);
});

test('学習計画：作る→保存して計算→結果（目標・グラフ）が出て送信される。入力漏れ・割合の合計違いは保存しない。直す・削除もできる', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await ui.$('sync-admin').children[0].click();
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  await ui.$('menu-plan').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plans']);
  assert.ok(/まだ計画がありません/.test(ui.$('plans-list').textContent));

  await ui.$('btn-plan-new').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plan-edit']);
  const body = ui.$('plan-edit-body');
  assert.ok(/合計 100%/.test(body.textContent), '月ごとの割合の初期値は合計100%');
  await ui.$('btn-plan-save').click();
  assert.ok(!ui.$('plan-edit-error').hidden, '名前がないと保存しない');

  const inputs = findAll(body, (e) => e.classSet.has('plan-input'));
  inputs[0].value = '後期中間';
  inputs[0].listeners.change[0]();
  await findAll(body, (e) => e.textContent === '＋教材')[3].click(); // 理科
  await ui.$('btn-plan-save').click();
  assert.ok(/量が入っていない/.test(ui.$('plan-edit-error').textContent));
  const nums = () => findAll(ui.$('plan-edit-body'), (e) => e.classSet.has('setting-number'));
  nums()[0].value = '40';
  nums()[0].listeners.change[0]();
  const month = nums()[2]; // 量・周回の次が、月ごとの割合の最初の欄
  const before = month.value;
  month.value = String(Number(before) + 5);
  month.listeners.change[0]();
  await ui.$('btn-plan-save').click();
  assert.ok(/合計100%/.test(ui.$('plan-edit-error').textContent), '割合の合計が100%でないと保存しない');
  month.value = before;
  month.listeners.change[0]();
  await ui.$('btn-plan-save').click();
  await ui.settle();

  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plan-result']);
  assert.strictEqual(ui.$('plan-result-title').textContent, '後期中間');
  const result = ui.$('plan-result-body');
  ['テストまで', 'テストまでの流れ', '今週の目標', '今日・明日の目安', '教材ごとの進み具合', '週ごとの目安時間', '計画と実績', '理科 宿題'].forEach((t) => assert.ok(result.textContent.includes(t), t));
  assert.ok(findAll(result, (e) => e.tagName === 'svg').length >= 2, 'グラフが描かれる');
  const files = [...server.files.keys()].filter((k) => k.startsWith('plans/'));
  assert.strictEqual(files.length, 1);
  assert.strictEqual(JSON.parse(server.files.get(files[0]).text).items[0].amount, 40);

  // 周回のチェック：×の数を入れて「決定」すると保存され、次の周の量になる
  await buttonByText(ui.$('plan-result-body'), '1周目が終わった').click();
  const form = ui.$('plan-result-body');
  const xInput = findAll(form, (e) => e.classSet.has('setting-number'))[0];
  xInput.value = '7';
  await buttonByText(form, '決定').click();
  await ui.settle();
  const saved = ui.ctx.findPlan(ui.ctx.loadActivePlans()[0].id);
  assert.strictEqual(saved.items[0].lapMarks[0].nextAmount, 7);
  assert.ok(/2周目 7ページ/.test(ui.$('plan-result-body').textContent));
  assert.ok(buttonByText(ui.$('plan-result-body'), '2周目が終わった'));
  assert.strictEqual(JSON.parse(server.files.get(files[0]).text).items[0].lapMarks.length, 1, 'チェックも送信される');
  await buttonByText(ui.$('plan-result-body'), '取り消す').click();
  await ui.settle();
  assert.strictEqual(ui.ctx.findPlan(saved.id).items[0].lapMarks.length, 0);

  await ui.$('btn-plan-edit').click();
  assert.strictEqual(ui.$('plan-edit-title').textContent, '計画を直す');
  await ui.$('btn-plan-edit-back').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plan-result']);

  await ui.$('btn-plan-delete').click();
  await ui.settle();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plans']);
  assert.strictEqual(ui.ctx.loadActivePlans().length, 0);
  assert.strictEqual(JSON.parse(server.files.get(files[0]).text).deleted, true);
});

test('学習計画の結果：遅れ・目安の日に間に合わない周があっても表示でき、説明が出る', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await ui.$('sync-admin').children[0].click();
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const today = ui.ctx.formatDate(new Date());
  const p = JSON.parse(JSON.stringify(ui.ctx.newPlan()));
  p.name = '後ろ寄り';
  p.startDate = ui.ctx.shiftDate(today, -10);
  p.testDate = ui.ctx.shiftDate(today, 12);
  p.months = ui.ctx.defaultPlanMonths(p.startDate, p.testDate);
  p.items = [{ materialId: 'm-sc-work', subject: '理科', label: 'ワーク', unit: 'ページ', amount: 400, laps: 2, lapMarks: [] }];
  p.firstAccuracy = 0.95;
  ui.ctx.savePlan(p);
  const r = sampleRecord({ id: today.replace(/-/g, '') + '-190000-zzzz', date: ui.ctx.shiftDate(today, -1) });
  r.subject = '理科';
  r.materials = [{ id: 'm-sc-work', label: 'ワーク', amount: { value: 3, unit: 'ページ' } }];
  ui.ctx.saveRecord(r);
  await ui.$('menu-plan').click();
  await findAll(ui.$('plans-list'), (e) => e.classSet.has('record-item'))[0].click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plan-result']);
  const text = ui.$('plan-result-body').textContent;
  assert.ok(/遅れている教材/.test(text) && /今月の残りの日に分けました/.test(text), '遅れ');
  assert.ok(/間に合わない周があります/.test(text), '目安の日');
  assert.ok(/3 \/ /.test(text), '記録が進み具合に入る');
});

test('テスト用（localhost）：鍵なしで開き、記録・計画は端末内だけに保存され、GitHub に1回も通信しない。公開ページではロックのまま', async () => {
  assert.deepStrictEqual(makeUi(newServer()).visibleScreens(), ['screen-sync'], '公開ページでは鍵が必要');
  const server = newServer();
  const ui = makeUi(server, { hostname: 'localhost', search: '?dev=1' });
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-top']);
  assert.ok(/テスト用/.test(ui.$('sync-line').textContent));
  await ui.$('sync-line').click();
  assert.ok(ui.$('sync-token-section').hidden && ui.$('btn-sync-connect').hidden && ui.$('sync-manage').hidden, '鍵の欄は出ない');
  await ui.$('sync-admin').children[0].click();
  ui.ctx.goTo('screen-top');

  const body = ui.$('step-body');
  await ui.$('menu-record').click();
  await chipByText(body, '50分').click();
  await buttonByText(body, '次へ').click();
  await chipByText(body, 'テスト対策').click();
  await chipByText(body, '英語').click();
  await wait(250);
  await findAll(body, (e) => e.classSet.has('chip') && /^\d+$/.test(e.textContent))[0].click();
  await buttonByText(body, '次へ').click();
  await chipByText(body, '特になし').click();
  await wait(250);
  await buttonByText(body, '登録する').click();
  await ui.settle();
  assert.ok(/送信しません/.test(ui.$('done-sync').textContent));

  const p = JSON.parse(JSON.stringify(ui.ctx.newPlan()));
  p.name = 'テスト';
  p.items = [{ materialId: 'm-sc-work', subject: '理科', label: 'ワーク', unit: 'ページ', amount: 40, laps: 3 }];
  ui.ctx.savePlan(p);
  await ui.ctx.syncNow({ force: true });
  await ui.settle();
  assert.strictEqual(ui.ctx.loadActiveRecords().length, 1);
  assert.strictEqual(ui.ctx.loadActivePlans().length, 1);
  assert.strictEqual(server.log.length, 0, 'GitHub に通信しない');
  const r = await ui.ctx.connectWithToken({ token: TOKEN_W, mode: 'write' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(server.log.length, 0, '鍵を入れても通信しない');
});

// 入力を課題のページまで進める（いつ→やったこと・教科→量）
async function inputUntilIssue(ui) {
  const body = ui.$('step-body');
  await ui.$('menu-record').click();
  await chipByText(body, '50分').click();
  await buttonByText(body, '次へ').click();
  await chipByText(body, 'テスト対策').click();
  await chipByText(body, '理科').click();
  await wait(250);
  await findAll(body, (e) => e.classSet.has('chip') && /^\d+$/.test(e.textContent))[0].click();
  await buttonByText(body, '次へ').click();
  return body;
}

test('わからなかったところ：「わからなかった」の課題を選んだときだけ入力欄が出て、書いた内容が記録・確認・ノートに出る。「わかった」と取り消しが送られ、直しても消えない', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const body = await inputUntilIssue(ui);
  const box = () => findAll(body, (e) => e.classSet.has('unclear-box'))[0];
  assert.ok(box().hidden, '最初は出ない');
  await chipByText(body, '眠い・疲れた').click();
  assert.ok(box().hidden, '「わからなかった」以外では出ない');
  await chipByText(body, 'そもそも分からない').click();
  assert.ok(!box().hidden, '「わからなかった」を選ぶと出る');
  const input = findAll(body, (e) => e.classSet.has('unclear-input'))[0];
  input.value = '  ワーク p.32 問3、化学反応式の係数  ';
  input.listeners.input[0]();
  await buttonByText(body, '次へ').click();
  assert.ok(/わからなかったところ.*ワーク p\.32 問3、化学反応式の係数/.test(body.textContent), '確認に出る');
  await buttonByText(body, '登録する').click();
  await ui.settle();

  const [p, file] = [...server.files.entries()][0];
  const rec = JSON.parse(file.text);
  assert.deepStrictEqual(rec.unclear, { text: 'ワーク p.32 問3、化学反応式の係数', resolvedAt: null });

  ui.ctx.goTo('screen-top');
  await ui.$('menu-review').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-review']);
  assert.ok(!ui.$('review-panel-summary').hidden && ui.$('review-panel-note').hidden, '最初は今週');
  await chipByText(ui.$('review-tabs'), 'ノート').click();
  const list = ui.$('review-list');
  assert.ok(/理科（1）/.test(list.textContent) && /化学反応式の係数/.test(list.textContent));
  assert.ok(/そもそも分からない/.test(list.textContent) && !/正答率/.test(list.textContent));
  assert.strictEqual(ui.$('review-note-count').textContent, 'まだ 1件　わかった 0件');

  await buttonByText(list, 'わかった').click();
  await ui.settle();
  const today = ui.ctx.formatDate(new Date());
  assert.strictEqual(JSON.parse(server.files.get(p).text).unclear.resolvedAt, today, '「わかった」が送られる');
  assert.ok(/まだの項目はありません/.test(ui.$('review-list').textContent), '「まだ」には出ない');
  await chipByText(ui.$('review-filter'), 'すべて').click();
  assert.ok(/わかった /.test(ui.$('review-list').textContent));

  // 直しても、書いた内容と「わかった」は消えない
  ui.ctx.startEdit(rec.id);
  await buttonByText(ui.$('step-body'), '更新する').click();
  await ui.settle();
  assert.deepStrictEqual(JSON.parse(server.files.get(p).text).unclear, { text: 'ワーク p.32 問3、化学反応式の係数', resolvedAt: today });

  ui.ctx.goTo('screen-top');
  await ui.$('menu-review').click();
  await chipByText(ui.$('review-tabs'), 'ノート').click();
  await buttonByText(ui.$('review-list'), '取り消す').click();
  await ui.settle();
  assert.strictEqual(JSON.parse(server.files.get(p).text).unclear.resolvedAt, null);
});

test('わからなかったところ：書かなければ unclear は付かない。前からある記録を直しても形は変わらない（互換）', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const body = await inputUntilIssue(ui);
  await chipByText(body, '前の内容があやしい').click();
  await buttonByText(body, '次へ').click();
  await buttonByText(body, '登録する').click();
  await ui.settle();
  const first = JSON.parse([...server.files.values()][0].text);
  assert.ok(!('unclear' in first), '空欄なら付かない');

  const today = ui.ctx.formatDate(new Date());
  const old = sampleRecord({ id: today.replace(/-/g, '') + '-070000-oldx', date: today, issues: [{ id: 'i-nounder', label: 'そもそも分からない' }] });
  ui.ctx.saveRecord(old);
  await ui.settle();
  ui.ctx.startEdit(old.id);
  await buttonByText(ui.$('step-body'), '更新する').click();
  await ui.settle();
  const after = JSON.parse(server.files.get(`records/${today.slice(0, 7)}/${old.id}.json`).text);
  assert.deepStrictEqual(Object.keys(after), Object.keys(old), '項目は増えない');
  assert.ok(!('unclear' in after));
});

test('振り返り：最初は今週。上に「勉強した時間」（時間帯×曜日の表）、その下に観点（教科／量／課題／ドリル）。週を戻れ、今週より先には進めない。赤の警告や「未達」は出ない', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  ui.ctx.seedSampleData();
  await ui.$('menu-review').click();
  const body = ui.$('review-summary-body');
  const count = (cls) => findAll(body, (e) => e.classSet.has(cls)).length;
  const headText = () => findAll(body, (e) => e.classSet.has('review-head'))[0].textContent;
  // 勉強した時間：見出しの横に日数と合計時間。時間帯×曜日の表（7日ぶんの合計つき）
  assert.ok(/^勉強した時間\d日・/.test(headText()), headText());
  assert.ok(/数50/.test(body.textContent), body.textContent);
  assert.strictEqual(count('band-grid'), 1);
  assert.strictEqual(count('band-total'), 8, '「合計」の見出しと7日ぶん');
  assert.ok(!/ヒント|計画の進み|がんばること/.test(body.textContent), 'ヒント・計画の進み・がんばることは出さない');

  // 観点は月・テストまでと同じ。最初は教科
  assert.deepStrictEqual(
    findAll(body, (e) => e.classSet.has('seg')).map((e) => e.textContent),
    ['教科', '量', '課題', 'ドリル']
  );
  assert.strictEqual(count('subj-row'), 5);
  const subjectText = body.textContent;
  assert.ok(/やったことの内訳/.test(subjectText), subjectText);


  await chipByText(body, '量').click();
  const amountText = body.textContent;
  assert.ok(/計画：サンプルのテスト/.test(amountText) && /この週の予定に対してやった量/.test(amountText), amountText);

  await chipByText(body, '課題').click();
  const issueText = body.textContent;
  assert.ok(/そもそも分からない理科\d回/.test(issueText) && /課題なしの記録 \d回/.test(issueText), issueText);
  assert.ok(!/未達|サボ|足りない|正答率/.test(subjectText + amountText + issueText));

  assert.ok(ui.$('review-week-label').textContent.startsWith('今週'));
  assert.ok(ui.$('btn-review-next').disabled);
  await ui.$('btn-review-prev').click();
  assert.ok(!ui.$('review-week-label').textContent.startsWith('今週'));
  assert.ok(!ui.$('btn-review-next').disabled);
  assert.strictEqual(count('band-grid'), 1);
});

test('振り返り：見るだけの端末でも開け、ノートの「わかった」は出ない', async () => {
  const server = newServer();
  const owner = makeUi(server);
  await enterToken(owner, { token: TOKEN_W, mode: 'write' });
  const d = owner.ctx.run('formatDate(new Date())');
  const r = sampleRecord({ id: d.replace(/-/g, '') + '-193045-a3f9', date: d });
  r.unclear = { text: '連立方程式の文章題', resolvedAt: null };
  owner.ctx.saveRecord(r);
  owner.ctx.kickSync();
  await owner.settle();

  const mother = makeUi(server);
  await enterToken(mother, { token: TOKEN_R, mode: 'read' });
  await mother.$('menu-review').click();
  assert.deepStrictEqual(mother.visibleScreens(), ['screen-review']);
  await chipByText(mother.$('review-tabs'), 'ノート').click();
  assert.ok(/連立方程式の文章題/.test(mother.$('review-list').textContent));
  assert.strictEqual(findAll(mother.$('review-list'), (e) => e.tagName === 'button').length, 0);
});

test('今週がんばること：TOP にも振り返りにも出さない。前に決めたデータは端末に残り、同期でも書き換えない', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  ui.ctx.saveWeekChange(ui.ctx.run('startOfWeekStr()'), { id: 'c-word-5', label: '単語1日5語' });
  ui.ctx.kickSync();
  await ui.settle();
  const files = [...server.files.keys()].filter((k) => k.startsWith('reviews/'));
  assert.strictEqual(files.length, 1, '前の版と同じく送られる（データの形は変えない）');
  ui.ctx.goTo('screen-top');
  assert.ok(!/がんばること/.test(ui.$('screen-top').textContent));
  await ui.$('menu-review').click();
  await ui.settle();
  assert.ok(!/がんばること/.test(ui.$('screen-review').textContent));
});

function oldRecord(ui, daysAgo, tail, extra) {
  const date = ui.ctx.run(`shiftDate(formatDate(new Date()), -${daysAgo})`);
  return Object.assign(sampleRecord({ id: date.replace(/-/g, '') + '-193045-' + tail, date }), extra);
}

function putRecord(server, r) {
  server.putFile(`records/${r.date.slice(0, 7)}/${r.id}.json`, JSON.stringify(r, null, 2) + '\n');
}

test('振り返り：開くと同期し、取り込み範囲より前の週に移ると、その月の記録を保存先から取る。通信できないときは「この端末にある記録で表示しています」', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const NOTE = 'この端末にある記録で表示しています';
  const recent = oldRecord(ui, 0, 'n0aa');
  const old = oldRecord(ui, 100, 'n1aa');
  const older = oldRecord(ui, 140, 'n2aa');
  [recent, old, older].forEach((r) => putRecord(server, r));

  await ui.$('menu-review').click();
  await ui.settle();
  assert.ok(ui.ctx.findRecord(recent.id), '開いたときに同期する');
  assert.ok(!ui.ctx.findRecord(old.id));
  assert.ok(!ui.$('btn-review-prev').disabled, '保存先にある月までさかのぼれる');
  const body = ui.$('review-summary-body');
  assert.ok(!body.textContent.includes(NOTE));

  ui.ctx.run(`reviewWeek = startOfWeekStr(parseDate('${old.date}')); renderReview()`);
  await ui.settle();
  assert.ok(ui.ctx.findRecord(old.id), '表示する週の月を取る');
  assert.ok(/勉強した時間1日・50分/.test(body.textContent), body.textContent);
  assert.ok(!body.textContent.includes(NOTE));

  ui.state.offline = true;
  ui.ctx.run(`reviewWeek = startOfWeekStr(parseDate('${older.date}')); renderReview()`);
  await ui.settle();
  assert.ok(body.textContent.includes(NOTE));
  assert.ok(!ui.ctx.findRecord(older.id));
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-review'], '通信できないだけではロックしない');

  ui.state.offline = false;
  await ui.$('btn-review-next').click();
  await ui.settle();
  await ui.$('btn-review-prev').click();
  await ui.settle();
  assert.ok(ui.ctx.findRecord(older.id));
  assert.ok(!body.textContent.includes(NOTE));
  assert.strictEqual(server.requests('PUT').length, 0);
});

test('学習計画の結果：計画の開始日が取り込み範囲より前でも、開いたときに開始日からの記録を保存先から取る', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const work = { subject: '理科', materials: [{ id: 'm-sc-work', label: 'ワーク', amount: { value: 7, unit: 'ページ' } }] };
  const old = oldRecord(ui, 90, 'q1aa', work);
  putRecord(server, old);
  const plan = ui.ctx.newPlan();
  plan.name = '長い計画';
  plan.startDate = ui.ctx.run('shiftDate(formatDate(new Date()), -100)');
  plan.testDate = ui.ctx.run('shiftDate(formatDate(new Date()), 20)');
  plan.months = ui.ctx.defaultPlanMonths(plan.startDate, plan.testDate);
  plan.items = [{ materialId: 'm-sc-work', subject: '理科', label: 'ワーク', unit: 'ページ', amount: 60, laps: 3, lapMarks: [] }];
  ui.ctx.putPlan(plan);
  await ui.settle();
  assert.ok(!ui.ctx.findRecord(old.id));

  ui.ctx.openPlanResult(plan.id);
  await ui.settle();
  assert.ok(ui.ctx.findRecord(old.id));
  const done = ui.ctx.run(`computePlan(findPlan('${plan.id}'), loadActiveRecords(), formatDate(new Date())).items[0].doneBefore`);
  assert.strictEqual(done, 7);
  assert.ok(!ui.$('plan-result-body').textContent.includes('この端末にある記録で表示しています'));

  ui.state.offline = true;
  ui.ctx.run('rangePulledAt = {}');
  ui.ctx.openPlanResult(plan.id);
  await ui.settle();
  assert.ok(ui.$('plan-result-body').textContent.includes('この端末にある記録で表示しています'));
});

test('振り返り：タブは「今週／月／テストまで／ノート」。月・テストまでも観点（教科／量／課題／ドリル）を切り替える。「テストまで」は計画があるときだけ。赤の警告や「未達」は出ない', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const body = ui.$('review-detail-body');
  const chips = (root) => findAll(root, (e) => e.classSet.has('seg')).map((e) => e.textContent);
  const count = (cls) => findAll(body, (e) => e.classSet.has(cls)).length;
  const label = () => ui.$('detail-range-label').textContent;

  // 記録も計画もないとき
  await ui.$('menu-review').click();
  assert.deepStrictEqual(chips(ui.$('review-tabs')), ['今週', '月', 'ノート'], '計画がなければ「テストまで」は出さない');
  await chipByText(ui.$('review-tabs'), '月').click();
  assert.ok(ui.$('review-panel-summary').hidden && !ui.$('review-panel-detail').hidden && ui.$('review-panel-note').hidden);
  assert.strictEqual(ui.$('detail-period'), undefined, '期間の切り替えは出さない');
  assert.ok(label().startsWith('今月 '), label());
  assert.ok(/この期間の記録はまだありません/.test(body.textContent));
  assert.ok(ui.$('btn-detail-prev').disabled && ui.$('btn-detail-next').disabled);
  await chipByText(body, '量').click();
  assert.ok(/この期間の量の記録はまだありません/.test(body.textContent) && !/計画：/.test(body.textContent), '計画の欄は出さない');
  await chipByText(body, '教科').click();

  // サンプル（2週間分の記録と計画）。月 × 教科
  ui.ctx.seedSampleData();
  await ui.$('menu-review').click();
  assert.deepStrictEqual(chips(ui.$('review-tabs')), ['今週', '月', 'テストまで', 'ノート']);
  await chipByText(ui.$('review-tabs'), '月').click();
  assert.ok(label().startsWith('今月 '), label());
  assert.ok(count('trend-col') >= 4 && count('trend-col') <= 6, '月は週ごとの棒');
  assert.strictEqual(count('trend-legend-item'), 5);
  assert.deepStrictEqual(chips(body), ['教科', '量', '課題', 'ドリル']);
  assert.strictEqual(count('subj-row'), 5);
  const subjectText = body.textContent;
  assert.ok(/^勉強した時間\d+日・/.test(subjectText) && /やったことの内訳/.test(subjectText) && /\d+回/.test(subjectText) && !/正答率/.test(subjectText), subjectText);


  await chipByText(body, '量').click();
  const amountText = body.textContent;
  assert.ok(/計画：サンプルのテスト　テストまで あと28日/.test(amountText), amountText);
  assert.ok(/ワーク\d+ \/ \d+ページ/.test(amountText) && /(あと\d+ページ|✓ 届いた)/.test(amountText), '計画にある教材は予定と並べる');
  assert.ok(/宿題\d+ページ/.test(amountText), '計画にない教材は、やった量だけ');
  assert.ok(/月末までの予定/.test(amountText), amountText);
  assert.strictEqual(findAll(body, (e) => e.textContent === '学習計画を開く').length, 0, '管理機能を使わない端末には出ない');

  // ‹ ›：いちばん古い記録の月まで戻れ、今月より先には進めない（サンプルは2週間分なので、今日によっては前の月がない）
  assert.ok(ui.$('btn-detail-next').disabled);
  const hasPrevMonth = ui.ctx.run("firstReviewDate() < todayStr().slice(0, 7) + '-01'");
  assert.strictEqual(!ui.$('btn-detail-prev').disabled, hasPrevMonth);
  if (hasPrevMonth) {
    await ui.$('btn-detail-prev').click();
    assert.ok(!label().startsWith('今月') && !ui.$('btn-detail-next').disabled);
    await ui.$('btn-detail-next').click();
    assert.ok(label().startsWith('今月 '));
  }

  // テストまで：計画の開始日〜テスト日。量は周ごと
  await chipByText(ui.$('review-tabs'), 'テストまで').click();
  assert.ok(!ui.$('review-panel-detail').hidden);
  assert.ok(label().startsWith('サンプルのテスト '), label());
  assert.ok(ui.$('btn-detail-prev').disabled && ui.$('btn-detail-next').disabled, '計画が1つなら移れない');
  assert.strictEqual(count('lap-track'), 4);
  const testText = body.textContent;
  assert.ok(/1周目 \d+\/\d+/.test(testText) && /計画の開始日からやった量/.test(testText), testText);

  // 月に戻ると、また月の表示
  await chipByText(ui.$('review-tabs'), '月').click();
  assert.ok(label().startsWith('今月 '), label());

  // 計画を消すと、「テストまで」のタブは出ず、今週に戻る
  await chipByText(ui.$('review-tabs'), 'テストまで').click();
  ui.ctx.clearSampleData();
  ui.ctx.renderReview();
  assert.deepStrictEqual(chips(ui.$('review-tabs')), ['今週', '月', 'ノート']);
  assert.ok(!ui.$('review-panel-summary').hidden);

  assert.ok(!/未達|サボ|足りない/.test(subjectText + amountText + testText));
});

test('振り返り：月でも、取り込み範囲より前の月に移ると、その月の記録を保存先から取る', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const old = oldRecord(ui, 100, 'd1aa');
  putRecord(server, old);
  await ui.$('menu-review').click();
  await ui.settle();
  await chipByText(ui.$('review-tabs'), '月').click();
  await ui.settle();
  assert.ok(!ui.ctx.findRecord(old.id));
  assert.ok(!ui.$('btn-detail-prev').disabled, '保存先にある月までさかのぼれる');
  ui.ctx.run(`detailAnchor = '${old.date}'; renderReview()`);
  await ui.settle();
  assert.ok(ui.ctx.findRecord(old.id));
  assert.ok(/勉強した時間1日・50分/.test(ui.$('review-detail-body').textContent), ui.$('review-detail-body').textContent);
  assert.strictEqual(server.requests('PUT').length, 0);
});

test('入力の選択肢：やったことに「塾」があり、使われなかった課題5つは出ない。「続けて入力」は前の記録の日付と時間帯を引き継ぐ', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const body = ui.$('step-body');
  await ui.$('menu-record').click();
  // 日付を前の日・時間帯を朝にして、塾で登録する
  const yesterday = ui.ctx.run('shiftDate(formatDate(new Date()), -1)');
  ui.ctx.run(`form.date = '${yesterday}'; form.timeBandId = 'tb-morning'; renderStep()`);
  await chipByText(body, '60分').click();
  await buttonByText(body, '次へ').click();
  assert.ok(chipByText(body, '塾'), '「塾」がある');
  await chipByText(body, '塾').click();
  await chipByText(body, '数学').click();
  await wait(250);
  await findAll(body, (e) => e.classSet.has('chip') && /^\d+$/.test(e.textContent))[0].click();
  await buttonByText(body, '次へ').click();
  ['スマホが気になる', '時間が足りない', '見れば分かる', 'また間違えた', '文章題・記述'].forEach((t) => assert.ok(!chipByText(body, t), t + ' は出ない'));
  assert.ok(chipByText(body, '眠い・疲れた') && chipByText(body, '覚えきれない'));
  await chipByText(body, '特になし').click();
  await wait(250);
  await buttonByText(body, '登録する').click();
  await ui.settle();
  const first = ui.ctx.loadActiveRecords()[0];
  assert.strictEqual(first.activity.label, '塾');

  await ui.$('btn-done-again').click();
  assert.strictEqual(ui.ctx.run('form.date'), yesterday, '日付を引き継ぐ');
  assert.strictEqual(ui.ctx.run('form.timeBandId'), 'tb-morning', '時間帯を引き継ぐ');
  ui.ctx.goTo('screen-top');
  await ui.$('menu-record').click();
  assert.strictEqual(ui.ctx.run('form.date'), ui.ctx.run('formatDate(new Date())'), 'TOP から始めたら今日');
});

test('選択肢の更新：端末に保存した選択肢にも1回だけ反映する（「塾」を足し、外した課題を使わないに）。自分で足した項目は残る', async () => {
  const first = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1' });
  const issues = first.ctx.getMaster('issue').map((i) => Object.assign(i, { active: true }));
  issues.push({ id: 'issue-uabc', label: '自分で足した課題', group: 'わからなかった', active: true });
  const acts = first.ctx.getMaster('activity').filter((a) => a.id !== 'a-juku');
  first.store.set('study_master_v1', JSON.stringify({ issue: issues, activity: acts }));
  first.store.delete('study_master_rev');
  const again = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1', store: first.store });
  const active = again.ctx.getActiveMaster('issue').map((i) => i.id);
  ['i-word', 'i-seeans', 'i-again', 'i-phone', 'i-time'].forEach((id) => assert.ok(!active.includes(id), id));
  assert.ok(active.includes('issue-uabc') && active.includes('i-sleepy'));
  assert.strictEqual(again.ctx.getMaster('activity')[1].id, 'a-juku');
  // 2回目は何もしない（使わないにした課題を、あとで戻しても変わらない）
  const store = JSON.parse(first.store.get('study_master_v1'));
  store.issue.find((i) => i.id === 'i-time').active = true;
  first.store.set('study_master_v1', JSON.stringify(store));
  const third = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1', store: first.store });
  assert.ok(third.ctx.getActiveMaster('issue').some((i) => i.id === 'i-time'));
});

test('前の版の記録を直しても、学習内容・正答率は残る（合計時間を変えたら学習内容は外す）', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const today = ui.ctx.formatDate(new Date());
  const old = sampleRecord({ id: today.replace(/-/g, '') + '-070000-oldx', date: today });
  ui.ctx.saveRecord(old);
  ui.ctx.startEdit(old.id);
  assert.ok(/学習内容/.test(ui.$('step-body').textContent) && /正答率/.test(ui.$('step-body').textContent), '確認に前の内容が出る');
  await buttonByText(ui.$('step-body'), '更新する').click();
  await ui.settle();
  const kept = ui.ctx.findRecord(old.id);
  const j = (x) => JSON.stringify(x);
  assert.strictEqual(j(kept.fields), j(old.fields));
  assert.strictEqual(j(kept.accuracy), j(old.accuracy));
  ui.ctx.startEdit(old.id);
  ui.ctx.run("form.durationId = getMaster('duration').find((d) => d.minutes === 30).id; renderStep()");
  await buttonByText(ui.$('step-body'), '更新する').click();
  await ui.settle();
  assert.strictEqual(j(ui.ctx.findRecord(old.id).fields), '[]');
  assert.strictEqual(j(ui.ctx.findRecord(old.id).accuracy), j(old.accuracy));
});

test('英語ドリル：問題があるときだけ TOP にボタン。1問1ページで答え、○×と答えを出し、10問で結果。回答は保存され、×は翌日の出し直しになる', async () => {
  const ui = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1' });
  assert.ok(ui.$('menu-drill').hidden, '問題がなければ出さない');
  ui.ctx.seedSampleData();
  ui.ctx.renderTop();
  const btn = ui.$('menu-drill');
  assert.strictEqual(btn.textContent, '英語ドリル', '出し直しがなければ、ボタンの名前だけ');
  await btn.click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-drill']);
  const body = ui.$('drill-body');
  assert.strictEqual(ui.$('drill-progress').textContent, '1 / 10');
  const input = () => findAll(body, (e) => e.tagName === 'input')[0];
  assert.strictEqual(input().attrs.autocorrect, 'off');
  assert.strictEqual(input().attrs.spellcheck, 'false');
  assert.strictEqual(input().attrs.autocapitalize, 'off');

  // 1問目：正しく答える（大文字・空白は気にしない）
  const qs = ui.ctx.run('drill.questions.map((q) => q.en)');
  input().value = ' ' + qs[0].toUpperCase() + ' ';
  await buttonByText(body, '答える').click();
  assert.ok(/○ 正解/.test(body.textContent), body.textContent);
  await buttonByText(body, '次へ').click();
  // 2問目：間違える
  input().value = 'zzz';
  await buttonByText(body, '答える').click();
  assert.ok(/× 答え/.test(body.textContent) && /あなたの答え：zzz/.test(body.textContent), body.textContent);
  await buttonByText(body, '次へ').click();
  // 3問目：わからない
  await buttonByText(body, 'わからない').click();
  assert.ok(/× 答え/.test(body.textContent));
  for (let i = 3; i < 10; i++) {
    await buttonByText(body, '次へ').click();
    input().value = qs[i];
    await buttonByText(body, '答える').click();
  }
  await buttonByText(body, '結果を見る').click();
  assert.ok(/^10問中 8問 ○/.test(body.textContent), body.textContent);
  assert.ok(/あした、もう一度出る問題/.test(body.textContent));
  const saved = ui.ctx.loadActiveDrills();
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].items.length, 10);
  assert.strictEqual(saved[0].items[2].skipped, true);
  assert.strictEqual(ui.ctx.loadActiveRecords().filter((r) => r.subject === '英語' && !ui.ctx.isSampleId(r.id)).length, 0, '勉強記録には入れない');
  const tomorrow = ui.ctx.run('shiftDate(formatDate(new Date()), 1)');
  const state = ui.ctx.run('drillState(loadActiveDrills())');
  const ids = ui.ctx.run('drill.questions.map((q) => q.id)');
  assert.strictEqual(state[ids[1]].due, tomorrow);
  assert.strictEqual(state[ids[0]].due, ui.ctx.run('shiftDate(formatDate(new Date()), 3)'));
  await buttonByText(body, 'TOPへ').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-top']);
});

test('英語ドリル：途中でやめても、そこまでの答えは保存する。見るだけの端末には出ない', async () => {
  const ui = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1' });
  ui.ctx.seedSampleData();
  ui.ctx.renderTop();
  await ui.$('menu-drill').click();
  const body = ui.$('drill-body');
  findAll(body, (e) => e.tagName === 'input')[0].value = 'abc';
  await buttonByText(body, '答える').click();
  await ui.$('btn-drill-quit').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-top']);
  assert.strictEqual(ui.ctx.loadActiveDrills()[0].items.length, 1);

  const mother = makeUi(newServer());
  await enterToken(mother, { token: TOKEN_R, mode: 'read' });
  mother.ctx.seedSampleData();
  mother.ctx.renderTop();
  assert.ok(mother.$('menu-drill').hidden);
});

test('英語ドリルの集計：TOP の今週カードに「英ド」の行（曜日のマス・問題数・時間・あき）。ドリルをした日は英語の「○日あき」にならない。振り返りの観点に「ドリル」のタブ（グラフ・正答率・間違えた問題のダイアログ）。サンプルデータを消すと、見本の問題で答えたドリルも消える', async () => {
  const ui = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1' });
  // 英語以外の記録を3件（「○日あき」を見る条件）
  ['国語', '数学', '理科'].forEach((subject, i) => {
    const d = ui.ctx.run('formatDate(new Date())');
    const r = sampleRecord({ id: d.replace(/-/g, '') + `-18000${i}-test`, date: d, subject });
    ui.ctx.saveRecord(r);
  });
  ui.ctx.run('seedSampleBank()');
  ui.ctx.renderTop();
  const drillRow = () => findAll(ui.$('week-subjects'), (e) => (e.className || '').includes('drill-week-row'))[0];
  assert.ok(/英ド0問しばらくあき/.test(drillRow().textContent), drillRow().textContent);
  assert.ok(/英語0分しばらくあき/.test(ui.$('week-subjects').textContent), ui.$('week-subjects').textContent);

  await ui.$('menu-drill').click();
  const body = ui.$('drill-body');
  const qs = ui.ctx.run('drill.questions.map((q) => q.en)');
  for (let i = 0; i < 10; i++) {
    if (i) await buttonByText(body, '次へ').click();
    findAll(body, (e) => e.tagName === 'input')[0].value = i < 7 ? qs[i] : 'x';
    await buttonByText(body, '答える').click();
  }
  await buttonByText(body, '結果を見る').click();
  await buttonByText(body, 'TOPへ').click();
  assert.ok(/^英ド10問・/.test(drillRow().textContent) && !/あき/.test(drillRow().textContent), drillRow().textContent);
  assert.strictEqual(findAll(drillRow(), (e) => (e.className || '').includes('is-done')).length, 1, '今日のマスを塗る');
  assert.ok(!/英語0分しばらくあき/.test(ui.$('week-subjects').textContent) && /英語0分/.test(ui.$('week-subjects').textContent), 'ドリルをした日は英語をした日として数える（時間には足さない）');

  await ui.$('menu-review').click();
  assert.ok(!/正答率 70%/.test(ui.$('review-summary-body').textContent), '「ドリル」のタブを選ぶまでは出さない');
  await chipByText(ui.$('review-summary-body'), 'ドリル').click();
  const week = ui.$('review-summary-body').textContent;
  assert.ok(/英語ドリル　1日・10問・.*正答率 70%/.test(week) && /つづり70%（7\/10）/.test(week) && /7\/10/.test(week) && !/覚えた単語/.test(week), week);
  await buttonByText(ui.$('review-summary-body'), '間違えた問題 3問を見る').click();
  assert.ok(!ui.$('drill-miss-dialog').hidden);
  assert.strictEqual((ui.$('drill-miss-body').textContent.match(/×1/g) || []).length, 3, '単語ごとに間違えた回数');
  await ui.$('btn-drill-miss-close').click();
  assert.ok(ui.$('drill-miss-dialog').hidden);
  await chipByText(ui.$('review-tabs'), '月').click();
  assert.ok(/英語ドリル　1日・10問/.test(ui.$('review-detail-body').textContent), '月でも「ドリル」のタブのまま');

  ui.ctx.clearSampleData();
  assert.strictEqual(ui.ctx.run('loadDrills().length'), 0);
  assert.strictEqual(ui.ctx.run('pendingDrillIds().length'), 0);
});



// 読み上げの代わり（話した英語を残す）
function fakeSpeech(ui) {
  ui.ctx.spoken = [];
  ui.ctx.run("speechSynthesis = { speak: (u) => { spoken.push(u.text + '@' + u.rate); lastVoice = u.voice ? u.voice.name : null; }, cancel: () => {}, getVoices: () => ['Albert', 'Samantha', 'Daniel'].map((n, i) => ({ name: n, lang: i === 2 ? 'en-GB' : 'en-US', voiceURI: n })) }; SpeechSynthesisUtterance = function (t) { this.text = t; }; lastVoice = null;");
  return ui.ctx.spoken;
}

test('英語ドリル（リスニング）：両方のときは、つづりとリスニングを交互に出す。問題を出すと1回読み上げ、聞き直せる。答えると英語と日本語を出す', async () => {
  const ui = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1' });
  const spoken = fakeSpeech(ui);
  ui.ctx.seedSampleData();
  ui.ctx.renderTop();
  await ui.$('menu-drill').click();
  const body = ui.$('drill-body');
  const types = ui.ctx.run('drill.questions.map((q) => q.type)');
  assert.deepStrictEqual([...types].slice(0, 4), ['spell', 'listen', 'spell', 'listen']);
  assert.strictEqual(spoken.length, 0, 'つづりの問題では読み上げない');
  const input = () => findAll(body, (e) => e.tagName === 'input')[0];
  input().value = ui.ctx.run('drill.questions[0].en');
  await buttonByText(body, '答える').click();
  await buttonByText(body, '次へ').click();
  const en = ui.ctx.run('drill.questions[1].en');
  const ja = ui.ctx.run('drill.questions[1].ja');
  assert.ok(/リスニング/.test(body.textContent) && /聞こえた英語を書こう/.test(body.textContent) && !body.textContent.includes(ja), '答える前は日本語を見せない');
  assert.deepStrictEqual([...spoken], [en + '@0.7'], '問題を出すと1回読み上げる（ゆっくり）');
  assert.strictEqual(ui.ctx.lastVoice, 'Samantha', '遊びの声（Albert）は使わない');
  await buttonByText(body, '🔊 もう一度聞く').click();
  assert.strictEqual(spoken.length, 2);
  input().value = en;
  await buttonByText(body, '答える').click();
  assert.ok(/○ 正解/.test(body.textContent) && body.textContent.includes(en) && body.textContent.includes(ja));
  assert.strictEqual(spoken.length, 2, '答えたあとは読み上げない');
  await ui.$('btn-drill-quit').click();
  const saved = ui.ctx.loadActiveDrills()[0];
  assert.strictEqual(JSON.stringify(saved.items.map((x) => x.type)), '["spell","listen"]');
  assert.ok(saved.items[1].qid.endsWith(':listen'));
});

test('英語ドリルの設定：問題数・出す問題・読み上げの速さを選べ、次のドリルから変わる。読み上げができない端末では、つづりだけ', async () => {
  const ui = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1' });
  const spoken = fakeSpeech(ui);
  ui.ctx.seedSampleData();
  ui.ctx.renderTop();
  await ui.$('menu-drill').click();
  await ui.$('btn-drill-settings').click();
  const body = ui.$('drill-body');
  assert.strictEqual(ui.$('drill-progress').textContent, '設定');
  await chipByText(body, '5問').click();
  await chipByText(body, 'リスニング').click();
  await chipByText(body, 'ふつう').click();
  assert.strictEqual(spoken[spoken.length - 1], 'library@0.95', '速さを押すと、その速さで読む');
  assert.ok(!chipByText(body, 'Albert') && chipByText(body, 'Samantha') && chipByText(body, 'Daniel'), '遊びの声は出さない');
  await chipByText(body, 'Daniel').click();
  assert.strictEqual(ui.ctx.lastVoice, 'Daniel', '声を押すと、その声で読む');
  await buttonByText(body, '🔊 聞いてみる').click();
  assert.ok(spoken[spoken.length - 1].endsWith('@0.95') && ui.ctx.lastVoice === 'Daniel');
  await buttonByText(body, 'もどる').click();
  assert.strictEqual(ui.$('drill-progress').textContent, '1 / 10', 'いまのドリルはそのまま');
  ui.ctx.goTo('screen-top');
  await ui.$('menu-drill').click();
  assert.strictEqual(ui.ctx.run('drill.questions.length'), 5);
  assert.ok(ui.ctx.run("drill.questions.every((q) => q.type === 'listen')"));

  // 読み上げができない端末
  const pc = makeUi(newServer(), { hostname: 'localhost', search: '?dev=1' });
  pc.ctx.seedSampleData();
  pc.ctx.saveDrillSettings({ types: ['listen'] });
  pc.ctx.renderTop();
  await pc.$('menu-drill').click();
  assert.ok(pc.ctx.run("drill.questions.every((q) => q.type === 'spell')"), 'つづりだけ出す');
  await pc.$('btn-drill-settings').click();
  assert.ok(/この端末では読み上げが使えない/.test(pc.$('drill-body').textContent));
  assert.ok(chipByText(pc.$('drill-body'), 'リスニング').disabled);
});

test('英語ドリルの単語（管理用）：管理機能の端末だけに出る。足した単語は新しい問題として先に出て、保存先に送られる。消すは印だけ', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  assert.ok(ui.$('menu-drill-words').hidden, '管理機能がなければ出さない');
  ui.ctx.saveFeature('admin', true);
  ui.ctx.renderTop();
  assert.ok(!ui.$('menu-drill-words').hidden);
  await ui.$('menu-drill-words').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-drill-words']);
  const body = () => ui.$('drill-words-body');
  const inputs = () => findAll(body(), (e) => e.tagName === 'input');
  inputs()[0].value = '図書館';
  inputs()[1].value = 'ライブラリ';
  await buttonByText(body(), '足す').click();
  assert.ok(/半角の英字/.test(body().textContent));
  inputs()[0].value = '図書館';
  inputs()[1].value = ' library ';
  inputs()[2].value = '名詞';
  await buttonByText(body(), '足す').click();
  await ui.settle();
  assert.ok(/足した単語（1）/.test(body().textContent) && /図書館library/.test(body().textContent), body().textContent);
  const sent = JSON.parse(server.files.get('drill-bank/bank-user.json').text);
  assert.deepStrictEqual(sent.items.map((x) => [x.ja, x.en, x.hint]), [['図書館', 'library', '名詞']]);

  // 足した単語が、TOP のドリルで先に出る
  ui.ctx.goTo('screen-top');
  assert.ok(!ui.$('menu-drill').hidden);
  await ui.$('menu-drill').click();
  assert.strictEqual(ui.ctx.run('drill.questions[0].en'), 'library');
  ui.ctx.goTo('screen-top');

  await ui.$('menu-drill-words').click();
  await buttonByText(body(), '消す').click();
  await ui.settle();
  assert.ok(/足した単語（0）/.test(body().textContent));
  assert.strictEqual(JSON.parse(server.files.get('drill-bank/bank-user.json').text).items[0].deleted, true, '消すは印だけ');
  ui.ctx.goTo('screen-top');
  assert.ok(ui.$('menu-drill').hidden, '問題がなくなればドリルのボタンは出さない');
});

// 計画を端末で作る（開始日は today から startOffset 日、テストは 21 日後）
function makePlan(ui, items, startOffset) {
  return ui.ctx.run(`(() => {
    const today = formatDate(new Date());
    const p = newPlan(shiftDate(today, ${startOffset || 0}));
    p.name = '期末';
    p.testDate = shiftDate(today, 21);
    p.months = defaultPlanMonths(p.startDate, p.testDate);
    p.items = ${JSON.stringify(items)};
    savePlan(p);
    return p;
  })()`);
}
const MATH_WORK = (amount, laps) => ({ materialId: 'm-ma-work', subject: '数学', label: 'ワーク', unit: 'ページ', amount, laps, lapMarks: [] });
function workRecord(ui, tail, pages, subject, materialId) {
  const date = ui.ctx.run('formatDate(new Date())');
  const r = sampleRecord({ id: date.replace(/-/g, '') + '-1900' + tail, date, subject: subject || '数学' });
  r.materials = [{ id: materialId || 'm-ma-work', label: 'ワーク', amount: { value: pages, unit: 'ページ' } }];
  ui.ctx.saveRecord(r);
  return r;
}
const lapRows = (ui) => findAll(ui.$('top-plan'), (e) => e.classSet.has('lap-row'));

test('TOP：計画や管理機能が保存されている端末で開き直しても、最初の画面が表示される', async () => {
  const server = newServer();
  const first = makeUi(server, { hostname: 'localhost', search: '?dev=1' });
  first.ctx.saveFeature('admin', true);
  first.ctx.seedSampleData();
  const again = makeUi(server, { hostname: 'localhost', search: '?dev=1', store: first.store });
  assert.deepStrictEqual(again.visibleScreens(), ['screen-top']);
  assert.ok(/あと28日/.test(again.$('top-count').textContent), again.$('top-count').textContent);
  assert.strictEqual(lapRows(again).length, 4);
  // サンプルの周回の表：国語＝9割手前／理科＝1周目が終わって2周目／英語 単語＝もうすぐ／数学＝大きく遅れ
  const rows = lapRows(again).map((e) => e.textContent);
  assert.ok(/^国語1周目 8\d%$/.test(rows[0]), rows[0]);
  assert.ok(/^理科2周目 \d+%$/.test(rows[1]), rows[1]);
  assert.ok(/^英語 単語1周目 もうすぐ/.test(rows[2]), rows[2]);
  assert.ok(lapRows(again)[3].classSet.has('is-late'), rows[3]);
  assert.strictEqual(again.$('week-praise').textContent.startsWith('理科 ワーク、1周目が終わった') || !again.ctx.run("shiftDate(formatDate(new Date()), -1) >= startOfWeekStr()"), true);
  // サンプルで国語のワークを記録すると、登録結果で「終わった？」と聞かれる
  const r = workRecord(again, '09', 3, '国語', 'm-jp-work');
  again.ctx.renderDone(r, false);
  assert.ok(!again.$('done-lap').hidden && /^国語　今は 1周目。終わった？記録からの目安 9\d%/.test(again.$('done-lap').textContent), again.$('done-lap').textContent);
  first.ctx.clearSampleData();
  const noplan = makeUi(server, { hostname: 'localhost', search: '?dev=1', store: first.store });
  assert.ok(/学習計画を作る/.test(noplan.$('top-noplan').textContent));
});

test('TOP：計画がないときは「計画がまだありません」と今週のワーク・今週のカードだけ。管理機能の端末には「学習計画を作る」', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  workRecord(ui, '01', 6);
  ui.ctx.renderTop();
  assert.ok(!ui.$('top-noplan').hidden && ui.$('top-count').hidden);
  assert.strictEqual(ui.$('top-noplan').textContent, '次のテストの計画はまだありません');
  assert.strictEqual(findAll(ui.$('top-noplan'), (e) => e.tagName === 'button').length, 0, '管理機能のない端末にはボタンを出さない');
  assert.ok(/^今週のワーク 6ページ（前の週 0）/.test(ui.$('top-plan').textContent), ui.$('top-plan').textContent);
  assert.strictEqual(findAll(ui.$('top-plan'), (e) => e.classSet.has('work-row')).length, 5);
  assert.strictEqual(ui.$('week-total').textContent, '50分');
  assert.strictEqual(ui.$('week-days').textContent, '1日');
  assert.ok(!/がんばること|!/.test(ui.$('screen-top').textContent));

  ui.ctx.saveFeature('admin', true);
  ui.ctx.renderTop();
  assert.ok(/計画がまだありません/.test(ui.$('top-noplan').textContent));
  await buttonByText(ui.$('top-noplan'), '学習計画を作る').click();
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plan-edit']);
});

test('TOP：範囲がまだない計画は、テストまでの日数と今週のワーク。範囲なしでも計画を保存できる', async () => {
  const ui = makeUi(newServer());
  await ui.$('sync-admin').children[0].click();
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  await ui.$('menu-plan').click();
  await ui.$('btn-plan-new').click();
  const input = findAll(ui.$('plan-edit-body'), (e) => e.classSet.has('plan-input'))[0];
  input.value = '期末';
  input.listeners.change[0]();
  await ui.$('btn-plan-save').click();
  await ui.settle();
  assert.ok(ui.$('plan-edit-error').hidden, ui.$('plan-edit-error').textContent);
  assert.deepStrictEqual(ui.visibleScreens(), ['screen-plan-result']);
  assert.ok(/範囲がまだ入っていません/.test(ui.$('plan-result-body').textContent));
  ui.ctx.goTo('screen-top');
  assert.ok(ui.$('top-noplan').hidden && !ui.$('top-count').hidden);
  assert.strictEqual(ui.$('top-count').textContent, `期末（${ui.ctx.run('shortDate(shiftDate(formatDate(new Date()), 28))')}）まであと28日範囲が発表されたら、周回で見られます`);
  assert.ok(/^今週のワーク/.test(ui.$('top-plan').textContent));
});

test('TOP：範囲があれば周回の表。「終わった」を付けるまでは「もうすぐ」で止まり、行から付けると次の周へ。取り消せる。付けた週は、できたことの1行に出る', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const plan = makePlan(ui, [MATH_WORK(20, 2)]);
  ui.ctx.renderTop();
  assert.ok(/あと21日/.test(ui.$('top-count').textContent));
  assert.ok(/^1周目の目安 \d+\/\d+ まで（あと14日）/.test(ui.$('top-plan').textContent), ui.$('top-plan').textContent);
  assert.strictEqual(lapRows(ui).length, 1);
  assert.strictEqual(lapRows(ui)[0].textContent, '数学1周目 0%');

  workRecord(ui, '01', 10);
  ui.ctx.renderTop();
  assert.strictEqual(lapRows(ui)[0].textContent, '数学1周目 50%');
  workRecord(ui, '02', 12);
  ui.ctx.renderTop();
  assert.strictEqual(lapRows(ui)[0].textContent, '数学1周目 もうすぐ終わったら押す');
  const fill = findAll(lapRows(ui)[0], (e) => e.tagName === 'i')[0];
  assert.strictEqual(fill.style.width, '99%', '付けるまでは99%で止める');

  await lapRows(ui)[0].click();
  assert.ok(!ui.$('lap-dialog').hidden);
  assert.strictEqual(ui.$('lap-dialog-title').textContent, '数学 1周目、終わった？');
  const next = findAll(ui.$('lap-dialog-body'), (e) => e.tagName === 'input')[0];
  next.value = '4';
  await buttonByText(ui.$('lap-dialog-body'), '終わった').click();
  await ui.settle();
  assert.ok(ui.$('lap-dialog').hidden);
  const saved = JSON.parse(server.files.get(`plans/${plan.id}.json`).text);
  assert.deepStrictEqual(saved.items[0].lapMarks.map((m) => [m.lap, m.nextAmount]), [[1, 4]], '計画のファイルに送られる');
  assert.strictEqual(lapRows(ui)[0].textContent, '数学2周目 0%');
  assert.strictEqual(findAll(lapRows(ui)[0], (e) => e.classSet.has('is-done')).length, 1);
  assert.strictEqual(ui.$('week-praise').textContent, '数学 ワーク、1周目が終わった');

  await lapRows(ui)[0].click();
  await buttonByText(ui.$('lap-dialog-body'), '1周目の「終わった」を取り消す').click();
  await ui.settle();
  assert.strictEqual(JSON.parse(server.files.get(`plans/${plan.id}.json`).text).items[0].lapMarks.length, 0);
  assert.strictEqual(lapRows(ui)[0].textContent, '数学1周目 もうすぐ終わったら押す');
});

test('TOP：大きく遅れている教材の行だけ色を変え、「予定まで あと○」を添える。「!」は出さない', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  makePlan(ui, [MATH_WORK(40, 2), { materialId: 'm-sc-work', subject: '理科', label: 'ワーク', unit: 'ページ', amount: 40, laps: 2, lapMarks: [] }], -10);
  // 遅れは昨日までの記録で見る
  const y = ui.ctx.run('shiftDate(formatDate(new Date()), -1)');
  const r = sampleRecord({ id: y.replace(/-/g, '') + '-190001', date: y, subject: '理科' });
  r.materials = [{ id: 'm-sc-work', label: 'ワーク', amount: { value: 40, unit: 'ページ' } }];
  ui.ctx.saveRecord(r);
  ui.ctx.renderTop();
  const rows = lapRows(ui);
  assert.ok(rows[0].classSet.has('is-late') && /予定まで あと\d+ページ/.test(rows[0].textContent), rows[0].textContent);
  assert.ok(!rows[1].classSet.has('is-late'));
  assert.ok(!/!|！/.test(ui.$('top-plan').textContent));
});

test('TOP：見るだけの端末でも、テストまでの日数と周回の表を見られる（押せない）', async () => {
  const mother = makeUi(newServer());
  await enterToken(mother, { token: TOKEN_R, mode: 'read' });
  mother.ctx.seedSampleData();
  mother.ctx.renderTop();
  assert.ok(/あと28日/.test(mother.$('top-count').textContent));
  assert.strictEqual(lapRows(mother).length, 4);
  assert.ok(lapRows(mother).every((e) => e.tagName === 'div'));
  assert.ok(!/行を押す/.test(mother.$('top-plan').textContent));
});

test('TOP：今週のカードは、時間と日数を1行、できたこと1行、教科の棒。あいている教科は「○日あき」', async () => {
  const ui = makeUi(newServer());
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  assert.ok(ui.$('week-praise').hidden, '記録がなければ、できたことは出さない');
  ['01', '02', '03'].forEach((t) => workRecord(ui, t, 2, '英語', 'm-en-work'));
  ui.ctx.renderTop();
  assert.ok(!ui.$('week-praise').hidden && ui.$('week-praise').textContent.length > 0);
  const bars = findAll(ui.$('week-subjects'), (e) => e.classSet.has('bar-row'));
  assert.strictEqual(bars.length, 5);
  assert.ok(/英語2時間30分$/.test(bars[2].textContent), bars[2].textContent);
  assert.ok(/数学0分しばらくあき$/.test(bars[1].textContent), bars[1].textContent);
});

test('登録結果：計画にある教材を記録したら、ページ数に関係なく毎回「今は○周目。終わった？」と聞く。2周目以降は、×の数がなければ割合を出さない', async () => {
  const server = newServer();
  const ui = makeUi(server);
  await enterToken(ui, { token: TOKEN_W, mode: 'write' });
  const plan = makePlan(ui, [MATH_WORK(20, 2)]);
  const show = (r) => {
    ui.ctx.renderDone(r, false);
    return ui.$('done-lap');
  };
  const box = show(workRecord(ui, '01', 2));
  assert.ok(!box.hidden, '1割でも聞く');
  assert.strictEqual(box.textContent, '数学　今は 1周目。終わった？記録からの目安 10%まだ終わった');
  await buttonByText(box, 'まだ').click();
  assert.ok(box.hidden);
  const again = show(workRecord(ui, '02', 1));
  assert.ok(!again.hidden, '次の記録でもまた聞く');
  await buttonByText(again, '終わった').click();
  await ui.settle();
  assert.ok(/1周目、おつかれさま/.test(again.textContent));
  assert.deepStrictEqual(JSON.parse(server.files.get(`plans/${plan.id}.json`).text).items[0].lapMarks.map((m) => [m.lap, m.nextAmount]), [[1, null]]);

  // ×の数を入れずに終えた2周目は、割合を出さない（TOP も登録結果も）
  const lap2 = show(workRecord(ui, '03', 3));
  assert.strictEqual(lap2.textContent, '数学　今は 2周目。終わった？まだ終わった');
  ui.ctx.goTo('screen-top');
  assert.strictEqual(lapRows(ui)[0].textContent, '数学2周目');
  assert.strictEqual(findAll(lapRows(ui)[0], (e) => e.tagName === 'i').length, 0);

  const other = workRecord(ui, '05', 3, '英語', 'm-en-work');
  assert.ok(show(other).hidden, '計画にない教材では聞かない');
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
