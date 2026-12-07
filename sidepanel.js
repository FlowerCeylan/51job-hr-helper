const {
  DEFAULT_PRESETS,
  parseKeywords,
  clampScore,
  escapeHtml,
  calculateCandidateScore,
  getLocalDateString
} = globalThis.RinoCommon;

let candidatePool = [];
let jdPresets = [];
let activePresetId = '';
let candidateMarks = {}; // { [uid]: 'star' | 'ignore' }
let lastScanDiagnostic = null; // { message, tone, tabId, canReloadTab }
let minScoreSaveTimer = null;

// DOM 引用
const guideBox = document.getElementById('guideBox');
const btnScan = document.getElementById('btnScan');
const presetSelect = document.getElementById('presetSelect');
const btnAddPreset = document.getElementById('btnAddPreset');
const btnRenamePreset = document.getElementById('btnRenamePreset');
const btnDeletePreset = document.getElementById('btnDeletePreset');
const goodInput = document.getElementById('goodInput');
const badInput = document.getElementById('badInput');
const autoCollectToggle = document.getElementById('autoCollectToggle');
const filter985211 = document.getElementById('filter985211');
const filterUrgent = document.getElementById('filterUrgent');
const filterNoBad = document.getElementById('filterNoBad');
const filterHideIgnored = document.getElementById('filterHideIgnored');
const filterStarOnly = document.getElementById('filterStarOnly');
const sortByScore = document.getElementById('sortByScore');
const minScoreRange = document.getElementById('minScoreRange');
const minScoreInput = document.getElementById('minScoreInput');
const exportScope = document.getElementById('exportScope');
const listContainer = document.getElementById('candidateList');
const statsText = document.getElementById('statsText');
const batchTip = document.getElementById('batchTip');

function setBatchTip(text, tone = '') {
  batchTip.textContent = text;
  batchTip.className = 'batch-tip' + (tone ? ` tip-${tone}` : '');
}

function getActivePreset() {
  return jdPresets.find(p => p.id === activePresetId) || jdPresets[0];
}

function renderPresetSelect() {
  presetSelect.innerHTML = jdPresets
    .map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    .join('');
  if (activePresetId) {
    presetSelect.value = activePresetId;
  }
  btnDeletePreset.disabled = jdPresets.length <= 1;
}

function applyPresetToInputs(preset) {
  if (!preset) return;
  goodInput.value = (preset.goodKeywords || []).join(', ');
  badInput.value = (preset.badKeywords || []).join(', ');
}

// ==================== 页面标签查找与统一脚本执行 ====================

async function getTarget51JobTab() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && (!activeTab.url || activeTab.url.includes('51job.com'))) {
    return { tab: activeTab, switchedHint: false };
  }
  const jobTabs = await chrome.tabs.query({ url: '*://*.51job.com/*' });
  if (jobTabs && jobTabs.length > 0) {
    const preferred = jobTabs.find(t => t.active && t.windowId === activeTab?.windowId)
      || jobTabs.find(t => t.windowId === activeTab?.windowId)
      || jobTabs.find(t => t.active)
      || jobTabs[0];
    return { tab: preferred, switchedHint: true };
  }
  return { tab: activeTab || null, switchedHint: false };
}

async function execInTabFrames(tabId, func, args = [], preferAllFrames = true) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: preferAllFrames },
      func,
      args
    });
    return {
      ok: true,
      useAllFrames: preferAllFrames,
      results: Array.isArray(results) ? results.map(r => r?.result).filter(Boolean) : []
    };
  } catch (errAll) {
    if (!preferAllFrames) {
      return { ok: false, error: errAll?.message || '脚本执行受限', useAllFrames: false, results: [] };
    }
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        func,
        args
      });
      return {
        ok: true,
        useAllFrames: false,
        results: Array.isArray(results) ? results.map(r => r?.result).filter(Boolean) : []
      };
    } catch (errTop) {
      return { ok: false, error: errTop?.message || errAll?.message || '脚本执行受限', useAllFrames: false, results: [] };
    }
  }
}

