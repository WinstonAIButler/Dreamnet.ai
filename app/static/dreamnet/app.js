/* Dreamnet - private dark romance studio.
   One-file single-page app: hash routes, a small fetch helper and views. */
(function () {
  "use strict";

  var view = document.getElementById("view");
  var state = { me: null, models: [] };
  var cleanup = null; // called when leaving a view

  // ---------- helpers ----------

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // Role-play text: *actions* in italics, everything else escaped.
  // Roleplay text: "spoken words", *actions* and `thoughts` (or ((thoughts))) each get their own font and color.
  var RP_PARTS = /(`[^`\n]+`|\(\([^\n]+?\)\)|\*[^*\n]+\*|"[^"\n]+"|\u201c[^\u201d\n]+\u201d)/g;
  function rp(s) {
    return String(s == null ? "" : s).split(RP_PARTS).map(function (part, i) {
      if (i % 2 === 0) return esc(part);
      var c = part.charAt(0);
      if (c === "`") return '<span class="rp-thought">' + esc(part.slice(1, -1)) + "</span>";
      if (c === "(") return '<span class="rp-thought">' + esc(part.slice(2, -2)) + "</span>";
      if (c === "*") return '<em class="rp-action">' + esc(part.slice(1, -1)) + "</em>";
      return '<span class="rp-speech">' + esc(part) + "</span>";
    }).join("");
  }

  // ---------- read aloud ----------
  // Neural voices come from the server (English voices by country); if it can't
  // reach the online voice service, the device's own English voices are used.
  var voiceInfo = null, player = null, onlineFailed = false, vsWarned = false, voiceHook = null;
  function pref(k, d) { try { var v = localStorage.getItem("dn." + k); return v == null ? d : v; } catch (e) { return d; } }
  function setPref(k, v) { try { localStorage.setItem("dn." + k, v); } catch (e) { /* private mode */ } }
  function loadVoices() {
    if (!voiceInfo) voiceInfo = api("/app/api/voices").catch(function () { return { enabled: false, regions: [], voices: [], tones: [], defaults: {} }; });
    return voiceInfo;
  }
  function deviceVoices() {
    return (window.speechSynthesis ? speechSynthesis.getVoices() : []).filter(function (v) { return /^en[-_]/i.test(v.lang); });
  }
  var TONE_PITCH = { deep: 0.75, low: 0.88, natural: 1, bright: 1.15 };
  function speakableText(text, mode) {
    text = stripTimeTags(text);
    var out = [];
    String(text).split(RP_PARTS).forEach(function (p, i) {
      if (!p.trim()) return;
      var c = p.charAt(0), kind = i % 2 === 0 ? "narration" : c === "`" || c === "(" ? "thought" : c === "*" ? "action" : "speech";
      if (kind === "thought") p = p.replace(/^[`(]+|[`)]+$/g, "");
      if (kind === "action") p = p.replace(/^\*|\*$/g, "");
      if (mode === "words" && kind !== "speech") return;
      if (mode === "words_thoughts" && kind !== "speech" && kind !== "thought") return;
      out.push(p.trim());
    });
    return out.join(" ").replace(/\s+/g, " ").trim();
  }
  // Sound effects for accent presets, applied as the voice plays (online or VoiceStudio audio).
  var actx = null;
  function audioCtx() {
    if (!actx) { var C = window.AudioContext || window.webkitAudioContext; if (C) actx = new C(); }
    return actx;
  }
  function impulse(ctx, secs, decay) {  // a simple room: decaying noise
    var len = Math.floor(ctx.sampleRate * secs), buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var d = buf.getChannelData(ch);
      for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }
  function filter(ctx, type, freq, gain) {
    var f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; if (gain) f.gain.value = gain; return f;
  }
  function grit(ctx, amount) {
    var ws = ctx.createWaveShaper(), n = 1024, curve = new Float32Array(n);
    for (var i = 0; i < n; i++) { var x = i * 2 / n - 1; curve[i] = (1 + amount) * x / (1 + amount * Math.abs(x)); }
    ws.curve = curve; return ws;
  }
  // Kept light on purpose: long or heavy reverb sounds like an echo. "clear" has no effect at all.
  var SOUND_FX = {  // [filters, grit, reverb seconds, reverb mix]
    innocent: function (ctx) { return [[filter(ctx, "highshelf", 3500, 4)], 0, 0.4, 0.04]; },
    mysterious: function (ctx) { return [[filter(ctx, "lowpass", 6000)], 0, 0.9, 0.10]; },
    villain: function (ctx) { return [[filter(ctx, "lowshelf", 220, 6), ctx.createDynamicsCompressor()], 3, 0.6, 0.06]; },
    possessed: function (ctx) { return [[filter(ctx, "lowshelf", 160, 8), filter(ctx, "lowpass", 5000)], 10, 1.2, 0.15]; }
  };
  var inCall = false;  // no effects on calls: cleaner, and the microphone doesn't pick up a tail
  function playAudio(blob, sound) {
    if (inCall || pref("voiceFx", "1") === "0") sound = "";
    var url = URL.createObjectURL(blob), a = new Audio(url), ctx = SOUND_FX[sound] ? audioCtx() : null;
    if (!ctx) return a;
    try {
      if (ctx.state === "suspended") ctx.resume();
      var fx = SOUND_FX[sound](ctx), head = ctx.createMediaElementSource(a);
      var out = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain(), verb = ctx.createConvolver();
      out.connect(ctx.destination); dry.connect(out); verb.connect(wet); wet.connect(out);
      fx[0].forEach(function (n) { head.connect(n); head = n; });
      if (fx[1]) { var g = grit(ctx, fx[1]); head.connect(g); head = g; }
      verb.buffer = impulse(ctx, fx[2], 2.5); wet.gain.value = fx[3]; dry.gain.value = 1 - fx[3] / 2;
      head.connect(dry); head.connect(verb);
      if (sound === "possessed") {  // a second, slower and deeper copy of the voice dragging under the first
        var b = new Audio(url);
        b.preservesPitch = b.mozPreservesPitch = b.webkitPreservesPitch = false;
        b.playbackRate = 0.97;
        var g2 = ctx.createGain(); g2.gain.value = 0.22;
        ctx.createMediaElementSource(b).connect(g2); g2.connect(verb); g2.connect(dry);
        a.echo = b;
        a.addEventListener("play", function () { b.play().catch(function () {}); });
        a.addEventListener("pause", function () { b.pause(); });
        a.addEventListener("ended", function () { b.pause(); });
      }
    } catch (e) { /* no effects on this browser; the plain voice still plays */ }
    return a;
  }
  // Kokoro-82M (Apache-2.0) in the browser: free, private, no server. Loads once (~90 MB) and is cached.
  var kokoroP = null, kokoroRun = 0;
  function loadKokoro() {
    if (!kokoroP) {
      toast("Loading the free voice model (about 90 MB, first time only)…");
      kokoroP = import("https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js")
        .then(function (m) { return m.KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "wasm" }); })
        .catch(function (e) { kokoroP = null; throw e; });
    }
    return kokoroP;
  }
  function kokoroVoice(v, info) {
    if (v.voice && v.voice.indexOf("kokoro:") === 0) return v.voice.slice(7);
    var d = info.kokoro_defaults || {};
    return d[voiceGender(v.gender)] || d.female || "af_heart";
  }
  function speakKokoro(text, mode, v, info, onEnd) {
    var run = ++kokoroRun, plain = speakableText(text, mode);
    if (!plain) { if (onEnd) onEnd(); return Promise.resolve(); }
    var speed = Math.max(0.6, Math.min(1.6, 1 + (+v.rate || 0) / 100));
    // Sentence by sentence, so the first words play while the rest is still being made.
    var parts = plain.match(/[^.!?…]+[.!?…]+["”']?\s*|[^.!?…]+$/g) || [plain], chunks = [], cur = "";
    parts.forEach(function (p) { if ((cur + p).length > 260 && cur) { chunks.push(cur); cur = p; } else cur += p; });
    if (cur.trim()) chunks.push(cur);
    return loadKokoro().then(function (tts) {
      var voice = kokoroVoice(v, info), next = tts.generate(chunks[0], { voice: voice, speed: speed });
      function play(i, pending) {
        return pending.then(function (out) {
          if (run !== kokoroRun) return;
          var after = i + 1 < chunks.length ? tts.generate(chunks[i + 1], { voice: voice, speed: speed }) : null;
          var blob = out.toBlob ? out.toBlob() : new Blob([out.toWav()], { type: "audio/wav" });
          var a = playAudio(blob, v.style && v.style.sound);
          player = a;
          return new Promise(function (res) {
            a.onended = a.onerror = function () { if (player === a) player = null; res(); };
            a.play().catch(function (e) { res(); if (e.name === "NotAllowedError") { toast("Tap Listen to hear it; your browser blocked autoplay.", true); run = -1; } });
          }).then(function () { if (after && run === kokoroRun) return play(i + 1, after); });
        });
      }
      return play(0, next).then(function () { if (run === kokoroRun && onEnd) onEnd(); });
    }).catch(function (e) {
      if (run !== kokoroRun) return;
      console.warn("Kokoro voice unavailable", e);
      toast("The free voice couldn't load on this browser, so this device's voice is reading instead.", true);
      return speakOnDevice(plain, "", v, onEnd);
    });
  }
  function stopSpeaking() {
    kokoroRun++;
    if (player) { player.pause(); if (player.echo) player.echo.pause(); player = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (voiceHook) voiceHook();
  }
  function voiceFor(c) {
    return { voice: c.voice || "", tone: c.voice_tone || "natural", rate: +c.voice_rate || 0, gender: c.gender,
      engine: c.voice_engine || "", profile: c.voice_profile || "", age: c.age, name: c.name, character_id: c.id,
      style: parseStyle(c.voice_style) };
  }
  function parseStyle(raw) {
    if (!raw) return null;
    if (typeof raw === "object") return raw.accent ? raw : null;
    try { var st = JSON.parse(raw); return st && st.accent ? st : null; } catch (e) { return null; }
  }
  // Speak text as a character's voice; resolves when it finishes.
  function speak(text, v, onEnd) {
    stopSpeaking();
    var mode = pref("readMode", "all");
    return loadVoices().then(function (info) {
      var eng = v.engine || info.default_engine || "edge";
      if (eng === "edge" && info.edge_allowed === false) eng = "kokoro";
      if (eng === "kokoro" || (v.voice && v.voice.indexOf("kokoro:") === 0 && eng !== "voicestudio")) return speakKokoro(text, mode, v, info, onEnd);
      var id = v.voice || (info.defaults || {})[v.gender] || (info.defaults || {})[voiceGender(v.gender)] || "en-US-AvaNeural";
      var studio = v.engine === "voicestudio";
      if (!studio && (id.indexOf("device:") === 0 || !info.enabled || onlineFailed)) return speakOnDevice(speakableText(text, mode), id, v, onEnd);
      return fetch("/app/api/tts", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text, voice: id, tone: v.tone, rate: v.rate, mode: mode, engine: v.engine || "edge",
          profile: v.profile || "", gender: v.gender, age: v.age, name: v.name, character_id: v.character_id, style: v.style || null }) })
        .then(function (r) {
          if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || "Voice unavailable"); });
          if (studio && r.headers.get("X-Voice-Fallback") && !vsWarned) {
            vsWarned = true;
            toast(r.headers.get("X-Voice-Fallback") + " Using the online voice instead.", true);
          }
          return r.blob();
        })
        .then(function (blob) {
          var a = playAudio(blob, v.style && v.style.sound);
          player = a;
          a.onended = function () { if (player === a) player = null; if (onEnd) onEnd(); };
          return a.play();
        })
        .catch(function (e) {
          if (e.name === "NotAllowedError") { toast("Tap Listen to hear it; your browser blocked autoplay.", true); if (onEnd) onEnd(); return; }
          if (!studio) onlineFailed = true;
          toast((studio ? "Couldn't reach VoiceStudio or the online voices" : "Couldn't reach the online voices") + ", so this device's voice is reading instead.", true);
          return speakOnDevice(speakableText(text, mode), id, v, onEnd);
        });
    });
  }
  function speakOnDevice(text, id, v, onEnd) {
    if (!window.speechSynthesis || !text) { if (onEnd) onEnd(); return; }
    var list = deviceVoices(), pick = null;
    if (id.indexOf("device:") === 0) pick = list.filter(function (x) { return x.name === id.slice(7); })[0];
    if (!pick) {
      var lang = id.slice(0, 5).toLowerCase();
      var same = list.filter(function (x) { return x.lang.replace("_", "-").toLowerCase().indexOf(lang) === 0; });
      pick = same[0] || list[0];
    }
    var u = new SpeechSynthesisUtterance(text);
    if (pick) { u.voice = pick; u.lang = pick.lang; }
    u.pitch = TONE_PITCH[v.tone] || 1;
    u.rate = Math.max(0.5, Math.min(1.5, 1 + (v.rate || 0) / 100));
    u.onend = function () { if (onEnd) onEnd(); };
    speechSynthesis.speak(u);
  }
  if (window.speechSynthesis) speechSynthesis.onvoiceschanged = function () { /* list fills in later on some browsers */ };

  function voiceSection(c) {
    var vs = c.voice_engine === "voicestudio", usePreset = !!parseStyle(c.voice_style) || (!c.id && !c.name);
    return '<fieldset class="voice-box"><legend>Voice <span class="hint">how ' + esc(c.name || "they") + ' sound when replies are read aloud</span></legend>' +
      '<div class="two"><label>Engine<select name="voice_engine">' +
        '<option value="kokoro"' + (!c.voice_engine || c.voice_engine === "kokoro" ? " selected" : "") + '>Studio voices (free, play on this device)</option>' +
        '<option value="edge"' + (c.voice_engine === "edge" ? " selected" : "") + '>Online voices (Microsoft Edge)</option>' +
        '<option value="voicestudio"' + (vs ? " selected" : "") + '>VoiceStudio on this computer</option></select></label>' +
      '<label class="vs-only"' + (vs ? "" : " hidden") + '>VoiceStudio voice<select name="voice_profile"><option value="">Designed for ' + esc(c.name || "this character") + '</option></select></label></div>' +
      '<p class="hint vs-only" id="vsNote"' + (vs ? "" : " hidden") + '></p>' +
      '<div class="two kind-row"><label>Voice type<select name="voice_kind"><option value="preset"' + (usePreset ? " selected" : "") + '>Accent voice (accent, age, sound)</option>' +
        '<option value="country"' + (usePreset ? "" : " selected") + '>Pick by country</option></select></label><span></span></div>' +
      '<div class="preset-box" id="presetBox">' +
        '<div class="two"><label>Accent<select name="vp_accent"></select></label><label>Age<select name="vp_age"></select></label></div>' +
        '<div class="two"><label>Gender<select name="vp_gender"><option value="male">Male</option><option value="female">Female</option></select></label>' +
        '<label>Sound<select name="vp_sound"></select></label></div>' +
        '<p class="hint" id="presetNote"></p></div>' +
      '<div class="two country-only"><label>Country<select name="voice_region"></select></label>' +
      '<label><span id="voiceLbl">' + (vs ? "Backup voice" : "Voice") + '</span><select name="voice"></select></label></div>' +
      '<div class="two"><label class="country-only">Tone<select name="voice_tone">' + ["deep", "low", "natural", "bright"].map(function (t) {
        return '<option value="' + t + '"' + ((c.voice_tone || "natural") === t ? " selected" : "") + ">" + t.charAt(0).toUpperCase() + t.slice(1) + "</option>"; }).join("") + "</select></label>" +
      '<label>Speed <span class="hint" id="rateShow"></span><input type="range" name="voice_rate" min="-30" max="30" step="5" value="' + (+c.voice_rate || 0) + '"></label></div>' +
      '<div class="row"><button type="button" class="btn small" id="voicePreview">▶ Preview voice</button><span class="hint" id="voiceNote"></span></div></fieldset>';
  }
  function formStyle(form) {
    return form.voice_kind && form.voice_kind.value === "preset" && form.vp_accent.value
      ? { accent: form.vp_accent.value, age: form.vp_age.value, gender: form.vp_gender.value, sound: form.vp_sound.value } : null;
  }
  function wireVoiceSection(form, c) {
    loadVoices().then(function (info) {
      var regionSel = form.voice_region, voiceSel = form.voice;
      var current = c.voice || (info.defaults || {})[form.gender.value] || (info.defaults || {})[voiceGender(form.gender.value)] || "en-US-AvaNeural";
      var curRegion = current.indexOf("device:") === 0 ? (deviceVoices().filter(function (v) { return v.name === current.slice(7); })[0] || { lang: "en-US" }).lang.replace("_", "-").slice(0, 5) : current.slice(0, 5);
      function regionOpts(list) {
        return list.map(function (r) {
          return '<option value="' + r[0] + '"' + (r[0] === curRegion ? " selected" : "") + ">" + esc(r[1]) + "</option>"; }).join("");
      }
      var eng = info.regions.filter(function (r) { return r[0].indexOf("en-") === 0; });
      var eur = info.regions.filter(function (r) { return r[0].indexOf("en-") !== 0; });
      regionSel.innerHTML = '<optgroup label="English-speaking countries">' + regionOpts(eng) + "</optgroup>" +
        (eur.length ? '<optgroup label="Europe (English with that accent)">' + regionOpts(eur) + "</optgroup>" : "");
      if (info.edge_allowed === false) {  // a hosted server: Edge voices are off, so Kokoro stands in
        var eo = form.voice_engine.querySelector('option[value="edge"]');
        if (eo) { if (form.voice_engine.value === "edge") form.voice_engine.value = "kokoro"; eo.remove(); }
      }
      function fill() {
        var reg = regionSel.value, groups = { male: [], female: [] };
        if (form.voice_engine.value === "kokoro") {
          var ko = info.kokoro || [], want = current.indexOf("kokoro:") === 0 ? current : "kokoro:" + kokoroVoice({ gender: form.gender.value }, info);
          voiceSel.innerHTML = ["female", "male"].map(function (g) {
            var list = ko.filter(function (k) { return k.gender === g; });
            return list.length ? '<optgroup label="' + (g === "male" ? "Male" : "Female") + '">' + list.map(function (k) {
              return '<option value="kokoro:' + k.id + '"' + ("kokoro:" + k.id === want ? " selected" : "") + ">" + esc(k.name) + "</option>"; }).join("") + "</optgroup>" : "";
          }).join("");
          return;
        }
        info.voices.forEach(function (v) { if (v.region === reg) groups[v.gender].push(v); });
        var dev = deviceVoices().filter(function (v) { return v.lang.replace("_", "-").toLowerCase().indexOf(reg.toLowerCase()) === 0; });
        voiceSel.innerHTML = ["female", "male"].map(function (g) {
          return groups[g].length ? '<optgroup label="' + (g === "male" ? "Male" : "Female") + '">' + groups[g].map(function (v) {
            return '<option value="' + v.id + '"' + (v.id === current ? " selected" : "") + ">" + esc(v.name) + "</option>"; }).join("") + "</optgroup>" : "";
        }).join("") + (dev.length ? '<optgroup label="On this device (works offline)">' + dev.map(function (v) {
          var val = "device:" + v.name;
          return '<option value="' + esc(val) + '"' + (val === current ? " selected" : "") + ">" + esc(v.name) + "</option>"; }).join("") + "</optgroup>" : "");
        if (voiceSel.value !== current) {  // new country: start on a voice that matches the character's gender
          var g = voiceGender(form.gender.value);
          voiceSel.value = (groups[g][0] || groups.female[0] || groups.male[0] || {}).id || voiceSel.value;
        }
      }
      regionSel.onchange = function () { fill(); current = voiceSel.value; };
      voiceSel.onchange = function () { current = voiceSel.value; };
      fill();
      if (!info.enabled && info.edge_allowed !== false) document.getElementById("voiceNote").textContent = "Online voices aren't installed; device voices will be used.";
      // VoiceStudio: a voice designed from gender, age, tone and country (same voice every time), or one saved in VoiceStudio.
      var vsInfo = info.voicestudio || { online: false, profiles: [], url: "" };
      var profSel = form.voice_profile, have = false;
      vsInfo.profiles.forEach(function (p) {
        if (p.id === c.voice_profile) have = true;
        profSel.insertAdjacentHTML("beforeend", '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>");
      });
      if (c.voice_profile && !have) profSel.insertAdjacentHTML("beforeend", '<option value="' + esc(c.voice_profile) + '">Saved voice (VoiceStudio is off)</option>');
      profSel.value = c.voice_profile || "";
      function showEngine() {
        var on = form.voice_engine.value === "voicestudio";
        form.querySelectorAll(".vs-only").forEach(function (el) { el.hidden = !on; });
        document.getElementById("voiceLbl").textContent = on ? "Backup voice" : "Voice";
        document.getElementById("vsNote").textContent = !vsInfo.online
          ? "VoiceStudio isn't running at " + vsInfo.url + ". Start it and reload; until then the backup voice reads."
          : profSel.value ? "Uses this voice from VoiceStudio. Country and tone don't change it; speed does."
          : "Designed from gender, age, tone and country, and the same every time. Thoughts are whispered. Accents: American, British, Canadian, Australian, Indian, Russian or Portuguese, the closest to the country. For another European accent, clone or design one in VoiceStudio and pick it above.";
      }
      form.voice_engine.onchange = function () { showEngine(); fill(); current = voiceSel.value; showKind(); }; profSel.onchange = showEngine; showEngine();
      // Accent voices: accent x age x gender x sound.
      var pre = info.presets || { accents: [], ages: [], sounds: [] }, st = parseStyle(c.voice_style) || {};
      function opts(list, cur) { return list.map(function (x) { return '<option value="' + x[0] + '"' + (x[0] === cur ? " selected" : "") + ">" + esc(x[1]) + "</option>"; }).join(""); }
      form.vp_accent.innerHTML = opts(pre.accents, st.accent || "irish");
      form.vp_age.innerHTML = opts(pre.ages, st.age || (+form.age.value <= 25 ? "young" : +form.age.value <= 35 ? "middle" : +form.age.value <= 60 || +form.age.value > 100 ? "older" : "elder"));
      form.vp_sound.innerHTML = opts(pre.sounds, st.sound || "clear");
      form.vp_gender.value = st.gender || voiceGender(form.gender.value);
      function showKind() {
        var kok = form.voice_engine.value === "kokoro";
        form.querySelector(".kind-row").hidden = kok;
        if (kok) form.voice_kind.value = "country";
        var preset = form.voice_kind.value === "preset";
        document.getElementById("presetBox").hidden = !preset;
        form.querySelectorAll(".country-only").forEach(function (el) { el.hidden = preset; });
        regionSel.closest("label").hidden = kok; form.voice_tone.closest("label").hidden = preset || kok;
        var vsOn = form.voice_engine.value === "voicestudio" && !form.voice_profile.value;
        document.getElementById("presetNote").textContent = !preset ? "" :
          vsOn && form.vp_accent.value !== "russian" ? "VoiceStudio has no " + form.vp_accent.selectedOptions[0].textContent + " accent built in, so this preset reads with the online voices. Pick a saved VoiceStudio voice to use your own." :
          "Every accent speaks English. The sound changes the delivery and adds an effect as it plays.";
      }
      [form.voice_kind, form.vp_accent].forEach(function (el) { el.addEventListener("change", showKind); });
      showKind();
      function showRate() { var r = +form.voice_rate.value; document.getElementById("rateShow").textContent = r === 0 ? "normal" : (r > 0 ? "+" : "") + r + "%"; }
      form.voice_rate.oninput = showRate; showRate();
      document.getElementById("voicePreview").onclick = function () {
        var sample = form.greeting.value.trim() || '"' + "You found me. I wondered how long it would take." + '"';
        speak(sample, { voice: voiceSel.value, tone: form.voice_tone.value, rate: +form.voice_rate.value, gender: form.gender.value,
          engine: form.voice_engine.value, profile: form.voice_profile.value, age: form.age.value, name: form.name.value, character_id: c.id,
          style: formStyle(form) });
      };
    });
  }

  // "Where does it start?" Picks a place (and optionally what's happening) for a new scene.
  // create(extra) makes the scene with {location, situation} added and resolves to {id}.
  function pickStart(o) {
    var dlg = document.createElement("dialog");
    dlg.className = "start-dlg";
    dlg.innerHTML = '<form method="dialog" class="start-form form">' +
      '<div class="start-head"><h2><img class="brand-mark" src="/static/dreamnet/brand/mark-dark.svg" alt=""> Where does it start?</h2><button type="button" class="x" data-close title="Close">×</button></div>' +
      (o.who ? '<p class="hint">A new scene with ' + esc(o.who) + ". Pick a place or write your own; " + esc(o.who) + " opens the scene there.</p>" : "") +
      (o.resume ? '<button type="button" class="btn small ghost wide" data-resume>Continue your last scene instead</button>' : "") +
      '<input type="search" class="start-search" placeholder="Search places" aria-label="Search places">' +
      '<div class="start-groups"><p class="hint">Loading places…</p></div>' +
      '<label>Place<input name="location" maxlength="300" placeholder="Pick one above, or write your own: a rooftop in Prague, his study, a burning church…"></label>' +
      '<label>Scenario <span class="hint">optional: the setup, who you are to each other, what just happened, what\'s at stake</span>' +
        '<textarea name="situation" rows="3" maxlength="1500" placeholder="You\'re the accountant who found the second ledger. He knows, and he\'s waiting for you to say it."></textarea></label>' +
      '<div class="start-first"><span class="lbl-strong">Starting point</span><div class="seg" role="radiogroup" aria-label="Who speaks first">' +
        '<label><input type="radio" name="first" value="them" checked> ' + esc(o.who || "They") + ' speaks first</label>' +
        '<label><input type="radio" name="first" value="you"> You speak first</label></div></div>' +
      '<label><span id="openLbl">Their opening line <span class="hint">optional: leave it empty and ' + esc(o.who || "they") + ' writes it</span></span>' +
        '<textarea name="opening" rows="3" maxlength="2000" placeholder="*He sets down the glass without looking up.* &quot;You found the door. Most people don\'t.&quot;"></textarea></label>' +
      '<div class="row start-actions"><button type="button" class="btn small ghost" data-surprise>Surprise me</button>' +
      '<button type="button" class="btn small ghost" data-skip>Use their usual opening</button>' +
      '<button type="submit" class="btn primary" data-go>Start scene</button></div></form>';
    document.body.appendChild(dlg);
    dlg.showModal();
    var form = dlg.querySelector("form"), all = [];
    function close() {
      window.removeEventListener("hashchange", close);
      if (dlg.open) dlg.close();
      dlg.remove();
    }
    window.addEventListener("hashchange", close);  // leaving the page closes it
    api("/app/api/places" + (o.characterId ? "?character_id=" + o.characterId : "")).then(function (r) {
      dlg.querySelector(".start-groups").innerHTML = r.groups.map(function (g) {
        return '<div class="start-group"><h4>' + esc(g.group) + '</h4><div class="start-tiles">' + g.places.map(function (p) {
          all.push(p.place);
          return '<button type="button" class="start-tile" data-place="' + esc(p.place) + '">' + photoSpan("place", p.place) + '<span class="lbl">' + esc(p.place) + "</span></button>";
        }).join("") + "</div></div>";
      }).join("");
      loadPhotos(dlg);
    }).catch(function () { dlg.querySelector(".start-groups").innerHTML = ""; });
    function choose(place) {
      form.location.value = place;
      dlg.querySelectorAll(".start-tile").forEach(function (t) { t.classList.toggle("on", t.dataset.place === place); });
    }
    form.addEventListener("change", function (e) {
      if (e.target.name !== "first") return;
      var you = form.first.value === "you";
      document.getElementById("openLbl").innerHTML = you
        ? 'Your first message <span class="hint">' + esc(o.who || "they") + " replies to it</span>"
        : 'Their opening line <span class="hint">optional: leave it empty and ' + esc(o.who || "they") + " writes it</span>";
      form.opening.placeholder = you ? '"I know about the ledger." *You slide it across his desk.*'
        : '*He sets down the glass without looking up.* "You found the door. Most people don\'t."';
    });
    function go(extra) {
      var btn = dlg.querySelector("[data-go]");
      if (extra.first === "you" && !extra.opening) { toast("Write your first message, or let them speak first.", true); form.opening.focus(); return; }
      btn.disabled = true;
      btn.textContent = (extra.location || extra.situation) && !extra.opening ? "Writing the opening…" : "Starting…";
      o.create(extra).then(function (r) {
        if (r.awaiting_reply) { try { sessionStorage.setItem("dn.autoreply", String(r.id)); } catch (e) { /* reply on demand instead */ } }
        close(); location.hash = "#/chat/" + r.id;
      })
        .catch(function (err) { btn.disabled = false; btn.textContent = "Start scene"; toast(err.message, true); });
    }
    dlg.querySelector(".start-search").oninput = function () {
      var q = this.value.trim().toLowerCase();
      dlg.querySelectorAll(".start-tile").forEach(function (t) { t.hidden = q && t.dataset.place.toLowerCase().indexOf(q) < 0; });
      dlg.querySelectorAll(".start-group").forEach(function (g) { g.hidden = !g.querySelector(".start-tile:not([hidden])"); });
    };
    dlg.onclick = function (e) {
      if (e.target === dlg) return close();
      var b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.place) choose(b.dataset.place);
      else if (b.hasAttribute("data-close")) close();
      else if (b.hasAttribute("data-surprise") && all.length) choose(all[Math.floor(Math.random() * all.length)]);
      else if (b.hasAttribute("data-skip")) go({});
      else if (b.hasAttribute("data-resume")) { close(); location.hash = "#/chat/" + o.resume; }
    };
    dlg.addEventListener("cancel", function (e) { e.preventDefault(); close(); });
    form.onsubmit = function (e) {
      e.preventDefault();
      go({ location: form.location.value.trim(), situation: form.situation.value.trim(),
        opening: form.opening.value.trim(), first: form.first.value });
    };
  }
  function newScene(body, who, extraOpts) {
    pickStart(Object.assign({ who: who, characterId: body.character_id, create: function (extra) {
      return api("/app/api/conversations", { method: "POST", body: Object.assign({ new: true }, body, extra) });
    } }, extraOpts || {}));
  }

  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || "GET", credentials: "same-origin", headers: {} };
    if (opts.file) {  // raw upload, e.g. a picture
      init.headers["Content-Type"] = opts.file.type || "application/octet-stream";
      init.body = opts.file;
    } else if (opts.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401) { showLogin(); throw new Error("Please sign in"); }
        if (!r.ok) throw new Error(data.error || data.detail || "Something went wrong (" + r.status + ")");
        return data;
      });
    });
  }

  // POST and read a server-sent event stream; onDelta gets the text so far.
  function stream(path, body, onDelta, signal) {
    return fetch(path, {
      method: "POST", credentials: "same-origin", signal: signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }).then(function (r) {
      var type = r.headers.get("content-type") || "";
      if (type.indexOf("text/event-stream") === -1) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (!r.ok) throw new Error(data.error || data.detail || "Request failed (" + r.status + ")");
          if (data.content) onDelta(data.content);
          return { text: data.content || "", crisis: !!data.crisis };
        });
      }
      var reader = r.body.getReader();
      var dec = new TextDecoder();
      var buf = "", text = "", error = null;
      function pump() {
        return reader.read().then(function (res) {
          if (res.done) {
            if (error) throw new Error(error);
            return { text: text };
          }
          buf += dec.decode(res.value, { stream: true });
          var lines = buf.split("\n");
          buf = lines.pop();
          lines.forEach(function (line) {
            line = line.trim();
            if (line.indexOf("data: ") !== 0 || line === "data: [DONE]") return;
            try {
              var data = JSON.parse(line.slice(6));
              if (data.error) { error = data.error.message || "The model returned an error"; return; }
              (data.choices || []).forEach(function (ch) {
                var d = (ch.delta && ch.delta.content) || "";
                if (d) { text += d; onDelta(text); }
              });
            } catch (e) { /* partial line */ }
          });
          return pump();
        });
      }
      return pump();
    });
  }

  function avatar(c, cls) {
    var style = c.avatar
      ? "background-image:url('" + esc(c.avatar) + "')"
      : "background:linear-gradient(135deg," + esc(c.color || "#D4AF37") + ",#0B0B0C)";
    return '<div class="avatar ' + (cls || "") + '" style="' + style + '">' +
      (c.avatar ? "" : esc((c.name || "?").charAt(0))) + "</div>";
  }

  function words(s) {
    var m = (s || "").trim().match(/\S+/g);
    return m ? m.length : 0;
  }

  function toast(msg, bad) {
    var t = document.createElement("div");
    t.className = "toast" + (bad ? " bad" : "");
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  }

  function ago(ts) {
    var s = Date.now() / 1000 - ts;
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    return Math.floor(s / 86400) + "d ago";
  }

  // Time marks: "9:04 PM", "Oct 18, 2026 9:04 PM", and a day heading for chats.
  function clock(ts) {
    return new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  function stamp(ts) {
    if (!ts) return "";
    return new Date(ts * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) + " " + clock(ts);
  }
  // In-universe clock, stored as "2026-10-18T23:40" (no time zone).
  function hhmm(d) {
    var h = d.getHours() % 12 || 12, m = d.getMinutes();
    return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + (d.getHours() < 12 ? " AM" : " PM");
  }
  // Day 1 is the day the scene starts on.
  function storyDay(iso, start) {
    if (!iso || !start) return 1;
    var a = new Date(start.slice(0, 10) + "T00:00"), b = new Date(iso.slice(0, 10) + "T00:00");
    return Math.max(1, Math.round((b - a) / 86400000) + 1);
  }
  function storyClock(iso, start, full) {
    if (!iso) return "";
    var d = new Date(iso);
    return "Day " + storyDay(iso, start) + (full ? " · " + d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + ", " : " · ") + hhmm(d);
  }
  // Time of day and moon phase, the same rules the server gives the model.
  var PHASES = [["New moon", "🌑"], ["Waxing crescent", "🌒"], ["First quarter", "🌓"], ["Waxing gibbous", "🌔"],
    ["Full moon", "🌕"], ["Waning gibbous", "🌖"], ["Last quarter", "🌗"], ["Waning crescent", "🌘"]];
  function sky(iso) {
    var d = new Date(iso), h = d.getHours();
    var age = (((d - new Date(2000, 0, 6, 18, 14)) / 86400000) % 29.530588853 + 29.530588853) % 29.530588853;
    var p = PHASES[Math.floor(age / 29.530588853 * 8 + 0.5) % 8];
    return { part: h >= 21 || h < 5 ? "Night" : h < 7 ? "Dawn" : h < 18 ? "Day" : "Dusk", moon: p[0], icon: p[1] };
  }
  function nowLine(iso, start) {
    return "[Current Time: " + hhmm(new Date(iso)) + " | Day " + storyDay(iso, start) + "]";
  }
  function stripTimeTags(text, typing) {
    text = String(text || "").replace(/[*_]*\[\s*(time passed|elapsed time|current time)\s*:[^\]]*\][*_]*/gi, "");
    return (typing ? text.replace(/\[[^\]]*$/, "") : text).replace(/\s+$/, "");
  }
  // Line icons (no emoji anywhere in the interface).
  var ICONS = {
    home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    userplus: '<circle cx="10" cy="8" r="4"/><path d="M3 20a7 7 0 0 1 14 0M19 8v6M16 11h6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    chatplus: '<path d="M4 5h16v11H9l-5 4z"/><path d="M12 8v5M9.5 10.5h5"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
    panelr: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    speaker: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
    book: '<path d="M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h10"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    quote: '<path d="M7 7c-2 1-3 3-3 6h4v-4H6M15 7c-2 1-3 3-3 6h4v-4h-2"/>',
    hand: '<path d="M8 13V6a1.5 1.5 0 0 1 3 0v6M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a5 5 0 0 1-4-2l-3-4a1.5 1.5 0 0 1 2.3-2L8 14"/>',
    thought: '<path d="M7 15a4 4 0 0 1-.5-8A5 5 0 0 1 16 6a4 4 0 0 1 1 9z"/><circle cx="8" cy="19" r="1.2"/><circle cx="5" cy="21" r=".6"/>',
    down: '<path d="M7 10l5 5 5-5"/>',
    image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 8"/>',
    alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>',
    wand: '<path d="M4 20L15 9M13 7l4 4"/><path d="M18 3v3M16.5 4.5h3M20 9v2M19 10h2M9 3v2M8 4h2"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4"/>',
    send: '<path d="M4 12l16-8-6 16-3-7z"/>',
    left: '<path d="M15 6l-6 6 6 6"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
    media: '<rect x="3" y="7" width="14" height="13" rx="2"/><path d="M7 3h14v13"/><path d="M17 17l-4-4-7 7"/>',
    pin: '<path d="M12 21s-6-6-6-11a6 6 0 0 1 12 0c0 5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/>',
    skip: '<path d="M6 5l9 7-9 7z"/><path d="M18 5v14"/>',
    rewind: '<path d="M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5"/>',
    play: '<path d="M8 5l11 7-11 7z" fill="currentColor"/>',
    pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
    dots: '<circle cx="6" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18" cy="12" r="1.2"/>'
  };
  function ic(name) {
    return '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || "") + "</svg>";
  }
  function shortWhen(ts) {
    if (!ts) return "";
    var d = new Date(ts * 1000), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return clock(ts);
    if (d.toDateString() === y.toDateString()) return "Yesterday";
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  function fmtSecs(s) {
    if (!s || !isFinite(s)) return "";
    s = Math.round(s); return Math.floor(s / 60) + ":" + ("0" + s % 60).slice(-2);
  }
  function dayLabel(ts) {
    return new Date(ts * 1000).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  }

  function setNav(name) {
    document.querySelectorAll("[data-nav]").forEach(function (a) {
      a.classList.toggle("active", a.getAttribute("data-nav") === name);
    });
  }

  // ---------- auth ----------

  function showLogin(mode) {
    if (mode !== "signup" && mode !== "login") mode = location.hash === "#/signup" ? "signup" : "login";
    document.getElementById("topbar").hidden = true;
    view.className = "login-view";
    var legal = '<p class="auth-legal"><a href="/pricing">Pricing</a> · <a href="/trust">Trust &amp; safety</a> · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></p>';
    if (mode === "signup") {
      view.innerHTML =
        '<form class="login-card form" id="signupForm">' +
        '  <div class="brand big"><img class="brand-mark" src="/static/dreamnet/brand/mark-dark.png" alt=""> Dreamnet<span class="ai">.ai</span></div>' +
        '  <p class="muted">Create a free account. Chat as much as you want.</p>' +
        '  <label>Username<input name="username" autocomplete="username" minlength="3" maxlength="24" pattern="[A-Za-z0-9_]{3,24}" title="3 to 24 letters, numbers or underscores" required autofocus></label>' +
        '  <label>Password<input name="password" type="password" autocomplete="new-password" minlength="8" required></label>' +
        '  <label class="check"><input type="checkbox" name="age" required> <span>I\'m 18 or older, and adult content is legal where I live.</span></label>' +
        '  <label class="check"><input type="checkbox" name="terms" required> <span>I agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/content-policy" target="_blank" rel="noopener">Content Policy</a>, and I understand every character is a fictional adult.</span></label>' +
        '  <p class="form-error" id="loginErr"></p>' +
        '  <button class="btn primary wide">Create free account</button>' +
        '  <p class="muted auth-switch">Already have an account? <a href="#/login" id="toLogin">Sign in</a></p>' + legal +
        "</form>";
      document.getElementById("toLogin").onclick = function (e) { e.preventDefault(); history.replaceState(null, "", "#/"); showLogin("login"); };
      document.getElementById("signupForm").onsubmit = function (e) {
        e.preventDefault();
        var f = e.target, err = document.getElementById("loginErr"), btn = f.querySelector("button.primary");
        err.textContent = ""; btn.disabled = true;
        fetch("/api/signup", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: f.username.value.trim(), password: f.password.value,
            age_confirmed: f.age.checked, terms_accepted: f.terms.checked }),
        }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (res) {
            btn.disabled = false;
            if (!res.ok) { err.textContent = res.d.error || "Couldn't create the account. Try again."; return; }
            history.replaceState(null, "", "#/");
            boot();
          }).catch(function () { btn.disabled = false; err.textContent = "Couldn't reach Dreamnet. Check your connection and try again."; });
      };
      return;
    }
    view.innerHTML =
      '<form class="login-card form" id="loginForm">' +
      '  <div class="brand big"><img class="brand-mark" src="/static/dreamnet/brand/mark-dark.png" alt=""> Dreamnet<span class="ai">.ai</span></div>' +
      '  <p class="muted">Your private dark romance studio. Adults 18+ only.</p>' +
      '  <label>Username<input name="username" autocomplete="username" required autofocus></label>' +
      '  <label>Password<input name="password" type="password" autocomplete="current-password" required></label>' +
      '  <p class="form-error" id="loginErr"></p>' +
      '  <button class="btn primary wide">Sign in</button>' +
      '  <p class="muted auth-switch" id="toSignupRow" hidden>New here? <a href="#/signup" id="toSignup">Create a free account</a></p>' + legal +
      "</form>";
    fetch("/api/signup-status").then(function (r) { return r.json(); }).then(function (st) {
      if (st.open) document.getElementById("toSignupRow").hidden = false;
    }).catch(function () {});
    document.getElementById("toSignup").onclick = function (e) { e.preventDefault(); history.replaceState(null, "", "#/signup"); showLogin("signup"); };
    document.getElementById("loginForm").onsubmit = function (e) {
      e.preventDefault();
      var f = e.target;
      fetch("/api/login", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: f.username.value, password: f.password.value }),
      }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          if (!res.ok) { document.getElementById("loginErr").textContent = res.d.error || "Wrong username or password"; return; }
          boot();
        });
    };
  }

  // Desktop sidebar: collapse to a slim icon rail (remembered); hovering the rail opens it over the page.
  function wireSideToggle() {
    var b = document.getElementById("sideToggle");
    if (!b) return;
    function mark() {
      var c = document.documentElement.classList.contains("side-collapsed");
      b.title = c ? "Keep the menu open" : "Collapse menu";
      b.setAttribute("aria-label", b.title);
      b.setAttribute("aria-pressed", c ? "true" : "false");
    }
    b.onclick = function () {
      var c = document.documentElement.classList.toggle("side-collapsed");
      try { localStorage.setItem("dn-side", c ? "collapsed" : "open"); } catch (e) {}
      b.blur();
      mark();
    };
    mark();
  }

  function renderAccount() {
    var el = document.getElementById("account");
    el.innerHTML =
      '<div class="menu"><button class="btn small ghost" id="menuBtn">' + esc(state.me.username) + " ▾</button>" +
      '<div class="menu-list" id="menuList" hidden>' +
      (state.me.is_admin ? '<a href="/admin">Models &amp; usage</a>' : "") +
      '<a href="/pricing">Pricing</a><a href="/trust">Trust &amp; safety</a>' +
      '<div class="theme-row"><button type="button" data-theme="luxury">Luxury</button><button type="button" data-theme="midnight">Midnight</button><button type="button" data-theme="dusk">Dusk</button></div>' +
      '<button id="logoutBtn">Sign out</button></div></div>';
    document.getElementById("menuBtn").onclick = function () {
      var l = document.getElementById("menuList"); l.hidden = !l.hidden;
    };
    function markTheme() {
      var cur = document.documentElement.getAttribute("data-theme") || "luxury";
      el.querySelectorAll("[data-theme]").forEach(function (b) { b.classList.toggle("on", b.dataset.theme === cur); });
    }
    el.querySelectorAll("[data-theme]").forEach(function (b) {
      b.onclick = function () {
        document.documentElement.setAttribute("data-theme", b.dataset.theme);
        try { localStorage.setItem("dn-theme-v2", b.dataset.theme); } catch (e) {}
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content", b.dataset.theme === "dusk" ? "#03122F" : b.dataset.theme === "midnight" ? "#0a0a0d" : "#0B0B0C");
        markTheme();
      };
    });
    markTheme();
    document.getElementById("logoutBtn").onclick = function () {
      fetch("/api/logout", { method: "POST", credentials: "same-origin" }).then(function () { showLogin("login"); });
    };
  }

  // ---------- router ----------

  var routes = [
    [/^#?\/?$/, viewCharacters],
    [/^#\/studio$/, viewHome],
    [/^#\/characters$/, viewCharacters],
    [/^#\/character\/new$/, function () { viewGuidedCreate(); }],
    [/^#\/character\/new\/full$/, function () { viewCharacterForm(null); }],
    [/^#\/time-rules$/, viewTimeRules],
    [/^#\/images(?:\/(\d+))?$/, function (m) { viewImageCreator(m[1] ? +m[1] : 0); }],
    [/^#\/gallery$/, viewGallery],
    [/^#\/character\/(\d+)$/, function (m) { viewCharacterForm(+m[1]); }],
    [/^#\/life$/, function () { viewLifeHub(); }],
    [/^#\/life\/char\/(\d+)$/, function (m) { viewLife(0, +m[1]); }],
    [/^#\/life\/(\d+)$/, function (m) { viewLife(+m[1], 0); }],
    [/^#\/chats$/, function () { viewChat(null); }],
    [/^#\/chat\/(\d+)$/, function (m) { viewChat(+m[1]); }],
    [/^#\/novel\/new$/, function () { viewBible(null); }],
    [/^#\/novel\/(\d+)\/bible$/, function (m) { viewBible(+m[1]); }],
    [/^#\/novel\/(\d+)(?:\/ch\/(\d+))?$/, function (m) { viewStudio(+m[1], m[2] ? +m[2] : null); }],
  ];

  function route() {
    if (!state.me) return;
    if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
    var h = location.hash || "#/";
    view.className = "";
    window.scrollTo(0, 0);
    for (var i = 0; i < routes.length; i++) {
      var m = h.match(routes[i][0]);
      if (m) { routes[i][1](m); return; }
    }
    viewHome();
  }

  // ---------- home ----------

  // ---------- My Life: your own lives, and your characters' lives ----------

  var LIFE_AREAS = ["City centre", "Beach", "Suburbs", "Countryside", "Mountains", "Lakeside", "Downtown loft district", "Gated community"];
  var LIFE_COUNTRIES = ["United States", "Canada", "Mexico", "United Kingdom", "Ireland", "France", "Spain", "Portugal", "Italy", "Germany", "Netherlands", "Greece", "United Arab Emirates", "Japan", "South Korea", "Thailand", "Australia", "New Zealand", "Brazil", "Colombia", "Costa Rica", "Dominican Republic", "South Africa"];

  function viewLifeHub() {
    setNav("life");
    view.innerHTML = '<div class="loading">Loading…</div>';
    api("/app/api/life/list").then(function (L) {
      view.innerHTML =
        '<div class="section-head"><h2>' + ic("home") + ' My Life</h2><span class="hint">Build a life once and every character meets you inside it. Your active life goes into every chat.</span></div>' +
        '<h3 class="life-h">Your lives</h3><div class="life-cards">' +
        L.mine.map(function (m) {
          return '<div class="life-card' + (m.active ? " active" : "") + '"><div class="life-card-top"><b>' + esc(m.name) + "</b>" + (m.active ? '<span class="badge-on">Active</span>' : "") + "</div>" +
            '<p class="hint">' + (m.place ? esc(m.place) + " · " : "") + m.filled + " details</p>" +
            '<div class="row"><a class="btn small primary" href="#/life/' + m.id + '">' + ic("edit") + " Edit</a>" +
            (m.active ? "" : '<button type="button" class="btn small" data-activate="' + m.id + '">Make active</button>') +
            '<button type="button" class="btn small ghost" data-copy="' + m.id + '">' + ic("copy") + ' Copy</button>' +
            '<button type="button" class="btn small ghost danger" data-dellife="' + m.id + '" title="Delete">' + ic("trash") + "</button></div></div>";
        }).join("") +
        '<form class="life-card new" id="newLife"><b>Create a new life</b><input name="name" maxlength="80" placeholder="e.g. Lisbon, ten years from now"><button class="btn small primary">' + ic("plus") + " Create</button></form></div>" +
        '<h3 class="life-h">Your characters\' lives <span class="hint">their homes, work, rides and routine, used in their chats</span></h3>' +
        (L.characters.length ? '<div class="life-cards">' + L.characters.map(function (c) {
          return '<a class="life-card char" href="#/life/char/' + c.id + '">' + avatar(c) + '<div><b>' + esc(c.name) + "</b>" +
            '<p class="hint">' + (c.filled ? c.filled + " details · Edit their life" : "Build their life") + "</p></div></a>";
        }).join("") + "</div>" : '<div class="empty panel">No characters yet. <a href="#/character/new">Create one</a></div>');
      view.onclick = function (e) {
        var b = e.target.closest("[data-activate],[data-copy],[data-dellife],[data-confirmdel]");
        if (!b) return;
        if (b.dataset.activate) api("/app/api/life/" + b.dataset.activate + "/activate", { method: "POST" }).then(viewLifeHub);
        else if (b.dataset.copy) api("/app/api/life/new", { method: "POST", body: { name: "Copy of " + b.closest(".life-card").querySelector("b").textContent, copy_from: +b.dataset.copy } }).then(viewLifeHub);
        else if (b.dataset.dellife) { b.outerHTML = '<button type="button" class="btn small danger" data-confirmdel="' + b.dataset.dellife + '">Delete this life?</button>'; }
        else if (b.dataset.confirmdel) api("/app/api/life/" + b.dataset.confirmdel, { method: "DELETE" }).then(viewLifeHub);
      };
      view.onchange = null;
      view.oncontextmenu = null;
      view.onsubmit = function (e) {
        e.preventDefault();
        api("/app/api/life/new", { method: "POST", body: { name: e.target.name.value } }).then(function (r) { location.hash = "#/life/" + r.id; });
      };
    }).catch(function (err) { view.innerHTML = '<div class="empty panel">' + esc(err.message) + "</div>"; });
  }

  function viewLife(lifeId, charId) {
    setNav("life");
    view.innerHTML = '<div class="loading">Loading…</div>';
    var q = charId ? "character_id=" + charId : "id=" + lifeId;
    Promise.all([api("/app/api/life?" + q), charId ? Promise.resolve([]) : api("/app/api/characters")]).then(function (r) {
      var L = r[0], chars = r[1], data = L.data, photos = L.photos, homes = L.homes, items = L.items || {}, name = L.name, at = 0;
      var whoseLife = charId ? L.character_name + "'s" : "your";
      var target = function () { return charId ? { character_id: charId } : { id: L.id }; };
      if (!homes.length) homes = [{ name: "Main home", description: data.home || "", rooms: [] }];
      function listFor(key) {
        if (!items[key] || !items[key].length) {
          items[key] = key === "family" ? [{ type: "Father", name: "", description: "", photos: [], alive: true }, { type: "Mother", name: "", description: "", photos: [], alive: true }]
            : [{ type: L.item_sections[Object.keys(L.item_sections).filter(function (t) { return L.item_sections[t].key === key; })[0]].types[0], name: "", description: "", photos: [] }];
        }
        return items[key];
      }
      function field(f) {
        var v = data[f.key] || "";
        if (f.key === "country") return '<label>' + esc(f.label) + '<input name="country" list="lifeCountries" value="' + esc(v) + '" placeholder="Start typing"></label>' +
          '<datalist id="lifeCountries">' + LIFE_COUNTRIES.map(function (c) { return "<option>" + c + "</option>"; }).join("") + "</datalist>";
        if (f.key === "area") return '<label>' + esc(f.label) + '<input name="area" value="' + esc(v) + '"><div class="choices">' +
          LIFE_AREAS.map(function (a) { return '<button type="button" class="chip' + (v === a ? " active" : "") + '" data-area="' + a + '">' + a + "</button>"; }).join("") + "</div></label>";
        if (f.options) {
          var picked = v ? v.split(/\s*,\s*/) : [];
          return '<label class="wide">' + esc(f.label) + (f.hint ? ' <span class="hint">' + esc(f.hint) + "</span>" : "") + (f.multi ? ' <span class="hint">pick any</span>' : "") +
            '<input type="hidden" name="' + f.key + '" value="' + esc(v) + '"><div class="choices">' + f.options.map(function (o) {
              return '<button type="button" class="chip' + (picked.indexOf(o) >= 0 ? " active" : "") + '" data-opt="' + f.key + '" data-multi="' + (f.multi ? 1 : 0) + '" data-val="' + esc(o) + '">' + esc(o) + "</button>";
            }).join("") + "</div></label>";
        }
        var short = ["country", "region", "city"].indexOf(f.key) >= 0;
        return '<label>' + esc(f.label) + (f.hint ? ' <span class="hint">' + esc(f.hint) + "</span>" : "") +
          (short ? '<input name="' + f.key + '" value="' + esc(v) + '">' : '<textarea name="' + f.key + '" rows="2">' + esc(v) + "</textarea>") + "</label>";
      }
      function pic(url, delAttr) {
        return '<figure class="life-photo"><img src="' + esc(url) + '" alt="" draggable="false"><span class="wm">DreamNet · private</span>' +
          '<button type="button" class="btn small ghost" ' + delAttr + ' title="Remove">' + ic("trash") + "</button></figure>";
      }
      function photoGrid(kind) {
        var mine = photos.filter(function (p) { return p.kind === kind; });
        return '<div class="life-photos">' + mine.map(function (p) {
          return '<figure class="life-photo"><img src="' + esc(p.url) + '" alt="" draggable="false"><span class="wm">DreamNet · private</span>' +
            '<input data-note="' + esc(p.url) + '" value="' + esc(p.note) + '" placeholder="What is it?">' +
            '<button type="button" class="btn small ghost" data-del="' + esc(p.url) + '" title="Remove">' + ic("trash") + "</button></figure>";
        }).join("") + '<label class="life-add">' + ic("plus") + '<span>Add photo</span><input type="file" accept="image/jpeg,image/png,image/webp" data-up="' + kind + '" hidden></label></div>';
      }
      function describeBtn(attr, has) {
        return L.describe ? '<button type="button" class="btn small ai-desc" ' + attr + (has ? "" : " disabled") + ' title="' + (has ? "Let the AI write the description from the photo" : "Add a photo first") + '">✨ Describe from photo</button>' : "";
      }
      function itemsBuilder(title) {
        var spec = L.item_sections[title], key = spec.key, list = listFor(key);
        var person = spec.photo === "look";
        return '<h3 class="life-sub">' + (title === "Family" ? "Family members" : title === "Look" ? "Photos of the look" : title === "Habits" ? "Drinks, smokes, foods and vices" : title === "Body art" ? "Tattoos and piercings" : title === "Rides" ? "Cars, bikes and more" : "Items") + "</h3>" +
          (spec.photo ? '<p class="hint">' + (person ? (charId ? "Upload photos of how " + esc(L.character_name) + " looks. Only fictional adult characters." : "Upload photos of how you look. Only photos of yourself.") + " Photos are private and watermarked." : "Objects only, no photos of people. Photos are private and watermarked.") + " Write a description, or let the AI write it from the photo.</p>" : "") +
          '<div class="items">' + list.map(function (it, n) {
            var a = 'data-it="' + key + '" data-i="' + n + '"';
            return '<div class="item-card">' +
              '<div class="item-head"><select ' + a + ' data-f="type">' + spec.types.map(function (t) { return "<option" + (it.type === t ? " selected" : "") + ">" + t + "</option>"; }).join("") + "</select>" +
              '<input ' + a + ' data-f="name" value="' + esc(it.name) + '" placeholder="' + (title === "Family" ? "Name" : "Name, e.g. " + ({ wardrobe: "Cuban link chain", habits: "Old Fashioned", bodyart: "Black rose", rides: "Harley Street Glide", look: "Everyday look" }[key] || "")) + '">' +
              (spec.alive ? '<label class="check alive"><input type="checkbox" ' + a + ' data-f="alive"' + (it.alive !== false ? " checked" : "") + "> Alive</label>" : "") +
              '<button type="button" class="btn small ghost danger" data-delitem="' + key + "," + n + '" title="Remove">' + ic("trash") + "</button></div>" +
              (spec.photo ? '<div class="life-photos small">' + it.photos.map(function (u) { return pic(u, 'data-delitempic="' + key + "," + n + '" data-url="' + esc(u) + '"'); }).join("") +
                (it.photos.length < 6 ? '<label class="life-add">' + ic("image") + '<span>Upload a photo</span><input type="file" accept="image/jpeg,image/png,image/webp" data-itemup="' + key + "," + n + '" hidden></label>' : "") + "</div>" +
                (person ? '<label class="check consent"><input type="checkbox" data-consent="' + n + '"> ' + (charId ? "This is a fictional adult character, and I may use this photo." : "This is me, I'm 18 or older, and I may use this photo.") + "</label>" : "") : "") +
              '<textarea ' + a + ' data-f="description" rows="2" placeholder="Description">' + esc(it.description) + "</textarea>" +
              (spec.photo ? describeBtn('data-describe="' + key + "," + n + '" data-kind="' + spec.photo + '"', it.photos.length) : "") + "</div>";
          }).join("") + "</div>" +
          '<button type="button" class="btn add-item" data-additem="' + key + '">' + ic("plus") + " " + esc(spec.add) + "</button>";
      }
      function homesBuilder() {
        return '<div class="homes">' + homes.map(function (h, i) {
          return '<section class="home-card"><div class="home-head"><span class="home-tag">' + (i ? "Home " + (i + 1) : "Main home") + "</span>" +
            (homes.length > 1 ? '<button type="button" class="btn small ghost danger" data-delhome="' + i + '">' + ic("trash") + " Remove home</button>" : "") + "</div>" +
            '<label>Name of the home <input data-h="' + i + '" data-f="name" value="' + esc(h.name) + '" placeholder="e.g. The beach house"></label>' +
            '<label>Describe the home <span class="hint">style, size, the outside, the view</span><textarea data-h="' + i + '" data-f="description" rows="3" placeholder="A modern loft: concrete floors, black steel windows, rooftop deck">' + esc(h.description) + "</textarea></label>" +
            '<h4>Rooms</h4><div class="rooms">' + h.rooms.map(function (rm, j) {
              return '<div class="room"><div class="room-head"><input data-h="' + i + '" data-r="' + j + '" data-f="name" value="' + esc(rm.name) + '" placeholder="Room name">' +
                '<button type="button" class="btn small ghost danger" data-delroom="' + i + "," + j + '" title="Remove room">' + ic("trash") + "</button></div>" +
                '<textarea data-h="' + i + '" data-r="' + j + '" data-f="description" rows="2" placeholder="Describe it: colours, furniture, light, what you do in here">' + esc(rm.description) + "</textarea>" +
                '<div class="life-photos small">' + rm.photos.map(function (u) { return pic(u, 'data-delroompic="' + i + "," + j + '" data-url="' + esc(u) + '"'); }).join("") +
                (rm.photos.length < 6 ? '<label class="life-add">' + ic("image") + '<span>Add a photo of this room</span><input type="file" accept="image/jpeg,image/png,image/webp" data-roomup="' + i + "," + j + '" hidden></label>' : "") + "</div>" +
                describeBtn('data-describeroom="' + i + "," + j + '"', rm.photos.length) + "</div>";
            }).join("") + "</div>" +
            '<div class="add-room"><button type="button" class="btn" data-addroom="' + i + '">' + ic("plus") + ' Add a room</button><span class="hint">or quick add:</span><div class="choices">' +
            L.room_ideas.filter(function (n) { return !h.rooms.some(function (x) { return x.name === n; }); }).slice(0, 8).map(function (n) {
              return '<button type="button" class="chip" data-addroom="' + i + '" data-roomname="' + n + '">' + n + "</button>"; }).join("") + "</div></div></section>";
        }).join("") + (homes.length < 8 ? '<button type="button" class="btn add-home" data-addhome>' + ic("plus") + " Add another home</button>" : "") + "</div>";
      }
      function head() {
        return '<div class="section-head"><h2>' + ic("home") + " " + (charId ? esc(L.character_name) + "'s life" : "My Life") + "</h2>" +
          '<a class="btn small ghost" href="#/life">' + ic("left") + " All lives</a></div>";
      }
      function tabs() {
        return '<nav class="life-tabs">' + (charId ? "" : '<label class="life-name">Name of this life<input id="lifeName" maxlength="80" value="' + esc(name) + '"></label>') +
          L.sections.map(function (x, i) {
            var n = x.fields.filter(function (f) { return data[f.key]; }).length + (x.title === "Homes" ? homes.reduce(function (a, h) { return a + h.rooms.length; }, 0) : 0);
            return '<button type="button" class="' + (i === at ? "on" : "") + '" data-tab="' + i + '">' + esc(x.title) + (n ? " <small>" + n + "</small>" : "") + "</button>";
          }).join("") + '<button type="button" class="' + (at === -1 ? "on " : "") + 'start" data-tab="-1">Start a story</button></nav>';
      }
      function render() {
        var sec = L.sections[at], extra = "";
        if (sec.title === "Homes") extra = '<h3 class="life-sub">' + (charId ? "Their homes" : "Your homes") + '</h3><p class="hint">Describe each home and add its rooms one by one, with a photo of each if you have one. Characters will know the place.</p>' + homesBuilder();
        if (L.item_sections[sec.title]) {
          extra = itemsBuilder(sec.title);
          var used = {}; Object.keys(items).forEach(function (k) { items[k].forEach(function (it) { it.photos.forEach(function (u) { used[u] = 1; }); }); });
          var kind = L.item_sections[sec.title].photo, loose = photos.filter(function (p) { return p.kind === kind && !used[p.url]; });
          if (kind && kind !== "look" && loose.length) extra += '<h3 class="life-sub">Earlier photos</h3>' + photoGrid(kind);
        }
        view.innerHTML = head() + '<div class="life">' + tabs() +
          '<form class="panel form" id="lifeForm"><h3>' + esc(sec.title) + "</h3>" +
          (sec.title.indexOf("18+") >= 0 ? '<p class="note-line">Adults only. Everything here is between consenting adults.</p>' : "") +
          (sec.title === "Family" ? '<p class="note-line">Children are kept as family background only and never appear in romantic or intimate scenes.</p>' : "") +
          '<div class="life-fields">' + sec.fields.map(field).join("") + "</div>" + extra +
          '<p class="form-error" id="lifeErr"></p><div class="row"><button class="btn primary">Save</button>' +
          (at < L.sections.length - 1 ? '<button type="button" class="btn" data-next>Save and next</button>' : '<button type="button" class="btn" data-tab="-1">Start a story</button>') +
          "</div></form></div>";
      }
      function renderStart() {
        var they = charId ? "their" : "my";
        view.innerHTML = head() + '<div class="life">' + tabs() +
          '<form class="panel form" id="startForm"><h3>Start a story in ' + whoseLife + " life</h3>" +
          (charId ? '<p class="hint">You walk into ' + esc(L.character_name) + "'s world: their home, their work, their routine.</p>"
            : (chars.length ? '<label>Who do you meet?<select name="character">' + chars.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + "</option>"; }).join("") + "</select></label>"
              : '<p>Create a character first. <a href="#/character/new">Create one</a></p>')) +
          '<label>How does it start?<div class="choices"><button type="button" class="chip active" data-mode="daily">In ' + they + ' daily life</button><button type="button" class="chip" data-mode="point">At a point in ' + they + " life</button></div></label>" +
          '<div id="daily"><label>Where in the day?<div class="choices">' + L.daily.map(function (d, i) { return '<button type="button" class="chip' + (i ? "" : " active") + '" data-moment="' + esc(d) + '">' + esc(d) + "</button>"; }).join("") + "</div></label></div>" +
          '<div id="point" hidden><label>The point in ' + they + ' life <span class="hint">e.g. the night the shop opened; the first week in Lisbon</span><textarea name="point" rows="3"></textarea></label></div>' +
          '<p class="form-error" id="startErr"></p><div class="row"><button class="btn primary"' + (charId || chars.length ? "" : " disabled") + ">Begin the story</button></div></form></div>";
      }
      function collect() {
        var n = document.getElementById("lifeName");
        if (n) name = n.value;
        var f = document.getElementById("lifeForm");
        if (!f) return;
        L.sections[at].fields.forEach(function (x) { if (f[x.key]) data[x.key] = f[x.key].value; });
        f.querySelectorAll("[data-note]").forEach(function (i) { photos.forEach(function (p) { if (p.url === i.dataset.note) p.note = i.value; }); });
        f.querySelectorAll("[data-it]").forEach(function (el) {
          var it = items[el.dataset.it][+el.dataset.i];
          if (it) it[el.dataset.f] = el.dataset.f === "alive" ? el.checked : el.value;
        });
        f.querySelectorAll("[data-h]").forEach(function (el) {
          var h = homes[+el.dataset.h];
          if (el.dataset.r !== undefined) h.rooms[+el.dataset.r][el.dataset.f] = el.value; else h[el.dataset.f] = el.value;
        });
      }
      function save(quiet) {
        collect();
        var body = Object.assign({ data: data, photos: photos, homes: homes, items: items, name: name }, target());
        return api("/app/api/life", { method: "PUT", body: body }).then(function (res) {
          data = res.data; photos = res.photos; if (!L.id) L.id = res.id;  // homes and items stay as edited here
          if (!quiet) toast("Saved");
        });
      }
      function upload(file, kind, note) {
        if (file.size > 10 * 1024 * 1024) return Promise.reject(new Error("That picture is too big. Use one under 10 MB."));
        var t = target(), qs = "kind=" + kind + "&note=" + encodeURIComponent(note || "") + (kind === "look" ? "&consent=1" : "") + (t.character_id ? "&character_id=" + t.character_id : "&id=" + (L.id || 0));
        return save(true).then(function () { return api("/app/api/life/photos?" + qs, { method: "POST", file: file }); })
          .then(function (res) { photos = res.photos; L.id = res.id; return res.url; });
      }
      function show(i) { at = i; if (i === -1) renderStart(); else render(); }
      function redraw() { collect(); render(); }
      show(0);
      view.onclick = function (e) {
        var t = e.target.closest("[data-tab]");
        if (t) { var go = +t.dataset.tab; (at >= 0 ? save(true) : Promise.resolve()).then(function () { show(go); }).catch(function (err) { toast(err.message, true); }); return; }
        if (e.target.closest("[data-next]")) { save().then(function () { show(at + 1); }).catch(function (err) { document.getElementById("lifeErr").textContent = err.message; }); return; }
        var a = e.target.closest("[data-area]");
        if (a) { var f = document.getElementById("lifeForm"); f.area.value = a.dataset.area; f.querySelectorAll("[data-area]").forEach(function (x) { x.classList.toggle("active", x === a); }); return; }
        var op = e.target.closest("[data-opt]");
        if (op) {
          var hid = view.querySelector('input[name="' + op.dataset.opt + '"]'), multi = op.dataset.multi === "1";
          if (!multi) view.querySelectorAll('[data-opt="' + op.dataset.opt + '"]').forEach(function (x) { if (x !== op) x.classList.remove("active"); });
          op.classList.toggle("active");
          hid.value = Array.prototype.map.call(view.querySelectorAll('[data-opt="' + op.dataset.opt + '"].active'), function (x) { return x.dataset.val; }).join(", ");
          return;
        }
        var ai = e.target.closest("[data-additem]");
        if (ai) { collect(); var lst = listFor(ai.dataset.additem), sp = L.item_sections[L.sections[at].title];
          if (lst.length < 40) lst.push({ type: ai.dataset.additem === "family" ? "Brother" : sp.types[0], name: "", description: "", photos: [], alive: true }); render(); return; }
        var di = e.target.closest("[data-delitem]");
        if (di) { var kk = di.dataset.delitem.split(","); collect(); items[kk[0]].splice(+kk[1], 1); render(); return; }
        var dip = e.target.closest("[data-delitempic]");
        if (dip) { var q2 = dip.dataset.delitempic.split(","); collect(); var it2 = items[q2[0]][+q2[1]]; it2.photos = it2.photos.filter(function (u) { return u !== dip.dataset.url; });
          photos = photos.filter(function (p) { return p.url !== dip.dataset.url; }); save(true).then(render); return; }
        var ds = e.target.closest("[data-describe],[data-describeroom]");
        if (ds) {
          collect();
          var tgt, kindD;
          if (ds.dataset.describe) { var q3 = ds.dataset.describe.split(","); tgt = items[q3[0]][+q3[1]]; kindD = ds.dataset.kind; }
          else { var q4 = ds.dataset.describeroom.split(","); tgt = homes[+q4[0]].rooms[+q4[1]]; kindD = "home"; }
          if (!tgt.photos.length) return;
          ds.disabled = true; ds.textContent = "Reading the photo…";
          api("/app/api/life/describe", { method: "POST", body: { url: tgt.photos[tgt.photos.length - 1], kind: kindD } })
            .then(function (res) {
              collect();  // keep anything typed while the photo was being read
              tgt.description = tgt.description ? tgt.description + "\n" + res.description : res.description;
              render();   // on screen first, so saving reads it back from the page
              return save(true);
            })
            .then(function () { toast("Description written. Edit it however you like."); })
            .catch(function (err) { toast(err.message, true); ds.disabled = false; ds.textContent = "✨ Describe from photo"; });
          return;
        }
        var ar = e.target.closest("[data-addroom]");
        if (ar) { collect(); var hh = homes[+ar.dataset.addroom]; if (hh.rooms.length < 30) hh.rooms.push({ name: ar.dataset.roomname || "", description: "", photos: [] }); render();
          if (!ar.dataset.roomname) { var ins = view.querySelectorAll('[data-h="' + ar.dataset.addroom + '"][data-f="name"][data-r]'); if (ins.length) ins[ins.length - 1].focus(); } return; }
        var dr = e.target.closest("[data-delroom]");
        if (dr) { var ij = dr.dataset.delroom.split(","); collect(); homes[+ij[0]].rooms.splice(+ij[1], 1); render(); return; }
        if (e.target.closest("[data-addhome]")) { collect(); homes.push({ name: "", description: "", rooms: [] }); render(); return; }
        var dh = e.target.closest("[data-delhome]");
        if (dh) { collect(); homes.splice(+dh.dataset.delhome, 1); render(); return; }
        var dp = e.target.closest("[data-delroompic]");
        if (dp) { var k = dp.dataset.delroompic.split(","); collect(); var rm = homes[+k[0]].rooms[+k[1]]; rm.photos = rm.photos.filter(function (u) { return u !== dp.dataset.url; });
          photos = photos.filter(function (p) { return p.url !== dp.dataset.url; }); save(true).then(render); return; }
        var d = e.target.closest("[data-del]");
        if (d) { collect(); photos = photos.filter(function (p) { return p.url !== d.dataset.del; }); save(true).then(render); return; }
        var m = e.target.closest("[data-mode]");
        if (m) { document.querySelectorAll("[data-mode]").forEach(function (x) { x.classList.toggle("active", x === m); });
          document.getElementById("daily").hidden = m.dataset.mode !== "daily"; document.getElementById("point").hidden = m.dataset.mode !== "point"; return; }
        var mo = e.target.closest("[data-moment]");
        if (mo) document.querySelectorAll("[data-moment]").forEach(function (x) { x.classList.toggle("active", x === mo); });
      };
      view.oncontextmenu = function (e) { if (e.target.closest(".life-photo")) e.preventDefault(); };
      view.onchange = function (e) {
        var up = e.target.closest("[data-up],[data-roomup],[data-itemup]");
        if (!up || !up.files[0]) return;
        var file = up.files[0];
        if (up.dataset.itemup) {
          var q5 = up.dataset.itemup.split(","), spec5 = L.item_sections[L.sections[at].title];
          if (spec5.photo === "look") {
            var ok = view.querySelector('[data-consent="' + q5[1] + '"]');
            if (!ok || !ok.checked) { toast("Tick the box to confirm whose photo this is first.", true); up.value = ""; return; }
          }
          collect();
          var it5 = items[q5[0]][+q5[1]];
          toast("Uploading…");
          upload(file, spec5.photo, (it5.type + " " + (it5.name || "")).trim())
            .then(function (url) { it5.photos.push(url); return save(true); })
            .then(function () { render(); toast(L.describe ? "Photo added. Write a description or tap Describe from photo." : "Photo added. Give it a description."); })
            .catch(function (err) { toast(err.message, true); });
          return;
        }
        toast("Uploading…");
        if (up.dataset.roomup) {
          var k = up.dataset.roomup.split(","); collect();
          var rm = homes[+k[0]].rooms[+k[1]];
          upload(file, "home", (homes[+k[0]].name || "Home") + ": " + (rm.name || "room"))
            .then(function (url) { rm.photos.push(url); return save(true); })
            .then(function () { render(); toast("Photo added to " + (rm.name || "the room")); })
            .catch(function (err) { toast(err.message, true); });
          return;
        }
        upload(file, up.dataset.up, "").then(function () { render(); toast("Photo added. Say what it is so characters know."); }).catch(function (err) { toast(err.message, true); });
      };
      view.onsubmit = function (e) {
        e.preventDefault();
        if (e.target.id === "lifeForm") { save().catch(function (err) { document.getElementById("lifeErr").textContent = err.message; }); return; }
        var f = e.target, err = document.getElementById("startErr"), btn = f.querySelector(".btn.primary");
        var mode = f.querySelector("[data-mode].active").dataset.mode;
        var moment = (f.querySelector("[data-moment].active") || {}).dataset;
        var who = charId || +f.character.value;
        btn.disabled = true; err.textContent = ""; btn.textContent = "Setting the scene…";
        api("/app/api/life/start", { method: "POST", body: { id: L.id, character_life: !!charId, character_id: who, mode: mode, moment: moment && moment.moment, point: f.point.value } })
          .then(function (st) { return api("/app/api/conversations", { method: "POST", body: { character_id: who, location: st.location, situation: st.situation, new: true } }); })
          .then(function (res) { location.hash = "#/chat/" + res.id; })
          .catch(function (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = "Begin the story"; });
      };
    }).catch(function (err) { view.innerHTML = '<div class="empty panel">' + esc(err.message) + ' <a href="#/life">Back to all lives</a></div>'; });
  }

  function viewHome() {
    setNav("home");
    view.innerHTML = '<div class="loading">Loading…</div>';
    Promise.all([api("/app/api/novels"), api("/app/api/conversations"), api("/app/api/characters")]).then(function (r) {
      var novels = r[0], convs = r[1], chars = r[2];
      view.innerHTML =
        '<section class="hero">' +
        "  <div><h1>Write the love story <span>no one should want.</span></h1>" +
        '  <p>Your private studio for dark romance: plan the story bible, draft chapters with an AI co-author, and step into scenes with your characters.</p>' +
        '  <div class="row"><a class="btn primary" href="#/novel/new">Start a new novel</a><a class="btn" href="#/characters">Meet the characters</a></div></div>' +
        '  <div class="hero-stack">' + chars.slice(0, 3).map(function (c) { return avatar(c, "tall"); }).join("") + "</div>" +
        "</section>" +
        '<div class="section-head"><h2>Your novels</h2><a class="btn small" href="#/novel/new">+ New novel</a></div>' +
        (novels.length ? '<div class="novels">' + novels.map(function (n) {
          return '<a class="novel-card" href="#/novel/' + n.id + '">' +
            "<h3>" + esc(n.title) + "</h3>" +
            '<p class="muted">' + esc(n.premise || "No premise yet.").slice(0, 160) + "</p>" +
            '<div class="tags">' + (n.tropes || "").split(",").filter(Boolean).slice(0, 4).map(function (t) {
              return '<span class="tag">' + esc(t.trim()) + "</span>"; }).join("") + "</div>" +
            '<div class="novel-meta">' + n.chapter_count + " chapters · " + (n.word_count || 0).toLocaleString() + " words · " + ago(n.updated_at) + "</div></a>";
        }).join("") + "</div>"
          : '<div class="empty panel">No novels yet. <a href="#/novel/new">Start your first one</a> and give it a story bible.</div>') +
        '<div class="section-head"><h2>Recent roleplay</h2><a class="btn small" href="#/characters">+ New scene</a></div>' +
        (convs.length ? '<div class="conv-row">' + convs.slice(0, 6).map(convLink).join("") + "</div>"
          : '<div class="empty panel">No roleplay yet. Pick a character to start a scene.</div>');
    }).catch(function (e) { view.innerHTML = '<div class="empty">' + esc(e.message) + "</div>"; });
  }

  function convLink(cv, active) {
    return '<a class="conv' + (active ? " active" : "") + '" href="#/chat/' + cv.id + '">' + avatar(cv) +
      '<div class="meta"><b>' + esc(cv.name) + (cv.novel_title ? ' <small class="muted">· ' + esc(cv.novel_title) + "</small>" : "") +
      "</b><span>" + esc((cv.last || "").replace(/\*/g, "")) + "</span></div></a>";
  }

  // ---------- characters ----------

  function wantsPhoto(t) {
    return /\bselfie\b/i.test(t) || /\b(send|show|take|snap|text)\b[^.?!]{0,40}\b(pic|pics|picture|photo|photos|image)\b/i.test(t);
  }
  function modelLabel(id) {
    var m = state.models.filter(function (x) { return x.model_id === id; })[0];
    return m ? m.display_name : (id || "").split("/").pop();
  }
  function genderIs(g, tab) { return tab === "trans" ? /^trans /.test(g || "") : g === tab; }
  // The male or female side of a gender, for voices and names: a trans man is male, a trans woman female.
  function voiceGender(g) { return g === "male" || g === "trans man" ? "male" : "female"; }

  // Explore: every character as a big photo card, with search, gender tabs and tag filters.
  var explore = { q: "", g: "", tag: "" };
  function viewCharacters() {
    setNav("characters");
    api("/app/api/characters").then(function (chars) {
      var counts = {};
      chars.forEach(function (c) {
        (c.tags || "").split(",").map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean)
          .forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
      });
      var tags = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); }).slice(0, 18);
      var genders = [["", "All"], ["female", "Women"], ["male", "Men"], ["non-binary", "Non-binary"], ["trans", "Trans"]]
        .filter(function (g) { return !g[0] || chars.some(function (c) { return genderIs(c.gender, g[0]); }); });
      view.innerHTML =
        '<div class="explore-head"><div><h2>Explore</h2><p class="muted lead">Pick someone to start a scene, or make someone new.</p></div>' +
        '<div class="row"><a class="btn primary" href="#/character/new">+ Create character</a><a class="btn" href="#/images">' + ic("wand") + " Create image</a></div></div>" +
        '<div class="explore-bar"><input type="search" id="exQ" placeholder="Search by name, job, trait…" value="' + esc(explore.q) + '">' +
        (genders.length > 2 ? '<div class="tabs">' + genders.map(function (g) {
          return '<button type="button" class="chip' + (explore.g === g[0] ? " on" : "") + '" data-g="' + g[0] + '">' + g[1] + "</button>"; }).join("") + "</div>" : "") +
        "</div>" +
        (tags.length ? '<div class="explore-tags">' + tags.map(function (t) {
          return '<button type="button" class="tag' + (explore.tag === t ? " on" : "") + '" data-tag="' + esc(t) + '">#' + esc(t) + "</button>"; }).join("") + "</div>" : "") +
        '<div class="grid explore-grid" id="exGrid"></div>';
      function match(c) {
        if (explore.g && !genderIs(c.gender, explore.g)) return false;
        var tl = (c.tags || "").toLowerCase().split(",").map(function (t) { return t.trim(); });
        if (explore.tag && tl.indexOf(explore.tag) < 0) return false;
        if (explore.q) {
          var hay = [c.name, c.tagline, c.tags, c.persona, c.appearance].join(" ").toLowerCase();
          return explore.q.toLowerCase().split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
        }
        return true;
      }
      function draw() {
        var list = chars.filter(match);
        var grid = document.getElementById("exGrid");
        grid.innerHTML = list.map(function (c) {
          return '<div class="card" data-chat="' + c.id + '">' + avatar(c) +
            '<div class="card-acts"><a class="edit-link" href="#/character/' + c.id + '" title="Edit">✎</a>' +
            (state.me.portrait_gen ? '<a class="edit-link" href="#/images/' + c.id + '" title="Create pictures">' + ic("image") + "</a>" : "") + "</div>" +
            '<div class="info"><h3>' + esc(c.name) + " <small>" + c.age + "</small></h3><p>" + esc(c.tagline) + "</p>" +
            '<div class="tags">' + c.tags.split(",").filter(Boolean).slice(0, 4).map(function (t) {
              return '<span class="tag">' + esc(t.trim()) + "</span>"; }).join("") + "</div>" +
            '<span class="btn small primary card-chat">' + ic("chat") + " Chat</span></div></div>";
        }).join("") +
          (list.length ? "" : '<div class="empty panel">No one matches. <button type="button" class="btn small" id="exClear">Clear filters</button></div>') +
          '<a class="card new" href="#/character/new"><span class="plus">+</span>Create a character</a>';
        var clr = document.getElementById("exClear");
        if (clr) clr.onclick = function () { explore = { q: "", g: "", tag: "" }; viewCharacters(); };
        grid.querySelectorAll("[data-chat]").forEach(function (el) {
          el.onclick = function (e) {
            if (e.target.closest(".edit-link")) return;
            var cid = +el.getAttribute("data-chat"), ch = chars.filter(function (x) { return x.id === cid; })[0] || {};
            api("/app/api/conversations").then(function (list) {
              var last = list.filter(function (cv) { return cv.character_id === cid && !cv.novel_id; })[0];
              newScene({ character_id: cid }, ch.name, { resume: last ? last.id : null });
            });
          };
        });
      }
      document.getElementById("exQ").oninput = function () { explore.q = this.value.trim(); draw(); };
      view.querySelectorAll("[data-g]").forEach(function (b) {
        b.onclick = function () { explore.g = b.dataset.g;
          view.querySelectorAll("[data-g]").forEach(function (x) { x.classList.toggle("on", x === b); }); draw(); };
      });
      view.querySelectorAll("[data-tag]").forEach(function (b) {
        b.onclick = function () { explore.tag = explore.tag === b.dataset.tag ? "" : b.dataset.tag;
          view.querySelectorAll("[data-tag]").forEach(function (x) { x.classList.toggle("on", x.dataset.tag === explore.tag); }); draw(); };
      });
      draw();
    });
  }

  var TRAITS = ["possessive", "morally grey", "obsessive", "protective", "cold", "brooding", "dominant", "jealous",
    "charming", "ruthless", "tortured past", "sarcastic", "tender underneath", "dangerous", "forbidden"];

  // Guided character creation: one choice per screen, like a character creator. Everything it picks fills the
  // full form, where the AI writes the rest and anything can still be edited. Every character is an adult.
  var SWATCH = {
    skin: [["Porcelain", "#F6E3D4"], ["Fair", "#EBC8A8"], ["Golden", "#D9A577"], ["Tan", "#C08552"], ["Brown", "#8D5534"], ["Deep", "#5A3420"]],
    hair: [["Black", "#151518"], ["Dark brown", "#3f281d"], ["Chestnut", "#7b4a2c"], ["Auburn", "#8f3a20"], ["Copper red", "#c25a2c"],
      ["Blonde", "#e2c27a"], ["Platinum", "#efe6cf"], ["Silver", "#c3c4cc"], ["White", "#f4f4f4"], ["Blue-black", "#1e2a4a"]],
    eyes: [["Brown", "#5b3a22"], ["Hazel", "#8e6b3a"], ["Amber", "#c98a2b"], ["Green", "#4f7a4a"], ["Blue", "#5b8fc7"],
      ["Grey", "#9aa3ad"], ["Violet", "#8a6bb8"], ["Crimson", "#a3262f"], ["Black", "#151518"]]
  };
  var NAMES = {
    male: ["Dante", "Lucien", "Kael", "Nikolai", "Rafael", "Silas", "Damien", "Elias", "Matteo", "Viktor", "Cassian", "Rowan"],
    female: ["Valentina", "Seraphina", "Mara", "Elena", "Isolde", "Noor", "Sienna", "Vesper", "Lilith", "Ines", "Katya", "Aurelia"],
    "trans woman": ["Valentina", "Seraphina", "Isolde", "Vesper", "Aurelia", "Noor", "Katya", "Lilith", "Ines", "Mara"],
    "trans man": ["Dante", "Lucien", "Kael", "Silas", "Elias", "Rowan", "Cassian", "Matteo", "Viktor", "Rafael"],
    "non-binary": ["Ash", "Riven", "Sage", "Wren", "Onyx", "Morgan", "Jude", "Ellis", "Nova", "Raven"]
  };
  var SURNAMES = ["Moretti", "Volkov", "Vale", "Draven", "Castellano", "Blackwood", "Ashford", "Kross", "Sinclair", "Delacroix", "Varga", "Thorne"];
  // Realistic photos on choice tiles, made once on the user's ComfyUI. Loaded one at a time so the
  // browser keeps connections free; without ComfyUI the tiles just show their names.
  var tilePhotos = {}, photosOff = false;
  function photoUrl(set, key, g) {
    return "/app/api/option-image?set=" + encodeURIComponent(set) + "&key=" + encodeURIComponent(key) + (g ? "&g=" + encodeURIComponent(g) : "");
  }
  function photoSpan(set, key, g) {
    var url = photoUrl(set, key, g), have = tilePhotos[url];
    if (photosOff && !have) return "";
    return '<span class="ph' + (have ? " ready" : "") + '" data-photo="' + esc(url) + '"' + (have ? ' style="background-image:url(' + have + ')"' : "") + "></span>";
  }
  var photoQueue = Promise.resolve();
  function loadPhotos(root) {
    var spans = [].slice.call(root.querySelectorAll(".ph[data-photo]:not(.ready)"));
    spans.forEach(function (sp) {
      photoQueue = photoQueue.then(function () {
        var url = sp.dataset.photo;
        if (tilePhotos[url]) { sp.style.backgroundImage = "url(" + tilePhotos[url] + ")"; sp.classList.add("ready"); return; }
        if (photosOff || !document.body.contains(sp)) return;
        return fetch(url, { credentials: "same-origin" }).then(function (r) {
          if (r.status === 503) { photosOff = true; document.querySelectorAll(".ph:not(.ready)").forEach(function (x) { x.remove(); }); return; }
          if (!r.ok) return;
          return r.blob().then(function (b) {
            tilePhotos[url] = URL.createObjectURL(b);
            document.querySelectorAll('.ph[data-photo="' + url.replace(/"/g, '\\"') + '"]').forEach(function (x) {
              x.style.backgroundImage = "url(" + tilePhotos[url] + ")"; x.classList.add("ready"); });
          });
        }).catch(function () {});
      });
    });
  }
  function wizardSteps() {
    var t = function (list) { return list.map(function (x) { return { v: x }; }); };
    return [
      { key: "gender", title: "Who are they?", pick: "one", need: true, items: t(["female", "male", "trans woman", "trans man", "non-binary"]) },
      { key: "kind", title: "What are they?", pick: "one", need: true, note: "Supernatural is welcome; they still look like a real person.",
        items: t(["Human", "Vampire", "Elf", "Demon", "Fae", "Werewolf", "Witch or warlock", "Fallen angel"]),
        extra: { key: "heritage", title: "Heritage", pick: "one", items: t(["East Asian", "Black", "White", "Latino or Latina",
          "Arab", "South Asian", "Mediterranean", "Slavic", "Mixed"]) },
        swatch: { key: "skin", title: "Skin tone" } },
      { key: "hair_style", title: "Hair and eyes", pick: "one", need: true,
        items: t(["Long and straight", "Long and wavy", "Curly", "Braided", "Ponytail", "Bun",
          "Short", "Pixie cut", "Buzzed", "Slicked back", "Messy", "Locs"]),
        swatch: { key: "hair", title: "Hair colour" }, swatch2: { key: "eyes", title: "Eye colour" } },
      { key: "build", title: "Body", pick: "one", need: true,
        items: t(["Slim", "Lean", "Athletic", "Curvy", "Voluptuous", "Muscular", "Broad-shouldered", "Full-figured"]),
        extra: { key: "height", title: "Height", pick: "one", items: t(["Petite", "Average height", "Tall", "Towering"]) } },
      { key: "chest", title: "Curves", pick: "one", note: "Optional.", when: function (p) { return voiceGender(p.gender) === "female" || p.gender === "non-binary"; },
        items: t(["Flat", "Small", "Medium", "Large", "Extra large"]),
        extra: { key: "butt", title: "Butt", pick: "one", items: t(["Small", "Medium", "Large", "Extra large"]) } },
      { key: "butt", title: "Butt", pick: "one", note: "Optional.", when: function (p) { return voiceGender(p.gender) === "male" && p.gender !== "non-binary"; },
        items: t(["Small", "Medium", "Large", "Extra large"]) },
      { key: "name", title: "Name, age and voice", form: true },
      { key: "personality", title: "Personality", pick: 3, need: true, note: "Pick up to three.",
        items: t(["Seductive", "Shy", "Sweet", "Playful", "Passionate", "Adventurous", "Confident",
          "Charming", "Witty", "Dominant", "Submissive", "Mischievous", "Caring", "Sassy",
          "Tsundere", "Yandere", "Intense", "Mysterious", "Intellectual", "Possessive",
          "Cold", "Brooding", "Ruthless", "Protective"]) },
      { key: "job", title: "Occupation", pick: "one", custom: true,
        items: t(["Mafia boss", "Bratva enforcer", "Assassin", "Bodyguard", "Billionaire CEO", "Detective",
          "Doctor", "Nurse", "Lawyer", "Artist", "Bartender", "Tattoo artist", "Musician",
          "Model", "Dancer", "Dominatrix", "Professor", "Chef", "Soldier", "Hacker",
          "Thief", "Street racer", "Royal heir", "Priest or priestess", "Surgeon", "Journalist"]) },
      { key: "relationship", title: "Who are they to you?", pick: "one", custom: true,
        items: t(["Stranger", "Lover", "Crush", "Ex", "Rival", "Boss", "Colleague", "Neighbor",
          "Roommate", "Your bodyguard", "Captor", "Arranged marriage", "Fake dating", "Enemy",
          "Secret admirer", "Friend", "Mentor", "Owes you a debt", "You owe them"]) },
      { key: "hobbies", title: "Hobbies", pick: 3, note: "Optional. Pick up to three.", custom: true,
        items: t(["Gaming", "Photography", "Yoga", "Reading", "Singing", "Baking", "Martial arts",
          "Dancing", "Cooking", "Cosplay", "Weightlifting", "Writing", "Gardening", "Painting",
          "Swimming", "Hiking", "Playing guitar", "Running", "Rock climbing", "Chess", "Wine",
          "Motorcycles", "Shooting", "Poker"]) },
      { key: "turn_ons", title: "Turn-ons", pick: 4, note: "Optional. Pick up to four; only between consenting adults.", custom: true,
        items: t(["Lingerie", "Roleplay", "High heels", "Stockings", "Being in control", "Giving up control",
          "Spanking", "Collars", "Latex", "Slow and tender", "Praise", "Teasing", "Jealousy",
          "Restraints", "Being watched", "Muscle worship", "Feet", "Vanilla"]) },
      { key: "story", title: "First message and scenario", story: true }
    ];
  }
  function viewGuidedCreate() {
    setNav("create");
    var all = wizardSteps(), steps = all, at = 0, picks = { age: 25, sound: "clear", accent: "" };
    function chosen(key) { var v = picks[key]; return Array.isArray(v) ? v : v ? [v] : []; }
    function tiles(st) {
      return '<div class="wiz-tiles">' + st.items.map(function (it) {
        var on = chosen(st.key).indexOf(it.v) >= 0;
        return '<button type="button" class="wiz-tile' + (on ? " on" : "") + '" data-k="' + st.key + '" data-v="' + esc(it.v) + '">' +
          photoSpan(st.key, st.key === "hair_style" && picks.hair ? picks.hair + ", " + it.v : it.v, st.key === "gender" ? "" : picks.gender) + '<span class="lbl">' + esc(it.v.charAt(0).toUpperCase() + it.v.slice(1)) + "</span></button>";
      }).join("") + "</div>";
    }
    // Colours (skin, hair, eyes) are photo tiles too, so "Blonde" shows real blonde hair.
    function swatches(sw) {
      return '<h4 class="wiz-sub">' + sw.title + '</h4><div class="wiz-tiles' + (sw.key === "hair" ? "" : " macro") + '">' + SWATCH[sw.key].map(function (x) {
        return '<button type="button" class="wiz-tile' + (picks[sw.key] === x[0] ? " on" : "") + '" data-k="' + sw.key + '" data-v="' + x[0] + '">' +
          photoSpan(sw.key, x[0], picks.gender) + '<span class="lbl"><i class="dot" style="--sw:' + x[1] + '"></i>' + x[0] + "</span></button>";
      }).join("") + "</div>";
    }
    function ready(st) {
      if (st.story) return true;
      if (st.form) return (picks.name || "").trim() && +picks.age >= 18;
      return !st.need || chosen(st.key).length;
    }
    function draw() {
      steps = all.filter(function (x) { return !x.when || x.when(picks); });
      var st = steps[at];
      var body;
      if (st.story) {
        body = '<p class="hint">Optional. Leave a box empty and the AI writes it from your picks.</p>' +
          '<label class="wiz-custom">First message <span class="hint">how they open the first chat</span><textarea data-story="greeting" rows="3" maxlength="2000" placeholder="*She doesn\'t look up from the cards.* &quot;You\'re late.&quot;">' + esc(picks.greeting || "") + "</textarea></label>" +
          '<label class="wiz-custom">Scenario <span class="hint">where your story starts</span><textarea data-story="scenario" rows="3" maxlength="1500" placeholder="You walk into her casino to pay back your brother\'s debt.">' + esc(picks.scenario || "") + "</textarea></label>" +
          '<label class="wiz-custom">Tags <span class="hint">comma-separated, used on Explore</span><input data-story="extra_tags" maxlength="200" value="' + esc(picks.extra_tags || "") + '" placeholder="slow burn, enemies to lovers"></label>';
      } else if (st.form) {
        var acc = [["", "Pick later"], ["irish", "Irish"], ["french", "French"], ["german", "German"], ["nordic", "Nordic"], ["italian", "Italian"], ["russian", "Russian"]];
        var snd = [["clear", "Clear"], ["innocent", "Innocent"], ["mysterious", "Mysterious"], ["villain", "Villain"], ["possessed", "Possessed"]];
        body = '<div class="wiz-name"><label>Character name<div class="row"><input id="wName" maxlength="60" value="' + esc(picks.name || "") + '" placeholder="Name">' +
          '<button type="button" class="btn small ghost" id="wRandom" title="Random name">Random</button></div></label>' +
          '<label>Age <span class="hint">18 or older</span><div class="wiz-age"><button type="button" class="btn small ghost" data-age="-1">‹</button>' +
          '<input id="wAge" type="number" min="18" max="9999" value="' + picks.age + '"><button type="button" class="btn small ghost" data-age="1">›</button></div></label></div>' +
          '<h4 class="wiz-sub">Voice accent <span class="hint">every accent speaks English</span></h4><div class="choices">' + acc.map(function (a) {
            return '<button type="button" class="chip' + (picks.accent === a[0] ? " on" : "") + '" data-k="accent" data-v="' + a[0] + '">' + a[1] + "</button>"; }).join("") + "</div>" +
          '<h4 class="wiz-sub">Voice sound</h4><div class="choices">' + snd.map(function (a) {
            return '<button type="button" class="chip' + (picks.sound === a[0] ? " on" : "") + '" data-k="sound" data-v="' + a[0] + '">' + a[1] + "</button>"; }).join("") + "</div>" +
          '<div class="row"><button type="button" class="btn small" id="wHear">▶ Hear the voice</button><span class="hint" id="wHearSt"></span></div>';
      } else {
        body = (st.note ? '<p class="hint">' + st.note + "</p>" : "") +
          (st.items.length > 12 ? '<input type="search" class="wiz-search" placeholder="Search" aria-label="Search">' : "") +
          tiles(st) +
          (st.custom ? '<label class="wiz-custom">Custom <span class="hint">write your own</span><input data-custom="' + st.key + '" maxlength="120" value="' + esc(picks[st.key + "_custom"] || "") + '"></label>' : "") +
          (st.extra ? '<h4 class="wiz-sub">' + st.extra.title + "</h4>" + tiles(st.extra) : "") +
          (st.swatch ? swatches(st.swatch) : "") + (st.swatch2 ? swatches(st.swatch2) : "");
      }
      view.innerHTML = '<div class="wizard panel form">' +
        '<div class="wiz-top"><span class="hint"><img class="brand-mark" src="/static/dreamnet/brand/mark-dark.svg" alt=""> Step ' + (at + 1) + " of " + steps.length + '</span><a class="hint" href="#/character/new/full">Skip to the full form</a></div>' +
        '<div class="wiz-dots">' + steps.map(function (s2, i) { return '<span class="' + (i < at ? "done" : i === at ? "now" : "") + '"></span>'; }).join("") + "</div>" +
        "<h2>" + esc(st.title) + "</h2>" + body +
        '<div class="row wiz-nav">' + (at ? '<button type="button" class="btn ghost" id="wBack">← Back</button>' : "") +
        '<button type="button" class="btn primary" id="wNext"' + (ready(st) ? "" : " disabled") + ">" + (at === steps.length - 1 ? "Create character →" : "Next →") + "</button></div></div>";
      wire(st);
      loadPhotos(view);
    }
    function wire(st) {
      var w = view.querySelector(".wizard"), next = document.getElementById("wNext");
      w.onclick = function (e) {
        var b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.k) {
          var k = b.dataset.k, v = b.dataset.v, owner = steps[at].key === k ? steps[at] : (steps[at].extra && steps[at].extra.key === k ? steps[at].extra : null);
          if (owner && typeof owner.pick === "number") {
            var cur = chosen(k), i = cur.indexOf(v);
            if (i >= 0) cur.splice(i, 1); else if (cur.length < owner.pick) cur.push(v); else { toast("Up to " + owner.pick + ". Unpick one first."); return; }
            picks[k] = cur;
          } else { picks[k] = picks[k] === v && !(steps[at].form) ? "" : v; }
          if (st.form) { picks.name = document.getElementById("wName").value; picks.age = +document.getElementById("wAge").value || 18; }
          draw();
          if (owner && owner.pick === "one" && k === st.key && !st.extra && !st.swatch && !st.custom && ready(st)) { at++; draw(); }  // single choice: move on
        } else if (b.id === "wBack") { at--; draw(); }
        else if (b.id === "wNext") {
          if (at < steps.length - 1) { at++; draw(); } else finish();
        } else if (b.id === "wRandom") {
          var g = NAMES[picks.gender] || NAMES.female;
          document.getElementById("wName").value = g[Math.floor(Math.random() * g.length)] + " " + SURNAMES[Math.floor(Math.random() * SURNAMES.length)];
          picks.name = document.getElementById("wName").value; next.disabled = !ready(st);
        } else if (b.id === "wHear") {
          hearVoice(document.getElementById("wHearSt"));
        } else if (b.dataset.age) {
          var a = document.getElementById("wAge"); a.value = Math.max(18, (+a.value || 18) + +b.dataset.age); picks.age = +a.value;
        }
      };
      w.oninput = function (e) {
        if (e.target.id === "wName") picks.name = e.target.value;
        if (e.target.id === "wAge") picks.age = +e.target.value;
        if (e.target.dataset.custom) picks[e.target.dataset.custom + "_custom"] = e.target.value;
        if (e.target.dataset.story) picks[e.target.dataset.story] = e.target.value;
        if (e.target.classList.contains("wiz-search")) {
          var q = e.target.value.trim().toLowerCase();
          w.querySelectorAll(".wiz-tiles:first-of-type .wiz-tile").forEach(function (t) { t.hidden = q && t.dataset.v.toLowerCase().indexOf(q) < 0; });
        }
        next.disabled = !ready(st);
      };
    }
    function ageGroupOf(age) { return age <= 25 ? "young" : age <= 35 ? "middle" : age <= 60 || age > 100 ? "older" : "elder"; }
    function hearVoice(st) {
      var g = voiceGender(picks.gender), name = (picks.name || "").trim() || "me";
      var line = picks.sound === "innocent" ? "Hi. I didn't think you'd actually come. I'm glad you did." :
        picks.sound === "villain" ? "You came all this way to see " + name + ". Brave. Or foolish." :
        picks.sound === "possessed" ? "Don't run. I always find you. Always." : "Close the door. We need to talk, you and I.";
      var body = { text: '"' + line + '"', mode: "words", tone: "natural" };
      if (picks.accent) body.style = { accent: picks.accent, age: ageGroupOf(+picks.age || 25), gender: g, sound: picks.sound };
      else body.voice = g === "male" ? "en-US-AndrewNeural" : "en-US-AvaNeural";
      st.textContent = "Loading…";
      fetch("/app/api/tts", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
        .then(function (r) {
          if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || "Voice unavailable"); });
          return r.blob();
        })
        .then(function (blob) { st.textContent = ""; playAudio(blob, picks.accent ? picks.sound : null); })
        .catch(function (e) { st.textContent = e.message; });
    }
    function list(key) {
      var v = chosen(key).slice(), c = (picks[key + "_custom"] || "").trim();
      if (c) v.push(c);
      return v;
    }
    function finish() {
      if (+picks.age < 18) { toast("Characters must be 18 or older.", true); return; }
      var g = picks.gender || "female", kind = picks.kind && picks.kind !== "Human" ? picks.kind.toLowerCase() : "";
      var look = [picks.height, picks.build ? picks.build.toLowerCase() + " build" : "",
        picks.chest ? (picks.chest === "Flat" ? "flat chest" : picks.chest.toLowerCase() + " bust") : "",
        picks.butt ? picks.butt.toLowerCase() + " butt" : ""].filter(Boolean).join(", ");
      var appearance = [
        (picks.heritage ? picks.heritage + " " : "") + (kind ? kind : g === "male" ? "man" : g === "female" ? "woman" : g.indexOf("trans") === 0 ? g : "person") + (look ? ", " + look.toLowerCase() : "") + ".",
        picks.skin ? picks.skin + " skin." : "",
        picks.hair || picks.hair_style ? (picks.hair ? picks.hair + " hair" : "Hair") + (picks.hair_style ? ", " + picks.hair_style.toLowerCase() : "") + "." : "",
        picks.eyes ? picks.eyes + " eyes." : ""
      ].filter(Boolean).join(" ");
      appearance = appearance.charAt(0).toUpperCase() + appearance.slice(1);
      var pers = list("personality"), job = list("job")[0] || "", rel = list("relationship")[0] || "";
      var P = function (v) { return { value: v, secret: false }; }, profile = {};
      if (look) profile.height_build = P(look);
      if (picks.skin) profile.skin = P(picks.skin + (picks.heritage ? ", " + picks.heritage : ""));
      if (picks.hair || picks.hair_style) profile.hair = P([picks.hair, picks.hair_style].filter(Boolean).join(", ").toLowerCase());
      if (picks.eyes) profile.eyes = P(picks.eyes);
      if (kind) profile.species = P(picks.kind);
      if (pers.length) profile.temperament = P(pers.join(", "));
      if (job) profile.job = P(job);
      if (rel) profile.relationship = P(rel);
      if (list("hobbies").length) profile.likes = P(list("hobbies").join(", "));
      if (list("turn_ons").length) profile.turn_ons = P(list("turn_ons").join(", "));
      var age = +picks.age, ageGroup = ageGroupOf(age);
      var scenario = (picks.scenario || "").trim(), extraTags = (picks.extra_tags || "").split(",").map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean);
      if (scenario) profile.how_met = P(scenario);
      var c = {
        name: picks.name.trim(), age: age, gender: g, tagline: "", appearance: appearance,
        persona: picks.name.trim() + " is " + (pers.length ? pers.join(", ").toLowerCase() : "hard to read") + "." +
          (job ? " Works as: " + job + "." : "") + (rel ? " To you: " + rel + "." : "") + (scenario ? " Scenario: " + scenario : ""),
        greeting: (picks.greeting || "").trim(), tags: pers.concat(job ? [job] : []).map(function (x) { return x.toLowerCase(); })
          .concat(extraTags).filter(function (x, i, a) { return a.indexOf(x) === i; }).join(", "), color: "#D4AF37", avatar: "", profile: profile,
        voice_style: picks.accent ? JSON.stringify({ accent: picks.accent, age: ageGroup, gender: voiceGender(g), sound: picks.sound }) : ""
      };
      var idea = "A " + (pers.join(", ").toLowerCase() || "") + " " + (kind || (g === "male" ? "man" : g === "female" ? "woman" : g.indexOf("trans") === 0 ? g : "person")) +
        (job ? ", " + job.toLowerCase() : "") + (rel ? ", who is " + rel.toLowerCase() + " to the user" : "") + ".";
      viewCharacterForm(null, { c: c, idea: idea });
    }
    draw();
  }

  function viewCharacterForm(id, guided) {
    setNav(id ? "characters" : "create");
    var load = Promise.all([id ? api("/app/api/characters/" + id) : Promise.resolve(guided ? guided.c : {
      name: "", age: 30, gender: "male", tagline: "", appearance: "", persona: "", greeting: "", tags: "", color: "#D4AF37", avatar: "", profile: {},
    }), api("/app/api/profile-fields")]);
    load.then(function (r) {
      var c = r[0], sections = r[1], prof = c.profile || {};
      view.innerHTML =
        '<div class="create">' +
        '<div class="preview form"><div class="card" id="pv"></div>' + portraitSection(id, c) + "</div>" +
        '<form class="panel form" id="charForm">' +
        "<h2>" + (id ? "Edit " + esc(c.name) : "Create a character") + "</h2>" +
        '<div class="two"><label>Name<input name="name" required maxlength="60" value="' + esc(c.name) + '"></label>' +
        '<label>Age <span class="hint">18 or older</span><input name="age" type="number" min="18" max="9999" required value="' + esc(c.age) + '"></label></div>' +
        '<div class="two"><label>Gender<select name="gender">' + ["male", "female", "trans woman", "trans man", "non-binary"].map(function (g) {
          return "<option" + (c.gender === g ? " selected" : "") + ">" + g + "</option>"; }).join("") + "</select></label>" +
        '<label>Colour<input name="color" type="color" value="' + esc(c.color) + '"></label></div>' +
        '<div class="ai-box"><div class="ai-head"><b>✨ Build with AI</b><span class="hint">or fill everything in yourself below; you can mix both</span></div>' +
        '<textarea id="aiIdea" rows="2" placeholder="Your idea, e.g. a possessive vampire art dealer in Prague who collects debts in blood"></textarea>' +
        '<div class="row"><button type="button" class="btn small primary" data-ai="empty">Fill empty fields</button>' +
        '<button type="button" class="btn small" data-ai="all">Write everything from the idea</button><span class="hint" id="aiStatus"></span></div></div>' +
        '<label><span class="lbl">Tagline ' + aiBtn("tagline") + '</span><input name="tagline" maxlength="160" placeholder="Mafia heir who never asks twice" value="' + esc(c.tagline) + '"></label>' +
        '<label>Traits <span class="hint">click to add to the personality</span><div class="choices">' +
        TRAITS.map(function (t) { return '<button type="button" class="chip" data-trait="' + t + '">' + t + "</button>"; }).join("") + "</div></label>" +
        '<label><span class="lbl">Personality and backstory ' + aiBtn("persona") + '</span><textarea name="persona" rows="5" required placeholder="Who they are, what they want, what they hide, how they talk.">' + esc(c.persona) + "</textarea></label>" +
        '<label><span class="lbl">Appearance ' + aiBtn("appearance") + '</span><textarea name="appearance" rows="3" placeholder="Lifelike detail, even for supernatural characters: skin, hair, eyes, build, scars, clothes.">' + esc(c.appearance) + "</textarea></label>" +
        profileSection(sections, prof) +
        '<label><span class="lbl">Opening line ' + aiBtn("greeting") + ' <span class="hint">how they greet you in a new scene: &quot;words&quot;, *actions*, `thoughts`</span></span><textarea name="greeting" rows="3">' + esc(c.greeting) + "</textarea></label>" +
        '<div class="two"><label>Tags <span class="hint">comma separated</span><input name="tags" value="' + esc(c.tags) + '"></label>' +
        '<label>Portrait URL <span class="hint">optional, a photo-realistic image</span><input name="avatar" value="' + esc(c.avatar) + '"></label></div>' +
        voiceSection(c) +
        '<p class="form-error" id="charErr"></p>' +
        '<div class="row"><button class="btn primary">' + (id ? "Save changes" : "Create character") + "</button>" +
        (id ? '<a class="btn" href="#/life/char/' + id + '">' + ic("home") + " Their life: home, work, rides</a>" : "") +
        (id ? '<button type="button" class="btn ghost danger" id="delChar">Delete</button>' : "") + "</div>" +
        "</form></div>";
      var form = document.getElementById("charForm");
      function preview() {
        var d = { name: form.name.value || "Name", age: form.age.value, tagline: form.tagline.value, color: form.color.value, avatar: form.avatar.value };
        document.getElementById("pv").innerHTML = avatar(d) + '<div class="info"><h3>' + esc(d.name) + " <small>" + esc(d.age) + "</small></h3><p>" + esc(d.tagline) + "</p></div>";
      }
      form.oninput = preview; preview();
      wireVoiceSection(form, c);
      if (guided) {  // came from the guided creator: let the AI write what the picks didn't cover
        document.getElementById("aiIdea").value = guided.idea;
        setTimeout(function () { var b = form.querySelector('[data-ai="empty"]'); if (b) b.click(); }, 0);
      }
      form.addEventListener("click", function (e) {
        var lock = e.target.closest("[data-secret]");
        if (lock) { setSecret(lock, lock.dataset.secret !== "1"); return; }
        var b = e.target.closest("[data-ai]");
        if (!b) return;
        e.preventDefault();
        var scope = b.dataset.ai, status = document.getElementById("aiStatus");
        if (scope === "all" && !document.getElementById("aiIdea").value.trim() && !confirm("Rewrite every field from scratch? What you've written will be replaced.")) return;
        var body = { character: {}, profile: collectProfile(form), idea: document.getElementById("aiIdea").value, scope: scope };
        ["name", "age", "gender", "tagline", "appearance", "persona", "greeting", "tags"].forEach(function (k) { body.character[k] = form[k].value; });
        if (scope === "all" || scope === "empty") status.textContent = "Writing the character…";
        form.querySelectorAll("[data-ai]").forEach(function (x) { x.disabled = true; });
        b.classList.add("busy");
        api("/app/api/characters/ai-fill", { method: "POST", body: body }).then(function (res) {
          Object.keys(res.character).forEach(function (k) { if (form[k]) form[k].value = res.character[k]; });
          Object.keys(res.profile).forEach(function (k) {
            var row = form.querySelector('[data-prow="' + k + '"]');
            if (!row) return;
            row.querySelector("textarea").value = res.profile[k].value;
            setSecret(row.querySelector("[data-secret]"), res.profile[k].secret);
            var sec = row.closest("details"); if (sec) sec.open = true;
          });
          var n = Object.keys(res.character).length + Object.keys(res.profile).length;
          status.textContent = n ? "Filled " + n + " field" + (n === 1 ? "" : "s") + ". Edit anything, then save." : "Nothing was empty.";
          preview();
        }).catch(function (err) { status.textContent = err.message; toast(err.message, true); })
          .finally(function () { form.querySelectorAll("[data-ai]").forEach(function (x) { x.disabled = false; }); b.classList.remove("busy"); });
      });
      form.querySelectorAll("[data-trait]").forEach(function (b) {
        b.onclick = function () {
          var t = b.getAttribute("data-trait");
          form.persona.value = (form.persona.value.trim() ? form.persona.value.trim().replace(/\.?$/, ". ") : "") + "Deeply " + t + ".";
          form.tags.value = form.tags.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean).concat([t]).join(", ");
          b.classList.add("active");
        };
      });
      form.onsubmit = function (e) {
        e.preventDefault();
        var body = { id: id };
        ["name", "age", "gender", "color", "tagline", "persona", "appearance", "greeting", "tags", "avatar", "voice", "voice_tone", "voice_rate", "voice_engine", "voice_profile"].forEach(function (k) { body[k] = form[k].value; });
        body.voice_style = formStyle(form) || "";
        body.profile = collectProfile(form);
        api("/app/api/characters", { method: "POST", body: body })
          .then(function () { toast("Saved"); location.hash = "#/characters"; })
          .catch(function (err) { document.getElementById("charErr").textContent = err.message; });
      };
      var genP = document.getElementById("genPortrait");
      if (genP) genP.onclick = function () {
        var status = document.getElementById("portraitStatus");
        var promptEl = document.getElementById("portraitPrompt");
        genP.disabled = true;
        status.textContent = promptEl.value.trim() ? "Generating the portrait…" : "Writing a photo prompt, then generating…";
        // Save the card first so the prompt is written from what's on screen.
        var body = { id: id };
        ["name", "age", "gender", "color", "tagline", "persona", "appearance", "greeting", "tags", "avatar", "voice", "voice_tone", "voice_rate", "voice_engine", "voice_profile"].forEach(function (k) { body[k] = form[k].value; });
        body.voice_style = formStyle(form) || "";
        body.profile = collectProfile(form);
        var made = null;
        api("/app/api/characters", { method: "POST", body: body })
          .then(function (r) { if (!id) { made = id = r.id; } return api("/app/api/characters/" + id + "/portrait", { method: "POST", body: { prompt: promptEl.value } }); })
          .then(function (r) {
            if (made) { toast("Portrait ready"); location.hash = "#/character/" + made; return; }  // new character: open its saved page
            form.avatar.value = r.avatar;
            promptEl.value = r.prompt;
            preview();
            status.textContent = "Done. Make another for a different take, or edit the prompt first.";
          })
          .catch(function (err) { status.textContent = err.message; })
          .finally(function () { genP.disabled = false; });
      };
      var up = document.getElementById("uploadPortrait");
      if (up) up.onchange = function () {
        var f = up.files && up.files[0];
        var status = document.getElementById("uploadStatus");
        if (!f) return;
        if (f.size > 10 * 1024 * 1024) { status.textContent = "That picture is too big. Use one under 10 MB."; return; }
        status.textContent = "Uploading…";
        api("/app/api/portraits/upload", { method: "POST", file: f })
          .then(function (r) {
            form.avatar.value = r.avatar;
            preview();
            status.textContent = id ? "Uploaded. Save changes to keep it." : "Uploaded. It's kept when you create the character.";
          })
          .catch(function (err) { status.textContent = err.message; })
          .finally(function () { up.value = ""; });
      };
      var del = document.getElementById("delChar");
      if (del) del.onclick = function () {
        if (!confirm("Delete " + c.name + " and all their roleplay chats?")) return;
        api("/app/api/characters/" + id, { method: "DELETE" }).then(function () { location.hash = "#/characters"; });
      };
    });
  }

  // ---------- character profile ----------
  function aiBtn(key) {
    return '<button type="button" class="ai-one" data-ai="' + key + '" title="Write this with AI">✨</button>';
  }
  function lockBtn(secret) {
    return '<button type="button" class="lock' + (secret ? " on" : "") + '" data-secret="' + (secret ? "1" : "0") + '" title="Secret: true, but they hide it. Public: you know or can see it.">' +
      (secret ? "🔒 Secret" : "👁 Public") + "</button>";
  }
  function setSecret(btn, on) {
    btn.dataset.secret = on ? "1" : "0";
    btn.classList.toggle("on", !!on);
    btn.textContent = on ? "🔒 Secret" : "👁 Public";
  }
  function profileSection(sections, prof) {
    return '<div class="profile-box"><h3>Profile <span class="hint">everything that makes them real. Mark each detail public, or secret: true, but they hide it until the story earns it</span></h3>' +
      sections.map(function (sec, si) {
        var filled = sec.fields.filter(function (f) { return prof[f.key]; }).length;
        return '<details' + (si === 0 || filled ? " open" : "") + '><summary>' + esc(sec.section) +
          ' <span class="hint">' + filled + " of " + sec.fields.length + "</span></summary>" +
          sec.fields.map(function (f) {
            var v = prof[f.key] || { value: "", secret: false };
            return '<div class="prow" data-prow="' + f.key + '"><div class="prow-head"><span>' + esc(f.label) + "</span>" + aiBtn(f.key) + lockBtn(v.secret) + "</div>" +
              '<textarea rows="2" data-pkey="' + f.key + '" placeholder="' + esc(f.hint) + '">' + esc(v.value) + "</textarea></div>";
          }).join("") + "</details>";
      }).join("") + "</div>";
  }
  function collectProfile(form) {
    var out = {};
    form.querySelectorAll("[data-prow]").forEach(function (row) {
      var v = row.querySelector("textarea").value.trim();
      if (v) out[row.dataset.prow] = { value: v, secret: row.querySelector("[data-secret]").dataset.secret === "1" };
    });
    return out;
  }

  function portraitSection(id, c) {
    var inner = "";
    if (state.me.portrait_gen) {
      inner = '<p class="hint">Make a realistic portrait from the description, or upload your own photo.' + (id ? "" : " Making one saves the character first, so fill in a name and personality.") + "</p>" +
        '<textarea id="portraitPrompt" rows="3" placeholder="Optional: describe the photo. Leave empty and the AI uses the description.">' + esc(c.portrait_prompt || "") + "</textarea>" +
        '<div class="row"><button type="button" class="btn primary" id="genPortrait">' + ic("wand") + ' Make it with AI</button>' +
        '<span class="hint" id="portraitStatus"></span></div>';
    } else {
      inner = '<p class="hint">Upload a realistic photo of this character.</p>';
    }
    var upload = '<div class="row"><label class="btn" id="uploadPortraitBtn">' + ic("image") +
      ' Upload a photo<input type="file" id="uploadPortrait" accept="image/jpeg,image/png,image/webp" hidden></label>' +
      '<span class="hint" id="uploadStatus">JPEG, PNG or WebP, up to 10 MB. Adults only.</span></div>';
    var more = id && state.me.portrait_gen ? '<div class="row"><a class="btn" href="#/images/' + id + '">' + ic("wand") + " Create more pictures</a></div>" : "";
    return '<fieldset class="cast portrait"><legend>Photo</legend>' + inner + upload + more + "</fieldset>";
  }

  // ---------- image creator and gallery ----------

  function imgCard(im, chars) {
    var ch = (chars || []).filter(function (c) { return c.id === im.character_id; })[0];
    var vid = im.kind === "video", ext = (im.url.match(/\.(\w+)$/) || [, "png"])[1];
    var fname = ((ch && ch.name) || "dreamnet").replace(/[^A-Za-z0-9]+/g, "-") + "-" + im.id + "." + ext;
    return '<figure class="gimg ' + esc(im.shape) + (vid ? " video" : "") + '" data-img="' + im.id + '">' +
      (vid ? '<video src="' + esc(im.url) + '" controls loop playsinline preload="metadata"></video>'
        : '<a href="' + esc(im.url) + '" target="_blank" rel="noopener"><img src="' + esc(im.url) + '" alt="" loading="lazy"></a>') +
      (vid ? '<span class="gimg-badge">Video</span>' : "") +
      '<figcaption>' + (ch ? "<b>" + esc(ch.name) + "</b>" : "") +
      '<span class="gimg-acts">' +
      (vid ? "" : '<button type="button" class="btn small" data-act="remix" title="Make new pictures from this one">' + ic("wand") + " More</button>" +
        '<button type="button" class="btn small" data-act="video" title="Make a video from this picture">▶ Video</button>' +
        '<button type="button" class="btn small" data-act="portrait" title="Use as portrait">' + ic("image") + "</button>") +
      '<a class="btn small" href="' + esc(im.url) + '" download="' + esc(fname) + '" title="Download">⤓</a></span></figcaption>' +
      '<button type="button" class="gimg-del" data-act="del" title="Delete" aria-label="Delete">✕</button></figure>';
  }

  // Make new pictures (or a video) from a gallery picture. "done" gets the new items.
  function openRemix(im, mode, done) {
    var count = 1, ov = document.createElement("div");
    ov.className = "overlay";
    var video = mode === "video";
    ov.innerHTML = '<form class="modal form remix">' +
      '<button type="button" class="close" aria-label="Close">×</button>' +
      "<h3>" + (video ? "Make a video" : "Make new pictures from this one") + "</h3>" +
      '<img class="remix-src" src="' + esc(im.url) + '" alt="">' +
      (video ? '<label>What happens <span class="hint">a few seconds of motion</span><textarea id="rxText" rows="3" placeholder="Turns toward the camera and smiles, hair moving in the wind"></textarea></label>'
        : '<label>What to change <span class="hint">same person, new everything else</span><textarea id="rxText" rows="3" placeholder="Now in a red silk dress on a balcony at night, city lights behind"></textarea></label>' +
          '<div class="choices">' + [1, 2, 3, 4].map(function (n) {
            return '<button type="button" class="chip' + (n === 1 ? " on" : "") + '" data-n="' + n + '">' + n + "</button>"; }).join("") + "</div>") +
      '<p class="form-error" id="rxErr"></p>' +
      '<div class="row"><button class="btn primary" id="rxGo">' + (video ? "▶ Make video" : ic("wand") + " Create") + '</button><span class="hint" id="rxSt"></span></div></form>';
    document.body.appendChild(ov);
    var form = ov.querySelector("form"), busy = false;
    function close() { if (!busy) ov.remove(); }
    ov.querySelector(".close").onclick = close;
    ov.onclick = function (e) { if (e.target === ov) close(); };
    ov.querySelectorAll("[data-n]").forEach(function (b) {
      b.onclick = function () { count = +b.dataset.n; ov.querySelectorAll("[data-n]").forEach(function (x) { x.classList.toggle("on", x === b); }); };
    });
    form.onsubmit = function (e) {
      e.preventDefault();
      var text = document.getElementById("rxText").value.trim(), err = document.getElementById("rxErr"), st = document.getElementById("rxSt");
      if (!video && !text) { err.textContent = "Say what to change."; return; }
      busy = true; document.getElementById("rxGo").disabled = true; err.textContent = "";
      st.textContent = video ? "Making the video. This can take a few minutes." : count > 1 ? "Making " + count + " pictures…" : "Making the picture…";
      api("/app/api/images/" + im.id + "/" + (video ? "video" : "remix"), { method: "POST",
        body: video ? { motion: text } : { changes: text, count: count } })
        .then(function (res) {
          busy = false; ov.remove();
          if (res.problem) toast(res.problem);
          else toast(video ? "Video ready" : res.images.length > 1 ? res.images.length + " new pictures" : "New picture ready");
          if (done) done(res.images);
        })
        .catch(function (e2) { busy = false; document.getElementById("rxGo").disabled = false; st.textContent = ""; err.textContent = e2.message; });
    };
    setTimeout(function () { document.getElementById("rxText").focus(); }, 0);
  }

  // Bring a picture from your computer into a character's gallery, to start More or Video from it.
  function openUpload(chars, charId, done) {
    var ov = document.createElement("div");
    ov.className = "overlay";
    ov.innerHTML = '<form class="modal form remix">' +
      '<button type="button" class="close" aria-label="Close">×</button><h3>Upload a picture</h3>' +
      '<label>Character<select id="upChar">' + chars.map(function (c) {
        return '<option value="' + c.id + '"' + (c.id === charId ? " selected" : "") + ">" + esc(c.name) + "</option>"; }).join("") + "</select></label>" +
      '<label>Picture <span class="hint">JPEG, PNG or WebP, up to 10 MB</span><input type="file" id="upFile" accept="image/jpeg,image/png,image/webp" required></label>' +
      '<img class="remix-src" id="upPrev" alt="" hidden>' +
      '<label class="check-line"><input type="checkbox" id="upOk"> This picture is mine to use, and everyone in it is an adult.</label>' +
      '<p class="form-error" id="upErr"></p>' +
      '<div class="row"><button class="btn primary" id="upGo">' + ic("image") + ' Add to gallery</button><span class="hint" id="upSt"></span></div></form>';
    document.body.appendChild(ov);
    var shape = "portrait", file = null;
    function close() { ov.remove(); }
    ov.querySelector(".close").onclick = close;
    ov.onclick = function (e) { if (e.target === ov) close(); };
    document.getElementById("upFile").onchange = function () {
      file = this.files[0] || null;
      var prev = document.getElementById("upPrev");
      if (!file) { prev.hidden = true; return; }
      var url = URL.createObjectURL(file);
      prev.onload = function () {
        var r = prev.naturalWidth / prev.naturalHeight;
        shape = r > 1.55 ? "wide" : r > 1.12 ? "landscape" : r > 0.9 ? "square" : "portrait";
      };
      prev.src = url; prev.hidden = false;
    };
    ov.querySelector("form").onsubmit = function (e) {
      e.preventDefault();
      var err = document.getElementById("upErr");
      if (!file) { err.textContent = "Choose a picture."; return; }
      if (file.size > 10 * 1024 * 1024) { err.textContent = "That picture is too big. Use one under 10 MB."; return; }
      if (!document.getElementById("upOk").checked) { err.textContent = "Tick the box to confirm."; return; }
      var cid = +document.getElementById("upChar").value;
      document.getElementById("upGo").disabled = true; document.getElementById("upSt").textContent = "Uploading…";
      api("/app/api/images/upload?character_id=" + cid + "&shape=" + shape + "&consent=1", { method: "POST", file: file })
        .then(function (res) { close(); toast("Added to the gallery. Use More or Video on it."); if (done) done(res.images, cid); })
        .catch(function (e2) { document.getElementById("upGo").disabled = false; document.getElementById("upSt").textContent = ""; err.textContent = e2.message; });
    };
  }

  function wireGallery(root, images, chars, after, onNew) {
    root.querySelectorAll("[data-img]").forEach(function (fig) {
      var id = +fig.dataset.img, im = images.filter(function (x) { return x.id === id; })[0];
      fig.querySelectorAll("[data-act]").forEach(function (b) {
        b.onclick = function () {
          var act = b.dataset.act;
          if (act === "portrait") {
            api("/app/api/images/" + id + "/portrait", { method: "POST" }).then(function () { toast("Portrait updated"); })
              .catch(function (e) { toast(e.message, true); });
          } else if (act === "remix" || act === "video") {
            if (act === "video" && !state.videoOn) {
              toast("Videos need a cloud GPU or a Replicate account. See docs/cloud-gpu.md in the Dreamnet code.", true);
              return;
            }
            openRemix(im, act, onNew);
          } else if (confirm(im && im.kind === "video" ? "Delete this video?" : "Delete this picture?")) {
            api("/app/api/images/" + id, { method: "DELETE" }).then(function () {
              fig.remove(); if (after) after(id);
            }).catch(function (e) { toast(e.message, true); });
          }
        };
      });
    });
  }

  function viewImageCreator(charId) {
    setNav("images");
    view.innerHTML = '<div class="loading">Loading…</div>';
    Promise.all([api("/app/api/characters"), api("/app/api/image-options")]).then(function (r) {
      var chars = r[0], opt = r[1];
      state.videoOn = !!opt.video;
      var pick = { character_id: charId || (chars[0] && chars[0].id) || 0, scene: "", outfit: "As they are",
        pose: "Portrait", shape: "portrait", count: 1 };
      if (!chars.length) {
        view.innerHTML = '<div class="empty panel">Create a character first, then make pictures of them here. <a href="#/character/new">Create a character</a></div>';
        return;
      }
      function tiles(key, list, photos) {
        return '<div class="wiz-tiles' + (photos ? "" : " chips") + '">' + list.map(function (v) {
          return '<button type="button" class="' + (photos ? "wiz-tile" : "chip") + (pick[key] === v ? " on" : "") + '" data-k="' + key + '" data-v="' + esc(v) + '">' +
            (photos ? photoSpan("place", v) + '<span class="lbl">' + esc(v) + "</span>" : esc(v)) + "</button>";
        }).join("") + "</div>";
      }
      view.innerHTML =
        '<div class="section-head"><h2>Create image</h2><a class="btn small" href="#/gallery">Gallery</a></div>' +
        (opt.enabled ? "" : '<div class="rp-problem">Picture making is turned off on this server.</div>') +
        '<div class="panel imgc-gpu"><div class="row"><span class="wiz-sub">Picture heat</span><div class="wiz-tiles chips" id="heatChips">' +
        opt.heat_levels.map(function (h) {
          return '<button type="button" class="chip' + (opt.heat === h.key ? " on" : "") + '" data-heat="' + h.key + '">' + esc(h.label) + "</button>";
        }).join("") + "</div></div>" +
        (opt.heat_applies ? "" : '<div class="hint">Sensual and Explicit apply only when pictures are made on your own GPU. Until then every picture stays tasteful.</div>') +
        (opt.gpu.runpod ? '<div class="row"><span class="wiz-sub">Cloud GPU</span><span class="hint" id="gpuState">Checking…</span>' +
          '<button type="button" class="btn small" id="gpuBtn" disabled>…</button></div>' : "") +
        "</div>" +
        '<div class="imgc">' +
        '<div class="imgc-form">' +
        '<h3 class="wiz-sub">Character</h3><div class="imgc-chars">' + chars.map(function (c) {
          return '<button type="button" class="imgc-char' + (c.id === pick.character_id ? " on" : "") + '" data-k="character_id" data-v="' + c.id + '">' +
            avatar(c) + "<span>" + esc(c.name) + "</span></button>";
        }).join("") + "</div>" +
        '<h3 class="wiz-sub">Scene</h3>' + tiles("scene", opt.scenes, true) +
        '<h3 class="wiz-sub">Outfit</h3>' + tiles("outfit", opt.outfits) +
        '<h3 class="wiz-sub">Pose</h3>' + tiles("pose", opt.poses) +
        '<h3 class="wiz-sub">Shape</h3><div class="wiz-tiles chips">' + opt.shapes.map(function (sh) {
          return '<button type="button" class="chip shape' + (pick.shape === sh.key ? " on" : "") + '" data-k="shape" data-v="' + sh.key + '">' +
            '<i style="aspect-ratio:' + sh.width + "/" + sh.height + '"></i>' + esc(sh.label) + "</button>";
        }).join("") + "</div>" +
        '<h3 class="wiz-sub">How many</h3><div class="wiz-tiles chips">' + [1, 2, 3, 4].filter(function (n) { return n <= opt.max_count; }).map(function (n) {
          return '<button type="button" class="chip' + (pick.count === n ? " on" : "") + '" data-k="count" data-v="' + n + '">' + n + "</button>";
        }).join("") + "</div>" +
        '<label class="form">Extra details<textarea id="imgDetails" rows="2" placeholder="Anything else to show: a look, a prop, the light, the weather."></textarea></label>' +
        '<label class="form">Leave out<input id="imgAvoid" placeholder="Things you don\'t want in the picture"></label>' +
        '<div class="row"><button type="button" class="btn primary" id="imgGo"' + (opt.enabled ? "" : " disabled") + ">" + ic("wand") + ' Create</button><span class="hint" id="imgStatus"></span></div>' +
        "</div>" +
        '<div class="imgc-out"><div class="imgc-out-head"><h3 class="wiz-sub">Pictures of <span id="imgWho"></span></h3>' +
        '<button type="button" class="btn small" id="imgUpload">' + ic("image") + " Upload</button></div>" +
        '<div class="gallery" id="imgOut"><div class="loading">Loading…</div></div></div>' +
        "</div>";
      loadPhotos(view);
      view.querySelectorAll("[data-heat]").forEach(function (b) {
        b.onclick = function () {
          api("/app/api/picture-heat", { method: "PUT", body: { level: b.dataset.heat } }).then(function (r) {
            view.querySelectorAll("[data-heat]").forEach(function (x) { x.classList.toggle("on", x.dataset.heat === r.heat); });
            toast("Picture heat: " + b.textContent);
          }).catch(function (e) { toast(e.message, true); });
        };
      });
      if (opt.gpu.runpod) {
        var gpuBtn = document.getElementById("gpuBtn"), gpuState = document.getElementById("gpuState"), gpuTimer = null;
        var showGpu = function (g) {
          if (!document.getElementById("gpuBtn")) { clearInterval(gpuTimer); return; }
          var on = g.status === "RUNNING";
          gpuState.textContent = g.problem ? g.problem
            : on ? (g.ready ? "On and ready" : "Starting up…") + (g.cost_per_hr ? " · $" + (+g.cost_per_hr).toFixed(2) + "/hr" : "") +
                   " · turns off after " + g.idle_minutes + " idle minutes"
            : "Off (not billing)";
          gpuBtn.textContent = on ? "Stop GPU" : "Start GPU";
          gpuBtn.dataset.act = on ? "stop" : "start";
          gpuBtn.disabled = !!g.problem;
        };
        var pollGpu = function () { api("/app/api/gpu").then(showGpu).catch(function (e) { gpuState.textContent = e.message; }); };
        gpuBtn.onclick = function () {
          gpuBtn.disabled = true;
          gpuState.textContent = gpuBtn.dataset.act === "start" ? "Starting…" : "Stopping…";
          api("/app/api/gpu/" + gpuBtn.dataset.act, { method: "POST" }).then(showGpu)
            .catch(function (e) { toast(e.message, true); pollGpu(); });
        };
        pollGpu();
        gpuTimer = setInterval(pollGpu, 15000);
      }
      function showGallery() {
        var c = chars.filter(function (x) { return x.id === pick.character_id; })[0];
        document.getElementById("imgWho").textContent = c ? c.name : "";
        api("/app/api/images?character_id=" + pick.character_id).then(function (list) {
          var out = document.getElementById("imgOut");
          if (!out) return;
          out.innerHTML = list.length ? list.map(function (im) { return imgCard(im); }).join("")
            : '<div class="empty">No pictures yet. Pick a scene and press Create.</div>';
          wireGallery(out, list, chars, null, function () { showGallery(); });
        });
      }
      view.querySelectorAll("[data-k]").forEach(function (b) {
        b.onclick = function () {
          var k = b.dataset.k, v = b.dataset.v;
          if (k === "character_id" || k === "count") v = +v;
          if (k === "scene" && pick.scene === v) v = "";  // tap again to clear
          pick[k] = v;
          view.querySelectorAll('[data-k="' + k + '"]').forEach(function (x) { x.classList.toggle("on", x.dataset.v === String(v)); });
          if (k === "character_id") { history.replaceState(null, "", "#/images/" + v); showGallery(); }
        };
      });
      document.getElementById("imgUpload").onclick = function () {
        openUpload(chars, pick.character_id, function (made, cid) {
          if (cid !== pick.character_id) { location.hash = "#/images/" + cid; return; }
          showGallery();
        });
      };
      document.getElementById("imgGo").onclick = function () {
        var btn = this, st = document.getElementById("imgStatus");
        btn.disabled = true;
        st.textContent = pick.count > 1 ? "Making " + pick.count + " pictures. This can take a minute or two." : "Making the picture. This can take a minute.";
        api("/app/api/images", { method: "POST", body: Object.assign({}, pick, {
          details: document.getElementById("imgDetails").value, avoid: document.getElementById("imgAvoid").value }) })
          .then(function (res) {
            st.textContent = res.problem ? "Some pictures failed: " + res.problem : "";
            showGallery();
          })
          .catch(function (e) { st.textContent = e.message; })
          .then(function () { btn.disabled = false; });
      };
      showGallery();
    }).catch(function (e) { view.innerHTML = '<div class="empty">' + esc(e.message) + "</div>"; });
  }

  function viewGallery() {
    setNav("gallery");
    view.innerHTML = '<div class="loading">Loading…</div>';
    Promise.all([api("/app/api/images"), api("/app/api/characters"), api("/app/api/image-options")]).then(function (r) {
      var images = r[0], chars = r[1], only = 0;
      state.videoOn = !!r[2].video;
      function draw() {
        var list = only ? images.filter(function (im) { return im.character_id === only; }) : images;
        var have = chars.filter(function (c) { return images.some(function (im) { return im.character_id === c.id; }); });
        view.innerHTML =
          '<div class="section-head"><h2>Gallery</h2><div class="row">' +
          (chars.length ? '<button type="button" class="btn small" id="galUpload">' + ic("image") + " Upload</button>" : "") +
          (list.length ? '<a class="btn small" href="/app/api/images/download' + (only ? "?character_id=" + only : "") + '" download>⤓ Download ' + (only ? "these" : "all") + "</a>" : "") +
          '<a class="btn small primary" href="#/images' + (only ? "/" + only : "") + '">' + ic("wand") + " Create image</a></div></div>" +
          (have.length > 1 ? '<div class="wiz-tiles chips gal-filter"><button type="button" class="chip' + (only ? "" : " on") + '" data-only="0">Everyone</button>' +
            have.map(function (c) { return '<button type="button" class="chip' + (only === c.id ? " on" : "") + '" data-only="' + c.id + '">' + esc(c.name) + "</button>"; }).join("") + "</div>" : "") +
          (list.length ? '<div class="gallery">' + list.map(function (im) { return imgCard(im, chars); }).join("") + "</div>"
            : '<div class="empty panel">No pictures yet. <a href="#/images">Create one</a>.</div>');
        view.querySelectorAll("[data-only]").forEach(function (b) { b.onclick = function () { only = +b.dataset.only; draw(); }; });
        var up = document.getElementById("galUpload");
        if (up) up.onclick = function () { openUpload(chars, only, function (made) { images = made.concat(images); draw(); }); };
        wireGallery(view, list, chars, function (id) { images = images.filter(function (im) { return im.id !== id; }); },
          function (made) { images = made.concat(images); draw(); });
      }
      draw();
    }).catch(function (e) { view.innerHTML = '<div class="empty">' + esc(e.message) + "</div>"; });
  }

  // ---------- roleplay chat ----------

  function viewChat(convId) {
    setNav("chats");
    view.className = "page-chat";
    var ctrl = null;
    cleanup = function () { if (ctrl) ctrl.abort(); stopSpeaking(); };
    Promise.all([api("/app/api/conversations"), convId ? api("/app/api/conversations/" + convId) : null,
      api("/app/api/storylines"), api("/app/api/characters")]).then(function (r) {
      var convs = r[0], conv = r[1], stories = r[2], chars = r[3];
      if (!conv && convs.length) { location.replace("#/chat/" + convs[0].id); return; }
      var charOptions = chars.map(function (ch) { return '<option value="' + ch.id + '">' + esc(ch.name) + "</option>"; }).join("");
      // Left: your chats, newest first, with search; storylines on their own tab.
      var stSide = stories.map(function (st) {
        var mine = convs.filter(function (cv) { return cv.storyline_id === st.id; });
        var open = conv && conv.storyline && conv.storyline.id === st.id;
        return '<div class="story' + (open ? " open" : "") + '" data-story="' + st.id + '">' +
          '<div class="story-head"><b title="' + esc(st.premise) + '">' + esc(st.title) + "</b>" +
          '<button type="button" data-editstory="' + st.id + '" title="Edit storyline">' + ic("edit") + "</button>" +
          '<button type="button" data-addscene="' + st.id + '" title="New scene in this storyline">' + ic("plus") + "</button></div>" +
          '<form class="story-form" data-sceneform="' + st.id + '" hidden><select name="character">' + charOptions + "</select>" +
          '<button class="btn small primary">Start scene</button></form>' +
          '<form class="story-form" data-editform="' + st.id + '" hidden><input name="title" maxlength="120" value="' + esc(st.title) + '">' +
          '<textarea name="premise" rows="3" placeholder="Premise">' + esc(st.premise) + "</textarea>" +
          '<div class="row"><button class="btn small primary">Save</button><button type="button" class="btn small ghost danger" data-delstory="' + st.id + '">Delete storyline</button></div></form>' +
          mine.map(function (cv) { return convLink(cv, cv.id === convId); }).join("") + "</div>";
      }).join("") +
        (stories.length ? "" : '<p class="muted pad">No storylines yet.</p>') +
        '<button type="button" class="btn small wide" id="newStoryBtn">+ New storyline</button>' +
        '<form class="story-form" id="newStory" hidden><input name="title" maxlength="120" placeholder="Title, e.g. The Volkov debt" required>' +
        '<textarea name="premise" rows="3" placeholder="Premise (optional): who you are, where it starts, what\'s at stake"></textarea>' +
        '<label>First character<select name="character">' + charOptions + "</select></label>" +
        '<label>Story starts<input type="datetime-local" name="start"></label>' +
        '<button class="btn small primary">Start storyline</button></form>';
      var tab = pref("rpTab", "chats");
      var side = '<aside class="sidebar rp-list">' +
        '<div class="rp-list-head"><button type="button" class="icon-btn side-toggle side-close" title="Close">' + ic("x") + "</button>" +
        '<h3>Chats</h3><a class="btn small light" href="#/characters">' + ic("chatplus") + " New chat</a></div>" +
        '<div class="rp-tabs" role="tablist"><button type="button" data-tab="chats"' + (tab === "chats" ? ' class="on"' : "") + ">Scenes</button>" +
        '<button type="button" data-tab="stories"' + (tab === "stories" ? ' class="on"' : "") + ">Storylines</button></div>" +
        '<div class="rp-chats"' + (tab === "chats" ? "" : " hidden") + '><label class="rp-search">' + ic("search") +
        '<input type="search" id="chatSearch" placeholder="Search" aria-label="Search chats"></label>' +
        (convs.map(function (cv) {
          var snip = stripTimeTags(cv.last || "").replace(/[*`_]/g, "");
          return '<a class="rp-row' + (cv.id === convId ? " active" : "") + '" href="#/chat/' + cv.id + '" data-q="' +
            esc((cv.name + " " + (cv.storyline_title || "") + " " + (cv.novel_title || "") + " " + snip).toLowerCase()) + '">' + avatar(cv) +
            '<div class="meta"><b>' + esc(cv.name) + "</b>" + (cv.storyline_title ? "<small>" + esc(cv.storyline_title) + "</small>" : "") +
            "<span>" + esc(snip) + "</span></div><time>" + esc(shortWhen(cv.updated_at)) + "</time></a>";
        }).join("") || '<p class="muted pad">No scenes yet. Pick a character to start one.</p>') + "</div>" +
        '<div class="rp-stories"' + (tab === "stories" ? "" : " hidden") + ">" + stSide + "</div></aside>";
      function wireSidebar() {
        var sb = view.querySelector(".sidebar");
        var search = document.getElementById("chatSearch");
        if (search) search.oninput = function () {
          var q = search.value.trim().toLowerCase();
          sb.querySelectorAll(".rp-row").forEach(function (a) { a.hidden = q && a.dataset.q.indexOf(q) < 0; });
        };
        sb.onclick = function (e) {
          var b = e.target.closest("button");
          if (!b) return;
          if (b.dataset.tab) {
            setPref("rpTab", b.dataset.tab);
            sb.querySelectorAll("[data-tab]").forEach(function (x) { x.classList.toggle("on", x === b); });
            sb.querySelector(".rp-chats").hidden = b.dataset.tab !== "chats";
            sb.querySelector(".rp-stories").hidden = b.dataset.tab !== "stories";
          }
          else if (b.classList.contains("side-close")) { view.querySelector(".chat-layout").classList.remove("show-side"); }
          else if (b.id === "newStoryBtn") { document.getElementById("newStory").hidden = !document.getElementById("newStory").hidden; }
          else if (b.dataset.addscene) { var f = sb.querySelector('[data-sceneform="' + b.dataset.addscene + '"]'); f.hidden = !f.hidden; }
          else if (b.dataset.editstory) { var g = sb.querySelector('[data-editform="' + b.dataset.editstory + '"]'); g.hidden = !g.hidden; }
          else if (b.dataset.delstory) {
            if (!confirm("Delete this storyline, all its scenes and everything learned in it? This can't be undone.")) return;
            api("/app/api/storylines/" + b.dataset.delstory, { method: "DELETE" }).then(function () { location.hash = "#/chats"; route(); });
          }
        };
        sb.onsubmit = function (e) {
          e.preventDefault();
          var f = e.target;
          if (f.id === "newStory") {
            var made = null;  // the storyline is only created once a start is picked
            pickStart({ who: f.character.selectedOptions[0].textContent, characterId: +f.character.value, create: function (extra) {
              return (made ? Promise.resolve(made) : api("/app/api/storylines", { method: "POST", body: { title: f.title.value, premise: f.premise.value } }))
                .then(function (st) {
                  made = st;
                  return api("/app/api/conversations", { method: "POST", body: Object.assign({ character_id: +f.character.value, storyline_id: st.id, new: true, story_start: f.start.value || null }, extra) });
                });
            } });
          } else if (f.dataset.sceneform) {
            newScene({ character_id: +f.character.value, storyline_id: +f.dataset.sceneform }, f.character.selectedOptions[0].textContent);
          } else if (f.dataset.editform) {
            api("/app/api/storylines/" + f.dataset.editform, { method: "PUT", body: { title: f.title.value, premise: f.premise.value } })
              .then(function () { toast("Storyline saved"); route(); })
              .catch(function (err) { toast(err.message, true); });
          }
        };
      }
      if (!conv) {
        view.innerHTML = '<div class="chat-layout rp">' + side + '<section class="chat rp-chat"><div class="empty"><button type="button" class="btn small ghost side-toggle" onclick="this.closest(\'.chat-layout\').classList.toggle(\'show-side\')">' + ic("panel") + ' Chats</button><br>Start a storyline, or pick a character to begin.<br><br><a class="btn primary" href="#/characters">Choose a character</a></div></section></div>';
        wireSidebar();
        return;
      }
      var c = conv.character;
      var wide = window.matchMedia("(min-width: 1280px)").matches;
      var panelOpen = wide && pref("rpPanel", "1") === "1";
      var modes = { free: ["chat", "As typed"], say: ["quote", "Say it"], act: ["hand", "Do it"], think: ["thought", "Think it"] };
      var mode = modes[pref("rpMode", "free")] ? pref("rpMode", "free") : "free";
      var Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
      view.innerHTML = '<div class="chat-layout rp' + (panelOpen ? " panel-open" : "") + '">' + side +
        '<section class="chat rp-chat"' + (c.avatar ? ' style="--rp-bg:url(\'' + esc(c.avatar) + '\')"' : "") + ">" +
        '<div class="chat-head rp-head"><button type="button" class="icon-btn side-toggle" id="sideBtn" title="Chats and storylines">' + ic("panel") + "</button>" +
        '<div class="rp-who-mini">' + avatar(c) + "<div><b>" + esc(c.name) + "</b><p>" +
        (conv.storyline ? esc(conv.storyline.title) : esc(c.tagline)) +
        (conv.novel ? " · scene for <a href=\"#/novel/" + conv.novel.id + "\">" + esc(conv.novel.title) + "</a>" : "") + "</p></div></div>" +
        '<button class="btn small clock" id="clockBtn" title="In-story time. Set the clock or skip ahead.">' + ic("clock") + ' <span id="clockNow"></span></button>' +
        '<span class="grow"></span>' +
        '<select class="model-pick heat-pick" id="heatPick" title="How far intimate scenes go in this chat">' +
          (conv.heat_levels || []).map(function (h) {
            return '<option value="' + esc(h.key) + '"' + (conv.heat === h.key ? " selected" : "") + ">" + esc(h.label) + "</option>"; }).join("") +
        "</select>" +
        (state.models.length > 1 ? '<select class="model-pick" id="modelPick" title="Which AI writes the replies">' +
          '<option value="">' + esc(modelLabel(state.me.default_model)) + " (default)</option>" +
          state.models.filter(function (m) { return m.model_id !== state.me.default_model; }).map(function (m) {
            return '<option value="' + esc(m.model_id) + '"' + (pref("rpModel", "") === m.model_id ? " selected" : "") + ">" + esc(m.display_name) + "</option>"; }).join("") +
          "</select>" : "") +
        '<button type="button" class="icon-btn" id="voiceBtn" title="Read aloud settings">' + ic("speaker") + "</button>" +
        '<button type="button" class="icon-btn" id="memBtn" title="What ' + esc(c.name) + ' remembers">' + ic("book") + "</button>" +
        '<button type="button" class="icon-btn" id="delConv" title="Delete this scene">' + ic("trash") + "</button>" +
        '<button type="button" class="icon-btn" id="panelBtn" title="' + esc(c.name) + '\'s panel">' + ic("panelr") + "</button></div>" +
        '<div class="memory-panel" id="memPanel" hidden></div>' +
        '<div class="voice-panel" id="voicePanel" hidden>' +
        '<label class="check-line"><input type="checkbox" id="autoRead"> Read ' + esc(c.name) + "'s replies aloud as they arrive</label>" +
        '<label class="check-line"><input type="checkbox" id="voiceFx"> Voice effects (reverb and the like; off is clearest)</label>' +
        '<label>Read<select id="readMode"><option value="all">everything (words, actions, thoughts)</option>' +
        '<option value="words_thoughts">spoken words and thoughts</option><option value="words">spoken words only</option></select></label>' +
        '<a class="btn small ghost" href="#/character/' + c.id + '">Change ' + esc(c.name) + "'s voice</a></div>" +
        '<form class="clock-panel" id="clockPanel" hidden>' +
        '<label>Set the clock to<input type="datetime-local" id="clockSet"></label>' +
        '<label>or skip ahead<span class="row"><input type="number" id="skipH" min="0" max="672" placeholder="0"> h ' +
        '<input type="number" id="skipM" min="0" max="59" placeholder="0"> min</span></label>' +
        '<label class="grow">Label (optional)<input id="clockLabel" maxlength="120" placeholder="The next morning, his penthouse"></label>' +
        '<button class="btn small primary">Mark time</button><a class="btn small ghost" href="#/time-rules">Time rules</a>' +
        '<div class="scene-rules"><h4>Time rules for this scene <span class="hint">add to the main table; same name replaces it</span></h4>' +
        '<div id="sceneRules"></div><button type="button" class="btn small" id="srAdd">+ Add rule</button> ' +
        '<button type="button" class="btn small" id="srSave">Save scene rules</button></div></form>' +
        (state.me.ai_ready === false ? '<div class="rp-problem top">' + ic("alert") + "<div><b>The AI isn't connected.</b> Characters can't answer until this server has a Featherless API key. " +
          "On Render: open the dreamnet service, go to <b>Environment</b>, set <b>FEATHERLESS_API_KEY</b> to your key from featherless.ai, then save.</div></div>" : "") +
        '<div class="messages" id="msgs"></div>' +
        '<form class="composer rp-composer" id="composer"><textarea id="input" rows="1" placeholder="Send a message" aria-label="Your message"></textarea>' +
        '<div class="rp-bar"><div class="rp-pop"><button type="button" class="rp-mode" id="modeBtn" title="How your message is sent">' +
          '<span id="modeIc">' + ic(modes[mode][0]) + '</span><span id="modeLbl">' + modes[mode][1] + "</span>" + ic("down") + "</button>" +
          '<div class="rp-menu up" id="modeMenu" hidden>' + Object.keys(modes).map(function (k) {
            return '<button type="button" data-mode="' + k + '">' + ic(modes[k][0]) + " " + modes[k][1] +
              '<small>' + { free: "words, *actions* and `thoughts` as you write them", say: "sent as \"spoken words\"", act: "sent as an *action*", think: "sent as a `private thought`" }[k] + "</small></button>";
          }).join("") + "</div></div>" +
        '<button type="button" class="round light" id="picBtn" title="Picture this moment">' + ic("image") + "</button>" +
        '<span class="grow"></span>' +
        '<button type="button" class="icon-btn" id="wandBtn" title="Write my reply, or polish what I typed">' + ic("wand") + "</button>" +
        (Rec ? '<button type="button" class="icon-btn" id="micBtn" title="Speak your message">' + ic("mic") + "</button>" : "") +
        '<button class="round send" id="sendBtn" title="Send">' + ic("send") + "</button></div></form>" +
        '<p class="notice rp-legend"><span class="rp-speech">"Words"</span><em class="rp-action">actions</em><span class="rp-thought">thoughts</span>' +
        "<span>" + esc(c.name) + " is an AI character. Every character is a fictional adult.</span></p>" +
        "</section>" +
        '<aside class="rp-panel" id="rpPanel"><div class="rp-gallery"><div class="rp-photo" id="rpPhoto"></div>' +
          '<button type="button" class="icon-btn rp-close" id="panelClose" title="Close">' + ic("x") + "</button>" +
          '<button type="button" class="round dim rp-prev" id="phPrev" title="Previous">' + ic("left") + "</button>" +
          '<button type="button" class="round dim rp-next" id="phNext" title="Next">' + ic("right") + "</button>" +
          '<span class="rp-count" id="phCount"></span></div>' +
          '<div class="rp-thumbs" id="phThumbs"></div>' +
          '<div class="rp-who"><h3>' + esc(c.name) + " <small>" + esc(c.age) + "</small></h3>" +
          '<button type="button" class="round light" id="callBtn" title="Call ' + esc(c.name) + ': talk out loud, hear the replies">' + ic("phone") + "</button>" +
          '<div class="rp-pop"><button type="button" class="icon-btn" id="whoMore" title="More">' + ic("more") + "</button>" +
          '<div class="rp-menu right" id="whoMenu" hidden><a href="#/character/' + c.id + '">' + ic("edit") + " Edit " + esc(c.name) + "</a>" +
          '<button type="button" data-act="memory">' + ic("book") + " Memory</button>" +
          '<button type="button" data-act="book">' + ic("edit") + " Turn into a manuscript</button>" +
          '<button type="button" data-act="delete">' + ic("trash") + " Delete this scene</button></div></div></div>" +
          '<p class="rp-blurb" id="blurb"></p>' +
          '<div class="rp-actions"><button type="button" class="btn" id="newScene" title="A new scene, starting at this storyline\'s current time">' + ic("chatplus") + " New session</button>" +
          '<button type="button" class="btn light" id="mediaBtn">' + ic("media") + " View media</button>" +
          '<button type="button" class="btn ghost wide" id="bookBtn">' + ic("book") + " Turn into a manuscript</button></div></aside></div>";
      wireSidebar();
      var layout = view.querySelector(".chat-layout");
      document.getElementById("sideBtn").onclick = function () { layout.classList.toggle("show-side"); };
      function setPanel(open) {
        panelOpen = open; layout.classList.toggle("panel-open", open);
        if (window.matchMedia("(min-width: 1280px)").matches) setPref("rpPanel", open ? "1" : "0");
      }
      document.getElementById("panelBtn").onclick = function () { setPanel(!panelOpen); };
      document.getElementById("panelClose").onclick = function () { setPanel(false); };

      var msgs = document.getElementById("msgs");
      var input = document.getElementById("input");
      var sendBtn = document.getElementById("sendBtn");
      var list = conv.messages.slice();
      var voice = null;  // the voice note being played: { i, state: "loading" | "playing" | "paused" | "done" }
      var photoAt = 0;

      // Right panel: the character's portrait and this scene's pictures, a short blurb, and actions.
      function photos() {
        return (c.avatar ? [c.avatar] : []).concat(list.filter(function (m) { return m.image; }).map(function (m) { return m.image; }));
      }
      function drawPanel() {
        var ph = photos();
        if (photoAt >= ph.length) photoAt = Math.max(0, ph.length - 1);
        var box = document.getElementById("rpPhoto");
        box.style.backgroundImage = ph.length ? "url('" + ph[photoAt].replace(/'/g, "%27") + "')" : "";
        box.classList.toggle("none", !ph.length);
        box.innerHTML = ph.length ? "" : '<span class="rp-initial">' + esc(c.name.charAt(0)) + '</span><a class="btn small light" href="#/character/' + c.id + '">Make a portrait</a>';
        document.getElementById("phCount").textContent = ph.length > 1 ? (photoAt + 1) + " / " + ph.length : "";
        document.getElementById("phPrev").hidden = document.getElementById("phNext").hidden = ph.length < 2;
        document.getElementById("phThumbs").innerHTML = ph.length > 1 ? ph.map(function (u, i) {
          return '<button type="button" data-ph="' + i + '" class="' + (i === photoAt ? "on" : "") + '" style="background-image:url(\'' + esc(u) + '\')" title="Picture ' + (i + 1) + '"></button>';
        }).join("") : "";
        var text = conv.situation || (conv.location ? "Starts at " + conv.location + "." : "") ||
          (conv.storyline && conv.storyline.premise) || c.tagline || "";
        var blurb = document.getElementById("blurb");
        blurb.innerHTML = esc(text) + (text.length > 140 ? ' <button type="button" class="link" id="seeMore">See more</button>' : "");
        blurb.classList.toggle("clamp", text.length > 140);
      }
      document.getElementById("phPrev").onclick = function () { var n = photos().length; photoAt = (photoAt - 1 + n) % n; drawPanel(); };
      document.getElementById("phNext").onclick = function () { photoAt = (photoAt + 1) % photos().length; drawPanel(); };
      document.getElementById("phThumbs").onclick = function (e) { var b = e.target.closest("[data-ph]"); if (b) { photoAt = +b.dataset.ph; drawPanel(); } };
      document.getElementById("blurb").onclick = function (e) {
        if (e.target.id !== "seeMore") return;
        var open = this.classList.toggle("clamp");
        e.target.textContent = open ? "See more" : "See less";
      };
      document.getElementById("rpPhoto").onclick = function (e) { if (!e.target.closest("a") && photos().length) showMedia(photoAt); };
      document.getElementById("mediaBtn").onclick = function () { showMedia(-1); };
      function showMedia(at) {
        var ph = photos();
        if (!ph.length) { toast("No pictures yet. Use the picture button under a message to make one."); return; }
        var dlg = document.createElement("dialog");
        dlg.className = "start-dlg media-dlg";
        dlg.innerHTML = '<div class="start-head"><h2>' + esc(c.name) + '</h2><button type="button" class="x" title="Close">×</button></div>' +
          (at >= 0 ? '<img class="media-big" src="' + esc(ph[at]) + '" alt="">' : "") +
          '<div class="media-grid">' + ph.map(function (u) { return '<a href="' + esc(u) + '" target="_blank" rel="noopener"><img src="' + esc(u) + '" alt="" loading="lazy"></a>'; }).join("") + "</div>";
        document.body.appendChild(dlg);
        dlg.querySelector(".x").onclick = function () { dlg.close(); };
        dlg.onclose = function () { dlg.remove(); };
        dlg.onclick = function (e) { if (e.target === dlg) dlg.close(); };
        dlg.showModal();
      }
      var whoMenu = document.getElementById("whoMenu");
      document.getElementById("whoMore").onclick = function (e) { e.stopPropagation(); whoMenu.hidden = !whoMenu.hidden; };
      whoMenu.onclick = function (e) {
        var b = e.target.closest("[data-act]");
        if (!b) return;
        whoMenu.hidden = true;
        if (b.dataset.act === "memory") document.getElementById("memBtn").click();
        if (b.dataset.act === "delete") document.getElementById("delConv").click();
        if (b.dataset.act === "book") toManuscript();
      };
      document.getElementById("bookBtn").onclick = function () { toManuscript(); };
      // Roleplay to book: the scene (or its storyline) is rewritten as chapters of a novel.
      function toManuscript() {
        var dlg = document.createElement("dialog");
        dlg.className = "start-dlg book-dlg";
        dlg.innerHTML = '<form method="dialog" class="start-form form">' +
          '<div class="start-head"><h2><img class="brand-mark" src="/static/dreamnet/brand/mark-dark.svg" alt=""> Turn into a manuscript</h2><button type="button" class="x" data-close title="Close">×</button></div>' +
          '<p class="hint">The AI rewrites the roleplay as novel chapters: every event and key line kept, in book prose with no asterisks or tags. You can edit every chapter after, and export it from the novel.</p>' +
          (conv.storyline ? '<div class="start-first"><span class="lbl-strong">Write</span><div class="seg" role="radiogroup" aria-label="What to write">' +
            '<label><input type="radio" name="scope" value="scene" checked> This scene</label>' +
            '<label><input type="radio" name="scope" value="storyline"> The whole storyline</label></div></div>' : "") +
          '<label>Into<select name="novel"><option value="">A new novel</option></select></label>' +
          '<label class="new-only">Title<input name="title" maxlength="120" placeholder="' + esc(conv.storyline ? conv.storyline.title : c.name + " and " + state.me.username) + '"></label>' +
          '<div class="two"><label>Your character\'s name in the book<input name="you" maxlength="60" value="' + esc(state.me.username) + '"></label>' +
          '<label class="new-only">Point of view<select name="pov"><option>first person, present tense</option><option>first person, past tense</option>' +
            "<option>third person, past tense</option><option>third person, present tense</option></select></label></div>" +
          '<div class="book-progress" hidden><div class="bar"><span></span></div><p class="hint" id="bookNote"></p></div>' +
          '<div class="row start-actions"><a class="btn ghost" id="bookOpen" hidden>Open the manuscript</a><button type="submit" class="btn primary" data-go>Write the manuscript</button></div></form>';
        document.body.appendChild(dlg);
        var f = dlg.querySelector("form"), timer = null;
        api("/app/api/novels").then(function (ns) {
          f.novel.innerHTML += ns.map(function (n) { return '<option value="' + n.id + '">Add chapters to “' + esc(n.title) + "”</option>"; }).join("");
          if (conv.novel) f.novel.value = conv.novel.id;
          f.novel.onchange();
        }).catch(function () {});
        f.novel.onchange = function () { dlg.querySelectorAll(".new-only").forEach(function (x) { x.hidden = !!f.novel.value; }); };
        dlg.querySelector("[data-close]").onclick = function () { dlg.close(); };
        dlg.onclose = function () { clearInterval(timer); dlg.remove(); };
        f.onsubmit = function (e) {
          e.preventDefault();
          var go = f.querySelector("[data-go]"); go.disabled = true;
          api("/app/api/conversations/" + convId + "/manuscript", { method: "POST", body: {
            scope: f.scope ? f.scope.value : "scene", novel_id: f.novel.value ? +f.novel.value : null,
            title: f.title.value.trim(), you: f.you.value.trim(), pov: f.pov.value } })
            .then(function (r) {
              var prog = dlg.querySelector(".book-progress"), bar = prog.querySelector(".bar span"), note = dlg.querySelector("#bookNote");
              var open = dlg.querySelector("#bookOpen");
              prog.hidden = false; open.hidden = false; open.href = "#/novel/" + r.novel_id; go.hidden = true;
              open.onclick = function () { dlg.close(); };
              function poll() {
                api("/app/api/novels/" + r.novel_id + "/manuscript").then(function (j) {
                  var total = j.total || r.chapters;
                  bar.style.width = Math.round(100 * (j.done || 0) / total) + "%";
                  note.textContent = j.error ? j.error : j.running ? "Writing chapter " + Math.min(j.done + 1, total) + " of " + total + "… You can open it now; chapters appear as they're written."
                    : "Done: " + total + " chapter" + (total === 1 ? "" : "s") + " written.";
                  if (!j.running) { clearInterval(timer); open.classList.remove("ghost"); open.classList.add("primary"); }
                });
              }
              poll(); timer = setInterval(poll, 2500);
            })
            .catch(function (err) { go.disabled = false; toast(err.message, true); });
        };
        dlg.showModal();
      }

      function currentClock() {
        for (var j = list.length - 1; j >= 0; j--) if (list[j].story_at) return list[j].story_at;
        return conv.clock;
      }
      function voicePill(i) {
        var st = voice && voice.i === i ? voice : null;
        if (!st) return "";
        var bars = "";
        for (var k = 0; k < 22; k++) bars += '<i style="--h:' + (30 + Math.round(70 * Math.abs(Math.sin(k * 1.7 + i)))) + '%"></i>';
        return '<div class="rp-voice ' + st.state + '"><button type="button" class="round" data-vplay="' + i + '" title="' +
          (st.state === "playing" ? "Pause" : "Play") + '">' + ic(st.state === "playing" ? "pause" : st.state === "loading" ? "dots" : "play") + "</button>" +
          '<span class="bars">' + bars + '</span><time id="vTime">' + (st.state === "loading" ? "…" : fmtSecs(st.left)) + "</time></div>";
      }
      function render(keepScroll) {
        var lastDay = "", top = msgs.scrollTop;
        var start = conv.start || currentClock();
        var sk = sky(currentClock());
        var lastReal = -1;
        list.forEach(function (m, j) { if (m.role !== "mark") lastReal = j; });
        document.getElementById("clockNow").textContent = storyClock(currentClock(), start, true) + " · " + sk.part + " · " + sk.icon;
        document.getElementById("clockBtn").title = "In-story time. " + sk.part + ", " + sk.moon.toLowerCase() + ". Set the clock or skip ahead.";
        msgs.innerHTML = list.map(function (m, i) {
          var isLast = i === lastReal;
          var ts = m.created_at || Date.now() / 1000;
          var day = dayLabel(ts), head = "";
          if (day !== lastDay) { head = '<div class="day-mark"><span>' + esc(day) + "</span></div>"; lastDay = day; }
          if (m.role === "mark") {
            return head + '<div class="story-mark">' + ic(/^Starts at|^Scenario/.test(m.content) ? "pin" : "clock") + "<span>" + esc(m.content) + (m.story_at ? " · " + esc(storyClock(m.story_at, start, true)) : "") +
              '</span><time title="Written ' + esc(stamp(ts)) + '">' + esc(clock(ts)) + '</time><button data-delmark="' + m.id + '" title="Remove this mark">×</button></div>';
          }
          var me = m.role === "assistant";
          var body = m.editing
            ? '<div class="rp-edit"><textarea data-editbox="' + i + '" rows="6">' + esc(m.content) + "</textarea>" +
              '<div class="row"><button type="button" class="btn small primary" data-editsave="' + i + '">Save</button>' +
              '<button type="button" class="btn small ghost" data-editcancel="' + i + '">Cancel</button></div></div>'
            : '<div class="bubble' + (m.typing ? " typing" : "") + '">' + rp(stripTimeTags(m.content, m.typing)) +
              (me && m.story_at && !m.typing ? '<button type="button" class="now" data-settime="' + m.id + '" title="Change this time">' + esc(nowLine(m.story_at, start)) + "</button>" : "") + "</div>";
          var more = m.id && !m.typing ? '<div class="rp-pop"><button type="button" data-more="' + i + '" title="More">' + ic("more") + "</button>" +
            '<div class="rp-menu" data-menu="' + i + '" hidden>' +
            (!m.image && !m.picturing ? '<button type="button" data-picture="' + i + '">' + ic("image") + " Picture this moment</button>" : "") +
            (me && m.story_at ? '<button type="button" data-settime="' + m.id + '">' + ic("clock") + " Change the time</button>" : "") +
            (conv.novel && me ? '<button type="button" data-tochapter="' + i + '">' + ic("plus") + " Add to chapter</button>" : "") +
            (i > 0 ? '<button type="button" data-rewind="' + m.id + '">' + ic("rewind") + " Rewind to here</button>" : "") + "</div></div>" : "";
          return head + '<div class="msg ' + m.role + '">' +
            '<div class="bubble-wrap"><div class="rp-line">' + body +
            (me && m.id && !m.typing && !m.editing ? '<button type="button" class="round dim rp-speak" data-listen="' + i + '" title="Read aloud">' + ic("speaker") + "</button>" : "") + "</div>" +
            (m.picturing ? '<div class="scene-pic busy"><span><img class="brand-mark" src="/static/dreamnet/brand/mark-dark.svg" alt=""> Picturing this moment…</span></div>' :
              m.image ? '<figure class="scene-pic"><a href="' + esc(m.image) + '" target="_blank" rel="noopener" title="Open full size"><img src="' + esc(m.image) + '" alt="Picture of this moment" loading="lazy"></a>' +
                '<figcaption><button data-picture="' + i + '">' + ic("refresh") + ' New picture</button><button data-picprompt="' + i + '">' + ic("edit") + ' Edit prompt</button><button data-picdel="' + i + '">' + ic("x") + " Remove</button></figcaption></figure>" : "") +
            (m.id && !m.typing && !m.editing ? '<div class="msg-tools">' +
              '<button type="button" data-copy="' + i + '" title="Copy">' + ic("copy") + "</button>" +
              '<button type="button" data-edit="' + i + '" title="Edit">' + ic("edit") + "</button>" +
              (me && isLast && i > 0 ? '<button type="button" data-regen="' + m.id + '" title="Regenerate">' + ic("refresh") + "</button>" +
                '<button type="button" data-continue="' + i + '" title="Continue this reply">' + ic("skip") + "</button>" : "") +
              more +
              (m.role === "user" && m.story_at ? '<time class="story" title="In-story time">' + esc(storyClock(m.story_at, start)) + "</time>" : "") +
              '<time title="Written ' + esc(stamp(ts)) + '">' + esc(clock(ts)) + "</time></div>" : "") +
            voicePill(i) +
            "</div></div>";
        }).join("");
        msgs.scrollTop = keepScroll ? top : msgs.scrollHeight;
        drawPanel();
      }
      render();
      // The user opened the scene from the place picker: get the character's reply to it now.
      var auto = null;
      try { auto = sessionStorage.getItem("dn.autoreply"); sessionStorage.removeItem("dn.autoreply"); } catch (e) { /* none */ }
      if (auto === String(convId) && list.length && list[list.length - 1].role === "user") setTimeout(function () { send(""); }, 0);

      // A picture of one moment: that message drives the action, the server adds what's known about everyone in it.
      function makePicture(m, promptText) {
        m.picturing = true; render(true);
        api("/app/api/messages/" + m.id + "/picture", { method: "POST", body: promptText ? { prompt: promptText } : {} })
          .then(function (r) { m.image = r.image; m.image_prompt = r.prompt; photoAt = photos().indexOf(r.image); })
          .catch(function (err) { toast(err.message, true); })
          .finally(function () { m.picturing = false; render(true); });
      }

      // Voice notes: a reply read aloud plays in a small player under it.
      var vTick = null;
      function voiceTick() {
        clearInterval(vTick);
        vTick = setInterval(function () {
          if (!voice || !document.body.contains(msgs)) { clearInterval(vTick); return; }
          var t = document.getElementById("vTime");
          if (player && voice.audio === player && t && isFinite(player.duration)) {
            voice.left = Math.max(0, player.duration - player.currentTime);
            t.textContent = fmtSecs(voice.left);
          }
        }, 250);
      }
      function playVoice(i, onEnd) {
        stopSpeaking();
        voice = { i: i, state: "loading", left: 0 };
        var mine = voice;
        render(true);
        speak(list[i].content, voiceFor(c), function () {
          if (voice === mine) { mine.state = "done"; mine.left = mine.audio && isFinite(mine.audio.duration) ? mine.audio.duration : 0; render(true); }
          if (onEnd) onEnd();
        }).then(function () {
          if (voice !== mine || mine.state !== "loading") return;
          mine.audio = player; mine.state = "playing";
          mine.left = player && isFinite(player.duration) ? player.duration : 0;
          render(true); voiceTick();
        });
      }
      voiceHook = function () { if (voice && voice.state !== "done" && voice.state !== "loading") { voice.state = "done"; if (document.body.contains(msgs)) render(true); } };

      function send(text, opts) {
        opts = opts || {};
        sendBtn.disabled = true;
        if (text) list.push({ role: "user", content: text, created_at: Date.now() / 1000 });
        var target = opts.cont ? list[opts.cont] : { role: "assistant", content: "", typing: true };
        var base = opts.cont ? target.content.replace(/\s+$/, "") + "\n\n" : "";
        if (opts.cont) target.typing = true; else list.push(target);
        render();
        ctrl = new AbortController();
        stream("/app/api/conversations/" + convId + "/messages", Object.assign(opts.cont ? { content: "", continue: true } : { content: text }, pref("rpModel", "") ? { model_id: pref("rpModel", "") } : {}), function (t) {
          target.content = base + t; render();
        }, ctrl.signal).then(function () {
          return api("/app/api/conversations/" + convId);
        }).then(function (fresh) {
          list = fresh.messages; render();
          var last = list.length - 1;
          // Asked for a photo ("send me a pic", "selfie?"): the reply comes with a picture of that moment.
          if (text && state.me.portrait_gen && list[last] && list[last].role === "assistant" && !list[last].image && wantsPhoto(text))
            makePicture(list[last]);
          if (list[last] && list[last].role === "assistant" && (calling || pref("autoRead", "0") === "1"))
            playVoice(last, function () { if (calling) setTimeout(function () { if (calling && !rec) listen(true); }, 600); });
        }).catch(function (e) {
          if (e.name === "AbortError") return;
          if (opts.cont) { target.typing = false; target.content = base.replace(/\s+$/, ""); } else list.pop();
          render(); showProblem(e.message);
        }).finally(function () { sendBtn.disabled = false; ctrl = null; });
      }
      // A failed reply stays on screen (not just a toast) so it's clear what to fix.
      function showProblem(msg) {
        var box = document.getElementById("msgs"), el = document.createElement("div");
        el.className = "rp-problem";
        el.innerHTML = ic("alert") + "<div><b>No reply.</b> " + esc(msg) + "</div>";
        box.appendChild(el); box.scrollTop = box.scrollHeight;
      }
      function wrap(text) {
        if (mode === "say" && !/^["“]/.test(text)) return '"' + text + '"';
        if (mode === "act" && !/^\*/.test(text)) return "*" + text + "*";
        if (mode === "think" && !/^`/.test(text)) return "`" + text + "`";
        return text;
      }

      document.getElementById("composer").onsubmit = function (e) {
        e.preventDefault();
        var text = input.value.trim();
        if (!text || sendBtn.disabled) return;
        input.value = ""; input.style.height = "";
        send(wrap(text));
      };
      input.onkeydown = function (e) {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); document.getElementById("composer").requestSubmit(); }
      };
      input.oninput = function () { input.style.height = ""; input.style.height = Math.min(input.scrollHeight, 200) + "px"; };
      var modeMenu = document.getElementById("modeMenu");
      document.getElementById("modeBtn").onclick = function (e) { e.stopPropagation(); modeMenu.hidden = !modeMenu.hidden; };
      modeMenu.onclick = function (e) {
        var b = e.target.closest("[data-mode]");
        if (!b) return;
        mode = b.dataset.mode; setPref("rpMode", mode); modeMenu.hidden = true;
        document.getElementById("modeIc").innerHTML = ic(modes[mode][0]);
        document.getElementById("modeLbl").textContent = modes[mode][1];
        input.focus();
      };
      document.getElementById("picBtn").onclick = function () {
        for (var j = list.length - 1; j >= 0; j--) if (list[j].role !== "mark" && list[j].id) { makePicture(list[j]); return; }
        toast("Say something first, then picture the moment.", true);
      };
      var wand = document.getElementById("wandBtn");
      wand.onclick = function () {
        if (wand.classList.contains("busy")) return;
        wand.classList.add("busy");
        api("/app/api/conversations/" + convId + "/suggest", { method: "POST", body: { draft: input.value.trim() } })
          .then(function (r) { input.value = r.text; input.oninput(); input.focus(); })
          .catch(function (err) { toast(err.message, true); })
          .finally(function () { wand.classList.remove("busy"); });
      };
      // Speaking your message (where the browser can listen), and calls: talk, hear the reply, talk again.
      var rec = null, calling = false, micBtn = document.getElementById("micBtn"), callBtn = document.getElementById("callBtn");
      function listen(forCall) {
        if (!Rec) return;
        if (rec) { rec.abort(); rec = null; }
        stopSpeaking();
        var r = new Rec(), before = forCall ? "" : input.value.replace(/\s*$/, " ").replace(/^ $/, ""), said = "";
        r.lang = "en-US"; r.interimResults = true; r.continuous = false;
        r.onresult = function (e) {
          said = [].map.call(e.results, function (x) { return x[0].transcript; }).join(" ");
          input.value = (before + said).trim(); input.oninput();
        };
        r.onend = function () {
          if (rec === r) rec = null;
          if (micBtn) micBtn.classList.remove("on");
          if (forCall && calling) {
            if (said.trim()) document.getElementById("composer").requestSubmit();
            else setTimeout(function () { if (calling && !rec) listen(true); }, 300);
          }
        };
        r.onerror = function (e) {
          if (e.error === "not-allowed") { toast("Allow the microphone to talk to " + c.name + ".", true); endCall(); }
        };
        rec = r;
        if (micBtn) micBtn.classList.add("on");
        try { r.start(); } catch (err) { rec = null; }
      }
      function endCall() {
        calling = false; inCall = false; callBtn.classList.remove("on"); callBtn.title = "Call " + c.name + ": talk out loud, hear the replies";
        if (rec) { rec.abort(); rec = null; }
      }
      if (micBtn) micBtn.onclick = function () { if (rec) { rec.stop(); } else listen(false); };
      callBtn.onclick = function () {
        if (calling) { endCall(); stopSpeaking(); toast("Call ended"); return; }
        if (!Rec) {
          var on = pref("autoRead", "0") !== "1";
          setPref("autoRead", on ? "1" : "0"); autoRead.checked = on;
          document.getElementById("voiceBtn").classList.toggle("on", on);
          toast(on ? "This browser can't listen, so type as usual: " + c.name + "'s replies will be read aloud." : "Replies won't be read aloud.");
          return;
        }
        calling = true; inCall = true; callBtn.classList.add("on"); callBtn.title = "End the call";
        toast("On a call with " + c.name + ". Talk, then pause; they answer out loud.");
        listen(true);
      };
      var oldCleanup = cleanup;
      cleanup = function () { oldCleanup(); endCall(); voiceHook = null; clearInterval(vTick); };
      document.addEventListener("click", function closeMenus(e) {
        if (!document.body.contains(msgs)) { document.removeEventListener("click", closeMenus); return; }
        if (!e.target.closest(".rp-pop")) view.querySelectorAll(".rp-menu").forEach(function (m) { m.hidden = true; });
      });

      msgs.onclick = function (e) {
        var b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.more) {
          e.stopPropagation();
          var mn = msgs.querySelector('[data-menu="' + b.dataset.more + '"]'), was = mn.hidden;
          view.querySelectorAll(".rp-menu").forEach(function (x) { x.hidden = true; });
          mn.hidden = !was;
          return;
        }
        var menu = b.closest(".rp-menu");
        if (menu) menu.hidden = true;
        if (b.dataset.regen) {
          api("/app/api/messages/" + b.dataset.regen, { method: "DELETE" }).then(function () {
            list = list.filter(function (m) { return m.id < +b.dataset.regen; }); render(); send("");
          });
        } else if (b.dataset.continue) {
          if (!sendBtn.disabled) send("", { cont: +b.dataset.continue });
        } else if (b.dataset.copy) {
          var txt = stripTimeTags(list[+b.dataset.copy].content);
          (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function () { toast("Copied"); },
            function () { toast("Couldn't copy here. Select the text instead.", true); });
        } else if (b.dataset.edit) {
          list.forEach(function (m) { m.editing = false; });
          list[+b.dataset.edit].editing = true; render(true);
          var box = msgs.querySelector("[data-editbox]"); if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
        } else if (b.dataset.editcancel) {
          list[+b.dataset.editcancel].editing = false; render(true);
        } else if (b.dataset.editsave) {
          var em = list[+b.dataset.editsave], val = msgs.querySelector("[data-editbox]").value.trim();
          api("/app/api/messages/" + em.id, { method: "PUT", body: { content: val } })
            .then(function (r) { em.content = r.content; em.editing = false; render(true); })
            .catch(function (err) { toast(err.message, true); });
        } else if (b.dataset.rewind) {
          if (!confirm("Delete this message and everything after it?")) return;
          api("/app/api/messages/" + b.dataset.rewind, { method: "DELETE" }).then(function () {
            list = list.filter(function (m) { return m.id < +b.dataset.rewind; }); render();
          });
        } else if (b.dataset.listen || b.dataset.vplay) {
          var idx = +(b.dataset.listen || b.dataset.vplay);
          if (voice && voice.i === idx && voice.state === "playing" && player) { player.pause(); if (player.echo) player.echo.pause(); voice.state = "paused"; render(true); }
          else if (voice && voice.i === idx && voice.state === "paused" && player) { player.play(); voice.state = "playing"; render(true); voiceTick(); }
          else if (voice && voice.i === idx && voice.state === "playing") { stopSpeaking(); }
          else if (!(voice && voice.i === idx && voice.state === "loading")) playVoice(idx);
        } else if (b.dataset.settime) {
          var v = prompt("When does this reply end? Type a time (03:15 AM) or how long it took (45 min, 2 hours). Later messages move with it.");
          if (!v || !v.trim()) return;
          api("/app/api/messages/" + b.dataset.settime + "/time", { method: "PUT", body: { value: v.trim() } })
            .then(function () { return api("/app/api/conversations/" + convId); })
            .then(function (fresh) { list = fresh.messages; render(); toast("Time updated"); })
            .catch(function (err) { toast(err.message, true); });
        } else if (b.dataset.delmark) {
          api("/app/api/marks/" + b.dataset.delmark, { method: "DELETE" }).then(function () {
            list = list.filter(function (m) { return m.id !== +b.dataset.delmark; }); render();
          });
        } else if (b.dataset.picture) {
          makePicture(list[+b.dataset.picture]);
        } else if (b.dataset.picprompt) {
          var pm = list[+b.dataset.picprompt];
          var edited = prompt("Picture prompt. Change it and press OK to make a new picture.", pm.image_prompt || "");
          if (edited && edited.trim()) makePicture(pm, edited.trim());
        } else if (b.dataset.picdel) {
          var dm = list[+b.dataset.picdel];
          api("/app/api/messages/" + dm.id + "/picture", { method: "DELETE" }).then(function () { dm.image = ""; dm.image_prompt = ""; render(true); });
        } else if (b.dataset.tochapter) {
          addToChapter(conv.novel.id, list[+b.dataset.tochapter].content);
        }
      };
      var voicePanel = document.getElementById("voicePanel");
      document.getElementById("voiceBtn").onclick = function () { voicePanel.hidden = !voicePanel.hidden; };
      var heatPick = document.getElementById("heatPick");
      var heatSays = { sweet: "Sweet: intimate scenes fade to black.", steamy: "Steamy: sensual, not graphic.",
                       explicit: "Explicit: uncensored, nothing faded out." };
      heatPick.onchange = function () {
        var was = conv.heat;
        api("/app/api/conversations/" + convId + "/heat", { method: "PUT", body: { heat: heatPick.value } }).then(function () {
          conv.heat = heatPick.value;
          toast(heatSays[heatPick.value] || "Saved.");
        }).catch(function (e) { heatPick.value = was; toast(e.message); });
      };
      var modelPick = document.getElementById("modelPick");
      if (modelPick) {
        if (modelPick.value !== pref("rpModel", "")) setPref("rpModel", modelPick.value);  // a removed model falls back to the default
        modelPick.onchange = function () {
          setPref("rpModel", modelPick.value);
          toast("Replies now come from " + modelPick.options[modelPick.selectedIndex].text.replace(" (default)", "") + ".");
        };
      }
      var autoRead = document.getElementById("autoRead"), readMode = document.getElementById("readMode");
      autoRead.checked = pref("autoRead", "0") === "1";
      readMode.value = pref("readMode", "all");
      document.getElementById("voiceBtn").classList.toggle("on", autoRead.checked);
      autoRead.onchange = function () {
        setPref("autoRead", autoRead.checked ? "1" : "0");
        document.getElementById("voiceBtn").classList.toggle("on", autoRead.checked);
        if (!autoRead.checked) stopSpeaking();
      };
      readMode.onchange = function () { setPref("readMode", readMode.value); };
      var voiceFx = document.getElementById("voiceFx");
      voiceFx.checked = pref("voiceFx", "1") === "1";
      voiceFx.onchange = function () { setPref("voiceFx", voiceFx.checked ? "1" : "0"); };
      var clockPanel = document.getElementById("clockPanel");
      var sceneRules = (conv.time_rules || []).slice();
      function drawSceneRules() {
        document.getElementById("sceneRules").innerHTML = sceneRules.map(function (a, i) {
          return '<div class="sr-row" data-i="' + i + '"><input data-k="label" placeholder="Action, e.g. Shapeshifting" value="' + esc(a.label) + '">' +
            '<input data-k="min" type="number" min="0" step="any" value="' + a.min + '" aria-label="Minimum minutes"> to ' +
            '<input data-k="max" type="number" min="0" step="any" value="' + a.max + '" aria-label="Maximum minutes"> min ' +
            '<input data-k="per" placeholder="per…" value="' + esc(a.per || "") + '" class="sr-per">' +
            '<button type="button" data-delrule="' + i + '" title="Remove">×</button></div>';
        }).join("") || '<p class="muted">None yet.</p>';
      }
      drawSceneRules();
      document.getElementById("sceneRules").oninput = function (e) {
        var row = e.target.closest(".sr-row"), k = e.target.dataset.k;
        if (!row || !k) return;
        sceneRules[+row.dataset.i][k] = k === "min" || k === "max" ? parseFloat(e.target.value) || 0 : e.target.value;
      };
      document.getElementById("sceneRules").onclick = function (e) {
        var b = e.target.closest("[data-delrule]");
        if (b) { sceneRules.splice(+b.dataset.delrule, 1); drawSceneRules(); }
      };
      document.getElementById("srAdd").onclick = function () { sceneRules.push({ label: "", min: 1, max: 5, per: "" }); drawSceneRules(); };
      document.getElementById("srSave").onclick = function () {
        api("/app/api/conversations/" + convId + "/time-rules", { method: "PUT", body: { actions: sceneRules } })
          .then(function (r) { sceneRules = r.actions; drawSceneRules(); toast("Scene rules saved"); })
          .catch(function (err) { toast(err.message, true); });
      };
      document.getElementById("clockBtn").onclick = function () {
        clockPanel.hidden = !clockPanel.hidden;
        if (!clockPanel.hidden) document.getElementById("clockSet").value = currentClock().slice(0, 16);
      };
      clockPanel.onsubmit = function (e) {
        e.preventDefault();
        var set = document.getElementById("clockSet").value;
        var skip = (+document.getElementById("skipH").value || 0) * 60 + (+document.getElementById("skipM").value || 0);
        var body = { story_time: document.getElementById("clockLabel").value.trim(), skip_minutes: skip };
        if (set && set !== currentClock().slice(0, 16)) body.set = set;
        if (!body.set && !skip && !body.story_time) { toast("Set a time, a skip or a label first.", true); return; }
        api("/app/api/conversations/" + convId + "/marks", { method: "POST", body: body })
          .then(function (m) { list.push(m); clockPanel.hidden = true; clockPanel.reset(); render(); })
          .catch(function (err) { toast(err.message, true); });
      };
      var memPanel = document.getElementById("memPanel");
      function loadMemory() {
        Promise.all([api("/app/api/characters/" + c.id + "/memories?storyline=" + (conv.storyline ? conv.storyline.id : "")), api("/app/api/conversations/" + convId)]).then(function (r) {
          var mems = r[0], fresh = r[1];
          memPanel.innerHTML =
            '<div class="mem-col"><h4>This scene so far' + (fresh.summary_upto ? ' <span class="hint">up to ' + esc(stamp(fresh.summary_upto)) + "</span>" : "") + "</h4>" +
            '<textarea id="sumText" rows="5" placeholder="Filled in automatically once the scene gets long. You can edit it.">' + esc(fresh.summary) + "</textarea>" +
            '<button class="btn small" id="sumSave">Save summary</button></div>' +
            '<div class="mem-col"><h4>' + esc(c.name) + " remembers <span class=\"hint\">in every scene of this storyline</span></h4>" +
            '<form class="row" id="memAdd"><input id="memText" placeholder="Add something they should never forget"><button class="btn small">Add</button></form>' +
            '<label class="check-line"><input type="checkbox" id="memAll"> Remember in every storyline</label>' +
            '<ul class="mem-list">' + (mems.map(function (m) {
              var when = stamp(m.said_at || m.created_at) + (m.story_time ? " · story time: " + m.story_time : "");
              return '<li><div class="grow"><span>' + esc(m.content) + "</span>" +
                (m.quote ? '<q>' + esc(m.quote) + "</q>" : "") +
                '<small>' + esc(when) + " · " + (m.source === "user" ? "added by you" : "from a scene") + (m.storyline_id ? "" : " · every storyline") + "</small></div>" +
                '<button data-delmem="' + m.id + '" title="Forget">×</button></li>';
            }).join("") || '<li class="muted">Nothing yet. Memories are added automatically as you play.</li>') + "</ul></div>";
          document.getElementById("sumSave").onclick = function () {
            api("/app/api/conversations/" + convId + "/summary", { method: "PUT", body: { summary: document.getElementById("sumText").value } })
              .then(function () { toast("Summary saved"); });
          };
          document.getElementById("memAdd").onsubmit = function (e) {
            e.preventDefault();
            var t = document.getElementById("memText").value.trim();
            if (!t) return;
            api("/app/api/characters/" + c.id + "/memories", { method: "POST", body: { content: t, storyline_id: conv.storyline ? conv.storyline.id : null, everywhere: document.getElementById("memAll").checked } }).then(loadMemory)
              .catch(function (err) { toast(err.message, true); });
          };
          memPanel.querySelectorAll("[data-delmem]").forEach(function (b) {
            b.onclick = function () { api("/app/api/memories/" + b.dataset.delmem, { method: "DELETE" }).then(loadMemory); };
          });
        });
      }
      document.getElementById("memBtn").onclick = function () {
        memPanel.hidden = !memPanel.hidden;
        if (!memPanel.hidden) loadMemory();
      };
      document.getElementById("newScene").onclick = function () {
        newScene({ character_id: c.id, novel_id: conv.novel ? conv.novel.id : null, storyline_from: convId }, c.name);
      };
      document.getElementById("delConv").onclick = function () {
        if (!confirm("Delete this scene?")) return;
        api("/app/api/conversations/" + convId, { method: "DELETE" }).then(function () { location.hash = "#/chats"; });
      };
    });
  }

  // Time rules: the action-time table and pace the roleplay clock uses.
  function viewTimeRules() {
    setNav("chats");
    view.className = "";
    api("/app/api/time-rules").then(function (cfg) {
      var rows = cfg.actions.map(function (a) { return Object.assign({}, a); }), pace = cfg.pace;
      function fmt(m) { return m < 1 ? Math.round(m * 60) + " s" : m >= 60 && m % 60 === 0 ? m / 60 + " h" : m + " min"; }
      function draw() {
        view.innerHTML =
          '<form class="panel form time-rules" id="trForm"><h2>Time rules</h2>' +
          '<p class="hint">How much in-story time each kind of action takes. The AI picks a value in the range for what ' +
          "happened, the app adds it to the scene clock and prints <i>[Current Time: 02:45 AM | Day 3]</i> after every reply. " +
          "Times are in minutes; use decimals for seconds (0.5 = 30 seconds).</p>" +
          '<div class="seg" role="group" aria-label="Pace">' + cfg.paces.map(function (p) {
            return '<button type="button" data-pace="' + p + '" class="' + (p === pace ? "on" : "") + '">' + p.toFixed(1) + "x " +
              (p < 1 ? "Slow" : p > 1 ? "Fast" : "Real") + "</button>";
          }).join("") + "</div>" +
          '<div class="tr-rows">' + rows.map(function (a, i) {
            return '<div class="tr-row" data-i="' + i + '">' +
              '<input data-k="label" value="' + esc(a.label) + '" aria-label="Action" class="tr-label">' +
              '<span class="tr-range"><input data-k="min" type="number" min="0" step="any" value="' + a.min + '" aria-label="Minimum minutes"> to ' +
              '<input data-k="max" type="number" min="0" step="any" value="' + a.max + '" aria-label="Maximum minutes"> min</span>' +
              '<input data-k="per" value="' + esc(a.per) + '" placeholder="per…" aria-label="Per" class="tr-per">' +
              '<input data-k="context" value="' + esc(a.context) + '" placeholder="Context" aria-label="Context" class="tr-ctx">' +
              '<small class="tr-show">' + esc(a.min === a.max ? fmt(a.min) : fmt(a.min) + " – " + fmt(a.max)) + (a.per ? " / " + esc(a.per) : "") + "</small>" +
              '<button type="button" class="btn small ghost" data-del="' + i + '" title="Remove">×</button></div>';
          }).join("") + "</div>" +
          '<div class="row"><button type="button" class="btn small" id="trAdd">+ Add action</button>' +
          '<button type="button" class="btn small ghost" id="trReset">Reset to defaults</button>' +
          '<span class="grow"></span><button class="btn primary">Save time rules</button></div>' +
          '<p class="form-error" id="trErr"></p></form>';
        var form = document.getElementById("trForm");
        form.oninput = function (e) {
          var row = e.target.closest(".tr-row");
          if (!row) return;
          var a = rows[+row.dataset.i], k = e.target.dataset.k;
          a[k] = k === "min" || k === "max" ? parseFloat(e.target.value) || 0 : e.target.value;
          row.querySelector(".tr-show").textContent = (a.min === a.max ? fmt(a.min) : fmt(a.min) + " – " + fmt(a.max)) + (a.per ? " / " + a.per : "");
        };
        form.onclick = function (e) {
          var b = e.target.closest("button");
          if (!b) return;
          if (b.dataset.pace) { pace = +b.dataset.pace; draw(); }
          else if (b.dataset.del) { rows.splice(+b.dataset.del, 1); draw(); }
          else if (b.id === "trAdd") { rows.push({ label: "", min: 1, max: 5, per: "", context: "" }); draw(); }
          else if (b.id === "trReset") { rows = cfg.defaults.map(function (a) { return Object.assign({}, a); }); pace = 1; draw(); }
        };
        form.onsubmit = function (e) {
          e.preventDefault();
          api("/app/api/time-rules", { method: "PUT", body: { pace: pace, actions: rows } })
            .then(function () { toast("Time rules saved"); history.back(); })
            .catch(function (err) { document.getElementById("trErr").textContent = err.message; });
        };
      }
      draw();
    });
  }

  // Append roleplay text to the last chapter of a novel, as prose.
  function addToChapter(novelId, text) {
    api("/app/api/novels/" + novelId).then(function (n) {
      var ch = n.chapters[n.chapters.length - 1];
      if (!ch) return toast("That novel has no chapters", true);
      return api("/app/api/chapters/" + ch.id).then(function (full) {
        var content = (full.content.trim() ? full.content.replace(/\s*$/, "\n\n") : "") + text.replace(/\*([^*\n]+)\*/g, "$1").replace(/`([^`\n]+)`|\(\(([^\n]+?)\)\)/g, function (m, a, b) { return "*" + (a || b) + "*"; });
        return api("/app/api/chapters/" + ch.id, { method: "PUT", body: { content: content } });
      }).then(function () { toast("Added to " + ch.title); });
    }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- story bible ----------

  var TROPES = ["enemies to lovers", "forced proximity", "mafia", "captive", "stalker", "touch her and die",
    "forbidden", "revenge", "arranged marriage", "bodyguard", "age gap", "who did this to you", "morally grey hero",
    "fake dating", "villain gets the girl", "slow burn", "possessive hero", "dark academia (adults)"];

  function viewBible(id) {
    setNav("home");
    var blank = { title: "", premise: "", tropes: "", setting: "", pov: "first person, present tense", tone: "dark, obsessive, slow-burn",
      heat: "explicit", style_notes: "", model_id: "", cast: [] };
    Promise.all([id ? api("/app/api/novels/" + id) : Promise.resolve(blank), api("/app/api/characters")]).then(function (r) {
      var n = r[0], chars = r[1];
      var castMap = {};
      (n.cast || []).forEach(function (c) { castMap[c.character_id] = c.role; });
      view.innerHTML =
        '<form class="panel form bible" id="bibleForm">' +
        "<h2>" + (id ? "Story bible" : "Start a new novel") + "</h2>" +
        '<p class="muted">Everything here is given to the AI each time it writes, so it keeps your voice, cast and rules consistent.</p>' +
        '<label>Title<input name="title" required value="' + esc(n.title) + '" placeholder="Crown of Thorns"></label>' +
        '<label>Premise<textarea name="premise" rows="4" placeholder="The core story in a few sentences: who, what they want, what stands in the way.">' + esc(n.premise) + "</textarea></label>" +
        '<label>Tropes <span class="hint">click to add</span><div class="choices">' +
        TROPES.map(function (t) { return '<button type="button" class="chip" data-trope="' + t + '">' + t + "</button>"; }).join("") +
        '</div><input name="tropes" value="' + esc(n.tropes) + '"></label>' +
        '<label>Setting<textarea name="setting" rows="2" placeholder="Place, era, the world\'s rules.">' + esc(n.setting) + "</textarea></label>" +
        '<div class="two"><label>Point of view and tense<input name="pov" value="' + esc(n.pov) + '"></label>' +
        '<label>Tone<input name="tone" value="' + esc(n.tone) + '"></label></div>' +
        '<div class="two"><label>Heat level<select name="heat">' + ["closed door", "sensual", "steamy", "explicit"].map(function (h) {
          return "<option" + (n.heat === h ? " selected" : "") + ">" + h + "</option>"; }).join("") + "</select></label>" +
        '<label>AI model<select name="model_id"><option value="">Default (' + esc(state.me.default_model) + ")</option>" +
        state.models.map(function (m) { return '<option value="' + esc(m.model_id) + '"' + (n.model_id === m.model_id ? " selected" : "") + ">" + esc(m.display_name) + "</option>"; }).join("") +
        "</select></label></div>" +
        '<label>Style notes <span class="hint">voice, words to avoid, content warnings, anything the AI must follow</span><textarea name="style_notes" rows="3">' + esc(n.style_notes) + "</textarea></label>" +
        '<fieldset class="cast"><legend>Cast <span class="hint">tick characters and give each a role</span></legend>' +
        chars.map(function (c) {
          var on = Object.prototype.hasOwnProperty.call(castMap, c.id);
          return '<div class="cast-row">' + avatar(c) + '<label class="check"><input type="checkbox" data-cast="' + c.id + '"' + (on ? " checked" : "") + "> " + esc(c.name) + "</label>" +
            '<input data-role="' + c.id + '" placeholder="Role, e.g. love interest" value="' + esc(castMap[c.id] || "") + '"></div>';
        }).join("") + '<a class="btn small" href="#/character/new">+ New character</a></fieldset>' +
        '<p class="form-error" id="bibleErr"></p>' +
        '<div class="row"><button class="btn primary">' + (id ? "Save bible" : "Create novel") + "</button>" +
        (id ? '<a class="btn" href="#/novel/' + id + '">Back to writing</a><button type="button" class="btn ghost danger" id="delNovel">Delete novel</button>' : "") +
        "</div></form>";
      var form = document.getElementById("bibleForm");
      form.querySelectorAll("[data-trope]").forEach(function (b) {
        b.onclick = function () {
          var list = form.tropes.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
          var t = b.getAttribute("data-trope");
          if (list.indexOf(t) === -1) list.push(t);
          form.tropes.value = list.join(", ");
        };
      });
      form.onsubmit = function (e) {
        e.preventDefault();
        var body = { id: id, cast: [] };
        ["title", "premise", "tropes", "setting", "pov", "tone", "heat", "style_notes", "model_id"].forEach(function (k) { body[k] = form[k].value; });
        form.querySelectorAll("[data-cast]").forEach(function (cb) {
          if (cb.checked) body.cast.push({ character_id: +cb.dataset.cast, role: form.querySelector('[data-role="' + cb.dataset.cast + '"]').value });
        });
        api("/app/api/novels", { method: "POST", body: body })
          .then(function (r) { location.hash = "#/novel/" + r.id; })
          .catch(function (err) { document.getElementById("bibleErr").textContent = err.message; });
      };
      var del = document.getElementById("delNovel");
      if (del) del.onclick = function () {
        if (!confirm("Delete " + n.title + " and all its chapters? This can't be undone.")) return;
        api("/app/api/novels/" + id, { method: "DELETE" }).then(function () { location.hash = "#/studio"; });
      };
    });
  }

  // ---------- writing studio ----------

  var MODES = [
    ["continue", "Continue", "Keep writing from where the chapter ends."],
    ["scene", "Write scene", "Describe the beat you want written."],
    ["dialogue", "Dialogue", "Who is talking and what is at stake."],
    ["describe", "Describe", "A place, a person or a moment to bring alive."],
    ["rewrite", "Rewrite", "Select text in the chapter, then say how to change it."],
    ["brainstorm", "Brainstorm", "Ask for twists, scene ideas or lines."],
    ["outline", "Outline", "Plan the next chapters."],
  ];

  function viewStudio(novelId, chapterId) {
    setNav("home");
    view.className = "page-studio";
    api("/app/api/novels/" + novelId).then(function (n) {
      if (!chapterId && n.chapters.length) { location.replace("#/novel/" + novelId + "/ch/" + n.chapters[n.chapters.length - 1].id); return; }
      return (chapterId ? api("/app/api/chapters/" + chapterId) : Promise.resolve(null)).then(function (ch) { renderStudio(n, ch); });
    }).catch(function (e) { view.innerHTML = '<div class="empty">' + esc(e.message) + "</div>"; });
  }

  function renderStudio(n, ch) {
    var mode = "continue", ctrl = null, saveTimer = null, dirty = false, output = "";
    view.innerHTML =
      '<div class="studio">' +
      '<aside class="sidebar chapters">' +
      '<div class="novel-title"><b>' + esc(n.title) + '</b><a class="btn small ghost" href="#/novel/' + n.id + '/bible">Story bible</a></div>' +
      "<h4>Chapters</h4>" +
      n.chapters.map(function (c) {
        return '<div class="chapter-item' + (ch && c.id === ch.id ? " active" : "") + '"><a href="#/novel/' + n.id + "/ch/" + c.id + '">' +
          '<span class="num">' + c.position + "</span>" + esc(c.title) + "</a>" +
          '<span class="ch-tools"><button data-move="up" data-id="' + c.id + '" title="Move up">↑</button><button data-move="down" data-id="' + c.id + '" title="Move down">↓</button></span></div>';
      }).join("") +
      '<button class="btn small wide" id="addCh">+ Add chapter</button>' +
      "<h4>Cast</h4>" +
      (n.cast.length ? n.cast.map(function (c) {
        return '<button class="cast-chip" data-scene="' + c.character_id + '" title="Roleplay a scene with ' + esc(c.name) + '">' + avatar(c) +
          "<span><b>" + esc(c.name) + "</b><small>" + esc(c.role || "cast") + "</small></span></button>";
      }).join("") : '<p class="muted pad">Add characters in the story bible.</p>') +
      '<a class="btn small ghost wide" href="/app/api/novels/' + n.id + '/export">Export manuscript (.md)</a>' +
      "</aside>" +
      (ch ? '<section class="editor">' +
        '<div class="editor-head"><input id="chTitle" class="ch-title" value="' + esc(ch.title) + '">' +
        '<span class="muted small" id="saveState">Saved</span>' +
        '<button class="btn small ghost danger" id="delCh" title="Delete chapter">🗑</button></div>' +
        '<textarea id="chText" class="manuscript" placeholder="Start writing, or ask the co-author to begin the chapter.">' + esc(ch.content) + "</textarea>" +
        '<details class="summary"><summary>Chapter summary <span class="muted">(used for continuity in later chapters)</span></summary>' +
        '<textarea id="chSummary" rows="3">' + esc(ch.summary) + '</textarea><button class="btn small" id="sumBtn">Summarize with AI</button></details>' +
        '<div class="editor-foot muted small"><span id="wc"></span></div></section>'
        : '<section class="editor empty">No chapters yet. <button class="btn primary" id="addCh2">Add the first chapter</button></section>') +
      '<aside class="coauthor">' +
      "<h4>Co-author</h4>" +
      '<div class="modes">' + MODES.map(function (m) { return '<button class="chip' + (m[0] === mode ? " active" : "") + '" data-mode="' + m[0] + '">' + m[1] + "</button>"; }).join("") + "</div>" +
      '<textarea id="instr" rows="4" placeholder="' + MODES[0][2] + '"></textarea>' +
      '<div class="row"><select id="len"><option value="short">Short</option><option value="medium" selected>Medium</option><option value="long">Long</option></select>' +
      '<button class="btn primary grow" id="genBtn">Write</button></div>' +
      '<div class="output" id="out"><p class="muted">Generated text appears here. Nothing changes in your chapter until you insert it.</p></div>' +
      '<div class="row out-tools" id="outTools" hidden><button class="btn small" data-out="append">Append to chapter</button>' +
      '<button class="btn small" data-out="cursor">Insert at cursor</button><button class="btn small" data-out="replace">Replace selection</button>' +
      '<button class="btn small ghost" data-out="discard">Discard</button></div>' +
      "</aside></div>";

    var addCh = function () {
      api("/app/api/novels/" + n.id + "/chapters", { method: "POST", body: {} }).then(function (r) { location.hash = "#/novel/" + n.id + "/ch/" + r.id; });
    };
    ["addCh", "addCh2"].forEach(function (bid) {
      var b = document.getElementById(bid);
      if (b) b.onclick = addCh;
    });

    view.querySelectorAll("[data-move]").forEach(function (b) {
      b.onclick = function () {
        api("/app/api/chapters/" + b.dataset.id + "/move", { method: "POST", body: { direction: b.dataset.move } }).then(route);
      };
    });
    view.querySelectorAll("[data-scene]").forEach(function (b) {
      b.onclick = function () {
        api("/app/api/conversations", { method: "POST", body: { character_id: +b.dataset.scene, novel_id: n.id } })
          .then(function (r) { location.hash = "#/chat/" + r.id; });
      };
    });

    var text = document.getElementById("chText");
    var instr = document.getElementById("instr");
    var out = document.getElementById("out");
    var outTools = document.getElementById("outTools");
    var genBtn = document.getElementById("genBtn");
    var lastSel = { start: 0, end: 0 };

    function save() {
      if (!ch || !dirty) return Promise.resolve();
      dirty = false;
      document.getElementById("saveState").textContent = "Saving…";
      return api("/app/api/chapters/" + ch.id, { method: "PUT", body: {
        title: document.getElementById("chTitle").value, content: text.value, summary: document.getElementById("chSummary").value } })
        .then(function () { document.getElementById("saveState").textContent = "Saved"; })
        .catch(function (e) { dirty = true; document.getElementById("saveState").textContent = "Not saved: " + e.message; });
    }
    function touch() {
      dirty = true;
      document.getElementById("saveState").textContent = "Editing…";
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 1200);
      if (text) document.getElementById("wc").textContent = words(text.value).toLocaleString() + " words";
    }
    window.onbeforeunload = function () { if (dirty) { save(); return "Unsaved changes"; } };
    cleanup = function () { clearTimeout(saveTimer); save(); if (ctrl) ctrl.abort(); window.onbeforeunload = null; };

    if (ch) {
      text.oninput = touch;
      document.getElementById("chTitle").oninput = touch;
      document.getElementById("chSummary").oninput = touch;
      document.getElementById("wc").textContent = words(text.value).toLocaleString() + " words";
      text.onselect = text.onkeyup = text.onmouseup = function () { lastSel = { start: text.selectionStart, end: text.selectionEnd }; };
      document.getElementById("delCh").onclick = function () {
        if (!confirm("Delete " + ch.title + "? This can't be undone.")) return;
        dirty = false;
        api("/app/api/chapters/" + ch.id, { method: "DELETE" }).then(function () { location.hash = "#/novel/" + n.id; });
      };
      document.getElementById("sumBtn").onclick = function (e) {
        e.preventDefault();
        var sumEl = document.getElementById("chSummary");
        save().then(function () {
          sumEl.value = "Summarizing…";
          return stream("/app/api/chapters/" + ch.id + "/summarize", {}, function (t) { sumEl.value = t; });
        }).catch(function (err) { sumEl.value = ch.summary || ""; toast(err.message, true); });
      };
    }

    view.querySelectorAll("[data-mode]").forEach(function (b) {
      b.onclick = function () {
        mode = b.dataset.mode;
        view.querySelectorAll("[data-mode]").forEach(function (x) { x.classList.toggle("active", x === b); });
        instr.placeholder = MODES.filter(function (m) { return m[0] === mode; })[0][2];
      };
    });

    genBtn.onclick = function () {
      if (ctrl) { ctrl.abort(); return; }
      var selection = text ? text.value.slice(lastSel.start, lastSel.end) : "";
      if (mode === "rewrite" && !selection) { toast("Select the passage to rewrite in the chapter first.", true); return; }
      save().then(function () {
        ctrl = new AbortController();
        genBtn.textContent = "Stop";
        out.classList.add("typing-out");
        out.innerHTML = '<div class="gen typing"></div>';
        outTools.hidden = true;
        return stream("/app/api/novels/" + n.id + "/assist", {
          chapter_id: ch ? ch.id : null, mode: mode, instruction: instr.value, selection: selection,
          length: document.getElementById("len").value,
        }, function (t) { output = t; out.firstChild.textContent = t; out.scrollTop = out.scrollHeight; }, ctrl.signal);
      }).then(function (res) {
        if (res) output = res.text;
      }).catch(function (e) {
        if (e.name !== "AbortError") toast(e.message, true);
      }).finally(function () {
        ctrl = null;
        genBtn.textContent = "Write";
        out.classList.remove("typing-out");
        var g = out.querySelector(".gen");
        if (g) g.classList.remove("typing");
        outTools.hidden = !output || !ch;
      });
    };

    outTools.onclick = function (e) {
      var b = e.target.closest("[data-out]");
      if (!b || !ch) return;
      var v = text.value, act = b.dataset.out;
      if (act === "append") {
        text.value = (v.trim() ? v.replace(/\s*$/, "\n\n") : "") + output;
      } else if (act === "cursor") {
        text.value = v.slice(0, lastSel.end) + output + v.slice(lastSel.end);
      } else if (act === "replace") {
        if (lastSel.start === lastSel.end) { toast("Select text in the chapter to replace.", true); return; }
        text.value = v.slice(0, lastSel.start) + output + v.slice(lastSel.end);
      }
      if (act !== "discard") { touch(); toast("Inserted into " + ch.title); }
      output = "";
      out.innerHTML = '<p class="muted">Generated text appears here.</p>';
      outTools.hidden = true;
      if (act === "append") text.scrollTop = text.scrollHeight;
    };
  }

  // ---------- boot ----------

  function boot() {
    api("/app/api/me").then(function (me) {
      if (!me.authenticated) { state.me = null; showLogin(); return; }
      state.me = me;
      document.getElementById("topbar").hidden = false;
      document.querySelectorAll(".nav a[data-ic]").forEach(function (a) {
        if (!a.querySelector(".ic")) a.insertAdjacentHTML("afterbegin", ic(a.dataset.ic));
      });
      renderAccount();
      wireSideToggle();
      return api("/app/api/models").then(function (m) { state.models = m; }).catch(function () {}).then(route);
    });
  }

  window.addEventListener("hashchange", route);
  document.addEventListener("click", function (e) {
    var list = document.getElementById("menuList");
    if (list && !e.target.closest(".menu")) list.hidden = true;
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(function () {});
  boot();
})();
