import { splitMoldBatch } from './moldBatch';
import html2canvas from 'html2canvas';
import { Experiment, Project, Sample, TestItem } from '../types';

export type CoreMetricKey = 'dia' | 'bc' | 'ct' | 'pwr';
export type SpecJudgeStatus = 'pass' | 'fail' | 'unknown';

export const SUMMARY_COLORS = {
  passBg: '#D9EAD3',
  passText: '#1E4620',
  failBg: '#F4CCCC',
  failText: '#7F1D1D',
  unknownBg: '#E7E6E6',
  unknownText: '#475569',
  headerBg: '#2F3E4E',
  headerSubBg: '#3D5066',
  headerText: '#FFFFFF',
  rawBgEven: '#FFFFFF',
  rawBgOdd: '#F7F9FB',
  borderColor: '#94A3B8',
  borderDark: '#1E293B',
} as const;

export const CORE_METRICS: {
  key: CoreMetricKey;
  label: string;
  fullTitle: string;
  defaultUnit: string;
  lensRowKey: 'dia' | 'bc' | 'ct' | 'fc';
}[] = [
  { key: 'dia', label: 'DIA', fullTitle: 'DIA 直徑', defaultUnit: 'mm', lensRowKey: 'dia' },
  { key: 'bc', label: 'BC', fullTitle: 'BC 基弧', defaultUnit: 'mm', lensRowKey: 'bc' },
  { key: 'ct', label: 'CT', fullTitle: 'CT 中心厚度', defaultUnit: 'μm', lensRowKey: 'ct' },
  { key: 'pwr', label: 'PWR', fullTitle: 'PWR 屈光度', defaultUnit: 'D', lensRowKey: 'fc' },
];

export interface MetricSpecRange {
  min?: number;
  max?: number;
  target?: number;
  unit?: string;
}

export interface MetricEvaluation {
  rawValues: number[];
  pieces: (number | null)[];
  mean: number | null;
  spec: MetricSpecRange;
  status: SpecJudgeStatus;
}

export interface ComboOverride {
  upperBatch?: string;
  upperCavity?: string;
  lowerBatch?: string;
  lowerPower?: string;
}

export function sampleDefectCount(sample: Sample | undefined, name: string) {
  const count = sample?.defects?.find(d => d.type === name)?.count;
  if (typeof count === 'number') return count;
  return sample?.lensRows?.filter(row =>
    row.defects?.[name] || (name === '紋路' && row.grainGrade === 'C')
  ).length ?? 0;
}

export interface MoldComboRecord {
  id: string; // `${experimentId}__${sampleId}`
  experimentId: string;
  experimentTitle: string;
  inspection: { sample: Sample; grades: string[]; gradeTotal: string };
  indices: (string | number)[];
  sampleId: string;
  sampleCode: string;
  upperBatch: string;
  upperCavity: string;
  lowerBatch: string;
  lowerPower: string;
  metrics: Record<CoreMetricKey, MetricEvaluation>;
  finalStatus: SpecJudgeStatus;
  failedItems: string[]; // e.g. ['DIA', 'PWR']
  missingItems: string[]; // e.g. ['CT']
}

/**
 * Format numeric measurement cleanly (preserves 3 decimals when 0 < |val| < 1, e.g. CT in mm, else 2 decimals)
 */
export const formatMetricNumber = (val: number | null | undefined): string => {
  if (val === null || val === undefined || Number.isNaN(val)) return '-';
  if (val !== 0 && Math.abs(val) < 1) {
    return val.toFixed(3);
  }
  return val.toFixed(2);
};

export const formatSpecRangeText = (spec?: MetricSpecRange): string => {
  if (!spec || (spec.min === undefined && spec.max === undefined)) return '未設規格';
  const minStr = spec.min !== undefined ? String(spec.min) : '-∞';
  const maxStr = spec.max !== undefined ? String(spec.max) : '+∞';
  return `${minStr} ~ ${maxStr}`;
};

export const getStatusCellStyle = (status: SpecJudgeStatus): { bg: string; color: string } => {
  if (status === 'pass') return { bg: SUMMARY_COLORS.passBg, color: SUMMARY_COLORS.passText };
  if (status === 'fail') return { bg: SUMMARY_COLORS.failBg, color: SUMMARY_COLORS.failText };
  return { bg: SUMMARY_COLORS.unknownBg, color: SUMMARY_COLORS.unknownText };
};

/**
 * Match a TestItem name to one of the 4 core metrics ('dia' | 'bc' | 'ct' | 'pwr')
 * or other report characteristic columns ('et1'..'et4').
 */
export const matchTestItemToMetric = (
  name?: string
): CoreMetricKey | 'et1' | 'et2' | 'et3' | 'et4' | null => {
  if (!name) return null;
  const clean = name.trim().toLowerCase().replace(/[\s\-_]/g, '');
  if (clean === 'dia' || clean.includes('直徑')) return 'dia';
  if (clean === 'bc' || clean.includes('基弧') || clean.includes('弧度')) return 'bc';
  if (clean === 'et1' || clean.includes('邊厚1')) return 'et1';
  if (clean === 'et2' || clean.includes('邊厚2')) return 'et2';
  if (clean === 'et3' || clean.includes('邊厚3')) return 'et3';
  if (clean === 'et4' || clean.includes('邊厚4')) return 'et4';
  if (clean === 'ct' || clean.includes('中心厚') || (clean.includes('厚度') && !clean.includes('邊'))) {
    return 'ct';
  }
  if (
    clean.includes('pwr') ||
    clean.includes('power') ||
    clean.includes('fc') ||
    clean.includes('屈光度') ||
    clean.includes('度數') ||
    clean.includes('焦距')
  ) {
    return 'pwr';
  }
  return null;
};

