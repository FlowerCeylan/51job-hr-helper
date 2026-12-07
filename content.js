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
let lastPageSignature = '';

// 初始化读取配置
chrome.storage.local.get(['goodKeywords', 'badKeywords', 'autoCollect'], (res) => {
  if (res.goodKeywords) currentConfig.goodKeywords = res.goodKeywords;
  if (res.badKeywords) currentConfig.badKeywords = res.badKeywords;
  if (typeof res.autoCollect === 'boolean') currentConfig.autoCollect = res.autoCollect;
});

// 监听存储配置同步变化（比如侧边栏修改了关键词或开关）
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.goodKeywords) currentConfig.goodKeywords = changes.goodKeywords.newValue || [];
  if (changes.badKeywords) currentConfig.badKeywords = changes.badKeywords.newValue || [];
  if (changes.autoCollect) currentConfig.autoCollect = changes.autoCollect.newValue;
});

function clearHighlights(root) {
  const marks = root.querySelectorAll('mark.rino-mark-good, mark.rino-mark-bad');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  });
  const oldBadges = root.querySelectorAll('.rino-card-badge');
  oldBadges.forEach((b) => b.remove());
}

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
      if (node.parentElement?.classList?.contains('rino-card-badge')) return NodeFilter.FILTER_REJECT;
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
    if (textNode.parentNode) {
      textNode.parentNode.replaceChild(frag, textNode);
    }
  });

  return {
    matchedGood: Array.from(matchedGood),
    matchedBad: Array.from(matchedBad)
  };
}

function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

// 向上查找包裹单个 .info_content 的外层卡片容器（不依赖 Vue scoped hash）
function findOuterCardContainer(infoContent) {
  let current = infoContent;
  let best = infoContent;
  for (let depth = 0; depth < 4; depth++) {
    const parent = current.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement) break;
    const tag = parent.tagName;
    if (tag === 'MAIN' || tag === 'SECTION' || tag === 'UL' || tag === 'OL') break;
    const cls = typeof parent.className === 'string' ? parent.className.toLowerCase() : '';
    if (/(^|[\s_-])(list|table|pagination|page)([\s_-]|$)/.test(cls) && !/(item|card|row)/.test(cls)) {
      break;
    }
    if (parent.querySelectorAll('.info_content').length > 1) break;
    best = parent;
    current = parent;
    if (tag === 'LI') break;
  }
  return best;
}

