/* 数学方块 - 朗读与音效
 *
 * 结构和识字游戏的 audio.js 同源，但按数学游戏的需要做了裁剪：
 *   1. 优先播放 audio/ 里预生成的微软神经网络语音（generate_math_audio.py 生成），
 *      没有就用浏览器语音兜底
 *   2. 数学一次只读一整句（题面或解答），没有分段/字幕同步的需求
 *   3. 韵律微随机：重复读题时自动放慢一点、音调抬高一点，像老师在耐心地再念一遍
 *   4. 挑声音：按「神经网络/高级音 > 优质中文音 > 系统默认」打分挑选，可切换
 *   5. 音效用 Web Audio 合成（成功音带泛音，像小木琴）
 */
window.GameAudio = (function () {
  'use strict';

  var C = window.CONFIG;
  var synth = window.speechSynthesis;
  var supported = !!synth;

  var allVoices = [];
  var zhVoices = [];        // 按「好听程度」排序后的中文语音
  var voiceIdx = 0;
  var voicesReady = false;
  var token = 0;
  var muted = false;
  var rate = C.SPEECH_RATE;

  // 和识字游戏共用同一个声音偏好：在一边挑好声音，另一边也跟着换
  var VOICE_KEY = 'hanzi_ship_voice';

  // ---------- 语音挑选 ----------
  // 只要普通话（排除粤语 yue / zh-HK / zh-TW）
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
    try { saved = localStorage.getItem(VOICE_KEY); } catch (e) {}
    if (saved) {
      for (var i = 0; i < zhVoices.length; i++) {
        if (zhVoices[i].name === saved) { voiceIdx = i; break; }
      }
    }
    if (voiceIdx >= zhVoices.length) voiceIdx = 0;
    voicesReady = true;
    return true;
  }

  // ---------- 离线神经网络音频（由 generate_math_audio.py 生成） ----------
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
    try { localStorage.setItem(VOICE_KEY, currentVoice().name); } catch (e) {}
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
      var u = new SpeechSynthesisUtterance('我们来算数吧');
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

  function sfxSuccess() {
    tone(523, 659, 0.18, 0.16, 'sine', 0);
    tone(659, 784, 0.18, 0.16, 'sine', 0.13);
    tone(784, 1047, 0.34, 0.13, 'sine', 0.26);
  }
  function sfxHint() {                      // 柔和的两声「嗯—嗯」，不刺耳
    tone(392, 349, 0.20, 0.10, 'sine', 0);
    tone(330, 294, 0.28, 0.09, 'sine', 0.16);
  }
  function sfxPop() {                       // 方块合拢 / 分开时的一声轻响
    tone(330, 520, 0.12, 0.10, 'triangle', 0);
  }

  // ---------- 朗读 ----------
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* 读一句话。opts: { repeat: 第几遍, onDone: 读完了 }
   * 优先用预生成的神经网络音频；没有就用浏览器语音。
   */
  function speak(text, opts) {
    opts = opts || {};
    var my = ++token;
    var repeat = opts.repeat || 0;
    var done = false;
    function fin() {
      if (done || my !== token) return;
      done = true;
      if (opts.onDone) opts.onDone();
    }

    if (!text) { fin(); return; }

    if (!muted && manifest && manifest[text]) {
      var a = getPlayer();
      var seq = ++playSeq;
      a.onended = fin;
      a.onerror = fin;
      a.src = manifest[text].file;
      try { a.currentTime = 0; } catch (e) {}
      var p = a.play();
      if (p && p.catch) p.catch(function () {
        // 本地音频播不了（比如还没解锁）就退回浏览器语音
        speakWithSynth(text, repeat, fin, my);
      });
      setTimeout(function () { if (seq === playSeq) fin(); }, 12000);
      return;
    }

    if (!supported || muted) { setTimeout(fin, 900); return; }
    speakWithSynth(text, repeat, fin, my);
  }

  function speakWithSynth(text, repeat, fin, my) {
    // 韵律：重读时自动放慢一点、音调抬高一点，并加微小随机，避免机器复读感
    var r = rate * (repeat === 0 ? 1 : Math.max(0.88, 1 - repeat * 0.04))
          + (Math.random() * 0.06 - 0.03);
    var p = C.SPEECH_PITCH + (repeat === 0 ? 0 : Math.min(0.08, repeat * 0.025))
          + (Math.random() * 0.05 - 0.025);
    var u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    u.rate = clamp(r, 0.4, 1.2);
    u.pitch = clamp(p, 0.6, 1.6);
    u.volume = 1;
    if (currentVoice()) u.voice = currentVoice();
    u.onend = fin;
    u.onerror = fin;
    try { synth.speak(u); } catch (e) { fin(); return; }
    setTimeout(fin, Math.max(2600, text.length * 700 + 2600));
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
    hasChineseVoice: hasChineseVoice, hasLocalAudio: hasLocalAudio,
    voiceName: voiceName, nextVoice: nextVoice,
    sfxSuccess: sfxSuccess, sfxHint: sfxHint, sfxPop: sfxPop,
    setMuted: setMuted, isMuted: isMuted, setRate: setRate,
    supported: supported
  };
})();
