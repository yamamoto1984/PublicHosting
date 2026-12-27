/* =========================================================================
   common.js - 状態管理・キャッシュ・DOM参照・共通API/ユーティリティ
   ========================================================================= */

/* =========================================================================
   キャッシュ＆状態管理
   ========================================================================= */
const CACHE_LIST_PREFIX = "kanji_helper_grade_list_v1_";
const CACHE_DETAIL_KEY = "kanji_helper_details_v1";
const CACHE_SVG_PREFIX = "kanji_helper_svg_v1_";
const CACHE_SVG_INFO_PREFIX = "kanji_helper_svg_info_v2_";
const CACHE_JA_MEANING_PREFIX = "kanji_helper_ja_meaning_v1_";
const CACHE_WORDS_PREFIX = "kanji_helper_words_v2_";
const STROKE_COOLDOWN_MS = 3000;
const HANDWRITING_API_URL = "https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8";
const KANJI_CHAR_RE = /^[\u4e00-\u9faf\u3400-\u4dbf]$/;
const KANJI_ANY_RE = /[\u4e00-\u9faf\u3400-\u4dbf々〆〇]/;
const SMALL_KANA_RE = /^[ぁぃぅぇぉゃゅょっゎ]/;

function createGoogleSearchUrl(char) {
  return `https://www.google.com/search?q=${encodeURIComponent(`${char} 漢字`)}`;
}

const state = {
  grade: 4,
  activeTab: "read",
  strokes: [],
  writingStartTime: 0,
  gradeLists: {},       // { 1: [...], 2: [...], ... }
  detailsMap: {},       // { "続": { kanji, grade, stroke_count, on_readings, kun_readings, meanings, radicalChar, radical, meanings_ja } }
  selectedWriteKanji: null,
  activeHint: null,
  currentStrokeIdx: 1,
  strokeCooldownUntil: 0,
  strokeCooldownTimer: null,
  answerCooldownUntil: 0,
  answerCooldownTimer: null,
  recognizeTimer: null,
  recognizeAbortController: null,
  svgPathsCache: {},     // メモリ内SVGパスキャッシュ
  svgInfoCache: {},      // メモリ内 { paths, radicalChar, radicalName }
  jaMeaningCache: {},    // メモリ内日本語意味キャッシュ
  wordsCache: {}         // メモリ内ことばの例キャッシュ
};

function clearStrokeCooldownTimer() {
  if (state.strokeCooldownTimer) {
    clearInterval(state.strokeCooldownTimer);
    state.strokeCooldownTimer = null;
  }
}

function clearAnswerCooldownTimer() {
  if (state.answerCooldownTimer) {
    clearInterval(state.answerCooldownTimer);
    state.answerCooldownTimer = null;
  }
}

// localStorage からキャッシュを読み込み
function initCache() {
  state.detailsMap = {};
  try {
    const saved = localStorage.getItem(CACHE_DETAIL_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      state.detailsMap = { ...parsed };
    }
  } catch (e) {
    console.warn("キャッシュ読み込みエラー:", e);
  }
  // 既存キャッシュにも2020年度改訂の学年補正を適用
  Object.values(state.detailsMap).forEach(item => {
    if (item && item.kanji) {
      item.grade = getNormalizedGrade(item.kanji, item.grade);
    }
  });
}

function saveDetailsCache() {
  try {
    localStorage.setItem(CACHE_DETAIL_KEY, JSON.stringify(state.detailsMap));
  } catch (e) {
    console.warn("キャッシュ保存エラー（容量上限など）:", e);
  }
}

/* =========================================================================
   DOM 要素
   ========================================================================= */
const gradeSelect = document.getElementById("gradeSelect");
const loadingBar = document.getElementById("loadingBar");
const loadingText = document.getElementById("loadingText");
const dataStatusBadge = document.getElementById("dataStatusBadge");
const navButtons = document.querySelectorAll(".nav-btn");
const tabPanels = document.querySelectorAll(".tab-panel");

// タブ1
const canvas = document.getElementById("handwritingCanvas");
const ctx = canvas.getContext("2d");
const strokeCountBadge = document.getElementById("strokeCountBadge");
const undoBtn = document.getElementById("undoBtn");
const clearBtn = document.getElementById("clearBtn");
const readCandidatesEl = document.getElementById("readCandidates");
const readFilterCount = document.getElementById("readFilterCount");
const readRecognizeStatus = document.getElementById("readRecognizeStatus");

// タブ2
const readingInput = document.getElementById("readingInput");
const searchBtn = document.getElementById("searchBtn");
const chipButtons = document.querySelectorAll(".chip-btn");
const writeMatchArea = document.getElementById("writeMatchArea");
const writeMatchList = document.getElementById("writeMatchList");
const hintCard = document.getElementById("hintCard");
const hintTargetBadge = document.getElementById("hintTargetBadge");
const hintStage = document.getElementById("hintStage");
const hintStepButtons = document.querySelectorAll(".hint-step-btn");

