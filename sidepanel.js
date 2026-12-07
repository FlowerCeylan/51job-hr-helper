let candidatePool = [];

const goodInput = document.getElementById('goodInput');
const badInput = document.getElementById('badInput');
const autoCollectToggle = document.getElementById('autoCollectToggle');
const filter985211 = document.getElementById('filter985211');
const filterUrgent = document.getElementById('filterUrgent');
const filterNoBad = document.getElementById('filterNoBad');
const sortByScore = document.getElementById('sortByScore');
const listContainer = document.getElementById('candidateList');
const statsText = document.getElementById('statsText');
const batchTip = document.getElementById('batchTip');

// 初始化加载配置和已保存的人才池
chrome.storage.local.get(['goodKeywords', 'badKeywords', 'autoCollect', 'candidatePool'], (res) => {
  const defaultGood = ['高分子', '材料', '发泡', '化工', '工艺', '211', '985'];
  const defaultBad = ['外包', '销售', '保险'];
  goodInput.value = (res.goodKeywords || defaultGood).join(', ');
  badInput.value = (res.badKeywords || defaultBad).join(', ');
  autoCollectToggle.checked = typeof res.autoCollect === 'boolean' ? res.autoCollect : true;
  candidatePool = res.candidatePool || [];

  renderList();
  triggerScan();
});

function getConfigFromUI() {
  const goodKeywords = goodInput.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const badKeywords = badInput.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const autoCollect = autoCollectToggle.checked;
  chrome.storage.local.set({ goodKeywords, badKeywords, autoCollect });
  return { goodKeywords, badKeywords, autoCollect };
}

// 合并新抓取的候选人并自动去重
function mergeCandidates(newBatch) {
  if (!Array.isArray(newBatch) || newBatch.length === 0) return;

  const beforeCount = candidatePool.length;
  const poolMap = new Map(candidatePool.map(item => [item.uid, item]));

  newBatch.forEach(item => {
    poolMap.set(item.uid, item);
  });

  candidatePool = Array.from(poolMap.values());
  const addedCount = candidatePool.length - beforeCount;

  chrome.storage.local.set({ candidatePool });
  batchTip.textContent = addedCount > 0
    ? `✨ 新增 +${addedCount} 人（本页 ${newBatch.length} 人）`
    : `已去重（本页 ${newBatch.length} 人均在池中）`;

  renderList();
}

// 主动触发当前页扫描
async function triggerScan() {
  const config = getConfigFromUI();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !tab.url.includes('51job.com')) {
    batchTip.textContent = '未检测到前程无忧页面';
    return;
  }

  chrome.tabs.sendMessage(tab.id, { type: 'SCAN_PAGE', config }, (response) => {
    if (chrome.runtime.lastError) {
      batchTip.textContent = '请先刷新前程无忧网页';
      return;
    }
    if (response && response.candidates) {
      mergeCandidates(response.candidates);
    }
  });
}

// 清空累加池
function clearPool() {
  if (candidatePool.length === 0) return;
  if (!confirm(`确定要清空当前已累计的 ${candidatePool.length} 位候选人吗？`)) return;

  candidatePool = [];
  chrome.storage.local.set({ candidatePool: [] });
  batchTip.textContent = '池子已清空';
  renderList();
}

// 接收 content.js 翻页自动推送过来的新数据
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'AUTO_COLLECTED_BATCH' && msg.candidates) {
    mergeCandidates(msg.candidates);
  }
});

// 同步通知当前页是否开启自动采集
autoCollectToggle.addEventListener('change', async () => {
  const config = getConfigFromUI();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url && tab.url.includes('51job.com')) {
    chrome.tabs.sendMessage(tab.id, { type: 'UPDATE_CONFIG', config }).catch(() => {});
  }
});

function getFilteredCandidates() {
  let list = [...candidatePool];

  if (filter985211.checked) {
    list = list.filter(c =>
      c.educations.some(e => e.schoolTag.includes('985') || e.schoolTag.includes('211'))
    );
  }
  if (filterUrgent.checked) {
    list = list.filter(c =>
      c.jobStatus.includes('急切') || c.activeStatus.includes('刚刚') || c.activeStatus.includes('今日')
    );
  }
  if (filterNoBad.checked) {
    list = list.filter(c => c.matchedBad.length === 0);
  }
  if (sortByScore.checked) {
    list.sort((a, b) => b.score - a.score);
  }
  return list;
}