async function probeTabDom(tabId) {
  if (!chrome.scripting) return null;
  const exec = await execInTabFrames(tabId, () => ({
    url: location.href,
    isTop: window === window.top,
    cardCount: document.querySelectorAll('.info_content').length,
    iframeCount: document.querySelectorAll('iframe').length,
    hasLegacyRinoId: !!document.querySelector('[data-rino-id]'),
    hasRinoUid: !!document.querySelector('[data-rino-uid]'),
    activeRuntime: window.__RINO_HR_HELPER_ACTIVE__ || ''
  }));
  return exec.ok ? exec.results : { error: exec.error };
}

// 统一页面调用器：自动检测并注入 common.js + content.js，彻底规避多 frame sendMessage 端口提前关闭
async function invokePageAction(tabId, fnName, arg) {
  if (!chrome.scripting) {
    return { ok: false, error: '当前浏览器环境不支持 scripting API', results: [] };
  }

  const runner = (targetFn, payload) => {
    if (typeof window[targetFn] !== 'function') {
      return {
        needInject: true,
        totalCardsOnPage: document.querySelectorAll('.info_content').length
      };
    }
    return window[targetFn](payload);
  };

  let exec = await execInTabFrames(tabId, runner, [fnName, arg], true);
  if (!exec.ok) return exec;

  if (exec.results.some(r => r.needInject)) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: exec.useAllFrames },
        files: ['common.js', 'content.js']
      });
      await new Promise(r => setTimeout(r, 100));
      exec = await execInTabFrames(tabId, runner, [fnName, arg], exec.useAllFrames);
    } catch (err) {
      return { ok: false, error: err?.message || '自动注入脚本失败', results: [] };
    }
  }
  return exec;
}

// ==================== 配置、预设与评分同步 ====================

function recalculatePoolScores(goodKeywords, badKeywords) {
  if (candidatePool.length === 0) return;
  const cleanGood = parseKeywords(goodKeywords);
  const cleanBad = parseKeywords(badKeywords);

  candidatePool = candidatePool.map((c) => {
    const searchable = [
      c.name,
      c.metaSummary,
      c.expectation,
      ...(c.skillTags || []),
      c.jobStatus,
      c.activeStatus,
      ...(c.works || []).map(w => `${w.company} ${w.job} ${w.workType}`),
      ...(c.educations || []).map(e => `${e.school} ${e.major} ${e.schoolTag}`)
    ].join(' ').toLowerCase();

    const matchedGood = cleanGood.filter(w => searchable.includes(w.toLowerCase()));
    const matchedBad = cleanBad.filter(w => searchable.includes(w.toLowerCase()));
    const score = calculateCandidateScore({
      matchedGood,
      matchedBad,
      isSelected: c.isSelected,
      jobStatus: c.jobStatus,
      educations: c.educations
    });

    return { ...c, matchedGood, matchedBad, score };
  });

  chrome.storage.local.set({ candidatePool });
}

function syncConfigToStorage() {
  const goodKeywords = parseKeywords(goodInput.value);
  const badKeywords = parseKeywords(badInput.value);
  const autoCollect = autoCollectToggle.checked;

  const active = getActivePreset();
  if (active) {
    active.goodKeywords = goodKeywords;
    active.badKeywords = badKeywords;
  }

  chrome.storage.local.set({
    jdPresets,
    activePresetId,
    goodKeywords,
    badKeywords,
    autoCollect
  });
  return { goodKeywords, badKeywords, autoCollect };
}

