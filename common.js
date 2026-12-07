// 共享工具与统一评分规则（供 content.js 与 sidepanel.js 共用，零构建依赖）
(function initRinoCommon(root) {
  if (root.RinoCommon && root.RinoCommon.VERSION === '1.1.0') return;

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

  const DEFAULT_CONFIG = {
    goodKeywords: [...DEFAULT_PRESETS[0].goodKeywords],
    badKeywords: [...DEFAULT_PRESETS[0].badKeywords],
    autoCollect: true
  };

  function normalizeSpace(str) {
    return String(str ?? '').replace(/\s+/g, ' ').trim();
  }

  function parseKeywords(str) {
    if (Array.isArray(str)) {
      return str.map(s => String(s).trim()).filter(Boolean);
    }
    return String(str || '')
      .split(/[,，]/)
      .map(s => s.trim())
      .filter(Boolean);
  }

  function simpleHash(str) {
    let hash = 0;
    const text = String(str ?? '');
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash) + text.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash).toString(36);
  }

  function clampScore(val) {
    const n = Number(val);
    if (Number.isNaN(n)) return 0;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hasTopSchoolTag(educations) {
    return (educations || []).some((e) => {
      const tag = String(e?.schoolTag || '');
      return tag.includes('985') || tag.includes('211') || tag.includes('双一流');
    });
  }

  function computeCandidateUid(name, metaSummary, works, educations) {
    const cleanName = normalizeSpace(name);
    if (!cleanName) return '';
    const rawSignature = [
      cleanName,
      normalizeSpace(metaSummary),
      (works || []).map(w => `${w.company || ''}${w.job || ''}${w.time || ''}`).join('|'),
      (educations || []).map(e => `${e.school || ''}${e.major || ''}`).join('|')
    ].join('::');
    return `${cleanName}_${simpleHash(rawSignature)}`;
  }

  function calculateCandidateScore({ matchedGood = [], matchedBad = [], isSelected = false, jobStatus = '', educations = [] }) {
    let score = 60 + matchedGood.length * 10 - matchedBad.length * 25;
    if (isSelected) score += 5;
    if (String(jobStatus || '').includes('急切')) score += 5;
    if (hasTopSchoolTag(educations)) score += 8;
    return clampScore(score);
  }

  function getLocalDateString(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  root.RinoCommon = {
    VERSION: '1.1.0',
    DEFAULT_PRESETS,
    DEFAULT_CONFIG,
    normalizeSpace,
    parseKeywords,
    simpleHash,
    clampScore,
    escapeHtml,
    hasTopSchoolTag,
    computeCandidateUid,
    calculateCandidateScore,
    getLocalDateString
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
