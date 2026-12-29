import { LandscapePreview } from './LandscapePreview';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { toast } from 'sonner';
import { 
  X, 
  Download, 
  Printer, 
  Plus, 
  Trash2, 
  FileSpreadsheet, 
  Layers, 
  Sliders, 
  Info,
  Maximize2,
  Minimize2,
  ChevronDown,
  FileDown,
  Loader2,
  Database,
  Settings2,
  Image as ImageIcon,
  CheckSquare
} from 'lucide-react';
import { cn } from '../lib/utils';
import { Experiment, Project, Sample, TestItem, DefectMaster } from '../types';
import {
  getPersistentSamples,
  getPersistentTestItems,
  getPersistentDefectMasters,
  getPersistentProjects
} from '../lib/persistence';
import {
  CORE_METRICS,
  CoreMetricKey,
  ComboOverride,
  SUMMARY_COLORS,
  buildMoldComboRecords,
  sampleDefectCount,
  downloadHtmlAsPng,
  formatSpecRangeText,
  generateImageASingleMetricHtml,
  generateImageBAllRawHtml,
  generateImageCAllMeansHtml,
  generateImageDQualifiedOnlyHtml,
  escapeHtml,
  getStatusCellStyle,
  judgeValueAgainstSpec,
  resolveMetricSpec,
} from '../lib/summaryChartGenerator';

// 表頭使用獨立的 36 格網格，兩列標籤均佔 1/9，其餘空間平均分給各值。
const headerPairs = (count: 3 | 4) =>
  Array.from({ length: count * 2 }, (_, i) => ((i % 2 === 0 ? 4 : 36 / count - 4) / 36 * 100) + '%');

const ctFormat = new Intl.NumberFormat('en-US', {
  useGrouping: false, minimumFractionDigits: 3, maximumFractionDigits: 3,
});

const moldKeys = ['upperBatch','upperCavity','lowerBatch','lowerPower'] as const;
const moldLabels = ['上蓋批次','上蓋穴號','下蓋批次','下蓋度數'];

function getSampleCount(sample: Sample): number | undefined {
  if (sample.lensRows?.length) return sample.lensRows.length;
  return sample.results?.reduce((max, result) => Math.max(max, result.rawValues?.length ?? 0), 0) || undefined;
}

export interface ReportRow {
  id: string;
  sampleCode: string;
  sampleCount?: number;
  dia: string | number;
  bc: string | number;
  ct: string | number;
  et1: string | number;
  et2: string | number;
  et3: string | number;
  et4: string | number;
  power: string | number; // 度數 (D)
  defects: Record<string, number>; // 動態缺陷字典: { '雙邊': 1, '凹頂': 0, ... }
  gradeA: string | number; // A級 合格片
  gradeB: string | number; // B級 合格片
  gradeC: string | number; // C級 不良片
}

export interface ReportBlock {
  experimentId: string;
  experimentTitle: string;
  batchNumber: string;        // 生產批號
  measureDate: string;        // 量測日期
  operator: string;           // 檢測人員
  formulationName: string;    // 材料名稱/批次
  prepareTime: string;        // 配置時間
  curingEquipment: string;    // 固化設備
  curingEnergy: string;       // 固化能量
  defectColumns: string[];    // 該實驗實際擁有的缺陷種類欄位清單
  rows: ReportRow[];
}

export interface CandidateDefect {
  name: string;
  code?: string;
  severity?: 'Minor' | 'Major' | 'Critical';
  description?: string;
  source: 'master' | 'sample' | 'preset';
}

export type ExportCharKey = 'dia' | 'bc' | 'ct' | 'et1' | 'et2' | 'et3' | 'et4' | 'power';
export type ExportToggleKey = ExportCharKey | 'defects' | 'grades';

const EXPORT_CHAR_COLUMNS: {
  key: ExportCharKey;
  label: string;
  unit: string;
  excelHeader: string;
}[] = [
  { key: 'dia', label: 'DIA', unit: '(mm)', excelHeader: 'DIA\n(mm)' },
  { key: 'bc', label: 'BC', unit: '(mm)', excelHeader: 'BC\n(mm)' },
  { key: 'ct', label: 'CT', unit: '(um)', excelHeader: 'CT\n(um)' },
  { key: 'et1', label: 'ET-1', unit: '(um)', excelHeader: 'ET-1\n(um)' },
  { key: 'et2', label: 'ET-2', unit: '(um)', excelHeader: 'ET-2\n(um)' },
  { key: 'et3', label: 'ET-3', unit: '(um)', excelHeader: 'ET-3\n(um)' },
  { key: 'et4', label: 'ET-4', unit: '(um)', excelHeader: 'ET-4\n(um)' },
  { key: 'power', label: '度數', unit: '(D)', excelHeader: '度數\n(D)' },
];

const EXPORT_TOGGLE_OPTIONS: { key: ExportToggleKey; label: string }[] = [
  { key: 'dia', label: 'DIA' },
  { key: 'bc', label: 'BC' },
  { key: 'ct', label: 'CT' },
  { key: 'et1', label: 'ET-1' },
  { key: 'et2', label: 'ET-2' },
  { key: 'et3', label: 'ET-3' },
  { key: 'et4', label: 'ET-4' },
  { key: 'power', label: '度數 (FC)' },
  { key: 'defects', label: '鏡片缺陷' },
  { key: 'grades', label: '出貨標準分級' },
];

const ALL_EXPORT_TOGGLES_ON: Record<ExportToggleKey, boolean> = {
  dia: true,
  bc: true,
  ct: true,
  et1: true,
  et2: true,
  et3: true,
  et4: true,
  power: true,
  defects: true,
  grades: true,
};

interface DataSummaryExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  experiments: Experiment[];
  initialExperimentId?: string;
}