// 初始化加载本地数据
chrome.storage.local.get(
  ['jdPresets', 'activePresetId', 'goodKeywords', 'badKeywords', 'autoCollect', 'minScore', 'candidatePool', 'candidateMarks', 'guideOpen'],
  (res) => {
    if (typeof res.guideOpen === 'boolean') {
      guideBox.open = res.guideOpen;
    }

    if (Array.isArray(res.jdPresets) && res.jdPresets.length > 0) {
      jdPresets = res.jdPresets;
      activePresetId = res.activePresetId && jdPresets.some(p => p.id === res.activePresetId)
        ? res.activePresetId
        : jdPresets[0].id;
    } else {
      jdPresets = DEFAULT_PRESETS.map(p => ({
        ...p,
        goodKeywords: [...p.goodKeywords],
        badKeywords: [...p.badKeywords]
      }));
      if (Array.isArray(res.goodKeywords) && res.goodKeywords.length > 0) {
        jdPresets[0].goodKeywords = res.goodKeywords;
      }
      if (Array.isArray(res.badKeywords) && res.badKeywords.length > 0) {
        jdPresets[0].badKeywords = res.badKeywords;
      }
      activePresetId = jdPresets[0].id;
      chrome.storage.local.set({ jdPresets, activePresetId });
    }

    renderPresetSelect();
    applyPresetToInputs(getActivePreset());

    autoCollectToggle.checked = typeof res.autoCollect === 'boolean' ? res.autoCollect : true;
    const savedMinScore = clampScore(res.minScore ?? 0);
    minScoreRange.value = String(savedMinScore);
    minScoreInput.value = String(savedMinScore);

    candidateMarks = res.candidateMarks && typeof res.candidateMarks === 'object' ? res.candidateMarks : {};
    candidatePool = Array.isArray(res.candidatePool) ? res.candidatePool : [];

    renderList();
    triggerScan(false);
  }
);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.candidatePool) {
    candidatePool = changes.candidatePool.newValue || [];
    renderList();
  }
  if (changes.candidateMarks) {
    candidateMarks = changes.candidateMarks.newValue || {};
    renderList();
  }
  if (changes.lastBatchMeta && changes.lastBatchMeta.newValue) {
    const { pageCount, addedCount } = changes.lastBatchMeta.newValue;
    setBatchTip(
      addedCount > 0
        ? `✨ 自动新增 +${addedCount} 人（本页 ${pageCount} 人）`
        : `已去重（本页 ${pageCount} 人均在池中）`,
      addedCount > 0 ? 'success' : ''
    );
  }
});

// ==================== 页面采集与刷新 ====================

async function triggerScan(isManual = true) {
  const config = syncConfigToStorage();
  if (isManual) {
    btnScan.disabled = true;
    btnScan.textContent = '采集中...';
    setBatchTip('正在扫描当前页简历卡片...');
  }

  try {
    const { tab } = await getTarget51JobTab();
    if (!tab) {
      const msg = '未检测到前程无忧（51job.com）标签页，请先打开人才搜索列表页';
      lastScanDiagnostic = { message: msg, tone: 'warn', canReloadTab: false };
      setBatchTip(msg, 'warn');
      if (candidatePool.length === 0) renderList();
      return;
    }
    if (tab.url && !tab.url.includes('51job.com')) {
      const msg = '当前标签页不是前程无忧页面（请切回 ehire.51job.com 人才搜索页）';
      lastScanDiagnostic = { message: msg, tone: 'warn', canReloadTab: false };
      setBatchTip(msg, 'warn');
      if (candidatePool.length === 0) renderList();
      return;
    }

    const exec = await invokePageAction(tab.id, '__RINO_SCAN_PAGE__', config);
    if (!exec.ok) {
      const probe = await probeTabDom(tab.id);
      let detailMsg = `无法连接页面脚本（${exec.error || '通信失败'}），请刷新前程无忧网页后重试`;
      if (Array.isArray(probe)) {
        const legacyHit = probe.some(p => p.hasLegacyRinoId);
        const totalCards = probe.reduce((sum, p) => sum + (p.cardCount || 0), 0);
        if (legacyHit) {
          detailMsg = `检测到旧版残留标记（页面共 ${totalCards} 张卡片），请点击下方按钮刷新 51job 网页后再采集`;
        } else if (totalCards > 0) {
          detailMsg = `页面检测到 ${totalCards} 张卡片但脚本执行受阻，请刷新 51job 网页后重试`;
        }
      }
      lastScanDiagnostic = { message: detailMsg, tone: 'error', tabId: tab.id, canReloadTab: true };
      setBatchTip(detailMsg, 'error');
      if (candidatePool.length === 0) renderList();
      return;
    }

    const hitFrame = exec.results.find(r => r && r.count > 0);
    const errFrame = exec.results.find(r => r && r.error);

    if (errFrame && !hitFrame) {
      const msg = `采集异常：${errFrame.error}`;
      lastScanDiagnostic = { message: msg, tone: 'error', tabId: tab.id, canReloadTab: true };
      setBatchTip(msg, 'error');
      if (candidatePool.length === 0) renderList();
      return;
    }

    if (!hitFrame) {
      const msg = '本页未检测到候选人卡片（请确认位于“人才搜索”列表页且列表已加载）';
      lastScanDiagnostic = { message: msg, tone: 'warn', tabId: tab.id, canReloadTab: false };
      setBatchTip(msg, 'warn');
      if (candidatePool.length === 0) renderList();
      return;
    }

    lastScanDiagnostic = null;

    chrome.storage.local.get(['candidatePool'], (res) => {
      if (Array.isArray(res.candidatePool)) {
        candidatePool = res.candidatePool;
        renderList();
      }
    });

    const added = hitFrame.addedCount || 0;
    setBatchTip(
      added > 0
        ? `✨ 采集完成：新增 +${added} 人（本页 ${hitFrame.count} 人）`
        : `采集完成：本页 ${hitFrame.count} 人均已在池中（已刷新打分）`,
      'success'
    );
  } finally {
    if (isManual) {
      btnScan.disabled = false;
      btnScan.textContent = '采集本页';
    }
  }
}

