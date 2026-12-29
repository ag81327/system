import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useEditor,
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  NodeViewProps,
} from '@tiptap/react';
import { Extension, Node, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bold,
  Italic,
  List,
  ListOrdered,
  Quote,
  Undo,
  Redo,
  Image as ImageIcon,
  Heading1,
  Heading2,
  Code,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Columns2,
  PanelLeft,
  PanelRight,
  Trash2,
} from 'lucide-react';

export type ImageAlignMode =
  | 'left'
  | 'center'
  | 'right'
  | 'inline'
  | 'float-left'
  | 'float-right';

interface RichTextEditorProps {
  content: string;
  onChange: (content: string) => void;
  placeholder?: string;
}

/**
 * Compress uploaded / pasted images via Canvas so base64 strings stay compact
 * and never exceed Firestore's 1MB document limit.
 */
const compressImageFile = (file: File, maxDimension = 1280, quality = 0.82): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('讀取圖片失敗'));
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      if (!dataUrl) {
        reject(new Error('空白圖片資料'));
        return;
      }
      // Keep tiny files / GIFs / SVGs untouched
      if (file.type === 'image/gif' || file.type === 'image/svg+xml' || file.size <= 120 * 1024) {
        resolve(dataUrl);
        return;
      }

      const img = new window.Image();
      img.onload = () => {
        let { naturalWidth: w, naturalHeight: h } = img;
        if (!w || !h) {
          resolve(dataUrl);
          return;
        }
        if (w > maxDimension || h > maxDimension) {
          const ratio = Math.min(maxDimension / w, maxDimension / h);
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        // Prefer webp (supports transparency + high compression); fallback to jpeg
        let compressed = canvas.toDataURL('image/webp', quality);
        if (!compressed.startsWith('data:image/webp')) {
          compressed = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(compressed.length < dataUrl.length ? compressed : dataUrl);
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
};

/**
 * Normalize legacy plain-text notes (without HTML tags) into paragraphs
 * while preserving existing HTML content verbatim.
 */
const normalizeEditorContent = (raw: string | undefined | null): string => {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Check if string already contains HTML tags
  if (/<[a-z][\s\S]*>/i.test(trimmed)) {
    return raw;
  }
  const escapeHtml = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  return raw
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
};

/**
 * Custom lightweight TextAlign extension for paragraphs & headings
 */
const TextAlignExtension = Extension.create({
  name: 'customTextAlign',
  addGlobalAttributes() {
    return [
      {
        types: ['heading', 'paragraph'],
        attributes: {
          textAlign: {
            default: 'left',
            parseHTML: (element) => element.style.textAlign || 'left',
            renderHTML: (attributes) => {
              if (!attributes.textAlign || attributes.textAlign === 'left') {
                return {};
              }
              return { style: `text-align: ${attributes.textAlign}` };
            },
          },
        },
      },
    ];
  },
  addCommands() {
    return {
      setTextAlign:
        (alignment: 'left' | 'center' | 'right') =>
        ({ commands }: any) => {
          return ['heading', 'paragraph'].every((type) =>
            commands.updateAttributes(type, { textAlign: alignment })
          );
        },
    } as any;
  },
});

const inferAlignFromElement = (el: HTMLElement): ImageAlignMode => {
  const attr = el.getAttribute('data-align') as ImageAlignMode | null;
  if (
    attr &&
    ['left', 'center', 'right', 'inline', 'float-left', 'float-right'].includes(attr)
  ) {
    return attr;
  }
  const fl = el.style.cssFloat || el.style.float;
  if (fl === 'left') return 'float-left';
  if (fl === 'right') return 'float-right';
  if (el.style.display === 'inline-block') return 'inline';
  if (el.style.marginLeft === '0px' || el.style.marginLeft === '0') return 'left';
  if (el.style.marginRight === '0px' || el.style.marginRight === '0') return 'right';
  return 'center';
};

const buildImageOutputStyle = (width: string | null, align: ImageAlignMode): string => {
  const parts: string[] = ['max-width: 100%', 'height: auto'];
  const isPercent = typeof width === 'string' && width.trim().endsWith('%');

  if (width) {
    if (align === 'inline' && isPercent) {
      parts.push(`width: calc(${width.trim()} - 0.75rem)`);
    } else {
      parts.push(`width: ${width.trim()}`);
    }
  }

  switch (align) {
    case 'left':
      parts.push('display: block', 'margin: 1rem auto 1rem 0');
      break;
    case 'right':
      parts.push('display: block', 'margin: 1rem 0 1rem auto');
      break;
    case 'inline':
      parts.push('display: inline-block', 'vertical-align: top', 'margin: 0.5rem 0.75rem 0.5rem 0');
      break;
    case 'float-left':
      parts.push('float: left', 'margin: 0.25rem 1.25rem 0.75rem 0');
      break;
    case 'float-right':
      parts.push('float: right', 'margin: 0.25rem 0 0.75rem 1.25rem');
      break;
    case 'center':
    default:
      parts.push('display: block', 'margin: 1rem auto');
      break;
  }

  return parts.join('; ');
};

const getOuterNodeViewAttrs = (attrs: Record<string, any>): Record<string, string> => {
  const align: ImageAlignMode = attrs.align || 'center';
  const width: string | null = attrs.width || null;
  const isPercent = typeof width === 'string' && width.trim().endsWith('%');

  let style = '';
  if (align === 'left' || align === 'center' || align === 'right') {
    style = `display: block; width: 100%; text-align: ${align}; margin: 0.75rem 0;`;
  } else if (align === 'inline') {
    const wStyle = isPercent ? `width: calc(${width!.trim()} - 0.75rem);` : 'width: auto;';
    style = `display: inline-block; vertical-align: top; margin: 0.5rem 0.75rem 0.5rem 0; max-width: 100%; ${wStyle}`;
  } else if (align === 'float-left') {
    const wStyle = isPercent ? `width: ${width!.trim()};` : 'width: auto;';
    style = `float: left; margin: 0.25rem 1.25rem 0.75rem 0; max-width: 100%; ${wStyle}`;
  } else if (align === 'float-right') {
    const wStyle = isPercent ? `width: ${width!.trim()};` : 'width: auto;';
    style = `float: right; margin: 0.25rem 0 0.75rem 1.25rem; max-width: 100%; ${wStyle}`;
  }

  return {
    'data-align': align,
    style,
  };
};

const ALIGN_OPTIONS: { value: ImageAlignMode; label: string; icon: React.FC<{ size?: number }> }[] = [
  { value: 'left', label: '靠左', icon: AlignLeft },
  { value: 'center', label: '置中', icon: AlignCenter },
  { value: 'right', label: '靠右', icon: AlignRight },
  { value: 'inline', label: '多圖並排', icon: Columns2 },
  { value: 'float-left', label: '圖左文右', icon: PanelLeft },
  { value: 'float-right', label: '圖右文左', icon: PanelRight },
];

const SIZE_PRESETS = ['25%', '50%', '75%', '100%'] as const;

const ResizableImageNodeView: React.FC<NodeViewProps> = ({
  node,
  updateAttributes,
  deleteNode,
  selected,
  editor,
  getPos,
}) => {
  const { src, alt, title, width, align = 'center' } = node.attrs;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [liveWidthPx, setLiveWidthPx] = useState<number | null>(null);

  const isPercentWidth = typeof width === 'string' && width.trim().endsWith('%');
  const isFlowLayout = align === 'inline' || align === 'float-left' || align === 'float-right';

  const selectThisImage = useCallback(() => {
    if (typeof getPos === 'function') {
      const pos = getPos();
      if (typeof pos === 'number') {
        editor.commands.setNodeSelection(pos);
      }
    }
  }, [editor, getPos]);

  const startResize = useCallback(
    (direction: 'left' | 'right', e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      selectThisImage();

      const imgEl = imgRef.current;
      if (!imgEl) return;

      const startX = e.clientX;
      const startWidth = imgEl.getBoundingClientRect().width;
      const editorWidth =
        (imgEl.closest('.ProseMirror') as HTMLElement | null)?.clientWidth || 900;

      setIsResizing(true);
      setLiveWidthPx(Math.round(startWidth));

      let latestWidth = Math.round(startWidth);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const deltaX =
          direction === 'right' ? moveEvent.clientX - startX : startX - moveEvent.clientX;
        const nextWidth = Math.max(80, Math.min(editorWidth, Math.round(startWidth + deltaX)));
        latestWidth = nextWidth;
        setLiveWidthPx(nextWidth);
      };

      const handleMouseUp = () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
        setIsResizing(false);
        setLiveWidthPx(null);
        updateAttributes({ width: `${latestWidth}px` });
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    },
    [selectThisImage, updateAttributes]
  );

  // Determine inner container width
  let boxWidthStyle: string | undefined;
  if (liveWidthPx !== null) {
    boxWidthStyle = `${liveWidthPx}px`;
  } else if (width) {
    // If outer wrapper already applies percentage width in flow layouts, fill 100% of outer wrapper
    boxWidthStyle = isFlowLayout && isPercentWidth ? '100%' : width;
  } else {
    boxWidthStyle = undefined;
  }

  const isSelected = selected || isResizing;

  return (
    <NodeViewWrapper
      as="div"
      className="relative select-none"
      style={{
        display: isFlowLayout && isPercentWidth ? 'block' : 'inline-block',
        width: boxWidthStyle,
        maxWidth: '100%',
        lineHeight: 0,
      }}
    >
      <div
        onClick={selectThisImage}
        className={`relative group inline-block max-w-full rounded-lg transition-shadow ${
          boxWidthStyle ? 'w-full' : ''
        } ${isSelected ? 'ring-2 ring-blue-500 shadow-md' : 'hover:ring-1 hover:ring-blue-300'}`}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt || ''}
          title={title || ''}
          draggable={false}
          className="block rounded-lg shadow-sm max-w-full h-auto"
          style={{
            width: boxWidthStyle ? '100%' : 'auto',
          }}
        />

        {/* Live Resize Dimension Badge */}
        {isResizing && liveWidthPx !== null && (
          <div className="absolute bottom-2 right-2 px-2 py-1 rounded bg-slate-900/85 text-white text-[11px] font-mono leading-none pointer-events-none z-30">
            {liveWidthPx} px
          </div>
        )}

        {/* Resize Handles (Corners & Sides) */}
        {isSelected && (
          <>
            {/* Left edge handle */}
            <div
              onMouseDown={(e) => startResize('left', e)}
              title="拖曳調整圖片寬度"
              className="absolute left-1 top-1/2 -translate-y-1/2 w-2 h-10 rounded-full bg-blue-500 border border-white shadow cursor-ew-resize z-20 hover:scale-110 transition-transform"
            />
            {/* Right edge handle */}
            <div
              onMouseDown={(e) => startResize('right', e)}
              title="拖曳調整圖片寬度"
              className="absolute right-1 top-1/2 -translate-y-1/2 w-2 h-10 rounded-full bg-blue-500 border border-white shadow cursor-ew-resize z-20 hover:scale-110 transition-transform"
            />
            {/* Top-left corner */}
            <div
              onMouseDown={(e) => startResize('left', e)}
              title="拖曳縮放圖片"
              className="absolute -left-1.5 -top-1.5 w-3.5 h-3.5 rounded-full bg-blue-600 border-2 border-white shadow cursor-nwse-resize z-20"
            />
            {/* Top-right corner */}
            <div
              onMouseDown={(e) => startResize('right', e)}
              title="拖曳縮放圖片"
              className="absolute -right-1.5 -top-1.5 w-3.5 h-3.5 rounded-full bg-blue-600 border-2 border-white shadow cursor-nesw-resize z-20"
            />
            {/* Bottom-left corner */}
            <div
              onMouseDown={(e) => startResize('left', e)}
              title="拖曳縮放圖片"
              className="absolute -left-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-full bg-blue-600 border-2 border-white shadow cursor-nesw-resize z-20"
            />
            {/* Bottom-right corner */}
            <div
              onMouseDown={(e) => startResize('right', e)}
              title="拖曳縮放圖片"
              className="absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-full bg-blue-600 border-2 border-white shadow cursor-nwse-resize z-20"
            />
          </>
        )}

        {/* Floating Quick Toolbar for Image Size & Layout */}
        {isSelected && !isResizing && (
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className="absolute left-1/2 -translate-x-1/2 bottom-2 z-30 flex flex-wrap items-center justify-center gap-1 px-2 py-1.5 rounded-xl bg-slate-900/90 backdrop-blur-sm text-white shadow-xl border border-slate-700 leading-normal whitespace-nowrap max-w-[95vw]"
          >
            {/* Size Presets */}
            {SIZE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => updateAttributes({ width: preset })}
                className={`px-1.5 py-0.5 rounded text-[11px] font-bold transition-colors cursor-pointer ${
                  width === preset
                    ? 'bg-blue-500 text-white'
                    : 'text-slate-200 hover:bg-slate-700'
                }`}
                title={`將圖片寬度設為 ${preset}`}
              >
                {preset}
              </button>
            ))}

            <div className="w-px h-4 bg-slate-600 mx-0.5" />

            {/* Alignment / Layout Buttons */}
            {ALIGN_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = align === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => updateAttributes({ align: opt.value })}
                  className={`p-1 rounded flex items-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    active ? 'bg-blue-500 text-white' : 'text-slate-200 hover:bg-slate-700'
                  }`}
                  title={opt.label}
                >
                  <Icon size={13} />
                  <span className="hidden sm:inline">{opt.label}</span>
                </button>
              );
            })}

            <div className="w-px h-4 bg-slate-600 mx-0.5" />

            {/* Delete Image */}
            <button
              type="button"
              onClick={deleteNode}
              className="p-1 rounded text-rose-300 hover:bg-rose-600 hover:text-white transition-colors cursor-pointer"
              title="刪除圖片"
            >
              <Trash2 size={13} />
            </button>
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
};