function renderList() {
  const visible = getFilteredCandidates();
  statsText.innerHTML = `累计去重: <span class="stats-highlight">${candidatePool.length}</span> 人 · 筛选显示: <span class="stats-highlight">${visible.length}</span> 人`;

  if (visible.length === 0) {
    listContainer.innerHTML = `<div class="empty-state">暂无符合当前条件的候选人，<br/>尝试在左侧翻页或调整过滤条件。</div>`;
    return;
  }

  listContainer.innerHTML = visible.map(c => {
    const scoreClass = c.matchedBad.length > 0 ? 'bad' : (c.score >= 75 ? 'high' : '');
    const topEdu = c.educations[0];
    const eduHtml = topEdu
      ? `<div class="edu-line">🎓 <b>${topEdu.school}</b> ${topEdu.schoolTag ? `<span class="tag tag-211">${topEdu.schoolTag}</span>` : ''} · ${topEdu.major} (${topEdu.time})</div>`
      : '';

    const worksHtml = c.works.slice(0, 2).map(w =>
      `<div class="work-line">💼 ${w.company} · <b>${w.job}</b> ${w.workType ? `[${w.workType}]` : ''} (${w.time})</div>`
    ).join('');

    return `
      <div class="card">
        <div class="card-top">
          <div class="card-name">
            <span>${c.name}</span>
            <span class="tag tag-score ${scoreClass}">${c.score}分</span>
            ${c.jobStatus ? `<span class="tag tag-urgent">${c.jobStatus}</span>` : ''}
          </div>
          <button class="btn-outline locate-btn" data-uid="${encodeURIComponent(c.uid)}">定位当前页</button>
        </div>
        <div class="meta-line">${c.metaSummary} ${c.activeStatus ? `· 🟢 ${c.activeStatus}` : ''}</div>
        ${eduHtml}
        ${worksHtml}
        ${c.matchedGood.length ? `<div class="kw-hit">命中加分项：${c.matchedGood.join('、')}</div>` : ''}
        ${c.matchedBad.length ? `<div class="kw-bad">⚠️ 命中排除项：${c.matchedBad.join('、')}</div>` : ''}
      </div>
    `;
  }).join('');

  // 绑定定位事件（仅当候选人在当前浏览的这一页时可定位）
  document.querySelectorAll('.locate-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const uid = decodeURIComponent(btn.getAttribute('data-uid'));
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        chrome.tabs.sendMessage(tab.id, { type: 'SCROLL_TO_CARD', uid }, (res) => {
          if (!res || !res.success) {
            batchTip.textContent = '该候选人不在当前展示页';
          }
        });
      }
    });
  });
}

// 导出当前筛选结果为 CSV
function exportToCSV() {
  const visible = getFilteredCandidates();
  if (visible.length === 0) {
    alert('当前没有可导出的候选人数据。');
    return;
  }

  const headers = [
    '匹配分', '姓名', '求职状态', '活跃度', '年龄', '工作年限', '学历', '现居地',
    '毕业院校', '院校标签', '专业', '最近公司', '最近岗位', '最近在职时间',
    '上一段经历', '命中加分关键词', '命中预警词', '精选人才', '附件简历'
  ];

  const escapeCSV = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;

  const rows = visible.map(c => {
    const edu = c.educations[0] || {};
    const w1 = c.works[0] || {};
    const w2 = c.works[1] || {};
    const w2Str = w2.company ? `${w2.company} - ${w2.job} (${w2.time})` : '';

    return [
      c.score,
      c.name,
      c.jobStatus,
      c.activeStatus,
      c.age,
      c.experience,
      c.degree,
      c.address,
      edu.school || '',
      edu.schoolTag || '',
      edu.major || '',
      w1.company || '',
      w1.job || '',
      w1.time || '',
      w2Str,
      c.matchedGood.join('/'),
      c.matchedBad.join('/'),
      c.isSelected ? '是' : '否',
      c.hasAttachment ? '有' : '无'
    ].map(escapeCSV).join(',');
  });

  const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `前程无忧跨页初筛名单_${visible.length}人_${dateStr}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// 事件绑定
document.getElementById('btnScan').addEventListener('click', triggerScan);
document.getElementById('btnExport').addEventListener('click', exportToCSV);
document.getElementById('btnClear').addEventListener('click', clearPool);
[goodInput, badInput].forEach(el => el.addEventListener('change', triggerScan));
[filter985211, filterUrgent, filterNoBad, sortByScore].forEach(el => el.addEventListener('change', renderList));