async function reloadTabAndRescan(tabId) {
  if (!tabId) return;
  setBatchTip('正在刷新 51job 网页，请稍候...');

  const cleanup = () => {
    chrome.tabs.onUpdated.removeListener(onUpdated);
    clearTimeout(timeoutId);
  };
  const onUpdated = (updatedId, info) => {
    if (updatedId === tabId && info.status === 'complete') {
      cleanup();
      setTimeout(() => triggerScan(true), 1200);
    }
  };
  const timeoutId = setTimeout(cleanup, 15000);
  chrome.tabs.onUpdated.addListener(onUpdated);

  try {
    await chrome.tabs.reload(tabId);
  } catch (_) {
    cleanup();
    setBatchTip('刷新标签页失败，请手动按 F5 刷新网页', 'error');
  }
}

// ==================== 岗位方案与筛选管理 ====================

function handlePresetChange() {
  activePresetId = presetSelect.value;
  const preset = getActivePreset();
  if (!preset) return;
  applyPresetToInputs(preset);
  const config = syncConfigToStorage();
  recalculatePoolScores(config.goodKeywords, config.badKeywords);
  renderList();
  triggerScan(false);
  setBatchTip(`已切换岗位：${preset.name}`, 'success');
}

function handleAddPreset() {
  const name = prompt('请输入新岗位方案名称（例如：测试工程师）：');
  if (!name || !name.trim()) return;
  const trimmed = name.trim();
  const newPreset = {
    id: `preset_${Date.now()}`,
    name: trimmed,
    goodKeywords: parseKeywords(goodInput.value),
    badKeywords: parseKeywords(badInput.value)
  };
  jdPresets.push(newPreset);
  activePresetId = newPreset.id;
  renderPresetSelect();
  applyPresetToInputs(newPreset);
  syncConfigToStorage();
  setBatchTip(`已新建岗位方案：${trimmed}`, 'success');
}

function handleRenamePreset() {
  const active = getActivePreset();
  if (!active) return;
  const newName = prompt('请输入新的岗位方案名称：', active.name);
  if (!newName || !newName.trim()) return;
  active.name = newName.trim();
  renderPresetSelect();
  syncConfigToStorage();
  setBatchTip(`已重命名为：${active.name}`, 'success');
}

function handleDeletePreset() {
  if (jdPresets.length <= 1) return;
  const active = getActivePreset();
  if (!active) return;
  if (!confirm(`确定要删除岗位方案「${active.name}」吗？`)) return;
  jdPresets = jdPresets.filter(p => p.id !== active.id);
  activePresetId = jdPresets[0].id;
  renderPresetSelect();
  applyPresetToInputs(getActivePreset());
  const config = syncConfigToStorage();
  recalculatePoolScores(config.goodKeywords, config.badKeywords);
  renderList();
  triggerScan(false);
  setBatchTip(`已删除方案，当前：${getActivePreset().name}`);
}

function handleKeywordsChange() {
  const config = syncConfigToStorage();
  recalculatePoolScores(config.goodKeywords, config.badKeywords);
  renderList();
  triggerScan(false);
}

function handleMinScoreUpdate(rawValue, immediateSave = false) {
  const score = clampScore(rawValue);
  minScoreRange.value = String(score);
  minScoreInput.value = String(score);
  renderList();

  clearTimeout(minScoreSaveTimer);
  if (immediateSave) {
    chrome.storage.local.set({ minScore: score });
  } else {
    minScoreSaveTimer = setTimeout(() => {
      chrome.storage.local.set({ minScore: score });
    }, 200);
  }
}

