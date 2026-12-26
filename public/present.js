(function () {
  "use strict";

  /* ============================================================
     A Little Present — client app
     builder → create package → share link → recipient opens box
     ============================================================ */

  var THUMBS = {
    note: "/assets/note.svg",
    photo: "/assets/photo.svg",
    song: "/assets/song.svg",
    video: "/assets/video.svg",
    gift: "/assets/gift.svg",
    voice: "/assets/voice.svg",
    drawing: "/assets/drawing.svg",
    map: "/assets/map.svg",
    coupon: "/assets/coupon.svg",
    news: "/assets/news.svg"
  };
  var LABELS = {
    note: "Note", photo: "Photo", song: "Song", video: "Video", gift: "Gift",
    voice: "Voice", drawing: "Drawing", map: "Location", coupon: "Coupon", news: "News"
  };
  var DRAW_COLORS = ["#1a1a1a", "#8A6A4A", "#A9483F", "#c96a8e", "#7a9e62", "#ffffff"];
  var BOX_PHOTO = "/assets/care-package-box.svg";
  var MAX_PHOTO_BYTES = 5 * 1024 * 1024;
  var DRAFT_KEY = "littlePresentDraft";

  var state = { title: "", message: "", from: "", anonymous: false, items: [] };

  /* ---------- tiny DOM helpers ---------- */
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      if (k === "class") node.className = attrs[k];
      else if (k === "text") node.textContent = attrs[k];
      else if (k.indexOf("on") === 0) node.addEventListener(k.slice(2), attrs[k]);
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function $(id) { return document.getElementById(id); }

  function showError(msg) {
    var box = $("errorMsg");
    box.textContent = msg;
    box.style.display = msg ? "block" : "none";
  }

  /* ---------- media helpers ---------- */
  function formatAudioTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var s = Math.floor(sec);
    var m = Math.floor(s / 60);
    s = s % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function pickVoiceMime() {
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
    var candidates = [
      "audio/mp4;codecs=mp4a.40.2",
      "audio/mp4",
      "audio/aac",
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus"
    ];
    for (var i = 0; i < candidates.length; i++) {
      try {
        if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
      } catch (e) {}
    }
    return "";
  }

  function voiceExtForMime(mime) {
    var base = String(mime || "").split(";")[0].trim().toLowerCase();
    if (base === "audio/mp4" || base === "audio/aac" || base === "audio/x-m4a") return "m4a";
    if (base === "audio/mpeg" || base === "audio/mp3") return "mp3";
    if (base === "audio/ogg") return "ogg";
    if (base === "audio/wav" || base === "audio/x-wav") return "wav";
    return "webm";
  }

  function stopStream(stream) {
    if (!stream) return;
    try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
  }

  /**
   * Keep a blob inline as a data: URL so photos, drawings and voice memos
   * travel inside the share link itself (no upload storage needed).
   */
  function uploadBlob(blob, filename) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error("Could not read file")); };
      reader.onload = function () { resolve(String(reader.result)); };
      reader.readAsDataURL(blob);
    });
  }

  function resizeImageToBlob(file, maxW, quality) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = reject;
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var scale = Math.min(1, maxW / img.width);
          var canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          var ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) { resolve(blob); }, "image/jpeg", quality || 0.8);
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function youtubeId(url) {
    var m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{6,})/i);
    return m ? m[1] : null;
  }
  function vimeoId(url) {
    var m = url.match(/vimeo\.com\/(\d+)/i);
    return m ? m[1] : null;
  }
  function spotifyEmbed(url) {
    var m = url.match(/open\.spotify\.com\/(track|album|playlist|episode)\/([A-Za-z0-9]+)/i);
    return m ? "https://open.spotify.com/embed/" + m[1] + "/" + m[2] : null;
  }

  /* ---------- shared audio player ---------- */
  function createVoicePlayer(src) {
    var wrap = el("div", { class: "voice-player" });
    var audio = el("audio", { preload: "auto" });
    audio.setAttribute("playsinline", "true");
    audio.setAttribute("webkit-playsinline", "true");
    if (src) audio.src = src;
    var playBtn = el("button", { type: "button", class: "voice-player__play", "aria-label": "Play" });
    playBtn.textContent = "▶";
    var seek = el("input", { type: "range", class: "voice-player__seek", min: "0", max: "0", value: "0", step: "0.01" });
    var time = el("span", { class: "voice-player__time", text: "0:00" });
    wrap.appendChild(playBtn);
    wrap.appendChild(seek);
    wrap.appendChild(time);
    wrap.appendChild(audio);

    var scrubbing = false;
    var fixingDuration = false;

    function syncTime() {
      time.textContent = formatAudioTime(audio.currentTime) + " / " + formatAudioTime(audio.duration || 0);
      if (!scrubbing && isFinite(audio.duration) && audio.duration > 0) {
        seek.max = String(audio.duration);
        seek.value = String(audio.currentTime);
      }
    }

    function revealDuration() {
      if (isFinite(audio.duration) && audio.duration > 0) { syncTime(); return; }
      if (fixingDuration) return;
      fixingDuration = true;
      var done = function () {
        if (!isFinite(audio.duration) || audio.duration <= 0) return;
        audio.removeEventListener("timeupdate", done);
        audio.removeEventListener("durationchange", done);
        fixingDuration = false;
        try { audio.currentTime = 0; } catch (e) {}
        syncTime();
      };
      audio.addEventListener("timeupdate", done);
      audio.addEventListener("durationchange", done);
      try { audio.currentTime = 1e10; } catch (e) { fixingDuration = false; }
    }

    playBtn.addEventListener("click", function () {
      if (audio.paused) {
        var p = audio.play();
        if (p && p.catch) p.catch(function () { time.textContent = "Can't play"; });
      } else {
        audio.pause();
      }
    });
    audio.addEventListener("play", function () { playBtn.textContent = "❚❚"; playBtn.setAttribute("aria-label", "Pause"); });
    audio.addEventListener("pause", function () { playBtn.textContent = "▶"; playBtn.setAttribute("aria-label", "Play"); });
    audio.addEventListener("ended", function () { playBtn.textContent = "▶"; playBtn.setAttribute("aria-label", "Play"); });
    audio.addEventListener("error", function () { playBtn.textContent = "▶"; time.textContent = "Can't play"; });
    audio.addEventListener("timeupdate", syncTime);
    audio.addEventListener("loadedmetadata", revealDuration);
    seek.addEventListener("pointerdown", function () { scrubbing = true; });
    seek.addEventListener("pointerup", function () { scrubbing = false; });
    seek.addEventListener("input", function () {
      var v = Number(seek.value);
      if (isFinite(v)) audio.currentTime = v;
      time.textContent = formatAudioTime(audio.currentTime) + " / " + formatAudioTime(audio.duration || 0);
    });

    return {
      root: wrap,
      audio: audio,
      setSrc: function (url) {
        fixingDuration = false;
        audio.src = url || "";
        audio.load();
        playBtn.textContent = "▶";
        seek.value = "0";
        seek.max = "0";
        syncTime();
      }
    };
  }

  /* ============================================================
     BUILDER
     ============================================================ */

  function renderTypeGrid() {
    var grid = $("typeGrid");
    grid.innerHTML = "";
    Object.keys(THUMBS).forEach(function (type) {
      var icon = el("div", { class: "type-icon" }, [
        el("span", { class: "marker-circle", "aria-hidden": "true" }),
        el("img", { src: THUMBS[type], alt: LABELS[type], draggable: "false" })
      ]);
      var btn = el("button", { class: "type-btn", type: "button", onclick: function () { showItemForm(type); } }, [
        icon,
        el("span", { text: "+ " + LABELS[type] })
      ]);
      grid.appendChild(btn);
    });
  }

  function showItemForm(type) {
    var host = $("itemFormHost");
    var backdrop = $("itemFormBackdrop");
    $("itemFormTitle").textContent = ("Add " + (LABELS[type] || type)).toUpperCase();
    host.innerHTML = "";
    var form = el("div", { class: "item-form" });

    function closeForm() {
      if (form._teardown) {
        try { form._teardown(); } catch (e) {}
        form._teardown = null;
      }
      host.innerHTML = "";
      backdrop.classList.remove("visible");
      document.body.classList.remove("modal-open");
    }

    function addField(labelText, inputEl) {
      form.appendChild(el("label", { class: "field-label", text: labelText }));
      form.appendChild(inputEl);
    }

    var draft = { type: type };

    /* ---- note ---- */
    if (type === "note") {
      var ta = el("textarea", { placeholder: "write something..." });
      addField("Note", ta);
      form._collect = function () {
        draft.text = ta.value.trim();
        return draft.text ? draft : null;
      };
    }

    /* ---- photo ---- */
    if (type === "photo") {
      var file = el("input", { type: "file", accept: "image/*" });
      var preview = el("img", { class: "photo-preview", alt: "Photo preview" });
      preview.hidden = true;
      var previewUrl = "";
      var photoHint = el("div", { class: "upload-status", text: "Max file size: 5MB" });
      var cap = el("input", { type: "text", placeholder: "caption (optional)" });
      addField("Photo", file);
      form.appendChild(photoHint);
      form.appendChild(preview);
      addField("Caption", cap);

      function clearPreview() {
        if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ""; }
        preview.hidden = true;
        preview.removeAttribute("src");
      }

      file.addEventListener("change", function () {
        clearPreview();
        photoHint.textContent = "Max file size: 5MB";
        photoHint.classList.remove("is-error");
        if (!file.files || !file.files[0]) return;
        if (file.files[0].size > MAX_PHOTO_BYTES) {
          file.value = "";
          photoHint.textContent = "That photo is too large — please choose one under 5MB.";
          photoHint.classList.add("is-error");
          return;
        }
        previewUrl = URL.createObjectURL(file.files[0]);
        preview.src = previewUrl;
        preview.hidden = false;
      });

      form._teardown = clearPreview;
      form._collect = function () {
        if (!file.files || !file.files[0]) return null;
        if (file.files[0].size > MAX_PHOTO_BYTES) throw new Error("Photo must be under 5MB");
        return resizeImageToBlob(file.files[0], 640, 0.8)
          .then(function (blob) {
            if (!blob) throw new Error("Could not process that image");
            return uploadBlob(blob, "photo.jpg");
          })
          .then(function (fileUrl) {
            draft.fileUrl = fileUrl;
            draft.caption = cap.value.trim();
            return draft;
          });
      };
    }

    /* ---- song ---- */
    if (type === "song") {
      var url1 = el("input", { type: "url", placeholder: "https://open.spotify.com/track/..." });
      var titleInput = el("input", { type: "text", placeholder: "song title (optional)" });
      addField("Song link (Spotify, Apple Music, YouTube Music...)", url1);
      addField("Title", titleInput);
      form._collect = function () {
        draft.url = url1.value.trim();
        draft.title = titleInput.value.trim();
        return draft.url ? draft : null;
      };
    }

    /* ---- video ---- */
    if (type === "video") {
      var url2 = el("input", { type: "url", placeholder: "https://youtube.com/watch?v=..." });
      var cap2 = el("input", { type: "text", placeholder: "caption (optional)" });
      addField("Video link (YouTube, Vimeo...)", url2);
      addField("Caption", cap2);
      form._collect = function () {
        draft.url = url2.value.trim();
        draft.caption = cap2.value.trim();
        return draft.url ? draft : null;
      };
    }

    /* ---- gift ---- */
    if (type === "gift") {
      var url3 = el("input", { type: "url", placeholder: "https://..." });
      var note3 = el("textarea", { placeholder: "a note to go with it (optional)" });
      addField("Gift card / e-gift link", url3);
      addField("Note", note3);
      form._collect = function () {
        draft.url = url3.value.trim();
        draft.note = note3.value.trim();
        return draft.url ? draft : null;
      };
    }

    /* ---- map ---- */
    if (type === "map") {
      var placeName = el("input", { type: "text", placeholder: "our coffee shop / the park / home" });
      var mapUrl = el("input", { type: "url", placeholder: "https://maps.google.com/..." });
      var mapNote = el("textarea", { placeholder: "why this place matters (optional)" });
      addField("Place name", placeName);
      addField("Map link (Google Maps, Apple Maps...)", mapUrl);
      addField("Note", mapNote);
      form._collect = function () {
        draft.title = placeName.value.trim();
        draft.url = mapUrl.value.trim();
        draft.note = mapNote.value.trim();
        return draft.title && draft.url ? draft : null;
      };
    }

    /* ---- coupon ---- */
    if (type === "coupon") {
      var couponFor = el("input", { type: "text", placeholder: "one movie night / one free hug / one vent call" });
      var couponNote = el("textarea", { placeholder: "fine print or a little note (optional)" });
      addField("This coupon is good for", couponFor);
      addField("Note", couponNote);
      form._collect = function () {
        draft.title = couponFor.value.trim();
        draft.note = couponNote.value.trim();
        return draft.title ? draft : null;
      };
    }

    /* ---- news ---- */
    if (type === "news") {
      var newsUrl = el("input", { type: "url", placeholder: "https://..." });
      var newsTitle = el("input", { type: "text", placeholder: "article title (optional)" });
      var newsNote = el("textarea", { placeholder: "why you're sending this (optional)" });
      addField("Article link", newsUrl);
      addField("Headline", newsTitle);
      addField("Note", newsNote);
      form._collect = function () {
        draft.url = newsUrl.value.trim();
        draft.title = newsTitle.value.trim();
        draft.note = newsNote.value.trim();
        return draft.url ? draft : null;
      };
    }

    /* ---- voice ---- */
    if (type === "voice") {
      var BAR_COUNT = 24;
      var voiceUI = el("div", { class: "voice-recorder" });
      var viz = el("div", { class: "voice-recorder__viz", "aria-hidden": "true" });
      var bars = [];
      for (var bi = 0; bi < BAR_COUNT; bi++) {
        var bar = el("span", { class: "voice-recorder__bar" });
        bar.style.setProperty("--i", String(bi));
        viz.appendChild(bar);
        bars.push(bar);
      }
      var recBadge = el("span", { class: "voice-recorder__badge" }, [
        el("span", { class: "voice-recorder__dot" }),
        el("span", { text: "REC" })
      ]);
      var timeEl = el("span", { class: "voice-recorder__time", text: "0:00" });
      var meta = el("div", { class: "voice-recorder__meta" }, [recBadge, timeEl]);
      var status = el("div", { class: "upload-status", text: "Not recorded yet" });
      var recBtn = el("button", { type: "button", class: "voice-recorder__btn", text: "Record" });
      var actions = el("div", { class: "voice-recorder__actions" }, [recBtn]);
      var memoPlayer = createVoicePlayer();
      memoPlayer.root.classList.add("voice-recorder__player");
      voiceUI.appendChild(viz);
      voiceUI.appendChild(meta);
      voiceUI.appendChild(actions);
      voiceUI.appendChild(status);
      voiceUI.appendChild(memoPlayer.root);

      var mediaRecorder = null, chunks = [], recording = false, uploading = false;
      var audioCtx = null, analyser = null, rafId = 0, timerId = 0, startedAt = 0;
      var activeStream = null, meterStream = null;

      function formatMs(ms) {
        var s = Math.floor(ms / 1000);
        var m = Math.floor(s / 60);
        s = s % 60;
        return m + ":" + (s < 10 ? "0" : "") + s;
      }

      function resetBars() {
        for (var i = 0; i < bars.length; i++) bars[i].style.transform = "scaleY(0.12)";
      }

      function stopMeter() {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (timerId) { clearInterval(timerId); timerId = 0; }
        if (audioCtx) {
          audioCtx.close().catch(function () {});
          audioCtx = null;
          analyser = null;
        }
        resetBars();
        timeEl.textContent = "0:00";
      }

      function showMemo(fileUrl) {
        draft.fileUrl = fileUrl;
        memoPlayer.setSrc(fileUrl);
        memoPlayer.root.classList.add("is-visible");
        voiceUI.classList.add("has-memo");
        recBtn.textContent = "Record again";
        status.textContent = "Recorded — play it back or record again";
      }

      function paintMeter() {
        if (!recording || !analyser) return;
        var data = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(data);
        for (var i = 0; i < bars.length; i++) {
          var idx = Math.floor((i / bars.length) * data.length);
          var level = data[idx] / 255;
          var idle = 0.12 + 0.08 * Math.sin(Date.now() / 280 + i * 0.45);
          bars[i].style.transform = "scaleY(" + Math.max(idle, 0.14 + level * 0.86).toFixed(3) + ")";
        }
        rafId = requestAnimationFrame(paintMeter);
      }

      function startMeter(stream) {
        startedAt = Date.now();
        timeEl.textContent = "0:00";
        timerId = setInterval(function () {
          timeEl.textContent = formatMs(Date.now() - startedAt);
        }, 250);
        if (!stream) {
          voiceUI.classList.add("is-fallback");
          return;
        }
        try {
          var Ctx = window.AudioContext || window.webkitAudioContext;
          audioCtx = new Ctx();
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          analyser.smoothingTimeConstant = 0.72;
          audioCtx.createMediaStreamSource(stream).connect(analyser);
          if (audioCtx.state === "suspended") audioCtx.resume();
          paintMeter();
        } catch (e) {
          voiceUI.classList.add("is-fallback");
        }
      }

      recBtn.addEventListener("click", function () {
        if (uploading) return;
        if (!recording) {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            status.textContent = "Voice recording isn't supported in this browser.";
            return;
          }
          if (draft.fileUrl) {
            draft.fileUrl = "";
            memoPlayer.audio.pause();
            memoPlayer.setSrc("");
            memoPlayer.root.classList.remove("is-visible");
            voiceUI.classList.remove("has-memo");
          }
          navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
          }).then(function (stream) {
            chunks = [];
            var mimeType = pickVoiceMime();
            try {
              mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType: mimeType }) : new MediaRecorder(stream);
            } catch (e) {
              mediaRecorder = new MediaRecorder(stream);
            }
            mediaRecorder.ondataavailable = function (e) {
              if (e.data && e.data.size > 0) chunks.push(e.data);
            };
            mediaRecorder.onstop = function () {
              var recType = "";
              try { recType = mediaRecorder.mimeType || mimeType || ""; } catch (e) {}
              recType = String(recType).split(";")[0].trim() || "audio/webm";
              if (recType === "audio/aac" || recType === "video/mp4") recType = "audio/mp4";
              var blob = new Blob(chunks, { type: recType });
              stopStream(activeStream);
              activeStream = null;
              stopStream(meterStream);
              meterStream = null;
              stopMeter();
              voiceUI.classList.remove("is-recording", "is-fallback");
              recBtn.textContent = "Record";
              if (!blob.size) {
                status.textContent = "Recording was empty — try again.";
                return;
              }
              uploading = true;
              status.textContent = "Saving...";
              uploadBlob(blob, "voice." + voiceExtForMime(recType))
                .then(function (fileUrl) {
                  showMemo(fileUrl);
                  uploading = false;
                })
                .catch(function (err) {
                  status.textContent = "Upload failed: " + err.message;
                  uploading = false;
                });
            };
            try { meterStream = stream.clone(); } catch (e) { meterStream = null; }
            mediaRecorder.start();
            activeStream = stream;
            recording = true;
            voiceUI.classList.add("is-recording");
            recBtn.textContent = "Stop";
            status.textContent = "Listening… speak into your mic";
            startMeter(meterStream);
          }).catch(function () {
            status.textContent = "Microphone permission was denied.";
          });
        } else {
          stopMeter();
          stopStream(meterStream);
          meterStream = null;
          if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
          recording = false;
          recBtn.textContent = "Record";
        }
      });

      form.appendChild(el("label", { class: "field-label", text: "Voice memo" }));
      form.appendChild(voiceUI);
      form._collect = function () { return draft.fileUrl ? draft : null; };
      form._teardown = function () {
        if (recording && mediaRecorder && mediaRecorder.state !== "inactive") {
          try { mediaRecorder.onstop = null; mediaRecorder.stop(); } catch (e) {}
          recording = false;
        }
        stopStream(activeStream);
        activeStream = null;
        stopStream(meterStream);
        meterStream = null;
        stopMeter();
      };
    }

    /* ---- drawing ---- */
    if (type === "drawing") {
      var drawPad = createDrawPad();
      var capDraw = el("input", { type: "text", placeholder: "caption (optional)" });
      form.appendChild(el("label", { class: "field-label", text: "Draw something" }));
      form.appendChild(drawPad.root);
      addField("Caption", capDraw);
      form._collect = function () {
        if (!drawPad.hasInk()) return null;
        return new Promise(function (resolve, reject) {
          drawPad.canvas.toBlob(function (blob) {
            if (!blob) {
              reject(new Error("Could not export that drawing — try again"));
              return;
            }
            uploadBlob(blob, "drawing.png")
              .then(function (fileUrl) {
                draft.fileUrl = fileUrl;
                draft.caption = capDraw.value.trim();
                resolve(draft);
              })
              .catch(reject);
          }, "image/png");
        });
      };
    }

    var addBtn = el("button", {
      type: "button", text: "Add to package",
      onclick: function () {
        addBtn.disabled = true;
        addBtn.textContent = "Adding...";
        Promise.resolve(form._collect()).then(function (item) {
          addBtn.disabled = false;
          addBtn.textContent = "Add to package";
          if (!item) return;
          state.items.push(item);
          renderItemList();
          closeForm();
          revealCart();
        }).catch(function (err) {
          addBtn.disabled = false;
          addBtn.textContent = "Add to package";
          alert("Couldn't add item: " + err.message);
        });
      }
    });
    form.appendChild(el("div", { class: "row-buttons" }, [
      addBtn,
      el("button", { type: "button", class: "secondary", text: "Cancel", onclick: closeForm })
    ]));
    host.appendChild(form);
    backdrop.classList.add("visible");
    document.body.classList.add("modal-open");
  }

  /* ---- drawing pad ---- */
  function createDrawPad() {
    var W = 560, H = 420;
    var color = DRAW_COLORS[0];
    var size = 4;
    var drawing = false;
    var hasMarks = false;
    var lastX = 0, lastY = 0;

    var canvas = el("canvas", { class: "draw-canvas", width: String(W), height: String(H) });
    var ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff8f4";
    ctx.fillRect(0, 0, W, H);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    function pos(e) {
      var rect = canvas.getBoundingClientRect();
      var src = e.touches && e.touches[0] ? e.touches[0] : e;
      return {
        x: (src.clientX - rect.left) * (W / rect.width),
        y: (src.clientY - rect.top) * (H / rect.height)
      };
    }
    function start(e) {
      e.preventDefault();
      drawing = true;
      var p = pos(e);
      lastX = p.x;
      lastY = p.y;
      ctx.beginPath();
      ctx.arc(p.x, p.y, size / 2, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      hasMarks = true;
    }
    function move(e) {
      if (!drawing) return;
      e.preventDefault();
      var p = pos(e);
      ctx.beginPath();
      ctx.moveTo(lastX, lastY);
      ctx.lineTo(p.x, p.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = size;
      ctx.stroke();
      lastX = p.x;
      lastY = p.y;
      hasMarks = true;
    }
    function end(e) {
      if (e) e.preventDefault();
      drawing = false;
    }
    canvas.addEventListener("mousedown", start);
    canvas.addEventListener("mousemove", move);
    canvas.addEventListener("mouseup", end);
    canvas.addEventListener("mouseleave", end);
    canvas.addEventListener("touchstart", start, { passive: false });
    canvas.addEventListener("touchmove", move, { passive: false });
    canvas.addEventListener("touchend", end);
    canvas.addEventListener("touchcancel", end);

    var colors = el("div", { class: "draw-colors" });
    DRAW_COLORS.forEach(function (c, idx) {
      var swatch = el("button", {
        type: "button",
        class: "draw-swatch" + (idx === 0 ? " active" : "") + (c === "#ffffff" ? " light" : ""),
        style: "background:" + c,
        title: c,
        onclick: function () {
          color = c;
          Array.prototype.forEach.call(colors.children, function (n) { n.classList.remove("active"); });
          swatch.classList.add("active");
        }
      });
      colors.appendChild(swatch);
    });

    var sizes = el("div", { class: "draw-sizes" });
    [
      { label: "thin", value: 2 },
      { label: "med", value: 4 },
      { label: "thick", value: 10 }
    ].forEach(function (opt, idx) {
      var btn = el("button", {
        type: "button",
        class: "small secondary draw-size" + (idx === 1 ? " active" : ""),
        text: opt.label,
        onclick: function () {
          size = opt.value;
          Array.prototype.forEach.call(sizes.children, function (n) { n.classList.remove("active"); });
          btn.classList.add("active");
        }
      });
      sizes.appendChild(btn);
    });

    var clearBtn = el("button", {
      type: "button",
      class: "small secondary",
      text: "clear",
      onclick: function () {
        ctx.fillStyle = "#fff8f4";
        ctx.fillRect(0, 0, W, H);
        hasMarks = false;
      }
    });

    var root = el("div", { class: "draw-pad" }, [
      canvas,
      el("div", { class: "draw-tools" }, [colors, sizes, clearBtn])
    ]);

    return {
      root: root,
      canvas: canvas,
      hasInk: function () { return hasMarks; }
    };
  }

  /* ---- item list ---- */
  function itemSummary(item) {
    if (item.type === "note") return item.text;
    if (item.type === "photo") return item.caption || "photo";
    if (item.type === "song") return item.title || item.url;
    if (item.type === "video") return item.caption || item.url;
    if (item.type === "gift") return item.url;
    if (item.type === "voice") return "voice memo";
    if (item.type === "drawing") return item.caption || "hand drawing";
    if (item.type === "map") return item.title || item.url;
    if (item.type === "coupon") return item.title || "coupon";
    if (item.type === "news") return item.title || item.url;
    return "";
  }
  function itemThumb(item) {
    if ((item.type === "photo" || item.type === "drawing") && (item.fileUrl || item.file_url)) {
      return item.fileUrl || item.file_url;
    }
    return THUMBS[item.type];
  }

  function renderItemList() {
    var list = $("itemList");
    list.innerHTML = "";
    state.items.forEach(function (item, idx) {
      var row = el("div", { class: "item-row" }, [
        el("img", { src: itemThumb(item), alt: item.type }),
        el("div", { class: "meta" }, [
          el("div", { class: "t", text: LABELS[item.type] }),
          el("div", { class: "s", text: itemSummary(item) })
        ]),
        el("div", { class: "actions" }, [
          el("button", {
            class: "small danger",
            type: "button",
            text: "remove",
            onclick: function () {
              state.items.splice(idx, 1);
              renderItemList();
            }
          })
        ])
      ]);
      list.appendChild(row);
    });
    saveDraftToCache({ quiet: true });
  }

  /* The item picker is tall, so the IN CART list sits below the fold.
     After a goodie is tucked in, bring the whole cart into view. */
  function revealCart() {
    var list = $("itemList");
    if (!list || !state.items.length) return;
    var run = function () {
      var rows = list.querySelectorAll(".item-row");
      if (!rows.length) return;
      var head = list.previousElementSibling;
      var topEl = head && head.classList.contains("receipt-rule") && head.previousElementSibling
        ? head.previousElementSibling : list;
      var top = topEl.getBoundingClientRect().top;
      var bottom = rows[rows.length - 1].getBoundingClientRect().bottom;
      var foot = list.parentElement.querySelector(".receipt-foot");
      if (foot) bottom = Math.max(bottom, foot.getBoundingClientRect().bottom);
      var pad = 16;
      if (top >= pad && bottom <= window.innerHeight - pad) return;
      var target;
      if (bottom - top + pad * 2 <= window.innerHeight) {
        target = window.scrollY + bottom - window.innerHeight + pad;
        if (window.scrollY + top - target < pad) target = window.scrollY + top - pad;
      } else {
        target = window.scrollY + top - pad;
      }
      window.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    };
    requestAnimationFrame(function () { requestAnimationFrame(run); });
  }

  /* ---- draft persistence (localStorage) ---- */
  function slimItemsForDraft(items) {
    return (items || []).map(function (item) {
      var copy = { type: item.type };
      if (item.text) copy.text = item.text;
      if (item.caption) copy.caption = item.caption;
      if (item.note) copy.note = item.note;
      if (item.title) copy.title = item.title;
      if (item.url) copy.url = item.url;
      if (item.fileUrl) copy.fileUrl = item.fileUrl;
      return copy;
    });
  }

  function saveDraftToCache(opts) {
    opts = opts || {};
    try {
      var draft = {
        title: $("pkgTitle").value || "",
        from: $("pkgFrom").value || "",
        items: slimItemsForDraft(state.items)
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      return true;
    } catch (e) {
      if (!opts.quiet) {
        showError("Couldn't save your draft in this browser — don't refresh until you send. Your items are still here for now.");
      }
      return false;
    }
  }

  function restoreDraftFromCache() {
    var raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return false;
    var draft;
    try { draft = JSON.parse(raw); } catch (e) { return false; }
    state.title = draft.title || "";
    state.from = draft.from || "";
    state.items = Array.isArray(draft.items) ? draft.items : [];
    $("pkgTitle").value = state.title;
    $("pkgFrom").value = state.from;
    return true;
  }

  function wireDraftAutosave() {
    ["pkgTitle", "pkgFrom"].forEach(function (id) {
      var input = $(id);
      input.addEventListener("input", function () { saveDraftToCache({ quiet: true }); });
    });
  }

  /* ---- create package ---- */
  function collectState() {
    state.title = $("pkgTitle").value.trim() || "cutie";
    state.message = "";
    state.from = $("pkgFrom").value.trim() || "bestie";
    return state;
  }

  function parseApiJson(r) {
    return r.text().then(function (text) {
      var data = null;
      if (text) {
        try { data = JSON.parse(text); } catch (e) {
          throw new Error((text || "").trim().slice(0, 180) || "Server error (" + r.status + ")");
        }
      }
      if (!r.ok) throw new Error((data && data.error) || "Request failed (" + r.status + ")");
      return data || {};
    });
  }

  function setGenerateBusy(busy, label) {
    var btn = $("generateBtn");
    btn.disabled = !!busy;
    btn.textContent = label || (busy ? "Working…" : "Generate Link");
  }

  function openShareSuccessPopup(url) {
    var backdrop = $("shareSuccessBackdrop");
    $("shareSuccessLink").value = url;
    $("shareSuccessCopied").hidden = true;
    backdrop.hidden = false;
    backdrop.classList.add("visible");
    document.body.classList.add("modal-open");
    try {
      $("shareSuccessLink").focus();
      $("shareSuccessLink").select();
    } catch (e) {}
  }

  function closeShareSuccessPopup() {
    var backdrop = $("shareSuccessBackdrop");
    backdrop.classList.remove("visible");
    backdrop.hidden = true;
    document.body.classList.remove("modal-open");
  }

  function copyText(input, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(input.value).then(done).catch(function () {
        input.select();
        document.execCommand("copy");
        done();
      });
    } else {
      input.select();
      document.execCommand("copy");
      done();
    }
  }

  /* ---- self-contained share links ----
     The whole package is deflate-compressed and base64url-encoded into the
     URL fragment: /p/share#d=z<payload>. Fragments never reach the server,
     so links keep working on static / serverless hosts with no database. */
  function bytesToB64url(bytes) {
    var bin = "";
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64urlToBytes(str) {
    var b64 = str.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function pipeBytes(bytes, stream) {
    return new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()
      .then(function (buf) { return new Uint8Array(buf); });
  }
  function slimPackage(pkg) {
    var out = { t: pkg.title || "", f: pkg.from || "", i: [] };
    if (pkg.message) out.m = pkg.message;
    if (pkg.anonymous) out.a = 1;
    out.i = slimItemsForDraft(pkg.items).map(function (it) {
      if (it.fileUrl) it.u = it.fileUrl, delete it.fileUrl;
      return it;
    });
    return out;
  }
  function expandPackage(slim) {
    return {
      id: null,
      title: slim.t || "",
      from: slim.f || "",
      message: slim.m || "",
      anonymous: !!slim.a,
      items: (slim.i || []).map(function (it) {
        if (it.u) { it.fileUrl = it.u; delete it.u; }
        return it;
      })
    };
  }
  function encodePackage(pkg) {
    var bytes = new TextEncoder().encode(JSON.stringify(slimPackage(pkg)));
    if (typeof CompressionStream === "function") {
      return pipeBytes(bytes, new CompressionStream("deflate-raw")).then(function (c) {
        return "z" + bytesToB64url(c);
      }).catch(function () { return "j" + bytesToB64url(bytes); });
    }
    return Promise.resolve("j" + bytesToB64url(bytes));
  }
  function decodePackage(payload) {
    var kind = payload.charAt(0);
    var bytes;
    try { bytes = b64urlToBytes(payload.slice(1)); } catch (e) { return Promise.reject(e); }
    var p;
    if (kind === "z") {
      if (typeof DecompressionStream !== "function") return Promise.reject(new Error("unsupported"));
      p = pipeBytes(bytes, new DecompressionStream("deflate-raw"));
    } else if (kind === "j") {
      p = Promise.resolve(bytes);
    } else {
      return Promise.reject(new Error("bad payload"));
    }
    return p.then(function (raw) {
      return expandPackage(JSON.parse(new TextDecoder().decode(raw)));
    });
  }
  function hashPayload() {
    var m = (location.hash || "").match(/^#d=([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }
  /** Turn legacy /uploads/... media into data: URLs so the link is portable. */
  function inlineUploads(items) {
    return Promise.all((items || []).map(function (item) {
      var src = item.fileUrl || item.file_url;
      if (typeof src !== "string" || src.indexOf("/uploads/") !== 0) return Promise.resolve(item);
      return fetch(src).then(function (r) {
        if (!r.ok) throw new Error("missing upload");
        return r.blob();
      }).then(function (blob) {
        return uploadBlob(blob);
      }).then(function (dataUrl) {
        var copy = Object.assign({}, item);
        copy.fileUrl = dataUrl;
        delete copy.file_url;
        return copy;
      }).catch(function () { return item; });
    }));
  }

  function createPackage() {
    showError("");
    var pkg = collectState();
    if (pkg.items.length === 0) {
      showError("Add at least one item before generating a link.");
      return;
    }
    saveDraftToCache();
    setGenerateBusy(true, "Packing it up…");
    var snapshot = { title: pkg.title, from: pkg.from, message: pkg.message, anonymous: pkg.anonymous, items: pkg.items.slice() };
    inlineUploads(snapshot.items)
      .then(function (items) {
        snapshot.items = items;
        return encodePackage(snapshot);
      })
      .then(function (payload) {
        var url = location.origin + "/p/share#d=" + payload;
        $("linkOutput").value = url;
        $("linkResult").style.display = "flex";
        setGenerateBusy(false);
        openShareSuccessPopup(url);
      })
      .catch(function (err) {
        setGenerateBusy(false);
        showError((err && err.message) || "Could not create package");
      });
  }

  /* ---- preview ---- */
  function enterPreview() {
    showError("");
    var pkg = collectState();
    if (pkg.items.length === 0) {
      showError("Add at least one item before previewing.");
      return;
    }
    document.documentElement.classList.add("is-recipient", "is-preview");
    document.documentElement.classList.remove("is-package-open");
    $("builderView").style.display = "none";
    $("recipientView").style.display = "flex";
    $("notfoundMsg").style.display = "none";
    $("boxScreen").classList.remove("hidden");
    $("openScreen").classList.remove("visible");
    renderRecipient({ id: null, title: pkg.title, from: pkg.from, message: pkg.message, items: pkg.items.slice() }, { preview: true });
    window.scrollTo(0, 0);
  }

  function exitPreview() {
    document.documentElement.classList.remove("is-recipient", "is-preview", "is-package-open");
    $("recipientView").style.display = "none";
    $("builderView").style.display = "";
    $("boxScreen").classList.remove("hidden");
    $("openScreen").classList.remove("visible");
    $("stage").style.display = "none";
    $("recipientFooter").hidden = true;
    window.scrollTo(0, 0);
  }

  /* ============================================================
     RECIPIENT
     ============================================================ */

  function layoutScatteredFloaties() {
    var host = $("floatyHost");
    if (!host) return;
    var nodes = host.querySelectorAll(".floaty");
    var n = nodes.length;
    if (!n) return;

    var W = Math.max(280, host.clientWidth || 400);
    var desktop = W >= 900;
    var tablet = W >= 600 && W < 900;

    var iw = desktop ? 120 : tablet ? 108 : Math.min(96, Math.floor(W * 0.28));
    if (n >= 8) iw = Math.min(iw, 92);
    if (n >= 10) iw = Math.min(iw, 84);

    var labelH = 34;
    var rotPad = 12;
    var minGap = (desktop ? 48 : tablet ? 40 : 32) + rotPad;
    var idealGap = desktop ? 72 : tablet ? 56 : 44;
    var edgePadX = desktop ? 20 : tablet ? 16 : 12;
    var edgePadY = 8;

    var sizes = [];
    for (var s = 0; s < n; s++) {
      var extra = nodes[s].classList.contains("floaty--polaroid") ? 26 : 0;
      sizes.push({ w: iw, h: iw + extra + labelH });
      nodes[s].style.width = iw + "px";
      var img = nodes[s].querySelector("img");
      if (!img) continue;
      if (nodes[s].classList.contains("floaty--polaroid")) {
        img.style.width = "";
        img.style.height = "";
      } else {
        img.style.width = iw + "px";
        img.style.height = iw + "px";
      }
    }

    var avgH = sizes.reduce(function (sum, sz) { return sum + sz.h; }, 0) / n;
    var colsGuess = Math.max(1, Math.floor((W - edgePadX * 2 + minGap) / (iw + minGap)));
    var rowsGuess = Math.ceil(n / colsGuess);
    var H = Math.ceil(edgePadY * 2 + rowsGuess * (avgH + idealGap) * 1.05);

    // deterministic pseudo-random so layouts are stable across re-renders
    var seed = n * 7919 + 101 + Math.floor(W / 23) + Math.floor(iw * 7);
    function rnd() {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    }
    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    function rectGap(a, b) {
      var aw = a.w || iw, ah = a.h || avgH;
      var bw = b.w || iw, bh = b.h || avgH;
      var overlapX = Math.min(a.x + aw, b.x + bw) - Math.max(a.x, b.x);
      var overlapY = Math.min(a.y + ah, b.y + bh) - Math.max(a.y, b.y);
      if (overlapX > 0 && overlapY > 0) return -Math.min(overlapX, overlapY);
      if (overlapX > 0) return Math.max(a.y, b.y) - Math.min(a.y + ah, b.y + bh);
      if (overlapY > 0) return Math.max(a.x, b.x) - Math.min(a.x + aw, b.x + bw);
      var dx = Math.max(a.x, b.x) - Math.min(a.x + aw, b.x + bw);
      var dy = Math.max(a.y, b.y) - Math.min(a.y + ah, b.y + bh);
      return Math.sqrt(dx * dx + dy * dy);
    }

    function collides(cand, placed) {
      for (var j = 0; j < placed.length; j++) {
        if (rectGap(cand, placed[j]) < minGap) return true;
      }
      return false;
    }

    var placed = [];
    var rotations = [];
    var golden = Math.PI * (3 - Math.sqrt(5));

    for (var i = 0; i < n; i++) {
      var sw = sizes[i].w, sh = sizes[i].h;
      var best = null;
      var bestScore = -Infinity;

      function consider(x, y, placedArr, bestRef) {
        x = clamp(x, edgePadX, Math.max(edgePadX, W - sw - edgePadX));
        y = Math.max(edgePadY, y);
        if (x + sw > W - edgePadX) return;
        var cand = { x: x, y: y, w: sw, h: sh };
        if (collides(cand, placedArr)) return;
        var nearest = Infinity;
        for (var j = 0; j < placedArr.length; j++) {
          nearest = Math.min(nearest, rectGap(cand, placedArr[j]));
        }
        var gapScore = placedArr.length ? -Math.abs(nearest - idealGap) : 0;
        var sc = -y * 1.8 + gapScore * 1.2 - Math.abs(x + sw / 2 - W / 2) * 0.08 + (rnd() - 0.5) * 10;
        if (sc > bestRef.score) {
          bestRef.score = sc;
          bestRef.rect = cand;
        }
      }

      var baseAngle = i * golden + (rnd() - 0.5) * 1.2;
      var attempts = 0;
      while (!best && attempts < 24) {
        attempts++;
        var ref = { score: -Infinity, rect: null };
        for (var attempt = 0; attempt < 80; attempt++) {
          var ang = baseAngle + (rnd() - 0.5) * 2;
          var band = 0.15 + 0.55 * Math.min(1, (i + 1) / Math.max(n, 1));
          var yy = edgePadY + rnd() * Math.max(1, (H - sh - edgePadY * 2) * band);
          var xx = edgePadX + rnd() * Math.max(1, W - sw - edgePadX * 2);
          if (attempt % 3 === 0) {
            var rr = Math.sqrt((i + 0.4) / Math.max(n, 1));
            xx = W / 2 - sw / 2 + Math.cos(ang) * rr * (W * 0.35) + (rnd() - 0.5) * 40;
            yy = edgePadY + Math.abs(Math.sin(ang)) * rr * (H * 0.45) + rnd() * 30;
          }
          consider(xx, yy, placed, ref);
        }
        if (ref.rect) { best = ref.rect; break; }
        // deterministic top-to-bottom scan guarantees a free slot
        var step = Math.max(8, Math.floor(minGap * 0.35));
        for (var sy = edgePadY; sy <= H - sh && !best; sy += step) {
          for (var sx = edgePadX; sx <= W - sw - edgePadX && !best; sx += step) {
            consider(sx, sy, placed, ref);
          }
        }
        if (ref.rect) best = ref.rect;
        if (!best) H += Math.ceil(sh + minGap * 0.75);
      }

      if (!best) {
        best = {
          x: edgePadX + (i % Math.max(1, colsGuess)) * (iw + minGap),
          y: H,
          w: sw,
          h: sh
        };
        best.x = clamp(best.x, edgePadX, W - sw - edgePadX);
        H = best.y + sh + edgePadY;
      }

      rotations.push(rnd() * 8 - 4);
      placed.push(best);
      H = Math.max(H, best.y + best.h + edgePadY);
    }

    // lift the whole group to the top so there's no big empty band
    var minY = Infinity;
    for (var p = 0; p < placed.length; p++) minY = Math.min(minY, placed[p].y);
    if (minY > edgePadY) {
      var lift = minY - edgePadY;
      for (var p2 = 0; p2 < placed.length; p2++) placed[p2].y -= lift;
    }

    // resolve remaining overlaps by pushing downward
    for (var pass = 0; pass < 10; pass++) {
      var moved = false;
      for (var a = 0; a < placed.length; a++) {
        for (var b = a + 1; b < placed.length; b++) {
          var g = rectGap(placed[a], placed[b]);
          if (g >= minGap) continue;
          moved = true;
          var need = minGap - g;
          if (placed[a].y <= placed[b].y) placed[b].y += need * 0.55 + 1;
          else placed[a].y += need * 0.55 + 1;
          var dir = placed[a].x <= placed[b].x ? 1 : -1;
          placed[a].x = clamp(placed[a].x - dir * 2, edgePadX, W - placed[a].w - edgePadX);
          placed[b].x = clamp(placed[b].x + dir * 2, edgePadX, W - placed[b].w - edgePadX);
        }
        placed[a].x = clamp(placed[a].x, edgePadX, W - placed[a].w - edgePadX);
        placed[a].y = Math.max(edgePadY, placed[a].y);
      }
      if (!moved) break;
    }

    minY = Infinity;
    for (var p3 = 0; p3 < placed.length; p3++) minY = Math.min(minY, placed[p3].y);
    if (minY > edgePadY) {
      var lift2 = minY - edgePadY;
      for (var p4 = 0; p4 < placed.length; p4++) placed[p4].y -= lift2;
    }

    // final guarantee: stack stragglers below any remaining collision
    for (var a2 = 0; a2 < placed.length; a2++) {
      for (var b2 = 0; b2 < a2; b2++) {
        var guard = 0;
        while (rectGap(placed[a2], placed[b2]) < minGap && guard < 40) {
          placed[a2].y = placed[b2].y + placed[b2].h + minGap;
          placed[a2].x = clamp(edgePadX + rnd() * Math.max(1, W - placed[a2].w - edgePadX * 2), edgePadX, W - placed[a2].w - edgePadX);
          guard++;
        }
      }
    }

    var maxBottom = 0;
    for (var k = 0; k < placed.length; k++) {
      nodes[k].style.left = Math.round(placed[k].x) + "px";
      nodes[k].style.top = Math.round(placed[k].y) + "px";
      nodes[k].style.setProperty("--float-rot", rotations[k].toFixed(2) + "deg");
      nodes[k].style.zIndex = String(2 + (k % 5));
      maxBottom = Math.max(maxBottom, placed[k].y + placed[k].h);
    }
    host.style.minHeight = Math.ceil(maxBottom + edgePadY + 12) + "px";
  }

  function renderRecipient(pkg, opts) {
    opts = opts || {};
    var isPreview = !!opts.preview;
    $("stage").style.display = "block";
    $("recipientFooter").hidden = false;

    var toName = String(pkg.title || "").trim() || "cutie";
    var fromName = String(pkg.from || "").trim() || "bestie";

    $("rTitle").textContent = "you've got mail";
    var oTitle = $("oTitle");
    oTitle.className = "pkg-title pkg-title--stamp";
    oTitle.innerHTML = "";
    oTitle.appendChild(el("img", { src: "/assets/stamp-goodies.svg", alt: "your little box of goodies" }));
    $("oMsg").textContent = pkg.message || "";
    $("rFrom").textContent = "";
    $("boxImg").src = BOX_PHOTO;
    $("boxLabelTo").textContent = toName;
    $("boxLabelFrom").textContent = fromName;

    var host = $("floatyHost");
    host.innerHTML = "";
    host.style.minHeight = "";
    (pkg.items || []).forEach(function (item, idx) {
      var anim = "fl" + (idx % 6);
      var isPhoto = item.type === "photo";
      var wrap = el("div", {
        class: "floaty" + (isPhoto ? " floaty--polaroid" : ""),
        style: "animation:" + anim + " " + (3.4 + (idx % 4) * 0.3) + "s ease-in-out infinite;"
      });
      var thumb = el("img", { src: itemThumb(item), alt: item.type });
      var btn = el("button", { type: "button", onclick: function () { openModal(item); } }, [
        isPhoto ? el("div", { class: "polaroid" }, [thumb]) : thumb,
        el("div", { class: "fl-label", text: LABELS[item.type] })
      ]);
      wrap.appendChild(btn);
      host.appendChild(wrap);
    });

    var opening = false;
    $("openBtn").onclick = function () {
      if (opening) return;
      opening = true;
      var scene = document.querySelector(".box-scene");
      var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      function goOpen() {
        document.documentElement.classList.add("is-package-open");
        $("boxScreen").classList.add("hidden");
        $("openScreen").classList.add("visible");
        if (!isPreview && pkg.id) {
          fetch("/api/packages/" + pkg.id + "/opened", { method: "POST" }).catch(function () {});
        }
        window.requestAnimationFrame(function () {
          layoutScatteredFloaties();
          window.requestAnimationFrame(layoutScatteredFloaties);
        });
      }

      if (!scene || reduceMotion) { goOpen(); return; }

      scene.classList.remove("is-shaking");
      void scene.offsetWidth;
      scene.classList.add("is-shaking");
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        scene.classList.remove("is-shaking");
        goOpen();
      }
      scene.addEventListener("animationend", function (e) {
        if (e.animationName === "box-shake") finish();
      }, { once: true });
      setTimeout(finish, 850);
    };
  }

  function openModal(item) {
    var body = $("modalBody");
    body.innerHTML = "";
    if (item.type === "note") {
      body.appendChild(el("div", { class: "note-text", text: "\u201c" + item.text + "\u201d" }));
    } else if (item.type === "photo" || item.type === "drawing") {
      body.appendChild(el("img", { class: "full", src: item.fileUrl || item.file_url, alt: item.type === "drawing" ? "drawing" : "photo" }));
      if (item.caption) body.appendChild(el("div", { class: "note-text", text: item.caption }));
    } else if (item.type === "song") {
      var sp = spotifyEmbed(item.url);
      if (sp) {
        body.appendChild(el("iframe", { src: sp, height: "152", allow: "encrypted-media" }));
      } else {
        body.appendChild(el("div", { class: "note-text", text: item.title || "a song for you" }));
        body.appendChild(linkOutButton(item.url));
      }
    } else if (item.type === "video") {
      var yt = youtubeId(item.url), vm = vimeoId(item.url);
      if (yt) {
        body.appendChild(el("iframe", { src: "https://www.youtube.com/embed/" + yt, height: "240", allowfullscreen: "true" }));
      } else if (vm) {
        body.appendChild(el("iframe", { src: "https://player.vimeo.com/video/" + vm, height: "240", allowfullscreen: "true" }));
      } else {
        body.appendChild(el("div", { class: "note-text", text: item.caption || "a video for you" }));
        body.appendChild(linkOutButton(item.url));
      }
      if ((yt || vm) && item.caption) body.appendChild(el("div", { class: "note-text", text: item.caption, style: "margin-top:10px;" }));
    } else if (item.type === "gift") {
      if (item.note) body.appendChild(el("div", { class: "note-text", text: item.note }));
      body.appendChild(linkOutButton(item.url, "Open gift"));
    } else if (item.type === "map") {
      body.appendChild(el("div", { class: "note-text", text: item.title || "a place for you" }));
      if (item.note) body.appendChild(el("div", { class: "pkg-msg", text: item.note, style: "text-align:center; margin: 8px 0 14px;" }));
      body.appendChild(linkOutButton(item.url, "Open in maps"));
    } else if (item.type === "coupon") {
      body.appendChild(el("img", { class: "full coupon-ticket", src: THUMBS.coupon, alt: "coupon" }));
      body.appendChild(el("div", { class: "note-text", text: "good for: " + (item.title || "something special") }));
      if (item.note) body.appendChild(el("div", { class: "pkg-msg", text: item.note, style: "text-align:center; margin-top: 10px;" }));
    } else if (item.type === "news") {
      body.appendChild(el("div", { class: "note-text", text: item.title || "an article for you" }));
      if (item.note) body.appendChild(el("div", { class: "pkg-msg", text: item.note, style: "text-align:center; margin: 8px 0 14px;" }));
      body.appendChild(linkOutButton(item.url, "Read article"));
    } else if (item.type === "voice") {
      body.appendChild(createVoicePlayer(item.fileUrl || item.file_url).root);
    }
    $("modalBackdrop").classList.add("visible");
  }

  function linkOutButton(url, label) {
    var a = el("a", { href: url, target: "_blank", rel: "noopener", class: "link-out" });
    a.appendChild(el("button", { type: "button", text: label || "Open link" }));
    return a;
  }

  /* ---- modal wiring ---- */
  $("modalClose").addEventListener("click", function () {
    $("modalBackdrop").classList.remove("visible");
  });
  $("modalBackdrop").addEventListener("click", function (e) {
    if (e.target === $("modalBackdrop")) $("modalBackdrop").classList.remove("visible");
  });

  function closeItemFormModal() {
    var host = $("itemFormHost");
    var form = host && host.querySelector(".item-form");
    if (form && form._teardown) {
      try { form._teardown(); } catch (e) {}
    }
    if (host) host.innerHTML = "";
    $("itemFormBackdrop").classList.remove("visible");
    document.body.classList.remove("modal-open");
  }
  $("itemFormClose").addEventListener("click", closeItemFormModal);
  $("itemFormBackdrop").addEventListener("click", function (e) {
    if (e.target === $("itemFormBackdrop")) closeItemFormModal();
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if ($("itemFormBackdrop").classList.contains("visible")) {
      closeItemFormModal();
    } else if ($("modalBackdrop").classList.contains("visible")) {
      $("modalBackdrop").classList.remove("visible");
    } else if ($("shareSuccessBackdrop").classList.contains("visible")) {
      closeShareSuccessPopup();
    }
  });

  /* ---- button wiring ---- */
  $("generateBtn").addEventListener("click", createPackage);
  $("previewBtn").addEventListener("click", enterPreview);
  $("editPkgBtn").addEventListener("click", exitPreview);
  $("copyBtn").addEventListener("click", function () {
    copyText($("linkOutput"), function () {
      var msg = $("copiedMsg");
      msg.style.display = "inline";
      setTimeout(function () { msg.style.display = "none"; }, 1500);
    });
  });
  $("shareSuccessClose").addEventListener("click", closeShareSuccessPopup);
  $("shareSuccessDone").addEventListener("click", closeShareSuccessPopup);
  $("shareSuccessCopy").addEventListener("click", function () {
    copyText($("shareSuccessLink"), function () {
      $("shareSuccessCopied").hidden = false;
      setTimeout(function () { $("shareSuccessCopied").hidden = true; }, 2000);
    });
  });
  $("shareSuccessBackdrop").addEventListener("click", function (e) {
    if (e.target === $("shareSuccessBackdrop")) closeShareSuccessPopup();
  });

  var scatterResizeTimer = 0;
  window.addEventListener("resize", function () {
    if (!document.documentElement.classList.contains("is-package-open")) return;
    clearTimeout(scatterResizeTimer);
    scatterResizeTimer = setTimeout(layoutScatteredFloaties, 120);
  });

  /* ---- boot ---- */
  function boot() {
    var match = location.pathname.match(/^\/p\/([A-Za-z0-9_-]+)/);
    if (match) {
      document.documentElement.classList.add("is-recipient");
      $("builderView").style.display = "none";
      $("recipientView").style.display = "flex";
      $("recipientFooter").hidden = true;
      var embedded = hashPayload();
      if (embedded) {
        decodePackage(embedded)
          .then(function (pkg) { renderRecipient(pkg); })
          .catch(function () {
            $("notfoundMsg").style.display = "block";
            $("recipientFooter").hidden = true;
          });
        return;
      }
      fetch("/api/packages/" + match[1])
        .then(function (r) {
          if (!r.ok) throw new Error("not found");
          return r.json();
        })
        .then(function (pkg) { renderRecipient(pkg); })
        .catch(function () {
          $("notfoundMsg").style.display = "block";
          $("recipientFooter").hidden = true;
        });
      return;
    }

    restoreDraftFromCache();
    wireDraftAutosave();
    renderTypeGrid();
    renderItemList();
  }
  boot();
})();
