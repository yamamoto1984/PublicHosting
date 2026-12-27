/* =========================================================================
   read.js - よみかたタブ（手書きキャンバス・認識・候補表示・詳細モーダル）
   ========================================================================= */

/* =========================================================================
   タブ1：手書きキャンバス
   ========================================================================= */
let isDrawing = false;
let currentStroke = [];

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  if (!rect.width) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  redrawCanvas();
}

function redrawCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 10;
  ctx.strokeStyle = "#3D352E";

  state.strokes.forEach(stroke => {
    if (!stroke.length) return;
    if (stroke.length === 1) {
      ctx.beginPath();
      ctx.arc(stroke[0].x, stroke[0].y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#3D352E";
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(stroke[0].x, stroke[0].y);
    for (let i = 1; i < stroke.length - 1; i++) {
      const midX = (stroke[i].x + stroke[i + 1].x) / 2;
      const midY = (stroke[i].y + stroke[i + 1].y) / 2;
      ctx.quadraticCurveTo(stroke[i].x, stroke[i].y, midX, midY);
    }
    const last = stroke[stroke.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  });
  strokeCountBadge.textContent = `${state.strokes.length}画`;
}

function getPointerPos(e) {
  const rect = canvas.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  const now = performance.now();
  if (!state.strokes.length) state.writingStartTime = now;
  const t = Math.max(0, Math.round(now - state.writingStartTime));
  return { x: clientX - rect.left, y: clientY - rect.top, t };
}

function startDraw(e) {
  e.preventDefault();
  isDrawing = true;
  if (state.strokes.length === 0) state.writingStartTime = performance.now();
  currentStroke = [getPointerPos(e)];
  state.strokes.push(currentStroke);
  redrawCanvas();
}
function moveDraw(e) {
  if (!isDrawing) return;
  e.preventDefault();
  const pt = getPointerPos(e);
  const prev = currentStroke[currentStroke.length - 1];
  if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1.5) return;
  currentStroke.push(pt);
  redrawCanvas();
}
function endDraw(e) {
  if (!isDrawing) return;
  e.preventDefault();
  isDrawing = false;
  currentStroke = [];
  updateReadCandidates();
}

canvas.addEventListener("mousedown", startDraw);
canvas.addEventListener("mousemove", moveDraw);
window.addEventListener("mouseup", endDraw);
canvas.addEventListener("touchstart", startDraw, { passive: false });
canvas.addEventListener("touchmove", moveDraw, { passive: false });
canvas.addEventListener("touchend", endDraw, { passive: false });

undoBtn.addEventListener("click", () => {
  state.strokes.pop();
  if (state.strokes.length === 0) state.writingStartTime = 0;
  redrawCanvas();
  updateReadCandidates();
});
clearBtn.addEventListener("click", () => {
  state.strokes = [];
  state.writingStartTime = 0;
  if (state.recognizeAbortController) {
    state.recognizeAbortController.abort();
    state.recognizeAbortController = null;
  }
  clearTimeout(state.recognizeTimer);
  redrawCanvas();
  updateReadCandidates();
});

function setRecognizeStatus(text, isFallback = false) {
  if (!text) {
    readRecognizeStatus.innerHTML = "";
    return;
  }
  readRecognizeStatus.innerHTML = `<span class="candidate-status${isFallback ? " fallback" : ""}">${text}</span>`;
}

// ユーザーの手書きストロークを正規化（位置・サイズを0〜1に揃える）
function normalizeUserStrokes(strokes) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  strokes.forEach(stroke => stroke.forEach(p => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }));
  const size = Math.max(maxX - minX, maxY - minY, 1);
  const padX = (size - (maxX - minX)) / 2;
  const padY = (size - (maxY - minY)) / 2;
  return strokes.map(stroke => stroke.map(p => ({
    x: (p.x - minX + padX) / size,
    y: (p.y - minY + padY) / size
  })));
}