function resetFilters() {
  filter985211.checked = false;
  filterUrgent.checked = false;
  filterNoBad.checked = false;
  filterHideIgnored.checked = false;
  filterStarOnly.checked = false;
  handleMinScoreUpdate(0, true);
}

function toggleCandidateMark(uid, markType) {
  if (candidateMarks[uid] === markType) {
    delete candidateMarks[uid];
  } else {
    candidateMarks[uid] = markType;
  }
  chrome.storage.local.set({ candidateMarks });
  renderList();
}

function clearPool() {
  if (candidatePool.length === 0) return;
  if (!confirm(`确定要清空当前已累计的 ${candidatePool.length} 位候选人及人工标记吗？`)) return;

  candidatePool = [];
  candidateMarks = {};
  lastScanDiagnostic = null;
  chrome.storage.local.set({ candidatePool: [], candidateMarks: {}, lastBatchMeta: null });
  setBatchTip('池子已清空');
  renderList();
}

function getFilteredCandidates() {
  let list = [...candidatePool];
  const minScore = clampScore(minScoreInput.value);

  if (filter985211.checked) {
    list = list.filter(c =>
      (c.educations || []).some(e => (e.schoolTag || '').includes('985') || (e.schoolTag || '').includes('211'))
    );
  }
  if (filterUrgent.checked) {
    list = list.filter(c =>
      (c.jobStatus || '').includes('急切') || (c.activeStatus || '').includes('刚刚') || (c.activeStatus || '').includes('今日')
    );
  }
  if (filterNoBad.checked) {
    list = list.filter(c => (c.matchedBad || []).length === 0);
  }
  if (filterHideIgnored.checked) {
    list = list.filter(c => candidateMarks[c.uid] !== 'ignore');
  }
  if (filterStarOnly.checked) {
    list = list.filter(c => candidateMarks[c.uid] === 'star');
  }
  if (minScore > 0) {
    list = list.filter(c => (c.score || 0) >= minScore);
  }
  if (sortByScore.checked) {
    list.sort((a, b) => {
      const diff = (b.score || 0) - (a.score || 0);
      if (diff !== 0) return diff;
      const aStar = candidateMarks[a.uid] === 'star' ? 1 : 0;
      const bStar = candidateMarks[b.uid] === 'star' ? 1 : 0;
      return bStar - aStar;
    });
  }
  return list;
}

// ==================== 列表渲染（事件委托） ====================