// 从卡片外围提取高价值字段：求职意向与期望薪资、技能/匹配标签、投递/沟通状态
function extractOuterFields(outerCard, infoContent) {
  const actionWords = new Set([
    '立即沟通', '打招呼', '查看简历', '下载简历', '收藏', '已收藏',
    '不感兴趣', '转发', '备注', '标记', '邀约', '发消息', '继续沟通',
    '匹配', '定位当前页', '展开', '收起', '更多', '精选'
  ]);

  const statusKeywords = [
    '已沟通', '未沟通', '沟通中', '已联系', '已查看', '已下载', '已邀约', '已邀请',
    '待沟通', '来源于推荐', '来自推荐', '系统推荐', '人才推荐', '相似推荐',
    '主动投递', '投递简历', '应聘', '推荐简历', '已投递', '已转发'
  ];

  const isExcludedEl = (el) => {
    if (!el || el.closest('.rino-card-badge')) return true;
    const tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'INPUT' || tag === 'SELECT') return true;
    if (el.closest('button')) return true;
    return false;
  };

  // 1. 投递/沟通状态标记
  const statusSet = new Set();
  const statusCandidates = outerCard.querySelectorAll(
    '[class*="status"], [class*="source"], [class*="from"], [class*="chat"], [class*="contact"], [class*="comm"], [class*="deliver"], [class*="apply"], [class*="recommend"], [class*="tag"], [class*="label"], [class*="badge"], [class*="tip"], span, div'
  );
  statusCandidates.forEach((el) => {
    if (isExcludedEl(el)) return;
    if (el.children.length > 1) return;
    const txt = el.textContent?.trim().replace(/\s+/g, ' ') || '';
    if (!txt || txt.length > 20) return;
    if (statusKeywords.some(kw => txt.includes(kw))) {
      statusSet.add(txt);
    }
  });
  const contactStatus = Array.from(statusSet).slice(0, 4).join(' / ');

  // 2. 求职意向与期望薪资
  const expectParts = [];
  const expectSelectors = [
    '[class*="expect"]',
    '[class*="intent"]',
    '[class*="salary"]',
    '[class*="wish"]',
    '[class*="hope"]',
    '[class*="target"]'
  ];
  const expectEls = outerCard.querySelectorAll(expectSelectors.join(', '));
  expectEls.forEach((el) => {
    if (isExcludedEl(el) || el.closest('.userexperience')) return;
    // 若子元素已被同一个选择器命中，跳过外层以避免重复拼接
    if (el.querySelector(expectSelectors.join(', '))) return;
    const txt = el.textContent?.trim().replace(/\s+/g, ' ') || '';
    if (txt && txt.length <= 80 && !actionWords.has(txt)) {
      expectParts.push(txt);
    }
  });

  // 兜底：扫描外层轻量文本行中含“期望/求职意向/薪资”或常见薪资格式的节点
  if (expectParts.length === 0) {
    const salaryReg = /(\d+(\.\d+)?\s*[-~至]\s*\d+(\.\d+)?\s*(k|K|千|万|元\/月|\/月|万\/年|薪))|(期望[:：\s])|(求职意向)/;
    const fallbackNodes = outerCard.querySelectorAll('p, div, span, li');
    for (const el of fallbackNodes) {
      if (isExcludedEl(el) || el.closest('.userexperience')) continue;
      if (el.children.length > 4) continue;
      const txt = el.textContent?.trim().replace(/\s+/g, ' ') || '';
      if (!txt || txt.length < 3 || txt.length > 90) continue;
      if (salaryReg.test(txt)) {
        expectParts.push(txt);
        if (expectParts.length >= 2) break;
      }
    }
  }
  const expectation = Array.from(new Set(expectParts))
    .join(' · ')
    .replace(/^(求职意向|期望职位|期望)[:：\s]*/g, '')
    .trim();

  // 3. 技能标签 / 信息匹配标签
  const skillSet = new Set();
  const knownMetaTexts = new Set([
    infoContent.querySelector('.name')?.textContent?.trim(),
    infoContent.querySelector('.active')?.textContent?.trim(),
    infoContent.querySelector('.behavior_label')?.textContent?.trim(),
    infoContent.querySelector('.label_selected')?.textContent?.trim()
  ].filter(Boolean));

  const tagSelectors = [
    '[class*="skill"]',
    '[class*="match"]',
    '[class*="keyword"]',
    '[class*="tag"]',
    '[class*="label"]',
    '.el-tag'
  ];
  const tagEls = outerCard.querySelectorAll(tagSelectors.join(', '));
  tagEls.forEach((el) => {
    if (isExcludedEl(el)) return;
    if (el.closest('.firstline') || el.closest('.detail') || el.closest('.userexperience')) return;
    if (el.classList.contains('behavior_label') || el.classList.contains('label_selected')) return;
    if (el.classList.contains('schooltype') || el.classList.contains('worktype')) return;
    if (el.children.length > 1) return;
    const txt = el.textContent?.trim().replace(/\s+/g, ' ') || '';
    if (!txt || txt.length < 2 || txt.length > 22) return;
    if (actionWords.has(txt) || knownMetaTexts.has(txt)) return;
    if (statusSet.has(txt) || statusKeywords.some(kw => txt.includes(kw))) return;
    if (/^(匹配\s*\d+分|期望|求职意向)/.test(txt)) return;
    skillSet.add(txt);
  });

  const skillTags = Array.from(skillSet).slice(0, 12);

  return { expectation, skillTags, contactStatus };
}

function matchKeywordsInText(text, goodList, badList, matchedGoodSet, matchedBadSet) {
  if (!text) return;
  const lower = text.toLowerCase();
  goodList.forEach((kw) => {
    const w = kw.trim();
    if (w && lower.includes(w.toLowerCase())) matchedGoodSet.add(w);
  });
  badList.forEach((kw) => {
    const w = kw.trim();
    if (w && lower.includes(w.toLowerCase())) matchedBadSet.add(w);
  });
}