// モーダル
const detailModal = document.getElementById("detailModal");
const closeModalBtn = document.getElementById("closeModalBtn");

/* =========================================================================
   kanjiapi.dev から学年別リスト＆詳細を都度取得
   ========================================================================= */
function setLoading(isLoading, text = "漢字データを よみこみちゅう...") {
  loadingText.textContent = text;
  loadingBar.classList.toggle("active", isLoading);
}

function applyGradeOverridesToList(g, rawList) {
  const set = new Set(
    (rawList || []).filter(ch => {
      const override = GRADE_OVERRIDES_2020[ch];
      return override === undefined || override === g;
    })
  );
  Object.entries(GRADE_OVERRIDES_2020).forEach(([ch, targetGrade]) => {
    if (targetGrade === g) set.add(ch);
  });
  return Array.from(set);
}

async function fetchGradeList(g) {
  if (state.gradeLists[g]) return state.gradeLists[g];

  const key = CACHE_LIST_PREFIX + g;
  try {
    const cached = localStorage.getItem(key);
    if (cached) {
      const corrected = applyGradeOverridesToList(g, JSON.parse(cached));
      state.gradeLists[g] = corrected;
      return corrected;
    }
  } catch (e) {}

  const res = await fetch(`https://kanjiapi.dev/v1/kanji/grade-${g}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rawList = await res.json();
  try { localStorage.setItem(key, JSON.stringify(rawList)); } catch (e) {}
  const corrected = applyGradeOverridesToList(g, rawList);
  state.gradeLists[g] = corrected;
  return corrected;
}

async function ensureGradeDataLoaded(maxGrade) {
  setLoading(true, `小1〜小${maxGrade}の 漢字データを よみこみちゅう...`);
  dataStatusBadge.textContent = "よみこみちゅう...";
  try {
    const charSet = new Set();
    for (let g = 1; g <= maxGrade; g++) {
      const list = await fetchGradeList(g);
      list.forEach(ch => charSet.add(ch));
    }
    const allChars = Array.from(charSet);

    // 未取得の漢字だけ詳細を取得（並列バッチ処理）
    const missing = allChars.filter(ch => !state.detailsMap[ch] || !state.detailsMap[ch].on_readings);
    if (missing.length > 0) {
      const batchSize = 20;
      for (let i = 0; i < missing.length; i += batchSize) {
        const batch = missing.slice(i, i + batchSize);
        loadingText.textContent = `漢字を 取得ちゅう (${Math.min(i + batchSize, missing.length)}/${missing.length}字)`;
        await Promise.all(batch.map(async ch => {
          try {
            const res = await fetch(`https://kanjiapi.dev/v1/kanji/${encodeURIComponent(ch)}`);
            if (res.ok) {
              const data = await res.json();
              state.detailsMap[ch] = {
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
            }
          } catch (err) {
            console.warn(`詳細取得失敗: ${ch}`);
          }
        }));
      }
      saveDetailsCache();
    }
    dataStatusBadge.textContent = `小${maxGrade}まで ${allChars.length}字 OK`;
  } catch (e) {
    console.warn("API通信エラー:", e);
    dataStatusBadge.textContent = "データ未取得（オフライン）";
  } finally {
    setLoading(false);
    updateReadCandidates();
  }
}

// 選択学年以下の漢字配列を返す
function getFilteredKanji() {
  const targetChars = new Set();
  for (let g = 1; g <= state.grade; g++) {
    if (state.gradeLists[g]) {
      state.gradeLists[g].forEach(c => targetChars.add(c));
    }
  }
  // API未読み込みでもフォールバックを返す
  Object.values(state.detailsMap).forEach(item => {
    if (item.grade && item.grade <= state.grade) {
      targetChars.add(item.kanji);
    }
  });

  const list = [];
  targetChars.forEach(ch => {
    if (state.detailsMap[ch]) list.push(state.detailsMap[ch]);
  });
  return list;
}

/* =========================================================================
   正規化・検索ユーティリティ
   ========================================================================= */
function katakanaToHiragana(str) {
  return str.replace(/[\u30a1-\u30f6]/g, m =>
    String.fromCharCode(m.charCodeAt(0) - 0x60)
  );
}

function normalizeText(str) {
  return katakanaToHiragana(str || "")
    .replace(/[\s　・\.。、\-]/g, "")
    .toLowerCase();
}

function getKunVariants(kunStr) {
  const clean = kunStr.replace(/^-|-$/g, "");
  const full = normalizeText(clean);
  const stem = normalizeText(clean.split(".")[0]);
  return stem && stem !== full ? [full, stem] : [full];
}

