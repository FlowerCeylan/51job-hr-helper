// 注入高亮样式与卡片徽章样式
(function injectStyles() {
  if (document.getElementById('rino-hr-helper-style')) return;
  const style = document.createElement('style');
  style.id = 'rino-hr-helper-style';
  style.textContent = `
    mark.rino-mark-good {
      background-color: #d1fae5;
      color: #065f46;
      font-weight: 600;
      padding: 0 3px;
      border-radius: 3px;
      border-bottom: 2px solid #10b981;
    }
    mark.rino-mark-bad {
      background-color: #fee2e2;
      color: #991b1b;
      font-weight: 600;
      padding: 0 3px;
      border-radius: 3px;
      text-decoration: line-through;
    }
    .rino-card-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-left: 8px;
      padding: 2px 8px;
      font-size: 12px;
      font-weight: 600;
      border-radius: 999px;
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
    }
    .rino-card-badge.high-match {
      background: #ecfdf5;
      color: #047857;
      border-color: #6ee7b7;
    }
    .rino-card-badge.has-bad {
      background: #fef2f2;
      color: #b91c1c;
      border-color: #fca5a5;
    }
    .rino-flash-highlight {
      outline: 3px solid #3b82f6 !important;
      outline-offset: 4px;
      border-radius: 8px;
      transition: outline 0.3s ease;
    }
  `;
  document.head.appendChild(style);
})();

let currentConfig = {
  goodKeywords: ['高分子', '材料', '发泡', '化工', '工艺', '211', '985'],
  badKeywords: ['外包', '销售', '保险'],
  autoCollect: true
};

let isScanning = false;
let autoScanTimer = null;

// 从存储读取用户配置
chrome.storage.local.get(['goodKeywords', 'badKeywords', 'autoCollect'], (res) => {
  if (res.goodKeywords) currentConfig.goodKeywords = res.goodKeywords;
  if (res.badKeywords) currentConfig.badKeywords = res.badKeywords;
  if (typeof res.autoCollect === 'boolean') currentConfig.autoCollect = res.autoCollect;
});

// 清除旧的高亮标记（保留原文本结构）
function clearHighlights(root) {
  const marks = root.querySelectorAll('mark.rino-mark-good, mark.rino-mark-bad');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    parent.replaceChild(document.createTextNode(mark.textContent), mark);
    parent.normalize();
  });
  const oldBadges = root.querySelectorAll('.rino-card-badge');
  oldBadges.forEach((b) => b.remove());
}

