/*
 * A tiny three node Raft cluster for "Addressing Head-of-Line Blocking in Raft".
 *
 * Usage:  <div class="raft-timeline" data-approach="naive"></div>
 * Approaches: naive | entry-piggyback | preload | stage-then-commit
 *
 * Every node has a Raft log and a state machine. You can watch the leader send log
 * entries, the followers append them, and every replica apply them one at a time.
 * It's a simplified model with made-up timings meant to build intuition, not to
 * benchmark anything. The CSS is injected from here so no theme files are touched.
 */
(function () {
  "use strict";

  var D = 2; // how long the download takes, in seconds
  var WRITE = 0.5; // inserting the downloaded keys into the hash map
  var EXEC = 0.3; // applying a Set
  var STAGE = 0.2; // applying a StageDownload entry
  var CLIENT = 0.3; // client to leader
  var SPEED = 0.5; // simulated seconds per real second, so it is easy to follow
  var DATA = [["a", 100], ["b", 2], ["c", 3]]; // what lives behind the URL
  var KEYS = ["a", "b", "c"];
  var MSG = 0.4; // leader to follower (and the ack back)
  var BASE = CLIENT + 2 * MSG + EXEC; // Set latency when nothing else is going on
  var NODES = ["L", "A", "B"];
  var NAMES = { L: "Leader", A: "Follower A", B: "Follower B" };

  var CSS = [
    ".rtc{border:1px solid #d8d8d8;border-radius:6px;padding:12px;margin:1.5em 0;font-size:14px;line-height:1.35;background:#fff;box-sizing:border-box;max-width:100%}",
    ".rtc *{box-sizing:border-box}",
    ".rtc-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px}",
    ".rtc button{font:inherit;border:1px solid #2a7ae2;background:#2a7ae2;color:#fff;border-radius:4px;padding:4px 10px;cursor:pointer}",
    ".rtc button.rtc-sec{background:#fff;color:#2a7ae2}",
    ".rtc button:hover{opacity:.85}",
    ".rtc-scrub{flex:1 1 140px;min-width:0;margin:0}",
    ".rtc-time{font-size:12px;color:#555;min-width:3.5em}",
        ".rtc-caption{min-height:3.6em;padding:8px 10px;margin-bottom:10px;background:#f6f8fb;border-left:3px solid #2a7ae2;border-radius:3px}",
    ".rtc-stage{position:relative}",
    ".rtc-client{width:max-content;max-width:100%;margin:0 auto 44px;padding:3px 10px;border:1px solid #bbb;border-radius:4px;background:#fffbe6;font-size:12px;text-align:center}",
    ".rtc-leaderwrap{width:calc(50% - 24px);margin:0 auto}",
    ".rtc-followers{display:grid;grid-template-columns:1fr 1fr;gap:44px 48px;margin-top:44px}",
    "@media (max-width:560px){.rtc-leaderwrap{width:100%}.rtc-followers{grid-template-columns:1fr}}",
    ".rtc-node{border:2px solid #999;border-radius:6px;padding:6px 8px;background:#fff}",
    ".rtc-leader{border-color:#2a7ae2}",
    ".rtc-title{font-weight:bold;font-size:13px;margin-bottom:4px}",
    ".rtc-sec-label{font-size:11px;color:#666;margin:6px 0 2px}",
    ".rtc-log{display:flex;flex-wrap:wrap;gap:4px;min-height:24px;padding:2px;background:#f4f4f4;border-radius:3px}",
    ".rtc-e{padding:1px 6px;border:2px dashed #999;border-radius:3px;background:#fff;font-size:12px;white-space:nowrap}",
    ".rtc-e.rtc-committed{border:2px solid #2a7ae2}",
    ".rtc-e.rtc-applying{border:2px solid #e69138;background:#fde8cf}",
    ".rtc-e.rtc-applied{border:2px solid #38a138;background:#d9f0d9}",
    ".rtc-e.rtc-blocked{border:2px solid #c00;background:repeating-linear-gradient(45deg,#f4c7c7,#f4c7c7 4px,#fbe3e3 4px,#fbe3e3 8px)}",
    ".rtc-bar{position:relative;height:20px;border:1px solid #bbb;border-radius:3px;background:#f4f4f4;overflow:hidden}",
    ".rtc-bar i{position:absolute;left:0;top:0;bottom:0;width:0;background:#f6b26b}",
    ".rtc-bar.rtc-dl i{background:#9fc5e8}",
    ".rtc-bar.rtc-active i{background-image:repeating-linear-gradient(45deg,rgba(255,255,255,.45),rgba(255,255,255,.45) 6px,transparent 6px,transparent 12px);background-size:17px 17px;animation:rtc-move 0.8s linear infinite}",
    "@keyframes rtc-move{from{background-position:0 0}to{background-position:17px 0}}",
    ".rtc-bar span{position:absolute;left:5px;right:3px;top:0;bottom:0;display:flex;align-items:center;font-size:11px;white-space:nowrap;overflow:hidden}",
    ".rtc-buf{display:flex;gap:4px;min-height:24px;margin-top:3px;padding:2px;background:#f4f4f4;border-radius:3px;font-size:12px;align-items:center}",
    ".rtc-buf span{padding:1px 6px;background:#cfe2f3;border:1px solid #6fa8dc;border-radius:3px;white-space:nowrap}",
    ".rtc-buf em{color:#888;padding:0 4px}",
    ".rtc-map{width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed;margin:0}",
    ".rtc-map th,.rtc-map td{border:1px solid #999;padding:1px 6px;text-align:left;height:22px;background:#fff}",
    ".rtc-map th{background:#eee;font-weight:bold;font-size:11px}",
    ".rtc-map td.rtc-empty{color:#bbb}",
    ".rtc-map td.rtc-new{background:#b7e3b7}",
    ".rtc-chips{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:5}",
    ".rtc-chip{position:absolute;left:0;top:0;padding:1px 7px;border-radius:10px;border:1px solid #555;background:#e8dcf7;font-size:11px;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.3);display:none}",
    ".rtc-chip.rtc-ack{background:#eee;border-color:#999}",
    ".rtc-chip.rtc-client-msg{background:#ffe599}",
    ".rtc-chip.rtc-url{background:#cfe2f3}",
    ".rtc-chip.rtc-big{background:#f6b26b;font-weight:bold;padding:4px 12px}",
    ".rtc-result{margin-top:10px}",
    ".rtc-result b{font-size:16px}",
    ".rtc-good{color:#1a7f1a}",
    ".rtc-bad{color:#b00020}",
    ".rtc-legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:8px;font-size:12px;color:#555}",
    ".rtc-legend span::before{content:'';display:inline-block;width:12px;height:10px;margin-right:4px;border:2px var(--b) var(--s);vertical-align:-1px;background:var(--c)}"
  ].join("\n");

  function injectCss() {
    if (document.getElementById("rtc-css")) return;
    var s = document.createElement("style");
    s.id = "rtc-css";
    s.appendChild(document.createTextNode(CSS));
    document.head.appendChild(s);
  }

  /*
   * Build everything that happens, as plain data, for a given approach and a given
   * time that the client sends its Set. The picture at any moment t is then a pure
   * function of this data, which is what makes the scrubber and stepping work.
   */
  function build(key, setAt) {
    var entries = [];
    var msgs = [];
    var dls = []; // background downloads {node, t0, t1}
    var notes = []; // captions {t, text}
    var clientToLeader = [];

    function entry(label, ta, dur, writes, opts) {
      var e = { label: label, ta: ta, dur: dur, writes: writes, big: false, phased: false, isSet: false };
      for (var k in (opts || {})) e[k] = opts[k];
      entries.push(e);
      return e;
    }

    var req = entry; // alias for readability below
    var heavy;
    var naive = key === "naive";

    msgs.push({ from: "C", to: "L", t0: 0, t1: CLIENT, label: "DownloadAndSet(url)", kind: "client-msg" });

    if (key === "naive") {
      heavy = req("DownloadAndSet(url)", CLIENT, D + WRITE, DATA, { phased: true });
    } else if (key === "entry-piggyback") {
      dls.push({ node: "L", t0: CLIENT, t1: CLIENT + D });
      heavy = req("DownloadedData", CLIENT + D, WRITE, DATA, { big: true });
    } else if (key === "preload") {
      msgs.push({ from: "L", to: "A", t0: CLIENT, t1: CLIENT + MSG, label: "url", kind: "url" });
      msgs.push({ from: "L", to: "B", t0: CLIENT, t1: CLIENT + MSG, label: "url", kind: "url" });
      var ds = { L: CLIENT, A: CLIENT + MSG, B: CLIENT + MSG };
      NODES.forEach(function (n) { dls.push({ node: n, t0: ds[n], t1: ds[n] + D }); });
      var doneAt = CLIENT + MSG + D;
      msgs.push({ from: "A", to: "L", t0: doneAt, t1: doneAt + MSG, label: "downloaded", kind: "ack" });
      msgs.push({ from: "B", to: "L", t0: doneAt, t1: doneAt + MSG, label: "downloaded", kind: "ack" });
      heavy = req("ApplyDownload(url)", doneAt + MSG, WRITE, DATA);
    } else {
      var stage = req("StageDownload(url)", CLIENT, STAGE, []);
      var stageDone = CLIENT + 2 * MSG + STAGE; // appended, committed, then applied everywhere
      NODES.forEach(function (n) { dls.push({ node: n, t0: stageDone, t1: stageDone + D }); });
      msgs.push({ from: "A", to: "L", t0: stageDone + D, t1: stageDone + D + MSG, label: "downloaded", kind: "ack" });
      msgs.push({ from: "B", to: "L", t0: stageDone + D, t1: stageDone + D + MSG, label: "downloaded", kind: "ack" });
      heavy = req("ApplyDownload(url)", stageDone + D + MSG, WRITE, DATA);
      stage.stage = true;
    }

    var set = entry("Set(a, 1)", setAt + CLIENT, EXEC, [["a", 1]], { isSet: true });
    msgs.push({ from: "C", to: "L", t0: setAt, t1: setAt + CLIENT, label: "Set(a, 1)", kind: "client-msg" });

    entries.sort(function (x, y) { return x.ta - y.ta; });

    // Replicate and commit in log order, then apply in log order on every node.
    var prevArr = 0, prevCommit = 0;
    entries.forEach(function (e) {
      var depart = Math.max(e.ta, prevArr);
      var dur = e.big ? D : MSG;
      var arr = depart + dur;
      e.arr = { L: e.ta, A: arr, B: arr };
      e.commit = Math.max(prevCommit, arr + MSG);
      ["A", "B"].forEach(function (n) {
        msgs.push({ from: "L", to: n, t0: depart, t1: arr, label: e.big ? "all of the data" : e.label, kind: e.big ? "big" : "entry" });
        msgs.push({ from: n, to: "L", t0: arr, t1: arr + MSG, label: "ack", kind: "ack" });
      });
      prevArr = arr;
      prevCommit = e.commit;
    });
    var free = { L: 0, A: 0, B: 0 };
    entries.forEach(function (e) {
      e.ap = {};
      NODES.forEach(function (n) {
        var start = Math.max(e.commit, free[n]);
        e.ap[n] = { start: start, end: start + e.dur };
        free[n] = start + e.dur;
      });
    });

    if (naive) {
      NODES.forEach(function (n) { dls.push({ node: n, t0: heavy.ap[n].start, t1: heavy.ap[n].start + D }); });
    }
    var latency = set.ap.L.end - setAt;
    var heavyEnd = heavy.ap.L.end;
    var T = 0;
    entries.forEach(function (e) { NODES.forEach(function (n) { T = Math.max(T, e.ap[n].end); }); });
    T += 0.8;

    // Captions, one per interesting moment.
    var h = heavy;
    function at(t, text) { notes.push({ t: t, text: text }); }
    at(0, "A client asks the leader to run DownloadAndSet(url). The data behind the URL is a = 100, b = 2, and c = 3, and our hash maps are empty so far.");
    if (key === "naive") {
      at(h.ta, "The leader appends DownloadAndSet(url) to its log and sends it to the followers.");
      at(h.commit, "A majority has it, so it's committed. Every replica now applies it, and the apply step does the whole download.");
    } else if (key === "entry-piggyback") {
      at(CLIENT, "The leader downloads the data itself, outside of Raft. Nothing is blocking the apply step.");
      at(h.ta, "The download is done. The leader puts all of the data in one big log entry and starts sending it.");
      at(h.arr.A, "Followers finally have the entire entry. Now they can ack it.");
      at(h.commit, "The entry is committed. Every replica writes the data into its hash map.");
    } else if (key === "preload") {
      at(CLIENT, "The leader sends the URL to the followers, outside of the log. Everyone downloads in the background.");
      at(CLIENT + MSG + D, "Followers finish downloading and tell the leader.");
      at(h.ta, "The leader appends a small ApplyDownload(url) entry to its log.");
      at(h.commit, "It's committed. Every replica writes its already downloaded data into its hash map.");
    } else {
      var stage2 = entries[0];
      at(stage2.ta, "The leader appends a small StageDownload(url) entry to its log.");
      at(stage2.ap.L.end, "Every replica applied StageDownload(url), which just kicks off a background download.");
      at(CLIENT + 2 * MSG + STAGE + D, "Followers finish downloading and tell the leader.");
      at(h.ta, "The leader appends a small ApplyDownload(url) entry to its log.");
      at(h.commit, "It's committed. Every replica writes its already downloaded data into its hash map.");
    }
    at(setAt, "Meanwhile another client sends Set(a, 1) to the leader.");
    at(set.commit, "Set(a, 1) is committed.");
    var blockedFor = set.ap.L.start - set.commit;
    if (blockedFor > 0.05) {
      at(set.commit + 0.01, "But the apply step is busy, so Set(a, 1) has to wait its turn. That's head-of-line blocking.");
    }
    at(set.ap.L.start, "Set(a, 1) is applied.");
    at(set.ap.L.end + 0.001, "Set latency was " + latency.toFixed(1) + " s.");
    notes.sort(function (a, b) { return a.t - b.t; });
    // Keep captions readable when two moments are nearly the same.
    var kept = [];
    notes.forEach(function (n) {
      if (kept.length && n.t - kept[kept.length - 1].t < 0.05) kept[kept.length - 1].text = n.text;
      else kept.push(n);
    });

    return { entries: entries, msgs: msgs, dls: dls, notes: kept, set: set, heavy: heavy, latency: latency, heavyEnd: heavyEnd, T: T };
  }

  var DEFAULT_SET = { naive: 1.5, "entry-piggyback": 2, preload: 2, "stage-then-commit": 2 };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function init(root) {
    var key = root.getAttribute("data-approach");
    if (!DEFAULT_SET.hasOwnProperty(key)) return;
    var st = { setAt: DEFAULT_SET[key], t: 0, playing: false, raf: 0, last: 0, played: false, m: null };

    root.textContent = "";
    var box = el("div", "rtc");
    root.appendChild(box);

    // Controls
    var controls = el("div", "rtc-controls");
    var bReset = el("button", "rtc-sec", "Restart");
    var bPrev = el("button", "rtc-sec", "Back");
    var bPlay = el("button", "", "Play");
    var bNext = el("button", "rtc-sec", "Next");
    [bReset, bPrev, bPlay, bNext].forEach(function (b) { b.type = "button"; controls.appendChild(b); });
    var scrub = el("input", "rtc-scrub");
    scrub.type = "range"; scrub.min = "0"; scrub.step = "0.05"; scrub.value = "0";
    scrub.setAttribute("aria-label", "Time");
    controls.appendChild(scrub);
    var timeLabel = el("span", "rtc-time");
    controls.appendChild(timeLabel);

    // Speed control
    var speedLabel = el("span", "", "Speed:");
    controls.appendChild(speedLabel);
    var speedSlider = el("input", "rtc-scrub");
    speedSlider.type = "range";
    speedSlider.min = "0.1";
    speedSlider.max = "2";
    speedSlider.step = "0.1";
    speedSlider.value = SPEED;
    speedSlider.setAttribute("aria-label", "Animation Speed");
    controls.appendChild(speedSlider);

    box.appendChild(controls);

    var caption = el("div", "rtc-caption");
    caption.setAttribute("aria-live", "polite");
    box.appendChild(caption);

    // The cluster
    var stage = el("div", "rtc-stage");
    var client = el("div", "rtc-client", "Clients");
    stage.appendChild(client);
    var cards = { C: client };
    var parts = {};
    function node(n, cls) {
      var c = el("div", "rtc-node " + cls);
      c.appendChild(el("div", "rtc-title", NAMES[n]));
      c.appendChild(el("div", "rtc-sec-label", "Raft log"));
      var log = el("div", "rtc-log");
      c.appendChild(log);
      c.appendChild(el("div", "rtc-sec-label", "Apply step"));
      var ap = el("div", "rtc-bar"); var apFill = el("i"); var apText = el("span");
      ap.appendChild(apFill); ap.appendChild(apText); c.appendChild(ap);
      var dlLabel = el("div", "rtc-sec-label", "Background download (outside of Raft)");
      var dl = el("div", "rtc-bar rtc-dl"); var dlFill = el("i"); var dlText = el("span");
      dl.appendChild(dlFill); dl.appendChild(dlText);
      var buf = el("div", "rtc-buf");
      c.appendChild(dlLabel); c.appendChild(dl); c.appendChild(buf);
      c.appendChild(el("div", "rtc-sec-label", "State machine"));
      var sm = el("table", "rtc-map");
      var head = el("tr"); head.appendChild(el("th", "", "key")); head.appendChild(el("th", "", "value"));
      sm.appendChild(head);
      var cells = {};
      KEYS.forEach(function (k) {
        var tr = el("tr"); var kc = el("td", "", k); var vc = el("td", "rtc-empty", "-");
        tr.appendChild(kc); tr.appendChild(vc); sm.appendChild(tr); cells[k] = vc;
      });
      c.appendChild(sm);
      cards[n] = c;
      parts[n] = { log: log, apFill: apFill, apText: apText, dlLabel: dlLabel, dl: dl, dlFill: dlFill, dlText: dlText, buf: buf, cells: cells };
      return c;
    }
    var lw = el("div", "rtc-leaderwrap");
    lw.appendChild(node("L", "rtc-leader"));
    stage.appendChild(lw);
    var fol = el("div", "rtc-followers");
    fol.appendChild(node("A", ""));
    fol.appendChild(node("B", ""));
    stage.appendChild(fol);
    var overlay = el("div", "rtc-chips");
    stage.appendChild(overlay);
    box.appendChild(stage);

    var result = el("div", "rtc-result");
    box.appendChild(result);

    var legend = el("div", "rtc-legend");
    [["#fff", "#999", "dashed", "in the log, not committed"], ["#fff", "#2a7ae2", "solid", "committed, not applied"],
      ["#fde8cf", "#e69138", "solid", "being applied"], ["#d9f0d9", "#38a138", "solid", "applied"],
      ["#f4c7c7", "#c00", "solid", "committed but blocked"]].forEach(function (l) {
      var sp = el("span", "", l[3]);
      sp.style.setProperty("--c", l[0]); sp.style.setProperty("--b", l[1]); sp.style.setProperty("--s", l[2]);
      legend.appendChild(sp);
    });
    box.appendChild(legend);

    var chipEls = [];

    function rebuild() {
      var m = build(key, st.setAt);
      st.m = m;
      scrub.max = String(m.T);
      overlay.textContent = "";
      chipEls = m.msgs.map(function (g) {
        var c = el("div", "rtc-chip rtc-" + g.kind, g.label);
        overlay.appendChild(c);
        return c;
      });
      NODES.forEach(function (n) {
        var hasDl = m.dls.some(function (d) { return d.node === n; });
        parts[n].dl.style.display = hasDl ? "" : "none";
        parts[n].dlLabel.style.display = hasDl ? "" : "none";
        parts[n].buf.style.display = hasDl ? "" : "none";
        parts[n].dlLabel.textContent = key === "naive" ? "Download (happening inside the apply step)" : "Background download (outside of Raft)";
      });
    }

    function point(node, side, srect) {
      var r = cards[node].getBoundingClientRect();
      return { x: r.left + r.width / 2 - srect.left, y: (side === "bottom" ? r.bottom : r.top) - srect.top };
    }

    function render() {
      var m = st.m, t = st.t;
      NODES.forEach(function (n) {
        var p = parts[n];
        var running = null;
        m.entries.forEach(function (e) {
          if (t >= e.ap[n].start && t < e.ap[n].end) running = e;
        });
        p.log.textContent = "";
        var sm = {};
        m.entries.forEach(function (e) {
          if (t < e.arr[n]) return;
          var cls = "rtc-e";
          if (t >= e.ap[n].end) { cls += " rtc-applied"; e.writes.forEach(function (w) { sm[w[0]] = { v: w[1], at: e.ap[n].end }; }); }
          else if (running === e) cls += " rtc-applying";
          else if (t >= e.commit) cls += running ? " rtc-blocked" : " rtc-committed";
          var box1 = el("span", cls, e.label);
          box1.title = e.label;
          p.log.appendChild(box1);
        });
        if (running) {
          var frac = (t - running.ap[n].start) / running.dur;
          p.apFill.style.width = (frac * 100) + "%";
          var what = running.label;
          if (running.phased) what += frac < D / (D + WRITE) ? " (downloading)" : " (writing)";
          p.apText.textContent = what;
        } else {
          p.apFill.style.width = "0%";
          p.apText.textContent = "idle";
        }
        // background download
        var mine = m.dls.filter(function (d) { return d.node === n; })[0];
        if (mine) {
          var f = Math.min(1, Math.max(0, (t - mine.t0) / (mine.t1 - mine.t0)));
          p.dlFill.style.width = (f * 100) + "%";
          var active = t >= mine.t0 && t < mine.t1;
          p.dl.className = "rtc-bar rtc-dl" + (active ? " rtc-active" : "");
          p.dlText.textContent = t < mine.t0 ? "not started" : (t >= mine.t1 ? "done" : "downloading " + Math.round(f * 100) + "%");
          // the downloaded key value pairs show up as the download progresses, until they are written
          var written = t >= m.heavy.ap[n].end;
          p.buf.textContent = "";
          if (written) {
            // Empty buffer since we removed the "written to the hash map" message
          } else if (t < mine.t0 + 0.0001) p.buf.appendChild(el("em", "", "nothing downloaded yet"));
          else {
            DATA.forEach(function (kv, i) {
              if (f >= (i + 1) / DATA.length - 1e-9) p.buf.appendChild(el("span", "", kv[0] + " = " + kv[1]));
            });
            if (!p.buf.firstChild) p.buf.appendChild(el("em", "", "receiving..."));
          }
        }
        KEYS.forEach(function (k) {
          var cell = p.cells[k];
          if (sm[k]) {
            cell.textContent = String(sm[k].v);
            cell.className = t - sm[k].at < 1 ? "rtc-new" : "";
          } else { cell.textContent = "-"; cell.className = "rtc-empty"; }
        });
      });

      var srect = stage.getBoundingClientRect();
      m.msgs.forEach(function (g, i) {
        var c = chipEls[i];
        if (t < g.t0 || t >= g.t1) { c.style.display = "none"; return; }
        var pr = (t - g.t0) / (g.t1 - g.t0);
        var fromSide = g.from === "C" || g.from === "L" ? "bottom" : "top";
        var toSide = g.to === "L" && g.from !== "C" ? "bottom" : "top";
        var a = point(g.from, fromSide, srect), b = point(g.to, toSide, srect);
        c.style.display = "block";
        c.style.transform = "translate(" + (a.x + (b.x - a.x) * pr) + "px," + (a.y + (b.y - a.y) * pr) + "px) translate(-50%,-50%)";
      });

      var note = m.notes[0];
      m.notes.forEach(function (nn) { if (nn.t <= t + 1e-9) note = nn; });
      caption.textContent = note.text;
      timeLabel.textContent = t.toFixed(1) + " s";
      scrub.value = String(t);
      bPlay.textContent = st.playing ? "Pause" : (t >= m.T ? "Replay" : "Play");

      result.textContent = "";
      var bad = m.latency > BASE + 1;
      result.appendChild(document.createTextNode("Set latency: "));
      result.appendChild(el("b", bad ? "rtc-bad" : "rtc-good", m.latency.toFixed(1) + " s"));
      result.appendChild(document.createTextNode(" (it would be about " + BASE.toFixed(1) + " s if nothing else were going on)"));
    }

    function stop() {
      st.playing = false;
      if (st.raf) cancelAnimationFrame(st.raf);
      st.raf = 0;
    }
    function frame(now) {
      if (!st.playing) return;
      if (!st.last) st.last = now;
      st.t = Math.min(st.m.T, st.t + (now - st.last) / 1000 * SPEED);
      st.last = now;
      if (st.t >= st.m.T) stop();
      render();
      if (st.playing) st.raf = requestAnimationFrame(frame);
    }
    function play() {
      if (st.t >= st.m.T) st.t = 0;
      st.playing = true; st.last = 0;
      st.raf = requestAnimationFrame(frame);
      render();
    }

    bPlay.addEventListener("click", function () { if (st.playing) { stop(); render(); } else play(); });
    bReset.addEventListener("click", function () { stop(); st.t = 0; render(); });
    bNext.addEventListener("click", function () {
      stop();
      var next = null;
      st.m.notes.forEach(function (n) { if (next === null && n.t > st.t + 1e-6) next = n.t; });
      st.t = next === null ? st.m.T : next; render();
    });
    bPrev.addEventListener("click", function () {
      stop();
      var prev = 0;
      st.m.notes.forEach(function (n) { if (n.t < st.t - 1e-6) prev = n.t; });
      st.t = prev; render();
    });
    scrub.addEventListener("input", function () { stop(); st.t = parseFloat(scrub.value); render(); });
    speedSlider.addEventListener("input", function () {
      SPEED = parseFloat(speedSlider.value);
      rebuild();
      render();
    });
    window.addEventListener("resize", render);

    rebuild();
    render();
  }

  function boot() {
    injectCss();
    var nodes = document.querySelectorAll(".raft-timeline");
    for (var i = 0; i < nodes.length; i++) init(nodes[i]);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