// ストロークの簡易特徴量（始点・終点・方向）を抽出
function getStrokeSignature(stroke) {
  const start = stroke[0];
  const end = stroke[stroke.length - 1];
  let length = 0;
  for (let i = 1; i < stroke.length; i++) {
    length += Math.hypot(stroke[i].x - stroke[i - 1].x, stroke[i].y - stroke[i - 1].y);
  }
  return { sx: start.x, sy: start.y, ex: end.x, ey: end.y, dx: end.x - start.x, dy: end.y - start.y, len: length };
}

// キャッシュ済み KanjiVG パスから簡易形状距離を計算（オフライン補助）
function scoreSvgMatch(userNormStrokes, svgPaths) {
  if (!svgPaths || !svgPaths.length) return Infinity;
  const userSigs = userNormStrokes.map(getStrokeSignature);
  const countDiff = Math.abs(userSigs.length - svgPaths.length);
  if (countDiff > 2) return 100 + countDiff * 10;

  const svgHelper = document.createElementNS("http://www.w3.org/2000/svg", "path");
  let totalDist = countDiff * 1.2;
  const compareCount = Math.min(userSigs.length, svgPaths.length);

  for (let i = 0; i < compareCount; i++) {
    svgHelper.setAttribute("d", svgPaths[i]);
    let totalLen = 0;
    try { totalLen = svgHelper.getTotalLength(); } catch (e) { continue; }
    if (!totalLen) continue;
    const p0 = svgHelper.getPointAtLength(0);
    const p1 = svgHelper.getPointAtLength(totalLen);
    const ref = {
      sx: p0.x / 109,
      sy: p0.y / 109,
      ex: p1.x / 109,
      ey: p1.y / 109,
      dx: (p1.x - p0.x) / 109,
      dy: (p1.y - p0.y) / 109
    };
    const u = userSigs[i];
    totalDist += Math.hypot(u.sx - ref.sx, u.sy - ref.sy);
    totalDist += Math.hypot(u.ex - ref.ex, u.ey - ref.ey);
    totalDist += Math.hypot(u.dx - ref.dx, u.dy - ref.dy) * 0.7;
  }
  return totalDist / Math.max(compareCount, 1);
}

function renderCandidateButtons(items) {
  if (!items.length) {
    readCandidatesEl.innerHTML = `
      <div class="empty-msg" style="grid-column: 1 / -1;">
        うまく 認識できなかったよ。<br>もうすこし 大きく はっきり かいてみてね！
      </div>`;
    return;
  }

  readCandidatesEl.innerHTML = items.map(item => {
    const k = item.detail;
    const meta = k
      ? `${k.stroke_count}画・小${k.grade}`
      : (item.outOfGrade ? "学年外" : "タップして詳細");
    const cls = item.outOfGrade ? "candidate-btn out-of-grade" : "candidate-btn";
    return `
      <button type="button" class="${cls}" data-char="${item.char}">
        <span>${item.char}</span>
        <span class="candidate-meta">${meta}</span>
      </button>`;
  }).join("");

  readCandidatesEl.querySelectorAll(".candidate-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      openDetailModal(btn.dataset.char);
    });
  });
}

async function recognizeWithGoogleAPI(strokes, signal) {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(Math.round(rect.width), 100);
  const height = Math.max(Math.round(rect.height), 100);
  const payload = {
    options: "enable_pre_space",
    requests: [{
      writing_guide: {
        writing_area_width: width,
        writing_area_height: height
      },
      ink: strokes.map(stroke => [
        stroke.map(p => Math.round(p.x)),
        stroke.map(p => Math.round(p.y)),
        stroke.map(p => Math.round(p.t || 0))
      ]),
      language: "ja"
    }]
  };

  const res = await fetch(HANDWRITING_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || data[0] !== "SUCCESS") {
    throw new Error("Handwriting API invalid response");
  }
  const rawCandidates = data[1]?.[0]?.[1] || [];
  return rawCandidates.filter(ch => typeof ch === "string" && KANJI_CHAR_RE.test(ch));
}