function parseCandidateCard(card, index) {
  clearHighlights(card);
  const { matchedGood: domGood, matchedBad: domBad } = highlightKeywords(
    card,
    currentConfig.goodKeywords,
    currentConfig.badKeywords
  );

  const outerCard = findOuterCardContainer(card);
  const { expectation, skillTags, contactStatus } = extractOuterFields(outerCard, card);

  const matchedGoodSet = new Set(domGood);
  const matchedBadSet = new Set(domBad);
  matchKeywordsInText(
    `${expectation} ${skillTags.join(' ')}`,
    currentConfig.goodKeywords,
    currentConfig.badKeywords,
    matchedGoodSet,
    matchedBadSet
  );
  const matchedGood = Array.from(matchedGoodSet);
  const matchedBad = Array.from(matchedBadSet);

  const nameEl = card.querySelector('.firstline .name') || card.querySelector('.name');
  const name = nameEl?.getAttribute('title')?.trim() || nameEl?.textContent?.trim() || `候选人#${index + 1}`;
  const activeStatus = card.querySelector('.firstline .active, .active')?.textContent?.trim() || '';
  const jobStatus = card.querySelector('.behavior_label')?.textContent?.trim() || '';
  const isSelected = !!card.querySelector('.label_selected');
  const hasAttachment = !!card.querySelector('img[title*="附件"]');

  const metaDiv = card.querySelector('.detail > div[title]') || card.querySelector('.detail > div:last-child');
  const metaTitle = metaDiv?.getAttribute('title')?.trim() || '';
  const metaSpans = Array.from(card.querySelectorAll('.detail p span'))
    .map(s => s.textContent.trim())
    .filter(Boolean);

  const age = metaSpans[0] || '';
  const experience = metaSpans[1] || '';
  const degree = metaSpans[2] || '';
  const address = card.querySelector('.detail .address')?.textContent?.trim() || metaSpans[3] || '';
  const metaSummary = metaTitle || metaSpans.join(' | ');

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

  const rawSignature = [
    name,
    metaSummary,
    works.map(w => `${w.company}${w.job}${w.time}`).join('|'),
    educations.map(e => `${e.school}${e.major}`).join('|')
  ].join('::');
  const uid = `${name}_${simpleHash(rawSignature)}`;
  card.setAttribute('data-rino-uid', uid);

  let score = 60 + matchedGood.length * 10 - matchedBad.length * 25;
  if (isSelected) score += 5;
  if (jobStatus.includes('急切')) score += 5;
  if (educations.some(e => e.schoolTag.includes('985') || e.schoolTag.includes('211') || e.schoolTag.includes('双一流'))) score += 8;
  score = Math.max(0, Math.min(100, score));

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
    expectation,
    skillTags,
    contactStatus,
    works,
    educations,
    matchedGood,
    matchedBad,
    score,
    collectedAt: Date.now()
  };
}

function scanAllCards() {
  isScanning = true;
  try {
    const cards = Array.from(document.querySelectorAll('.info_content'));
    return cards.map((card, idx) => parseCandidateCard(card, idx));
  } finally {
    setTimeout(() => { isScanning = false; }, 200);
  }
}

// 极轻量级当前页指纹计算（用于检测翻页是否完成）
function getCurrentPageSignature() {
  const cards = Array.from(document.querySelectorAll('.info_content'));
  if (cards.length === 0) return '';
  return cards.map(c => {
    const n = c.querySelector('.name')?.textContent?.trim() || '';
    const m = c.querySelector('.detail > div:last-child')?.textContent?.trim() || '';
    const w = c.querySelector('.company_name')?.textContent?.trim() || '';
    return `${n}|${m}|${w}`;
  }).join(';;');
}

// 直接将新抓到的数据合并写入 storage（SidePanel 会自动响应 storage 变化）
function saveBatchToPool(newList) {
  if (!Array.isArray(newList) || newList.length === 0) return;
  chrome.storage.local.get(['candidatePool'], (res) => {
    const pool = res.candidatePool || [];
    const beforeCount = pool.length;
    const map = new Map(pool.map(item => [item.uid, item]));
    newList.forEach(item => map.set(item.uid, item));
    const updatedPool = Array.from(map.values());
    const addedCount = updatedPool.length - beforeCount;

    chrome.storage.local.set({
      candidatePool: updatedPool,
      lastBatchMeta: {
        pageCount: newList.length,
        addedCount,
        timestamp: Date.now()
      }
    });
  });
}

// 定时巡检翻页变化（每 1.2 秒检查一次，无变化直接跳过，零性能负担，100% 捕获异步翻页）
setInterval(() => {
  if (isScanning || !currentConfig.autoCollect) return;
  const newSig = getCurrentPageSignature();
  if (!newSig || newSig === lastPageSignature) return;

  // 确认页面已经加载出真实数据（排除骨架屏/加载中状态）
  const firstCardName = document.querySelector('.info_content .name')?.textContent?.trim();
  if (!firstCardName) return;

  lastPageSignature = newSig;
  const list = scanAllCards();
  if (list.length > 0) {
    saveBatchToPool(list);
  }
}, 1200);

// 监听来自 SidePanel 的指令
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SCAN_PAGE') {
    if (msg.config) {
      currentConfig = { ...currentConfig, ...msg.config };
    }
    lastPageSignature = getCurrentPageSignature();
    const list = scanAllCards();
    saveBatchToPool(list);
    sendResponse({ success: true, count: list.length });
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