/* 汉字帆船 - 游戏主逻辑
 * 单 rAF 主循环统一更新所有小船；命中判定用 pointerdown（同时兼容鼠标与平板触摸）
 */
(function () {
  'use strict';

  var C = window.CONFIG;
  var A = window.GameAudio;
  var MODULES = window.HANZI_MODULES || [{ id: 1, name: '全部汉字', chars: window.HANZI }];
  var ACTIVE = window.HANZI;   // 本次游戏实际用的字库（所选模块合集，start() 时重建）

  var stage = document.getElementById('stage');
  var shipsEl = document.getElementById('ships');
  var fxEl = document.getElementById('fx');
  var riverEl = document.getElementById('river');
  var subEl = document.getElementById('subtitle');
  var startScreen = document.getElementById('startScreen');
  var startBtn = document.getElementById('startBtn');
  var bannerEl = document.getElementById('banner');
  var tipEl = document.getElementById('tip');
  var elScore = document.getElementById('score');
  var elLearned = document.getElementById('learned');
  var btnVoice = document.getElementById('btnVoice');
  var btnSound = document.getElementById('btnSound');
  var btnCount = document.getElementById('btnCount');
  var countPanel = document.getElementById('countPanel');
  var chipsEl = countPanel.querySelector('.cp-chips');
  var btnRate = document.getElementById('btnRate');
  var btnPause = document.getElementById('btnPause');
  var btnReset = document.getElementById('btnReset');

  var isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  var RATES = [0.6, 0.75, 0.9];
  var RATE_LABEL = ['🐢 慢', '🐢 中', '🐇 快'];

  var state = {
    running: false,
    paused: false,
    autoPaused: false,
    ships: [],
    pool: [],
    learned: {},          // 已击沉（认识）的字
    learnedCount: 0,
    score: 0,
    target: null,
    readCount: 0,
    spawnAcc: 0,
    rateIdx: 1
  };

  var W = 0, H = 0, riverTop = 0, riverH = 0, laneY = [], laneDirs = [];
  var lastTs = 0, readTimer = null;

  // ---------- 尺寸 / 安全区 ----------
  function setVhUnit() {
    document.documentElement.style.setProperty('--vh', (window.innerHeight * 0.01) + 'px');
  }

  function measure() {
    W = stage.clientWidth;
    H = stage.clientHeight;
    var r = riverEl.getBoundingClientRect();
    riverTop = r.top;
    riverH = r.height;

    var n = Math.max(1, C.LANES);

    // 船的大小跟着「航道高度」走：保证每条航道都放得下，不会上下重叠。
    // 航道变多时高度受限，就把船做得更宽（船本来就是宽扁的），字才不会跟着缩太小
    var baseH = Math.max(96, Math.min(H * 0.30, 240));
    var shipH = Math.min(baseH, (riverH / n) * 0.95);
    var shipW = shipH * 1.25;
    var root = document.documentElement.style;
    root.setProperty('--ship-h', shipH.toFixed(1) + 'px');
    root.setProperty('--ship-w', shipW.toFixed(1) + 'px');
    root.setProperty('--hanzi', (shipH * 0.58).toFixed(1) + 'px');

    laneY = [];
    for (var i = 0; i < n; i++) {
      laneY.push(riverTop + riverH * ((i + 0.5) / n));
    }

    // 每条航道固定一个方向（单数/双数交替），这样两条航道永远不会迎头相撞
    if (laneDirs.length !== n) {
      var start = Math.random() < 0.5 ? 1 : -1;
      laneDirs = [];
      for (var j = 0; j < n; j++) laneDirs.push(j % 2 === 0 ? start : -start);
    }
  }

  // ---------- 字库池：同屏不重复 + 洗牌轮询 ----------
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function refillPool() {
    var onScreen = {};
    state.ships.forEach(function (s) { onScreen[s.data.c] = 1; });
    var rest = [];
    ACTIVE.forEach(function (d) {
      // 同屏内仍然不许重复（不然两条船写着同一个字，孩子会懵）；
      // 但已经认识的字是否再来一遍，由 REUSE_LEARNED 决定
      if (onScreen[d.c]) return;
      if (!C.REUSE_LEARNED && state.learned[d.c]) return;
      rest.push(d);
    });
    // 已经认过的字排在数组前段，新字排在后段；取字是从尾部 pop 的，
    // 所以新字会先出场、复习字穿插在后面，不会刚认完立刻又考同一个字
    state.pool = C.REUSE_LEARNED ? shuffle(rest).sort(learnedFirst) : shuffle(rest);
  }

  function learnedFirst(a, b) {
    var la = state.learned[a.c] ? 1 : 0, lb = state.learned[b.c] ? 1 : 0;
    return lb - la;
  }

  function takeChar() {
    if (!state.pool.length) refillPool();
    return state.pool.pop() || null;
  }

  // ---------- 小船 ----------
  function makeShipEl(data) {
    var el = document.createElement('div');
    el.className = 'ship';
    el.innerHTML =
      '<div class="sinkWrap"><div class="bob">' +
      '<div class="mast"></div>' +
      '<div class="sail"><span class="hz"></span></div>' +
      '<div class="hull"></div>' +
      '<div class="wake"></div>' +
      '</div></div>';
    el.querySelector('.hz').textContent = data.c;
    return el;
  }

  function laneBusy(lane, dir) {
    for (var i = 0; i < state.ships.length; i++) {
      var s = state.ships[i];
      if (s.lane !== lane) continue;
      var traveled = dir > 0 ? (s.x + s.w) : (W - s.x);
      if (traveled < s.w * 1.15) return true;   // 入口还挤着上一艘，先不放
    }
    return false;
  }

  // 同航道里不允许后面的船穿过前面的船（速度跟住），避免视觉上叠在一起
  function avoidOverlap() {
    for (var i = 0; i < state.ships.length; i++) {
      var a = state.ships[i];
      if (a.sinking) continue;
      for (var j = 0; j < state.ships.length; j++) {
        if (i === j) continue;
        var b = state.ships[j];
        if (b.sinking || b.lane !== a.lane || b.dir !== a.dir) continue;
        // a 是否在 b 后面（沿着行进方向）
        var behind = a.dir > 0 ? (a.x < b.x) : (a.x > b.x);
        if (!behind) continue;
        var gap = a.dir > 0 ? (b.x - a.x) : (a.x - b.x);
        var minGap = b.w * 1.04;
        if (gap < minGap) {
          a.speed = Math.min(a.speed, b.speed);
          if (a.dir > 0) a.x = b.x - minGap;
          else a.x = b.x + minGap;
        }
      }
    }
  }

  function spawn() {
    if (state.ships.length >= C.MAX_SHIPS_ON_SCREEN) return;

    // 先挑一条「入口不挤」的航道；全都挤就这轮先不放船（避免两艘船叠在一起）
    var lane = -1;
    for (var t = 0; t < laneY.length * 2; t++) {
      var cand = Math.floor(Math.random() * laneY.length);
      if (!laneBusy(cand, laneDirs[cand])) { lane = cand; break; }
    }
    if (lane < 0) return;
    var dir = laneDirs[lane];

    var data = takeChar();
    if (!data) return;

    var el = makeShipEl(data);
    el.style.visibility = 'hidden';
    shipsEl.appendChild(el);
    var w = el.offsetWidth, h = el.offsetHeight;

    var y = laneY[lane] - h / 2;                 // 竖直居中在航道里，保证航道之间不重叠
    y = Math.max(riverTop + 2, Math.min(riverTop + riverH - h - 2, y));

    var startX = dir > 0 ? (-w - 30) : (W + 30);
    var total = W + w + 60;
    var speed = total / C.SHIP_CROSS_SECONDS * (0.85 + Math.random() * 0.3);

    var ship = {
      data: data, el: el, w: w, h: h, lane: lane,
      x: startX, y: y, dir: dir, speed: speed, baseSpeed: speed,
      sinking: false, lastClick: 0
    };
    el.style.transform = 'translate3d(' + ship.x + 'px,' + ship.y + 'px,0)';
    el.style.visibility = 'visible';
    state.ships.push(ship);
  }

  function entered(s) {
    return s.dir > 0 ? (s.x >= 0) : (s.x + s.w <= W);
  }

  function removeShip(s, backToPool) {
    var i = state.ships.indexOf(s);
    if (i >= 0) state.ships.splice(i, 1);
    if (backToPool && !s.sinking) state.pool.unshift(s.data);   // 没被击沉 -> 排到队尾再来一次
    if (s.el.parentNode) s.el.parentNode.removeChild(s.el);
  }

  function dropShip(s) {
    var wasTarget = (s === state.target);
    removeShip(s, true);
    if (wasTarget) pickTarget();
  }

  // ---------- 出题 / 朗读 ----------
  function showSubtitle(data) {
    // 想让孩子纯靠听音找字时，把 SHOW_SUBTITLE_CHAR 设成 false，
    // 顶部就只留拼音和两个词，汉字本身要他自己在河里认出来
    subEl.classList.toggle('nochar', !C.SHOW_SUBTITLE_CHAR);
    subEl.querySelector('.ch').textContent = data.c;
    subEl.querySelector('.py').textContent = C.SHOW_PINYIN ? data.p : '';
    var ws = subEl.querySelectorAll('.sub-words .w');
    ws[0].textContent = data.w[0];
    ws[1].textContent = data.w[1];
    subEl.classList.remove('hidden');
  }

  function hideSubtitle() {
    subEl.classList.add('hidden');
    var nodes = subEl.querySelectorAll('.on');
    for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove('on');
  }

  function highlight(i) {
    var all = subEl.querySelectorAll('.py, .ch, .sub-words .w');
    for (var k = 0; k < all.length; k++) all[k].classList.remove('on');
    if (i === 0) {
      // 汉字被藏起来时改高亮拼音，保证每个朗读位置都还有视觉反馈
      var el = C.SHOW_SUBTITLE_CHAR ? subEl.querySelector('.ch') : subEl.querySelector('.py');
      el.classList.add('on');
    } else {
      var ws = subEl.querySelectorAll('.sub-words .w');
      if (ws[i - 1]) ws[i - 1].classList.add('on');
    }
  }

  function clearTarget() {
    if (!state.target) return;                 // 没有目标时不要反复 cancel，否则会掐掉语音
    if (state.target.el) state.target.el.classList.remove('target');
    state.target = null;
    A.cancel();
    if (readTimer) { clearTimeout(readTimer); readTimer = null; }
    hideSubtitle();
  }

  function pickTarget() {
    clearTarget();
    var cands = [];
    state.ships.forEach(function (s) { if (!s.sinking && entered(s)) cands.push(s); });
    if (!cands.length) return;
    var t = cands[Math.floor(Math.random() * cands.length)];
    state.target = t;
    state.readCount = 0;
    t.el.classList.add('target');
    showSubtitle(t.data);
    beginRead(250);
  }

  function beginRead(delayMs) {
    if (readTimer) { clearTimeout(readTimer); readTimer = null; }
    if (!state.running || state.paused) return;
    readTimer = setTimeout(runRead, delayMs || 0);
  }

  function runRead() {
    readTimer = null;
    var t = state.target;
    if (!t || t.sinking || !state.running || state.paused) return;

    var texts, gaps;
    if (C.REPEAT_ONLY_CHAR && state.readCount > 0) {
      texts = [t.data.c];
      gaps = [C.REPEAT_INTERVAL_MS];
    } else {
      texts = [t.data.c, t.data.w[0], t.data.w[1]];
      gaps = [C.WORD_GAP_MS, C.WORD2_GAP_MS, C.REPEAT_INTERVAL_MS];
    }
    showSubtitle(t.data);
    // repeat = 第几遍：第 2 遍起会自动放慢、音调抬高一点，像老师在耐心地再念一遍
    A.speak(texts, gaps, {
      onPart: highlight,
      onDone: function () {
        state.readCount++;
        beginRead(0);
      }
    }, { repeat: state.readCount });
  }

  // ---------- 特效 ----------
  function splash(x, y) {
    var wrap = document.createElement('div');
    wrap.className = 'splash';
    wrap.style.left = x + 'px';
    wrap.style.top = y + 'px';
    var i, p;
    for (i = 0; i < 10; i++) {
      p = document.createElement('i');
      var ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
      var d = 40 + Math.random() * 60;
      p.style.setProperty('--dx', (Math.cos(ang) * d).toFixed(1) + 'px');
      p.style.setProperty('--dy', (Math.sin(ang) * d + 30).toFixed(1) + 'px');
      p.style.animationDelay = (Math.random() * 0.15).toFixed(2) + 's';
      wrap.appendChild(p);
    }
    for (i = 0; i < 5; i++) {
      p = document.createElement('span');
      p.className = 'bubble';
      var d2 = 30 + Math.random() * 40;
      p.style.setProperty('--dx', ((Math.random() - 0.5) * 30).toFixed(1) + 'px');
      p.style.setProperty('--dy', (-d2).toFixed(1) + 'px');
      p.style.animationDelay = (0.1 + Math.random() * 0.4).toFixed(2) + 's';
      wrap.appendChild(p);
    }
    fxEl.appendChild(wrap);
    setTimeout(function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }, 1600);
  }

  function toast(text, x, y) {
    var t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    t.style.left = x + 'px';
    t.style.top = y + 'px';
    fxEl.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 1500);
  }

  // ---------- 点击 / 触摸 ----------
  // 命中判定：找到所有被点中的船，取离触点最近的那艘（船靠得近时更符合直觉）
  function hitTest(cx, cy) {
    var pad = (isCoarse ? C.TOUCH_HIT_PADDING : 0) + C.HIT_TOLERANCE;
    var best = null, bestD = Infinity;
    for (var i = 0; i < state.ships.length; i++) {
      var s = state.ships[i];
      if (s.sinking) continue;
      if (cx < s.x - pad || cx > s.x + s.w + pad) continue;
      if (cy < s.y - pad || cy > s.y + s.h + pad) continue;
      var dx = cx - (s.x + s.w / 2);
      var dy = cy - (s.y + s.h / 2);
      var d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = s; }
    }
    return best;
  }

  stage.addEventListener('pointerdown', function (e) {
    // 字数面板开着时，点面板/HUD 以外的地方只是把它关掉，
    // 免得孩子在挑字数的时候手一滑把后面的船点了
    if (countOpen() && !(e.target.closest && (e.target.closest('#hud') || e.target.closest('#countPanel')))) {
      closeCount();
      return;
    }
    if (!state.running || state.paused) return;
    var s = hitTest(e.clientX, e.clientY);
    if (!s) return;
    var now = Date.now();
    if (now - s.lastClick < 300) return;
    s.lastClick = now;
    if (s === state.target) sinkShip(s);
    else wrongClick(s, e.clientX, e.clientY);
  }, { passive: true });

  function wrongClick(s, x, y) {
    s.el.classList.add('wrong');
    setTimeout(function () { s.el.classList.remove('wrong'); }, 520);
    A.sfxHint();
    toast('再听一听～', x, y - 40);
  }

  function sinkShip(s) {
    if (s.sinking) return;
    s.sinking = true;
    s.el.classList.remove('target');
    s.el.classList.add('sinking');

    state.score += C.SCORE_PER_HIT;
    if (!state.learned[s.data.c]) {
      state.learned[s.data.c] = 1;
      state.learnedCount++;
    }
    updateHud();

    A.cancel();
    if (readTimer) { clearTimeout(readTimer); readTimer = null; }
    A.sfxSink();
    A.sfxSuccess();
    splash(s.x + s.w / 2, s.y + s.h * 0.75);

    var idx = state.ships.indexOf(s);
    if (idx >= 0) state.ships.splice(idx, 1);
    setTimeout(function () { if (s.el.parentNode) s.el.parentNode.removeChild(s.el); }, 1250);

    if (state.learnedCount >= ACTIVE.length) {
      setTimeout(win, 1400);
      return;
    }
    setTimeout(function () { if (state.running && !state.paused) pickTarget(); }, 450);
  }

  function updateHud() {
    elScore.textContent = state.score;
    elLearned.textContent = state.learnedCount;
  }

  // ---------- 主循环 ----------
  function update(dt) {
    state.spawnAcc += dt * 1000;
    if (state.spawnAcc >= C.SPAWN_INTERVAL_MS) {
      state.spawnAcc = 0;
      spawn();
    }

    var i, s;
    for (i = state.ships.length - 1; i >= 0; i--) {
      s = state.ships[i];
      s.x += s.dir * s.speed * dt;
      s.el.style.transform = 'translate3d(' + s.x.toFixed(1) + 'px,' + s.y.toFixed(1) + 'px,0)';
      var out = (s.dir > 0) ? (s.x > W + 40) : (s.x + s.w < -40);
      if (out) dropShip(s);
    }
    avoidOverlap();

    // 没有目标时，等有船完全进入画面再出题（避免每帧重复 cancel 掐掉语音）
    if (!state.target) {
      var hasCand = false;
      for (i = 0; i < state.ships.length; i++) {
        if (!state.ships[i].sinking && entered(state.ships[i])) { hasCand = true; break; }
      }
      if (hasCand) pickTarget();
    }
  }

  function frame(ts) {
    requestAnimationFrame(frame);
    var dt = lastTs ? (ts - lastTs) / 1000 : 0;
    lastTs = ts;
    if (dt > 0.1) dt = 0.1;         // 切后台回来不要瞬移
    if (!state.running || state.paused) return;
    update(dt);
  }

  // ---------- 模块选择（首屏，可多选；选择会记住） ----------
  var MODULE_KEY = 'hanzi_modules';
  var selMods = [];
  var modChipsEl = document.getElementById('modChips');

  function findModule(id) {
    for (var i = 0; i < MODULES.length; i++) if (MODULES[i].id === id) return MODULES[i];
    return null;
  }

  function loadModules() {
    try { selMods = JSON.parse(localStorage.getItem(MODULE_KEY)) || []; } catch (e) { selMods = []; }
    if (!Array.isArray(selMods)) selMods = [];
    selMods = selMods.filter(function (id) { return findModule(id); });
    if (!selMods.length) selMods = [MODULES[0].id];   // 默认先玩模块一
  }

  function saveModules() {
    try { localStorage.setItem(MODULE_KEY, JSON.stringify(selMods)); } catch (e) {}
  }

  // 把所选模块的字合并成一个字库（重复的字只留一次）
  function buildActive() {
    var seen = {}, out = [];
    selMods.forEach(function (id) {
      var m = findModule(id);
      if (!m) return;
      m.chars.forEach(function (d) {
        if (!seen[d.c]) { seen[d.c] = 1; out.push(d); }
      });
    });
    return out;
  }

  function buildModChips() {
    if (!modChipsEl) return;
    modChipsEl.innerHTML = '';
    MODULES.forEach(function (m) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'mod-chip' + (selMods.indexOf(m.id) >= 0 ? ' on' : '');
      b.setAttribute('data-id', m.id);
      b.innerHTML =
        '<span class="mn">' + m.name + '</span>' +
        '<span class="mc">' + (m.desc ? m.desc + ' · ' : '') + m.chars.length + '字</span>';
      modChipsEl.appendChild(b);
    });
  }

  modChipsEl.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.mod-chip') : null;
    if (!b) return;
    var id = Number(b.getAttribute('data-id'));
    var i = selMods.indexOf(id);
    if (i >= 0) {
      if (selMods.length === 1) { toast('至少要选一个模块哦', W / 2, H / 2); return; }
      selMods.splice(i, 1);
      b.classList.remove('on');
    } else {
      selMods.push(id);
      b.classList.add('on');
    }
    saveModules();
  });

  // ---------- 流程控制 ----------
  function start() {
    state.running = true;
    document.body.classList.add('started');
    state.paused = false;
    state.autoPaused = false;
    btnPause.textContent = '⏸ 暂停';
    state.ships.forEach(function (s) { if (s.el.parentNode) s.el.parentNode.removeChild(s.el); });
    state.ships = [];
    state.pool = [];
    state.learned = {};
    state.learnedCount = 0;
    state.score = 0;
    state.spawnAcc = C.SPAWN_INTERVAL_MS;   // 立刻先来一艘
    state.target = null;
    state.readCount = 0;
    ACTIVE = buildActive();     // 按首屏选的模块重建本次字库
    document.getElementById('learnedTotal').textContent = '/' + ACTIVE.length;
    laneDirs = [];                          // 重新随机左右方向
    updateHud();
    measure();
    // 开局先快速铺上几艘，别让孩子对着一条空河等半天
    spawn();
    [380, 760, 1140].forEach(function (ms) {
      setTimeout(function () { if (state.running && !state.paused) spawn(); }, ms);
    });
    pickTarget();
  }

  function setPaused(p) {
    if (state.paused === p) return;
    state.paused = p;
    btnPause.textContent = p ? '▶ 继续' : '⏸ 暂停';
    if (p) {
      A.cancel();
      if (readTimer) { clearTimeout(readTimer); readTimer = null; }
    } else {
      lastTs = 0;
      if (state.target) beginRead(400);
      else pickTarget();
    }
  }

  function win() {
    state.running = false;
    document.body.classList.remove('started');
    A.cancel();
    if (readTimer) { clearTimeout(readTimer); readTimer = null; }
    A.sfxSuccess();
    setTimeout(function () { A.sfxSuccess(); }, 300);
    setTimeout(function () { A.sfxSuccess(); }, 600);
    startScreen.classList.add('win');
    startScreen.classList.remove('gone');
    startScreen.querySelector('h1').textContent = '🎉 全部认识啦！';
    startScreen.querySelector('.lead').textContent =
      '本次选了 ' + ACTIVE.length + ' 个字，得分 ' + state.score + ' 分。再来一轮吗？';
    startBtn.textContent = '▶ 再玩一次';
  }

  function showBanner(text) {
    bannerEl.textContent = text;
    bannerEl.classList.remove('hidden');
  }

  // ---------- 竖屏提示 ----------
  function checkOrientation() {
    var portrait = H > W * 1.02;
    if (portrait) {
      tipEl.textContent = '横过来玩更舒服哦～';
      tipEl.classList.remove('hidden');
      clearTimeout(tipEl._t);
      tipEl._t = setTimeout(function () { tipEl.classList.add('hidden'); }, 3200);
    } else {
      tipEl.classList.add('hidden');
    }
  }

  // ---------- 字数档位（河面上同时放几个字） ----------
  var COUNT_KEY = 'hanzi_ship_count';

  function countRange() {
    var lo = Math.max(1, Math.round(C.SHIP_COUNT_MIN || 4));
    var hi = Math.max(lo, Math.round(C.SHIP_COUNT_MAX || 10));
    return [lo, hi];
  }

  function loadCount() {
    var r = countRange(), v = NaN;
    try { v = parseInt(localStorage.getItem(COUNT_KEY), 10); } catch (e) {}
    if (!isFinite(v)) v = C.MAX_SHIPS_ON_SCREEN;
    C.MAX_SHIPS_ON_SCREEN = Math.max(r[0], Math.min(r[1], v));
  }

  function buildChips() {
    var r = countRange();
    chipsEl.innerHTML = '';
    for (var n = r[0]; n <= r[1]; n++) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'cp-chip';
      b.textContent = n;
      b.setAttribute('data-n', n);
      chipsEl.appendChild(b);
    }
    syncCountUi();
  }

  function syncCountUi() {
    var cur = C.MAX_SHIPS_ON_SCREEN;
    var list = chipsEl.querySelectorAll('.cp-chip');
    for (var i = 0; i < list.length; i++) {
      list[i].classList.toggle('on', Number(list[i].getAttribute('data-n')) === cur);
    }
    btnCount.textContent = '⛵ ' + cur + '字';
  }

  function setCount(n) {
    var r = countRange();
    n = Math.max(r[0], Math.min(r[1], Math.round(n)));
    closeCount();
    if (n === C.MAX_SHIPS_ON_SCREEN) return;
    var up = n > C.MAX_SHIPS_ON_SCREEN;
    C.MAX_SHIPS_ON_SCREEN = n;
    try { localStorage.setItem(COUNT_KEY, n); } catch (e) {}
    syncCountUi();
    if (up) {
      // 调大：立刻先补一艘，不用干等一个生成间隔；后面按正常节奏继续
      if (state.running && !state.paused) spawn();
    } else {
      // 调小：不硬删河上已有的船（孩子会莫名其妙），让多出来的自己开走
      toast('已设为 ' + n + ' 字，多出来的船会自己开走', W / 2, H - 130);
    }
  }

  function countOpen() { return !countPanel.classList.contains('hidden'); }
  function openCount() { syncCountUi(); countPanel.classList.remove('hidden'); bannerEl.classList.add('hidden'); }
  function closeCount() { countPanel.classList.add('hidden'); }

  // ---------- 事件绑定 ----------
  startBtn.addEventListener('click', function () {
    // 关键：语音解锁必须在用户手势里「同步」完成
    A.unlock();
    btnVoice.textContent = '🗣 ' + A.voiceName();
    startScreen.classList.add('gone');
    start();
  });

  // 换一种声音：切完立刻念一句给你听，方便挑一个最好听的
  btnVoice.addEventListener('click', function () {
    var name = A.nextVoice();
    toast('已换成：' + name, W / 2, H - 120);
    A.unlock();                                  // 用新声音念一句「我们来认字吧」
    if (state.running && !state.paused && state.target) {
      A.cancel();
      state.readCount = 0;
      beginRead(900);                            // 稍等一下，再用新声音读当前这个字
    }
  });

  btnCount.addEventListener('click', function () { countOpen() ? closeCount() : openCount(); });

  chipsEl.addEventListener('pointerdown', function (e) {
    var b = e.target.closest ? e.target.closest('.cp-chip') : null;
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();          // 别让这次点击再冒泡去击沉面板后面的船
    setCount(Number(b.getAttribute('data-n')));
  }, { passive: false });

  btnSound.addEventListener('click', function () {
    var m = !A.isMuted();
    A.setMuted(m);
    btnSound.textContent = m ? '🔇 静音' : '🔊 声音';
    if (!m && state.running && !state.paused && state.target) beginRead(200);
  });

  btnRate.addEventListener('click', function () {
    state.rateIdx = (state.rateIdx + 1) % RATES.length;
    A.setRate(RATES[state.rateIdx]);
    btnRate.textContent = RATE_LABEL[state.rateIdx];
  });

  btnPause.addEventListener('click', function () { setPaused(!state.paused); });

  btnReset.addEventListener('click', function () {
    startScreen.classList.add('gone');
    start();
  });

  document.addEventListener('keydown', function (e) {
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.running && !state.paused && state.target) {
        A.cancel();
        state.readCount = 0;
        beginRead(0);
      }
    } else if (e.code === 'Escape') {
      if (state.running) setPaused(!state.paused);
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (state.running && !state.paused) { state.autoPaused = true; setPaused(true); }
      else { A.cancel(); }
    } else {
      if (state.autoPaused) { state.autoPaused = false; setPaused(false); }
    }
  });

  window.addEventListener('pagehide', function () { A.cancel(); });

  var resizeT = null;
  function onResize() {
    setVhUnit();
    measure();
    // 重新按航道摆放现有小船（船的大小也会随河道高度变化）
    state.ships.forEach(function (s) {
      s.w = s.el.offsetWidth;
      s.h = s.el.offsetHeight;
      var lane = Math.min(s.lane, laneY.length - 1);
      s.y = Math.max(riverTop + 2, Math.min(riverTop + riverH - s.h - 2, laneY[lane] - s.h / 2));
      s.el.style.transform = 'translate3d(' + s.x.toFixed(1) + 'px,' + s.y.toFixed(1) + 'px,0)';
    });
    checkOrientation();
  }
  window.addEventListener('resize', function () {
    clearTimeout(resizeT);
    resizeT = setTimeout(onResize, 150);
  });
  window.addEventListener('orientationchange', function () {
    clearTimeout(resizeT);
    resizeT = setTimeout(onResize, 300);
  });

  // ---------- 启动 ----------
  function boot() {
    setVhUnit();
    loadCount();          // 上次选的字数（localStorage），没有就用 config.js 的默认值
    buildChips();
    loadModules();        // 上次选的汉字模块（localStorage），没有就默认模块一
    buildModChips();
    // 目标船的描金边提示默认关闭（所有人船长得一样，必须靠听读音认字）
    document.body.classList.toggle('hl', !!C.TARGET_HIGHLIGHT);
    A.init();
    measure();
    updateHud();
    checkOrientation();
    requestAnimationFrame(frame);

    // 语音可用性提示（等语音列表 / 本地音频清单加载完再判断）
    setTimeout(function () {
      if (A.hasLocalAudio()) return;             // 有预生成的神经网络语音，不用操心
      if (!A.supported) {
        showBanner('当前浏览器不支持语音朗读，游戏仍可正常玩（看字幕认字）；或运行 generate_audio.py 生成音频');
      } else if (!A.hasChineseVoice()) {
        showBanner('没有检测到中文语音：建议用 iPad Safari / Chrome，或在系统设置里安装中文语音包');
      }
    }, 1800);
  }

  boot();
})();
