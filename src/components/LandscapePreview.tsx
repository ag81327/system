import React, { useEffect, useRef, useState } from 'react';
import { landscapePages, reportDocument } from '../lib/summaryChartGenerator';

export function LandscapePreview({ html, title }: { html: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState<{ root: HTMLElement; pages: string[] }>();
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const node = frame.current!;
    const doc = node.contentDocument;
    if (!doc) {
      setFailed(true);
      return;
    }
    let active = true;
    setFailed(false);
    setReport(undefined);
    setIndex(0);
    node.style.visibility = 'hidden';
    node.style.width = '1400px';
    node.style.height = '900px';
    doc.open();
    doc.write(reportDocument(html));
    doc.close();
    doc.fonts.ready.then(() => {
      if (!active) return;
      const root = doc.body.firstElementChild as HTMLElement;
      setReport({ root, pages: landscapePages(root) });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [html]);

  useEffect(() => {
    const node = frame.current!;
    const box = viewport.current!;
    if (!report || report.root !== node.contentDocument?.body.firstElementChild) return;
    const { root, pages } = report;
    root.innerHTML = pages[index];
    const fit = () => {
      const w = root.scrollWidth;
      const h = root.scrollHeight;
      const scale = Math.min(box.clientWidth / w, box.clientHeight / h);
      node.style.width = w + 'px';
      node.style.height = h + 'px';
      node.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
      node.style.visibility = 'visible';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [report, index]);

  return (
    <div className="w-full min-w-0">
      <div ref={viewport} className="relative aspect-video w-full overflow-hidden bg-white ring-1 ring-slate-200">
        {!report && <div className="absolute inset-0 grid place-items-center text-xs text-slate-500">
          {failed ? '無法產生預覽，請切換回原圖。' : '正在排版…'}
        </div>}
        <iframe ref={frame} title={title + ' 16:9 預覽'} sandbox="allow-same-origin" scrolling="no"
          className="absolute left-1/2 top-1/2 max-w-none border-0" />
      </div>
      {report && report.pages.length > 1 && (
        <div className="mt-2 flex items-center justify-center gap-4 text-xs text-slate-700">
          <button type="button" className="rounded border px-3 py-1 disabled:opacity-40" disabled={!index}
            onClick={() => setIndex(index - 1)}>上一頁</button>
          <span aria-live="polite">{index + 1} / {report.pages.length}</span>
          <button type="button" className="rounded border px-3 py-1 disabled:opacity-40" disabled={index === report.pages.length - 1}
            onClick={() => setIndex(index + 1)}>下一頁</button>
        </div>
      )}
    </div>
  );
}
