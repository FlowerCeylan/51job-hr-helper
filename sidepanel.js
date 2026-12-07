let candidatePool = [];
let jdPresets = [];
let activePresetId = '';
let candidateMarks = {}; // { [uid]: 'star' | 'ignore' }
let lastScanDiagnostic = null; // { message, tone, tabId, canReloadTab }

const DEFAULT_PRESETS = [
  {
    id: 'preset_process',
    name: '工艺工程师',
    goodKeywords: ['高分子', '材料', '发泡', '化工', '工艺', '211', '985'],
    badKeywords: ['外包', '销售', '保险']
  },
  {
    id: 'preset_rd',
    name: '研发工程师',
    goodKeywords: ['研发', '配方', '高分子', '硕士', '博士', '专利', '实验', '211', '985'],
    badKeywords: ['外包', '销售', '保险', '客服']
  },
  {
    id: 'preset_qa',
    name: '质量管理',
    goodKeywords: ['质量', '品质', 'QA', 'QC', 'IATF16949', 'ISO9001', '体系', '8D', 'SPC'],
    badKeywords: ['外包', '销售', '保险']
  }
];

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

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseKeywords(str) {
  return String(str || '')
    .split(/[,，]/)
    .map(s => s.trim())
    .filter(Boolean);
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

function clampScore(val) {
  const n = Number(val);
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function sendTabMessage(tabId, payload) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, payload, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve({ ok: true, response });
      }
    });
  });
}

// 获取目标 51job 标签页（优先当前窗口激活页，其次查找已打开的 51job 标签页）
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

async function probeTabDom(tabId) {
  if (!chrome.scripting) return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => ({
        url: location.href,
        isTop: window === window.top,
        cardCount: document.querySelectorAll('.info_content').length,
        iframeCount: document.querySelectorAll('iframe').length,
        hasLegacyRinoId: !!document.querySelector('[data-rino-id]'),
        hasRinoUid: !!document.querySelector('[data-rino-uid]'),
        activeRuntime: window.__RINO_HR_HELPER_ACTIVE__ || ''
      })
    });
    return Array.isArray(results) ? results.map(r => r.result).filter(Boolean) : null;
  } catch (_) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        func: () => ({
          url: location.href,
          isTop: true,
          cardCount: document.querySelectorAll('.info_content').length,
          iframeCount: document.querySelectorAll('iframe').length,
          hasLegacyRinoId: !!document.querySelector('[data-rino-id]'),
          hasRinoUid: !!document.querySelector('[data-rino-uid]'),
          activeRuntime: window.__RINO_HR_HELPER_ACTIVE__ || ''
        })
      });
      return Array.isArray(results) ? results.map(r => r.result).filter(Boolean) : null;
    } catch (err) {
      return { error: err?.message || String(err) };
    }
  }
}

// 发送消息给页面脚本；若通信失败（如扩展重载后旧页面失联），自动注入 content.js 并重试
async function sendMessageWithAutoInject(tabId, payload) {
  const firstTry = await sendTabMessage(tabId, payload);
  if (firstTry.ok) return firstTry;

  if (!chrome.scripting) {
    return firstTry;
  }

  let injectError = '';
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content.js']
    });
  } catch (errAll) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        files: ['content.js']
      });
    } catch (errTop) {
      injectError = errTop?.message || errAll?.message || '';
    }
  }

  if (injectError) {
    return { ok: false, error: injectError || firstTry.error };
  }

  await new Promise(r => setTimeout(r, 150));
  return await sendTabMessage(tabId, payload);
}

// 切换岗位或修改关键词后，同步重算人才池中已采集候选人的匹配分
function recalculatePoolScores(goodKeywords, badKeywords) {
  if (candidatePool.length === 0) return;
  const cleanGood = goodKeywords.map(k => k.trim()).filter(Boolean);
  const cleanBad = badKeywords.map(k => k.trim()).filter(Boolean);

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

    let score = 60 + matchedGood.length * 10 - matchedBad.length * 25;
    if (c.isSelected) score += 5;
    if ((c.jobStatus || '').includes('急切')) score += 5;
    if ((c.educations || []).some(e =>
      (e.schoolTag || '').includes('985') ||
      (e.schoolTag || '').includes('211') ||
      (e.schoolTag || '').includes('双一流')
    )) {
      score += 8;
    }
    score = Math.max(0, Math.min(100, score));

    return { ...c, matchedGood, matchedBad, score };
  });

  chrome.storage.local.set({ candidatePool });
}