// 无损文本节点高亮
function highlightKeywords(root, goodList, badList) {
  const cleanGood = goodList.map(k => k.trim()).filter(Boolean);
  const cleanBad = badList.map(k => k.trim()).filter(Boolean);
  if (cleanGood.length === 0 && cleanBad.length === 0) return { matchedGood: [], matchedBad: [] };

  const matchedGood = new Set();
  const matchedBad = new Set();

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const tag = node.parentElement?.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'MARK') return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const textNodes = [];
  let n;
  while ((n = walker.nextNode())) textNodes.push(n);

  const allKeywords = [
    ...cleanBad.map(w => ({ word: w, type: 'bad' })),
    ...cleanGood.map(w => ({ word: w, type: 'good' }))
  ].sort((a, b) => b.word.length - a.word.length);

  const escapeReg = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(${allKeywords.map(item => escapeReg(item.word)).join('|')})`, 'gi');

  textNodes.forEach((textNode) => {
    const text = textNode.nodeValue;
    if (!pattern.test(text)) return;
    pattern.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let match;

    while ((match = pattern.exec(text)) !== null) {
      if (match.index > lastIdx) {
        frag.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
      }
      const matchedStr = match[0];
      const rule = allKeywords.find(k => k.word.toLowerCase() === matchedStr.toLowerCase());
      const mark = document.createElement('mark');
      mark.textContent = matchedStr;
      if (rule && rule.type === 'bad') {
        mark.className = 'rino-mark-bad';
        matchedBad.add(rule.word);
      } else {
        mark.className = 'rino-mark-good';
        if (rule) matchedGood.add(rule.word);
      }
      frag.appendChild(mark);
      lastIdx = pattern.lastIndex;
    }

    if (lastIdx < text.length) {
      frag.appendChild(document.createTextNode(text.slice(lastIdx)));
    }
    textNode.parentNode.replaceChild(frag, textNode);
  });

  return {
    matchedGood: Array.from(matchedGood),
    matchedBad: Array.from(matchedBad)
  };
}

// 解析单张候选人卡片 DOM
function parseCandidateCard(card, index) {
  // 清除旧高亮后重新计算
  clearHighlights(card);
  const { matchedGood, matchedBad } = highlightKeywords(
    card,
    currentConfig.goodKeywords,
    currentConfig.badKeywords
  );

  // 1. 基本头信息
  const nameEl = card.querySelector('.firstline .name');
  const name = nameEl?.getAttribute('title')?.trim() || nameEl?.textContent?.trim() || '未知';
  const activeStatus = card.querySelector('.firstline .active')?.textContent?.trim() || '';
  const jobStatus = card.querySelector('.behavior_label')?.textContent?.trim() || '';
  const isSelected = !!card.querySelector('.label_selected');
  const hasAttachment = !!card.querySelector('img[title="已上传附件简历"]');

  // 2. 年龄 | 经验 | 学历 | 城市
  const metaDiv = card.querySelector('.detail > div:last-child');
  const metaTitle = metaDiv?.getAttribute('title') || '';
  const metaSpans = Array.from(card.querySelectorAll('.detail > div:last-child p span'))
    .map(s => s.textContent.trim())
    .filter(Boolean);

  const age = metaSpans[0] || '';
  const experience = metaSpans[1] || '';
  const degree = metaSpans[2] || '';
  const address = card.querySelector('.detail .address')?.textContent?.trim() || metaSpans[3] || '';
  const metaSummary = metaTitle || metaSpans.join(' | ');

  // 3. 工作经历（过滤掉 display: none 和空占位节点）
  const workItems = Array.from(card.querySelectorAll('.userexperience li.work')).filter((li) => {
    if (li.style.display === 'none') return false;
    if (li.querySelector('.empty')) return false;
    return true;
  });

  const works = workItems.map((li) => {
    const time = li.querySelector('.time > span')?.textContent?.trim().replace(/\s+/g, ' ') || '';
    const companyEl = li.querySelector('.company_name');
    const company = companyEl?.getAttribute('title')?.trim() || companyEl?.textContent?.trim() || '';
    const jobEl = li.querySelector('.work_content > .job_name > .job_name') || li.querySelector('.work_content .job_name');
    const job = jobEl?.getAttribute('title')?.trim() || jobEl?.textContent?.replace(/•/g, '').trim() || '';
    const workType = li.querySelector('.worktype')?.textContent?.trim() || '';
    return { time, company, job, workType };
  });

  // 4. 教育经历
  const eduItems = Array.from(card.querySelectorAll('.userexperience li.education'));
  const educations = eduItems.map((li) => {
    const time = li.querySelector('.time > span')?.textContent?.trim() || '';
    const schoolEl = li.querySelector('.school_name');
    const school = schoolEl?.getAttribute('title')?.trim() || schoolEl?.textContent?.trim() || '';
    const majorEl = li.querySelector('.major_name');
    const major = majorEl?.getAttribute('title')?.trim() || majorEl?.textContent?.trim() || '';
    const schoolTag = li.querySelector('.schooltype')?.textContent?.trim() || '';
    return { time, school, major, schoolTag };
  });

  // 生成全局唯一指纹（用于跨页自动去重）
  const firstCompany = works[0]?.company || '';
  const firstSchool = educations[0]?.school || '';
  const uid = `${name}_${metaSummary}_${firstCompany}_${firstSchool}`.replace(/\s+/g, '');
  card.setAttribute('data-rino-uid', uid);

  // 5. 计算推荐匹配分
  let score = 60 + matchedGood.length * 10 - matchedBad.length * 25;
  if (isSelected) score += 5;
  if (jobStatus.includes('急切')) score += 5;
  if (educations.some(e => e.schoolTag.includes('985') || e.schoolTag.includes('211'))) score += 8;
  score = Math.max(0, Math.min(100, score));

  // 在原网页卡片名字旁插入匹配度徽章
  const firstline = card.querySelector('.firstline');
  if (firstline) {
    const badge = document.createElement('span');
    badge.className = 'rino-card-badge';
    if (matchedBad.length > 0) badge.classList.add('has-bad');
    else if (score >= 75) badge.classList.add('high-match');
    badge.textContent = `匹配 ${score}分${matchedGood.length ? ' · 命中:' + matchedGood.join('/') : ''}`;
    firstline.appendChild(badge);
  }

  return {
    uid,
    name,
    activeStatus,
    jobStatus,
    isSelected,
    hasAttachment,
    age,
    experience,
    degree,
    address,
    metaSummary,
    works,
    educations,
    matchedGood,
    matchedBad,
    score,
    collectedAt: Date.now()
  };
}

// 扫描当前页面所有候选人卡片
function scanAllCards() {
  isScanning = true;
  try {
    const cards = Array.from(document.querySelectorAll('.info_content'));
    return cards.map((card, idx) => parseCandidateCard(card, idx));
  } finally {
    // 延迟释放锁，防止自身修改 DOM 触发 MutationObserver 死循环
    setTimeout(() => { isScanning = false; }, 150);
  }
}

// 监听 DOM 变化：实现翻页自动采集
const observer = new MutationObserver((mutations) => {
  if (isScanning || !currentConfig.autoCollect) return;

  // 检查新增节点中是否包含候选人卡片或列表刷新
  let hasCardChange = false;
  for (const m of mutations) {
    if (m.addedNodes.length > 0) {
      for (const node of m.addedNodes) {
        if (node.nodeType === 1 && (
          node.classList?.contains('info_content') ||
          node.querySelector?.('.info_content')
        )) {
          hasCardChange = true;
          break;
        }
      }
    }
    if (hasCardChange) break;
  }

  if (hasCardChange) {
    clearTimeout(autoScanTimer);
    // 防抖 600ms，等待 Vue 完整渲染完本页 30 张卡片后统一抓取
    autoScanTimer = setTimeout(() => {
      const list = scanAllCards();
      if (list.length > 0) {
        chrome.runtime.sendMessage({
          type: 'AUTO_COLLECTED_BATCH',
          candidates: list
        }).catch(() => {
          // 侧边栏未打开时静默忽略通信报错，或者直接存入 storage
          mergeIntoStorageDirectly(list);
        });
      }
    }, 600);
  }
});

// 当侧边栏未打开时，后台静默合并进 storage
function mergeIntoStorageDirectly(newList) {
  chrome.storage.local.get(['candidatePool'], (res) => {
    const pool = res.candidatePool || [];
    const map = new Map(pool.map(item => [item.uid, item]));
    newList.forEach(item => map.set(item.uid, item));
    chrome.storage.local.set({ candidatePool: Array.from(map.values()) });
  });
}

observer.observe(document.body, {
  childList: true,
  subtree: true
});

// 监听来自 SidePanel 的指令
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SCAN_PAGE') {
    if (msg.config) {
      currentConfig = { ...currentConfig, ...msg.config };
    }
    const list = scanAllCards();
    sendResponse({ success: true, candidates: list, url: window.location.href });
  } else if (msg.type === 'UPDATE_CONFIG') {
    currentConfig = { ...currentConfig, ...msg.config };
    sendResponse({ success: true });
  } else if (msg.type === 'SCROLL_TO_CARD') {
    const target = document.querySelector(`[data-rino-uid="${CSS.escape(msg.uid)}"]`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('rino-flash-highlight');
      setTimeout(() => target.classList.remove('rino-flash-highlight'), 2200);
    }
    sendResponse({ success: !!target });
  }
  return true;
});