const ResizableImageExtension = Node.create({
  name: 'image',
  group: 'block',
  draggable: true,
  selectable: true,
  atom: true,

  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null },
      title: { default: null },
      width: {
        default: null,
        parseHTML: (element) => {
          const el = element as HTMLElement;
          const dataWidth = el.getAttribute('data-width');
          if (dataWidth) return dataWidth;
          if (el.style.width && !el.style.width.startsWith('calc(')) {
            return el.style.width;
          }
          const attrWidth = el.getAttribute('width');
          if (attrWidth) {
            return /^\d+$/.test(attrWidth) ? `${attrWidth}px` : attrWidth;
          }
          return null;
        },
      },
      align: {
        default: 'center',
        parseHTML: (element) => inferAlignFromElement(element as HTMLElement),
      },
    };
  },

  parseHTML() {
    return [
      {
        // Parse ALL images including data:image/... base64 URLs
        tag: 'img[src]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const { src, alt, title, width, align = 'center', ...rest } = HTMLAttributes;
    const style = buildImageOutputStyle(width || null, align as ImageAlignMode);
    const attrs: Record<string, any> = {
      ...rest,
      src,
      'data-align': align,
      style,
      class: 'rounded-lg shadow-sm',
    };
    if (alt) attrs.alt = alt;
    if (title) attrs.title = title;
    if (width) attrs['data-width'] = width;
    return ['img', mergeAttributes(attrs)];
  },

  addCommands() {
    return {
      setImage:
        (options: {
          src: string;
          alt?: string;
          title?: string;
          width?: string;
          align?: ImageAlignMode;
        }) =>
        ({ commands }: any) => {
          return commands.insertContent({
            type: this.name,
            attrs: {
              align: 'center',
              ...options,
            },
          });
        },
    } as any;
  },

  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageNodeView, {
      attrs: ({ node }) => getOuterNodeViewAttrs(node.attrs),
    });
  },
});