function renderList() {
  const visible = getFilteredCandidates();
  const starredCount = candidatePool.filter(c => candidateMarks[c.uid] === 'star').length;
  statsText.innerHTML =
    `累计: <span class="stats-highlight">${candidatePool.length}</span> · ` +
    `显示: <span class="stats-highlight">${visible.length}</span> · ` +
    `⭐ <span class="stats-star">${starredCount}</span>`;

  if (visible.length === 0) {
    if (candidatePool.length > 0) {
      listContainer.innerHTML = `
        <div class="empty-state">
          人才池已有 <b>${candidatePool.length}</b> 人，但全部被当前筛选条件过滤。<br/>
          可调低最低分或取消部分勾选查看。
          <div class="empty-actions">
            <button id="btnResetFilters" class="btn-outline btn-xs">一键重置筛选条件</button>
          </div>
        </div>
      `;
    } else {
      const diag = lastScanDiagnostic;
      const diagHtml = diag
        ? `<div style="margin-top:6px;color:${diag.tone === 'error' ? '#b91c1c' : '#b45309'};font-weight:600;">诊断：${escapeHtml(diag.message)}</div>`
        : '';
      const reloadBtnHtml = diag?.canReloadTab && diag?.tabId
        ? `<div class="empty-actions"><button id="btnReloadTabRescan" class="btn-primary btn-xs" data-tab-id="${diag.tabId}">刷新 51job 网页并采集</button></div>`
        : '';
      listContainer.innerHTML = `
        <div class="empty-state">
          人才池暂无数据。<br/>
          请在前程无忧“人才搜索”列表页点击上方<b>「采集本页」</b>，或直接翻页自动入池。
          ${diagHtml}
          ${reloadBtnHtml}
        </div>
      `;
    }
    return;
  }

  listContainer.innerHTML = visible.map(c => {
    const mark = candidateMarks[c.uid] || '';
    const cardStateClass = mark === 'star' ? 'is-starred' : (mark === 'ignore' ? 'is-ignored' : '');
    const scoreClass = (c.matchedBad || []).length > 0 ? 'bad' : (c.score >= 75 ? 'high' : '');
    const topEdu = (c.educations || [])[0];
    const eduHtml = topEdu
      ? `<div class="edu-line">🎓 <b>${escapeHtml(topEdu.school)}</b> ${topEdu.schoolTag ? `<span class="tag tag-211">${escapeHtml(topEdu.schoolTag)}</span>` : ''} · ${escapeHtml(topEdu.major)} (${escapeHtml(topEdu.time)})</div>`
      : '';

    const worksHtml = (c.works || []).slice(0, 2).map(w =>
      `<div class="work-line">💼 ${escapeHtml(w.company)} · <b>${escapeHtml(w.job)}</b> ${w.workType ? `[${escapeHtml(w.workType)}]` : ''} (${escapeHtml(w.time)})</div>`
    ).join('');

    const expectHtml = c.expectation
      ? `<div class="expect-line">🎯 ${escapeHtml(c.expectation)}</div>`
      : '';

    const skillTags = Array.isArray(c.skillTags) ? c.skillTags : [];
    const skillsHtml = skillTags.length > 0
      ? `<div class="skill-tags">${skillTags.map(t => `<span class="skill-pill">${escapeHtml(t)}</span>`).join('')}</div>`
      : '';

    const encodedUid = encodeURIComponent(c.uid);

    return `
      <div class="card ${cardStateClass}">
        <div class="card-top">
          <div class="card-name">
            <span class="card-name-link" data-uid="${encodedUid}" title="点击定位并打开简历详情">${escapeHtml(c.name)}</span>
            <span class="tag tag-score ${scoreClass}">${c.score}分</span>
            ${c.jobStatus ? `<span class="tag tag-urgent">${escapeHtml(c.jobStatus)}</span>` : ''}
            ${c.contactStatus ? `<span class="tag tag-status">${escapeHtml(c.contactStatus)}</span>` : ''}
          </div>
          <div class="card-actions">
            <button class="mark-btn ${mark === 'star' ? 'active-star' : ''}" data-action="star" data-uid="${encodedUid}" title="标记为重点意向">⭐</button>
            <button class="mark-btn ${mark === 'ignore' ? 'active-ignore' : ''}" data-action="ignore" data-uid="${encodedUid}" title="标记为忽略">✕</button>
            <button class="btn-outline btn-xs locate-btn" data-uid="${encodedUid}" title="滚回该候选人位置并高亮">定位</button>
            <button class="btn-primary btn-xs open-resume-btn" data-uid="${encodedUid}" title="定位并模拟点击打开简历详情">看简历</button>
          </div>
        </div>
        <div class="meta-line">${escapeHtml(c.metaSummary)} ${c.activeStatus ? `· 🟢 ${escapeHtml(c.activeStatus)}` : ''}</div>
        ${expectHtml}
        ${eduHtml}
        ${worksHtml}
        ${skillsHtml}
        ${(c.matchedGood || []).length ? `<div class="kw-hit">命中加分项：${escapeHtml(c.matchedGood.join('、'))}</div>` : ''}
        ${(c.matchedBad || []).length ? `<div class="kw-bad">⚠️ 命中排除项：${escapeHtml(c.matchedBad.join('、'))}</div>` : ''}
      </div>
    `;
  }).join('');
}

