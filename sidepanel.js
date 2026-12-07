let allCandidates = [];

const goodInput = document.getElementById('goodInput');
const badInput = document.getElementById('badInput');
const filter985211 = document.getElementById('filter985211');
const filterUrgent = document.getElementById('filterUrgent');
const filterNoBad = document.getElementById('filterNoBad');
const sortByScore = document.getElementById('sortByScore');
const listContainer = document.getElementById('candidateList');
const statsText = document.getElementById('statsText');

// 初始化加载配置
chrome.storage.local.get(['goodKeywords', 'badKeywords'], (res) => {
  const defaultGood = ['高分子', '材料', '发泡', '化工', '工艺', '211', '985'];
  const defaultBad = ['外包', '销售', '保险'];
  goodInput.value = (res.goodKeywords || defaultGood).join(', ');
  badInput.value = (res.badKeywords || defaultBad).join(', ');
  triggerScan();
});

function getConfigFromUI() {
  const goodKeywords = goodInput.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const badKeywords = badInput.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  chrome.storage.local.set({ goodKeywords, badKeywords });
  return { goodKeywords, badKeywords };
}

async function triggerScan() {
  const config = getConfigFromUI();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !tab.url.includes('51job.com')) {
    statsText.textContent = '未检测到前程无忧页面';
    return;
  }

  chrome.tabs.sendMessage(tab.id, { type: 'SCAN_PAGE', config }, (response) => {
    if (chrome.runtime.lastError) {
      statsText.textContent = '请先刷新一下前程无忧网页再试';
      return;
    }
    if (response && response.candidates) {
      allCandidates = response.candidates;
      renderList();
    }
  });
}

function getFilteredCandidates() {
  let list = [...allCandidates];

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
  statsText.textContent = `当前页共 ${allCandidates.length} 人 · 符合筛选 ${visible.length} 人`;

  if (visible.length === 0) {
    listContainer.innerHTML = `<div class="empty-state">当前筛选条件下暂无匹配的候选人</div>`;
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
          <button class="btn-outline locate-btn" data-id="${c.cardId}">定位卡片</button>
        </div>
        <div class="meta-line">${c.metaSummary} ${c.activeStatus ? `· 🟢 ${c.activeStatus}` : ''}</div>
        ${eduHtml}
        ${worksHtml}
        ${c.matchedGood.length ? `<div class="kw-hit">命中加分项：${c.matchedGood.join('、')}</div>` : ''}
        ${c.matchedBad.length ? `<div class="kw-bad">⚠️ 命中排除项：${c.matchedBad.join('、')}</div>` : ''}
      </div>
    `;
  }).join('');

  // 绑定定位事件
  document.querySelectorAll('.locate-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const cardId = btn.getAttribute('data-id');
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        chrome.tabs.sendMessage(tab.id, { type: 'SCROLL_TO_CARD', cardId });
      }
    });
  });
}

// 导出当前筛选结果为 CSV（带 UTF-8 BOM，Excel/WPS/飞书多维表格直接打开无乱码）
function exportToCSV() {
  const visible = getFilteredCandidates();
  if (visible.length === 0) {
    alert('当前没有可导出的候选人数据，请先点击“刷新采集”。');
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
  a.download = `前程无忧初筛名单_${dateStr}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// 事件绑定
document.getElementById('btnScan').addEventListener('click', triggerScan);
document.getElementById('btnExport').addEventListener('click', exportToCSV);
[goodInput, badInput].forEach(el => el.addEventListener('change', triggerScan));
[filter985211, filterUrgent, filterNoBad, sortByScore].forEach(el => el.addEventListener('change', renderList));