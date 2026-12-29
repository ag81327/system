export function splitMoldBatch(value?: string | null) {
  if (!value) return { upper: '', lower: '' };
  const upper = value.match(/(?:上模|上蓋|前模|公模)\s*[:：]?\s*(.+?)(?=\s*(?:[/｜|;\n]\s*)?(?:上模|下模|上蓋|下蓋|前模|後模|公模|母模)\s*[:：]?|$)/);
  const lower = value.match(/(?:下模|下蓋|後模|母模)\s*[:：]?\s*(.+?)(?=\s*(?:[/｜|;\n]\s*)?(?:上模|下模|上蓋|下蓋|前模|後模|公模|母模)\s*[:：]?|$)/);
  if (upper || lower) return { upper: upper?.[1].trim() || '', lower: lower?.[1].trim() || '' };

  const [first, ...rest] = value.split('/');
  return { upper: first.trim(), lower: rest.join('/').trim() };
}

export function formatMoldBatch(upper = '', lower = '') {
  return [upper.trim() && '上模：' + upper.trim(), lower.trim() && '下模：' + lower.trim()]
    .filter(Boolean).join(' / ');
}
