/* =========================================================================
   write.js - かきかたタブ（検索・単語分割・ヒントカード・3秒制限）
   ========================================================================= */

/* =========================================================================
   タブ2：かきかた検索（単語分割対応）＆段階的ヒント
   ========================================================================= */
function buildReadingIndex(pool) {
  const index = new Map();
  const addEntry = (reading, entry) => {
    if (!reading) return;
    if (!index.has(reading)) index.set(reading, []);
    const list = index.get(reading);
    if (!list.some(item => item.kanji.kanji === entry.kanji.kanji)) {
      list.push(entry);
    }
  };

  pool.forEach(k => {
    (k.on_readings || []).forEach(r => {
      addEntry(normalizeText(r), { kanji: k, hitText: `音：${r}` });
    });
    (k.kun_readings || []).forEach(r => {
      getKunVariants(r).forEach(v => {
        addEntry(v, { kanji: k, hitText: `訓：${r}` });
      });
    });
  });
  return index;
}

// 「ぎょこう」のような単語を「ぎょ」「こう」のように分割する
function segmentReadingWord(word, readingIndex) {
  const n = word.length;
  if (n < 2) return null;

  // dp[i] = { score, parts } (0..i を最適に分割した結果)
  const dp = new Array(n + 1).fill(null);
  dp[0] = { score: 0, parts: [] };

  for (let i = 0; i < n; i++) {
    if (!dp[i]) continue;
    const maxLen = Math.min(4, n - i);
    for (let len = 1; len <= maxLen; len++) {
      const chunk = word.slice(i, i + len);
      if (SMALL_KANA_RE.test(chunk)) continue;
      if (!readingIndex.has(chunk)) continue;
      // 1文字だけの分割は少しペナルティ、2〜3文字を優先
      const chunkScore = len >= 2 ? 12 + len : 3;
      const nextScore = dp[i].score + chunkScore - 6; // チャンク数を抑える
      if (!dp[i + len] || nextScore > dp[i + len].score) {
        dp[i + len] = {
          score: nextScore,
          parts: [...dp[i].parts, chunk]
        };
      }
    }
  }

  if (dp[n] && dp[n].parts.length >= 2) {
    return dp[n].parts;
  }
  return null;
}

// 候補カード用に「他の読み方」と「ことばの例（伏せ字）」を作る
function getOtherReadingsText(k, hitText) {
  const hitNorms = new Set(
    (hitText || "")
      .split("/")
      .map(s => normalizeText(s.replace(/^(音|訓)：/, "")))
      .filter(Boolean)
  );

  const otherKun = (k.kun_readings || [])
    .filter(r => !getKunVariants(r).some(v => hitNorms.has(v)))
    .slice(0, 2);

  if (otherKun.length > 0) {
    return `ほか(訓)：${otherKun.join("、")}`;
  }

  const otherOn = (k.on_readings || [])
    .filter(r => !hitNorms.has(normalizeText(r)))
    .slice(0, 2);

  if (otherOn.length > 0) {
    return `ほか(音)：${otherOn.join("、")}`;
  }

  return "";
}

function pickFallbackWordExample(k) {
  const jaMeanings = k.meanings_ja;
  if (jaMeanings && jaMeanings.length > 0) {
    return `いみ：${jaMeanings[0]}`;
  }
  return "";
}

const WORD_VALID_RE = /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9faf々]+$/;

function getWordPriorityScore(priorities) {
  if (!Array.isArray(priorities) || priorities.length === 0) return 0;
  let score = 0;
  for (const p of priorities) {
    if (p === "ichi1") score += 100;
    else if (p === "news1") score += 80;
    else if (p === "gai1" || p === "spec1") score += 60;
    else if (p === "ichi2" || p === "news2" || p === "spec2") score += 40;
    else if (/^nf(\d{2})$/.test(p)) {
      const rank = parseInt(p.slice(2), 10);
      score += Math.max(5, 50 - rank);
    }
  }
  return score;
}