export const DataSummaryExportModal: React.FC<DataSummaryExportModalProps> = ({
  isOpen,
  onClose,
  experiments,
  initialExperimentId
}) => {
  const [reportBlocks, setReportBlocks] = useState<ReportBlock[]>([]);
  const [activeExpId, setActiveExpId] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [isExportingPDF, setIsExportingPDF] = useState(false);
  const [exportMode, setExportMode] = useState<'multi-sheet' | 'single-sheet'>('multi-sheet');
  const [includeSummaryRow, setIncludeSummaryRow] = useState<boolean>(true);
  const [previewAllStacked, setPreviewAllStacked] = useState<boolean>(false);
  const [isFullScreen, setIsFullScreen] = useState<boolean>(false);
  const [isExportModeModalOpen, setIsExportModeModalOpen] = useState<boolean>(false);
  const [exportToggles, setExportToggles] = useState<Record<ExportToggleKey, boolean>>(
    ALL_EXPORT_TOGGLES_ON
  );

  const handleToggleExportItem = (key: ExportToggleKey) => {
    setExportToggles(prev => {
      const nextVal = !prev[key];
      const nextState = { ...prev, [key]: nextVal };
      const hasAny = EXPORT_TOGGLE_OPTIONS.some(opt => nextState[opt.key]);
      if (!hasAny) {
        toast.warning('至少需勾選一項要輸出的檢測項目');
        return prev;
      }
      return nextState;
    });
  };

  // 基礎資料設定中的「缺陷與等級定義」主檔
  const [dbDefectMasters, setDbDefectMasters] = useState<DefectMaster[]>([]);
  // 樣品中出現過的所有缺陷名稱
  const [allRecordedDefects, setAllRecordedDefects] = useState<string[]>([]);
  const [loadedProjects, setLoadedProjects] = useState<Project[]>([]);
  const [loadedTestItems, setLoadedTestItems] = useState<TestItem[]>([]);
  const [loadedSamplesByExp, setLoadedSamplesByExp] = useState<Record<string, Sample[]>>({});

  // 圖表檢視分頁：原本數據彙整表 + 圖片 A ~ D
  const [chartViewTab, setChartViewTab] = useState<
    'summary' | 'imageA' | 'imageB' | 'imageC' | 'imageD'
  >('summary');
  const [imageAMetricFilter, setImageAMetricFilter] = useState<'all' | CoreMetricKey>('all');
  const [showComboEditor, setShowComboEditor] = useState<boolean>(false);
  const [comboOverrides, setComboOverrides] = useState<Record<string, ComboOverride>>({});
  const [fallbackSpecInputs, setFallbackSpecInputs] = useState<
    Record<CoreMetricKey, { min: string; max: string }>
  >({
    dia: { min: '', max: '' },
    bc: { min: '', max: '' },
    ct: { min: '', max: '' },
    pwr: { min: '', max: '' },
  });

  // 多選生成表格圖片視窗狀態
  const [isImageExportModalOpen, setIsImageExportModalOpen] = useState<boolean>(false);
  const [isExportingImages, setIsExportingImages] = useState<boolean>(false);
  const [selectedImageTypes, setSelectedImageTypes] = useState<{
    originalSummary: boolean;
    imageA: boolean;
    imageB: boolean;
    imageC: boolean;
    imageD: boolean;
  }>({
    originalSummary: true,
    imageA: true,
    imageB: true,
    imageC: true,
    imageD: true,
  });
  
  const [defectDropdownOpenFor, setDefectDropdownOpenFor] = useState<string | null>(null);
  const [defectSearchText, setDefectSearchText] = useState<string>('');
  const defectDropdownRef = useRef<HTMLDivElement>(null);

  // 點擊外部關閉缺陷下拉選單
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (defectDropdownRef.current && !defectDropdownRef.current.contains(e.target as Node)) {
        setDefectDropdownOpenFor(null);
        setDefectSearchText('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // 載入基礎資料設定中的缺陷主檔與樣品數據
  useEffect(() => {
    if (!isOpen || experiments.length === 0) return;

    const loadData = async () => {
      setIsLoading(true);
      try {
        const [testItems, defectMasters, projects] = await Promise.all([
          getPersistentTestItems(),
          getPersistentDefectMasters(),
          getPersistentProjects()
        ]);
        const validMasters = defectMasters || [];
        setDbDefectMasters(validMasters);
        setLoadedTestItems(testItems || []);
        setLoadedProjects(projects || []);

        const sampleDefectCollector = new Set<string>();
        const allLoadedSamples: Sample[] = [];
        const samplesMap: Record<string, Sample[]> = {};

        const blocks: ReportBlock[] = await Promise.all(
          experiments.map(async (exp) => {
            const samples = await getPersistentSamples(exp.id);
            samplesMap[exp.id] = samples;
            allLoadedSamples.push(...samples);
            const firstSample = samples[0];

            // 1. 蒐集此實驗樣品「實際存在」的缺陷種類
            const actualDefectSet = new Set<string>();

            samples.forEach(s => {
              s.defects?.forEach(d => {
                if (d.type && d.type.trim()) {
                  sampleDefectCollector.add(d.type.trim());
                  if (d.count > 0 || typeof d.count === 'number') {
                    actualDefectSet.add(d.type.trim());
                  }
                }
              });

              if (s.lensRows && s.lensRows.length > 0) {
                s.lensRows.forEach((lr: any) => {
                  if (lr.defects) {
                    Object.entries(lr.defects).forEach(([k, v]) => {
                      if (v && k.trim()) {
                        sampleDefectCollector.add(k.trim());
                        actualDefectSet.add(k.trim());
                      }
                    });
                  }
                  if (lr.grainGrade && lr.grainGrade !== 'A') {
                    sampleDefectCollector.add('紋路');
                    actualDefectSet.add('紋路');
                  }
                });
              }
            });

            // 初始缺陷欄位：以該實驗樣品實際擁有的缺陷為主；若無，帶入基礎資料主檔中的缺陷
            let defectColumns = Array.from(actualDefectSet);
            if (defectColumns.length === 0) {
              const masterNames = validMasters.map(d => d.name.trim()).filter(Boolean);
              if (masterNames.length > 0) {
                defectColumns = masterNames.slice(0, 8);
              } else {
                defectColumns = ['附加物', '氣泡', '毛邊', '雙邊', '痕痕', '破裂', '裂痕', '帶片'];
              }
            }

            // 2. 解析製程條件 (固化能量、設備)
            const curEnergy = firstSample?.curingEnergy || (() => {
              const exact = exp.processConditions?.find(c => c.name?.includes('固化能量') || (c.name?.includes('固化') && (c.name?.includes('能量') || c.type === 'Energy')));
              if (exact && exact.value !== undefined) return `${exact.value}${exact.unit ? ` ${exact.unit}` : ''}`.trim();
              const byEnergy = exp.processConditions?.find(c => c.name?.includes('能量') || c.type === 'Energy');
              if (byEnergy && byEnergy.value !== undefined) return `${byEnergy.value}${byEnergy.unit ? ` ${byEnergy.unit}` : ''}`.trim();
              return '';
            })();

            const curEquip = exp.curingEquipment ?? (() => {
              const cond = exp.processConditions?.find(c => c.name?.includes('設備') || c.name?.includes('機台') || c.name?.includes('固化機') || (c as any).equipment);
              return (cond as any)?.equipment || cond?.name || '';
            })();

            const rawDate = firstSample?.measureDate || exp.date || firstSample?.createdAt || new Date().toISOString();
            const dateStr = rawDate.includes('T') ? rawDate.split('T')[0] : rawDate;

            // 3. 建立樣品列 (保留原始精度)
            const rows: ReportRow[] = samples.map((s, idx) => {
              const getDimensionMean = (aliases: string[], lensKey: keyof any): string | number => {
                if (s.lensRows && s.lensRows.length > 0) {
                  const vals = s.lensRows
                    .map((lr: any) => lr[lensKey])
                    .filter((v: any) => typeof v === 'number' && !isNaN(v));
                  if (vals.length > 0) {
                    const avg = vals.reduce((a: number, b: number) => a + b, 0) / vals.length;
                    return avg;
                  }
                }
                if (s.results && s.results.length > 0) {
                  const matchItem = testItems.find(ti => aliases.some(alias => ti.name.toLowerCase().includes(alias.toLowerCase())));
                  if (matchItem) {
                    const res = s.results.find(r => r.testItemId === matchItem.id);
                    if (res && res.mean !== undefined) {
                      const num = parseFloat(String(res.mean));
                      return isNaN(num) ? res.mean : num;
                    }
                  }
                }
                return '-';
              };

              const rowDefects: Record<string, number> = {};
              defectColumns.forEach(defName => {
                rowDefects[defName] = sampleDefectCount(s, defName);
              });

              const gradeA = s.gradeA ?? (s.lensRows ? s.lensRows.filter((r: any) => r.grainGrade === 'A').length : 0);
              const gradeB = s.gradeB ?? (s.lensRows ? s.lensRows.filter((r: any) => r.grainGrade === 'B').length : 0);
              const gradeC = s.gradeC ?? (s.lensRows ? s.lensRows.filter((r: any) => r.grainGrade === 'C').length : 0);

              return {
                id: s.id || `row_${idx}`,
                sampleCode: s.sampleCode || `樣品-${idx + 1}`,
                sampleCount: getSampleCount(s),
                dia: getDimensionMean(['DIA', '直徑'], 'dia'),
                bc: getDimensionMean(['BC', '基弧'], 'bc'),
                ct: getDimensionMean(['CT', '厚度', '中心厚度'], 'ct'),
                et1: getDimensionMean(['ET-1', 'ET1', '邊厚1'], 'et1'),
                et2: getDimensionMean(['ET-2', 'ET2', '邊厚2'], 'et2'),
                et3: getDimensionMean(['ET-3', 'ET3', '邊厚3'], 'et3'),
                et4: getDimensionMean(['ET-4', 'ET4', '邊厚4'], 'et4'),
                power: getDimensionMean(['度數', 'FC', '屈光度', '焦距'], 'fc'),
                defects: rowDefects,
                gradeA,
                gradeB,
                gradeC,
              };
            });

            const defaultDefects: Record<string, number> = {};
            defectColumns.forEach(d => { defaultDefects[d] = 0; });

            const finalRows = rows.length > 0 ? rows : [
              {
                id: `new_${Date.now()}`,
                sampleCode: 'SMP-001',
                dia: '',
                bc: '',
                ct: '',
                et1: '',
                et2: '',
                et3: '',
                et4: '',
                power: '',
                defects: defaultDefects,
                gradeA: 0,
                gradeB: 0,
                gradeC: 0
              }
            ];

            return {
              experimentId: exp.id,
              experimentTitle: exp.title,
              batchNumber: firstSample?.batchNumber || exp.title || '',
              measureDate: dateStr,
              operator: firstSample?.operator || exp.operator || '',
              formulationName: firstSample?.formulationName || exp.formulationName || (exp.formulation?.[0]?.materialName || ''),
              prepareTime: '',
              curingEquipment: curEquip,
              curingEnergy: curEnergy ? String(curEnergy) : '',
              defectColumns,
              rows: finalRows
            };
          })
        );

        setLoadedSamplesByExp(samplesMap);
        setAllRecordedDefects(Array.from(sampleDefectCollector));
        setReportBlocks(blocks);

        // 依樣品實際有勾選/有數據的檢測項目初始化預設勾選狀態（使用者仍可於上方自由勾選/取消）
        const hasValInBlocks = (key: ExportCharKey) =>
          blocks.some(b =>
            b.rows.some(r => r[key] !== '-' && r[key] !== '' && r[key] !== undefined)
          );

        const detectedToggles: Record<ExportToggleKey, boolean> = {
          dia: hasValInBlocks('dia'),
          bc: hasValInBlocks('bc'),
          ct: hasValInBlocks('ct'),
          et1: hasValInBlocks('et1'),
          et2: hasValInBlocks('et2'),
          et3: hasValInBlocks('et3'),
          et4: hasValInBlocks('et4'),
          power: hasValInBlocks('power'),
          defects: allLoadedSamples.some(s =>
            Array.isArray(s.enabledLensColumns)
              ? s.enabledLensColumns.includes('defects')
              : Boolean(s.defects?.some(d => d.count > 0))
          ),
          grades: allLoadedSamples.some(s =>
            Array.isArray(s.enabledLensColumns)
              ? s.enabledLensColumns.includes('grain')
              : Boolean(s.gradeA || s.gradeB || s.gradeC)
          ),
        };

        const anyDetected = EXPORT_TOGGLE_OPTIONS.some(opt => detectedToggles[opt.key]);
        setExportToggles(anyDetected ? detectedToggles : ALL_EXPORT_TOGGLES_ON);

        if (blocks.length > 0) {
          const matchInitial = blocks.find(b => b.experimentId === initialExperimentId);
          setActiveExpId(matchInitial ? matchInitial.experimentId : blocks[0].experimentId);
          // 多筆實驗匯出時預設開啟全部垂直排版預覽，一次完整呈現所有實驗報表
          if (blocks.length > 1) {
            setPreviewAllStacked(true);
          }
        }
      } catch (err) {
        console.error('Failed to load export report data:', err);
        toast.error('載入實驗樣品數據失敗');
      } finally {
        setIsLoading(false);
      }
    };

    loadData();
  }, [isOpen, experiments, initialExperimentId]);

  const activeBlock = useMemo(() => {
    return reportBlocks.find(b => b.experimentId === activeExpId) || reportBlocks[0];
  }, [reportBlocks, activeExpId]);

  const fallbackNumericSpecs = useMemo(() => {
    const out: Partial<Record<CoreMetricKey, { min?: number; max?: number }>> = {};
    CORE_METRICS.forEach((m) => {
      const minRaw = fallbackSpecInputs[m.key].min.trim();
      const maxRaw = fallbackSpecInputs[m.key].max.trim();
      const minNum = minRaw !== '' ? parseFloat(minRaw) : undefined;
      const maxNum = maxRaw !== '' ? parseFloat(maxRaw) : undefined;
      if (
        (minNum !== undefined && !Number.isNaN(minNum)) ||
        (maxNum !== undefined && !Number.isNaN(maxNum))
      ) {
        out[m.key] = {
          min: minNum !== undefined && !Number.isNaN(minNum) ? minNum : undefined,
          max: maxNum !== undefined && !Number.isNaN(maxNum) ? maxNum : undefined,
        };
      }
    });
    return out;
  }, [fallbackSpecInputs]);

  // 建立供圖片 A ~ D 使用的上下蓋搭配組合評估紀錄
  const moldComboRecords = useMemo(() => {
    return buildMoldComboRecords(
      experiments,
      loadedSamplesByExp,
      loadedProjects,
      loadedTestItems,
      comboOverrides,
      fallbackNumericSpecs
    );
  }, [
    experiments,
    loadedSamplesByExp,
    loadedProjects,
    loadedTestItems,
    comboOverrides,
    fallbackNumericSpecs,
  ]);

  const combosById = useMemo(() => new Map(moldComboRecords.map(r => [r.id, r])), [moldComboRecords]);
  const moldValues = (experimentId: string, rowId: string) => {
    const id = experimentId + '__' + rowId;
    return moldKeys.map(key => comboOverrides[id]?.[key] ?? combosById.get(id)?.[key] ?? '');
  };

  const reportSubtitle = useMemo(() => {
    if (reportBlocks.length === 1) {
      const b = reportBlocks[0];
      return `${b.experimentTitle}${b.batchNumber ? ` ｜ 批號: ${b.batchNumber}` : ''}${b.measureDate ? ` ｜ 日期: ${b.measureDate}` : ''}`;
    }
    return `共彙整 ${reportBlocks.length} 筆實驗 (${moldComboRecords.length} 組上下蓋搭配組合)`;
  }, [reportBlocks, moldComboRecords.length]);

  const displayMean = (value: number | string, key: ExportCharKey) => {
    if (key === 'ct' && String(value).trim() && Number.isFinite(Number(value))) {
      return ctFormat.format(Number(value));
    }
    return typeof value === 'number' ? Number(value.toFixed(2)) : value;
  };
  const meanColor = (block: ReportBlock, row: ReportRow, key: ExportCharKey) => {
    const value = row[key];
    const mean = String(value).trim() ? Number(value) : NaN;
    const metric = key === 'power' ? 'pwr' : key;
    const combo = combosById.get(block.experimentId + '__' + row.id);
    const sample = loadedSamplesByExp[block.experimentId]?.find(s => s.id === row.id);
    const projectId = experiments.find(e => e.id === block.experimentId)?.projectId;
    const spec = (combo && metric in combo.metrics ? combo.metrics[metric as CoreMetricKey].spec : undefined)
      ?? resolveMetricSpec(metric, sample, loadedProjects.find(p => p.id === projectId), loadedTestItems, fallbackNumericSpecs);
    return getStatusCellStyle(judgeValueAgainstSpec(Number.isFinite(mean) ? mean : null, spec)).bg;
  };

  const [imageBOptions, setImageBOptions] = useState({ defects: false, grades: false });
  const imageBControls = (
    <div className="flex gap-3 items-center text-xs text-slate-800 py-1">
      <strong>圖片 B 附加欄位</strong>
      {(['defects', 'grades'] as const).map(key => (
        <label key={key} className="flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={imageBOptions[key]} onChange={e => {
            const checked = e.target.checked;
            setImageBOptions(prev => ({ ...prev, [key]: checked }));
          }} />
          {key === 'defects' ? '缺陷種類' : '紋路等級'}
        </label>
      ))}
    </div>
  );

  const chartPreviewHtmlMap = useMemo(() => {
    return {
      imageA_dia: generateImageASingleMetricHtml(moldComboRecords, 'dia', { reportSubtitle }),
      imageA_bc: generateImageASingleMetricHtml(moldComboRecords, 'bc', { reportSubtitle }),
      imageA_ct: generateImageASingleMetricHtml(moldComboRecords, 'ct', { reportSubtitle }),
      imageA_pwr: generateImageASingleMetricHtml(moldComboRecords, 'pwr', { reportSubtitle }),
      imageB: generateImageBAllRawHtml(moldComboRecords, reportSubtitle, {
        ...imageBOptions,
        defectColumns: [...new Set(reportBlocks.flatMap(block => block.defectColumns))],
      }),
      imageC: generateImageCAllMeansHtml(moldComboRecords, reportSubtitle),
      imageD: generateImageDQualifiedOnlyHtml(moldComboRecords, reportSubtitle),
    };
  }, [moldComboRecords, reportSubtitle, imageBOptions, reportBlocks]);

  // 匯出單一目前預覽分頁之 PNG 圖片
  type ImageKey = 'originalSummary' | 'imageB' | 'imageC' | 'imageD' | CoreMetricKey;
  const [layouts, setLayouts] = useState<Partial<Record<ImageKey, 'original' | 'wide'>>>({});
  const layoutPicker = (keys: ImageKey[], label: string) => {
    const values = keys.map(key => layouts[key] ?? 'original');
    const value = values.every(v => v === values[0]) ? values[0] : 'mixed';
    return (
      <label className="inline-flex items-center gap-1 text-xs">
        {label}
        <select
          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-800"
          value={value}
          onChange={event => {
            const next = event.target.value === 'wide' ? 'wide' : 'original';
            setLayouts(prev => ({ ...prev, ...Object.fromEntries(keys.map(key => [key, next])) }));
          }}
        >
          {value === 'mixed' && <option disabled value="mixed">個別設定</option>}
          <option value="original">原圖</option>
          <option value="wide">16:9（1920 × 1080）</option>
        </select>
      </label>
    );
  };
  const currentKeys: ImageKey[] = chartViewTab === 'summary' ? ['originalSummary']
    : chartViewTab === 'imageA' ? (imageAMetricFilter === 'all' ? CORE_METRICS.map(m => m.key) : [imageAMetricFilter])
    : [chartViewTab];
  const downloadImage = (key: ImageKey, html: string, filename: string) =>
    downloadHtmlAsPng(html, filename, 2, layouts[key]);

  const handleQuickDownloadCurrentPng = async () => {
    const dateTag = new Date().toISOString().split('T')[0];
    const baseName =
      reportBlocks.length === 1
        ? reportBlocks[0].batchNumber || reportBlocks[0].experimentTitle
        : `共${reportBlocks.length}筆實驗`;

    setIsExportingImages(true);
    const toastId = toast.loading('正在產生高解析度表格圖片...');
    try {
      if (chartViewTab === 'summary') {
        const targets = previewAllStacked ? reportBlocks : activeBlock ? [activeBlock] : [];
        for (let i = 0; i < targets.length; i++) {
          const b = targets[i];
          const html = `<div style="padding: 16px; background: #FFFFFF; width: 1180px;">${generatePureReportHtml(b, includeSummaryRow)}</div>`;
          await downloadImage('originalSummary',
            html,
            `數據彙整表格圖_${b.batchNumber || b.experimentTitle}_${dateTag}.png`
          );
          if (i < targets.length - 1) await new Promise((r) => setTimeout(r, 250));
        }
      } else if (chartViewTab === 'imageA') {
        const metricsToExport =
          imageAMetricFilter === 'all'
            ? CORE_METRICS
            : CORE_METRICS.filter((m) => m.key === imageAMetricFilter);
        for (let i = 0; i < metricsToExport.length; i++) {
          const m = metricsToExport[i];
          const html = generateImageASingleMetricHtml(moldComboRecords, m.key, { reportSubtitle });
          await downloadImage(m.key, html, `圖片A_${m.label}_原始量測數據表_${baseName}_${dateTag}.png`);
          if (i < metricsToExport.length - 1) await new Promise((r) => setTimeout(r, 260));
        }
      } else if (chartViewTab === 'imageB') {
        await downloadImage('imageB',
          chartPreviewHtmlMap.imageB,
          `圖片B_全部原始數據彙整表_${baseName}_${dateTag}.png`
        );
      } else if (chartViewTab === 'imageC') {
        await downloadImage('imageC',
          chartPreviewHtmlMap.imageC,
          `圖片C_全部搭配組合平均值彙整表_${baseName}_${dateTag}.png`
        );
      } else if (chartViewTab === 'imageD') {
        await downloadImage('imageD',
          chartPreviewHtmlMap.imageD,
          `圖片D_四項規格皆合格搭配組合表_${baseName}_${dateTag}.png`
        );
      }
      toast.success('表格圖片 (PNG) 下載完成！', { id: toastId });
    } catch (err: any) {
      console.error('PNG export failed:', err);
      toast.error(`匯出圖片失敗: ${err?.message || '請稍後再試'}`, { id: toastId });
    } finally {
      setIsExportingImages(false);
    }
  };

  // 批次匯出使用者勾選的多種類型表格圖片 (PNG)
  const handleBatchExportSelectedImages = async () => {
    const anyChecked = Object.values(selectedImageTypes).some(Boolean);
    if (!anyChecked) {
      toast.warning('請至少勾選一項要輸出的表格圖片');
      return;
    }

    const dateTag = new Date().toISOString().split('T')[0];
    const baseName =
      reportBlocks.length === 1
        ? reportBlocks[0].batchNumber || reportBlocks[0].experimentTitle
        : `共${reportBlocks.length}筆實驗`;

    const tasks: { key: ImageKey; label: string; filename: string; getHtml: () => string }[] = [];

    if (selectedImageTypes.originalSummary) {
      reportBlocks.forEach((b) => {
        tasks.push({
          key: 'originalSummary',
          label: `原本數據彙整表格圖 (${b.experimentTitle})`,
          filename: `數據彙整表格圖_${b.batchNumber || b.experimentTitle}_${dateTag}.png`,
          getHtml: () =>
            `<div style="padding: 16px; background: #FFFFFF; width: 1180px;">${generatePureReportHtml(b, includeSummaryRow)}</div>`,
        });
      });
    }

    if (selectedImageTypes.imageA) {
      CORE_METRICS.forEach((m) => {
        tasks.push({
          key: m.key,
          label: `圖片 A (${m.label})`,
          filename: `圖片A_${m.label}_原始量測數據表_${baseName}_${dateTag}.png`,
          getHtml: () =>
            generateImageASingleMetricHtml(moldComboRecords, m.key, { reportSubtitle }),
        });
      });
    }

    if (selectedImageTypes.imageB) {
      tasks.push({
        key: 'imageB',
        label: '圖片 B (全部原始數據彙整表)',
        filename: `圖片B_全部原始數據彙整表_${baseName}_${dateTag}.png`,
        getHtml: () => chartPreviewHtmlMap.imageB,
      });
    }

    if (selectedImageTypes.imageC) {
      tasks.push({
        key: 'imageC',
        label: '圖片 C (全部搭配組合平均值彙整表)',
        filename: `圖片C_全部搭配組合平均值彙整表_${baseName}_${dateTag}.png`,
        getHtml: () => chartPreviewHtmlMap.imageC,
      });
    }

    if (selectedImageTypes.imageD) {
      tasks.push({
        key: 'imageD',
        label: '圖片 D (四項規格皆合格搭配組合表)',
        filename: `圖片D_四項規格皆合格搭配組合表_${baseName}_${dateTag}.png`,
        getHtml: () => chartPreviewHtmlMap.imageD,
      });
    }


    setIsImageExportModalOpen(false);
    setIsExportingImages(true);
    const toastId = toast.loading(`正在依序生成 ${tasks.length} 張高解析度表格圖片...`);

    try {
      for (let i = 0; i < tasks.length; i++) {
        toast.loading(`正在生成 (${i + 1}/${tasks.length})：${tasks[i].label}...`, {
          id: toastId,
        });
        await downloadImage(tasks[i].key, tasks[i].getHtml(), tasks[i].filename);
        if (i < tasks.length - 1) {
          await new Promise((r) => setTimeout(r, 280));
        }
      }
      toast.success(`已成功生成並下載 ${tasks.length} 組表格圖片！`, { id: toastId });
    } catch (err: any) {
      console.error('Batch PNG export error:', err);
      toast.error(`生成表格圖片失敗: ${err?.message || '請重試'}`, { id: toastId });
    } finally {
      setIsExportingImages(false);
    }
  };

  // 下拉選單候選清單：嚴格僅列出「基礎資料設定」中的「缺陷與等級定義」，沒出現在基礎資料設定中的缺陷不用列出來 (滿足用戶需求 1)
  const candidateDefectList = useMemo(() => {
    const list: CandidateDefect[] = [];
    const seenNames = new Set<string>();

    dbDefectMasters.forEach(d => {
      const name = d.name?.trim();
      if (name && !seenNames.has(name)) {
        seenNames.add(name);
        list.push({
          name,
          code: d.code,
          severity: d.severity,
          description: d.description,
          source: 'master'
        });
      }
    });

    return list;
  }, [dbDefectMasters]);

  // 修改表頭資訊
  const handleUpdateHeader = (expId: string, field: keyof Omit<ReportBlock, 'rows' | 'experimentId' | 'experimentTitle' | 'defectColumns'>, value: string) => {
    setReportBlocks(prev => prev.map(block => {
      if (block.experimentId === expId) {
        return { ...block, [field]: value };
      }
      return block;
    }));
  };

  // 修改儲存格內容
  const handleUpdateRowCell = (expId: string, rowId: string, colKey: keyof Omit<ReportRow, 'defects'>, value: any) => {
    setReportBlocks(prev => prev.map(block => {
      if (block.experimentId === expId) {
        return {
          ...block,
          rows: block.rows.map(row => {
            if (row.id === rowId) {
              return { ...row, [colKey]: value };
            }
            return row;
          })
        };
      }
      return block;
    }));
  };

  // 新增缺陷種類欄位
  const handleSelectDefectColumn = (expId: string, defName: string) => {
    const cleanName = defName.trim();
    if (!cleanName) return;

    setReportBlocks(prev => prev.map(block => {
      if (block.experimentId === expId) {
        if (block.defectColumns.includes(cleanName)) {
          toast.warning(`缺陷欄位「${cleanName}」已存在於表格中`);
          return block;
        }
        return {
          ...block,
          defectColumns: [...block.defectColumns, cleanName],
          rows: block.rows.map(r => ({
            ...r,
            defects: {
              ...r.defects,
              [cleanName]: r.defects[cleanName] ?? sampleDefectCount(
                loadedSamplesByExp[expId]?.find(sample => sample.id === r.id), cleanName
              )
            }
          }))
        };
      }
      return block;
    }));

    setDefectDropdownOpenFor(null);
    setDefectSearchText('');
    toast.success(`已新增缺陷種類欄位: ${cleanName}`);
  };

  // 移除缺陷種類欄位
  const handleRemoveDefectColumn = (expId: string, defName: string) => {
    setReportBlocks(prev => prev.map(block => {
      if (block.experimentId === expId) {
        if (block.defectColumns.length <= 1) {
          toast.warning('至少需保留一個缺陷欄位');
          return block;
        }
        return {
          ...block,
          defectColumns: block.defectColumns.filter(d => d !== defName)
        };
      }
      return block;
    }));
  };

  // 新增樣品列
  const handleAddRow = (expId: string) => {
    setReportBlocks(prev => prev.map(block => {
      if (block.experimentId === expId) {
        const nextIdx = block.rows.length + 1;
        const initialDefects: Record<string, number> = {};
        block.defectColumns.forEach(d => { initialDefects[d] = 0; });

        const newRow: ReportRow = {
          id: `row_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          sampleCode: `SMP-${nextIdx.toString().padStart(3, '0')}`,
          dia: '',
          bc: '',
          ct: '',
          et1: '',
          et2: '',
          et3: '',
          et4: '',
          power: '',
          defects: initialDefects,
          gradeA: 0,
          gradeB: 0,
          gradeC: 0
        };
        return { ...block, rows: [...block.rows, newRow] };
      }
      return block;
    }));
  };

  // 刪除樣品列
  const handleDeleteRow = (expId: string, rowId: string) => {
    setReportBlocks(prev => prev.map(block => {
      if (block.experimentId === expId) {
        if (block.rows.length <= 1) {
          toast.warning('至少需保留一筆樣品列');
          return block;
        }
        return {
          ...block,
          rows: block.rows.filter(r => r.id !== rowId)
        };
      }
      return block;
    }));
  };

  // 計算平均 / 合計列
  const calculateBlockSummary = (rows: ReportRow[], defectColumns: string[]) => {
    const calcAvg = (key: keyof Omit<ReportRow, 'defects'>) => {
      const nums = rows
        .map(r => typeof r[key] === 'number' ? r[key] as number : parseFloat(String(r[key])))
        .filter(n => !isNaN(n));
      if (nums.length === 0) return '-';
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      return key === 'ct' ? mean : Number(mean.toFixed(2));
    };

    const calcDefectSum = (defName: string) => {
      const nums = rows.map(r => r.defects?.[defName] || 0);
      return nums.reduce((a, b) => a + b, 0);
    };

    const calcSum = (key: 'gradeA' | 'gradeB' | 'gradeC') => {
      const nums = rows
        .map(r => typeof r[key] === 'number' ? r[key] as number : parseFloat(String(r[key])))
        .filter(n => !isNaN(n));
      return nums.reduce((a, b) => a + b, 0);
    };

    const defectSums: Record<string, number> = {};
    defectColumns.forEach(d => {
      defectSums[d] = calcDefectSum(d);
    });

    return {
      sampleCode: '平均 / 總計',
      sampleCount: rows.reduce((total, row) => total + (row.sampleCount ?? 0), 0) || '—',
      dia: calcAvg('dia'),
      bc: calcAvg('bc'),
      ct: calcAvg('ct'),
      et1: calcAvg('et1'),
      et2: calcAvg('et2'),
      et3: calcAvg('et3'),
      et4: calcAvg('et4'),
      power: calcAvg('power'),
      defects: defectSums,
      gradeA: calcSum('gradeA'),
      gradeB: calcSum('gradeB'),
      gradeC: calcSum('gradeC'),
    };
  };

  // 將 total 格數均勻分配至 parts 個欄位（確保每個欄位 span >= 1 且總和精確等於 total）
  const distributeGridSpans = (total: number, parts: number) => {
    const safeParts = Math.max(1, parts);
    const safeTotal = Math.max(safeParts, total);
    const base = Math.floor(safeTotal / safeParts);
    const extra = safeTotal % safeParts;
    const segments: { start: number; end: number; span: number }[] = [];
    let curr = 0;
    for (let i = 0; i < safeParts; i++) {
      const span = base + (i < extra ? 1 : 0);
      segments.push({ start: curr, end: curr + span - 1, span });
      curr += span;
    }
    return segments;
  };

  // 計算每個 Block 在目前勾選項目下的可見欄位與 Grid 對齊配置（確保即使只勾選 1 項，表頭 8 格資訊與下方資料欄也 100% 等寬對齊）
  const getBlockColumnLayout = (block: ReportBlock) => {
    const visibleCharCols = EXPORT_CHAR_COLUMNS.filter(c => exportToggles[c.key]);
    const visibleDefectCols = exportToggles.defects ? block.defectColumns : [];
    const showGrades = exportToggles.grades;

    const charCount = visibleCharCols.length;
    const defectCount = visibleDefectCols.length;
    const gradeCount = showGrades ? 3 : 0;
    const rawDataCols = moldKeys.length + 1 + charCount + defectCount + gradeCount;
    const gridCols = Math.max(8, rawDataCols);

    const dataSegments = distributeGridSpans(gridCols, rawDataCols);
    // 依資料欄分配寬度，跨格時平分，避免輸入框或合併表頭影響欄寬。
    const widths = [
      112, 76, 112, 76, 64,
      ...visibleCharCols.map(() => 78),
      ...visibleDefectCols.map(() => 60),
      ...Array<number>(gradeCount).fill(64),
    ];
    const minWidth = widths.reduce((sum, w) => sum + w, 0);
    const gridWidths = dataSegments.flatMap(({ span }, i) =>
      Array<number>(span).fill(widths[i] / span)
    );
    const columnWidths = gridWidths.map(w => (100 * w / minWidth) + '%');
    const moldSegs = dataSegments.slice(0, moldKeys.length);
    const end = moldSegs[moldSegs.length - 1].end;
    const countSeg = dataSegments[moldKeys.length];
    const sampleSeg = { start: 0, end, span: end + 1, moldSegs, countSeg };
    const rest = dataSegments.slice(moldKeys.length + 1);
    const charSegs = rest.slice(0, charCount);
    const defectSegs = rest.slice(charCount, charCount + defectCount);
    const gradeSegs = rest.slice(charCount + defectCount);

    const sumSpan = (segs: { span: number }[]) => segs.reduce((s, x) => s + x.span, 0);

    return {
      visibleCharCols,
      visibleDefectCols,
      showGrades,
      charCount,
      defectCount,
      gradeCount,
      rawDataCols,
      gridCols,
      columnWidths,
      gridWidths,
      minWidth,
      dataSegments,
      sampleSeg,
      charSegs,
      defectSegs,
      gradeSegs,
      charGroupSpan: sumSpan(charSegs),
      defectGroupSpan: sumSpan(defectSegs),
      gradeGroupSpan: sumSpan(gradeSegs),
    };
  };

  // 動態分配表頭 8 個資訊格之寬度 (精確等分，保證總合 100% 等於 totalCols，且 totalCols >= 8)
  const getHeaderSegments = (totalCols: number) => {
    const safeCols = Math.max(8, totalCols);
    const labelSpan = safeCols >= 16 ? 2 : 1;
    const totalLabelCols = labelSpan * 4;
    const remainingCols = safeCols - totalLabelCols;
    
    const baseV = Math.floor(remainingCols / 4);
    const extraV = remainingCols % 4;
    
    const colSpans = [
      labelSpan, baseV + (extraV > 0 ? 1 : 0),
      labelSpan, baseV + (extraV > 1 ? 1 : 0),
      labelSpan, baseV + (extraV > 2 ? 1 : 0),
      labelSpan, baseV,
    ];

    const segments: { start: number; end: number; span: number }[] = [];
    let curr = 0;
    for (const span of colSpans) {
      segments.push({ start: curr, end: curr + span - 1, span });
      curr += span;
    }
    return segments;
  };

  // 建立單一 Block 的 Excel 數據與合併儲存格設定（嚴格僅輸出已勾選的檢測項目）
  const buildBlockAoaAndMerges = (block: ReportBlock, startRow: number) => {
    const data: any[][] = [];
    const merges: XLSX.Range[] = [];

    const layout = getBlockColumnLayout(block);
    const {
      visibleCharCols,
      visibleDefectCols,
      showGrades,
      charCount,
      defectCount,
      gradeCount,
      gridCols,
      dataSegments,
      sampleSeg,
      charSegs,
      defectSegs,
      gradeSegs,
    } = layout;

    const addSegmentMerges = (rowIdx: number, segs: { start: number; end: number; span: number }[]) => {
      segs.forEach(seg => {
        if (seg.span > 1) {
          merges.push({ s: { r: rowIdx, c: seg.start }, e: { r: rowIdx, c: seg.end } });
        }
      });
    };

    // 1. 標題列：數據彙整
    const titleRow = new Array(gridCols).fill('');
    titleRow[0] = '數據彙整';
    data.push(titleRow);
    if (gridCols > 1) {
      merges.push({ s: { r: startRow, c: 0 }, e: { r: startRow, c: gridCols - 1 } });
    }

    // 2. 表頭第一列 & 第二列
    const segments = getHeaderSegments(gridCols);
    const topSegments = distributeGridSpans(gridCols, 6);

    const r1 = new Array(gridCols).fill('');
    r1[topSegments[0].start] = '生產批號';
    r1[topSegments[1].start] = block.batchNumber || '';
    r1[topSegments[2].start] = '量測日期:';
    r1[topSegments[3].start] = block.measureDate || '';
    r1[topSegments[4].start] = '檢測人員:';
    r1[topSegments[5].start] = block.operator || '';
    data.push(r1);
    addSegmentMerges(startRow + 1, topSegments);

    const r2 = new Array(gridCols).fill('');
    r2[segments[0].start] = '材料名稱/批次';
    r2[segments[1].start] = block.formulationName || '';
    r2[segments[2].start] = '配置時間';
    r2[segments[3].start] = block.prepareTime || '';
    r2[segments[4].start] = '固化設備';
    r2[segments[5].start] = block.curingEquipment || '';
    r2[segments[6].start] = '固化能量';
    r2[segments[7].start] = block.curingEnergy || '';
    data.push(r2);
    addSegmentMerges(startRow + 2, segments);

    // 3. 表格大分類表頭 (Row 3):
    const r3 = new Array(gridCols).fill('');
    const r3Idx = startRow + 3;
    if (sampleSeg.span > 1) {
      merges.push({ s: { r: r3Idx, c: sampleSeg.start }, e: { r: r3Idx, c: sampleSeg.countSeg.end } });
    }
    if (charCount > 0) {
      const startC = charSegs[0].start;
      const endC = charSegs[charSegs.length - 1].end;
      r3[startC] = '鏡片特性';
      if (endC > startC) {
        merges.push({ s: { r: r3Idx, c: startC }, e: { r: r3Idx, c: endC } });
      }
    }
    if (defectCount > 0) {
      const startC = defectSegs[0].start;
      const endC = defectSegs[defectSegs.length - 1].end;
      r3[startC] = '鏡片缺陷';
      if (endC > startC) {
        merges.push({ s: { r: r3Idx, c: startC }, e: { r: r3Idx, c: endC } });
      }
    }
    if (gradeCount > 0) {
      const startC = gradeSegs[0].start;
      const endC = gradeSegs[gradeSegs.length - 1].end;
      r3[startC] = '依出貨標準分級';
      if (endC > startC) {
        merges.push({ s: { r: r3Idx, c: startC }, e: { r: r3Idx, c: endC } });
      }
    }
    data.push(r3);

    // Helper to place data values along dataSegments
    const buildSegmentedRow = (vals: any[], rowIdx: number) => {
      const rowArr = new Array(gridCols).fill('');
      vals.forEach((val, idx) => {
        const seg = dataSegments[idx];
        if (seg) {
          rowArr[seg.start] = val;
        }
      });
      addSegmentMerges(rowIdx, dataSegments);
      return rowArr;
    };

    // 4. 表格細項表頭 (Row 4):
    const r4Headers: string[] = [
      ...moldLabels, '樣本數',
      ...visibleCharCols.map(c => c.excelHeader),
      ...visibleDefectCols,
      ...(showGrades ? ['A級\n合格片', 'B級\n合格片', 'C級\n不良片'] : []),
    ];
    data.push(buildSegmentedRow(r4Headers, startRow + 4));

    // 5. 資料列
    const formatVal = (v: any) => {
      if (v === '' || v === undefined || v === null || v === '-') return '-';
      const num = parseFloat(String(v));
      return isNaN(num) ? String(v) : Number(num.toFixed(2));
    };

    const excelMean = (value: number | string, key: ExportCharKey) => {
      if (key !== 'ct') return formatVal(value);
      const formatted = displayMean(value, key);
      return String(formatted).trim() && Number.isFinite(Number(formatted))
        ? { t: 'n', v: Number(formatted), z: '0.000' }
        : formatted || '-';
    };

    block.rows.forEach((r) => {
      const rowIdx = startRow + data.length;
      const vals: any[] = [
        ...moldValues(block.experimentId, r.id), r.sampleCount ?? '—',
        ...visibleCharCols.map(c => excelMean(r[c.key], c.key)),
        ...visibleDefectCols.map(dName => formatVal(r.defects?.[dName] ?? 0)),
        ...(showGrades ? [formatVal(r.gradeA), formatVal(r.gradeB), formatVal(r.gradeC)] : []),
      ];
      data.push(buildSegmentedRow(vals, rowIdx));
    });

    // 6. 平均 / 總計列
    if (includeSummaryRow) {
      const rowIdx = startRow + data.length;
      const sum = calculateBlockSummary(block.rows, visibleDefectCols);
      const sumVals: any[] = [
        sum.sampleCode, '', '', '', sum.sampleCount,
        ...visibleCharCols.map(c => excelMean(sum[c.key], c.key)),
        ...visibleDefectCols.map(dName => sum.defects[dName] ?? 0),
        ...(showGrades ? [sum.gradeA, sum.gradeB, sum.gradeC] : []),
      ];
      data.push(buildSegmentedRow(sumVals, rowIdx));
    }

    const colWidths = layout.gridWidths.map(w => ({ wch: Math.ceil(w / 7) }));

    return { data, merges, rowCount: data.length, totalCols: gridCols, colWidths };
  };

  // 觸發 Excel 匯出：多筆實驗時彈出視窗讓使用者選擇匯出模式 (滿足用戶需求 2)
  const handleExportExcel = () => {
    if (reportBlocks.length === 0) {
      toast.warning('無可匯出的數據');
      return;
    }
    if (reportBlocks.length === 1) {
      executeExcelExport('single-sheet');
      return;
    }
    setIsExportModeModalOpen(true);
  };

  // 執行 Excel 匯出 (依使用者選取之模式：獨立工作表 或 單一工作表連續排版)
  const executeExcelExport = (mode: 'multi-sheet' | 'single-sheet') => {
    setIsExportModeModalOpen(false);
    setExportMode(mode);

    try {
      const wb = XLSX.utils.book_new();

      if (mode === 'multi-sheet') {
        const usedSheetNames = new Set<string>();
        reportBlocks.forEach((block, idx) => {
          const { data, merges, colWidths } = buildBlockAoaAndMerges(block, 0);
          const ws = XLSX.utils.aoa_to_sheet(data);
          ws['!merges'] = merges;
          ws['!cols'] = colWidths;

          let cleanTitle = (block.experimentTitle || block.batchNumber || `實驗_${idx + 1}`)
            .replace(/[:\\/?*\[\]]/g, '_')
            .trim()
            .substring(0, 28);
          if (!cleanTitle) cleanTitle = `Sheet_${idx + 1}`;
          let uniqueName = cleanTitle;
          let counter = 1;
          while (usedSheetNames.has(uniqueName)) {
            uniqueName = `${cleanTitle}_${counter}`;
            counter++;
          }
          usedSheetNames.add(uniqueName);

          XLSX.utils.book_append_sheet(wb, ws, uniqueName);
        });
      } else {
        const allData: any[][] = [];
        const allMerges: XLSX.Range[] = [];
        let currentRow = 0;
        let widestCols: { wch: number }[] = [];

        reportBlocks.forEach((block, idx) => {
          if (idx > 0) {
            allData.push([]);
            allData.push([]);
            currentRow += 2;
          }
          const { data, merges, rowCount, colWidths } = buildBlockAoaAndMerges(block, currentRow);
          if (colWidths.length > widestCols.length) {
            widestCols = colWidths;
          }
          allData.push(...data);
          allMerges.push(...merges);
          currentRow += rowCount;
        });

        const ws = XLSX.utils.aoa_to_sheet(allData);
        ws['!merges'] = allMerges;
        ws['!cols'] = widestCols;
        XLSX.utils.book_append_sheet(wb, ws, '數據彙整總表');
      }

      const dateStr = new Date().toISOString().split('T')[0];
      const filename = reportBlocks.length === 1
        ? `數據彙整_${reportBlocks[0].batchNumber || reportBlocks[0].experimentTitle}_${dateStr}.xlsx`
        : `數據彙整_共${reportBlocks.length}筆實驗_${dateStr}.xlsx`;

      XLSX.writeFile(wb, filename);
      toast.success(`Excel 報表匯出成功 (${reportBlocks.length} 筆實驗，模式：${mode === 'multi-sheet' ? '獨立工作表' : '連續排版'})`);
    } catch (err) {
      console.error('Failed to export Excel:', err);
      toast.error('匯出 Excel 報表失敗，請重試');
    }
  };

  // 生成純淨 HTML (隔離外部 Tailwind v4 樣式，供 PDF 與列印使用，嚴格僅輸出已勾選項目)
  const generatePureReportHtml = (block: ReportBlock, includeSummary: boolean): string => {
    const layout = getBlockColumnLayout(block);
    const {
      visibleCharCols,
      visibleDefectCols,
      showGrades,
      gridCols,
      sampleSeg,
      charSegs,
      defectSegs,
      gradeSegs,
      charGroupSpan,
      defectGroupSpan,
      gradeGroupSpan,
    } = layout;
    const segments = headerPairs(4);
    const topSegments = headerPairs(3);
    const sum = includeSummary ? calculateBlockSummary(block.rows, visibleDefectCols) : null;

    return `
      <div style="font-family: Arial, 'Microsoft JhengHei', '微軟正黑體', sans-serif; font-size: 11px; color: #000000; background: #ffffff; width: 100%; max-width: 1180px; margin: 0 auto; box-sizing: border-box;">
        <table style="width: 100%; border-collapse: collapse; border: 2px solid #000000; text-align: center; font-size: 11px; table-layout: fixed; overflow-wrap: anywhere;">
          <colgroup>${layout.columnWidths.map(width => `<col style="width:${width}">`).join('')}</colgroup>
          <tbody>
            <!-- 大標題數據彙整：粗外框線 -->
            <tr>
              <td colspan="${gridCols}" style="border: 2px solid #000000 !important; padding: 5px 0; font-size: 16px; font-weight: bold; letter-spacing: 6px; font-family: 'Microsoft JhengHei', '微軟正黑體', Arial, sans-serif; background: #ffffff; text-align: center; vertical-align: middle; line-height: 1.2;">
                數 據 彙 整
              </td>
            </tr>

            <!-- 表頭第一列 -->
            <tr><td colspan="${gridCols}" style="padding:0;border:0!important">
              <table style="width:100%;table-layout:fixed;border-collapse:collapse;border:0!important;font:inherit"><tbody><tr>
              <td style="width:${topSegments[0]}; border: 1px solid #000000; font-weight: bold; background: #f8fafc; padding: 3px 4px; text-align: center; vertical-align: middle; line-height: 1.2;">生產批號</td>
              <td style="width:${topSegments[1]}; border: 1px solid #000000; text-align: center; vertical-align: middle; padding: 3px 6px; font-weight: bold; line-height: 1.2;">${block.batchNumber || ''}</td>
              <td style="width:${topSegments[2]}; border: 1px solid #000000; font-weight: bold; background: #f8fafc; padding: 3px 4px; text-align: center; vertical-align: middle; line-height: 1.2;">量測日期:</td>
              <td style="width:${topSegments[3]}; border: 1px solid #000000; text-align: center; vertical-align: middle; padding: 3px 6px; line-height: 1.2;">${block.measureDate || ''}</td>
              <td style="width:${topSegments[4]}; border: 1px solid #000000; font-weight: bold; background: #f8fafc; padding: 3px 4px; text-align: center; vertical-align: middle; line-height: 1.2;">檢測人員:</td>
              <td style="width:${topSegments[5]}; border: 1px solid #000000; text-align: center; vertical-align: middle; padding: 3px 6px; line-height: 1.2;">${block.operator || ''}</td>
              </tr></tbody></table>
            </td></tr>

            <!-- 表頭第二列 -->
            <tr><td colspan="${gridCols}" style="padding:0;border:0!important">
              <table style="width:100%;table-layout:fixed;border-collapse:collapse;border:0!important;font:inherit"><tbody><tr>
              <td style="width:${segments[0]}; border: 1px solid #000000; font-weight: bold; background: #f8fafc; padding: 3px 4px; text-align: center; vertical-align: middle; line-height: 1.2;">材料名稱/批次</td>
              <td style="width:${segments[1]}; border: 1px solid #000000; text-align: center; vertical-align: middle; padding: 3px 6px; line-height: 1.2;">${block.formulationName || ''}</td>
              <td style="width:${segments[2]}; border: 1px solid #000000; font-weight: bold; background: #f8fafc; padding: 3px 4px; text-align: center; vertical-align: middle; line-height: 1.2;">配置時間</td>
              <td style="width:${segments[3]}; border: 1px solid #000000; text-align: center; vertical-align: middle; padding: 3px 6px; line-height: 1.2;">${block.prepareTime || ''}</td>
              <td style="width:${segments[4]}; border: 1px solid #000000; font-weight: bold; background: #f8fafc; padding: 3px 4px; text-align: center; vertical-align: middle; line-height: 1.2;">固化設備</td>
              <td style="width:${segments[5]}; border: 1px solid #000000; text-align: center; vertical-align: middle; padding: 3px 6px; line-height: 1.2;">${escapeHtml(block.curingEquipment)}</td>
              <td style="width:${segments[6]}; border: 1px solid #000000; font-weight: bold; background: #f8fafc; padding: 3px 4px; text-align: center; vertical-align: middle; line-height: 1.2;">固化能量</td>
              <td style="width:${segments[7]}; border: 1px solid #000000; text-align: center; vertical-align: middle; padding: 3px 6px; line-height: 1.2;">${block.curingEnergy || ''}</td>
              </tr></tbody></table>
            </td></tr>

            <!-- 大分類標題 (Row 3) -->
            <tr style="border-top: 2px solid #000000;">
              <th colspan="${sampleSeg.span + sampleSeg.countSeg.span}" style="border: 1px solid #000000; background: #ffffff; text-align: center; vertical-align: middle; padding: 3px 2px; line-height: 1.2;"></th>
              ${charGroupSpan > 0 ? `<th colspan="${charGroupSpan}" style="border: 1px solid #000000; font-weight: bold; background: #ffffff; font-size: 11px; text-align: center; vertical-align: middle; padding: 3px 2px; line-height: 1.2;">鏡 片 特 性</th>` : ''}
              ${defectGroupSpan > 0 ? `<th colspan="${defectGroupSpan}" style="border: 1px solid #000000; font-weight: bold; background: #ffffff; font-size: 11px; text-align: center; vertical-align: middle; padding: 3px 2px; line-height: 1.2;">鏡 片 缺 陷</th>` : ''}
              ${gradeGroupSpan > 0 ? `<th colspan="${gradeGroupSpan}" style="border: 1px solid #000000; font-weight: bold; background: #d8b4fe; color: #3b0764; font-size: 11px; text-align: center; vertical-align: middle; padding: 3px 2px; line-height: 1.2;">依出貨標準分級</th>` : ''}
            </tr>

            <!-- 欄位細稱 (Row 4) -->
            <tr style="background: #ffffff; font-weight: bold;">
              ${moldLabels.map((label,i) => `<th colspan="${sampleSeg.moldSegs[i].span}" style="border: 1px solid #000000; padding: 2px 2px; text-align: center; vertical-align: middle; line-height: 1.15;">${label}</th>`).join('')}
              <th colspan="${sampleSeg.countSeg.span}" style="border:1px solid #000;padding:2px">樣本數</th>
              ${visibleCharCols.map((c, idx) => `<th colspan="${charSegs[idx].span}" style="border: 1px solid #000000; padding: 2px 2px; text-align: center; vertical-align: middle; line-height: 1.15;">${c.label}<br><span style="font-size: 9px; font-weight: normal;">${c.unit}</span></th>`).join('')}
              ${visibleDefectCols.map((d, idx) => `<th colspan="${defectSegs[idx].span}" style="border: 1px solid #000000; padding: 2px 2px; text-align: center; vertical-align: middle; line-height: 1.15;">${d}</th>`).join('')}
              ${showGrades ? `
                <th colspan="${gradeSegs[0].span}" style="border: 1px solid #000000; padding: 2px 2px; background: #ede9fe; color: #3b0764; text-align: center; vertical-align: middle; line-height: 1.15;">A級<br>合格片</th>
                <th colspan="${gradeSegs[1].span}" style="border: 1px solid #000000; padding: 2px 2px; background: #ede9fe; color: #3b0764; text-align: center; vertical-align: middle; line-height: 1.15;">B級<br>合格片</th>
                <th colspan="${gradeSegs[2].span}" style="border: 1px solid #000000; padding: 2px 2px; background: #ede9fe; color: #3b0764; text-align: center; vertical-align: middle; line-height: 1.15;">C級<br>不良片</th>
              ` : ''}
            </tr>

            <!-- 資料列 -->
            ${block.rows.map((r, idx) => {
              const rowBg = idx % 2 === 1 ? '#f8fafc' : '#ffffff';
              const purpleBg = idx % 2 === 1 ? '#e9d5ff' : '#ede9fe';
              return `
                <tr style="background: ${rowBg};">
                  ${moldValues(block.experimentId, r.id).map((v,i) => `<td colspan="${sampleSeg.moldSegs[i].span}" style="border: 1px solid #000000; font-weight: bold; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${escapeHtml(v)}</td>`).join('')}
                  <td colspan="${sampleSeg.countSeg.span}" style="border:1px solid #000;padding:3px 2px">${r.sampleCount ?? "—"}</td>
                  ${visibleCharCols.map((c, cIdx) => `<td colspan="${charSegs[cIdx].span}" style="background:${meanColor(block, r, c.key)}; border: 1px solid #000000; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${escapeHtml(displayMean(r[c.key], c.key))}</td>`).join('')}
                  ${visibleDefectCols.map((d, dIdx) => `<td colspan="${defectSegs[dIdx].span}" style="border: 1px solid #000000; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${r.defects[d] ?? 0}</td>`).join('')}
                  ${showGrades ? `
                    <td colspan="${gradeSegs[0].span}" style="border: 1px solid #000000; font-weight: bold; background: ${purpleBg}; color: #15803d; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${r.gradeA ?? 0}</td>
                    <td colspan="${gradeSegs[1].span}" style="border: 1px solid #000000; font-weight: bold; background: ${purpleBg}; color: #1d4ed8; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${r.gradeB ?? 0}</td>
                    <td colspan="${gradeSegs[2].span}" style="border: 1px solid #000000; font-weight: bold; background: ${purpleBg}; color: #b91c1c; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${r.gradeC ?? 0}</td>
                  ` : ''}
                </tr>
              `;
            }).join('')}

            <!-- 合計列 -->
            ${sum ? `
              <tr style="background: #fef3c7; font-weight: bold; border-top: 2px solid #000000; border-bottom: 2px solid #000000;">
                <td colspan="${sampleSeg.span}" style="border: 1px solid #000000; color: #78350f; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${sum.sampleCode}</td>
                <td colspan="${sampleSeg.countSeg.span}" style="border:1px solid #000;padding:3px 2px">${sum.sampleCount}</td>
                ${visibleCharCols.map((c, cIdx) => `<td colspan="${charSegs[cIdx].span}" style="border: 1px solid #000000; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${displayMean(sum[c.key], c.key)}</td>`).join('')}
                ${visibleDefectCols.map((d, dIdx) => `<td colspan="${defectSegs[dIdx].span}" style="border: 1px solid #000000; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${sum.defects[d] ?? 0}</td>`).join('')}
                ${showGrades ? `
                  <td colspan="${gradeSegs[0].span}" style="border: 1px solid #000000; background: #ddd6fe; color: #15803d; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${sum.gradeA}</td>
                  <td colspan="${gradeSegs[1].span}" style="border: 1px solid #000000; background: #ddd6fe; color: #1d4ed8; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${sum.gradeB}</td>
                  <td colspan="${gradeSegs[2].span}" style="border: 1px solid #000000; background: #ddd6fe; color: #b91c1c; padding: 3px 2px; text-align: center; vertical-align: middle; line-height: 1.2;">${sum.gradeC}</td>
                ` : ''}
              </tr>
            ` : ''}
          </tbody>
        </table>
      </div>
    `;
  };

  // 匯出 PDF：透過純淨獨立的隱藏 IFrame 隔離 Tailwind v4 OKLCH，徹底杜絕 html2canvas 解析失敗 (解決用戶需求 4)
  const handleExportPDF = async () => {
    if (reportBlocks.length === 0) {
      toast.warning('無可匯出的數據');
      return;
    }

    setIsExportingPDF(true);
    const toastId = toast.loading('正在產生 A4 橫向最佳適配 PDF 報表...');

    try {
      const pdf = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: 'a4'
      });

      // 匯出全部勾選/載入之實驗區塊 (每筆實驗獨立一頁 A4 橫向)
      const blocksToExport = reportBlocks;

      for (let i = 0; i < blocksToExport.length; i++) {
        const block = blocksToExport[i];

        // 建立獨立 iframe 隔離主文檔的 Tailwind v4 oklch 樣式
        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed';
        iframe.style.left = '0';
        iframe.style.top = '0';
        iframe.style.width = '1200px';
        iframe.style.height = '850px';
        iframe.style.opacity = '0.01';
        iframe.style.pointerEvents = 'none';
        iframe.style.zIndex = '-99999';
        iframe.style.border = '0';
        document.body.appendChild(iframe);

        const doc = iframe.contentWindow?.document;
        if (!doc) throw new Error('無法初始化 PDF 渲染畫布');

        doc.open();
        doc.write(`
          <!DOCTYPE html>
          <html>
            <head>
              <meta charset="utf-8" />
              <style>
                * { box-sizing: border-box; }
                body {
                  margin: 0;
                  padding: 12px;
                  background: #ffffff;
                  font-family: Arial, "Microsoft JhengHei", "微軟正黑體", sans-serif;
                  -webkit-font-smoothing: antialiased;
                }
                table {
                  border-collapse: collapse !important;
                  border: 2px solid #000000 !important;
                  width: 100%;
                }
                table td, table th {
                  text-align: center !important;
                  vertical-align: middle !important;
                  border: 1px solid #000000;
                  line-height: 1.2 !important;
                }
              </style>
            </head>
            <body>
              ${generatePureReportHtml(block, includeSummaryRow)}
            </body>
          </html>
        `);
        doc.close();

        // 等待字體與排版引擎就緒
        await new Promise(r => setTimeout(r, 200));

        const targetEl = doc.body.firstElementChild as HTMLElement;

        // 徹底修復 html2canvas 在 Chromium/Windows 下文字 baseline 下沉偏移 (徹底解決 PDF 偏下貼框問題)
        const win = iframe.contentWindow;
        const targetCtxClasses: (typeof CanvasRenderingContext2D)[] = [CanvasRenderingContext2D];
        if (win && (win as any).CanvasRenderingContext2D && (win as any).CanvasRenderingContext2D !== CanvasRenderingContext2D) {
          targetCtxClasses.push((win as any).CanvasRenderingContext2D);
        }

        const origFillTexts = targetCtxClasses.map(c => c.prototype.fillText);
        const origStrokeTexts = targetCtxClasses.map(c => c.prototype.strokeText);

        targetCtxClasses.forEach((c, idx) => {
          const origFill = origFillTexts[idx];
          const origStroke = origStrokeTexts[idx];

          c.prototype.fillText = function (text: string, x: number, y: number, maxWidth?: number) {
            // y 向上微調校正 2.6 CSS 像素 (抵消 html2canvas +2px 與 fontMetrics 偏差，實現絕對垂直置中)
            const adjustedY = y - 2.6;
            return typeof maxWidth === 'number'
              ? origFill.call(this, text, x, adjustedY, maxWidth)
              : origFill.call(this, text, x, adjustedY);
          };

          c.prototype.strokeText = function (text: string, x: number, y: number, maxWidth?: number) {
            const adjustedY = y - 2.6;
            return typeof maxWidth === 'number'
              ? origStroke.call(this, text, x, adjustedY, maxWidth)
              : origStroke.call(this, text, x, adjustedY);
          };
        });

        let canvas: HTMLCanvasElement;
        try {
          canvas = await html2canvas(targetEl, {
            scale: 2,
            useCORS: true,
            logging: false,
            backgroundColor: '#ffffff'
          });
        } finally {
          targetCtxClasses.forEach((c, idx) => {
            c.prototype.fillText = origFillTexts[idx];
            c.prototype.strokeText = origStrokeTexts[idx];
          });
        }

        document.body.removeChild(iframe);

        if (i > 0) {
          pdf.addPage('a4', 'landscape');
        }

        const imgData = canvas.toDataURL('image/png');

        const pageWidth = 297;
        const pageHeight = 210;
        const marginX = 8;
        const marginY = 8;

        const availWidth = pageWidth - marginX * 2; // 281mm
        const availHeight = pageHeight - marginY * 2; // 194mm

        let renderWidth = availWidth;
        let renderHeight = (canvas.height * renderWidth) / canvas.width;

        if (renderHeight > availHeight) {
          const ratio = availHeight / renderHeight;
          renderWidth = renderWidth * ratio;
          renderHeight = availHeight;
        }

        const xOffset = marginX + (availWidth - renderWidth) / 2;
        const yOffset = marginY + (availHeight - renderHeight) / 2;

        pdf.addImage(imgData, 'PNG', xOffset, yOffset, renderWidth, renderHeight, undefined, 'FAST');
      }

      const dateStr = new Date().toISOString().split('T')[0];
      const filename = blocksToExport.length === 1
        ? `數據彙整_${blocksToExport[0].batchNumber || blocksToExport[0].experimentTitle}_${dateStr}.pdf`
        : `數據彙整_共${blocksToExport.length}筆實驗_${dateStr}.pdf`;

      pdf.save(filename);
      toast.success('PDF 報表匯出成功 (已自動適配 A4 橫向完整呈現)', { id: toastId });
    } catch (err: any) {
      console.error('Failed to export PDF:', err);
      toast.error(`匯出 PDF 失敗: ${err?.message || '請使用「列印」功能另存為 PDF'}`, { id: toastId });
    } finally {
      setIsExportingPDF(false);
    }
  };

  // 列印：採用具備有效視窗尺寸之隱藏 IFrame，確保 Chromium 預覽畫面完整不留白
  const handlePrint = () => {
    // 列印全部勾選/載入之實驗區塊
    const blocksToPrint = reportBlocks;
    if (blocksToPrint.length === 0) return;

    try {
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.left = '0';
      iframe.style.top = '0';
      iframe.style.width = '1200px';
      iframe.style.height = '900px';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      iframe.style.zIndex = '-99999';
      iframe.style.border = '0';
      document.body.appendChild(iframe);

      const doc = iframe.contentWindow?.document;
      if (!doc) {
        window.print();
        return;
      }

      doc.open();
      doc.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8" />
            <title>數據彙整報表</title>
            <style>
              @page { size: A4 landscape; margin: 8mm 6mm; }
              * { box-sizing: border-box; }
              body {
                margin: 0;
                padding: 0;
                background: #ffffff;
                font-family: Arial, "Microsoft JhengHei", "微軟正黑體", sans-serif;
                -webkit-font-smoothing: antialiased;
              }
              table {
                border-collapse: collapse !important;
                border: 2px solid #000000 !important;
                width: 100%;
              }
              table td, table th {
                text-align: center !important;
                vertical-align: middle !important;
                border: 1px solid #000000;
                line-height: 1.2 !important;
              }
              .page-break { page-break-after: always; break-after: page; }
              .report-wrap { margin-bottom: 20px; }
            </style>
          </head>
          <body>
            ${blocksToPrint.map((b, idx) => `
              <div class="report-wrap ${idx < blocksToPrint.length - 1 ? 'page-break' : ''}">
                ${generatePureReportHtml(b, includeSummaryRow)}
              </div>
            `).join('')}
          </body>
        </html>
      `);
      doc.close();

      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch (err) {
          console.error('Iframe print error:', err);
          window.print();
        } finally {
          setTimeout(() => {
            if (document.body.contains(iframe)) {
              document.body.removeChild(iframe);
            }
          }, 2000);
        }
      }, 450);
    } catch (e) {
      console.error('Print iframe init error:', e);
      window.print();
    }
  };

  if (!isOpen) return null;

  return (
    <div className={cn(
      "fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-hidden print:p-0 print:bg-white",
      isFullScreen && "p-0"
    )}>
      {/* Modal Main Frame */}
      <div className={cn(
        "relative w-full bg-white shadow-2xl border border-slate-200 flex flex-col overflow-hidden transition-all print:h-auto print:shadow-none print:border-none print:rounded-none",
        isFullScreen 
          ? "w-screen h-screen rounded-none" 
          : "max-w-[98vw] 2xl:max-w-[1680px] h-[94vh] rounded-2xl"
      )}>
        
        {/* Top Header & Action Bar */}
        <div className="px-5 py-3 border-b border-slate-200 bg-slate-50/90 flex flex-wrap items-center justify-between gap-3 print:hidden shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-brand-600 to-indigo-600 text-white flex items-center justify-center shadow-md shadow-brand-100">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                數據彙整報表預覽與匯出
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-brand-100 text-brand-700">
                  {reportBlocks.length} 筆實驗
                </span>
              </h2>
              <p className="text-[11px] text-slate-500">
                依樣品彙整尺寸平均值（CT 顯示至小數點後 3 位）與實際缺陷件數；支援資料庫缺陷主檔選單、A4 橫向 PDF 匯出。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 統計合計列 Checkbox */}
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 bg-white px-2.5 py-1.5 rounded-xl border border-slate-200 cursor-pointer shadow-2xs">
              <input 
                type="checkbox"
                checked={includeSummaryRow}
                onChange={(e) => setIncludeSummaryRow(e.target.checked)}
                className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              含統計合計列
            </label>

            {/* 全螢幕切換按鈕 */}
            <button
              type="button"
              onClick={() => setIsFullScreen(!isFullScreen)}
              className="p-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl transition-all shadow-2xs cursor-pointer"
              title={isFullScreen ? "退出全螢幕" : "全螢幕預覽"}
            >
              {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>

            {/* 生成表格圖片 (PNG) 多選匯出按鈕 */}
            <button
              type="button"
              onClick={() => setIsImageExportModalOpen(true)}
              disabled={isExportingImages}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-gradient-to-r from-indigo-600 to-brand-600 text-white rounded-xl text-xs font-bold hover:brightness-105 transition-all shadow-md shadow-indigo-100 cursor-pointer disabled:opacity-50"
              title="選擇輸出原本數據彙整表格圖及圖片 A ~ D (PNG)"
            >
              {isExportingImages ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImageIcon className="w-4 h-4" />
              )}
              生成表格圖片 (A~D)
            </button>

            {/* A4 橫向 PDF 匯出按鈕 */}
            <button
              type="button"
              onClick={handleExportPDF}
              disabled={isExportingPDF}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer disabled:opacity-50"
              title="匯出自動適配 A4 橫向之高解析度 PDF 檔案"
            >
              {isExportingPDF ? <Loader2 className="w-4 h-4 animate-spin text-rose-600" /> : <FileDown className="w-4 h-4 text-rose-600" />}
              匯出 PDF (A4 橫向{reportBlocks.length > 1 ? ` · 共 ${reportBlocks.length} 頁` : ''})
            </button>

            {/* 列印按鈕 */}
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer"
            >
              <Printer className="w-4 h-4 text-slate-500" />
              列印{reportBlocks.length > 1 ? ` (${reportBlocks.length} 筆)` : ''}
            </button>

            {/* Excel 匯出按鈕 */}
            <button
              type="button"
              onClick={handleExportExcel}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-xl text-xs font-bold hover:brightness-105 transition-all shadow-md shadow-emerald-100 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              匯出 Excel ({reportBlocks.length} 筆實驗)
            </button>

            {/* 關閉按鈕 */}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition-all cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 表格圖片類型切換列：原本數據彙整表 + 圖片 A ~ D */}
        <div className="px-5 py-2 bg-slate-800 text-white flex flex-wrap items-center justify-between gap-2 print:hidden shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-slate-300 mr-1">
              圖表模式切換：
            </span>
            {[
              { id: 'summary', label: '原本數據彙整表' },
              { id: 'imageA', label: '圖片 A：各項原始量測表 (4張)' },
              { id: 'imageB', label: '圖片 B：全部原始數據長圖' },
              { id: 'imageC', label: '圖片 C：全部組合平均值表' },
              { id: 'imageD', label: '圖片 D：四項皆合格組合表' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setChartViewTab(tab.id as any)}
                className={cn(
                  "px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer",
                  chartViewTab === tab.id
                    ? "bg-white text-slate-900 shadow-sm"
                    : "bg-slate-700/70 text-slate-200 hover:bg-slate-700"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowComboEditor(!showComboEditor)}
              className={cn(
                "px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer flex items-center gap-1",
                showComboEditor
                  ? "bg-amber-400 text-slate-950 border-amber-300"
                  : "bg-slate-700 text-slate-100 border-slate-600 hover:bg-slate-600"
              )}
              title="檢視或微調上下蓋模具批次、穴號、度數與預設規格"
            >
              <Sliders className="w-3.5 h-3.5" />
              模具批次穴號 & 規格微調
            </button>

            {layoutPicker(currentKeys, "PNG 排版")}
            <button
              type="button"
              onClick={handleQuickDownloadCurrentPng}
              disabled={isExportingImages}
              className="px-3 py-1 rounded-lg text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition-all cursor-pointer flex items-center gap-1 disabled:opacity-50"
              title="立即將目前預覽的表格下載為高解析度 PNG 圖片"
            >
              <Download className="w-3.5 h-3.5" />
              下載目前圖片 (PNG)
            </button>
          </div>
        </div>

        {/* 摺疊式：上下蓋搭配組合欄位確認 & 預設規格補充面板 */}
        {showComboEditor && (
          <div className="px-5 py-3 bg-amber-50/70 border-b border-amber-200 space-y-3 print:hidden shrink-0 max-h-[260px] overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-800">
                上下蓋模具搭配欄位 & 預設規格補充（自動解析自樣品模具批號與樣品規格設定，可直接修改即時更新圖表）
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                {CORE_METRICS.map((m) => (
                  <div key={m.key} className="flex items-center gap-1 bg-white px-2 py-1 rounded-lg border border-slate-200">
                    <span className="font-bold text-slate-700">{m.label} 預設規格:</span>
                    <input
                      type="number"
                      step="any"
                      placeholder="下限"
                      value={fallbackSpecInputs[m.key].min}
                      onChange={(e) =>
                        setFallbackSpecInputs((prev) => ({
                          ...prev,
                          [m.key]: { ...prev[m.key], min: e.target.value },
                        }))
                      }
                      className="w-14 px-1 py-0.5 text-center border border-slate-200 rounded font-mono text-[11px]"
                    />
                    <span>~</span>
                    <input
                      type="number"
                      step="any"
                      placeholder="上限"
                      value={fallbackSpecInputs[m.key].max}
                      onChange={(e) =>
                        setFallbackSpecInputs((prev) => ({
                          ...prev,
                          [m.key]: { ...prev[m.key], max: e.target.value },
                        }))
                      }
                      className="w-14 px-1 py-0.5 text-center border border-slate-200 rounded font-mono text-[11px]"
                    />
                  </div>
                ))}
              </div>
            </div>

            {moldComboRecords.length > 0 && (
              <div className="overflow-x-auto bg-white rounded-xl border border-slate-200">
                <table className="w-full text-xs text-center border-collapse">
                  <thead className="bg-slate-700 text-white font-bold">
                    <tr>
                      <th className="py-1.5 px-2 border-r border-slate-600">原始樣品編號</th>
                      <th className="py-1.5 px-2 border-r border-slate-600">上蓋批次</th>
                      <th className="py-1.5 px-2 border-r border-slate-600">上蓋穴號</th>
                      <th className="py-1.5 px-2 border-r border-slate-600">下蓋批次</th>
                      <th className="py-1.5 px-2 border-r border-slate-600">下蓋度數</th>
                      <th className="py-1.5 px-2 border-r border-slate-600">生效規格 (DIA / BC / CT / PWR)</th>
                      <th className="py-1.5 px-2">目前判定</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {moldComboRecords.map((rec) => {
                      const st = getStatusCellStyle(rec.finalStatus);
                      return (
                        <tr key={rec.id} className="hover:bg-slate-50">
                          <td className="py-1 px-2 border-r font-bold text-slate-700">{rec.sampleCode}</td>
                          <td className="py-1 px-1.5 border-r">
                            <input
                              type="text"
                              value={comboOverrides[rec.id]?.upperBatch ?? rec.upperBatch}
                              onChange={(e) =>
                                setComboOverrides((prev) => ({
                                  ...prev,
                                  [rec.id]: { ...prev[rec.id], upperBatch: e.target.value },
                                }))
                              }
                              className="w-24 px-1.5 py-0.5 text-center border border-slate-200 rounded font-bold"
                            />
                          </td>
                          <td className="py-1 px-1.5 border-r">
                            <input
                              type="text"
                              value={comboOverrides[rec.id]?.upperCavity ?? rec.upperCavity}
                              onChange={(e) =>
                                setComboOverrides((prev) => ({
                                  ...prev,
                                  [rec.id]: { ...prev[rec.id], upperCavity: e.target.value },
                                }))
                              }
                              className="w-16 px-1.5 py-0.5 text-center border border-slate-200 rounded font-bold"
                            />
                          </td>
                          <td className="py-1 px-1.5 border-r">
                            <input
                              type="text"
                              value={comboOverrides[rec.id]?.lowerBatch ?? rec.lowerBatch}
                              onChange={(e) =>
                                setComboOverrides((prev) => ({
                                  ...prev,
                                  [rec.id]: { ...prev[rec.id], lowerBatch: e.target.value },
                                }))
                              }
                              className="w-24 px-1.5 py-0.5 text-center border border-slate-200 rounded"
                            />
                          </td>
                          <td className="py-1 px-1.5 border-r">
                            <input
                              type="text"
                              value={comboOverrides[rec.id]?.lowerPower ?? rec.lowerPower}
                              onChange={(e) =>
                                setComboOverrides((prev) => ({
                                  ...prev,
                                  [rec.id]: { ...prev[rec.id], lowerPower: e.target.value },
                                }))
                              }
                              className="w-20 px-1.5 py-0.5 text-center border border-slate-200 rounded font-bold"
                            />
                          </td>
                          <td className="py-1 px-2 border-r text-[11px] text-slate-500 font-mono">
                            {CORE_METRICS.map(
                              (m) => `${m.label}[${formatSpecRangeText(rec.metrics[m.key].spec)}]`
                            ).join(' ｜ ')}
                          </td>
                          <td
                            className="py-1 px-2 font-bold"
                            style={{ backgroundColor: st.bg, color: st.color }}
                          >
                            {rec.finalStatus === 'pass'
                              ? '合格'
                              : rec.finalStatus === 'fail'
                                ? `不合格 (${rec.failedItems.join(',')})`
                                : `無法判定 (缺:${rec.missingItems.join(',')})`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* 網底顏色圖例與檢視專屬列 */}
        {chartViewTab === 'summary' ? (
        /* 輸出檢測項目勾選工具列 (未勾選項目不顯示且不匯出至 Excel / PDF / 列印) */
        <div className="px-5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 print:hidden shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-bold text-slate-700 mr-1 flex items-center gap-1">
              <Settings2 className="w-3.5 h-3.5 text-brand-600" />
              輸出檢測項目 (未勾選不顯示及輸出):
            </span>
            {EXPORT_TOGGLE_OPTIONS.map((opt) => {
              const checked = exportToggles[opt.key];
              return (
                <label
                  key={opt.key}
                  className={cn(
                    "inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer select-none",
                    checked
                      ? "bg-brand-50/70 border-brand-300 text-brand-700 shadow-2xs"
                      : "bg-slate-50 border-slate-200 text-slate-400 hover:text-slate-600"
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => handleToggleExportItem(opt.key)}
                    className="w-3.5 h-3.5 rounded text-brand-600 focus:ring-0 cursor-pointer"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setExportToggles(ALL_EXPORT_TOGGLES_ON)}
              className="text-brand-600 font-bold hover:underline cursor-pointer"
            >
              全選項目
            </button>
            <span className="text-slate-300">|</span>
            <button
              type="button"
              onClick={() => {
                const hasVal = (key: ExportCharKey) =>
                  reportBlocks.some(b =>
                    b.rows.some(r => r[key] !== '-' && r[key] !== '' && r[key] !== undefined)
                  );
                const next: Record<ExportToggleKey, boolean> = {
                  dia: hasVal('dia'),
                  bc: hasVal('bc'),
                  ct: hasVal('ct'),
                  et1: hasVal('et1'),
                  et2: hasVal('et2'),
                  et3: hasVal('et3'),
                  et4: hasVal('et4'),
                  power: hasVal('power'),
                  defects: reportBlocks.some(b =>
                    b.rows.some(r => Object.values(r.defects || {}).some(v => Number(v) > 0))
                  ),
                  grades: reportBlocks.some(b =>
                    b.rows.some(r => Number(r.gradeA) > 0 || Number(r.gradeB) > 0 || Number(r.gradeC) > 0)
                  ),
                };
                if (EXPORT_TOGGLE_OPTIONS.some(o => next[o.key])) {
                  setExportToggles(next);
                } else {
                  toast.info('目前報表中尚無有效數值，已維持現有勾選');
                }
              }}
              className="text-slate-500 hover:text-slate-800 font-medium hover:underline cursor-pointer"
            >
              僅勾選有數據項
            </button>
          <div className="flex gap-3 text-xs">
            {['合格','不合格','未測或無規格'].map((label,i) => (
              <span key={label} className="px-2 py-1 rounded text-black" style={{backgroundColor: [SUMMARY_COLORS.passBg, SUMMARY_COLORS.failBg, SUMMARY_COLORS.unknownBg][i]}}>{label}</span>
            ))}
          </div>
          </div>
        </div>
        ) : (
        <div className="px-5 py-2 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs print:hidden shrink-0">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold text-slate-700">規格判定網底說明：</span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3.5 h-3.5 rounded border border-slate-300 inline-block" style={{ backgroundColor: SUMMARY_COLORS.passBg }} />
              <span className="font-semibold text-slate-700">合格 (#D9EAD3)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3.5 h-3.5 rounded border border-slate-300 inline-block" style={{ backgroundColor: SUMMARY_COLORS.failBg }} />
              <span className="font-semibold text-slate-700">不合格 (#F4CCCC)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3.5 h-3.5 rounded border border-slate-300 inline-block" style={{ backgroundColor: SUMMARY_COLORS.unknownBg }} />
              <span className="font-semibold text-slate-700">缺少數據或無法判定 (#E7E6E6)</span>
            </span>
          </div>

          {chartViewTab === 'imageB' && imageBControls}
          {chartViewTab === 'imageA' && (
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500 font-bold">預覽項目：</span>
              {[
                { key: 'all', label: '全部四張 (DIA/BC/CT/PWR)' },
                { key: 'dia', label: 'DIA' },
                { key: 'bc', label: 'BC' },
                { key: 'ct', label: 'CT' },
                { key: 'pwr', label: 'PWR' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setImageAMetricFilter(opt.key as any)}
                  className={cn(
                    "px-2.5 py-0.5 rounded-md font-bold border transition-all cursor-pointer",
                    imageAMetricFilter === opt.key
                      ? "bg-slate-800 text-white border-slate-800"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
        )}

        {/* Experiment Navigation Tabs (多筆實驗時顯示) */}
        {chartViewTab === 'summary' && reportBlocks.length > 1 && (
          <div className="px-5 py-2 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between gap-3 overflow-x-auto print:hidden shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider shrink-0">
                切換預覽實驗:
              </span>
              <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
                {reportBlocks.map((b, idx) => {
                  const isActive = b.experimentId === activeExpId && !previewAllStacked;
                  return (
                    <button
                      key={b.experimentId}
                      type="button"
                      onClick={() => {
                        setActiveExpId(b.experimentId);
                        setPreviewAllStacked(false);
                      }}
                      className={cn(
                        "px-3 py-1 rounded-lg text-xs font-bold shrink-0 transition-all cursor-pointer",
                        isActive
                          ? "bg-brand-600 text-white shadow-sm"
                          : "bg-white text-slate-600 hover:bg-slate-50 border border-slate-200"
                      )}
                    >
                      {idx + 1}. {b.experimentTitle || `實驗 ${idx + 1}`}
                      <span className="ml-1.5 opacity-80 text-[10px]">({b.rows.length} 樣品)</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setPreviewAllStacked(!previewAllStacked)}
              className={cn(
                "px-3 py-1 rounded-lg text-xs font-bold shrink-0 transition-all border cursor-pointer",
                previewAllStacked
                  ? "bg-slate-800 text-white border-slate-800"
                  : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
              )}
            >
              {previewAllStacked ? '切換為分頁檢視' : '垂直連續預覽全部'}
            </button>
          </div>
        )}

        {/* Main Content Area (表格展示區) */}
        <div className="flex-1 overflow-auto p-4 sm:p-6 bg-slate-100/60 pb-28 print:p-0 print:bg-white print:overflow-visible print:pb-0">
          {isLoading ? (
            <div className="py-24 text-center space-y-3">
              <div className="w-10 h-10 border-4 border-brand-200 border-t-brand-600 rounded-full animate-spin mx-auto"></div>
              <p className="text-sm font-medium text-slate-500">正在整理樣品統計數據與報表格式...</p>
            </div>
          ) : reportBlocks.length === 0 ? (
            <div className="py-24 text-center text-slate-400">
              <Info className="w-10 h-10 mx-auto mb-2 opacity-50" />
              <p>查無樣品資料</p>
            </div>
          ) : chartViewTab !== 'summary' ? (
            <div className="space-y-6">
              {chartViewTab === 'imageA' && (
                <div className="flex flex-wrap items-start gap-4">
                  {(imageAMetricFilter === 'all'
                    ? CORE_METRICS
                    : CORE_METRICS.filter((m) => m.key === imageAMetricFilter)
                  ).map((m) => (
                    <div
                      key={m.key}
                      className={cn("max-w-full bg-white rounded-2xl border border-slate-200 shadow-sm p-2 overflow-x-auto",
                        layouts[m.key] === 'wide' ? "w-full min-w-0 flex-auto lg:w-[calc(50%-0.5rem)]" : "w-fit flex-none")}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        {layoutPicker([m.key], m.label)}
                        <button
                          type="button"
                          onClick={async () => {
                            const dateTag = new Date().toISOString().split('T')[0];
                            const baseName =
                              reportBlocks.length === 1
                                ? reportBlocks[0].batchNumber || reportBlocks[0].experimentTitle
                                : `共${reportBlocks.length}筆實驗`;
                            await downloadImage(m.key,
                              generateImageASingleMetricHtml(moldComboRecords, m.key, {
                                reportSubtitle,
                              }),
                              `圖片A_${m.label}_原始量測數據表_${baseName}_${dateTag}.png`
                            );
                            toast.success(`已下載 圖片 A (${m.label})`);
                          }}
                          className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          單獨下載 {m.label} 表格圖片 (PNG)
                        </button>
                      </div>
                      {layouts[m.key] === 'wide' ? (
                        <LandscapePreview title={m.label} html={chartPreviewHtmlMap[`imageA_${m.key}`]} />
                      ) : (
                        <div dangerouslySetInnerHTML={{ __html: chartPreviewHtmlMap[`imageA_${m.key}`] }} />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {chartViewTab !== 'imageA' && (
                <div className={cn("bg-white rounded-2xl border border-slate-200 shadow-sm p-3 overflow-x-auto",
                  chartViewTab === 'imageB' && layouts.imageB !== 'wide' && "w-fit max-w-full")}>
                  {layouts[chartViewTab] === 'wide' ? (
                    <LandscapePreview title={chartViewTab} html={chartPreviewHtmlMap[chartViewTab]} />
                  ) : (
                    <div dangerouslySetInnerHTML={{ __html: chartPreviewHtmlMap[chartViewTab] }} />
                  )}
                </div>
              )}
            </div>
          ) : (
            (previewAllStacked ? reportBlocks : [activeBlock]).map((block, bIdx) => {
              if (layouts.originalSummary === 'wide') {
                return (
                  <div key={block.experimentId} className="mb-6 rounded-2xl border border-slate-200 bg-white p-3">
                    <div className="mb-2 flex items-center justify-between gap-2 text-xs text-slate-700">
                      <strong>{block.experimentTitle}</strong>
                      <button type="button" className="rounded border px-3 py-1"
                        onClick={() => setLayouts(prev => ({ ...prev, originalSummary: 'original' }))}>
                        切回原圖編輯
                      </button>
                    </div>
                    <LandscapePreview title={block.experimentTitle}
                      html={`<div style="padding: 16px; background: #FFFFFF; width: 1180px;">${generatePureReportHtml(block, includeSummaryRow)}</div>`} />
                  </div>
                );
              }
              const layout = getBlockColumnLayout(block);
              const {
                visibleCharCols,
                visibleDefectCols,
                showGrades,
                gridCols,
                sampleSeg,
                charSegs,
                defectSegs,
                gradeSegs,
                charGroupSpan,
                defectGroupSpan,
                gradeGroupSpan,
              } = layout;
              const totalCols = gridCols;
              const segments = headerPairs(4);
              const topSegments = headerPairs(3);

              return (
                <div 
                  key={block.experimentId}
                  className="mb-8 last:mb-0 space-y-3 bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm print:p-0 print:border-none print:shadow-none print:mb-8"
                >
                  {/* 實驗名稱標題與操作按鈕 */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3 print:hidden">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded text-xs font-mono font-bold bg-slate-100 text-slate-700">
                        #{bIdx + 1}
                      </span>
                      <h3 className="text-sm font-bold text-slate-800">
                        {block.experimentTitle}
                      </h3>
                      <span className="text-xs text-slate-400">
                        (共 {block.rows.length} 筆樣品，包含 {block.defectColumns.length} 種缺陷欄位)
                      </span>
                    </div>

                    <div className="flex items-center gap-2 relative">
                      {/* 下拉選單：列出基礎資料設定中的缺陷與等級定義及樣品歷史缺陷 (滿足用戶需求 2) */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setDefectDropdownOpenFor(defectDropdownOpenFor === block.experimentId ? null : block.experimentId)}
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-all cursor-pointer shadow-2xs"
                          title="從基礎資料設定與資料庫選取缺陷欄位"
                        >
                          <Database className="w-3.5 h-3.5" />
                          新增缺陷欄位
                          <ChevronDown className="w-3 h-3 text-indigo-500" />
                        </button>

                        {defectDropdownOpenFor === block.experimentId && (
                          <div 
                            ref={defectDropdownRef}
                            className="absolute right-0 top-full mt-1.5 w-72 bg-white rounded-xl shadow-xl border border-slate-200 z-50 p-2.5 space-y-2 text-xs"
                          >
                            <div className="font-bold text-slate-700 pb-1 border-b border-slate-100 flex items-center justify-between">
                              <span>選取缺陷種類</span>
                              <span className="text-[10px] text-slate-400">基礎資料設定</span>
                            </div>

                            {/* 搜尋過濾 */}
                            <input
                              type="text"
                              value={defectSearchText}
                              onChange={(e) => setDefectSearchText(e.target.value)}
                              placeholder="搜尋基礎資料設定之缺陷名稱或代碼..."
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50 outline-none focus:border-brand-500 text-xs"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  const available = candidateDefectList
                                    .filter(d => !block.defectColumns.includes(d.name))
                                    .filter(d => !defectSearchText.trim() || d.name.toLowerCase().includes(defectSearchText.trim().toLowerCase()) || (d.code && d.code.toLowerCase().includes(defectSearchText.trim().toLowerCase())));
                                  if (available.length > 0) {
                                    handleSelectDefectColumn(block.experimentId, available[0].name);
                                  }
                                }
                              }}
                            />

                            {/* 列出基礎資料設定中的缺陷與等級定義 (嚴格僅列出基礎資料設定項目，沒出現的不用列出來) */}
                            <div className="max-h-56 overflow-y-auto divide-y divide-slate-50">
                              {(() => {
                                const available = candidateDefectList
                                  .filter(d => !block.defectColumns.includes(d.name))
                                  .filter(d => !defectSearchText.trim() || d.name.toLowerCase().includes(defectSearchText.trim().toLowerCase()) || (d.code && d.code.toLowerCase().includes(defectSearchText.trim().toLowerCase())));

                                if (available.length === 0) {
                                  return (
                                    <div className="py-4 text-center text-xs text-slate-400">
                                      {candidateDefectList.length === 0 ? '「基礎資料設定」中尚無缺陷定義' : '無相符的基礎資料缺陷項目'}
                                    </div>
                                  );
                                }

                                return available.map(item => (
                                  <button
                                    key={item.name}
                                    type="button"
                                    onClick={() => handleSelectDefectColumn(block.experimentId, item.name)}
                                    className="w-full text-left px-2 py-1.5 hover:bg-brand-50 text-slate-700 hover:text-brand-700 rounded flex items-center justify-between cursor-pointer transition-colors"
                                  >
                                    <div className="flex items-center gap-1.5">
                                      {item.code && (
                                        <span className="text-[10px] font-mono text-slate-400 bg-slate-100 px-1 py-0.2 rounded">
                                          {item.code}
                                        </span>
                                      )}
                                      <span className="font-bold">{item.name}</span>
                                    </div>
                                    <div className="flex items-center gap-1">
                                      {item.severity && (
                                        <span className={cn(
                                          "text-[10px] px-1.5 py-0.2 rounded font-bold",
                                          item.severity === 'Critical' ? "bg-rose-100 text-rose-700" :
                                          item.severity === 'Major' ? "bg-amber-100 text-amber-700" :
                                          "bg-blue-100 text-blue-700"
                                        )}>
                                          {item.severity}
                                        </span>
                                      )}
                                    </div>
                                  </button>
                                ));
                              })()}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* 新增樣品列 */}
                      <button
                        type="button"
                        onClick={() => handleAddRow(block.experimentId)}
                        className="flex items-center gap-1 px-3 py-1.5 bg-brand-50 hover:bg-brand-100 text-brand-700 text-xs font-bold rounded-lg border border-brand-200 transition-all cursor-pointer shadow-2xs"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        新增樣品列
                      </button>
                    </div>
                  </div>

                  {/* 報表表格：w-full 填滿預覽窗格，右側不再出現空白斷層 (徹底解決用戶需求 3) */}
                  <div className="overflow-x-auto w-full">
                    <table
                      className="w-full table-fixed border-collapse text-center text-xs border-2 border-slate-900 bg-white"
                      style={{ minWidth: Math.max(900, layout.minWidth) }}
                    >
                      <colgroup>
                        {layout.columnWidths.map((width, i) => <col key={i} style={{ width }} />)}
                      </colgroup>
                      <tbody>
                        {/* 大標題：數 據 彙 整 (粗框線) */}
                        <tr className="border-b-2 border-slate-900">
                          <td 
                            colSpan={totalCols} 
                            className="py-2.5 text-center text-base sm:text-lg font-bold tracking-widest font-serif bg-white text-slate-900 border-b-2 border-slate-900"
                          >
                            數 據 彙 整
                          </td>
                        </tr>

                        {/* 表頭第 1 列 */}
                        <tr className="border-b border-slate-900">
                          <td colSpan={totalCols} className="p-0">
                            <table className="w-full table-fixed border-collapse text-xs">
                              <tbody>
                                <tr className="h-8">
                                  <td
                                    style={{ width: topSegments[0] }}
                                    className="font-bold border-r border-slate-900 bg-slate-50 text-slate-800 px-1 relative group cursor-help"
                                    title="批號定義：日期+第幾組實驗定義 EX:20261013-1"
                                  >
                                    <div className="flex items-center justify-center gap-1">
                                      <span>生產批號</span>
                                      <Info className="w-3 h-3 text-slate-400 print:hidden" />
                                    </div>
                                    {/* 浮動提示泡泡 (滿足用戶需求 3) */}
                                    <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 hidden group-hover:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[批號定義：日期+第幾組實驗定義 EX:20261013-1]</span>
                                      <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td
                                    style={{ width: topSegments[1] }}
                                    className="border-r border-slate-900 px-1 text-left relative group"
                                  >
                                    <input
                                      type="text"
                                      value={block.batchNumber}
                                      onChange={(e) => handleUpdateHeader(block.experimentId, 'batchNumber', e.target.value)}
                                      placeholder="生產批號 (EX: 20261013-1)"
                                      title="[批號定義：日期+第幾組實驗定義 EX:20261013-1]"
                                      className="w-full min-w-0 bg-transparent outline-none focus:bg-amber-50 rounded px-1 font-bold text-slate-900 text-xs"
                                    />
                                    {/* 輸入框浮動提示泡泡 (滿足用戶需求 3) */}
                                    <div className="absolute left-3 bottom-full mb-1.5 hidden group-hover:flex group-focus-within:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[批號定義：日期+第幾組實驗定義 EX:20261013-1]</span>
                                      <div className="absolute top-full left-6 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td style={{ width: topSegments[2] }} className="font-bold border-r border-slate-900 bg-slate-50 text-slate-800 px-1">量測日期:</td>
                                  <td style={{ width: topSegments[3] }} className="border-r border-slate-900 px-1 text-left">
                                    <input
                                      type="text"
                                      value={block.measureDate}
                                      onChange={(e) => handleUpdateHeader(block.experimentId, 'measureDate', e.target.value)}
                                      placeholder="YYYY-MM-DD"
                                      className="w-full min-w-0 bg-transparent outline-none focus:bg-amber-50 rounded px-1 text-slate-900 text-xs"
                                    />
                                  </td>
                                  <td style={{ width: topSegments[4] }} className="font-bold border-r border-slate-900 bg-slate-50 text-slate-800 px-1">檢測人員:</td>
                                  <td style={{ width: topSegments[5] }} className="px-1 text-left">
                                    <input
                                      type="text"
                                      value={block.operator}
                                      onChange={(e) => handleUpdateHeader(block.experimentId, 'operator', e.target.value)}
                                      placeholder="檢測人員"
                                      className="w-full min-w-0 bg-transparent outline-none focus:bg-amber-50 rounded px-1 text-slate-900 text-xs"
                                    />
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </td>
                        </tr>

                        {/* 表頭第 2 列 */}
                        <tr className="border-b border-slate-900">
                          <td colSpan={totalCols} className="p-0">
                            <table className="w-full table-fixed border-collapse text-xs">
                              <tbody>
                                <tr className="h-8">
                                  <td
                                    style={{ width: segments[0] }}
                                    className="font-bold border-r border-slate-900 bg-slate-50 text-slate-800 px-1 relative group cursor-help"
                                    title="原始材料(未加起始劑)名稱/批次"
                                  >
                                    <div className="flex items-center justify-center gap-1">
                                      <span>材料名稱/批次</span>
                                      <Info className="w-3 h-3 text-slate-400 print:hidden" />
                                    </div>
                                    {/* 浮動提示泡泡 (滿足用戶需求 4) */}
                                    <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 hidden group-hover:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[原始材料(未加起始劑)名稱/批次]</span>
                                      <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td style={{ width: segments[1] }} className="border-r border-slate-900 px-1 text-left relative group">
                                    <input
                                      type="text"
                                      value={block.formulationName}
                                      onChange={(e) => handleUpdateHeader(block.experimentId, 'formulationName', e.target.value)}
                                      placeholder="材料配方"
                                      title="[原始材料(未加起始劑)名稱/批次]"
                                      className="w-full min-w-0 bg-transparent outline-none focus:bg-amber-50 rounded px-1 text-slate-900 text-xs"
                                    />
                                    {/* 浮動提示泡泡 (滿足用戶需求 4) */}
                                    <div className="absolute left-3 bottom-full mb-1.5 hidden group-hover:flex group-focus-within:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[原始材料(未加起始劑)名稱/批次]</span>
                                      <div className="absolute top-full left-6 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td
                                    style={{ width: segments[2] }}
                                    className="font-bold border-r border-slate-900 bg-slate-50 text-slate-800 px-1 relative group cursor-help"
                                    title="加起始劑、吸收劑或色粉的時間"
                                  >
                                    <div className="flex items-center justify-center gap-1">
                                      <span>配置時間</span>
                                      <Info className="w-3 h-3 text-slate-400 print:hidden" />
                                    </div>
                                    {/* 浮動提示泡泡 (滿足用戶需求 4) */}
                                    <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 hidden group-hover:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[加起始劑、吸收劑或色粉的時間]</span>
                                      <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td style={{ width: segments[3] }} className="border-r border-slate-900 px-1 text-left relative group">
                                    <input
                                      type="text"
                                      value={block.prepareTime}
                                      onChange={(e) => handleUpdateHeader(block.experimentId, 'prepareTime', e.target.value)}
                                      placeholder="配製時間"
                                      title="[加起始劑、吸收劑或色粉的時間]"
                                      className="w-full min-w-0 bg-transparent outline-none focus:bg-amber-50 rounded px-1 text-slate-900 text-xs"
                                    />
                                    {/* 浮動提示泡泡 (滿足用戶需求 4) */}
                                    <div className="absolute left-3 bottom-full mb-1.5 hidden group-hover:flex group-focus-within:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[加起始劑、吸收劑或色粉的時間]</span>
                                      <div className="absolute top-full left-6 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td
                                    style={{ width: segments[4] }}
                                    className="font-bold border-r border-slate-900 bg-slate-50 text-slate-800 px-1 relative group cursor-help"
                                    title="設備編號"
                                  >
                                    <div className="flex items-center justify-center gap-1">
                                      <span>固化設備</span>
                                      <Info className="w-3 h-3 text-slate-400 print:hidden" />
                                    </div>
                                    {/* 浮動提示泡泡 (滿足用戶需求 4) */}
                                    <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 hidden group-hover:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[設備編號]</span>
                                      <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td style={{ width: segments[5] }} className="border-r border-slate-900 px-1 text-left relative group">
                                    <input
                                      type="text"
                                      value={block.curingEquipment}
                                      onChange={(e) => handleUpdateHeader(block.experimentId, 'curingEquipment', e.target.value)}
                                      placeholder="設備名稱"
                                      title="[設備編號]"
                                      className="w-full min-w-0 bg-transparent outline-none focus:bg-amber-50 rounded px-1 text-slate-900 text-xs"
                                    />
                                    {/* 浮動提示泡泡 (滿足用戶需求 4) */}
                                    <div className="absolute left-3 bottom-full mb-1.5 hidden group-hover:flex group-focus-within:flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none animate-in fade-in duration-150 border border-slate-700">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                                      <span>[設備編號]</span>
                                      <div className="absolute top-full left-6 border-4 border-transparent border-t-slate-900"></div>
                                    </div>
                                  </td>
                                  <td style={{ width: segments[6] }} className="font-bold border-r border-slate-900 bg-slate-50 text-slate-800 px-1">固化能量</td>
                                  <td style={{ width: segments[7] }} className="px-1 text-left">
                                    <input
                                      type="text"
                                      value={block.curingEnergy}
                                      onChange={(e) => handleUpdateHeader(block.experimentId, 'curingEnergy', e.target.value)}
                                      placeholder="例如: 3500 mJ"
                                      className="w-full min-w-0 bg-transparent outline-none focus:bg-amber-50 rounded px-1 text-slate-900 text-xs"
                                    />
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </td>
                        </tr>

                        {/* 大分類表頭 (Row 3) */}
                        <tr className="border-b border-slate-900 h-6">
                          <th colSpan={sampleSeg.span + sampleSeg.countSeg.span} className="border-r border-slate-900 bg-white"></th>
                          {charGroupSpan > 0 && (
                            <th colSpan={charGroupSpan} className="border-r border-slate-900 font-bold bg-white text-slate-900 text-[11px]">
                              鏡 片 特 性
                            </th>
                          )}
                          {defectGroupSpan > 0 && (
                            <th colSpan={defectGroupSpan} className="border-r border-slate-900 font-bold bg-white text-slate-900 text-[11px]">
                              鏡 片 缺 陷
                            </th>
                          )}
                          {gradeGroupSpan > 0 && (
                            <th colSpan={gradeGroupSpan} className="font-bold bg-[#d8b4fe] text-purple-950 text-[11px]">
                              依出貨標準分級
                            </th>
                          )}
                        </tr>

                        {/* 欄位細稱 (Row 4: 僅顯示已勾選之項目) */}
                        <tr className="border-b border-slate-900 h-9 bg-white font-medium text-slate-900 text-[11px]">
                          {moldLabels.map((label,i) => <th key={label} colSpan={sampleSeg.moldSegs[i].span} className="border-r border-slate-900 px-1 font-bold">{label}</th>)}
                          <th colSpan={sampleSeg.countSeg.span} className="border-r border-slate-900 font-bold" title="優先使用逐片紀錄，無紀錄時按最多原始量測筆數估算。總計僅加總已知數量。">樣本數</th>
                          {visibleCharCols.map((c, cIdx) => (
                            <th key={c.key} colSpan={charSegs[cIdx].span} className="border-r border-slate-900 px-1 leading-tight">
                              {c.label}<br/><span className="text-[9px] text-slate-500 font-normal">{c.unit}</span>
                            </th>
                          ))}
                          
                          {visibleDefectCols.map((defName, dIdx) => (
                            <th 
                              key={defName}
                              colSpan={defectSegs[dIdx].span}
                              className="border-r border-slate-900 px-0.5 group/th relative font-medium"
                            >
                              <span className="block break-words px-1 py-1 leading-tight" title={defName}>{defName}</span>
                              {block.defectColumns.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveDefectColumn(block.experimentId, defName)}
                                  className="absolute right-0.5 top-0.5 text-slate-300 hover:text-rose-500 opacity-0 group-hover/th:opacity-100 transition-opacity print:hidden cursor-pointer text-xs"
                                  title={`移除 ${defName} 欄位`}
                                >
                                  ×
                                </button>
                              )}
                            </th>
                          ))}

                          {showGrades && (
                            <>
                              <th colSpan={gradeSegs[0].span} className="border-r border-slate-900 px-1 bg-[#ede9fe] text-purple-950 font-bold leading-tight">A級<br/>合格片</th>
                              <th colSpan={gradeSegs[1].span} className="border-r border-slate-900 px-1 bg-[#ede9fe] text-purple-950 font-bold leading-tight">B級<br/>合格片</th>
                              <th colSpan={gradeSegs[2].span} className="px-1 bg-[#ede9fe] text-purple-950 font-bold leading-tight">C級<br/>不良片</th>
                            </>
                          )}
                        </tr>

                        {/* 資料列 (Rows 5+) */}
                        {block.rows.map((row, rIdx) => {
                          const isZebra = rIdx % 2 === 1;
                          return (
                            <tr 
                              key={row.id} 
                              className={cn(
                                "h-8 border-b border-slate-900 transition-colors group",
                                isZebra ? "bg-slate-100" : "bg-white"
                              )}
                            >
                              {moldValues(block.experimentId, row.id).map((value, i) => (
                              <td key={moldKeys[i]} colSpan={sampleSeg.moldSegs[i].span} className="border-r border-slate-900 px-1 font-bold relative">
                                <input
                                  type="text"
                                  aria-label={moldLabels[i]}
                                  title={value}
                                  value={value}
                                  onChange={e => {
                                    const next = e.target.value;
                                    const id = block.experimentId + '__' + row.id;
                                    setComboOverrides(prev => ({ ...prev, [id]: { ...prev[id], [moldKeys[i]]: next } }));
                                  }}
                                  className="w-full min-w-0 text-center bg-transparent outline-none focus:bg-amber-100 rounded text-[11px] font-bold text-slate-900"
                                />
                                {i === 0 && block.rows.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteRow(block.experimentId, row.id)}
                                    className="absolute -left-5 top-1/2 -translate-y-1/2 p-0.5 text-slate-300 hover:text-rose-500 opacity-0 group-hover:opacity-100 transition-all print:hidden cursor-pointer"
                                    title="刪除此列"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </td>
                              ))}
                              <td colSpan={sampleSeg.countSeg.span} className="border-r border-slate-900 font-mono text-[11px]">{row.sampleCount ?? "—"}</td>

                              {visibleCharCols.map((c, cIdx) => (
                                <td style={{ backgroundColor: meanColor(block, row, c.key) }} key={c.key} colSpan={charSegs[cIdx].span} className="border-r border-slate-900 px-0.5 font-mono">
                                  <input
                                    type="text"
                                    value={typeof row[c.key] === 'string' ? row[c.key] : displayMean(row[c.key], c.key)}
                                    onBlur={() => {
                                      const value = row[c.key];
                                      if (c.key === 'ct' && typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
                                        handleUpdateRowCell(block.experimentId, row.id, c.key, Number(value));
                                      }
                                    }}
                                    onChange={(e) => handleUpdateRowCell(block.experimentId, row.id, c.key, e.target.value)}
                                    className="w-full min-w-0 text-center bg-transparent outline-none focus:bg-amber-100 rounded text-[11px] text-slate-900"
                                  />
                                </td>
                              ))}

                              {/* 缺陷數據 */}
                              {visibleDefectCols.map((defName, dIdx) => (
                                <td key={defName} colSpan={defectSegs[dIdx].span} className="border-r border-slate-900 px-0.5 font-mono text-center text-[11px] font-bold text-slate-800">
                                  {row.defects?.[defName] ?? 0}
                                </td>
                              ))}

                              {/* 出貨分級 */}
                              {showGrades && (
                                <>
                                  <td colSpan={gradeSegs[0].span} className={cn("border-r border-slate-900 px-0.5 font-bold font-mono", isZebra ? "bg-purple-100/80" : "bg-purple-50")}>
                                    <input
                                      type="number"
                                      min="0"
                                      value={row.gradeA}
                                      onChange={(e) => handleUpdateRowCell(block.experimentId, row.id, 'gradeA', parseInt(e.target.value) || 0)}
                                      className="w-full min-w-0 text-center bg-transparent outline-none focus:bg-amber-100 rounded text-emerald-800 font-bold text-[11px]"
                                    />
                                  </td>
                                  <td colSpan={gradeSegs[1].span} className={cn("border-r border-slate-900 px-0.5 font-bold font-mono", isZebra ? "bg-purple-100/80" : "bg-purple-50")}>
                                    <input
                                      type="number"
                                      min="0"
                                      value={row.gradeB}
                                      onChange={(e) => handleUpdateRowCell(block.experimentId, row.id, 'gradeB', parseInt(e.target.value) || 0)}
                                      className="w-full min-w-0 text-center bg-transparent outline-none focus:bg-amber-100 rounded text-blue-800 font-bold text-[11px]"
                                    />
                                  </td>
                                  <td colSpan={gradeSegs[2].span} className={cn("px-0.5 font-bold font-mono", isZebra ? "bg-purple-100/80" : "bg-purple-50")}>
                                    <input
                                      type="number"
                                      min="0"
                                      value={row.gradeC}
                                      onChange={(e) => handleUpdateRowCell(block.experimentId, row.id, 'gradeC', parseInt(e.target.value) || 0)}
                                      className="w-full min-w-0 text-center bg-transparent outline-none focus:bg-amber-100 rounded text-rose-800 font-bold text-[11px]"
                                    />
                                  </td>
                                </>
                              )}
                            </tr>
                          );
                        })}

                        {/* 平均 / 總計列 */}
                        {includeSummaryRow && (() => {
                          const sum = calculateBlockSummary(block.rows, visibleDefectCols);
                          return (
                            <tr className="h-8 bg-amber-50/80 font-bold text-slate-800 border-t-2 border-slate-900">
                              <td colSpan={sampleSeg.span} className="border-r border-slate-900 px-1 text-center font-bold text-[11px] text-amber-900">
                                {sum.sampleCode}
                              </td>
                              <td colSpan={sampleSeg.countSeg.span} className="border-r border-slate-900 font-mono text-[11px]">{sum.sampleCount}</td>
                              {visibleCharCols.map((c, cIdx) => (
                                <td key={c.key} colSpan={charSegs[cIdx].span} className="border-r border-slate-900 px-1 font-mono text-[11px]">
                                  {displayMean(sum[c.key], c.key)}
                                </td>
                              ))}
                              
                              {visibleDefectCols.map((defName, dIdx) => (
                                <td key={defName} colSpan={defectSegs[dIdx].span} className="border-r border-slate-900 px-1 font-mono text-slate-800 text-[11px]">
                                  {sum.defects[defName]}
                                </td>
                              ))}

                              {showGrades && (
                                <>
                                  <td colSpan={gradeSegs[0].span} className="border-r border-slate-900 px-1 font-mono text-emerald-800 bg-purple-100 text-[11px]">{sum.gradeA}</td>
                                  <td colSpan={gradeSegs[1].span} className="border-r border-slate-900 px-1 font-mono text-blue-800 bg-purple-100 text-[11px]">{sum.gradeB}</td>
                                  <td colSpan={gradeSegs[2].span} className="px-1 font-mono text-rose-800 bg-purple-100 text-[11px]">{sum.gradeC}</td>
                                </>
                              )}
                            </tr>
                          );
                        })()}
                      </tbody>
                    </table>
                  </div>

                </div>
              );
            })
          )}
        </div>

        {/* Modal Bottom Bar */}
        <div className="px-5 py-3 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 print:hidden shrink-0">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
            <span>鏡片缺陷數量由樣品資料自動帶入，無法在此編輯。CT 顯示至小數點後 3 位，其餘平均值至多 2 位。</span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold transition-all cursor-pointer"
            >
              關閉
            </button>
            <button
              type="button"
              onClick={() => setIsImageExportModalOpen(true)}
              disabled={isExportingImages}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-gradient-to-r from-indigo-600 to-brand-600 hover:brightness-105 text-white rounded-xl font-bold shadow-md shadow-indigo-100 transition-all cursor-pointer disabled:opacity-50"
            >
              {isExportingImages ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
              生成表格圖片 (A~D)
            </button>
            <button
              type="button"
              onClick={handleExportPDF}
              disabled={isExportingPDF}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold shadow-md shadow-rose-100 transition-all cursor-pointer disabled:opacity-50"
            >
              {isExportingPDF ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
              匯出 PDF (A4 橫向{reportBlocks.length > 1 ? ` · 共 ${reportBlocks.length} 頁` : ''})
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="flex items-center gap-1.5 px-5 py-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:brightness-105 text-white rounded-xl font-bold shadow-md shadow-emerald-100 transition-all cursor-pointer"
            >
              <Download className="w-4 h-4" />
              確認匯出 Excel ({reportBlocks.length} 筆實驗)
            </button>
          </div>
        </div>

        {/* 多選生成表格圖片 (原本數據彙整表格圖 + 圖片 A ~ D) 對話框 */}
        {isImageExportModalOpen && (
          <div className="fixed inset-0 z-[125] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xl overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="p-5 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                    <ImageIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-900">選擇要輸出的表格圖片 (PNG)</h3>
                    <p className="text-xs text-slate-500">
                      16:9 會重新排版，長表格將分頁輸出多張 PNG，每頁保留表頭。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsImageExportModalOpen(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-2.5 max-h-[65vh] overflow-y-auto">
                <div className="flex items-center justify-between text-xs pb-1.5 border-b border-slate-100">
                  <span className="text-slate-500 font-medium">可自由多選要一鍵生成的圖片種類：</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedImageTypes({
                          originalSummary: true,
                          imageA: true,
                          imageB: true,
                          imageC: true,
                          imageD: true,
                        })
                      }
                      className="text-brand-600 font-bold hover:underline cursor-pointer"
                    >
                      全選
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedImageTypes({
                          originalSummary: false,
                          imageA: false,
                          imageB: false,
                          imageC: false,
                          imageD: false,
                        })
                      }
                      className="text-slate-400 hover:text-slate-600 hover:underline cursor-pointer"
                    >
                      全取消
                    </button>
                  </div>
                </div>

                {[
                  {
                    key: 'originalSummary' as const,
                    title: '原本數據彙整表格圖',
                    desc: '包含表頭製程條件、已勾選鏡片特性平均值、缺陷與分級統計。',
                  },
                  {
                    key: 'imageA' as const,
                    title: '圖片 A：各項原始量測數據表 (共 4 張 PNG)',
                    desc: '分別生成 DIA、BC、CT、PWR 四張逐片量測表，每組末列顯示平均值與判定底色。',
                  },
                  {
                    key: 'imageB' as const,
                    title: '圖片 B：全部原始數據彙整表 (高解析度長圖)',
                    desc: '每片一列，並排顯示 DIA、BC、CT、PWR，每組末列顯示平均值與判定底色。',
                  },
                  {
                    key: 'imageC' as const,
                    title: '圖片 C：全部搭配組合平均值彙整表',
                    desc: '欄位：上蓋批次｜上蓋穴號｜下蓋批次｜下蓋度數｜DIA｜BC｜CT｜PWR｜最終判定（各項目與最終判定獨立紅綠網底）。',
                  },
                  {
                    key: 'imageD' as const,
                    title: '圖片 D：四項規格皆合格的搭配組合表',
                    desc: '僅篩選 DIA、BC、CT、PWR 四項平均值皆合格之可用模具組合，依上蓋批次、穴號及下蓋度數排序。',
                  },
                ].map((opt) => {
                  const checked = selectedImageTypes[opt.key];
                  return (
                    <div key={opt.key}>
                    <label

                      className={cn(
                        "flex items-start gap-3 p-3 rounded-xl border-2 transition-all cursor-pointer select-none",
                        checked
                          ? "border-indigo-500 bg-indigo-50/40"
                          : "border-slate-200 hover:border-slate-300 bg-white"
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedImageTypes((prev) => ({
                            ...prev,
                            [opt.key]: !prev[opt.key],
                          }))
                        }
                        className="mt-0.5 w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-bold text-slate-900">{opt.title}</div>
                        <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                          {opt.desc}
                        </p>
                      </div>
                    </label>
                    {checked && <div className="flex flex-wrap gap-2 px-3 pt-2">
                      {opt.key === 'imageA'
                        ? CORE_METRICS.map(m => <span key={m.key}>{layoutPicker([m.key], m.label)}</span>)
                        : layoutPicker([opt.key], 'PNG 排版')}
                    </div>}
                    </div>
                  );
                })}
                {selectedImageTypes.imageB && imageBControls}
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsImageExportModalOpen(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleBatchExportSelectedImages}
                  disabled={isExportingImages}
                  className="px-5 py-2 text-xs font-bold text-white bg-gradient-to-r from-indigo-600 to-brand-600 hover:brightness-105 rounded-xl shadow-md shadow-indigo-100 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CheckSquare className="w-4 h-4" />
                  生成並下載所選圖片
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 匯出 Excel 排版模式選擇對話框 (滿足用戶需求 2: 獨立工作表與連續排版在匯出時再彈出選擇) */}
        {isExportModeModalOpen && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="p-5 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold">
                    <FileSpreadsheet className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-900">選擇 Excel 匯出排版模式</h3>
                    <p className="text-xs text-slate-500">共 {reportBlocks.length} 筆實驗，請選擇工作表組織方式</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsExportModeModalOpen(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-3">
                <button
                  type="button"
                  onClick={() => executeExcelExport('multi-sheet')}
                  className="w-full text-left p-4 rounded-xl border-2 border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40 transition-all group flex items-start gap-3.5 cursor-pointer"
                >
                  <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                    <Layers className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 group-hover:text-emerald-700 text-sm">
                        獨立工作表 (多 Sheet 分頁)
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-700">
                        推薦
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      每個實驗獨立成一個 Sheet 工作表分頁（以實驗標題命名），方便個別瀏覽與分頁管理。
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => executeExcelExport('single-sheet')}
                  className="w-full text-left p-4 rounded-xl border-2 border-slate-200 hover:border-brand-500 hover:bg-brand-50/40 transition-all group flex items-start gap-3.5 cursor-pointer"
                >
                  <div className="w-10 h-10 rounded-xl bg-brand-100 text-brand-700 flex items-center justify-center shrink-0 group-hover:bg-brand-600 group-hover:text-white transition-colors">
                    <Sliders className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 group-hover:text-brand-700 text-sm">
                        單一工作表垂直連續排版
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      所有實驗數據集中在同一張 Sheet 內上下連續排版，方便通篇快速滾動比對。
                    </p>
                  </div>
                </button>
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setIsExportModeModalOpen(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
};