/* =========================================================================
   KanjiVG SVG・部首 取得（jsDelivr CDN）
   ========================================================================= */
async function fetchKanjiSvgInfo(kanjiChar) {
  if (state.svgInfoCache[kanjiChar]) return state.svgInfoCache[kanjiChar];

  const hex5 = kanjiChar.codePointAt(0).toString(16).padStart(5, "0");
  const infoKey = CACHE_SVG_INFO_PREFIX + hex5;

  try {
    const cachedInfo = localStorage.getItem(infoKey);
    if (cachedInfo) {
      const parsed = JSON.parse(cachedInfo);
      state.svgInfoCache[kanjiChar] = parsed;
      state.svgPathsCache[kanjiChar] = parsed.paths;
      return parsed;
    }
  } catch (e) {}

  const url = `https://cdn.jsdelivr.net/gh/KanjiVG/kanjivg/kanji/${hex5}.svg`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("SVG取得失敗");
  const svgText = await res.text();

  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, "image/svg+xml");
  const paths = Array.from(doc.querySelectorAll("path"))
    .map(p => p.getAttribute("d"))
    .filter(Boolean);

  // KanjiVGの kvg:radical 属性から部首の形を抽出
  const groups = Array.from(doc.querySelectorAll("g"));
  const findRadicalGroup = (type) => groups.find(g => g.getAttribute("kvg:radical") === type && g.getAttribute("kvg:element"));
  const radGroup = findRadicalGroup("general") || findRadicalGroup("tradit") || findRadicalGroup("nelson") || groups.find(g => g.getAttribute("kvg:element"));
  const radicalChar = radGroup?.getAttribute("kvg:element") || "";
  const radicalName = RADICAL_NAME_JA[radicalChar] || "";

  const info = { paths, radicalChar, radicalName };
  state.svgInfoCache[kanjiChar] = info;
  state.svgPathsCache[kanjiChar] = paths;
  try {
    localStorage.setItem(infoKey, JSON.stringify(info));
    localStorage.setItem(CACHE_SVG_PREFIX + hex5, JSON.stringify(paths));
  } catch (e) {}
  return info;
}

async function fetchKanjiSvgPaths(kanjiChar) {
  if (state.svgPathsCache[kanjiChar]) return state.svgPathsCache[kanjiChar];
  const info = await fetchKanjiSvgInfo(kanjiChar);
  return info.paths;
}

/* =========================================================================
   日本語の意味 取得（Wiktionary日本語版 API）
   ========================================================================= */
function parseWiktionaryJaMeaning(extract) {
  if (!extract) return [];
  const lines = extract.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const meanings = [];
  let inMeaningSection = false;
  let inKanjiSection = false;

  for (const line of lines) {
    if (/^==\s*[^=].*==$/.test(line)) {
      inKanjiSection = /漢字/.test(line);
      inMeaningSection = false;
      continue;
    }
    if (/^===+\s*(意義|意味)\s*===+$/.test(line)) {
      inMeaningSection = true;
      continue;
    }
    if (/^===+/.test(line)) {
      inMeaningSection = false;
      continue;
    }
    if (inMeaningSection || (inKanjiSection && /^(意味|意義)[:：]/.test(line))) {
      const cleaned = line
        .replace(/^(意味|意義)[:：]\s*/, "")
        .replace(/^\d+[\.\)．、]\s*/, "")
        .replace(/^[\*・\-]\s*/, "")
        .trim();
      if (cleaned && cleaned.length <= 60 && !/^(音読み|訓読み|熟語|画数|部首|筆順)/.test(cleaned)) {
        meanings.push(cleaned);
        if (meanings.length >= 3) break;
      }
    }
  }
  return meanings;
}

async function fetchKanjiJaMeaning(kanjiChar) {
  if (state.jaMeaningCache[kanjiChar]) return state.jaMeaningCache[kanjiChar];

  const cacheKey = CACHE_JA_MEANING_PREFIX + kanjiChar;
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) {
        state.jaMeaningCache[kanjiChar] = parsed;
        return parsed;
      }
    }
  } catch (e) {}

  try {
    const url = `https://ja.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&titles=${encodeURIComponent(kanjiChar)}&format=json&origin=*`;
    const res = await fetch(url);
    if (!res.ok) throw new Error("Wiktionary API error");
    const data = await res.json();
    const pages = data?.query?.pages || {};
    const firstPage = Object.values(pages)[0];
    const parsed = parseWiktionaryJaMeaning(firstPage?.extract || "");
    if (parsed.length > 0) {
      state.jaMeaningCache[kanjiChar] = parsed;
      try { localStorage.setItem(cacheKey, JSON.stringify(parsed)); } catch (e) {}
      return parsed;
    }
  } catch (e) {
    console.warn("日本語意味取得スキップ:", kanjiChar);
  }
  return [];
}

