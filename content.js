(function initRinoHrHelper() {
  const runtimeId = chrome.runtime?.id || 'local';
  const scriptToken = `${runtimeId}:1.1.0-strict-id`;
  if (window.__RINO_HR_HELPER_ACTIVE__ === scriptToken) return;
  if (typeof window.__RINO_CLEANUP__ === 'function') {
    try { window.__RINO_CLEANUP__(); } catch (_) {}
  }
  window.__RINO_HR_HELPER_ACTIVE__ = scriptToken;

  const Common = globalThis.RinoCommon || {};
  const normalizeSpace = Common.normalizeSpace || ((s) => String(s ?? '').replace(/\s+/g, ' ').trim());
  const simpleHash = Common.simpleHash || ((str) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash).toString(36);
  });
  const computeCandidateUid = Common.computeCandidateUid;
  const calculateCandidateScore = Common.calculateCandidateScore;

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
      .rino-chat-highlight {
        outline: 2px solid #10b981 !important;
        outline-offset: 3px;
        border-radius: 6px;
        box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.2);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  })();

  let currentConfig = {
    goodKeywords: [...(Common.DEFAULT_CONFIG?.goodKeywords || ['高分子', '材料', '发泡', '化工', '工艺', '211', '985'])],
    badKeywords: [...(Common.DEFAULT_CONFIG?.badKeywords || ['外包', '销售', '保险'])],
    autoCollect: true
  };

  let isScanning = false;
  let lastPageSignature = '';

  // 初始化读取配置
  chrome.storage.local.get(['goodKeywords', 'badKeywords', 'autoCollect'], (res) => {
    if (chrome.runtime.lastError) return;
    if (Array.isArray(res.goodKeywords)) currentConfig.goodKeywords = res.goodKeywords;
    if (Array.isArray(res.badKeywords)) currentConfig.badKeywords = res.badKeywords;
    if (typeof res.autoCollect === 'boolean') currentConfig.autoCollect = res.autoCollect;
  });

  // 监听存储配置同步变化（具名函数以便清理，避免重注入泄漏）
  const onStorageChanged = (changes, area) => {
    if (area !== 'local') return;
    if (changes.goodKeywords) currentConfig.goodKeywords = Array.isArray(changes.goodKeywords.newValue) ? changes.goodKeywords.newValue : [];
    if (changes.badKeywords) currentConfig.badKeywords = Array.isArray(changes.badKeywords.newValue) ? changes.badKeywords.newValue : [];
    if (changes.autoCollect) currentConfig.autoCollect = !!changes.autoCollect.newValue;
  };
  chrome.storage.onChanged.addListener(onStorageChanged);

  // ==================== 无损文本节点高亮 ====================

  function clearHighlights(root) {
    const marks = root.querySelectorAll('mark.rino-mark-good, mark.rino-mark-bad');
    marks.forEach((mark) => {
      const parent = mark.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent), mark);
        parent.normalize();
      }
    });
    root.querySelectorAll('.rino-card-badge').forEach((b) => b.remove());
  }

  function highlightKeywords(root, goodList, badList) {
    const cleanGood = (goodList || []).map(k => String(k).trim()).filter(Boolean);
    const cleanBad = (badList || []).map(k => String(k).trim()).filter(Boolean);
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

  function matchKeywordsInText(text, goodList, badList, matchedGoodSet, matchedBadSet) {
    if (!text) return;
    const lower = text.toLowerCase();
    (goodList || []).forEach((kw) => {
      const w = String(kw).trim();
      if (w && lower.includes(w.toLowerCase())) matchedGoodSet.add(w);
    });
    (badList || []).forEach((kw) => {
      const w = String(kw).trim();
      if (w && lower.includes(w.toLowerCase())) matchedBadSet.add(w);
    });
  }

  // ==================== 外层容器与卡片字段提取 ====================

  const ACTION_WORDS = new Set([
    '立即沟通', '立即Hi聊', 'Hi聊', '电话沟通', '偏好接电话',
    '打招呼', '查看简历', '下载简历', '收藏', '已收藏',
    '不感兴趣', '转发', '备注', '标记', '邀约', '发消息', '继续沟通',
    '匹配', '定位当前页', '展开', '收起', '更多', '精选'
  ]);

  const STATUS_KEYWORDS = [
    '已沟通', '未沟通', '沟通中', '已联系', '已查看', '已下载', '已邀约', '已邀请',
    '待沟通', '来源于推荐', '来自推荐', '系统推荐', '人才推荐', '相似推荐',
    '主动投递', '投递简历', '应聘', '推荐简历', '已投递', '已转发'
  ];

  // 向上查找包裹单个 .info_content 的外层卡片容器（不依赖 Vue scoped hash）
  function findOuterCardContainer(infoContent) {
    let current = infoContent;
    let best = infoContent;
    const baseLen = (infoContent.textContent || '').length;
    const maxLen = baseLen * 3 + 500;

    for (let depth = 0; depth < 4; depth++) {
      const parent = current.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) break;
      const tag = parent.tagName;
      if (tag === 'MAIN' || tag === 'SECTION' || tag === 'UL' || tag === 'OL' || tag === 'TABLE' || tag === 'TBODY') break;
      const cls = typeof parent.className === 'string' ? parent.className.toLowerCase() : '';
      if (/(^|[\s_-])(list|table|pagination|page|layout|container|wrapper|main)([\s_-]|$)/.test(cls) && !/(item|card|row)/.test(cls)) {
        break;
      }
      if (parent.querySelectorAll('.info_content').length > 1) break;
      if ((parent.textContent || '').length > maxLen) break;
      best = parent;
      current = parent;
      if (tag === 'LI') break;
    }
    return best;
  }

  function extractOuterFields(outerCard, infoContent) {
    try {
      const isExcludedEl = (el) => {
        if (!el || el.closest('.rino-card-badge')) return true;
        if (el.style && el.style.display === 'none') return true;
        const tag = el.tagName;
        if (tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'INPUT' || tag === 'SELECT') return true;
        if (el.closest('button')) return true;
        return false;
      };

      // 1. 投递/沟通状态标记
      const statusSet = new Set();
      outerCard.querySelectorAll('span, div').forEach((el) => {
        if (isExcludedEl(el) || el.children.length > 1) return;
        const txt = normalizeSpace(el.textContent);
        if (!txt || txt.length > 20) return;
        if (STATUS_KEYWORDS.some(kw => txt.includes(kw))) {
          statusSet.add(txt);
        }
      });
      const contactStatus = Array.from(statusSet).slice(0, 4).join(' / ');

      // 2. 求职意向与期望薪资
      const expectParts = [];
      const expectQuery = '[class*="expect"], [class*="intent"], [class*="salary"], [class*="wish"], [class*="hope"], [class*="target"]';
      outerCard.querySelectorAll(expectQuery).forEach((el) => {
        if (isExcludedEl(el) || el.closest('.userexperience')) return;
        if (el.querySelector(expectQuery)) return;
        const txt = normalizeSpace(el.textContent);
        if (txt && txt.length <= 80 && !ACTION_WORDS.has(txt)) {
          expectParts.push(txt);
        }
      });

      if (expectParts.length === 0) {
        const salaryReg = /(\d+(\.\d+)?\s*[-~至]\s*\d+(\.\d+)?\s*(k|K|千|万|元\/月|\/月|万\/年|薪))|(期望[:：\s])|(求职意向)/;
        const fallbackNodes = outerCard.querySelectorAll('p, div, span, li');
        for (const el of fallbackNodes) {
          if (isExcludedEl(el) || el.closest('.userexperience') || el.children.length > 4) continue;
          const txt = normalizeSpace(el.textContent);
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

      const tagQuery = '[class*="skill"], [class*="match"], [class*="keyword"], [class*="tag"], [class*="label"], .el-tag';
      outerCard.querySelectorAll(tagQuery).forEach((el) => {
        if (isExcludedEl(el) || el.children.length > 1) return;
        if (el.closest('.firstline') || el.closest('.detail') || el.closest('.userexperience')) return;
        if (el.classList.contains('behavior_label') || el.classList.contains('label_selected')) return;
        if (el.classList.contains('schooltype') || el.classList.contains('worktype')) return;
        const txt = normalizeSpace(el.textContent);
        if (!txt || txt.length < 2 || txt.length > 22) return;
        if (ACTION_WORDS.has(txt) || knownMetaTexts.has(txt)) return;
        if (statusSet.has(txt) || STATUS_KEYWORDS.some(kw => txt.includes(kw))) return;
        if (/^(匹配\s*\d+分|期望|求职意向)/.test(txt)) return;
        skillSet.add(txt);
      });

      const platformIdEl = outerCard.querySelector('[id^="no_interested_"]');
      const platformIdMatch = platformIdEl?.id?.match(/^no_interested_(\d+)$/);
      const platformId = platformIdMatch ? platformIdMatch[1] : '';

      return {
        platformId,
        expectation,
        skillTags: Array.from(skillSet).slice(0, 12),
        contactStatus
      };
    } catch (err) {
      console.warn('[51job-hr-helper] 提取卡片外围字段失败，已降级跳过:', err);
      return { platformId: '', expectation: '', skillTags: [], contactStatus: '' };
    }
  }

  // 统一提取单张卡片的核心字段（供采集与定位共用，确保 uid 指纹绝对一致）
  function extractCardCoreFields(card, fallbackIndex = -1) {
    const nameEl = card.querySelector('.firstline .name') || card.querySelector('.name');
    const rawName = normalizeSpace(nameEl?.getAttribute('title') || nameEl?.textContent || '');
    const name = rawName || (fallbackIndex >= 0 ? `候选人#${fallbackIndex + 1}` : '');

    const activeStatus = normalizeSpace(card.querySelector('.firstline .active, .active')?.textContent || '');
    const jobStatus = normalizeSpace(card.querySelector('.behavior_label')?.textContent || '');
    const isSelected = !!card.querySelector('.label_selected');
    const hasAttachment = !!card.querySelector('img[title*="附件"]');

    const metaDiv = card.querySelector('.detail > div[title]') || card.querySelector('.detail > div:last-child');
    const metaTitle = normalizeSpace(metaDiv?.getAttribute('title') || '');
    const metaSpans = Array.from(card.querySelectorAll('.detail p span'))
      .map(s => s.textContent.trim())
      .filter(Boolean);

    const age = metaSpans[0] || '';
    const experience = metaSpans[1] || '';
    const degree = metaSpans[2] || '';
    const address = normalizeSpace(card.querySelector('.detail .address')?.textContent || metaSpans[3] || '');
    const metaSummary = metaTitle || metaSpans.join(' | ');

    const workItems = Array.from(card.querySelectorAll('.userexperience li.work')).filter((li) => {
      if (li.style.display === 'none') return false;
      if (li.querySelector('.empty')) return false;
      return true;
    });

    const works = workItems.map((li) => {
      const time = normalizeSpace(li.querySelector('.time > span')?.textContent || '');
      const companyEl = li.querySelector('.company_name');
      const company = normalizeSpace(companyEl?.getAttribute('title') || companyEl?.textContent || '');
      const jobEl = li.querySelector('.work_content > .job_name > .job_name') || li.querySelector('.work_content .job_name');
      const job = normalizeSpace((jobEl?.getAttribute('title') || jobEl?.textContent || '').replace(/•/g, ''));
      const workType = normalizeSpace(li.querySelector('.worktype')?.textContent || '');
      return { time, company, job, workType };
    });

    const eduItems = Array.from(card.querySelectorAll('.userexperience li.education'));
    const educations = eduItems.map((li) => {
      const time = normalizeSpace(li.querySelector('.time > span')?.textContent || '');
      const schoolEl = li.querySelector('.school_name');
      const school = normalizeSpace(schoolEl?.getAttribute('title') || schoolEl?.textContent || '');
      const majorEl = li.querySelector('.major_name');
      const major = normalizeSpace(majorEl?.getAttribute('title') || majorEl?.textContent || '');
      const schoolTag = normalizeSpace(li.querySelector('.schooltype')?.textContent || '');
      return { time, school, major, schoolTag };
    });

    const uid = computeCandidateUid
      ? computeCandidateUid(name, metaSummary, works, educations)
      : `${name}_${simpleHash([name, metaSummary, works.map(w => `${w.company}${w.job}${w.time}`).join('|'), educations.map(e => `${e.school}${e.major}`).join('|')].join('::'))}`;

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
      educations
    };
  }

  // ==================== 滚动容器与扫描入池 ====================

  function getConfigSignature() {
    return simpleHash(JSON.stringify({
      g: (currentConfig.goodKeywords || []).map(k => String(k).trim()),
      b: (currentConfig.badKeywords || []).map(k => String(k).trim())
    }));
  }

  function getCardQuickSignature(card) {
    const n = card.querySelector('.name')?.textContent?.trim() || '';
    const m = card.querySelector('.detail > div:last-child')?.textContent?.trim() || '';
    const w = card.querySelector('.company_name')?.textContent?.trim() || '';
    return `${n}|${m}|${w}`;
  }

  function findScrollContainer(startEl) {
    let el = startEl || document.querySelector('.info_content');
    while (el && el !== document.body && el !== document.documentElement) {
      const overflowY = window.getComputedStyle(el).overflowY;
      if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') && el.scrollHeight > el.clientHeight + 20) {
        return el;
      }
      el = el.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function getCardScrollMeta(card, index, scrollContainer) {
    try {
      const container = scrollContainer || findScrollContainer(card);
      const cardRect = card.getBoundingClientRect();
      const isDocScroll = container === document.scrollingElement || container === document.documentElement || container === document.body;
      const absTop = isDocScroll
        ? cardRect.top + window.scrollY
        : cardRect.top - container.getBoundingClientRect().top + container.scrollTop;
      return {
        scrollTop: Math.max(0, Math.round(absTop - 160)),
        scrollHeight: container.scrollHeight,
        index
      };
    } catch (_) {
      return { scrollTop: 0, scrollHeight: 0, index };
    }
  }

  function parseCandidateCard(card, index, scrollContainer) {
    clearHighlights(card);
    const { matchedGood: domGood, matchedBad: domBad } = highlightKeywords(
      card,
      currentConfig.goodKeywords,
      currentConfig.badKeywords
    );

    const outerCard = findOuterCardContainer(card);
    const { platformId, expectation, skillTags, contactStatus } = extractOuterFields(outerCard, card);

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

    const core = extractCardCoreFields(card, index);
    card.removeAttribute('data-rino-id');
    card.setAttribute('data-rino-uid', core.uid);
    card.setAttribute('data-rino-scan-sig', getConfigSignature());
    card.setAttribute('data-rino-card-sig', getCardQuickSignature(card));
    const scrollMeta = getCardScrollMeta(card, index, scrollContainer);

    const score = calculateCandidateScore
      ? calculateCandidateScore({
          matchedGood,
          matchedBad,
          isSelected: core.isSelected,
          jobStatus: core.jobStatus,
          educations: core.educations
        })
      : Math.max(0, Math.min(100, 60 + matchedGood.length * 10 - matchedBad.length * 25));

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
      ...core,
      platformId,
      expectation,
      skillTags,
      contactStatus,
      matchedGood,
      matchedBad,
      score,
      scrollMeta,
      collectedAt: Date.now()
    };
  }

  function scanAllCards(forceRescan = false) {
    isScanning = true;
    try {
      const cards = Array.from(document.querySelectorAll('.info_content'));
      if (cards.length === 0) return [];
      const scrollContainer = findScrollContainer(cards[0]);
      const cfgSig = getConfigSignature();
      const results = [];

      cards.forEach((card, idx) => {
        try {
          if (!forceRescan) {
            const sameCfg = card.getAttribute('data-rino-scan-sig') === cfgSig;
            const sameCard = card.getAttribute('data-rino-card-sig') === getCardQuickSignature(card);
            const hasUid = !!card.getAttribute('data-rino-uid');
            const hasBadge = !!card.querySelector('.rino-card-badge');
            if (sameCfg && sameCard && hasUid && hasBadge) {
              return;
            }
          }
          const parsed = parseCandidateCard(card, idx, scrollContainer);
          if (parsed) results.push(parsed);
        } catch (err) {
          console.warn(`[51job-hr-helper] 解析第 ${idx + 1} 张卡片失败:`, err);
        }
      });
      return results;
    } finally {
      setTimeout(() => { isScanning = false; }, 200);
    }
  }

  function getCurrentPageSignature() {
    const cards = Array.from(document.querySelectorAll('.info_content'));
    if (cards.length === 0) return '';
    return cards.map(getCardQuickSignature).join(';;');
  }

  function saveBatchToPool(newList) {
    return new Promise((resolve) => {
      if (!Array.isArray(newList) || newList.length === 0) {
        resolve({ pageCount: 0, addedCount: 0, totalCount: 0 });
        return;
      }
      chrome.storage.local.get(['candidatePool'], (res) => {
        if (chrome.runtime.lastError) {
          resolve({ error: chrome.runtime.lastError.message });
          return;
        }
        const pool = Array.isArray(res.candidatePool) ? res.candidatePool : [];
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
        }, () => {
          resolve({
            pageCount: newList.length,
            addedCount,
            totalCount: updatedPool.length,
            error: chrome.runtime.lastError?.message || ''
          });
        });
      });
    });
  }

  async function scanPageAndSave(config) {
    try {
      if (config) {
        currentConfig = { ...currentConfig, ...config };
      }
      const cardsCount = document.querySelectorAll('.info_content').length;
      if (cardsCount === 0) {
        return {
          success: true,
          count: 0,
          addedCount: 0,
          isTop: window === window.top,
          url: location.href
        };
      }
      lastPageSignature = getCurrentPageSignature();
      const list = scanAllCards(true);
      const meta = await saveBatchToPool(list);
      return {
        success: !meta.error,
        count: list.length,
        addedCount: meta.addedCount ?? 0,
        totalCount: meta.totalCount ?? list.length,
        error: meta.error || ''
      };
    } catch (err) {
      return { success: false, count: 0, error: err?.message || String(err) };
    }
  }

  // 定时巡检翻页/滚动加载变化（每 1.2 秒极轻量核对）
  const pollTimer = setInterval(() => {
    if (!chrome.runtime?.id) {
      clearInterval(pollTimer);
      return;
    }
    if (isScanning || !currentConfig.autoCollect) return;
    const newSig = getCurrentPageSignature();
    if (!newSig || newSig === lastPageSignature) return;

    const firstCardName = document.querySelector('.info_content .name')?.textContent?.trim();
    if (!firstCardName) return;

    lastPageSignature = newSig;
    const list = scanAllCards(false);
    if (list.length > 0) {
      saveBatchToPool(list);
    }
  }, 1200);

  // ==================== 虚拟列表寻址、定位与模拟点击 ====================

  function getCardPlatformId(card) {
    const outerCard = findOuterCardContainer(card);
    const el = outerCard?.querySelector('[id^="no_interested_"]');
    const m = el?.id?.match(/^no_interested_(\d+)$/);
    return m ? m[1] : '';
  }

  // 严格身份核验与多特征查找（严禁仅凭昵称/姓氏匹配，防止“李先生/张先生”误开错人）
  function findCardElement(candidateInfo) {
    const uid = candidateInfo?.uid || '';
    const targetPlatformId = String(candidateInfo?.platformId || '').trim();
    const targetName = normalizeSpace(candidateInfo?.name || '');
    const cards = Array.from(document.querySelectorAll('.info_content'));
    if (cards.length === 0) return null;

    // 1. 优先核验平台唯一简历 ID（no_interested_<id>），100% 精准防同名
    if (targetPlatformId) {
      for (const card of cards) {
        if (getCardPlatformId(card) === targetPlatformId) {
          const core = extractCardCoreFields(card);
          if (!targetName || core.name === targetName) {
            if (uid) card.setAttribute('data-rino-uid', uid);
            return { card, matchedBy: 'platform-id' };
          }
        }
      }
    }

    // 2. 检查 data-rino-uid 缓存属性时，必须现场重算核验，防止 Vue 节点原地复用导致张冠李戴
    if (uid) {
      const direct = document.querySelector(`[data-rino-uid="${CSS.escape(uid)}"]`);
      if (direct) {
        const directCore = extractCardCoreFields(direct);
        if (directCore.uid === uid && (!targetName || directCore.name === targetName)) {
          return { card: direct, matchedBy: 'uid-verified' };
        }
        direct.removeAttribute('data-rino-uid');
      }
    }

    if (!targetName) return null;

    const targetMeta = normalizeSpace(candidateInfo.metaSummary || '');
    const targetCompany = normalizeSpace(candidateInfo.firstCompany || '');
    const targetJob = normalizeSpace(candidateInfo.firstJob || '');
    const targetSchool = normalizeSpace(candidateInfo.firstSchool || '');
    const targetMajor = normalizeSpace(candidateInfo.firstMajor || '');
    const targetWorksSig = (candidateInfo.works || [])
      .map(w => `${normalizeSpace(w.company)}|${normalizeSpace(w.job)}|${normalizeSpace(w.time)}`)
      .filter(Boolean)
      .join(';;');
    const targetEdusSig = (candidateInfo.educations || [])
      .map(e => `${normalizeSpace(e.school)}|${normalizeSpace(e.major)}`)
      .filter(Boolean)
      .join(';;');

    let bestMatch = null;
    let bestScore = 0;
    let tiedBest = false;

    for (const card of cards) {
      const core = extractCardCoreFields(card);
      if (!core.name) continue;

      // 3. 现场重算全量指纹 UID 精确匹配（姓名 + 基本信息 + 全部工作 + 全部学历哈希）
      if (uid && core.uid && core.uid === uid) {
        card.setAttribute('data-rino-uid', uid);
        return { card, matchedBy: 'uid-recomputed' };
      }

      // 必须姓名完全相等，绝不做模糊包含匹配，也不做孤立姓名兜底
      if (core.name !== targetName) continue;

      let matchScore = 0;
      const firstCompany = core.works[0]?.company || '';
      const firstJob = core.works[0]?.job || '';
      const firstSchool = core.educations[0]?.school || '';
      const firstMajor = core.educations[0]?.major || '';
      const worksSig = core.works.map(w => `${w.company}|${w.job}|${w.time}`).filter(Boolean).join(';;');
      const edusSig = core.educations.map(e => `${e.school}|${e.major}`).filter(Boolean).join(';;');

      if (targetWorksSig && worksSig && worksSig === targetWorksSig) matchScore += 8;
      if (targetEdusSig && edusSig && edusSig === targetEdusSig) matchScore += 6;
      if (targetMeta && core.metaSummary && core.metaSummary === targetMeta) matchScore += 4;
      if (targetCompany && firstCompany && firstCompany === targetCompany) matchScore += 4;
      if (targetJob && firstJob && firstJob === targetJob) matchScore += 3;
      if (targetSchool && firstSchool && firstSchool === targetSchool) matchScore += 4;
      if (targetMajor && firstMajor && firstMajor === targetMajor) matchScore += 3;

      if (matchScore > bestScore) {
        bestScore = matchScore;
        bestMatch = card;
        tiedBest = false;
      } else if (matchScore > 0 && matchScore === bestScore) {
        tiedBest = true;
      }
    }

    // 仅当多维核心经历高度一致（>= 7 分且无同分歧义）时才认为命中，否则宁可继续滚动或提示未找到，绝不误开他人简历
    if (bestMatch && bestScore >= 7 && !tiedBest) {
      if (uid) bestMatch.setAttribute('data-rino-uid', uid);
      return { card: bestMatch, matchedBy: `multi-feature(${bestScore})` };
    }

    return null;
  }

  function scrollContainerTo(container, top) {
    const isDoc = container === document.scrollingElement || container === document.documentElement || container === document.body;
    if (isDoc) {
      window.scrollTo({ top, behavior: 'auto' });
    } else {
      container.scrollTop = top;
    }
  }

  async function seekCardWithVirtualScroll(candidateInfo) {
    let found = findCardElement(candidateInfo);
    if (found) return found;

    const savedTop = candidateInfo?.scrollMeta?.scrollTop;
    if (typeof savedTop !== 'number') return null;

    const anyCard = document.querySelector('.info_content');
    if (!anyCard) return null;
    const container = findScrollContainer(anyCard);
    if (!container) return null;

    const offsets = [savedTop, Math.max(0, savedTop - 360), savedTop + 360];
    for (const top of offsets) {
      scrollContainerTo(container, top);
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise(r => setTimeout(r, 200));
        found = findCardElement(candidateInfo);
        if (found) return found;
      }
    }
    return null;
  }

  function highlightCardAndAction(card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('rino-flash-highlight');
    setTimeout(() => card.classList.remove('rino-flash-highlight'), 2400);

    const outerCard = findOuterCardContainer(card);
    const chatBtn = outerCard?.querySelector('.userbutton .option-menu, .userbutton button');
    if (chatBtn) {
      chatBtn.classList.add('rino-chat-highlight');
      setTimeout(() => chatBtn.classList.remove('rino-chat-highlight'), 3000);
    }
  }

  async function locateAndActOnCard(msg) {
    const candidateInfo = msg.candidate || { uid: msg.uid };
    const totalCardsOnPage = document.querySelectorAll('.info_content').length;
    if (totalCardsOnPage === 0) {
      return { success: false, opened: false, totalCardsOnPage: 0, isTop: window === window.top };
    }

    const found = await seekCardWithVirtualScroll(candidateInfo);
    if (!found || !found.card) {
      return { success: false, opened: false, totalCardsOnPage, isTop: window === window.top };
    }

    highlightCardAndAction(found.card);

    let opened = false;
    if (msg.openResume) {
      await new Promise(r => setTimeout(r, 220));
      // 点击前二次核验，避免等待动画期间 Vue 虚拟列表复用该 DOM 节点导致误点他人
      const finalCore = extractCardCoreFields(found.card);
      const finalPlatformId = getCardPlatformId(found.card);
      const targetPid = String(candidateInfo.platformId || '').trim();
      const targetUid = candidateInfo.uid || '';
      const stillSamePerson =
        (targetPid && finalPlatformId === targetPid) ||
        (targetUid && finalCore.uid === targetUid) ||
        (found.matchedBy.startsWith('multi-feature(') && finalCore.name === normalizeSpace(candidateInfo.name || ''));

      if (!stillSamePerson) {
        return {
          success: false,
          opened: false,
          totalCardsOnPage,
          error: '页面列表刚刚发生滚动刷新，已阻止误点击'
        };
      }
      const nameEl = found.card.querySelector('.firstline .name') || found.card.querySelector('.name');
      if (nameEl) {
        nameEl.click();
        opened = true;
      }
    }
    return {
      success: true,
      opened,
      matchedBy: found.matchedBy,
      totalCardsOnPage
    };
  }

  // 直连入口：供 sidepanel 通过 scripting.executeScript 直接调用，彻底避免多 frame sendMessage 端口关闭问题
  window.__RINO_SCAN_PAGE__ = scanPageAndSave;
  window.__RINO_LOCATE_CARD__ = locateAndActOnCard;

  // 兼容保留 runtime.onMessage 监听
  const onRuntimeMessage = (msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    const hasCards = document.querySelectorAll('.info_content').length > 0;
    if (!hasCards && window !== window.top) return false;

    if (msg.type === 'SCAN_PAGE') {
      scanPageAndSave(msg.config).then(sendResponse);
      return true;
    }
    if (msg.type === 'SCROLL_TO_CARD' || msg.type === 'LOCATE_OR_OPEN_CARD') {
      locateAndActOnCard(msg).then(sendResponse);
      return true;
    }
    return false;
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  window.__RINO_CLEANUP__ = () => {
    clearInterval(pollTimer);
    try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch (_) {}
    try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch (_) {}
  };
})();