/**
 * Extract cavity token (e.g. "#3", "No.2", "3穴", "穴3", "C2") from a mold segment
 */
const extractCavityAndBatch = (segment: string): { batch: string; cavity: string } => {
  const s = segment.trim();
  if (!s) return { batch: '', cavity: '' };

  // Pattern 1: #3, #03, #3-1
  const hashMatch = s.match(/(#\s*[A-Za-z0-9\-]+)/);
  if (hashMatch) {
    const cav = hashMatch[1].replace(/\s+/g, '');
    const batch = s.replace(hashMatch[0], '').trim().replace(/^[-_:,/]+|[-_:,/]+$/g, '').trim();
    return { batch, cavity: cav };
  }

  // Pattern 2: 第3穴, 3穴, 穴3, 穴號3
  const holeMatch = s.match(/(?:第\s*(\d+)\s*穴|(\d+)\s*穴|穴號?\s*[:：]?\s*(\d+))/);
  if (holeMatch) {
    const num = holeMatch[1] || holeMatch[2] || holeMatch[3];
    const batch = s.replace(holeMatch[0], '').trim().replace(/^[-_:,/]+|[-_:,/]+$/g, '').trim();
    return { batch, cavity: `#${num}` };
  }

  // Pattern 3: Cav 2 / C2 / No.2 at end of string
  const cavMatch = s.match(/\b(?:cav(?:ity)?|no\.?)\s*(\d+)\b/i);
  if (cavMatch) {
    const batch = s.replace(cavMatch[0], '').trim().replace(/^[-_:,/]+|[-_:,/]+$/g, '').trim();
    return { batch, cavity: `#${cavMatch[1]}` };
  }

  // Pattern 4: Date/Batch followed by hyphen and 1-2 digit cavity, e.g. "20260529-3" or "0529-3"
  const dashMatch = s.match(/^([A-Za-z0-9]{4,})-(\d{1,2})$/);
  if (dashMatch) {
    return { batch: dashMatch[1], cavity: `#${dashMatch[2]}` };
  }

  return { batch: s, cavity: '' };
};

/**
 * Smart parser for Upper Mold Batch, Upper Cavity, Lower Mold Batch, and Lower Power
 */
export const parseSampleMoldAndPower = (
  sample: Sample,
  experiment: Experiment
): {
  upperBatch: string;
  upperCavity: string;
  lowerBatch: string;
  lowerPower: string;
} => {
  const moldRaw = (sample.moldBatchNumber || '').trim();
  const codeRaw = (sample.sampleCode || '').trim();

  const { upper: upperSegment, lower: lowerSegment } = splitMoldBatch(moldRaw);
  const parsedUpper = extractCavityAndBatch(upperSegment);
  let upperBatch = parsedUpper.batch;
  let upperCavity = parsedUpper.cavity;

  // Check if sampleCode also carries cavity info when moldBatchNumber didn't
  let cleanedSampleCode = codeRaw;
  if (!upperCavity && codeRaw) {
    const codeParsed = extractCavityAndBatch(codeRaw);
    if (codeParsed.cavity && codeParsed.batch) {
      upperCavity = codeParsed.cavity;
      cleanedSampleCode = codeParsed.batch;
    }
  }

  // Extract power from lowerSegment or sampleCode
  let lowerPower = '';
  let lowerBatch = lowerSegment;

  const isGenericSampleCode = /^(?:SMP|SAMPLE|S)[-_]?\d+$/i.test(cleanedSampleCode);
  const powerRegex = /([+-]?\d+(?:\.\d+)?\s*(?:度|D)\b|[+-]\d+\.\d{1,2}|平光)/i;

  if (!isGenericSampleCode && cleanedSampleCode) {
    lowerPower = cleanedSampleCode;
  } else {
    const lowerPwrMatch = lowerSegment.match(powerRegex);
    const titlePwrMatch = (experiment.title || '').match(powerRegex);
    if (lowerPwrMatch) {
      lowerPower = lowerPwrMatch[1].trim();
      lowerBatch = lowerSegment
        .replace(lowerPwrMatch[0], '')
        .trim()
        .replace(/^[-_:,/]+|[-_:,/]+$/g, '')
        .trim();
    } else if (titlePwrMatch) {
      lowerPower = titlePwrMatch[1].trim();
    } else {
      lowerPower = cleanedSampleCode || '-';
    }
  }

  if (!upperBatch) {
    upperBatch = sample.batchNumber || '-';
  }
  if (!upperCavity) {
    upperCavity = '#1';
  }
  if (!lowerBatch) {
    lowerBatch = '-';
  }
  if (!lowerPower) {
    lowerPower = '-';
  }

  return {
    upperBatch,
    upperCavity,
    lowerBatch,
    lowerPower,
  };
};

export const parseCavityOrder = (cavity: string): number => {
  const m = cavity.match(/\d+/);
  return m ? parseInt(m[0], 10) : 999999;
};

export const parsePowerOrder = (power: string): number => {
  const s = (power || '').trim();
  if (!s || s === '-') return 999999;
  if (s.includes('平光')) return 0;

  // Handle "800度", "-800度", "+200度" -> diopter progression 0 -> 100 -> 800 -> 1000
  const degMatch = s.match(/([+-]?\d+(?:\.\d+)?)\s*度/);
  if (degMatch) {
    const v = parseFloat(degMatch[1]);
    if (Number.isNaN(v)) return 999999;
    if (s.startsWith('+')) return -Math.abs(v >= 25 ? v / 100 : v);
    return Math.abs(v >= 25 ? v / 100 : v);
  }

  // Handle "-8.00D", "-8.00", "+2.50D"
  const numMatch = s.match(/[+-]?\d+(?:\.\d+)?/);
  if (numMatch) {
    const v = parseFloat(numMatch[0]);
    if (Number.isNaN(v)) return 999999;
    if (s.startsWith('+')) return -Math.abs(v);
    return Math.abs(v);
  }

  return 999999;
};

export const compareMoldCombos = (a: MoldComboRecord, b: MoldComboRecord): number => {
  const ub = a.upperBatch.localeCompare(b.upperBatch, 'zh-Hant', { numeric: true });
  if (ub !== 0) return ub;

  const uc = parseCavityOrder(a.upperCavity) - parseCavityOrder(b.upperCavity);
  if (uc !== 0) return uc;
  const ucStr = a.upperCavity.localeCompare(b.upperCavity, 'zh-Hant', { numeric: true });
  if (ucStr !== 0) return ucStr;

  const lp = parsePowerOrder(a.lowerPower) - parsePowerOrder(b.lowerPower);
  if (lp !== 0) return lp;

  const lb = a.lowerBatch.localeCompare(b.lowerBatch, 'zh-Hant', { numeric: true });
  if (lb !== 0) return lb;

  return a.lowerPower.localeCompare(b.lowerPower, 'zh-Hant', { numeric: true });
};

/**
 * Resolve specification for a given sample & metric key:
 * Priority: 1. Sample custom spec (樣品規格設定) -> 2. Project spec (專案規格設定) -> 3. TestItem master spec -> 4. Fallback spec override
 */
export const resolveMetricSpec = (
  metricKey: CoreMetricKey | 'et1' | 'et2' | 'et3' | 'et4',
  sample: Sample | undefined,
  project: Project | undefined,
  testItems: TestItem[],
  fallbackSpecs?: Partial<Record<CoreMetricKey, { min?: number; max?: number }>>
): MetricSpecRange => {
  const matchingItems = testItems.filter((ti) => matchTestItemToMetric(ti.name) === metricKey);

  // Prioritize the testItem actually linked in sample.results
  const sampleLinkedItem = sample?.results
    ?.map((r) => matchingItems.find((ti) => ti.id === r.testItemId))
    .find(Boolean);

  const orderedCandidates = sampleLinkedItem
    ? [sampleLinkedItem, ...matchingItems.filter((ti) => ti.id !== sampleLinkedItem.id)]
    : matchingItems;

  // 1. Sample custom specs (樣品規格設定)
  if (sample?.specs) {
    for (const ti of orderedCandidates) {
      const sSpec = sample.specs[ti.id];
      if (sSpec && (sSpec.min !== undefined || sSpec.max !== undefined)) {
        return {
          min: sSpec.min,
          max: sSpec.max,
          target: sSpec.target,
          unit: ti.unit,
        };
      }
    }
  }

  // 2. Project specs (專案規格設定)
  if (project?.specs) {
    for (const ti of orderedCandidates) {
      const pSpec = project.specs[ti.id];
      if (pSpec && (pSpec.min !== undefined || pSpec.max !== undefined)) {
        return {
          min: pSpec.min,
          max: pSpec.max,
          target: pSpec.target,
          unit: ti.unit,
        };
      }
    }
  }

  // 3. TestItem master default specs
  for (const ti of orderedCandidates) {
    if (ti.specMin !== undefined || ti.specMax !== undefined) {
      return {
        min: ti.specMin,
        max: ti.specMax,
        target: ti.targetValue,
        unit: ti.unit,
      };
    }
  }

  // 4. Optional fallback spec entered in report modal
  if (
    fallbackSpecs &&
    (metricKey === 'dia' || metricKey === 'bc' || metricKey === 'ct' || metricKey === 'pwr')
  ) {
    const fb = fallbackSpecs[metricKey];
    if (fb && (fb.min !== undefined || fb.max !== undefined)) {
      return {
        min: fb.min,
        max: fb.max,
        unit: orderedCandidates[0]?.unit,
      };
    }
  }

  return { unit: orderedCandidates[0]?.unit };
};

export const judgeValueAgainstSpec = (
  mean: number | null | undefined,
  spec: MetricSpecRange
): SpecJudgeStatus => {
  if (mean === null || mean === undefined || Number.isNaN(mean)) {
    return 'unknown';
  }
  const hasMin = spec.min !== undefined && spec.min !== null && !Number.isNaN(Number(spec.min));
  const hasMax = spec.max !== undefined && spec.max !== null && !Number.isNaN(Number(spec.max));
  if (!hasMin && !hasMax) {
    return 'unknown';
  }
  if (hasMin && mean < Number(spec.min)) return 'fail';
  if (hasMax && mean > Number(spec.max)) return 'fail';
  return 'pass';
};

/**
 * Build evaluated MoldComboRecord list from experiments & samples
 */
export const buildMoldComboRecords = (
  experiments: Experiment[],
  samplesByExp: Record<string, Sample[]>,
  projects: Project[],
  testItems: TestItem[],
  comboOverrides: Record<string, ComboOverride> = {},
  fallbackSpecs?: Partial<Record<CoreMetricKey, { min?: number; max?: number }>>
): MoldComboRecord[] => {
  const records: MoldComboRecord[] = [];

  experiments.forEach((exp) => {
    const project = projects.find((p) => p.id === exp.projectId);
    const samples = samplesByExp[exp.id] || [];

    samples.forEach((sample) => {
      const recordId = `${exp.id}__${sample.id}`;
      const parsed = parseSampleMoldAndPower(sample, exp);
      const ov = comboOverrides[recordId] || {};

      const upperBatch = (ov.upperBatch ?? parsed.upperBatch).trim() || '-';
      const upperCavity = (ov.upperCavity ?? parsed.upperCavity).trim() || '-';
      const lowerBatch = (ov.lowerBatch ?? parsed.lowerBatch).trim() || '-';
      const lowerPower = (ov.lowerPower ?? parsed.lowerPower).trim() || '-';

      const metrics = {} as Record<CoreMetricKey, MetricEvaluation>;

      CORE_METRICS.forEach((m) => {
        const matchingItemIds = testItems
          .filter((ti) => matchTestItemToMetric(ti.name) === m.key)
          .map((ti) => ti.id);

        const numeric = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
        const lens = (sample.lensRows || []).map(row => numeric(row?.[m.lensRowKey]));
        const result = sample.results?.find(r => matchingItemIds.includes(r.testItemId));
        const pieces = lens.some(v => v !== null) ? lens : (result?.rawValues || []).map(numeric);
        const rawValues = pieces.filter((v): v is number => v !== null);

        const mean =
          rawValues.length > 0
            ? rawValues.reduce((acc, v) => acc + v, 0) / rawValues.length
            : null;

        const spec = resolveMetricSpec(m.key, sample, project, testItems, fallbackSpecs);
        const status = judgeValueAgainstSpec(mean, spec);

        metrics[m.key] = {
          pieces,
          rawValues,
          mean,
          spec: { ...spec, unit: spec.unit || m.defaultUnit },
          status,
        };
      });

      const failedItems: string[] = [];
      const missingItems: string[] = [];

      CORE_METRICS.forEach((m) => {
        const st = metrics[m.key].status;
        if (st === 'fail') failedItems.push(m.label);
        else if (st === 'unknown') missingItems.push(m.label);
      });

      // Final combination judgment rules:
      // 1. Any item fails -> 'fail'
      // 2. All 4 items pass -> 'pass'
      // 3. Any item lacks all measurement data or spec (and none failed) -> 'unknown' (cannot be judged pass)
      let finalStatus: SpecJudgeStatus = 'unknown';
      if (failedItems.length > 0) {
        finalStatus = 'fail';
      } else if (missingItems.length === 0) {
        finalStatus = 'pass';
      } else {
        finalStatus = 'unknown';
      }

      const lenses = sample.lensRows || [];
      const grades = lenses.map(row => row?.grainGrade || '—');
      const gradeTotal = (['A','B','C'] as const).map(k => {
        const count = sample[('grade' + k) as 'gradeA' | 'gradeB' | 'gradeC'] ?? grades.filter(g => g === k).length;
        return count ? k + '×' + count : '';
      }).filter(Boolean).join('、') || '—';
      records.push({
        inspection: { sample, grades, gradeTotal },
        indices: (sample.lensRows || []).map((row,i) => row?.index ?? i+1),
        id: recordId,
        experimentId: exp.id,
        experimentTitle: exp.title,
        sampleId: sample.id,
        sampleCode: sample.sampleCode,
        upperBatch,
        upperCavity,
        lowerBatch,
        lowerPower,
        metrics,
        finalStatus,
        failedItems,
        missingItems,
      });
    });
  });

  return records.sort(compareMoldCombos);
};

export const escapeHtml = (str: string | number | undefined | null): string => {
  if (str === undefined || str === null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
};

const buildColorLegendHtml = (): string => `
  <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 14px; font-size: 11px; color: #334155; margin-bottom: 10px;">
    <span style="display: inline-flex; align-items: center; gap: 5px;">
      <span style="display: inline-block; width: 14px; height: 14px; background: ${SUMMARY_COLORS.passBg}; border: 1px solid #94A3B8; border-radius: 3px;"></span>
      <strong>合格 (#D9EAD3)</strong>
    </span>
    <span style="display: inline-flex; align-items: center; gap: 5px;">
      <span style="display: inline-block; width: 14px; height: 14px; background: ${SUMMARY_COLORS.failBg}; border: 1px solid #94A3B8; border-radius: 3px;"></span>
      <strong>不合格 (#F4CCCC)</strong>
    </span>
    <span style="display: inline-flex; align-items: center; gap: 5px;">
      <span style="display: inline-block; width: 14px; height: 14px; background: ${SUMMARY_COLORS.unknownBg}; border: 1px solid #94A3B8; border-radius: 3px;"></span>
      <strong>缺少數據或無法判定 (#E7E6E6)</strong>
    </span>
  </div>
`;

// 圖片 A、B 共用逐片表格，所有度數依序列在同一張表。
type InspectionOptions = { defectColumns?: string[]; defects?: boolean; grades?: boolean };
function rawReport(records: MoldComboRecord[], metrics: typeof CORE_METRICS, subtitle?: string, options: InspectionOptions = {}) {
  const single = metrics.length === 1 ? metrics[0] : undefined;
  const title = single ? '圖片 A：' + single.label + ' 原始量測數據表' : '圖片 B：全部原始數據彙整表 (DIA / BC / CT / PWR)';
  const border = 'border:1px solid #c5cdd4;text-align:center;height:28px;padding:2px 5px;overflow-wrap:anywhere;';
  const group = [...records].sort((a,b) => parsePowerOrder(a.lowerPower) - parsePowerOrder(b.lowerPower) || compareMoldCombos(a,b));
  const showUpper = new Set(records.map(r => r.upperBatch)).size > 1;
  const showExperiment = new Set(records.map(r => r.experimentId)).size > 1;
  const columns = [...(showExperiment ? ['實驗'] : []), ...(showUpper ? ['上蓋批次'] : []), '下蓋批次','度數','上蓋穴號','片號', ...metrics.map(m => m.label)];
  const defectNames = options.defects ? options.defectColumns ?? [] : [];
  const defectStart = columns.length;
  columns.push(...defectNames);
  if (options.grades) columns.push('紋路等級');
  const widths = columns.map((name,i) => i >= defectStart && i < defectStart + defectNames.length ? 60 : name === '實驗' ? 124 : name.includes('批次') ? 94 : name === '片號' ? 48 : 68);
  const width = Math.max(single ? 510 : 600, widths.reduce((a,b) => a+b, 0));
  const headStyle = border + 'background:#34495e;color:white;font-weight:700;';
  const edge = '2px solid #34495e';
  const head = (name: string, column: number, level: 'full' | 'group' | 'sub' = 'full') => {
    const group = level === 'group';
    const last = column + (group ? defectNames.length : 1) === columns.length;
    const span = group ? 'colspan="' + defectNames.length + '"' :
      defectNames.length && level === 'full' ? 'rowspan="2"' : '';
    const frame = single ? '' : [
      level !== 'sub' && 'border-top:' + edge,
      !group && 'border-bottom:' + edge,
      column === 0 && 'border-left:' + edge,
      last && 'border-right:' + edge,
    ].filter(Boolean).join(';');
    return '<th ' + span + ' style="' + headStyle + frame + '">' + escapeHtml(name) + '</th>';
  };
  const header = defectNames.length
    ? '<tr>' + columns.slice(0, defectStart).map((n,i) => head(n,i)).join('')
      + head('鏡片缺陷', defectStart, 'group')
      + (options.grades ? head('紋路等級', columns.length - 1) : '') + '</tr><tr>'
      + defectNames.map((n,i) => head(n,defectStart + i,'sub')).join('') + '</tr>'
    : '<tr>' + columns.map((n,i) => head(n,i)).join('') + '</tr>';
  let details = '';
  if (single) {
    const specs = records.map(r => r.metrics[single.key].spec);
    const units = [...new Set(specs.map(s => s.unit || single.defaultUnit))].join(' / ') || single.defaultUnit;
    const ranges = [...new Set(specs.map(s => formatSpecRangeText(s) + (s.min == null && s.max == null ? '' : ' ' + (s.unit || single.defaultUnit))))];
    details = '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:18px;margin-bottom:10px;font-size:12px">' +
      '<span><b style="font-size:14px">' + single.fullTitle + ' 原始量測數據矩陣表</b> (單位: ' + escapeHtml(units) + ')</span>' +
      '<b>規格: ' + escapeHtml(ranges.join(' / ') || '未設規格') + '</b></div>';
  }
  let index = 0;
  const rows = group.map(r => {
    const count = Math.max(r.indices.length, ...metrics.map(m => r.metrics[m.key].pieces.length));
    return Array.from({length: count + 1}, (_,i) => {
      const avg = i === count;
      const bg = index++ % 2 ? '#f7f9fb' : '#fff';
      const cavity = /^\d+$/.test(r.upperCavity) ? '#' + r.upperCavity : r.upperCavity;
      const labels = [...(showExperiment ? [r.experimentTitle] : []), ...(showUpper ? [r.upperBatch] : []), r.lowerBatch,r.lowerPower,cavity,avg ? '平均' : r.indices[i] ?? i+1];
      const cell = (value: string | number, column: number, fill = bg) => {
        const frame = single ? '' : [
          i === 0 && 'border-top:' + edge,
          avg && 'border-bottom:' + edge,
          column === 0 && 'border-left:' + edge,
          column === columns.length - 1 && 'border-right:' + edge,
        ].filter(Boolean).join(';');
        return '<td style="' + border + 'background:' + fill + ';' + frame + '">' + escapeHtml(value) + '</td>';
      };
      const cells = metrics.map(({key}, j) => {
        const data = r.metrics[key];
        const value = avg ? data.mean : data.pieces[i];
        const digits = (key === 'ct' ? 3 : 2) + Number(avg);
        const sign = key === 'pwr' && value != null && value > 0 ? '+' : '';
        const text = value == null ? '—' : sign + value.toFixed(digits);
        const fill = avg ? getStatusCellStyle(data.status).bg : bg;
        return cell(text, labels.length + j, fill);
      });
      const inspection = r.inspection;
      const extra = (value: string) => cells.push(cell(value ?? '—', labels.length + cells.length));
      const lens = inspection.sample.lensRows?.[i];
      for (const name of defectNames) {
        const grain = name === '紋路' && lens?.grainGrade;
        const recorded = grain || (lens?.defects && Object.keys(lens.defects).length);
        const marked = lens?.defects?.[name] || (grain && lens.grainGrade === 'C');
        extra(avg ? String(sampleDefectCount(inspection.sample, name)) : !recorded ? '—' : marked ? '✓' : '');
      }
      if (options.grades) extra(avg ? inspection.gradeTotal : inspection.grades[i]);
      return `<tr data-piece="${i}" style="background:${bg}">${labels.map((v, j) => cell(v, j)).join('')}${cells.join('')}</tr>`;
    }).join('');
  }).join('');
  return wrapStandaloneChartHtml(title, subtitle, details + buildColorLegendHtml() + `<div style="width:100%">
      <table style="width:100%;table-layout:fixed;border-collapse:collapse;font-size:13px;font-weight:400;color:#23303d;line-height:1.4">
      <colgroup>${widths.map(w => `<col style="width:${w}px">`).join('')}</colgroup>
      <thead>${header}</thead>
      <tbody>${rows}</tbody></table>${rows ? "" : "目前無可顯示的樣品"}${options.defects || options.grades ? '<small>平均列顯示各類片數，— 表示無逐片紀錄。</small>' : ""}</div>`, width);
}

export const generateImageASingleMetricHtml = (
  records: MoldComboRecord[], metricKey: CoreMetricKey, _options?: { reportSubtitle?: string }
) => rawReport(records, CORE_METRICS.filter(m => m.key === metricKey), _options?.reportSubtitle);

export const generateImageBAllRawHtml = (records: MoldComboRecord[], reportSubtitle?: string, options?: InspectionOptions) =>
  rawReport(records, CORE_METRICS, reportSubtitle, options);

/**
 * 圖片 C：全部搭配組合平均值彙整表
 * 欄位：上蓋批次 | 上蓋穴號 | 下蓋批次 | 下蓋度數 | DIA | BC | CT | PWR | 最終判定
 */
export const generateImageCAllMeansHtml = (
  records: MoldComboRecord[],
  reportSubtitle?: string
): string => {
  const sorted = [...records].sort(compareMoldCombos);

  const rowsHtml =
    sorted.length === 0
      ? `<tr><td colspan="9" style="padding: 18px; background: ${SUMMARY_COLORS.unknownBg}; color: #475569; border: 1px solid ${SUMMARY_COLORS.borderColor};">目前無搭配組合數據</td></tr>`
      : sorted
          .map((rec, idx) => {
            const metaBg = idx % 2 === 0 ? SUMMARY_COLORS.rawBgEven : SUMMARY_COLORS.rawBgOdd;

            const metricCells = CORE_METRICS.map((m) => {
              const ev = rec.metrics[m.key];
              const st = getStatusCellStyle(ev.status);
              const valStr = ev.mean !== null ? formatMetricNumber(ev.mean) : '-';
              return `<td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${st.bg}; color: ${st.color}; font-weight: bold; padding: 6px 10px; font-family: 'JetBrains Mono', Consolas, monospace;">${valStr}</td>`;
            }).join('');

            const finalStyle = getStatusCellStyle(rec.finalStatus);
            const finalLabel =
              rec.finalStatus === 'pass'
                ? '合格'
                : rec.finalStatus === 'fail'
                  ? '不合格'
                  : '待判定 / 缺數據';

            return `
              <tr>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; font-weight: bold; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.upperBatch)}</td>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; font-weight: bold; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.upperCavity)}</td>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.lowerBatch)}</td>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; font-weight: bold; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.lowerPower)}</td>
                ${metricCells}
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${finalStyle.bg}; color: ${finalStyle.color}; font-weight: bold; padding: 6px 12px; white-space: nowrap;">${finalLabel}</td>
              </tr>
            `;
          })
          .join('');

  const passCount = sorted.filter((r) => r.finalStatus === 'pass').length;
  const judgedCount = sorted.filter((r) => r.finalStatus !== 'unknown').length;

  const content = `
    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
      ${buildColorLegendHtml()}
      <div style="font-size: 12px; font-weight: bold; color: #1E293B; margin-bottom: 10px;">
        總組合數：${sorted.length} 組 ｜ 已完成判定：${judgedCount} 組 ｜ 四項皆合格：${passCount} 組
      </div>
    </div>
    <table style="width: 100%; border-collapse: collapse; border: 2px solid ${SUMMARY_COLORS.borderDark}; text-align: center; font-size: 12px;">
      <thead>
        <tr>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">上蓋批次</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">上蓋穴號</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">下蓋批次</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">下蓋度數</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">DIA</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">BC</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">CT</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">PWR</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 12px; white-space: nowrap;">最終判定</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  `;

  return wrapStandaloneChartHtml('圖片 C：全部搭配組合平均值彙整表', reportSubtitle, content);
};

/**
 * 圖片 D：四項規格皆合格的搭配組合表
 * 只顯示 DIA、BC、CT、PWR 四項皆合格之組合，依上蓋批次、上蓋穴號及下蓋度數排序
 * 欄位：上蓋批次 | 上蓋穴號 | 下蓋批次 | 下蓋度數 | DIA | BC | CT | PWR
 */
export const generateImageDQualifiedOnlyHtml = (
  records: MoldComboRecord[],
  reportSubtitle?: string
): string => {
  const qualified = records
    .filter((r) => r.finalStatus === 'pass')
    .sort(compareMoldCombos);

  const rowsHtml =
    qualified.length === 0
      ? `<tr><td colspan="8" style="padding: 20px; background: ${SUMMARY_COLORS.unknownBg}; color: #475569; font-weight: bold; border: 1px solid ${SUMMARY_COLORS.borderColor};">目前尚無四項規格（DIA、BC、CT、PWR）皆合格之搭配組合</td></tr>`
      : qualified
          .map((rec, idx) => {
            const metaBg = idx % 2 === 0 ? SUMMARY_COLORS.rawBgEven : SUMMARY_COLORS.rawBgOdd;
            const metricCells = CORE_METRICS.map((m) => {
              const ev = rec.metrics[m.key];
              const valStr = ev.mean !== null ? formatMetricNumber(ev.mean) : '-';
              return `<td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${SUMMARY_COLORS.passBg}; color: ${SUMMARY_COLORS.passText}; font-weight: bold; padding: 6px 10px; font-family: 'JetBrains Mono', Consolas, monospace;">${valStr}</td>`;
            }).join('');

            return `
              <tr>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; font-weight: bold; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.upperBatch)}</td>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; font-weight: bold; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.upperCavity)}</td>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.lowerBatch)}</td>
                <td style="border: 1px solid ${SUMMARY_COLORS.borderColor}; background: ${metaBg}; font-weight: bold; padding: 6px 10px; white-space: nowrap;">${escapeHtml(rec.lowerPower)}</td>
                ${metricCells}
              </tr>
            `;
          })
          .join('');

  const content = `
    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;">
      <div style="font-size: 12px; color: #334155;">
        僅篩選 <strong>DIA、BC、CT、PWR</strong> 四項平均值皆符合規格之合格模具搭配組合（依上蓋批次、上蓋穴號、下蓋度數排序）
      </div>
      <div style="font-size: 12px; font-weight: bold; color: ${SUMMARY_COLORS.passText}; background: ${SUMMARY_COLORS.passBg}; padding: 3px 10px; border-radius: 4px; border: 1px solid #94A3B8;">
        合格可用組合：共 ${qualified.length} 組
      </div>
    </div>
    <table style="width: 100%; border-collapse: collapse; border: 2px solid ${SUMMARY_COLORS.borderDark}; text-align: center; font-size: 12px;">
      <thead>
        <tr>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">上蓋批次</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">上蓋穴號</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">下蓋批次</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">下蓋度數</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">DIA</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">BC</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">CT</th>
          <th style="background: ${SUMMARY_COLORS.headerBg}; color: ${SUMMARY_COLORS.headerText}; border: 1px solid #475569; padding: 8px 10px; white-space: nowrap;">PWR</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  `;

  return wrapStandaloneChartHtml('圖片 D：四項規格皆合格的搭配組合表', reportSubtitle, content);
};

const wrapStandaloneChartHtml = (
  title: string,
  subtitle: string | undefined,
  innerHtml: string,
  compactWidth?: number
): string => `
  <div style="font-family: Arial, 'Microsoft JhengHei', '微軟正黑體', sans-serif; color: #0F172A; background: #FFFFFF; ${compactWidth ? 'padding:12px; width:' + (compactWidth + 24) + 'px; overflow-wrap:anywhere;' : 'padding:20px 24px; min-width:780px; width:max-content; max-width:1800px;'} box-sizing: border-box;">
    <div style="border-bottom: 2px solid ${SUMMARY_COLORS.headerBg}; padding-bottom: 10px; margin-bottom: 14px; display: flex; align-items: baseline; justify-content: space-between; gap: 6px 14px; flex-wrap:wrap;">
      <div style="font-size: 18px; font-weight: bold; color: ${SUMMARY_COLORS.headerBg}; letter-spacing: 0.5px;">
        ${escapeHtml(title)}
      </div>
      ${
        subtitle
          ? `<div style="font-size: 12px; color: #475569; font-weight: 600;">${escapeHtml(subtitle)}</div>`
          : ''
      }
    </div>
    ${innerHtml}
  </div>
`;

export const reportDocument = (pureHtml: string) => `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <style>
            * { box-sizing: border-box; }
            html, body {
              margin: 0;
              padding: 0;
              background: #FFFFFF;
              font-family: Arial, "Microsoft JhengHei", "微軟正黑體", sans-serif;
              -webkit-font-smoothing: antialiased;
            }
            table { border-collapse: collapse; }
            td, th { text-align: center; vertical-align: middle; }
          </style>
        </head>
        <body>
          ${pureHtml}
        </body>
      </html>
    `;

// Reflow the report before rasterizing. Keep the title, legend and table headers on every page.
export function landscapePages(root: HTMLElement): string[] {
  const table = root.querySelector('table');
  const body = table?.tBodies[0];
  if (!table || !body) throw new Error('找不到可排版的表格');
  const summary = !table.tHead;
  const width = Math.max(1088, root.scrollWidth);
  Object.assign(root.style, { width: width + 'px', maxWidth: 'none', padding: '22px 26px' });
  if (summary) table.parentElement!.style.maxWidth = 'none';
  table.style.width = '100%';
  if (table.tHead) {
    table.style.fontSize = '15px';
  }
  const rows = Array.from(body.rows).slice(summary ? 5 : 0);
  const footer = root.ownerDocument.createElement('div');
  footer.style.cssText = 'font:12px/20px Arial;color:#475569;text-align:right;margin-top:6px';
  footer.textContent = '1 / 1';
  root.append(footer);
  const available = Math.floor(width * 9 / 16) - 4;
  const groups: HTMLTableRowElement[][] = [];
  for (const row of rows) {
    if (!row.hasAttribute('data-piece') || row.dataset.piece === '0' || !groups.length) groups.push([]);
    groups[groups.length - 1].push(row);
    row.remove();
  }
  const pages: HTMLTableRowElement[][] = [];
  let current: HTMLTableRowElement[] = [];
  const flush = () => {
    pages.push(current);
    current.forEach(row => row.remove());
    current = [];
  };
  for (const group of groups) {
    body.append(...group);
    if (root.scrollHeight > available && current.length) flush();
    if (root.scrollHeight <= available || group.length === 1) {
      current.push(...group);
      continue;
    }
    // A single sample may be taller than a slide. Split only at row boundaries.
    group.forEach(row => row.remove());
    for (const row of group) {
      body.append(row);
      if (root.scrollHeight > available && current.length) flush();
      current.push(row);
    }
  }
  if (current.length || !pages.length) flush();
  return pages.map((page, i) => {
    body.append(...page);
    footer.textContent = (i + 1) + ' / ' + pages.length;
    const html = root.innerHTML;
    page.forEach(row => row.remove());
    return html;
  });
}

function landscapeCanvas(source: HTMLCanvasElement) {
  const output = document.createElement('canvas');
  output.width = 1920;
  output.height = 1080;
  const ctx = output.getContext('2d');
  if (!ctx) throw new Error('無法產生 16:9 圖片');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, output.width, output.height);
  const ratio = Math.min(output.width / source.width, output.height / source.height);
  const w = source.width * ratio;
  const h = source.height * ratio;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, (output.width - w) / 2, (output.height - h) / 2, w, h);
  return output;
}

/**
 * Render any pure HTML table string to a high-resolution PNG and trigger browser download
 * Uses an isolated hidden iframe (avoiding Tailwind v4 oklch issues) and Blob URL (no 2MB data URL limit).
 */
export const downloadHtmlAsPng = async (
  pureHtml: string,
  filename: string,
  scale = 2,
  layout: 'original' | 'wide' = 'original'
): Promise<void> => {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.left = '0';
  iframe.style.top = '0';
  iframe.style.width = '1400px';
  iframe.style.height = '900px';
  iframe.style.opacity = '0.01';
  iframe.style.pointerEvents = 'none';
  iframe.style.zIndex = '-99999';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  try {
    const doc = iframe.contentWindow?.document;
    if (!doc) throw new Error('無法建立圖片渲染畫布');

    doc.open();
    doc.write(reportDocument(pureHtml));
    doc.close();

    await new Promise((r) => setTimeout(r, 180));

    const targetEl = doc.body.firstElementChild as HTMLElement | null;
    if (!targetEl) throw new Error('找不到要匯出的表格元素');

    const wide = layout === 'wide';
    await doc.fonts.ready;
    const pages = wide ? landscapePages(targetEl) : [null];
    for (const [index, page] of pages.entries()) {
      if (page !== null) targetEl.innerHTML = page;
      // Expand iframe dimensions to match full content width & height so wide/tall tables never clip
      const fullW = Math.max(820, targetEl.scrollWidth + 32);
      const fullH = Math.max(300, targetEl.scrollHeight + 32);
      iframe.style.width = `${fullW}px`;
      iframe.style.height = `${fullH}px`;

      await new Promise((r) => setTimeout(r, 80));

      // Apply baseline Y-offset calibration in Chromium so table text is dead-center vertically
      const win = iframe.contentWindow;
      const targetCtxClasses: (typeof CanvasRenderingContext2D)[] = [CanvasRenderingContext2D];
      if (
        win &&
        (win as any).CanvasRenderingContext2D &&
        (win as any).CanvasRenderingContext2D !== CanvasRenderingContext2D
      ) {
        targetCtxClasses.push((win as any).CanvasRenderingContext2D);
      }

      const origFillTexts = targetCtxClasses.map((c) => c.prototype.fillText);
      const origStrokeTexts = targetCtxClasses.map((c) => c.prototype.strokeText);

      targetCtxClasses.forEach((c, idx) => {
        const origFill = origFillTexts[idx];
        const origStroke = origStrokeTexts[idx];
        c.prototype.fillText = function (text: string, x: number, y: number, maxWidth?: number) {
          const adjustedY = y - 2.4;
          return typeof maxWidth === 'number'
            ? origFill.call(this, text, x, adjustedY, maxWidth)
            : origFill.call(this, text, x, adjustedY);
        };
        c.prototype.strokeText = function (text: string, x: number, y: number, maxWidth?: number) {
          const adjustedY = y - 2.4;
          return typeof maxWidth === 'number'
            ? origStroke.call(this, text, x, adjustedY, maxWidth)
            : origStroke.call(this, text, x, adjustedY);
        };
      });

      let canvas: HTMLCanvasElement;
      try {
        canvas = await html2canvas(targetEl, {
          scale,
          useCORS: true,
          logging: false,
          backgroundColor: '#FFFFFF',
          width: targetEl.scrollWidth,
          height: targetEl.scrollHeight,
          windowWidth: fullW,
          windowHeight: fullH,
        });
      } finally {
        targetCtxClasses.forEach((c, idx) => {
          c.prototype.fillText = origFillTexts[idx];
          c.prototype.strokeText = origStrokeTexts[idx];
        });
      }

      const blob = await new Promise<Blob | null>((resolve) =>
        (wide ? landscapeCanvas(canvas) : canvas).toBlob((b) => resolve(b), 'image/png')
      );
      if (!blob) throw new Error('無法編碼 PNG 圖片');

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const suffix = wide ? '_16x9' + (pages.length > 1 ? '_' + String(index + 1).padStart(2, '0') : '') : '';
      link.download = filename.replace(/\.png$/i, '') + suffix + '.png';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  } finally {
    if (document.body.contains(iframe)) {
      document.body.removeChild(iframe);
    }
  }
};