function runOfflineFallbackCandidates(pool, count) {
  const userNorm = normalizeUserStrokes(state.strokes);
  const scored = pool.map(k => {
    const strokeDiff = Math.abs((k.stroke_count || 0) - count);
    const cachedSvg = state.svgPathsCache[k.kanji];
    const shapeScore = cachedSvg ? scoreSvgMatch(userNorm, cachedSvg) : 50;
    return { k, strokeDiff, shapeScore };
  });

  scored.sort((a, b) => {
    const aHasSvg = a.shapeScore < 50;
    const bHasSvg = b.shapeScore < 50;
    if (aHasSvg && bHasSvg) {
      const diff = a.shapeScore - b.shapeScore;
      if (Math.abs(diff) > 0.15) return diff;
    }
    return a.strokeDiff - b.strokeDiff || a.shapeScore - b.shapeScore;
  });

  return scored.slice(0, 9).map(s => ({
    char: s.k.kanji,
    detail: s.k,
    outOfGrade: false
  }));
}

function updateReadCandidates() {
  const count = state.strokes.length;
  const pool = getFilteredKanji();
  const poolSet = new Set(pool.map(k => k.kanji));
  readFilterCount.textContent = `対象：小${state.grade}まで（${pool.length}字）`;

  clearTimeout(state.recognizeTimer);
  if (state.recognizeAbortController) {
    state.recognizeAbortController.abort();
    state.recognizeAbortController = null;
  }

  if (count === 0) {
    setRecognizeStatus("");
    readCandidatesEl.innerHTML = `
      <div class="empty-msg" style="grid-column: 1 / -1;">
        上のマスに ゆびで 漢字をかくと<br>ここに こうほが 出るよ！
      </div>`;
    return;
  }

  setRecognizeStatus("🔍 もじを 認識ちゅう...");

  state.recognizeTimer = setTimeout(async () => {
    const strokesSnapshot = state.strokes.map(s => s.slice());
    const controller = new AbortController();
    state.recognizeAbortController = controller;
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
      const recognizedChars = await recognizeWithGoogleAPI(strokesSnapshot, controller.signal);
      clearTimeout(timeoutId);
      if (state.strokes.length === 0) return;

      const inGrade = [];
      const outGrade = [];
      const seen = new Set();

      recognizedChars.forEach(ch => {
        if (seen.has(ch)) return;
        seen.add(ch);
        const detail = state.detailsMap[ch] || null;
        if (poolSet.has(ch) || (detail && detail.grade && detail.grade <= state.grade)) {
          inGrade.push({ char: ch, detail, outOfGrade: false });
        } else {
          outGrade.push({ char: ch, detail, outOfGrade: true });
        }
      });

      const merged = [...inGrade, ...outGrade].slice(0, 9);
      if (merged.length > 0) {
        setRecognizeStatus("✨ 手書き認識（学年優先）");
        renderCandidateButtons(merged);
      } else {
        setRecognizeStatus("オフライン：画数でしぼりこみ", true);
        renderCandidateButtons(runOfflineFallbackCandidates(pool, strokesSnapshot.length));
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === "AbortError" && state.recognizeAbortController !== controller) {
        return;
      }
      if (state.strokes.length === 0) return;
      setRecognizeStatus("オフライン：画数でしぼりこみ", true);
      renderCandidateButtons(runOfflineFallbackCandidates(pool, strokesSnapshot.length));
    } finally {
      if (state.recognizeAbortController === controller) {
        state.recognizeAbortController = null;
      }
    }
  }, 220);
}