// 单一事件委托处理列表内所有点击，避免每次渲染重复绑定大量监听器
listContainer.addEventListener('click', (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;

  const resetBtn = target.closest('#btnResetFilters');
  if (resetBtn) {
    resetFilters();
    return;
  }

  const reloadBtn = target.closest('#btnReloadTabRescan');
  if (reloadBtn) {
    const tabId = Number(reloadBtn.getAttribute('data-tab-id'));
    if (tabId) reloadTabAndRescan(tabId);
    return;
  }

  const markBtn = target.closest('.mark-btn');
  if (markBtn) {
    const uid = decodeURIComponent(markBtn.getAttribute('data-uid') || '');
    const action = markBtn.getAttribute('data-action');
    if (uid && action) toggleCandidateMark(uid, action);
    return;
  }

  const locateBtn = target.closest('.locate-btn');
  if (locateBtn) {
    const uid = decodeURIComponent(locateBtn.getAttribute('data-uid') || '');
    if (uid) locateCandidateInPage(uid, false);
    return;
  }

  const openEl = target.closest('.open-resume-btn, .card-name-link');
  if (openEl) {
    const uid = decodeURIComponent(openEl.getAttribute('data-uid') || '');
    if (uid) locateCandidateInPage(uid, true);
  }
});

// ==================== 定位与打开简历详情 ====================

async function executeLocateInTab(tabId, payload) {
  const exec = await invokePageAction(tabId, '__RINO_LOCATE_CARD__', payload);
  if (!exec.ok) return { ok: false, error: exec.error };

  const matched = exec.results.find(r => r && r.success);
  if (matched) return { ok: true, response: matched };

  const totalCardsOnPage = exec.results.reduce((sum, r) => sum + (r.totalCardsOnPage || 0), 0);
  const firstErr = exec.results.find(r => r?.error)?.error || '';
  return {
    ok: true,
    response: {
      success: false,
      opened: false,
      totalCardsOnPage,
      error: firstErr
    }
  };
}

async function locateCandidateInPage(uid, openResume) {
  const candidate = candidatePool.find(c => c.uid === uid);
  if (!candidate) return;

  const { tab } = await getTarget51JobTab();
  if (!tab) {
    setBatchTip('未检测到前程无忧标签页', 'warn');
    return;
  }

  setBatchTip(`⏳ 正在定位「${candidate.name}」...`);

  const payload = {
    type: 'LOCATE_OR_OPEN_CARD',
    uid,
    openResume: !!openResume,
    candidate: {
      uid: candidate.uid,
      platformId: candidate.platformId || '',
      name: candidate.name,
      metaSummary: candidate.metaSummary || '',
      firstCompany: (candidate.works || [])[0]?.company || '',
      firstJob: (candidate.works || [])[0]?.job || '',
      firstSchool: (candidate.educations || [])[0]?.school || '',
      firstMajor: (candidate.educations || [])[0]?.major || '',
      works: (candidate.works || []).slice(0, 3),
      educations: (candidate.educations || []).slice(0, 2),
      scrollMeta: candidate.scrollMeta || null
    }
  };

  let res = await executeLocateInTab(tab.id, payload);

  // 若当前激活的 51job 标签页正好是简历详情页（0 张搜索卡片），尝试切换回同浏览器的其他 51job 搜索页标签
  if (res.ok && res.response && !res.response.success && res.response.totalCardsOnPage === 0) {
    const allJobTabs = await chrome.tabs.query({ url: '*://*.51job.com/*' });
    for (const otherTab of allJobTabs) {
      if (otherTab.id === tab.id) continue;
      const otherRes = await executeLocateInTab(otherTab.id, payload);
      if (otherRes.ok && otherRes.response && otherRes.response.success) {
        res = otherRes;
        await chrome.tabs.update(otherTab.id, { active: true });
        break;
      }
    }
  }

  if (!res.ok) {
    const probe = await probeTabDom(tab.id);
    const totalCards = Array.isArray(probe) ? probe.reduce((s, p) => s + (p.cardCount || 0), 0) : '?';
    setBatchTip(`⚠️ 定位通信失败（${res.error || '未知错误'}，页面卡片=${totalCards}），请刷新 51job 网页后重试`, 'error');
    return;
  }

  if (!res.response?.success) {
    const count = res.response?.totalCardsOnPage ?? 0;
    const errText = res.response?.error ? `，异常：${res.response.error}` : '';
    setBatchTip(
      count === 0
        ? `⚠️ 当前标签页未检测到搜索卡片（0 张），请切回「人才搜索」列表页后再试${errText}`
        : `⚠️ 当前页共有 ${count} 张卡片，但未匹配到「${candidate.name}」（请点一次「采集本页」同步最新列表）${errText}`,
      'warn'
    );
    return;
  }

  if (openResume) {
    setBatchTip(
      res.response.opened
        ? `✅ 已定位「${candidate.name}」并打开简历详情`
        : `✅ 已定位「${candidate.name}」，但未找到姓名点击入口`,
      res.response.opened ? 'success' : 'warn'
    );
  } else {
    setBatchTip(`✅ 已定位「${candidate.name}」并高亮聊天按钮`, 'success');
  }
}

