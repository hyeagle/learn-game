/* 数学方块 - 游戏主逻辑
 *
 * 四种题型（十以内）：
 *   add     2 + □ = 6     读「2加几等于6」    答对演示：2块和4块合起来变成6块
 *   sub     6 - 2 = □     读「6减2等于几」    答对演示：6块去掉2块剩下4块
 *   split   6 拆成 2 和 □  读「6可以拆成2和几」 答对演示：6块拆成2块和4块
 *   combine 2 和 4 合成 □  读「2和4合成几」    答对演示：2块和4块合成6块
 *
 * !!! 题面/解答的句子必须和 generate_math_audio.py 的枚举完全一致，
 * !!! 否则那句话会回退到浏览器语音（音质下降但功能正常）。
 */
(function () {
  'use strict';

  var C = window.CONFIG;
  var A = window.GameAudio;

  var qwrap = document.getElementById('qwrap');
  var qcard = document.getElementById('qcard');
  var animcard = document.getElementById('animcard');
  var blocksEl = document.getElementById('blocks');
  var thinkEl = document.getElementById('think');
  var optionsEl = document.getElementById('options');
  var elScore = document.getElementById('score');
  var elCount = document.getElementById('qcount');
  var startScreen = document.getElementById('startScreen');
  var startBtn = document.getElementById('startBtn');
  var modeChips = document.getElementById('modeChips');
  var tipEl = document.getElementById('tip');
  var btnMode = document.getElementById('btnMode');
  var btnSound = document.getElementById('btnSound');
  var btnVoice = document.getElementById('btnVoice');
  var btnRate = document.getElementById('btnRate');
  var btnReset = document.getElementById('btnReset');

  var MODE_KEY = 'math_mode';
  var MODES = [
    { k: 'add',     label: '➕ 加法' },
    { k: 'sub',     label: '➖ 减法' },
    { k: 'split',   label: '🌵 拆分' },
    { k: 'combine', label: '🧩 合成' },
    { k: 'mix',     label: '🎲 混合' }
  ];
  var RATES = [0.6, 0.75, 0.9];
  var RATE_LABEL = ['🐢 慢', '🐢 中', '🐇 快'];

  var state = {
    running: false,
    mode: 'mix',
    score: 0,
    count: 0,
    cur: null,
    phase: 'idle',      // idle | ask | anim
    qid: 0,             // 出题代号：换题/换题型/重来时 +1，旧的异步回调据此作废
    repeat: 0,
    repeatTimer: null,
    lock: 0,            // 答错后短暂锁定，防止连点
    rateIdx: 1
  };

  // ---------- 工具 ----------
  function rnd(a, b) { return a + Math.floor(Math.random() * (b - a + 1)); }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // ---------- 出题 ----------
  function genProblem() {
    var m = state.mode === 'mix' ? pick(['add', 'sub', 'split', 'combine']) : state.mode;

    if (m === 'add') {
      var a = rnd(1, 9), b = rnd(1, 10 - a), c = a + b;
      return { type: 'add', a: a, b: b, c: c, answer: b,
               q: a + '加几等于' + c, ans: a + '加' + b + '等于' + c };
    }
    if (m === 'sub') {
      var c2 = rnd(2, 10), a2 = rnd(1, c2 - 1), b2 = c2 - a2;
      return { type: 'sub', c: c2, a: a2, b: b2, answer: b2,
               q: c2 + '减' + a2 + '等于几', ans: c2 + '减' + a2 + '等于' + b2 };
    }
    if (m === 'split') {
      var n = rnd(2, 10), x = rnd(1, n - 1), y = n - x;
      var blankLeft = Math.random() < 0.5;      // 两个部分都可能被挖空
      return { type: 'split', n: n, x: x, y: y, blankLeft: blankLeft,
               answer: blankLeft ? x : y,
               q: blankLeft ? (n + '可以拆成几和' + y) : (n + '可以拆成' + x + '和几'),
               ans: n + '拆分成' + x + '和' + y };
    }
    // combine：得数 / 左 / 右都可能被挖空
    var x3 = rnd(1, 9), y3 = rnd(1, 10 - x3), n3 = x3 + y3;
    var r = Math.random();
    if (r < 0.4) {
      return { type: 'combine', x: x3, y: y3, n: n3, blank: 'res', answer: n3,
               q: x3 + '和' + y3 + '合成几', ans: x3 + '和' + y3 + '合成' + n3 };
    }
    if (r < 0.7) {
      return { type: 'combine', x: x3, y: y3, n: n3, blank: 'left', answer: x3,
               q: '几和' + y3 + '合成' + n3, ans: x3 + '和' + y3 + '合成' + n3 };
    }
    return { type: 'combine', x: x3, y: y3, n: n3, blank: 'right', answer: y3,
             q: x3 + '和几合成' + n3, ans: x3 + '和' + y3 + '合成' + n3 };
  }

  // 三个选项：正确答案 + 两个「长得像」的干扰数（答案±1±2、题面里出现过的数）
  function makeOptions(p) {
    var ans = p.answer, extras;
    if (p.type === 'add')          extras = [p.a, p.c];
    else if (p.type === 'sub')     extras = [p.c, p.a];
    else if (p.type === 'split')   extras = [p.n, p.blankLeft ? p.y : p.x];
    else                           extras = [p.n, p.x, p.y];

    var pool = {};
    [ans - 1, ans + 1, ans - 2, ans + 2].concat(extras).forEach(function (v) {
      if (v >= C.MIN_NUM && v <= C.MAX_NUM && v !== ans) pool[v] = 1;
    });
    var cand = shuffle(Object.keys(pool).map(Number));
    var opts = [ans];
    while (opts.length < C.OPTION_COUNT && cand.length) opts.push(cand.pop());
    while (opts.length < C.OPTION_COUNT) {               // 兜底：随机补齐
      var v = rnd(C.MIN_NUM, C.MAX_NUM);
      if (opts.indexOf(v) < 0) opts.push(v);
    }
    return shuffle(opts);
  }

  // ---------- 题目图示 ----------
  function digit(x, y, v, cls) {
    return '<text class="' + (cls || 'qd') + '" x="' + x + '" y="' + y +
           '" text-anchor="middle" dominant-baseline="central">' + v + '</text>';
  }
  function opchar(x, y, v) {
    return '<text class="qop" x="' + x + '" y="' + y +
           '" text-anchor="middle" dominant-baseline="central" font-size="58">' + v + '</text>';
  }
  function qbox(cx, cy, w, h) {
    return '<rect class="qbox" x="' + (cx - w / 2) + '" y="' + (cy - h / 2) +
           '" width="' + w + '" height="' + h + '" rx="16"/>';
  }
  function qline(x1, y1, x2, y2) {
    return '<line class="qline" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '"/>';
  }

  function qSvg(p) {
    var s = '';
    if (p.type === 'add') {
      s += digit(46, 65, p.a);
      s += opchar(148, 65, '+');
      s += qbox(260, 65, 90, 100) + digit(260, 65, p.b, 'qans');
      s += opchar(372, 65, '=');
      s += digit(474, 65, p.c);
      return '<svg viewBox="0 0 520 130">' + s + '</svg>';
    }
    if (p.type === 'sub') {
      s += digit(46, 65, p.c);
      s += opchar(148, 65, '−');
      s += digit(260, 65, p.a);
      s += opchar(372, 65, '=');
      s += qbox(474, 65, 90, 100) + digit(474, 65, p.b, 'qans');
      return '<svg viewBox="0 0 520 130">' + s + '</svg>';
    }
    if (p.type === 'split') {
      s += digit(240, 60, p.n);
      s += qline(226, 110, 152, 145) + qline(254, 110, 328, 145);
      if (p.blankLeft) s += qbox(110, 195, 96, 104) + digit(110, 195, p.x, 'qans');
      else             s += digit(110, 195, p.x);
      if (!p.blankLeft) s += qbox(370, 195, 96, 104) + digit(370, 195, p.y, 'qans');
      else              s += digit(370, 195, p.y);
      return '<svg viewBox="0 0 480 250">' + s + '</svg>';
    }
    // combine
    s += qline(152, 110, 225, 145) + qline(328, 110, 255, 145);
    if (p.blank === 'left') s += qbox(110, 60, 96, 104) + digit(110, 60, p.x, 'qans');
    else                    s += digit(110, 60, p.x);
    if (p.blank === 'right') s += qbox(370, 60, 96, 104) + digit(370, 60, p.y, 'qans');
    else                     s += digit(370, 60, p.y);
    if (p.blank === 'res') s += qbox(240, 195, 96, 104) + digit(240, 195, p.n, 'qans');
    else                   s += digit(240, 195, p.n);
    return '<svg viewBox="0 0 480 250">' + s + '</svg>';
  }

  // ---------- 方块动画 ----------
  /* 思路：每个小方块一个 div，用 transform 定位。
   * 先按「初始布局」摆好（.pre 关掉过渡），再一次性换成「最终布局」，
   * CSS 过渡就会带着每个方块飞过去；被去掉的方块变红、飞出画面并淡出。
   */
  function playAnim(p, qid, onDone) {
    var W = blocksEl.clientWidth, H = blocksEl.clientHeight;
    if (!W || !H) { onDone(); return; }
    // 出题代号：期间换了题型 / 重来，这题的所有后续动作全部作废
    function stale() { return state.qid !== qid; }

    // 尺寸约束：宽 ≤ W/14（拆分最宽 5+5 两组加间隔），高 ≤ H/4.2（两行方块 + 下方的数字标签）
    var bs = Math.max(26, Math.min(64, Math.floor(Math.min(W / 14, H / 4.2))));
    var gp = Math.max(4, Math.round(bs * 0.18));
    document.documentElement.style.setProperty('--bs', bs + 'px');

    var cx = W / 2, cy = H / 2;
    function gw(n) { var c = Math.min(n, 5); return c * bs + (c - 1) * gp; }
    function gh(n) { var r = Math.ceil(n / 5); return r * bs + (r - 1) * gp; }
    function slots(n, ccx, ccy) {
      var out = [];
      for (var i = 0; i < n; i++) {
        var r = Math.floor(i / 5), c = i % 5;
        out.push({ x: ccx - gw(n) / 2 + c * (bs + gp), y: ccy - gh(n) / 2 + r * (bs + gp) });
      }
      return out;
    }

    // specs: [{from, to, cls, remove}]  labels: [{x, y, text, when}]  op: {x, y, text}
    var specs = [], labels = [], opEl = null;

    if (p.type === 'add' || p.type === 'combine') {
      // 两组从两边合到中间
      var g1 = p.type === 'add' ? p.a : p.x;
      var g2 = p.type === 'add' ? p.b : p.y;
      var tot = p.type === 'add' ? p.c : p.n;
      var G = bs * 2.0;
      var total = gw(g1) + G + gw(g2);
      var cxA = cx - total / 2 + gw(g1) / 2, cxB = cx + total / 2 - gw(g2) / 2;
      var init = slots(g1, cxA, cy).concat(slots(g2, cxB, cy));
      var fin = slots(tot, cx, cy);
      for (var i = 0; i < tot; i++) {
        specs.push({ from: init[i], to: fin[i], cls: i < g1 ? 'cA' : 'cB' });
      }
      labels.push({ x: cxA, y: cy + gh(g1) / 2 + bs * 0.9, text: g1, when: 'init' });
      labels.push({ x: cxB, y: cy + gh(g2) / 2 + bs * 0.9, text: g2, when: 'init' });
      labels.push({ x: cx,  y: cy + gh(tot) / 2 + bs * 0.9, text: tot, when: 'fin' });
      opEl = { x: cx, y: cy, text: '+' };
    } else if (p.type === 'sub') {
      // 整组里飞走一部分
      var tot2 = p.c, keep = p.b, rem = p.a;
      var init2 = slots(tot2, cx, cy);
      var fin2 = slots(keep, cx, cy);
      for (var k = 0; k < tot2; k++) {
        if (k < keep) {
          specs.push({ from: init2[k], to: fin2[k], cls: 'cA' });
        } else {
          specs.push({
            from: init2[k],
            to: { x: W + bs * 1.2, y: cy - rem * bs * 0.55 + (k - keep) * bs * 1.1 },
            cls: 'cR', remove: true
          });
        }
      }
      labels.push({ x: cx, y: cy + gh(tot2) / 2 + bs * 0.9, text: tot2, when: 'init' });
      labels.push({ x: cx, y: cy + gh(keep) / 2 + bs * 0.9, text: keep, when: 'fin' });
    } else {
      // 一组拆成左右两组
      var tot3 = p.n, gL = p.x, gR = p.y;
      var G3 = bs * 2.4;
      var total3 = gw(gL) + G3 + gw(gR);
      var cxL = cx - total3 / 2 + gw(gL) / 2, cxR = cx + total3 / 2 - gw(gR) / 2;
      var init3 = slots(tot3, cx, cy);
      var finL = slots(gL, cxL, cy), finR = slots(gR, cxR, cy);
      for (var m = 0; m < tot3; m++) {
        specs.push({
          from: init3[m],
          to: m < gL ? finL[m] : finR[m - gL],
          cls: m < gL ? 'cA' : 'cB'
        });
      }
      labels.push({ x: cx,  y: cy + gh(tot3) / 2 + bs * 0.9, text: tot3, when: 'init' });
      labels.push({ x: cxL, y: cy + gh(gL) / 2 + bs * 0.9, text: gL, when: 'fin' });
      labels.push({ x: cxR, y: cy + gh(gR) / 2 + bs * 0.9, text: gR, when: 'fin' });
    }

    // 建元素：先全部 .pre（无过渡）摆在初始位置
    blocksEl.innerHTML = '';
    var els = [];
    specs.forEach(function (sp) {
      var d = document.createElement('div');
      d.className = 'blk pre ' + sp.cls;
      d.style.transform = 'translate(' + sp.from.x + 'px,' + sp.from.y + 'px)';
      d.style.transitionDelay = (specs.indexOf(sp) * C.ANIM_STAGGER_MS) + 'ms';
      blocksEl.appendChild(d);
      els.push(d);
    });
    var labelEls = {};
    labels.forEach(function (lb, idx) {
      var d = document.createElement('div');
      d.className = 'blabel';
      d.textContent = lb.text;
      d.style.left = lb.x + 'px';
      d.style.top = lb.y + 'px';
      blocksEl.appendChild(d);
      labelEls[lb.when + idx] = d;
      if (lb.when === 'init') d.classList.add('show');
    });
    if (opEl) {
      var o = document.createElement('div');
      o.className = 'bop';
      o.textContent = opEl.text;
      o.style.left = opEl.x + 'px';
      o.style.top = opEl.y + 'px';
      blocksEl.appendChild(o);
      opEl = o;
      o.classList.add('show');
    }

    // 强制回流：先把初始布局落实，再去掉 .pre，过渡才能可靠触发
    void blocksEl.offsetWidth;

    // 等读完解答、也等动画走完，两个条件都满足再进下一题
    var audioDone = false, timeDone = false;
    function maybe() { if (!stale() && audioDone && timeDone && onDone) onDone(); }

    // 起飞时机 = 到达 ANIM_SETTLE_MS 且「答对啦」读完，两者取晚，
    // 这样夸奖不会被算式朗读掐断
    var started = false, praiseDone = false, settleDone = false;
    function startMove() {
      if (started || stale() || !(praiseDone && settleDone)) return;
      started = true;
      A.cancel();
      A.speak(p.ans, { onDone: function () { audioDone = true; maybe(); } });
      A.sfxPop();
      els.forEach(function (d, idx) {
        d.classList.remove('pre');
        var to = specs[idx].to;
        d.style.transform = 'translate(' + to.x + 'px,' + to.y + 'px)';
        if (specs[idx].remove) d.style.opacity = '0';
      });
      labels.forEach(function (lb, idx) {
        if (lb.when === 'init') labelEls['init' + idx].classList.remove('show');
      });
      if (opEl && opEl.classList) opEl.classList.remove('show');
    }

    A.speak('答对啦', { onDone: function () { praiseDone = true; startMove(); } });
    setTimeout(function () { praiseDone = true; startMove(); }, 3500);   // 兜底
    setTimeout(function () { settleDone = true; startMove(); }, C.ANIM_SETTLE_MS);

    // t2：落定，显示最终的数字
    var moveEnd = C.ANIM_SETTLE_MS + C.ANIM_MOVE_MS + specs.length * C.ANIM_STAGGER_MS;
    setTimeout(function () {
      if (stale()) return;
      labels.forEach(function (lb, idx) {
        if (lb.when === 'fin') labelEls['fin' + idx].classList.add('show');
      });
    }, moveEnd);

    setTimeout(function () { timeDone = true; maybe(); }, moveEnd + C.ANIM_HOLD_MS);

    // 音频被静音 / 出错时也要能走下去
    setTimeout(function () { if (!audioDone) { audioDone = true; maybe(); } },
      moveEnd + C.ANIM_HOLD_MS + 6000);
  }

  // ---------- 读题 ----------
  function stopRepeat() {
    if (state.repeatTimer) { clearTimeout(state.repeatTimer); state.repeatTimer = null; }
  }

  function ask() {
    if (!state.running || state.phase !== 'ask' || !state.cur) return;
    stopRepeat();
    state.repeat = 0;
    A.cancel();
    A.speak(state.cur.q, { repeat: 0 });
    state.repeatTimer = setTimeout(repeatAsk, C.REPEAT_INTERVAL_MS);
  }

  function repeatAsk() {
    if (!state.running || state.phase !== 'ask' || !state.cur) return;
    state.repeat++;
    A.cancel();
    A.speak(state.cur.q, { repeat: state.repeat });
    state.repeatTimer = setTimeout(repeatAsk, C.REPEAT_INTERVAL_MS);
  }

  // ---------- 答题 ----------
  function onPick(v, btn) {
    if (!state.running || state.phase !== 'ask') return;
    if (Date.now() < state.lock) return;
    var p = state.cur;
    if (!p) return;

    if (v === p.answer) {
      state.phase = 'anim';
      stopRepeat();
      A.cancel();
      btn.classList.add('right');
      optionsEl.classList.add('done');
      qcard.classList.add('answered');        // 方框里蹦出答案
      state.score += C.SCORE_PER_HIT;
      state.count++;
      updateHud();
      A.sfxSuccess();
      thinkEl.classList.add('hidden');
      animcard.classList.remove('hidden');
      var qid = state.qid;
      playAnim(p, qid, function () {
        if (state.qid !== qid) return;          // 期间换题型/重来过，直接丢弃
        animcard.classList.add('hidden');
        if (state.count % 5 === 0) A.speak('真棒', { onDone: nextQ });
        else nextQ();
      });
    } else {
      state.lock = Date.now() + 900;
      btn.classList.add('wrong');
      setTimeout(function () { btn.classList.remove('wrong'); }, 550);
      A.sfxHint();
      stopRepeat();
      A.cancel();
      A.speak('再想一想', { onDone: ask });
    }
  }

  // ---------- 出下一题 ----------
  function nextQ(delayAsk) {
    if (!state.running) return;
    state.qid++;                        // 让还在飞的旧动画、还没读完的旧语音全部作废
    stopRepeat();
    state.cur = genProblem();
    state.phase = 'ask';
    state.lock = 0;
    qcard.classList.remove('answered');
    optionsEl.classList.remove('done');
    animcard.classList.add('hidden');
    qwrap.innerHTML = qSvg(state.cur);

    var opts = makeOptions(state.cur);
    optionsEl.innerHTML = '';
    opts.forEach(function (v) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt';
      b.textContent = v;
      b.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        onPick(v, b);
      }, { passive: false });
      optionsEl.appendChild(b);
    });

    thinkEl.classList.remove('hidden');
    updateHud();
    // 第一题等开场白「我们来算数吧」说完再读，别抢话
    if (delayAsk) setTimeout(ask, delayAsk);
    else ask();
  }

  function updateHud() {
    elScore.textContent = state.score;
    elCount.textContent = state.count;
    btnMode.textContent = modeLabel(state.mode);
  }

  function modeLabel(k) {
    for (var i = 0; i < MODES.length; i++) if (MODES[i].k === k) return MODES[i].label;
    return '🎲 混合';
  }

  // ---------- 提示 ----------
  function showTip(text, ms) {
    tipEl.textContent = text;
    tipEl.classList.remove('hidden');
    clearTimeout(tipEl._t);
    tipEl._t = setTimeout(function () { tipEl.classList.add('hidden'); }, ms || 3200);
  }

  // ---------- 竖屏提示 ----------
  function checkOrientation() {
    var portrait = window.innerHeight > window.innerWidth * 1.02;
    if (portrait) showTip('横过来玩更舒服哦～');
  }

  function setVhUnit() {
    document.documentElement.style.setProperty('--vh', (window.innerHeight * 0.01) + 'px');
  }

  // ---------- 题型 ----------
  function loadMode() {
    var m = null;
    try { m = localStorage.getItem(MODE_KEY); } catch (e) {}
    if (!m) m = C.MODE;
    for (var i = 0; i < MODES.length; i++) if (MODES[i].k === m) { state.mode = m; return; }
    state.mode = 'mix';
  }

  function syncChips() {
    var list = modeChips.querySelectorAll('.mchip');
    for (var i = 0; i < list.length; i++) {
      list[i].classList.toggle('on', list[i].getAttribute('data-m') === state.mode);
    }
  }

  // ---------- 流程 ----------
  function start() {
    state.running = true;
    document.body.classList.add('started');
    state.score = 0;
    state.count = 0;
    updateHud();
    nextQ(1500);        // 稍等开场白说完再读第一题
  }

  // ---------- 事件 ----------
  startBtn.addEventListener('click', function () {
    A.unlock();                 // 关键：语音解锁必须在用户手势里「同步」完成
    btnVoice.textContent = '🗣 ' + A.voiceName();
    startScreen.classList.add('gone');
    start();
  });

  modeChips.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.mchip') : null;
    if (!b) return;
    state.mode = b.getAttribute('data-m');
    try { localStorage.setItem(MODE_KEY, state.mode); } catch (e2) {}
    syncChips();
    updateHud();
  });

  btnMode.addEventListener('click', function () {
    var i = 0;
    for (var k = 0; k < MODES.length; k++) if (MODES[k].k === state.mode) { i = k; break; }
    state.mode = MODES[(i + 1) % MODES.length].k;
    try { localStorage.setItem(MODE_KEY, state.mode); } catch (e) {}
    syncChips();
    updateHud();
    showTip('已切换：' + modeLabel(state.mode));
    if (state.running) { A.cancel(); stopRepeat(); nextQ(); }
  });

  btnSound.addEventListener('click', function () {
    var m = !A.isMuted();
    A.setMuted(m);
    btnSound.textContent = m ? '🔇 静音' : '🔊 声音';
    if (!m && state.running && state.phase === 'ask') ask();
  });

  btnVoice.addEventListener('click', function () {
    var name = A.nextVoice();
    showTip('已换成：' + name);
    A.unlock();
    if (state.running && state.phase === 'ask') {
      A.cancel();
      stopRepeat();
      setTimeout(ask, 900);       // 稍等一下，用新声音读当前题目
    }
  });

  btnRate.addEventListener('click', function () {
    state.rateIdx = (state.rateIdx + 1) % RATES.length;
    A.setRate(RATES[state.rateIdx]);
    btnRate.textContent = RATE_LABEL[state.rateIdx];
  });

  btnReset.addEventListener('click', function () {
    startScreen.classList.add('gone');
    A.cancel();
    stopRepeat();
    start();
  });

  // 点题目卡：把题目再读一遍
  qcard.addEventListener('pointerdown', function () {
    if (state.phase === 'ask' && Date.now() >= state.lock) ask();
  });

  // 电脑上可以直接按数字键答题
  document.addEventListener('keydown', function (e) {
    if (!state.running || state.phase !== 'ask') return;
    if (/^[0-9]$/.test(e.key)) {
      var v = Number(e.key);
      var btns = optionsEl.querySelectorAll('.opt');
      for (var i = 0; i < btns.length; i++) {
        if (Number(btns[i].textContent) === v) { onPick(v, btns[i]); break; }
      }
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      A.cancel();
      stopRepeat();
    } else if (state.running && state.phase === 'ask') {
      ask();
    }
  });

  window.addEventListener('pagehide', function () { A.cancel(); });

  window.addEventListener('resize', function () {
    setVhUnit();
    checkOrientation();
  });
  window.addEventListener('orientationchange', function () {
    setTimeout(function () { setVhUnit(); checkOrientation(); }, 300);
  });

  // ---------- 启动 ----------
  function boot() {
    setVhUnit();
    loadMode();
    syncChips();
    A.init();
    updateHud();
    checkOrientation();

    setTimeout(function () {
      if (A.hasLocalAudio()) return;             // 有预生成的神经网络语音，不用操心
      if (!A.supported) {
        showTip('当前浏览器不支持语音朗读；可运行 generate_math_audio.py 生成音频', 4200);
      } else if (!A.hasChineseVoice()) {
        showTip('没有检测到中文语音：建议用 iPad Safari / Chrome，或在系统里安装中文语音包', 4200);
      }
    }, 1800);
  }

  boot();
})();
