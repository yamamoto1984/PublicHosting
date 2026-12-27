/* =========================================================================
   main.js - タブ切替・学年変更・リサイズ・初期化・Service Worker 登録
   ========================================================================= */

/* =========================================================================
   タブ切替・学年変更
   ========================================================================= */
navButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    state.activeTab = target;
    if (target !== "write") clearStrokeCooldownTimer();
    navButtons.forEach(b => b.classList.toggle("active", b.dataset.tab === target));
    tabPanels.forEach(p => p.classList.toggle("active", p.id === `tab-${target}`));
    if (target === "read") resizeCanvas();
  });
});

gradeSelect.addEventListener("change", () => {
  state.grade = parseInt(gradeSelect.value, 10);
  ensureGradeDataLoaded(state.grade).then(() => {
    if (readingInput.value.trim()) runWriteSearch(readingInput.value.trim());
  });
});


/* =========================================================================
   初期化
   ========================================================================= */
window.addEventListener("resize", () => {
  if (state.activeTab === "read") resizeCanvas();
});

window.addEventListener("load", () => {
  initCache();
  resizeCanvas();
  updateReadCandidates();
  ensureGradeDataLoaded(state.grade);

  // PWA Service Worker 登録（http/https配信時のみ）
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.protocol === "http:")) {
    navigator.serviceWorker.register("./sw.js").catch(err => {
      console.warn("Service Worker 登録スキップ:", err);
    });
  }
});