// 初始化加载配置、多岗位预设、说明书折叠状态、人工标记与人才池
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

// 监听 storage 变化，自动同步刷新侧边栏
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

// 主动触发当前页扫描（支持失联自动重注入与完整状态诊断）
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

    const result = await sendMessageWithAutoInject(tab.id, { type: 'SCAN_PAGE', config });
    if (!result.ok) {
      const probe = await probeTabDom(tab.id);
      let detailMsg = `无法连接页面脚本（${result.error || '通信失败'}），请刷新前程无忧网页后重试`;
      if (Array.isArray(probe)) {
        const legacyHit = probe.some(p => p.hasLegacyRinoId);
        const totalCards = probe.reduce((sum, p) => sum + (p.cardCount || 0), 0);
        if (legacyHit) {
          detailMsg = `检测到旧版残留标记（页面共 ${totalCards} 张卡片），请点击下方按钮刷新 51job 网页后再采集`;
        } else if (totalCards > 0) {
          detailMsg = `页面检测到 ${totalCards} 张卡片但脚本通信受阻，请刷新 51job 网页后重试`;
        }
      }
      lastScanDiagnostic = { message: detailMsg, tone: 'error', tabId: tab.id, canReloadTab: true };
      setBatchTip(detailMsg, 'error');
      if (candidatePool.length === 0) renderList();
      return;
    }

    const resp = result.response;
    if (!resp) {
      const msg = '页面未返回采集结果，请点击下方按钮刷新前程无忧网页后重试';
      lastScanDiagnostic = { message: msg, tone: 'error', tabId: tab.id, canReloadTab: true };
      setBatchTip(msg, 'error');
      if (candidatePool.length === 0) renderList();
      return;
    }
    if (resp.error) {
      const msg = `采集异常：${resp.error}`;
      lastScanDiagnostic = { message: msg, tone: 'error', tabId: tab.id, canReloadTab: true };
      setBatchTip(msg, 'error');
      if (candidatePool.length === 0) renderList();
      return;
    }

    if (resp.count === 0) {
      const probe = await probeTabDom(tab.id);
      let msg = '本页未检测到候选人卡片（请确认位于“人才搜索”列表页且列表已加载）';
      let canReload = false;
      if (Array.isArray(probe)) {
        const totalCards = probe.reduce((sum, p) => sum + (p.cardCount || 0), 0);
        const hasLegacy = probe.some(p => p.hasLegacyRinoId);
        if (totalCards > 0) {
          msg = `在子页面检测到 ${totalCards} 张卡片但未同步成功${hasLegacy ? '（含旧版残留标记）' : ''}，请点击下方按钮刷新 51job 网页后重试`;
          canReload = true;
        }
      }
      lastScanDiagnostic = { message: msg, tone: 'warn', tabId: tab.id, canReloadTab: canReload };
      setBatchTip(msg, 'warn');
      if (candidatePool.length === 0) renderList();
      return;
    }

    lastScanDiagnostic = null;

    // 主动同步读取一次 storage，确保即使未触发 onChanged 也能立刻展示最新池子
    chrome.storage.local.get(['candidatePool'], (res) => {
      if (Array.isArray(res.candidatePool)) {
        candidatePool = res.candidatePool;
        renderList();
      }
    });

    const added = resp.addedCount || 0;
    setBatchTip(
      added > 0
        ? `✨ 采集完成：新增 +${added} 人（本页 ${resp.count} 人）`
        : `采集完成：本页 ${resp.count} 人均已在池中（已刷新打分）`,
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
  await chrome.tabs.reload(tabId);
  const onUpdated = (updatedId, info) => {
    if (updatedId === tabId && info.status === 'complete') {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      setTimeout(() => triggerScan(true), 1200);
    }
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
}

// 切换岗位方案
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

function handleMinScoreUpdate(rawValue) {
  const score = clampScore(rawValue);
  minScoreRange.value = String(score);
  minScoreInput.value = String(score);
  chrome.storage.local.set({ minScore: score });
  renderList();
}

function resetFilters() {
  filter985211.checked = false;
  filterUrgent.checked = false;
  filterNoBad.checked = false;
  filterHideIgnored.checked = false;
  filterStarOnly.checked = false;
  handleMinScoreUpdate(0);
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

// 清空累加池
function clearPool() {
  if (candidatePool.length === 0) return;
  if (!confirm(`确定要清空当前已累计的 ${candidatePool.length} 位候选人及人工标记吗？`)) return;

  candidatePool = [];
  candidateMarks = {};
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
      const resetBtn = document.getElementById('btnResetFilters');
      if (resetBtn) resetBtn.addEventListener('click', resetFilters);
    } else {
      const diag = lastScanDiagnostic;
      const diagHtml = diag
        ? `<div style="margin-top:6px;color:${diag.tone === 'error' ? '#b91c1c' : '#b45309'};font-weight:600;">诊断：${escapeHtml(diag.message)}</div>`
        : '';
      const reloadBtnHtml = diag?.canReloadTab && diag?.tabId
        ? `<div class="empty-actions"><button id="btnReloadTabRescan" class="btn-primary btn-xs">刷新 51job 网页并采集</button></div>`
        : '';
      listContainer.innerHTML = `
        <div class="empty-state">
          人才池暂无数据。<br/>
          请在前程无忧“人才搜索”列表页点击上方<b>「采集本页」</b>，或直接翻页自动入池。
          ${diagHtml}
          ${reloadBtnHtml}
        </div>
      `;
      const reloadBtn = document.getElementById('btnReloadTabRescan');
      if (reloadBtn && diag?.tabId) {
        reloadBtn.addEventListener('click', () => reloadTabAndRescan(diag.tabId));
      }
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
            <span>${escapeHtml(c.name)}</span>
            <span class="tag tag-score ${scoreClass}">${c.score}分</span>
            ${c.jobStatus ? `<span class="tag tag-urgent">${escapeHtml(c.jobStatus)}</span>` : ''}
            ${c.contactStatus ? `<span class="tag tag-status">${escapeHtml(c.contactStatus)}</span>` : ''}
          </div>
          <div class="card-actions">
            <button class="mark-btn ${mark === 'star' ? 'active-star' : ''}" data-action="star" data-uid="${encodedUid}" title="标记为重点意向">⭐</button>
            <button class="mark-btn ${mark === 'ignore' ? 'active-ignore' : ''}" data-action="ignore" data-uid="${encodedUid}" title="标记为忽略">✕</button>
            <button class="btn-outline btn-xs locate-btn" data-uid="${encodedUid}">定位</button>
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

  listContainer.querySelectorAll('.mark-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const uid = decodeURIComponent(btn.getAttribute('data-uid'));
      const action = btn.getAttribute('data-action');
      toggleCandidateMark(uid, action);
    });
  });

  listContainer.querySelectorAll('.locate-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const uid = decodeURIComponent(btn.getAttribute('data-uid'));
      const { tab } = await getTarget51JobTab();
      if (tab) {
        const res = await sendMessageWithAutoInject(tab.id, { type: 'SCROLL_TO_CARD', uid });
        if (!res.ok || !res.response || !res.response.success) {
          setBatchTip('该候选人不在当前展示页', 'warn');
        }
      }
    });
  });
}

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
  const dateStr = new Date().toISOString().slice(0, 10);

  const a = document.createElement('a');
  a.href = url;
  a.download = `前程无忧_${presetName}_${scopeLabel}_${targetList.length}人_${dateStr}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// 事件绑定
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

minScoreRange.addEventListener('input', (e) => handleMinScoreUpdate(e.target.value));
minScoreInput.addEventListener('change', (e) => handleMinScoreUpdate(e.target.value));
