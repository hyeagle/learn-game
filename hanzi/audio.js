/* 汉字帆船 - 朗读与音效
 *
 * 让声音自然的几个关键处理：
 *   1. 优先播放 audio/ 里预生成的**微软神经网络语音**（generate_audio.py 生成），
 *      比浏览器自带的系统语音自然得多；没有就用浏览器语音
 *   2. 「一口气读整句」：把 字 + 词1 + 词2 合成一句话交给语音引擎，语调连贯不生硬；
 *      再用 onboundary 事件反推读到第几段来同步字幕高亮（引擎不支持时自动降级为分段朗读）
 *   3. 韵律微随机：每次朗读的语速/音调都带一点抖动；重读时自动放慢、音调抬高一点，
 *      听起来像老师在耐心地再念一遍，而不是机器复读
 *   4. 挑声音：按「神经网络/高级音 > 优质中文音 > 系统默认」打分挑选，并提供「换声音」按钮
 *   5. 音效用 Web Audio 合成：水花用白噪声、提示音用柔和双音、成功音带泛音（小木琴感）
 */
window.GameAudio = (function () {
  'use strict';

  var C = window.CONFIG;
  var synth = window.speechSynthesis;
  var supported = !!synth;
  var SEP = '，';   // 整句里的自然停顿（语音引擎读到逗号会自然换气）

  var allVoices = [];
  var zhVoices = [];        // 按「好听程度」排序后的中文语音
  var voiceIdx = 0;
  var voicesReady = false;
  var token = 0;
  var muted = false;
  var rate = C.SPEECH_RATE;
  var boundaryWorks = null; // null=未探测；true=支持整句高亮；false=不支持（改用分段）

  // ---------- 语音挑选 ----------
  // 只要普通话（排除粤语 yue / zh-HK / zh-TW，孩子学的是普通话拼音）
  function isZh(v) {
    var lang = (v.lang || '').toLowerCase();
    var name = (v.name || '').toLowerCase();
    var all = name + ' ' + lang;
    if (/yue|粤|粵|cantonese/.test(all)) return false;
    if (/^zh\b|^zh[-_]/.test(lang)) {
      if (/hk|tw|hant/.test(lang) && !/cn|hans/.test(lang)) return false;
      return true;
    }
    return /zh[-_]?(cn|hans|sg)|chinese|普通话|中文/.test(all);
  }

  function scoreVoice(v) {
    var n = (v.name || '').toLowerCase();
    var s = 0;
    var pref = C.PREFERRED_VOICES || [];
    for (var i = 0; i < pref.length; i++) {
      if (n.indexOf(String(pref[i]).toLowerCase()) >= 0) s += 200 - i * 10;
    }
    if (/neural|premium|enhanced|natural|高级|增强|siri/.test(n)) s += 60;
    if (/tingting|meijia|sinji|ting-ting/.test(n)) s += 45;
    if (/xiaoxiao|xiaoyi|yunxi|yunyang|yunye|xiaohan|xiaomeng|huihui|yaoyao/.test(n)) s += 40;
    if (/普通话|mandarin|zh[-_]?cn/.test((v.lang || '').toLowerCase() + n)) s += 30;
    if (/google/.test(n)) s += 20;
    if (v.localService) s += 10;
    return s;
  }

  function refreshVoices() {
    if (!supported) return false;
    var list = [];
    try { list = synth.getVoices() || []; } catch (e) { list = []; }
    if (!list.length) return false;
    allVoices = list;
    zhVoices = list.filter(isZh).sort(function (a, b) { return scoreVoice(b) - scoreVoice(a); });
    if (!zhVoices.length) zhVoices = list.slice();

    var saved = null;
    try { saved = localStorage.getItem('hanzi_ship_voice'); } catch (e) {}
    if (saved) {
      for (var i = 0; i < zhVoices.length; i++) {
        if (zhVoices[i].name === saved) { voiceIdx = i; break; }
      }
    }
    if (voiceIdx >= zhVoices.length) voiceIdx = 0;
    voicesReady = true;
    return true;
  }

  // ---------- 离线神经网络音频（可选，由 generate_audio.py 生成） ----------
  var manifest = null;
  var player = null;      // 全站共用一个 <audio>，iOS 才能一直被允许播放
  var playSeq = 0;

  function getPlayer() {
    if (player) return player;
    player = new Audio();
    player.preload = 'auto';
    player.setAttribute('playsinline', '');
    return player;
  }

  // 一小段「真静音」的 wav：用于在用户手势里先播一次，解锁 iOS 的音频播放权限
  function silentWav() {
    try {
      var sr = 8000, n = 400, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
      function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
      str(0, 'RIFF'); v.setUint32(4, 36 + n, true); str(8, 'WAVEfmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, sr, true); v.setUint32(28, sr, true);
      v.setUint16(32, 1, true); v.setUint16(34, 8, true);
      str(36, 'data'); v.setUint32(40, n, true);
      for (var i = 0; i < n; i++) v.setUint8(44 + i, 128);   // 8bit 静音
      return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    } catch (e) { return null; }
  }

  function blessPlayer() {
    var a = getPlayer();
    var s = silentWav();
    if (!s) return;
    try {
      a.onended = function () { a.onended = null; };
      a.src = s;
      var p = a.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }

  function loadManifest() {
    if (typeof fetch !== 'function') return;
    try {
      fetch('audio/manifest.json', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { manifest = j || null; })
        .catch(function () { manifest = null; });
    } catch (e) { manifest = null; }
  }

  function init() {
    if (!supported) { voicesReady = true; }
    loadManifest();
    if (supported) {
      refreshVoices();
      try {
        if (synth.addEventListener) synth.addEventListener('voiceschanged', refreshVoices);
        else synth.onvoiceschanged = refreshVoices;
      } catch (e) {}
      var waited = 0;
      var t = setInterval(function () {
        waited += 200;
        if (refreshVoices() || waited > 2000) clearInterval(t);
      }, 200);
    }
  }

  function currentVoice() { return zhVoices[voiceIdx] || null; }
  function hasChineseVoice() { return zhVoices.length > 0 && isZh(zhVoices[0]); }
  function isReady() { return voicesReady; }
  function voiceCount() { return zhVoices.length; }
  function voiceName() { var v = currentVoice(); return v ? shortName(v.name) : '系统默认'; }
  // 把「Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)」压成「Xiaoxiao」，免得按钮被撑爆
  function shortName(n) {
    var s = String(n).split(/\s+[-–—]\s+/)[0];            // 只取「 - 」前面的部分
    s = s.replace(/[（(][^（()）]*[）)]/g, '');              // 去掉所有括号内容
    s = s.replace(/^\s*(Microsoft|Google|Apple)\s+/i, '');  // 去掉厂商前缀
    s = s.replace(/\b(Online|Natural|Neural|Desktop|Mobile|Chinese|Mandarin|Simplified|Mainland|PRC)\b/gi, '');
    s = s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (s.length > 12) s = s.slice(0, 12).trim();
    return s || '系统默认';
  }

  function nextVoice() {
    if (!zhVoices.length) return '系统默认';
    voiceIdx = (voiceIdx + 1) % zhVoices.length;
    try { localStorage.setItem('hanzi_ship_voice', currentVoice().name); } catch (e) {}
    return shortName(currentVoice().name);
  }

  // ---------- Web Audio 音效 ----------
  var audioCtx = null;
  function ensureCtx() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch (e) { return null; }
  }

  function unlock() {
    ensureCtx();
    blessPlayer();          // iOS：在手势里先播一次静音，解锁 <audio> 播放权限
    if (!supported) return;
    try {
      // iOS 要求：第一次 speak() 必须在用户手势的同步调用栈里
      var u = new SpeechSynthesisUtterance('我们来认字吧');
      u.lang = 'zh-CN';
      u.rate = rate;
      u.pitch = C.SPEECH_PITCH;
      u.volume = muted ? 0 : 1;
      if (currentVoice()) u.voice = currentVoice();
      synth.speak(u);
    } catch (e) {}
  }

  // 单音（带一层泛音，像小木琴，比纯正弦好听）
  function tone(from, to, dur, vol, type, delaySec) {
    if (!C.SFX_ENABLED || muted) return;
    var ctx = ensureCtx();
    if (!ctx) return;
    try {
      var t0 = ctx.currentTime + (delaySec || 0);
      [[from, to, vol], [from * 2, to * 2, vol * 0.26]].forEach(function (p) {
        var osc = ctx.createOscillator();
        var g = ctx.createGain();
        osc.type = type || 'sine';
        osc.frequency.setValueAtTime(p[0], t0);
        osc.frequency.exponentialRampToValueAtTime(p[1], t0 + dur);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(p[2], t0 + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(t0); osc.stop(t0 + dur + 0.05);
      });
    } catch (e) {}
  }

  // 白噪声（水花声，比纯音自然得多）
  function noise(dur, vol, cutoff, delaySec) {
    if (!C.SFX_ENABLED || muted) return;
    var ctx = ensureCtx();
    if (!ctx) return;
    try {
      var len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      var buf = ctx.createBuffer(1, len, ctx.sampleRate);
      var d = buf.getChannelData(0);
      for (var i = 0; i < len; i++) {
        var k = 1 - i / len;
        d[i] = (Math.random() * 2 - 1) * k * k;
      }
      var src = ctx.createBufferSource(); src.buffer = buf;
      var f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff || 1000;
      var g = ctx.createGain(); g.gain.value = vol;
      src.connect(f); f.connect(g); g.connect(ctx.destination);
      src.start(ctx.currentTime + (delaySec || 0));
    } catch (e) {}
  }

  function sfxSuccess() {
    tone(523, 659, 0.18, 0.16, 'sine', 0);
    tone(659, 784, 0.18, 0.16, 'sine', 0.13);
    tone(784, 1047, 0.34, 0.13, 'sine', 0.26);
  }
  function sfxHint() {                      // 柔和的两声「嗯—嗯」，不刺耳
    tone(392, 349, 0.20, 0.10, 'sine', 0);
    tone(330, 294, 0.28, 0.09, 'sine', 0.16);
  }
  function sfxSink() {                      // 入水：闷响 + 白噪声水花
    tone(300, 120, 0.28, 0.12, 'triangle', 0);
    noise(0.45, 0.15, 1100, 0.02);
    noise(0.30, 0.07, 2400, 0.10);
  }

  // ---------- 朗读 ----------
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function makeUtterance(text, r, p) {
    var u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    u.rate = clamp(r, 0.4, 1.2);
    u.pitch = clamp(p, 0.6, 1.6);
    u.volume = 1;
    if (currentVoice()) u.voice = currentVoice();
    return u;
  }

  function speakOne(text, r, p) {
    return new Promise(function (resolve) {
      if (!supported || muted || !text) { resolve(); return; }
      var done = false;
      var u = makeUtterance(text, r, p);
      function fin() { if (!done) { done = true; resolve(); } }
      u.onend = fin; u.onerror = fin;
      try { synth.speak(u); } catch (e) { fin(); return; }
      setTimeout(fin, Math.max(2200, text.length * 900 + 1800));
    });
  }

  function silentLoop(texts, gaps, cb, my) {
    var i = 0;
    (function tick() {
      if (my !== token) return;
      if (cb.onPart) cb.onPart(i);
      i++;
      if (i >= texts.length) { if (cb.onDone) cb.onDone(); return; }
      setTimeout(tick, (gaps[i - 1] || 500) + 1200);
    })();
  }

  // 播放预生成的整句音频，按时间轴同步字幕高亮
  function playEntry(entry, gaps, cb, my) {
    var file = typeof entry === 'string' ? entry : entry.file;
    var tl = (entry && entry.timeline) || null;
    var a = getPlayer();
    var seq = ++playSeq;
    var finished = false, lastIdx = -1;

    function fin() {
      if (finished || seq !== playSeq) return;
      finished = true;
      delay(gaps[gaps.length - 1] || 800).then(function () {
        if (my !== token) return;
        if (cb.onDone) cb.onDone();
      });
    }
    function sync() {
      if (finished || seq !== playSeq || my !== token) return;
      var t = a.currentTime, idx = 0;
      for (var i = 0; i < tl.length; i++) { if (t + 0.02 >= tl[i]) idx = i; }
      if (idx !== lastIdx) { lastIdx = idx; if (cb.onPart) cb.onPart(idx); }
      requestAnimationFrame(sync);
    }

    a.onended = fin;
    a.onerror = fin;
    a.src = file;
    try { a.currentTime = 0; } catch (e) {}
    if (cb.onPart) cb.onPart(0);
    if (tl) requestAnimationFrame(sync);
    var p = a.play();
    if (p && p.catch) p.catch(fin);
    setTimeout(fin, 12000);
  }

  // 播放预生成的分段音频（没有整句文件时的兜底），同样复用同一个 <audio>
  function playParts(files, gaps, cb, my) {
    var a = getPlayer();
    (function step(i) {
      if (my !== token) return;
      if (i >= files.length) {
        delay(gaps[gaps.length - 1] || 800).then(function () {
          if (my !== token) return;
          if (cb.onDone) cb.onDone();
        });
        return;
      }
      if (cb.onPart) cb.onPart(i);
      var seq = ++playSeq, done = false;
      function fin() {
        if (done || seq !== playSeq) return;
        done = true;
        delay(gaps[i] || 500).then(function () { if (my === token) step(i + 1); });
      }
      a.onended = fin;
      a.onerror = fin;
      a.src = files[i];
      try { a.currentTime = 0; } catch (e) {}
      var p = a.play();
      if (p && p.catch) p.catch(fin);
      setTimeout(fin, 8000);
    })(0);
  }

  /* texts: ["日","日出","红日"]  gaps:[700,600,1000]
   * cb: { onPart(i), onDone() }  opts: { repeat: 第几遍 }
   */
  function speak(texts, gaps, cb, opts) {
    var my = ++token;
    cb = cb || {};
    opts = opts || {};
    var repeat = opts.repeat || 0;

    // 韵律：重读时自动放慢一点、音调抬高一点，并加微小随机，避免机器复读感
    var r = rate * (repeat === 0 ? 1 : Math.max(0.88, 1 - repeat * 0.04))
          + (Math.random() * 0.06 - 0.03);
    var p = C.SPEECH_PITCH + (repeat === 0 ? 0 : Math.min(0.08, repeat * 0.025))
          + (Math.random() * 0.05 - 0.025);

    if (!muted && manifest) {
      var key = texts.join(SEP);
      var entry = manifest[key];
      if (entry) { playEntry(entry, gaps, cb, my); return; }
      var files = [];
      for (var i = 0; i < texts.length; i++) {
        if (!manifest[texts[i]]) { files = null; break; }
        files.push(manifest[texts[i]]);
      }
      if (files) { playParts(files, gaps, cb, my); return; }
    }

    if (!supported || muted) { silentLoop(texts, gaps, cb, my); return; }
    if (C.PHRASE_MODE && boundaryWorks !== false) speakPhrase(texts, gaps, cb, my, r, p);
    else speakParts(texts, gaps, cb, my, r, p);
  }

  // 一口气读整句：语调连贯；用 onboundary 反推高亮位置
  function speakPhrase(texts, gaps, cb, my, r, p) {
    var offsets = [], pos = 0, i;
    for (i = 0; i < texts.length; i++) { offsets.push(pos); pos += texts[i].length + SEP.length; }
    var joined = texts.join(SEP);
    var u = makeUtterance(joined, r, p);
    var got = 0, ended = false;

    function after() {
      if (ended || my !== token) return;
      ended = true;
      delay(gaps[gaps.length - 1] || 800).then(function () {
        if (my !== token) return;
        if (cb.onDone) cb.onDone();
      });
    }
    u.onboundary = function (e) {
      got++;
      boundaryWorks = true;
      var idx = 0;
      for (var k = 0; k < offsets.length; k++) {
        if (typeof e.charIndex === 'number' && e.charIndex >= offsets[k]) idx = k;
      }
      if (cb.onPart) cb.onPart(idx);
    };
    u.onend = function () { if (got === 0) boundaryWorks = false; after(); };
    u.onerror = after;
    if (cb.onPart) cb.onPart(0);
    try { synth.speak(u); } catch (e) { after(); }
    setTimeout(after, Math.max(3200, joined.length * 900 + 3200));
  }

  // 降级：分段朗读（高亮精确；单字慢一点、音调高一点，词组顺畅，末词收尾降一点）
  function speakParts(texts, gaps, cb, my, r, p) {
    (function step(i) {
      if (my !== token) return;
      if (i >= texts.length) {
        delay(gaps[gaps.length - 1] || 800).then(function () {
          if (my !== token) return;
          if (cb.onDone) cb.onDone();
        });
        return;
      }
      if (cb.onPart) cb.onPart(i);
      var rr = r * (i === 0 ? 0.92 : 1.02);
      var pp = p + (i === 0 ? 0.04 : (i === texts.length - 1 ? -0.02 : 0));
      speakOne(texts[i], rr, pp).then(function () {
        if (my !== token) return;
        delay(gaps[i] || 500).then(function () {
          if (my !== token) return;
          step(i + 1);
        });
      });
    })(0);
  }

  function cancel() {
    token++;
    playSeq++;
    if (player) { try { player.pause(); player.currentTime = 0; } catch (e) {} }
    if (supported) { try { synth.cancel(); } catch (e) {} }
  }

  function setMuted(m) { muted = !!m; if (muted) cancel(); }
  function isMuted() { return muted; }
  function setRate(v) { rate = v; }
  function hasLocalAudio() { return !!(manifest && Object.keys(manifest).length); }

  return {
    init: init, unlock: unlock, speak: speak, cancel: cancel,
    hasChineseVoice: hasChineseVoice, isReady: isReady, hasLocalAudio: hasLocalAudio,
    voiceCount: voiceCount, voiceName: voiceName, nextVoice: nextVoice,
    sfxSuccess: sfxSuccess, sfxHint: sfxHint, sfxSink: sfxSink,
    setMuted: setMuted, isMuted: isMuted, setRate: setRate,
    supported: supported
  };
})();