async function fetchWordExampleClue(kanjiChar) {
  const gradeKey = `${kanjiChar}_g${state.grade}`;
  if (Object.prototype.hasOwnProperty.call(state.wordsCache, gradeKey)) {
    return state.wordsCache[gradeKey];
  }

  const cacheKey = CACHE_WORDS_PREFIX + gradeKey;
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      state.wordsCache[gradeKey] = parsed;
      return parsed;
    }
  } catch (e) {}

  try {
    const res = await fetch(`https://kanjiapi.dev/v1/words/${encodeURIComponent(kanjiChar)}`);
    if (!res.ok) throw new Error("words fetch failed");
    const words = await res.json();
    const allowedKanjiSet = new Set(getFilteredKanji().map(k => k.kanji));
    const candidates = [];

    for (const w of words) {
      for (const v of (w.variants || [])) {
        const written = v.written || "";
        const pronounced = v.pronounced || "";
        if (!written.includes(kanjiChar)) continue;
        if (written.length < 2 || written.length > 4) continue;
        if (!pronounced || pronounced.length > 8) continue;
        if (!WORD_VALID_RE.test(written)) continue;

        const priorityScore = getWordPriorityScore(v.priorities);
        if (priorityScore <= 0) continue; // レア語・マイナー語は除外

        let score = priorityScore;
        let hasUnknownKanji = false;

        for (const ch of written) {
          if (ch === kanjiChar) continue;
          if (KANJI_CHAR_RE.test(ch)) {
            if (allowedKanjiSet.has(ch)) {
              score += 25;
            } else {
              score -= 45;
              hasUnknownKanji = true;
            }
          }
        }

        // 2〜3文字の短い言葉を優先
        if (written.length === 2) score += 20;
        else if (written.length === 3) score += 12;

        // 他の漢字がすべて選択学年以下ならさらに優先
        if (!hasUnknownKanji) score += 30;

        candidates.push({
          written,
          pronounced,
          masked: written.split(kanjiChar).join("◯"),
          score
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    const picked = [];
    const seen = new Set();
    for (const c of candidates) {
      if (seen.has(c.masked)) continue;
      seen.add(c.masked);
      picked.push(`${c.masked}（${c.pronounced}）`);
      if (picked.length >= 2) break;
    }

    state.wordsCache[gradeKey] = picked;
    try { localStorage.setItem(cacheKey, JSON.stringify(picked)); } catch (e) {}
    return picked;
  } catch (e) {
    state.wordsCache[gradeKey] = [];
    return [];
  }
}

function hydrateCandidateExamples(containerEl) {
  const exampleEls = Array.from(containerEl.querySelectorAll(".match-example-text[data-example-for]"));
  const chars = [...new Set(exampleEls.map(el => el.dataset.exampleFor).filter(Boolean))];
  chars.forEach(ch => {
    fetchWordExampleClue(ch).then(examples => {
      if (!examples || !examples.length) return;
      const targets = containerEl.querySelectorAll(`.match-example-text[data-example-for="${ch}"]`);
      targets.forEach(el => {
        el.textContent = `例：${examples.join(" / ")}`;
        el.style.display = "block";
      });
    });
  });
}

function createMatchButtonHtml(item, idx) {
  const k = item.kanji;
  const otherReadings = getOtherReadingsText(k, item.hitText);
  const cachedExamples = state.wordsCache[`${k.kanji}_g${state.grade}`];
  const fallbackClue = pickFallbackWordExample(k);
  const initialExample = (cachedExamples && cachedExamples.length > 0)
    ? `例：${cachedExamples.join(" / ")}`
    : fallbackClue;

  return `
    <button type="button" class="match-item" data-char="${k.kanji}">
      <div class="match-item-top">
        <span class="match-q">？</span>
        <span class="badge" style="font-size:0.68rem;">小${k.grade}・${k.stroke_count}画</span>
      </div>
      <span class="match-hit-label">${item.hitText}</span>
      <div class="match-clue-list">
        ${otherReadings ? `<span class="match-clue-text">${otherReadings}</span>` : ""}
        <span class="match-example-text" data-example-for="${k.kanji}" style="display:${initialExample ? "block" : "none"};">${initialExample}</span>
      </div>
    </button>`;
}

function runWriteSearch(rawQuery) {
  const trimmed = (rawQuery || "").trim();
  if (!trimmed) return;

  clearStrokeCooldownTimer();
  clearAnswerCooldownTimer();
  writeMatchArea.style.display = "block";
  hintCard.style.display = "none";
  state.selectedWriteKanji = null;
  state.activeHint = null;

  // 漢字が入力されたら「ひらがなで入れてね」と案内する
  if (KANJI_ANY_RE.test(trimmed)) {
    writeMatchList.innerHTML = `
      <div class="warning-msg">
        ひらがなで入れてね<br>
        <span style="font-size:0.8rem; font-weight:700;">例：やま、ぎょこう、つづく、あかるい</span>
      </div>`;
    return;
  }

  const q = normalizeText(trimmed);
  if (!q) return;

  const pool = getFilteredKanji();
  if (pool.length === 0) {
    writeMatchList.innerHTML = `
      <div class="empty-msg">
        漢字データを 取得ちゅう（または未取得）です。<br>オンラインで よみこみが おわってから つかってね！
      </div>`;
    return;
  }
  const matches = [];
  let exactReadingMatchCount = 0;

  pool.forEach(k => {
    const hitReasons = [];
    let isExact = false;

    // 訓読み（全体・幹の両方で一致）
    const hitKun = (k.kun_readings || []).filter(r => {
      const variants = getKunVariants(r);
      if (variants.some(v => v === q)) isExact = true;
      return variants.some(v => v.includes(q) || (v.length >= 2 && q.includes(v)));
    });
    if (hitKun.length > 0) hitReasons.push(`訓：${hitKun[0]}`);

    // 音読み
    const hitOn = (k.on_readings || []).filter(r => {
      const nr = normalizeText(r);
      if (nr === q) isExact = true;
      return nr.includes(q);
    });
    if (hitOn.length > 0) hitReasons.push(`音：${hitOn[0]}`);

    if (hitReasons.length > 0) {
      if (isExact) exactReadingMatchCount++;
      matches.push({ kanji: k, hitText: hitReasons.join(" / "), isExact });
    }
  });

  matches.sort((a, b) => Number(b.isExact) - Number(a.isExact));

  // 単語で入力された場合（完全一致の読みが1文字も無い、2文字以上の読み）
  const readingIndex = buildReadingIndex(pool);
  const segments = (exactReadingMatchCount === 0 && q.length >= 2)
    ? segmentReadingWord(q, readingIndex)
    : null;

  if (segments && segments.length >= 2) {
    const allItemsByChar = new Map();
    const groupsHtml = segments.map(seg => {
      const segMatches = (readingIndex.get(seg) || []).slice(0, 12);
      segMatches.forEach(m => allItemsByChar.set(m.kanji.kanji, m.kanji));
      return `
        <div class="segment-group">
          <div class="segment-title">
            <span>「${seg}」の こうほ</span>
            <span class="badge blue" style="font-size:0.68rem;">${segMatches.length}字</span>
          </div>
          <div class="match-list" style="margin-top:0;">
            ${segMatches.map((item, idx) => createMatchButtonHtml(item, idx)).join("")}
          </div>
        </div>`;
    }).join("");

    writeMatchList.innerHTML = `
      <div style="width:100%;">
        <div class="segment-note">
          「${trimmed}」を ${segments.map(s => `「${s}」`).join(" と ")} にわけて さがしたよ！
        </div>
        ${groupsHtml}
      </div>`;

    const buttons = writeMatchList.querySelectorAll(".match-item");
    buttons.forEach(btn => {
      btn.addEventListener("click", () => {
        buttons.forEach(b => b.classList.remove("selected"));
        btn.classList.add("selected");
        const target = allItemsByChar.get(btn.dataset.char);
        if (target) selectKanjiForHint(target);
      });
    });
    hydrateCandidateExamples(writeMatchList);
    return;
  }

  if (matches.length === 0) {
    writeMatchList.innerHTML = `
      <div class="empty-msg">
        「${trimmed}」の 漢字が 小${state.grade}までで<br>みつからなかったよ。学年をかえてみてね。
      </div>`;
    return;
  }

  writeMatchList.innerHTML = matches.slice(0, 20).map((item, idx) => createMatchButtonHtml(item, idx)).join("");

  const buttons = writeMatchList.querySelectorAll(".match-item");
  buttons.forEach(btn => {
    btn.addEventListener("click", () => {
      buttons.forEach(b => b.classList.remove("selected"));
      btn.classList.add("selected");
      const target = matches.find(m => m.kanji.kanji === btn.dataset.char);
      if (target) selectKanjiForHint(target.kanji);
    });
  });
  hydrateCandidateExamples(writeMatchList);

  if (matches.length === 1) buttons[0].click();
}

function updateAnswerCooldownUI() {
  const answerBtn = document.querySelector(".answer-btn");
  if (!answerBtn) return;
  const remainingMs = state.answerCooldownUntil - Date.now();
  if (remainingMs > 0) {
    const sec = Math.ceil(remainingMs / 1000);
    answerBtn.disabled = true;
    answerBtn.textContent = `⏳ あと ${sec}秒`;
  } else {
    answerBtn.disabled = false;
    answerBtn.textContent = "✨ こたえをみる";
    clearAnswerCooldownTimer();
  }
}

function startAnswerCooldown() {
  clearAnswerCooldownTimer();
  state.answerCooldownUntil = Date.now() + 10000;
  updateAnswerCooldownUI();
  state.answerCooldownTimer = setInterval(() => {
    updateAnswerCooldownUI();
  }, 200);
}

function selectKanjiForHint(kanji) {
  clearStrokeCooldownTimer();
  startAnswerCooldown();
  state.selectedWriteKanji = kanji;
  state.activeHint = null;
  state.currentStrokeIdx = 1;
  hintTargetBadge.textContent = `小${kanji.grade}`;
  hintCard.style.display = "block";
  hintStepButtons.forEach(b => b.classList.remove("active"));
  hintStage.innerHTML = `
    <p style="color: var(--text-sub); font-weight: bold; font-size: 0.95rem;">
      下のボタンを おして<br>ヒントを みてみよう！
    </p>`;
}

function updateNextStrokeCooldownUI(nextBtn, isLastStroke) {
  if (!nextBtn) return;
  if (isLastStroke) {
    nextBtn.disabled = true;
    nextBtn.textContent = "さいご";
    clearStrokeCooldownTimer();
    return;
  }
  const remainingMs = state.strokeCooldownUntil - Date.now();
  if (remainingMs > 0) {
    const sec = Math.ceil(remainingMs / 1000);
    nextBtn.disabled = true;
    nextBtn.textContent = `⏳ あと ${sec}秒`;
  } else {
    nextBtn.disabled = false;
    nextBtn.textContent = "次 ▶";
    clearStrokeCooldownTimer();
  }
}

async function renderHint() {
  const k = state.selectedWriteKanji;
  if (!k) return;

  clearStrokeCooldownTimer();
  hintStepButtons.forEach(b => b.classList.toggle("active", b.dataset.hint === state.activeHint));

  if (state.activeHint === "strokes") {
    hintStage.innerHTML = `
      <div style="font-size:0.9rem; font-weight:bold; color:var(--text-sub);">ぜんぶで…</div>
      <div class="hint-text-big">${k.stroke_count} 画（かく）</div>
      <div style="font-size:0.85rem; color:var(--text-sub);">かぞえながら かいてみよう！</div>`;
  } else if (state.activeHint === "meaning") {
    hintStage.innerHTML = `<div style="color:var(--text-sub); font-weight:bold;">部首（ぶしゅ）と 意味を よみこみちゅう...</div>`;
    let radChar = k.radicalChar || "";
    let radName = k.radical || "";
    let jaMeanings = k.meanings_ja || state.jaMeaningCache[k.kanji] || [];

    const tasks = [];
    if (!radChar || !radName) {
      tasks.push(
        fetchKanjiSvgInfo(k.kanji)
          .then(info => {
            if (!radChar) radChar = info.radicalChar || "";
            if (!radName) radName = info.radicalName || "";
          })
          .catch(() => {})
      );
    }
    if (!jaMeanings.length) {
      tasks.push(
        fetchKanjiJaMeaning(k.kanji)
          .then(list => { jaMeanings = list; })
          .catch(() => {})
      );
    }
    if (tasks.length) await Promise.all(tasks);
    if (state.activeHint !== "meaning" || state.selectedWriteKanji?.kanji !== k.kanji) return;

    const radHtml = radChar
      ? `<div class="radical-display">
           <span class="radical-char">${radChar}</span>
           <span class="radical-name">${radName || "（ぶしゅ）"}</span>
         </div>`
      : `<div style="font-size:0.95rem; font-weight:800; color:var(--text-sub); margin:6px 0;">部首：${radName || "データなし"}</div>`;

    const meaningHtml = jaMeanings.length
      ? jaMeanings.map(m => `・${m}`).join("<br>")
      : "日本語の意味データを 取得できませんでした。<br>「こたえをみる」の「さらに調べる」から かくにんしてね！";

    hintStage.innerHTML = `
      <div style="font-size:0.9rem; font-weight:bold; color:var(--text-sub);">部首（ぶしゅ）の形と名前</div>
      ${radHtml}
      <div class="meaning-ja-box">
        <span class="meaning-ja-label">いみ（意味）</span>
        ${meaningHtml}
      </div>`;
  } else if (state.activeHint === "strokeByStroke") {
    hintStage.innerHTML = `<div style="color:var(--text-sub); font-weight:bold;">書き順データを よみこみちゅう...</div>`;
    try {
      const paths = await fetchKanjiSvgPaths(k.kanji);
      if (!paths.length) throw new Error("empty");
      if (state.activeHint !== "strokeByStroke" || state.selectedWriteKanji?.kanji !== k.kanji) return;

      const total = paths.length;
      const idx = Math.min(state.currentStrokeIdx, total);
      const isLastStroke = idx >= total;
      const pathsHtml = paths.slice(0, idx).map((d, i) => {
        const isLatest = i === idx - 1;
        return `<path d="${d}" fill="none" stroke="${isLatest ? "#F97316" : "#3D352E"}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" />`;
      }).join("");

      hintStage.innerHTML = `
        <div class="hint-svg-box">
          <svg viewBox="0 0 109 109">
            <line x1="54.5" y1="0" x2="54.5" y2="109" stroke="#EADBC8" stroke-dasharray="4 4" stroke-width="1"/>
            <line x1="0" y1="54.5" x2="109" y2="54.5" stroke="#EADBC8" stroke-dasharray="4 4" stroke-width="1"/>
            ${pathsHtml}
          </svg>
        </div>
        <div class="stroke-controls">
          <button type="button" id="resetStrokeBtn" class="btn btn-secondary" style="padding:8px 10px;">↺ リセット</button>
          <button type="button" id="prevStrokeBtn" class="btn btn-secondary" style="padding:8px 10px;">◀ もどる</button>
          <span style="font-weight:800; font-size:0.9rem;">${idx}/${total}画</span>
          <button type="button" id="nextStrokeBtn" class="btn btn-orange" style="padding:8px 12px;">次 ▶</button>
        </div>
        <div style="font-size:0.72rem; color:var(--text-sub); margin-top:8px;">
          ※「次 ▶」は 3秒以上 あけてから おせるよ
        </div>`;

      const resetBtn = document.getElementById("resetStrokeBtn");
      const prevBtn = document.getElementById("prevStrokeBtn");
      const nextBtn = document.getElementById("nextStrokeBtn");

      prevBtn.disabled = idx <= 1;
      updateNextStrokeCooldownUI(nextBtn, isLastStroke);
      if (!isLastStroke && state.strokeCooldownUntil > Date.now()) {
        state.strokeCooldownTimer = setInterval(() => {
          updateNextStrokeCooldownUI(nextBtn, isLastStroke);
        }, 200);
      }

      resetBtn.addEventListener("click", () => {
        state.currentStrokeIdx = 1;
        renderHint();
      });
      prevBtn.addEventListener("click", () => {
        if (state.currentStrokeIdx > 1) {
          state.currentStrokeIdx--;
          renderHint();
        }
      });
      nextBtn.addEventListener("click", () => {
        if (Date.now() < state.strokeCooldownUntil) return;
        if (state.currentStrokeIdx < total) {
          state.currentStrokeIdx++;
          state.strokeCooldownUntil = Date.now() + STROKE_COOLDOWN_MS;
          renderHint();
        }
      });
    } catch (err) {
      hintStage.innerHTML = `
        <div style="font-size:0.9rem; font-weight:bold; color:var(--text-sub);">
          書き順SVGを 取得できませんでした。<br>「こたえをみる」で かくにんしてね！
        </div>`;
    }
  } else if (state.activeHint === "answer") {
    const yomi = [...(k.on_readings || []), ...(k.kun_readings || [])].join("、");
    const googleUrl = createGoogleSearchUrl(k.kanji);
    hintStage.innerHTML = `
      <div class="hint-big-char solid">${k.kanji}</div>
      <div style="font-size:0.95rem; font-weight:800; color:var(--blue-dark); margin-top:8px;">
        よみ：${yomi || "なし"}
      </div>
      <a class="google-search-link" href="${googleUrl}" target="_blank" rel="noopener noreferrer">
        🔎 「${k.kanji}」を さらに調べる（Google検索）
      </a>`;
  } else if (state.activeHint === "examples") {
    hintStage.innerHTML = `<div style="color:var(--text-sub); font-weight:bold;">使用例を よみこみちゅう...</div>`;
    const examples = await fetchWordExampleClue(k.kanji);
    if (state.activeHint !== "examples" || state.selectedWriteKanji?.kanji !== k.kanji) return;

    const exampleHtml = examples.length
      ? examples.map(ex => `<div class="meaning-ja-box" style="margin-top:6px;">📖 ${ex}</div>`).join("")
      : "この漢字を使った主なことばのデータが見つかりませんでした。<br>「こたえをみる」の「さらに調べる」から かくにんしてね！";

    hintStage.innerHTML = `
      <div style="font-size:0.9rem; font-weight:bold; color:var(--text-sub); margin-bottom:8px;">「${k.kanji}」を使ったことば（使用例）</div>
      <div style="width:100%;">
        ${exampleHtml}
      </div>`;
  }
}

searchBtn.addEventListener("click", () => runWriteSearch(readingInput.value));
readingInput.addEventListener("keydown", e => {
  if (e.key === "Enter") runWriteSearch(readingInput.value);
});
hintStepButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    if (btn.dataset.hint === "answer" && Date.now() < state.answerCooldownUntil) return;
    state.activeHint = btn.dataset.hint;
    if (state.activeHint === "strokeByStroke") state.currentStrokeIdx = 1;
    renderHint();
  });
});