async function openDetailModal(kanjiOrChar) {
  const char = typeof kanjiOrChar === "string" ? kanjiOrChar : kanjiOrChar.kanji;
  let k = typeof kanjiOrChar === "object" ? kanjiOrChar : state.detailsMap[char];

  document.getElementById("modalChar").textContent = char;
  document.getElementById("modalGrade").textContent = k?.grade ? `小${k.grade}` : "よみこみ中...";
  document.getElementById("modalStrokes").textContent = k?.stroke_count ? `${k.stroke_count}画` : "...";
  document.getElementById("modalOn").textContent = k?.on_readings?.length ? k.on_readings.join("、") : (k ? "なし" : "よみこみ中...");
  document.getElementById("modalKun").textContent = k?.kun_readings?.length ? k.kun_readings.join("、") : (k ? "なし" : "よみこみ中...");

  const modalRadEl = document.getElementById("modalRadical");
  const modalMeaningEl = document.getElementById("modalMeaning");
  const modalGoogleLink = document.getElementById("modalGoogleLink");
  modalGoogleLink.href = createGoogleSearchUrl(char);
  modalGoogleLink.textContent = `🔎 「${char}」を さらに調べる（Google検索）`;

  const initialRadChar = k?.radicalChar || "";
  const initialRadName = k?.radical || "";
  modalRadEl.textContent = initialRadChar
    ? (initialRadName ? `${initialRadChar}（${initialRadName}）` : initialRadChar)
    : "よみこみ中...";

  const initialJaMeanings = k?.meanings_ja || state.jaMeaningCache[char];
  modalMeaningEl.textContent = initialJaMeanings?.length ? initialJaMeanings.join("・") : "よみこみ中...";
  detailModal.classList.add("open");

  if (!k) {
    try {
      const res = await fetch(`https://kanjiapi.dev/v1/kanji/${encodeURIComponent(char)}`);
      if (!res.ok) throw new Error("fetch failed");
      const data = await res.json();
      k = {
        kanji: data.kanji,
        grade: getNormalizedGrade(data.kanji, data.grade),
        stroke_count: data.stroke_count,
        on_readings: data.on_readings || [],
        kun_readings: data.kun_readings || [],
        meanings: data.meanings || [],
        radicalChar: "",
        radical: "",
        meanings_ja: []
      };
      state.detailsMap[char] = k;
      saveDetailsCache();
      if (document.getElementById("modalChar").textContent !== char) return;
      document.getElementById("modalGrade").textContent = k.grade ? `小${k.grade}` : "常用/その他";
      document.getElementById("modalStrokes").textContent = `${k.stroke_count}画`;
      document.getElementById("modalOn").textContent = k.on_readings.length ? k.on_readings.join("、") : "なし";
      document.getElementById("modalKun").textContent = k.kun_readings.length ? k.kun_readings.join("、") : "なし";
    } catch (e) {
      if (document.getElementById("modalChar").textContent !== char) return;
      document.getElementById("modalGrade").textContent = "詳細なし";
      document.getElementById("modalStrokes").textContent = "-";
      document.getElementById("modalOn").textContent = "取得できませんでした";
      document.getElementById("modalKun").textContent = "取得できませんでした";
    }
  }

  // 部首（形・日本語名）を KanjiVG から補完
  if (!initialRadChar || !initialRadName) {
    try {
      const svgInfo = await fetchKanjiSvgInfo(char);
      if (document.getElementById("modalChar").textContent !== char) return;
      if (svgInfo.radicalChar) {
        modalRadEl.textContent = svgInfo.radicalName
          ? `${svgInfo.radicalChar}（${svgInfo.radicalName}）`
          : svgInfo.radicalChar;
      } else {
        modalRadEl.textContent = "なし";
      }
    } catch (e) {
      if (document.getElementById("modalChar").textContent === char && !initialRadChar) {
        modalRadEl.textContent = "取得できませんでした";
      }
    }
  }

  // 日本語の意味を補完
  if (!initialJaMeanings?.length) {
    const jaList = await fetchKanjiJaMeaning(char);
    if (document.getElementById("modalChar").textContent !== char) return;
    modalMeaningEl.textContent = jaList.length
      ? jaList.join("・")
      : "「さらに調べる」から みてみてね";
  }
}

closeModalBtn.addEventListener("click", () => detailModal.classList.remove("open"));
detailModal.addEventListener("click", e => {
  if (e.target === detailModal) detailModal.classList.remove("open");
});