const MenuBar = ({
  editor,
  onInsertFiles,
}: {
  editor: any;
  onInsertFiles: (files: FileList | File[]) => void;
}) => {
  if (!editor) {
    return null;
  }

  const addImage = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.onchange = (e: any) => {
      if (e.target.files && e.target.files.length > 0) {
        onInsertFiles(e.target.files);
      }
    };
    input.click();
  };

  const isImageSelected = editor.isActive('image');
  const currentImgAttrs = isImageSelected ? editor.getAttributes('image') : {};

  return (
    <div className="border-b border-gray-200 bg-gray-50 rounded-t-lg">
      <div className="flex flex-wrap items-center gap-1 p-2">
        <button
          onClick={() => editor.chain().focus().toggleBold().run()}
          disabled={!editor.can().chain().focus().toggleBold().run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('bold') ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="粗體 (Bold)"
          type="button"
        >
          <Bold size={18} />
        </button>
        <button
          onClick={() => editor.chain().focus().toggleItalic().run()}
          disabled={!editor.can().chain().focus().toggleItalic().run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('italic') ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="斜體 (Italic)"
          type="button"
        >
          <Italic size={18} />
        </button>

        <div className="w-px h-6 bg-gray-300 mx-1 self-center" />

        <button
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('heading', { level: 1 }) ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="標題 1"
          type="button"
        >
          <Heading1 size={18} />
        </button>
        <button
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('heading', { level: 2 }) ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="標題 2"
          type="button"
        >
          <Heading2 size={18} />
        </button>

        <div className="w-px h-6 bg-gray-300 mx-1 self-center" />

        {/* Paragraph / Heading Alignment */}
        <button
          onClick={() => (editor.chain().focus() as any).setTextAlign('left').run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive({ textAlign: 'left' }) && !isImageSelected
              ? 'bg-gray-200 text-blue-600'
              : 'text-gray-600'
          }`}
          title="文字靠左對齊"
          type="button"
        >
          <AlignLeft size={18} />
        </button>
        <button
          onClick={() => (editor.chain().focus() as any).setTextAlign('center').run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive({ textAlign: 'center' }) && !isImageSelected
              ? 'bg-gray-200 text-blue-600'
              : 'text-gray-600'
          }`}
          title="文字置中對齊"
          type="button"
        >
          <AlignCenter size={18} />
        </button>
        <button
          onClick={() => (editor.chain().focus() as any).setTextAlign('right').run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive({ textAlign: 'right' }) && !isImageSelected
              ? 'bg-gray-200 text-blue-600'
              : 'text-gray-600'
          }`}
          title="文字靠右對齊"
          type="button"
        >
          <AlignRight size={18} />
        </button>

        <div className="w-px h-6 bg-gray-300 mx-1 self-center" />

        <button
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('bulletList') ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="項目清單"
          type="button"
        >
          <List size={18} />
        </button>
        <button
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('orderedList') ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="編號清單"
          type="button"
        >
          <ListOrdered size={18} />
        </button>

        <div className="w-px h-6 bg-gray-300 mx-1 self-center" />

        <button
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('blockquote') ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="引用區塊"
          type="button"
        >
          <Quote size={18} />
        </button>
        <button
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          className={`p-1.5 rounded hover:bg-gray-200 transition-colors ${
            editor.isActive('codeBlock') ? 'bg-gray-200 text-blue-600' : 'text-gray-600'
          }`}
          title="程式碼區塊"
          type="button"
        >
          <Code size={18} />
        </button>

        <div className="w-px h-6 bg-gray-300 mx-1 self-center" />

        <button
          onClick={addImage}
          className="px-2 py-1.5 rounded hover:bg-gray-200 transition-colors text-gray-700 flex items-center gap-1 text-xs font-semibold cursor-pointer"
          title="插入圖片（插入後點選圖片即可拖曳縮放與調整排版）"
          type="button"
        >
          <ImageIcon size={18} />
          <span>插入圖片</span>
        </button>

        <div className="flex-grow" />

        <button
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!editor.can().chain().focus().undo().run()}
          className="p-1.5 rounded hover:bg-gray-200 transition-colors text-gray-600 disabled:opacity-30"
          title="復原 (Undo)"
          type="button"
        >
          <Undo size={18} />
        </button>
        <button
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!editor.can().chain().focus().redo().run()}
          className="p-1.5 rounded hover:bg-gray-200 transition-colors text-gray-600 disabled:opacity-30"
          title="重做 (Redo)"
          type="button"
        >
          <Redo size={18} />
        </button>
      </div>

      {/* Dedicated Image Formatting Sub-Toolbar when an image is selected */}
      {isImageSelected && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 bg-blue-50/80 border-t border-blue-100 text-xs">
          <span className="font-bold text-blue-800 mr-1">圖片大小：</span>
          {SIZE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => editor.chain().focus().updateAttributes('image', { width: preset }).run()}
              className={`px-2 py-0.5 rounded font-bold border transition-colors cursor-pointer ${
                currentImgAttrs.width === preset
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-blue-100'
              }`}
            >
              {preset}
            </button>
          ))}

          <div className="w-px h-4 bg-blue-200 mx-1" />

          <span className="font-bold text-blue-800 mr-1">排版對齊：</span>
          {ALIGN_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = (currentImgAttrs.align || 'center') === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() =>
                  editor.chain().focus().updateAttributes('image', { align: opt.value }).run()
                }
                className={`px-2 py-0.5 rounded font-semibold border flex items-center gap-1 transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-blue-100'
                }`}
              >
                <Icon size={13} />
                <span>{opt.label}</span>
              </button>
            );
          })}

          <div className="w-px h-4 bg-blue-200 mx-1" />

          <button
            type="button"
            onClick={() => editor.chain().focus().deleteSelection().run()}
            className="px-2 py-0.5 rounded font-semibold border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 flex items-center gap-1 transition-colors cursor-pointer"
          >
            <Trash2 size={13} />
            <span>刪除圖片</span>
          </button>
        </div>
      )}
    </div>
  );
};

export const RichTextEditor: React.FC<RichTextEditorProps> = ({
  content,
  onChange,
  placeholder,
}) => {
  const initialNormalized = useMemo(() => normalizeEditorContent(content), []);
  const lastHtmlRef = useRef<string>(initialNormalized);
  const editorRef = useRef<any>(null);

  const insertImageFiles = useCallback(async (files: FileList | File[]) => {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) return;
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
    for (const file of imageFiles) {
      try {
        const dataUrl = await compressImageFile(file);
        (ed.chain().focus() as any).setImage({ src: dataUrl, align: 'center' }).run();
      } catch (err) {
        console.error('插入圖片失敗:', err);
      }
    }
  }, []);

  const extensions = useMemo(
    () => [
      StarterKit,
      TextAlignExtension,
      ResizableImageExtension,
      Placeholder.configure({
        placeholder: placeholder || '在此輸入實驗備註...',
      }),
    ],
    [placeholder]
  );

  const editor = useEditor({
    extensions,
    content: initialNormalized,
    shouldRerenderOnTransaction: true,
    onCreate: ({ editor: ed }) => {
      editorRef.current = ed;
      const normalized = normalizeEditorContent(content);
      if (normalized && ed.isEmpty) {
        lastHtmlRef.current = normalized;
        ed.commands.setContent(normalized, { emitUpdate: false });
      }
    },
    onUpdate: ({ editor: ed }) => {
      const html = ed.getHTML();
      lastHtmlRef.current = html;
      onChange(html);
    },
    editorProps: {
      attributes: {
        class:
          'prose prose-slate max-w-none focus:outline-none min-h-[240px] p-4 after:content-[""] after:table after:clear-both',
      },
      handlePaste: (_view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        const imageFiles: File[] = [];
        for (let i = 0; i < items.length; i++) {
          if (items[i].type.startsWith('image/')) {
            const file = items[i].getAsFile();
            if (file) imageFiles.push(file);
          }
        }
        if (imageFiles.length > 0) {
          event.preventDefault();
          void insertImageFiles(imageFiles);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved) return false;
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
        if (imageFiles.length > 0) {
          event.preventDefault();
          void insertImageFiles(imageFiles);
          return true;
        }
        return false;
      },
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Keep editor content synchronized whenever external `content` prop changes
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const normalized = normalizeEditorContent(content);
    if (normalized !== lastHtmlRef.current && normalized !== editor.getHTML()) {
      lastHtmlRef.current = normalized;
      editor.commands.setContent(normalized, { emitUpdate: false });
    }
  }, [editor, content]);

  return (
    <div className="border border-gray-200 rounded-lg focus-within:ring-2 focus-within:ring-blue-500 transition-all bg-white">
      <MenuBar editor={editor} onInsertFiles={insertImageFiles} />
      <EditorContent editor={editor} />
    </div>
  );
};
