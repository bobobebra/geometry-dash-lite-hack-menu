/*
 * ============================================================================
 *  GEOMETRY LITE — CHEAT MENU  (paste-in console snippet)
 *  For https://geometrylitepc.net  (game frame: /data/html5/play.html)
 * ----------------------------------------------------------------------------
 *  HOW TO USE
 *    1. Open https://geometrylitepc.net and click "Play now" so the game loads.
 *    2. Press F12 -> Console, paste this whole file, press Enter.
 *    3. The game restarts inside its frame with the cheats armed and a small
 *       draggable panel appears in the top-right corner of the game.
 *
 *  CHEATS
 *    - God Mode (No Death):  in-memory wasm guard on the death routines
 *    - Time Warp:            0.25x - 3.00x game speed, live
 *    - Unlock Everything:    rewrites the save (levels 100%, all icons,
 *                            achievements, stars/stats) then reloads
 *    - Restore Original Save (backup is taken automatically before first edit)
 *    - Reload Game:          restarts the frame with cheats re-applied
 *
 *  Everything runs locally in your browser. No data leaves the page.
 * ============================================================================
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------------
   *  PATCH TABLE
   *  funcIndex = WebAssembly function index (imported functions included).
   *  toggle    = which cheat switch drives the injected guard.
   *  (filled in from the Il2CppDumper / wasm analysis below)
   * ---------------------------------------------------------------------- */
  var PATCHES = [
    // EventsConfig.OnGameover() — raises GameoverEvent; guarded -> returns immediately while God Mode is on.
    // (called by the hazard trigger handlers 33485 / 33401 on spike contact)
    { funcIndex: 52212, returnType: 'void', label: 'EventsConfig.OnGameover', toggle: 'god' }
  ];

  var BUILD_BASE = 'https://rawcdn.githack.com/genizy/google-class/main/gdlite/';

  /* ========================================================================
   *  1. WASM BINARY PATCHER  (serialised into the game frame, see launcher)
   * ====================================================================== */
  function glcWasmFactory() {
    'use strict';
    function readU32(b, st) {
      var r = 0, s = 0, x, n = 0;
      do {
        if (st.i >= b.length) throw new Error('leb eof');
        x = b[st.i++];
        r = (r | ((x & 127) << s)) >>> 0;
        s += 7; n++;
      } while ((x & 128) !== 0 && n < 6);
      return r >>> 0;
    }
    function lebU(v) {
      var out = []; v = v >>> 0;
      do { var byte = v & 127; v >>>= 7; if (v) byte |= 128; out.push(byte); } while (v);
      return out;
    }
    function strBytes(s) {
      var out = [];
      for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); if (c < 128) out.push(c); else throw new Error('non-ascii name'); }
      return out;
    }
    function readLimits(b, st) { var flags = readU32(b, st); readU32(b, st); if (flags & 1) readU32(b, st); }

    function parseSections(b) {
      if (b[0] !== 0 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) throw new Error('not a wasm module');
      var secs = [], p = 8;
      while (p < b.length) {
        var id = b[p]; var st = { i: p + 1 }; var size = readU32(b, st); var payloadStart = st.i;
        if (payloadStart + size > b.length) throw new Error('section overrun id ' + id);
        secs.push({ id: id, idOff: p, payloadStart: payloadStart, payloadEnd: payloadStart + size, end: payloadStart + size, size: size });
        p = payloadStart + size;
      }
      return secs;
    }
    function parseImports(b, sec) {
      var res = { funcTypes: [], tables: 0, memories: 0, globals: [], entries: [] };
      if (!sec) return res;
      var st = { i: sec.payloadStart }; var n = readU32(b, st);
      for (var k = 0; k < n; k++) {
        var ml = readU32(b, st), mod = ''; for (var i = 0; i < ml; i++) mod += String.fromCharCode(b[st.i++]);
        var nl = readU32(b, st), fld = ''; for (var j = 0; j < nl; j++) fld += String.fromCharCode(b[st.i++]);
        var kind = b[st.i++]; var e = { mod: mod, field: fld, kind: kind };
        if (kind === 0) { e.typeIdx = readU32(b, st); res.funcTypes.push(e.typeIdx); }
        else if (kind === 1) { e.elemType = b[st.i++]; readLimits(b, st); res.tables++; }
        else if (kind === 2) { readLimits(b, st); res.memories++; }
        else if (kind === 3) { e.valtype = b[st.i++]; e.mut = b[st.i++]; res.globals.push(e); }
        else throw new Error('bad import kind ' + kind);
        res.entries.push(e);
      }
      return res;
    }
    function parseCode(b, codeSec) {
      var st = { i: codeSec.payloadStart }; var n = readU32(b, st); var out = [];
      for (var k = 0; k < n; k++) {
        var size = readU32(b, st); var bodyStart = st.i; var bodyEnd = bodyStart + size;
        if (bodyEnd > codeSec.payloadEnd) throw new Error('code entry overrun ' + k);
        var cnt = readU32(b, st);
        for (var g = 0; g < cnt; g++) { readU32(b, st); st.i++; }
        out.push({ start: bodyStart, localsEnd: st.i, bodyEnd: bodyEnd, size: size });
        st.i = bodyEnd;
      }
      if (st.i !== codeSec.payloadEnd) throw new Error('code section length mismatch');
      return out;
    }
    function guardBytes(globalIdx, returnType) {
      var body = [0x23].concat(lebU(globalIdx));
      body.push(0x04, 0x40);
      switch (returnType || 'void') {
        case 'void': break;
        case 'i32': body.push(0x41, 0x00); break;
        case 'i64': body.push(0x42, 0x00); break;
        case 'f32': body.push(0x43, 0, 0, 0, 0); break;
        case 'f64': body.push(0x44, 0, 0, 0, 0, 0, 0, 0, 0); break;
        default: throw new Error('unknown returnType ' + returnType);
      }
      body.push(0x0f, 0x0b);
      return body;
    }
    function lebS(v) {
      var out = []; v = v | 0; var more = true;
      while (more) {
        var byte = v & 127; v >>= 7;
        if ((v === 0 && (byte & 64) === 0) || (v === -1 && (byte & 64) !== 0)) more = false; else byte |= 128;
        out.push(byte);
      }
      return out;
    }
    // Inserts `i32.const (magic + funcIndex); call importIdx` at the start of each listed function.
    function instrumentWasm(input, opts) {
      var b = input instanceof Uint8Array ? input : new Uint8Array(input);
      if (!opts || !opts.targets || !opts.targets.length) return b;
      var secs = parseSections(b), byId = {};
      secs.forEach(function (s) { (byId[s.id] = byId[s.id] || []).push(s); });
      var importSec = byId[2] && byId[2][0], codeSec = byId[10] && byId[10][0], exportSec = byId[7] && byId[7][0];
      if (!codeSec || !exportSec) throw new Error('missing code/export section');
      var imports = parseImports(b, importSec), numImportedFuncs = imports.funcTypes.length, code = parseCode(b, codeSec);
      var magic = (opts.magic >>> 0) || 0x474C0000, targets = {}, t, d;
      for (t = 0; t < opts.targets.length; t++) { d = opts.targets[t] - numImportedFuncs; if (d >= 0 && d < code.length) targets[d] = opts.targets[t]; }
      function traceBytes(funcIdx) {
        var out = [0x41].concat(lebS((magic + (funcIdx & 0xffff)) | 0), [0x10], lebU(opts.importIdx));
        if (opts.hasResult) out.push(0x1a);
        return out;
      }
      var total = lebU(code.length).length, i;
      for (i = 0; i < code.length; i++) {
        var a1 = targets[i] !== undefined ? traceBytes(targets[i]).length : 0;
        total += lebU(code[i].size + a1).length + code[i].size + a1;
      }
      var cp = new Uint8Array(total), q = 0, cnt = lebU(code.length);
      for (i = 0; i < cnt.length; i++) cp[q++] = cnt[i];
      for (i = 0; i < code.length; i++) {
        var c = code[i], tb = targets[i] !== undefined ? traceBytes(targets[i]) : null, sz = lebU(c.size + (tb ? tb.length : 0));
        for (var k = 0; k < sz.length; k++) cp[q++] = sz[k];
        if (tb) {
          cp.set(b.subarray(c.start, c.localsEnd), q); q += (c.localsEnd - c.start);
          cp.set(tb, q); q += tb.length;
          cp.set(b.subarray(c.localsEnd, c.bodyEnd), q); q += (c.bodyEnd - c.localsEnd);
        } else { cp.set(b.subarray(c.start, c.bodyEnd), q); q += c.size; }
      }
      if (q !== total) throw new Error('internal instrument size mismatch');
      var totalLen = 8, sc;
      for (i = 0; i < secs.length; i++) { sc = secs[i]; totalLen += (sc.id === 10) ? lebU(10).length + lebU(cp.length).length + cp.length : (sc.end - sc.idOff); }
      var out = new Uint8Array(totalLen), op = 0;
      for (i = 0; i < 8; i++) out[op++] = b[i];
      for (i = 0; i < secs.length; i++) {
        sc = secs[i];
        if (sc.id === 10) {
          var h1 = lebU(10), h2 = lebU(cp.length);
          for (var x1 = 0; x1 < h1.length; x1++) out[op++] = h1[x1];
          for (var x2 = 0; x2 < h2.length; x2++) out[op++] = h2[x2];
          out.set(cp, op); op += cp.length;
        } else { out.set(b.subarray(sc.idOff, sc.end), op); op += sc.end - sc.idOff; }
      }
      if (op !== totalLen) throw new Error('internal instrument assemble mismatch');
      return out;
    }

    function patchWasm(input, patches, options) {
      options = options || {};
      var prefix = options.exportPrefix || '__glc_g';
      var b = input instanceof Uint8Array ? input : new Uint8Array(input);
      if (!patches || patches.length === 0) return { bytes: b, globals: [] };
      var secs = parseSections(b);
      var byId = {};
      secs.forEach(function (s) { (byId[s.id] = byId[s.id] || []).push(s); });
      var importSec = byId[2] && byId[2][0], codeSec = byId[10] && byId[10][0], globalSec = byId[6] && byId[6][0], exportSec = byId[7] && byId[7][0];
      if (!codeSec || !exportSec) throw new Error('missing code/export section');
      var imports = parseImports(b, importSec);
      var numImportedFuncs = imports.funcTypes.length;
      var numImportedGlobals = imports.globals.length;
      var numDefinedGlobals = 0;
      if (globalSec) { var gst = { i: globalSec.payloadStart }; numDefinedGlobals = readU32(b, gst); }
      var firstNewGlobal = numImportedGlobals + numDefinedGlobals;
      var code = parseCode(b, codeSec);

      var guardsFor = {}, globals = [];
      for (var pi = 0; pi < patches.length; pi++) {
        var p = patches[pi];
        var d = p.funcIndex - numImportedFuncs;
        if (d < 0 || d >= code.length) throw new Error('funcIndex ' + p.funcIndex + ' outside function index space');
        var gIdx = firstNewGlobal + pi, name = prefix + pi;
        (guardsFor[d] = guardsFor[d] || []).push(guardBytes(gIdx, p.returnType));
        globals.push({ name: name, index: gIdx, funcIndex: p.funcIndex, returnType: p.returnType || 'void', label: p.label || '', toggle: p.toggle || '' });
      }

      // rebuild code section payload
      var totalCode = lebU(code.length).length;
      for (var i1 = 0; i1 < code.length; i1++) {
        var ex1 = 0, gs1 = guardsFor[i1];
        if (gs1) for (var q1 = 0; q1 < gs1.length; q1++) ex1 += gs1[q1].length;
        totalCode += lebU(code[i1].size + ex1).length + code[i1].size + ex1;
      }
      var codePayload = new Uint8Array(totalCode), cp = 0;
      var nb0 = lebU(code.length); for (var z0 = 0; z0 < nb0.length; z0++) codePayload[cp++] = nb0[z0];
      for (var i2 = 0; i2 < code.length; i2++) {
        var c = code[i2], gs = guardsFor[i2], add = 0;
        if (gs) for (var q2 = 0; q2 < gs.length; q2++) add += gs[q2].length;
        var nb = lebU(c.size + add); for (var z1 = 0; z1 < nb.length; z1++) codePayload[cp++] = nb[z1];
        if (gs) {
          codePayload.set(b.subarray(c.start, c.localsEnd), cp); cp += (c.localsEnd - c.start);
          for (var q3 = 0; q3 < gs.length; q3++) { codePayload.set(gs[q3], cp); cp += gs[q3].length; }
          codePayload.set(b.subarray(c.localsEnd, c.bodyEnd), cp); cp += (c.bodyEnd - c.localsEnd);
        } else { codePayload.set(b.subarray(c.start, c.bodyEnd), cp); cp += c.size; }
      }
      if (cp !== totalCode) throw new Error('internal code payload mismatch');

      // globals (append mutable i32, init 0)
      var globalPayload = [];
      if (globalSec) {
        var oldP = b.subarray(globalSec.payloadStart, globalSec.payloadEnd), tmp = { i: 0 }, oldCount = readU32(oldP, tmp), cg = lebU(oldCount + patches.length);
        for (var gi = 0; gi < cg.length; gi++) globalPayload.push(cg[gi]);
        for (var gj = tmp.i; gj < oldP.length; gj++) globalPayload.push(oldP[gj]);
      } else { globalPayload = lebU(patches.length); }
      for (var pk = 0; pk < patches.length; pk++) globalPayload.push(0x7f, 0x01, 0x41, 0x00, 0x0b);

      // exports (append global exports)
      var expOrig = b.subarray(exportSec.payloadStart, exportSec.payloadEnd), est = { i: 0 }, expCount = readU32(expOrig, est);
      var expPayload = lebU(expCount + globals.length);
      for (var ej = est.i; ej < expOrig.length; ej++) expPayload.push(expOrig[ej]);
      for (var g2 = 0; g2 < globals.length; g2++) {
        var nm = strBytes(globals[g2].name);
        expPayload = expPayload.concat(lebU(nm.length), nm, [0x03], lebU(globals[g2].index));
      }

      // assemble
      var total = 8;
      for (var s1 = 0; s1 < secs.length; s1++) {
        var sc1 = secs[s1];
        if (sc1.id === 10) total += lebU(10).length + lebU(codePayload.length).length + codePayload.length;
        else if (sc1.id === 6) total += lebU(6).length + lebU(globalPayload.length).length + globalPayload.length;
        else if (sc1.id === 7) total += lebU(7).length + lebU(expPayload.length).length + expPayload.length;
        else total += sc1.end - sc1.idOff;
      }
      var out = new Uint8Array(total), op = 0, k;
      for (k = 0; k < 8; k++) out[op++] = b[k];
      function put(arr) { for (var ii = 0; ii < arr.length; ii++) out[op++] = arr[ii]; }
      for (var s2 = 0; s2 < secs.length; s2++) {
        var sc = secs[s2];
        if (sc.id === 10) { put(lebU(10)); put(lebU(codePayload.length)); out.set(codePayload, op); op += codePayload.length; }
        else if (sc.id === 6) { put(lebU(6)); put(lebU(globalPayload.length)); put(globalPayload); }
        else if (sc.id === 7) { put(lebU(7)); put(lebU(expPayload.length)); put(expPayload); }
        else { out.set(b.subarray(sc.idOff, sc.end), op); op += sc.end - sc.idOff; }
      }
      if (op !== total) throw new Error('internal size mismatch');
      return { bytes: out, globals: globals };
    }

    return { patchWasm: patchWasm, instrumentWasm: instrumentWasm, parseSections: parseSections, parseImports: parseImports, parseCode: parseCode };
  }

  /* ========================================================================
   *  2. BOOT  (runs inside the game window after the frame document is rewritten)
   * ====================================================================== */
  function glcBoot(cfg) {
    'use strict';
    var win = window, doc = document;
    var STORE_KEY = '__glc_settings_v1', BACKUP_KEY = '__glc_prefs_backup_v1', PENDING_KEY = '__glc_prefs_pending_v1';
    var state = {
      god: true, speed: 1,
      patched: false, patchError: '', patchCount: 0,
      patchGlobals: [], gi: null, ready: false, loadingPct: 0,
      toast: '', toastType: '', toastUntil: 0
    };
    try {
      var saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      if (typeof saved.god === 'boolean') state.god = saved.god;
      if (typeof saved.speed === 'number' && saved.speed >= 0.1 && saved.speed <= 5) state.speed = saved.speed;
    } catch (e) { }
    function saveSettings() { try { localStorage.setItem(STORE_KEY, JSON.stringify({ god: state.god, speed: state.speed })); } catch (e) { } }
    win.__GLC = state;

    function toast(msg, type, ms) { state.toast = msg; state.toastType = type || ''; state.toastUntil = Date.now() + (ms || 4000); refreshUI(); }

    /* ---------------- clock scaling (Time Warp) ---------------- */
    (function installClock() {
      var realPerf = performance.now.bind(performance);
      var pVirt = realPerf(), pReal = pVirt;
      function vPerfNow() { var r = realPerf(); pVirt += (r - pReal) * state.speed; pReal = r; return pVirt; }
      try { Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: vPerfNow }); } catch (e) { try { performance.now = vPerfNow; } catch (e2) { } }
      var realDate = Date.now.bind(Date);
      var dVirt = realDate(), dReal = dVirt;
      Date.now = function () { var r = realDate(); dVirt += (r - dReal) * state.speed; dReal = r; return Math.floor(dVirt); };
    })();

    /* ---------------- WebAssembly hooks ---------------- */
    var wasmTool = GLCW();
    var devTrace = null;
    try { devTrace = JSON.parse(localStorage.getItem('__glc_dev_trace') || 'null'); } catch (e) { devTrace = null; }
    var traceCfg = cfg.trace || devTrace || null;
    var patchState = { done: false, failed: false };
    function patchBytes(bytes) {
      if (patchState.done) return bytes;
      patchState.done = true;
      try {
        var view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        var res = wasmTool.patchWasm(view, cfg.patches || []);
        state.patchGlobals = res.globals || [];
        state.patched = true;
        state.patchCount = state.patchGlobals.length;
        console.log('[GLC] wasm ' + (state.patchCount ? 'patched: ' + state.patchGlobals.map(function (g) { return g.label + ' (func ' + g.funcIndex + ' -> ' + g.name + ')'; }).join(', ') : 'loaded (no binary patches configured)'));
        var outBytes = res.bytes;
        if (traceCfg) {
          var targets = [];
          for (var ti = traceCfg.lo; ti <= traceCfg.hi; ti++) targets.push(ti);
          outBytes = wasmTool.instrumentWasm(outBytes, { importIdx: traceCfg.importIdx, magic: traceCfg.magic, targets: targets, hasResult: !!traceCfg.hasResult });
          win.__glcTrace = win.__glcTrace || [];
          console.log('[GLC] DEV trace instrumentation on: funcs ' + traceCfg.lo + '..' + traceCfg.hi + ' via import #' + traceCfg.importIdx);
        }
        return outBytes;
      } catch (e) {
        patchState.failed = true;
        state.patchError = String((e && e.message) || e);
        console.error('[GLC] wasm patch failed:', e);
        return bytes;
      }
    }
    function installTraceHook(imports) {
      if (!traceCfg || !imports) return;
      var magic = traceCfg.magic >>> 0, field = traceCfg.field;
      var RING = traceCfg.ring || 4000000;
      var log = win.__glcTrace = win.__glcTrace || [];
      win.__glcTraceRing = RING;
      win.__glcTraceOrdered = function () {
        var w = win.__glcTraceW || 0, l = win.__glcTrace;
        return w ? l.slice(w).concat(l.slice(0, w)) : l.slice();
      };
      for (var m in imports) {
        var mod = imports[m];
        if (!mod || typeof mod !== 'object') continue;
        var orig = mod[field];
        if (typeof orig !== 'function' || orig.__glcTraceWrapped) continue;
        mod[field] = (function (origFn) {
          function glcTraceImport(x) {
            var v = ((x >>> 0) - magic) >>> 0;
            if (v < 0x10000) {
              if (log.length < RING) log.push(v);
              else { var w = win.__glcTraceW || 0; log[w] = v; win.__glcTraceW = (w + 1 >= RING) ? 0 : w + 1; }
              return;
            }
            return origFn.apply(this, arguments);
          }
          glcTraceImport.__glcTraceWrapped = true;
          return glcTraceImport;
        })(orig);
      }
    }
    var realInst = WebAssembly.instantiate.bind(WebAssembly);
    WebAssembly.instantiate = function (source, imports) {
      try {
        if (source && typeof source === 'object' && typeof source.byteLength === 'number') source = patchBytes(source);
        installTraceHook(imports);
      } catch (e) { console.error('[GLC]', e); }
      return realInst(source, imports);
    };
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      WebAssembly.instantiateStreaming = function (source, imports) {
        return Promise.resolve(source).then(function (resp) { return resp.arrayBuffer(); }).then(function (buf) { return WebAssembly.instantiate(patchBytes(buf), imports); });
      };
    }

    /* ---------------- flag binding ---------------- */
    function applyFlags() {
      var gi = state.gi || win.gameInstance;
      var a = gi && gi.Module && gi.Module.asm;
      if (!a) return false;
      if (!state.patchGlobals.length) { if (!state.ready) { state.ready = true; refreshUI(); } return true; }
      var found = 0, i, g, obj;
      for (i = 0; i < state.patchGlobals.length; i++) {
        g = state.patchGlobals[i]; obj = a[g.name];
        if (!obj) continue;
        found++;
        var want = state[g.toggle] ? 1 : 0;
        try { if (obj.value !== want) obj.value = want; } catch (e) { }
      }
      if (found === state.patchGlobals.length) {
        if (!state.ready) { state.ready = true; refreshUI(); }
        return true;
      }
      if (found === 0 && !state.patchError) { state.patchError = 'patched exports not found in module'; }
      return false;
    }
    setInterval(function () { applyFlags(); refreshUI(); }, 400);

    /* ---------------- save data (IndexedDB /idbfs PlayerPrefs) ---------------- */
    function b64FromBytes(bytes) {
      var s = '';
      for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(s);
    }
    function bytesFromB64(b64) {
      var s = atob(b64), out = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
      return out;
    }
    function prefsParse(b) {
      if (b.length < 17 || String.fromCharCode(b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]) !== 'UnityPrf') throw new Error('unexpected PlayerPrefs format');
      var entries = [], p = 16;
      while (p < b.length) {
        var klen = b[p++]; if (p + klen > b.length) throw new Error('prefs corrupt (key)');
        var key = ''; for (var i = 0; i < klen; i++) key += String.fromCharCode(b[p++]);
        if (b[p++] !== 0x80) throw new Error('prefs corrupt (marker)');
        var len = (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0; p += 4;
        if (p + len > b.length) throw new Error('prefs corrupt (value)');
        entries.push({ key: key, value: b.subarray(p, p + len) }); p += len;
      }
      return { header: b.subarray(0, 16), entries: entries };
    }
    function prefsSerialize(pr) {
      var size = 16, i, e;
      for (i = 0; i < pr.entries.length; i++) { e = pr.entries[i]; size += 1 + e.key.length + 5 + e.value.length; }
      var out = new Uint8Array(size), p = 16; out.set(pr.header, 0);
      for (i = 0; i < pr.entries.length; i++) {
        e = pr.entries[i];
        out[p++] = e.key.length; for (var j = 0; j < e.key.length; j++) out[p++] = e.key.charCodeAt(j);
        out[p++] = 0x80; out[p++] = e.value.length & 255; out[p++] = (e.value.length >>> 8) & 255; out[p++] = (e.value.length >>> 16) & 255; out[p++] = (e.value.length >>> 24) & 255;
        out.set(e.value, p); p += e.value.length;
      }
      return out;
    }
    function transformUnlock(contents) {
      var pr = prefsParse(contents), dec = new TextDecoder('utf-8'), enc = new TextEncoder(), map = {}, i;
      for (i = 0; i < pr.entries.length; i++) map[pr.entries[i].key] = i;
      function edit(key, fn) {
        if (map[key] === undefined) return;
        var e = pr.entries[map[key]], j = JSON.parse(dec.decode(e.value)), r = fn(j);
        e.value = enc.encode(JSON.stringify(r === undefined ? j : r));
      }
      edit('PLAYER_DATA', function (d) {
        var lv = d.leveldatas || [];
        for (var k = 0; k < lv.length; k++) {
          var L = lv[k];
          if (L.comingSoon) { L.unlock = false; L.normalMode = 0; L.practiceMode = 0; L.coin = 0; }
          else { L.unlock = true; L.normalMode = 100; L.practiceMode = 100; L.coin = 3; }
        }
        return d;
      });
      edit('GAME_DATA', function (d) {
        var want = { 'Total Jump': 250000, 'Total Attempts': 12345, 'Collected Stars': 9999, 'Collected Diamonds': 9999, 'Total Orbs Collected': 9999, 'Complete Levels': 14, 'Completed Demon Levels': 2, 'Completed Secret Coints': 42 };
        (d.starData || []).forEach(function (s) { if (want[s.name] !== undefined) s.parameter = want[s.name]; });
        return d;
      });
      edit('CHARACTER', function (d) {
        var set = {}, k, g;
        (d.unlock || []).forEach(function (id) { set[id] = true; });
        var groups = d._characters || [];
        for (g = 0; g < groups.length; g++) {
          var grp = groups[g], base = (grp.id | 0) * 100;
          for (k = 0; k < (grp.length | 0); k++) set[base + k] = true;
        }
        d.unlock = Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
        return d;
      });
      edit('ACHIEVEMENT_DATA', function (d) {
        (d.achievements || []).forEach(function (a) { if (typeof a.progress === 'number' && a.progress < 1) a.progress = 1; });
        return d;
      });
      return prefsSerialize(pr);
    }
    function withPrefs(mutator) {
      return new Promise(function (resolve, reject) {
        var req;
        try { req = indexedDB.open('/idbfs'); } catch (e) { reject(e); return; }
        req.onerror = function () { reject(req.error || new Error('indexedDB open failed')); };
        req.onsuccess = function () {
          var db = req.result;
          try {
            var tx = db.transaction('FILE_DATA', 'readwrite'), store = tx.objectStore('FILE_DATA');
            var keysReq = store.getAllKeys();
            keysReq.onerror = function () { reject(keysReq.error); };
            keysReq.onsuccess = function () {
              var keys = keysReq.result || [], pk = null, i;
              for (i = 0; i < keys.length; i++) if (typeof keys[i] === 'string' && /\/PlayerPrefs$/.test(keys[i])) { pk = keys[i]; break; }
              if (!pk) { reject(new Error('PlayerPrefs not found in /idbfs')); return; }
              var getReq = store.get(pk);
              getReq.onerror = function () { reject(getReq.error); };
              getReq.onsuccess = function () {
                var rec = getReq.result;
                if (!rec || !rec.contents) { reject(new Error('PlayerPrefs record is empty')); return; }
                var cur = rec.contents instanceof Uint8Array ? rec.contents : new Uint8Array(rec.contents);
                var next;
                try { next = mutator(cur, pk); } catch (e) { reject(e); return; }
                if (next) { rec.contents = next; var putReq = store.put(rec, pk); putReq.onerror = function () { reject(putReq.error); }; }
              };
            };
            tx.oncomplete = function () { try { db.close(); } catch (e) { } resolve(true); };
            tx.onerror = function () { try { db.close(); } catch (e) { } reject(tx.error || new Error('transaction error')); };
            tx.onabort = function () { try { db.close(); } catch (e) { } reject(tx.error || new Error('transaction aborted')); };
          } catch (e) { try { db.close(); } catch (e2) { } reject(e); }
        };
      });
    }
    // Called from the new document right before the game is instantiated:
    // if a save edit was queued it is written into /idbfs now, avoiding races with the old instance.
    function applyPendingPrefs() {
      var pending = null;
      try { pending = localStorage.getItem(PENDING_KEY); } catch (e) { }
      if (!pending) return Promise.resolve(false);
      try { localStorage.removeItem(PENDING_KEY); } catch (e) { }
      var bytes = bytesFromB64(pending);
      return withPrefs(function () { return bytes; }).then(function () { return true; }, function (e) { console.warn('[GLC] pending prefs write failed', e); return false; });
    }
    function queueSaveAndReload(newPrefsBytes, note) {
      try { localStorage.setItem(PENDING_KEY, b64FromBytes(newPrefsBytes)); toast(note || 'Save queued - reloading...', 'ok', 1500); } catch (e) { toast('Could not queue save: ' + e, 'bad'); return; }
      setTimeout(reloadSelf, 120);
    }
    function unlockEverything() {
      if (state.saveBusy) return;
      state.saveBusy = true; refreshUI();
      withPrefs(function (cur) {
        try { if (!localStorage.getItem(BACKUP_KEY)) localStorage.setItem(BACKUP_KEY, b64FromBytes(cur)); } catch (e) { }
        var next = transformUnlock(cur);
        state._pendingBytes = next;
        return null; // do not write yet: the new document writes it right before the game starts
      }).then(function () {
        state.saveBusy = false;
        if (!state._pendingBytes) throw new Error('no save produced');
        queueSaveAndReload(state._pendingBytes, 'Save hacked: everything unlocked. Reloading...');
      }).catch(function (e) { state.saveBusy = false; toast('Save edit failed: ' + ((e && e.message) || e), 'bad', 6000); });
    }
    function restoreSave() {
      if (state.saveBusy) return;
      var b64 = null;
      try { b64 = localStorage.getItem(BACKUP_KEY); } catch (e) { }
      if (!b64) { toast('No backup stored yet - nothing to restore.', 'warn'); return; }
      queueSaveAndReload(bytesFromB64(b64), 'Original save restored. Reloading...');
    }

    /* ---------------- game bootstrap ---------------- */
    var SELF_HTML = win.__glcHtml || '';
    function reloadSelf() {
      var html = win.__glcHtml || SELF_HTML;
      if (!html) { win.location.href = win.location.href; return; }
      try { doc.open(); doc.write(html); doc.close(); } catch (e) { console.error('[GLC] self reload failed', e); win.location.href = win.location.href; }
    }
    function loadScript(src, onload, onerror) {
      var s = doc.createElement('script'); s.src = src; s.async = false;
      s.onload = onload; s.onerror = onerror; doc.head.appendChild(s);
    }
    function startGame() {
      try {
        var progressSeen = false;
        var gi = win.UnityLoader.instantiate('gameContainer', 'Build/GeometryDashLite.json', {
          onProgress: function (instance, p) {
            state.loadingPct = Math.round((p || 0) * 100);
            var el = doc.getElementById('glc-loadpct'); if (el) el.textContent = state.loadingPct + '%';
            if (p >= 1) { progressSeen = true; }
          }
        });
        state.gi = gi; win.gameInstance = gi;
        state._progressSeen = function () { return progressSeen; };
      } catch (e) {
        console.error('[GLC] UnityLoader.instantiate failed', e);
        toast('Game start failed: ' + ((e && e.message) || e), 'bad', 10000);
      }
    }
    function bootGame() {
      applyPendingPrefs().then(function () {
        loadScript('Build/UnityLoader.js', function () {
          if (!win.UnityLoader) { toast('UnityLoader.js did not define UnityLoader', 'bad', 8000); return; }
          startGame();
        }, function () { toast('Could not load Build/UnityLoader.js', 'bad', 8000); });
      });
    }

    /* ---------------- UI ---------------- */
    var CSS = [
      '#glc-root{position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:"Segoe UI",system-ui,-apple-system,Roboto,sans-serif;color:#eef2f8;font-size:13px;line-height:1.35;-webkit-font-smoothing:antialiased;text-align:left}',
      '#glc-root *{box-sizing:border-box}',
      '#glc-panel{position:absolute;pointer-events:auto;top:14px;right:14px;width:296px;background:linear-gradient(180deg,rgba(21,24,35,.97),rgba(11,13,20,.97));border:1px solid rgba(255,255,255,.13);border-radius:14px;box-shadow:0 18px 46px rgba(0,0,0,.6),0 0 0 1px rgba(0,0,0,.45);overflow:hidden;user-select:none;backdrop-filter:blur(8px)}',
      '#glc-panel.glc-min{width:auto;min-width:224px}',
      '#glc-panel.glc-min .glc-body{display:none}',
      '#glc-panel.glc-min .glc-head{border-bottom:0}',
      '.glc-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 11px 10px 13px;cursor:grab;background:linear-gradient(90deg,rgba(140,255,58,.18),rgba(34,211,238,.10) 55%,rgba(255,255,255,0) 100%);border-bottom:1px solid rgba(255,255,255,.08)}',
      '.glc-head:active{cursor:grabbing}',
      '.glc-title{display:flex;align-items:center;gap:8px;font-weight:800;letter-spacing:.7px;font-size:12.5px;text-transform:uppercase;white-space:nowrap}',
      '.glc-dot{width:9px;height:9px;border-radius:50%;background:#8cff3a;box-shadow:0 0 10px #8cff3a;flex:none}',
      '.glc-sub{font-weight:600;color:#9fb2c8;font-size:10px;letter-spacing:.5px}',
      '.glc-minbtn{border:0;background:rgba(255,255,255,.09);color:#dfe8f5;width:25px;height:25px;border-radius:7px;cursor:pointer;font-size:15px;line-height:1;display:flex;align-items:center;justify-content:center;padding:0;flex:none}',
      '.glc-minbtn:hover{background:rgba(255,255,255,.18)}',
      '.glc-body{padding:10px 11px 11px;display:flex;flex-direction:column;gap:9px;max-height:calc(100vh - 86px);overflow-y:auto}',
      '.glc-sec{background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07);border-radius:11px;padding:9px 10px 10px;display:flex;flex-direction:column;gap:8px}',
      '.glc-sec-title{font-size:10px;font-weight:800;letter-spacing:1.2px;text-transform:uppercase;color:#8fa6c0}',
      '.glc-row{display:flex;align-items:center;justify-content:space-between;gap:10px}',
      '.glc-row-label{font-weight:600;font-size:13px;color:#eef2f8}',
      '.glc-row-label small{display:block;font-weight:500;font-size:10.5px;color:#8fa6c0;margin-top:1px}',
      '.glc-switch{appearance:none;-webkit-appearance:none;width:44px;height:25px;border-radius:999px;background:#2a3242;position:relative;cursor:pointer;outline:none;border:1px solid rgba(255,255,255,.12);transition:background .15s;margin:0;flex:none}',
      '.glc-switch::after{content:"";position:absolute;top:2px;left:2px;width:19px;height:19px;border-radius:50%;background:#cfd8e6;transition:left .15s,background .15s}',
      '.glc-switch:checked{background:#2f9e1f;border-color:rgba(140,255,58,.65)}',
      '.glc-switch:checked::after{left:21px;background:#b6ff5c}',
      '.glc-status{font-size:11px;color:#9fb2c8;min-height:14px}',
      '.glc-status.glc-ok{color:#8cff3a}.glc-status.glc-warn{color:#ffcf5c}.glc-status.glc-bad{color:#ff7b7b}',
      '.glc-val{font-weight:800;font-size:13px;color:#7fe7ff;font-variant-numeric:tabular-nums}',
      '.glc-range{width:100%;height:20px;margin:0;accent-color:#8cff3a;cursor:pointer}',
      '.glc-chips{display:flex;gap:5px}',
      '.glc-chips button{flex:1;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.06);color:#dfe8f5;border-radius:7px;padding:5px 0;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit}',
      '.glc-chips button:hover{background:rgba(140,255,58,.18);border-color:rgba(140,255,58,.45)}',
      '.glc-btn{width:100%;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.065);color:#eef2f8;border-radius:9px;padding:8px 10px;font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit;text-align:center;transition:background .12s,border-color .12s}',
      '.glc-btn:hover{background:rgba(255,255,255,.12)}',
      '.glc-btn:disabled{opacity:.5;cursor:default}',
      '.glc-btn.glc-primary{background:linear-gradient(90deg,rgba(140,255,58,.28),rgba(34,211,238,.24));border-color:rgba(140,255,58,.5)}',
      '.glc-btn.glc-primary:hover{background:linear-gradient(90deg,rgba(140,255,58,.4),rgba(34,211,238,.34))}',
      '.glc-foot{font-size:10.5px;color:#8195ad;text-align:center;min-height:14px}',
      '.glc-toast{font-size:11px;font-weight:600;text-align:center;min-height:0;color:#7fe7ff}',
      '.glc-toast.glc-ok{color:#8cff3a}.glc-toast.glc-warn{color:#ffcf5c}.glc-toast.glc-bad{color:#ff7b7b}',
      '#glc-loading{position:fixed;inset:0;background:#05070c;display:flex;flex-direction:column;gap:14px;align-items:center;justify-content:center;z-index:5;color:#dfe8f5;font-family:"Segoe UI",system-ui,sans-serif;font-weight:700;letter-spacing:.5px}',
      '#glc-loading .glc-logo-big{font-size:26px;font-weight:900;letter-spacing:2px;background:linear-gradient(90deg,#8cff3a,#29d4f5);-webkit-background-clip:text;background-clip:text;color:transparent}',
      '#glc-loading small{font-weight:500;color:#8fa6c0;letter-spacing:.2px}',
      '#glc-loading.hidden{display:none}'
    ].join('\n');

    var PANEL_HTML = [
      '<div id="glc-loading"><div class="glc-logo-big">GEOMETRY LITE</div><small>cheat loader &middot; loading game build <span id="glc-loadpct">0%</span></small></div>',
      '<div id="glc-panel">',
      '  <div class="glc-head" id="glc-drag">',
      '    <div class="glc-title"><span class="glc-dot"></span>Geometry Lite <span class="glc-sub">cheat menu</span></div>',
      '    <button type="button" class="glc-minbtn" id="glc-minbtn" title="Minimize">&#8211;</button>',
      '  </div>',
      '  <div class="glc-body">',
      '    <div class="glc-sec">',
      '      <div class="glc-sec-title">Player</div>',
      '      <div class="glc-row"><span class="glc-row-label">God Mode<small>no spikes, no death</small></span><input type="checkbox" class="glc-switch" id="glc-god"></div>',
      '      <div class="glc-status" id="glc-god-status"></div>',
      '    </div>',
      '    <div class="glc-sec">',
      '      <div class="glc-sec-title">Time Warp</div>',
      '      <div class="glc-row"><span class="glc-row-label">Game speed</span><span class="glc-val" id="glc-speed-val">1.00&times;</span></div>',
      '      <input type="range" class="glc-range" id="glc-speed" min="0.25" max="3" step="0.05" value="1">',
      '      <div class="glc-chips"><button type="button" data-speed="0.5">0.5&times;</button><button type="button" data-speed="1">1&times;</button><button type="button" data-speed="2">2&times;</button><button type="button" data-speed="3">3&times;</button></div>',
      '    </div>',
      '    <div class="glc-sec">',
      '      <div class="glc-sec-title">Save Editor</div>',
      '      <button type="button" class="glc-btn glc-primary" id="glc-unlock">Unlock Everything + Max Stats</button>',
      '      <button type="button" class="glc-btn" id="glc-restore">Restore Original Save</button>',
      '    </div>',
      '    <div class="glc-sec">',
      '      <button type="button" class="glc-btn" id="glc-reload">Reload Game (re-apply cheats)</button>',
      '    </div>',
      '    <div class="glc-toast" id="glc-toast"></div>',
      '    <div class="glc-foot" id="glc-foot">initialising...</div>',
      '  </div>',
      '</div>'
    ].join('\n');

    var ui = {};
    function q(id) { return doc.getElementById(id); }
    function buildUI() {
      if (q('glc-root')) return;
      var style = doc.createElement('style'); style.id = 'glc-style'; style.textContent = CSS; doc.head.appendChild(style);
      var root = doc.createElement('div'); root.id = 'glc-root'; root.innerHTML = PANEL_HTML;
      doc.body.appendChild(root);
      ui.root = root; ui.panel = q('glc-panel'); ui.god = q('glc-god'); ui.godStatus = q('glc-god-status');
      ui.speed = q('glc-speed'); ui.speedVal = q('glc-speed-val'); ui.toast = q('glc-toast'); ui.foot = q('glc-foot');
      ui.loading = q('glc-loading'); ui.unlock = q('glc-unlock'); ui.restore = q('glc-restore'); ui.reload = q('glc-reload'); ui.minbtn = q('glc-minbtn');

      ui.god.checked = !!state.god;
      ui.speed.value = String(state.speed);

      ui.god.addEventListener('change', function () { state.god = !!ui.god.checked; saveSettings(); applyFlags(); refreshUI(); ui.god.blur(); });
      ui.speed.addEventListener('input', function () { setSpeed(parseFloat(ui.speed.value)); });
      ui.speed.addEventListener('change', function () { ui.speed.blur(); });
      Array.prototype.forEach.call(root.querySelectorAll('.glc-chips button'), function (b) {
        b.addEventListener('click', function () { setSpeed(parseFloat(b.getAttribute('data-speed'))); b.blur(); });
      });
      ui.unlock.addEventListener('click', function () { unlockEverything(); ui.unlock.blur(); });
      ui.restore.addEventListener('click', function () { restoreSave(); ui.restore.blur(); });
      ui.reload.addEventListener('click', function () { reloadSelf(); });
      ui.minbtn.addEventListener('click', function (e) { e.stopPropagation(); var m = ui.panel.classList.toggle('glc-min'); ui.minbtn.innerHTML = m ? '+' : '&#8211;'; ui.minbtn.blur(); });

      // block game keyboard handlers while typing/clicking inside the panel
      ['keydown', 'keyup', 'keypress'].forEach(function (t) { root.addEventListener(t, function (e) { if (e.target && e.target.id === 'glc-speed') return; e.stopPropagation(); }, true); });

      // dragging
      var drag = null;
      var head = q('glc-drag');
      head.addEventListener('pointerdown', function (e) {
        if (e.target && e.target.closest && e.target.closest('.glc-minbtn')) return;
        var r = ui.panel.getBoundingClientRect();
        drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width };
        try { head.setPointerCapture(e.pointerId); } catch (er) { }
        e.preventDefault();
      });
      head.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var x = e.clientX - drag.dx, y = e.clientY - drag.dy;
        var maxX = Math.max(0, win.innerWidth - 60), maxY = Math.max(0, win.innerHeight - 30);
        x = Math.max(-drag.w + 80, Math.min(maxX, x)); y = Math.max(0, Math.min(maxY, y));
        ui.panel.style.left = x + 'px'; ui.panel.style.top = y + 'px'; ui.panel.style.right = 'auto';
      });
      function endDrag() { drag = null; }
      head.addEventListener('pointerup', endDrag); head.addEventListener('pointercancel', endDrag);
    }
    function setSpeed(v) {
      if (!(v >= 0.1 && v <= 5)) return;
      state.speed = Math.round(v * 100) / 100;
      saveSettings(); refreshUI();
    }
    var lastUI = '';
    function refreshUI() {
      if (!ui.root) return;
      if (ui.loading && state.ready) ui.loading.classList.add('hidden');
      // god status
      var st = '', cls = '';
      if (state.patchGlobals.length === 0) { st = state.patched ? 'No wasm guards configured for this build.' : 'Waiting for wasm module...'; cls = state.patched ? 'glc-warn' : ''; }
      else if (state.patchError) { st = 'Patch error: ' + state.patchError; cls = 'glc-bad'; }
      else if (!state.ready) { st = state.patched ? 'Armed - waiting for game module...' : 'Loading build...'; }
      else if (state.god) { st = 'ACTIVE - spikes & hazards cannot kill you.'; cls = 'glc-ok'; }
      else { st = 'Off - you die like normal.'; cls = ''; }
      if (ui.godStatus.textContent !== st) { ui.godStatus.textContent = st; }
      ui.godStatus.className = 'glc-status ' + cls;
      if (document.activeElement !== ui.god) ui.god.checked = !!state.god;
      // speed
      var sv = state.speed.toFixed(2) + '\u00d7';
      if (ui.speedVal.textContent !== sv) ui.speedVal.textContent = sv;
      if (document.activeElement !== ui.speed && parseFloat(ui.speed.value) !== state.speed) ui.speed.value = String(state.speed);
      // buttons
      ui.unlock.disabled = ui.restore.disabled = !!state.saveBusy;
      // footer
      var foot = state.patchGlobals.length ? ('guards bound: ' + state.patchGlobals.length + '  \u00b7  fps clock ' + (state.speed === 1 ? 'normal' : sv)) : ('build patched: ' + (state.patched ? 'yes' : 'no'));
      if (state.patchGlobals.length && state.ready) foot = 'God guards: ' + state.patchGlobals.length + ' armed  \u00b7  clock ' + (state.speed === 1 ? '1.00\u00d7' : sv);
      if (ui.foot.textContent !== foot) ui.foot.textContent = foot;
      // toast
      if (state.toast && Date.now() > state.toastUntil) { state.toast = ''; }
      var tm = state.toast || '';
      if (ui.toast.textContent !== tm) ui.toast.textContent = tm;
      ui.toast.className = 'glc-toast ' + (state.toastType ? 'glc-' + state.toastType : '');
    }

    // expose for debugging / tests
    state._diag = { withPrefs: withPrefs, transformUnlock: transformUnlock, prefsParse: prefsParse, prefsSerialize: prefsSerialize, reloadSelf: reloadSelf, applyFlags: applyFlags };

    function init() {
      buildUI();
      refreshUI();
      bootGame();
    }
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
  }

  /* ========================================================================
   *  3. LAUNCHER  (runs in whatever console context you pasted into)
   * ====================================================================== */
  function isPlayWindow(w) {
    try { return /\/data\/html5\/play\.html/.test(w.location.pathname); } catch (e) { return false; }
  }
  var gameWin = null;
  if (isPlayWindow(window)) gameWin = window;
  else {
    var queue = [window], guard = 0;
    while (queue.length && guard++ < 80) {
      var w = queue.shift(), fs;
      try { fs = w.frames; } catch (e) { continue; }
      for (var i = 0; i < fs.length; i++) {
        var fw = fs[i];
        try {
          if (isPlayWindow(fw)) { gameWin = fw; break; }
          queue.push(fw);
        } catch (e) { /* cross-origin frame (ads etc.) */ }
      }
      if (gameWin) break;
    }
  }
  if (!gameWin) {
    try { alert('Geometry Lite cheat menu:\n\nGame frame not found.\nClick "Play now" on the page so the game is loaded, then paste this snippet again.'); } catch (e) { }
    console.warn('[GLC] game frame (/data/html5/play.html) not found - click "Play now" first.');
    return;
  }
  // already injected? just bring the panel back
  try {
    if (gameWin.__GLC && gameWin.__GLC._diag) {
      var pr = gameWin.document.getElementById('glc-panel'); if (pr) pr.classList.remove('glc-min');
      console.log('[GLC] cheat menu already installed.');
      return;
    }
  } catch (e) { }

  var bootCfg = { patches: PATCHES, buildBase: BUILD_BASE };
  var bootSrc = 'var GLCW = (' + glcWasmFactory.toString() + ');\n(' + glcBoot.toString() + ')(' + JSON.stringify(bootCfg) + ');';
  var html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Geometry Dash</title>' +
    '<base href="' + BUILD_BASE + '">' +
    '<style>html,body{margin:0;padding:0;width:100%;height:100%;background:#05070c;overflow:hidden}#gameContainer{width:100vw;height:100vh}canvas{width:100%;height:100%;display:block}</style>' +
    '</head><body><div id="gameContainer"></div>' +
    '<script>' + bootSrc.replace(/<\/script/gi, '<\\/script') + '<\/script>' +
    '</body></html>';
  try { gameWin.__glcHtml = html; gameWin.__GLC_OUTER = { patches: PATCHES }; } catch (e) { }
  console.log('[GLC] injecting cheat loader into ' + gameWin.location.href);
  gameWin.document.open();
  gameWin.document.write(html);
  gameWin.document.close();
})();