// ==================== CSV 导出 ====================

function exportToCSV() {
  const scope = exportScope.value;
  let targetList = [];
  if (scope === 'starred') {
    targetList = candidatePool.filter(c => candidateMarks[c.uid] === 'star');
    if (sortByScore.checked) {
      targetList.sort((a, b) => (b.score || 0) - (a.score || 0));
    }
  } else {
    targetList = getFilteredCandidates();
  }

  if (targetList.length === 0) {
    alert(scope === 'starred'
      ? '当前还没有标记为「⭐ 重点意向」的候选人。'
      : '当前没有可导出的候选人数据。');
    return;
  }

  const headers = [
    '人工标记', '匹配分', '姓名', '投递/沟通状态', '求职状态', '活跃度',
    '求职意向与期望薪资', '年龄', '工作年限', '学历', '现居地',
    '毕业院校', '院校标签', '专业', '最近公司', '最近岗位', '最近在职时间',
    '上一段经历', '技能/匹配标签', '命中加分关键词', '命中预警词', '精选人才', '附件简历'
  ];

  const escapeCSV = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;

  const rows = targetList.map(c => {
    const mark = candidateMarks[c.uid] || '';
    const markLabel = mark === 'star' ? '重点意向' : (mark === 'ignore' ? '已忽略' : '');
    const edu = (c.educations || [])[0] || {};
    const w1 = (c.works || [])[0] || {};
    const w2 = (c.works || [])[1] || {};
    const w2Str = w2.company ? `${w2.company} - ${w2.job} (${w2.time})` : '';

    return [
      markLabel,
      c.score,
      c.name,
      c.contactStatus || '',
      c.jobStatus || '',
      c.activeStatus || '',
      c.expectation || '',
      c.age || '',
      c.experience || '',
      c.degree || '',
      c.address || '',
      edu.school || '',
      edu.schoolTag || '',
      edu.major || '',
      w1.company || '',
      w1.job || '',
      w1.time || '',
      w2Str,
      (c.skillTags || []).join(' / '),
      (c.matchedGood || []).join('/'),
      (c.matchedBad || []).join('/'),
      c.isSelected ? '是' : '否',
      c.hasAttachment ? '有' : '无'
    ].map(escapeCSV).join(',');
  });

  const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const presetName = (getActivePreset()?.name || '默认岗位').replace(/[\\/:*?"<>|]/g, '_');
  const scopeLabel = scope === 'starred' ? '重点意向' : '筛选名单';
  const dateStr = getLocalDateString();

  const a = document.createElement('a');
  a.href = url;
  a.download = `前程无忧_${presetName}_${scopeLabel}_${targetList.length}人_${dateStr}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ==================== 全局事件绑定 ====================

guideBox.addEventListener('toggle', () => {
  chrome.storage.local.set({ guideOpen: guideBox.open });
});

btnScan.addEventListener('click', () => triggerScan(true));
document.getElementById('btnExport').addEventListener('click', exportToCSV);
document.getElementById('btnClear').addEventListener('click', clearPool);

presetSelect.addEventListener('change', handlePresetChange);
btnAddPreset.addEventListener('click', handleAddPreset);
btnRenamePreset.addEventListener('click', handleRenamePreset);
btnDeletePreset.addEventListener('click', handleDeletePreset);

autoCollectToggle.addEventListener('change', syncConfigToStorage);
[goodInput, badInput].forEach(el => el.addEventListener('change', handleKeywordsChange));

[filter985211, filterUrgent, filterNoBad, filterHideIgnored, filterStarOnly, sortByScore].forEach(
  el => el.addEventListener('change', renderList)
);

minScoreRange.addEventListener('input', (e) => handleMinScoreUpdate(e.target.value, false));
minScoreRange.addEventListener('change', (e) => handleMinScoreUpdate(e.target.value, true));
minScoreInput.addEventListener('change', (e) => handleMinScoreUpdate(e.target.value, true));
