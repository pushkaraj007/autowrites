import {
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  FIRESTORE_MAX_DOC_BYTES,
  formatBytes,
  processDeviceImage,
} from '../utils/imageUpload.ts';
import { computeReadTime } from '../utils/markdown.ts';
import {
  findMarkdownTableAtCursor,
  serializeMarkdownTable,
} from '../utils/tableMarkdown.ts';
import { MarkdownRenderer } from './MarkdownRenderer.tsx';

type EditorMode = 'split' | 'write' | 'preview';
type EditorFont = 'sans' | 'mono' | 'serif';

interface RichMarkdownEditorProps {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  minRows?: number;
  previewTitle?: string;
  previewMeta?: string;
  previewCoverUrl?: string;
}

const CODE_LANGUAGES = [
  'python',
  'sql',
  'bash',
  'typescript',
  'javascript',
  'json',
  'yaml',
  'dockerfile',
  'text',
];

export function RichMarkdownEditor({
  label,
  value,
  onChange,
  placeholder = 'Write here. Highlight any text and use the toolbar to format headings, lists, links, code, or tables...',
  minRows = 18,
  previewTitle,
  previewMeta,
  previewCoverUrl,
}: RichMarkdownEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [mode, setMode] = useState<EditorMode>('split');
  const [editorFont, setEditorFont] = useState<EditorFont>('sans');

  // Link popover
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkSelection, setLinkSelection] = useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });

  // Code block popover
  const [showCodeModal, setShowCodeModal] = useState(false);
  const [codeLang, setCodeLang] = useState('python');
  const [codeSnippet, setCodeSnippet] = useState('');
  const [codeSelection, setCodeSelection] = useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });

  // Interactive visual Table Builder / Editor
  const [showTableModal, setShowTableModal] = useState(false);
  const [tableHeaders, setTableHeaders] = useState<string[]>(['Feature', 'Notes', 'Outcome']);
  const [tableRows, setTableRows] = useState<string[][]>([
    ['', '', ''],
    ['', '', ''],
  ]);
  const [tableReplaceRange, setTableReplaceRange] = useState<{
    start: number;
    end: number;
  } | null>(null);

  // Image / Diagram builder with device upload support
  const [showImageModal, setShowImageModal] = useState(false);
  const [imageTab, setImageTab] = useState<'upload' | 'url'>('upload');
  const [imageUrl, setImageUrl] = useState('');
  const [imageAlt, setImageAlt] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadedBytes, setUploadedBytes] = useState<number>(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const openImageBuilder = () => {
    setImageUrl('');
    setImageAlt('');
    setUploadError('');
    setUploadedBytes(0);
    setImageTab('upload');
    setShowLinkModal(false);
    setShowCodeModal(false);
    setShowTableModal(false);
    setShowImageModal(true);
  };

  const handleDeviceFile = async (file: File) => {
    setUploadingImage(true);
    setUploadError('');
    try {
      const processed = await processDeviceImage(file);
      setImageUrl(processed.dataUrl);
      setUploadedBytes(processed.sizeBytes);
      if (!imageAlt.trim()) {
        const fallbackName = file.name.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ');
        setImageAlt(fallbackName);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to process image file.');
    } finally {
      setUploadingImage(false);
    }
  };

  const confirmInsertImage = () => {
    const cleanUrl = imageUrl.trim();
    if (!cleanUrl) {
      setUploadError('Please choose an image/diagram file or enter a valid URL.');
      return;
    }
    const cleanAlt = imageAlt.trim() || 'Architecture diagram';
    const mdImage = `\n\n![${cleanAlt}](${cleanUrl})\n\n`;
    const el = textareaRef.current;
    const pos = el?.selectionEnd ?? value.length;
    const next = value.slice(0, pos) + mdImage + value.slice(pos);
    setShowImageModal(false);
    applyEdit(next, pos + mdImage.length, pos + mdImage.length);
  };

  const [inlineNotice, setInlineNotice] = useState('');

  const flashNotice = (msg: string, duration = 3200) => {
    setInlineNotice(msg);
    window.setTimeout(() => setInlineNotice(''), duration);
  };

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    // 1. Direct paste of image files/screenshots from clipboard
    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            flashNotice('Reading & compressing pasted screenshot/diagram...');
            try {
              const processed = await processDeviceImage(file);
              const el = textareaRef.current;
              const pos = el?.selectionStart ?? value.length;
              const snippet = `\n\n![Pasted diagram](${processed.dataUrl})\n\n`;
              const next = value.slice(0, pos) + snippet + value.slice(pos);
              applyEdit(next, pos + snippet.length, pos + snippet.length);
              flashNotice('✓ Pasted diagram inserted right between paragraphs!');
            } catch (err) {
              flashNotice(err instanceof Error ? err.message : 'Paste failed');
            }
            return;
          }
        }
      }
    }

    // 2. Direct paste of image URLs (auto-convert to figure when on a line)
    const pastedText = e.clipboardData?.getData('text') || '';
    const trimmed = pastedText.trim();
    const isDirectImageUrl =
      /^https?:\/\/[^\s<>()]+(?:\.(?:png|jpe?g|webp|svg|gif|avif)(?:\?[^\s<>()]*)?|images\.unsplash\.com\/[^\s<>()]+)$/i.test(
        trimmed,
      );

    if (isDirectImageUrl) {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? value.length;
      const end = el?.selectionEnd ?? value.length;
      const before = value.slice(0, start);
      const after = value.slice(end);

      const isLineBoundary =
        start === 0 || before.endsWith('\n') || after.startsWith('\n') || end === value.length;

      if (isLineBoundary) {
        e.preventDefault();
        const prefix = before.endsWith('\n') ? '' : '\n\n';
        const suffix = after.startsWith('\n') ? '' : '\n\n';
        const snippet = `${prefix}![Technical diagram or illustration](${trimmed})${suffix}`;
        const next = before + snippet + after;
        applyEdit(next, start + snippet.length, start + snippet.length);
        flashNotice('✓ Image link auto-converted to figure!');
      }
    }
  };

  const handleDropOnTextarea = async (e: DragEvent<HTMLTextAreaElement>) => {
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      const file = files[0];
      if (file.type.startsWith('image/') || file.name.endsWith('.svg')) {
        e.preventDefault();
        flashNotice('Compressing & inserting dropped diagram...');
        try {
          const processed = await processDeviceImage(file);
          const el = textareaRef.current;
          const pos = el?.selectionStart ?? value.length;
          const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ');
          const snippet = `\n\n![${cleanName}](${processed.dataUrl})\n\n`;
          const next = value.slice(0, pos) + snippet + value.slice(pos);
          applyEdit(next, pos + snippet.length, pos + snippet.length);
          flashNotice(`✓ Inserted diagram "${file.name}" between paragraphs!`);
        } catch (err) {
          flashNotice(err instanceof Error ? err.message : 'Drop failed');
        }
      }
    }
  };

  const wordCount = value
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const readTime = computeReadTime(value);

  const applyEdit = (
    nextText: string,
    selectStart: number,
    selectEnd: number,
  ) => {
    onChange(nextText);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(selectStart, selectEnd);
    });
  };

  const wrapSelection = (
    before: string,
    after: string,
    defaultText: string,
  ) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const selected = value.slice(start, end);

    if (
      selected.startsWith(before) &&
      selected.endsWith(after) &&
      selected.length >= before.length + after.length
    ) {
      const inner = selected.slice(before.length, selected.length - after.length);
      const next = value.slice(0, start) + inner + value.slice(end);
      applyEdit(next, start, start + inner.length);
      return;
    }

    const content = selected || defaultText;
    const inserted = `${before}${content}${after}`;
    const next = value.slice(0, start) + inserted + value.slice(end);
    applyEdit(
      next,
      start + before.length,
      start + before.length + content.length,
    );
  };

  const toggleLinePrefix = (prefix: string, numbered = false) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;

    const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const rawLineEnd = value.indexOf('\n', end);
    const lineEnd = rawLineEnd === -1 ? value.length : rawLineEnd;

    const block = value.slice(lineStart, lineEnd);
    const lines = block.split('\n');

    let transformed: string[];
    if (numbered) {
      const allNumbered = lines.every((l) => /^\s*\d+\.\s+/.test(l));
      transformed = allNumbered
        ? lines.map((l) => l.replace(/^\s*\d+\.\s+/, ''))
        : lines.map((l, idx) => `${idx + 1}. ${l.replace(/^#{1,4}\s+|^[-*]\s+|^>\s+/, '')}`);
    } else if (prefix.startsWith('#')) {
      const headingRegex = new RegExp(`^${prefix.trim()}\\s+`);
      const allMatch = lines.every((l) => headingRegex.test(l));
      transformed = allMatch
        ? lines.map((l) => l.replace(headingRegex, ''))
        : lines.map((l) => `${prefix}${l.replace(/^#{1,4}\s+/, '')}`);
    } else {
      const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`^${escaped}`);
      const allMatch = lines.every((l) => regex.test(l));
      transformed = allMatch
        ? lines.map((l) => l.replace(regex, ''))
        : lines.map((l) => `${prefix}${l}`);
    }

    const replacement = transformed.join('\n');
    const next = value.slice(0, lineStart) + replacement + value.slice(lineEnd);
    applyEdit(next, lineStart, lineStart + replacement.length);
  };

  const insertDivider = () => {
    const el = textareaRef.current;
    const pos = el?.selectionEnd ?? value.length;
    const needsLeadingNewline = pos > 0 && value[pos - 1] !== '\n';
    const snippet = `${needsLeadingNewline ? '\n\n' : '\n'}---\n\n`;
    const next = value.slice(0, pos) + snippet + value.slice(pos);
    applyEdit(next, pos + snippet.length, pos + snippet.length);
  };

  const openLinkBuilder = () => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    setLinkSelection({ start, end });
    setLinkText(value.slice(start, end) || '');
    setLinkUrl('https://');
    setShowCodeModal(false);
    setShowTableModal(false);
    setShowLinkModal(true);
  };

  const confirmInsertLink = () => {
    const cleanText = linkText.trim() || linkUrl.trim() || 'link';
    const cleanUrl = linkUrl.trim() || 'https://';
    const markdownLink = `[${cleanText}](${cleanUrl})`;
    const next =
      value.slice(0, linkSelection.start) +
      markdownLink +
      value.slice(linkSelection.end);
    setShowLinkModal(false);
    applyEdit(
      next,
      linkSelection.start + markdownLink.length,
      linkSelection.start + markdownLink.length,
    );
  };

  const openCodeBuilder = () => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    setCodeSelection({ start, end });
    setCodeSnippet(value.slice(start, end));
    setShowLinkModal(false);
    setShowTableModal(false);
    setShowCodeModal(true);
  };

  const confirmInsertCode = () => {
    const before = value.slice(0, codeSelection.start);
    const after = value.slice(codeSelection.end);
    const prefix = before.length > 0 && !before.endsWith('\n') ? '\n\n' : '';
    const suffix = after.length > 0 && !after.startsWith('\n') ? '\n\n' : '\n';
    const body = codeSnippet.replace(/\n$/, '');
    const block = `${prefix}\`\`\`${codeLang}\n${body}\n\`\`\`${suffix}`;
    const next = before + block + after;
    setShowCodeModal(false);
    const cursorPos = before.length + prefix.length + 3 + codeLang.length + 1 + body.length;
    applyEdit(next, cursorPos, cursorPos);
  };

  const openTableBuilder = () => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? value.length;
    const existing = findMarkdownTableAtCursor(value, cursor);
    if (existing) {
      setTableHeaders(existing.headers);
      setTableRows(existing.rows);
      setTableReplaceRange({ start: existing.startIndex, end: existing.endIndex });
    } else {
      setTableHeaders(['Column 1', 'Column 2', 'Column 3']);
      setTableRows([
        ['', '', ''],
        ['', '', ''],
      ]);
      setTableReplaceRange(null);
    }
    setShowLinkModal(false);
    setShowCodeModal(false);
    setShowTableModal(true);
  };

  const addTableCol = () => {
    if (tableHeaders.length >= 8) return;
    setTableHeaders((prev) => [...prev, `Column ${prev.length + 1}`]);
    setTableRows((prev) => prev.map((r) => [...r, '']));
  };

  const removeTableCol = (colIdx: number) => {
    if (tableHeaders.length <= 1) return;
    setTableHeaders((prev) => prev.filter((_, i) => i !== colIdx));
    setTableRows((prev) => prev.map((r) => r.filter((_, i) => i !== colIdx)));
  };

  const addTableRow = () => {
    if (tableRows.length >= 20) return;
    setTableRows((prev) => [
      ...prev,
      Array.from({ length: tableHeaders.length }, () => ''),
    ]);
  };

  const removeTableRow = (rowIdx: number) => {
    if (tableRows.length <= 1) return;
    setTableRows((prev) => prev.filter((_, i) => i !== rowIdx));
  };

  const confirmInsertTable = () => {
    const mdTable = serializeMarkdownTable(tableHeaders, tableRows);
    const el = textareaRef.current;
    const start = tableReplaceRange?.start ?? (el?.selectionStart ?? value.length);
    const end = tableReplaceRange?.end ?? (el?.selectionEnd ?? value.length);

    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before.length > 0 && !before.endsWith('\n\n')
      ? before.endsWith('\n')
        ? '\n'
        : '\n\n'
      : '';
    const suffix = after.length > 0 && !after.startsWith('\n') ? '\n\n' : '\n';

    const inserted = `${prefix}${mdTable}${suffix}`;
    const next = before + inserted + after;
    setShowTableModal(false);
    const endPos = before.length + inserted.length;
    applyEdit(next, endPos, endPos);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      wrapSelection('**', '**', 'bold text');
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      wrapSelection('*', '*', 'italic text');
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openLinkBuilder();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      wrapSelection('`', '`', 'code');
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      applyEdit(next, start + 2, start + 2);
    }
  };

  const fontClass =
    editorFont === 'mono'
      ? 'font-mono text-[13.5px] leading-[1.65]'
      : editorFont === 'serif'
        ? 'font-serif text-[17.5px] leading-[1.7]'
        : 'font-sans text-[15.5px] leading-[1.7]';

  const toolbarBtnClass =
    'cursor-pointer px-2.5 py-1.5 text-[13px] font-sans text-[var(--fg)] hover:bg-[var(--bg)] hover:text-[var(--accent)] border border-transparent hover:border-[var(--border)] transition-colors';

  return (
    <div className="space-y-3">
      {/* Header Row: Label, Stats, View Mode, Font Choice */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--surface)] border border-[var(--border)] px-4 py-2.5" style={{ borderRadius: '6px' }}>
        <div className="flex items-center gap-3">
          <span className="font-sans text-[14px] font-semibold text-[var(--fg)]">
            {label}
          </span>
          <span className="font-mono text-[12.5px] text-[var(--muted)] tabular-nums bg-[var(--bg)] border border-[var(--border)] px-2 py-0.5" style={{ borderRadius: '3px' }}>
            {wordCount} words · {readTime} min read
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-4 font-mono text-[12px]">
          {mode !== 'preview' && (
            <div className="hidden sm:flex items-center gap-1.5 text-[var(--muted)]">
              <span>Font:</span>
              {(['sans', 'serif', 'mono'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setEditorFont(f)}
                  className={`cursor-pointer px-1.5 py-0.5 uppercase ${
                    editorFont === f
                      ? 'text-[var(--accent)] font-semibold underline underline-offset-4'
                      : 'hover:text-[var(--fg)]'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-1.5 bg-[var(--bg)] border border-[var(--border)] p-1" style={{ borderRadius: '4px' }}>
            {(['write', 'split', 'preview'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`cursor-pointer px-3 py-1 font-sans text-[13px] font-medium capitalize ${
                  mode === m
                    ? 'bg-[var(--fg)] text-[var(--bg)] shadow-sm'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
                style={{ borderRadius: '3px' }}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Interactive Formatting Toolbar (visible when writing) */}
      {mode !== 'preview' && (
        <div
          className="bg-[var(--surface)] border border-[var(--border)] px-3 py-2 flex flex-wrap items-center gap-1"
          style={{ borderRadius: '6px' }}
        >
          <button
            type="button"
            title="Heading 2"
            onClick={() => toggleLinePrefix('## ')}
            className={`${toolbarBtnClass} font-semibold`}
          >
            H2
          </button>
          <button
            type="button"
            title="Heading 3"
            onClick={() => toggleLinePrefix('### ')}
            className={`${toolbarBtnClass} font-semibold`}
          >
            H3
          </button>

          <span className="h-4 w-[1px] bg-[var(--border)] mx-1.5" aria-hidden="true" />

          <button
            type="button"
            title="Bold (Ctrl/Cmd + B)"
            onClick={() => wrapSelection('**', '**', 'bold text')}
            className={`${toolbarBtnClass} font-bold`}
          >
            Bold
          </button>
          <button
            type="button"
            title="Italic (Ctrl/Cmd + I)"
            onClick={() => wrapSelection('*', '*', 'italic text')}
            className={`${toolbarBtnClass} italic`}
          >
            Italic
          </button>
          <button
            type="button"
            title="Inline Code (Ctrl/Cmd + E)"
            onClick={() => wrapSelection('`', '`', 'code')}
            className={`${toolbarBtnClass} font-mono`}
          >
            {'`code`'}
          </button>
          <button
            type="button"
            title="Insert or wrap Link (Ctrl/Cmd + K)"
            onClick={openLinkBuilder}
            className={toolbarBtnClass}
          >
            Link
          </button>

          <span className="h-4 w-[1px] bg-[var(--border)] mx-1.5" aria-hidden="true" />

          <button
            type="button"
            title="Convert lines to bullet list"
            onClick={() => toggleLinePrefix('- ')}
            className={toolbarBtnClass}
          >
            • List
          </button>
          <button
            type="button"
            title="Convert lines to numbered list"
            onClick={() => toggleLinePrefix('1. ', true)}
            className={toolbarBtnClass}
          >
            1. List
          </button>
          <button
            type="button"
            title="Quote block"
            onClick={() => toggleLinePrefix('> ')}
            className={toolbarBtnClass}
          >
            Quote
          </button>
          <button
            type="button"
            title="Divider line"
            onClick={insertDivider}
            className={toolbarBtnClass}
          >
            Divider
          </button>

          <span className="h-4 w-[1px] bg-[var(--border)] mx-1.5" aria-hidden="true" />

          <button
            type="button"
            title="Insert syntax-highlighted code block"
            onClick={openCodeBuilder}
            className={`${toolbarBtnClass} font-mono`}
          >
            {'{ } Code block'}
          </button>
          <button
            type="button"
            title="Create or edit table visually"
            onClick={openTableBuilder}
            className={`${toolbarBtnClass} text-[var(--accent)] font-semibold`}
          >
            ⊞ Table builder
          </button>
          <button
            type="button"
            title="Insert picture or diagram"
            onClick={openImageBuilder}
            className={`${toolbarBtnClass} font-medium`}
          >
            🖼 Image / Diagram
          </button>
        </div>
      )}

      {/* Interactive Image / Diagram Popover */}
      {showImageModal && (
        <div
          className="bg-[var(--surface)] border border-[var(--border)] p-4 sm:p-5 space-y-4 shadow-sm"
          style={{ borderRadius: '6px' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
            <div className="flex items-center gap-2">
              <span className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                Insert Diagram or Image
              </span>
              <div className="flex items-center gap-1 bg-[var(--bg)] border border-[var(--border)] p-0.5" style={{ borderRadius: '4px' }}>
                <button
                  type="button"
                  onClick={() => setImageTab('upload')}
                  className={`cursor-pointer px-2.5 py-0.5 font-sans text-[12px] font-medium transition-colors ${
                    imageTab === 'upload'
                      ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                  style={{ borderRadius: '3px' }}
                >
                  From Device
                </button>
                <button
                  type="button"
                  onClick={() => setImageTab('url')}
                  className={`cursor-pointer px-2.5 py-0.5 font-sans text-[12px] font-medium transition-colors ${
                    imageTab === 'url'
                      ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                  style={{ borderRadius: '3px' }}
                >
                  Web URL
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowImageModal(false)}
              className="cursor-pointer font-mono text-[12px] text-[var(--muted)] hover:text-[var(--accent)]"
            >
              Cancel
            </button>
          </div>

          {uploadError && (
            <div className="p-2.5 bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 font-sans text-[13px]" style={{ borderRadius: '4px' }}>
              {uploadError}
            </div>
          )}

          {imageTab === 'upload' ? (
            <div className="space-y-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.svg"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleDeviceFile(f);
                }}
              />

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleDeviceFile(f);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`cursor-pointer border-2 border-dashed p-4 text-center transition-all ${
                  isDragOver
                    ? 'border-[var(--accent)] bg-[var(--accent)]/5'
                    : 'border-[var(--border)] hover:border-[var(--accent)] bg-[var(--bg)]'
                }`}
                style={{ borderRadius: '6px' }}
              >
                {uploadingImage ? (
                  <p className="font-sans text-[13.5px] text-[var(--accent)] animate-pulse">
                    Reading and compressing diagram...
                  </p>
                ) : imageUrl ? (
                  <div className="flex items-center justify-center gap-4">
                    <img
                      src={imageUrl}
                      alt="Uploaded diagram preview"
                      className="max-h-20 max-w-[120px] object-contain border border-[var(--border)] bg-white"
                      style={{ borderRadius: '4px' }}
                    />
                    <div className="text-left font-sans text-[13px]">
                      <p className="font-medium text-[var(--fg)]">Diagram ready to insert</p>
                      <p className="text-[var(--muted)] font-mono text-[12px]">
                        Click or drop new file to replace
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <p className="font-sans text-[13.5px] font-medium text-[var(--fg)]">
                      Drop diagram from device or <span className="text-[var(--accent)] underline underline-offset-2">browse</span>
                    </p>
                    <p className="font-mono text-[11.5px] text-[var(--muted)]">
                      Supports SVG, PNG, JPG, WebP · Auto-optimized for Firestore
                    </p>
                  </div>
                )}
              </div>

              {/* Firestore Document Limit Gauge */}
              <div className="bg-[var(--bg)] border border-[var(--border)] p-3 space-y-1.5" style={{ borderRadius: '4px' }}>
                <div className="flex items-center justify-between font-mono text-[12px]">
                  <span className="text-[var(--muted)]">Firestore Document Limit:</span>
                  <span className="text-[var(--fg)] font-medium">1,048,576 B (1.0 MB max)</span>
                </div>
                {uploadedBytes > 0 ? (
                  <>
                    <div className="h-1.5 w-full bg-[var(--surface)] overflow-hidden" style={{ borderRadius: '2px' }}>
                      <div
                        className={`h-full transition-all duration-200 ${
                          uploadedBytes > 850000 ? 'bg-amber-500' : 'bg-[var(--accent)]'
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(3, (uploadedBytes / FIRESTORE_MAX_DOC_BYTES) * 100))}%`,
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between font-mono text-[11.5px] text-[var(--muted)]">
                      <span>{formatBytes(uploadedBytes)} ({((uploadedBytes / FIRESTORE_MAX_DOC_BYTES) * 100).toFixed(1)}% of 1MB limit)</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                        ✓ Fits safely in Firestore
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="font-mono text-[11px] text-[var(--muted)]">
                    Device files are compressed client-side to fit securely under Firestore's 1MB limit.
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <input
                type="url"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="Image or diagram URL (https://...)"
                className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '3px' }}
              />
            </div>
          )}

          <div className="space-y-1">
            <span className="block font-sans text-[12.5px] text-[var(--muted)]">
              Caption / Alt text (optional)
            </span>
            <input
              type="text"
              value={imageAlt}
              onChange={(e) => setImageAlt(e.target.value)}
              placeholder="e.g., Microservices architecture diagram, flow of data"
              className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              style={{ borderRadius: '3px' }}
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-2">
            <button
              type="button"
              disabled={uploadingImage || !imageUrl}
              onClick={confirmInsertImage}
              className="cursor-pointer bg-[var(--fg)] text-[var(--bg)] px-4 py-2 font-sans text-[13.5px] font-medium hover:bg-[var(--accent)] disabled:opacity-50"
              style={{ borderRadius: '3px' }}
            >
              Insert into post
            </button>
            <span className="font-mono text-[11.5px] text-[var(--muted)]">
              Inserts standard Markdown image tag at cursor
            </span>
          </div>
        </div>
      )}

      {/* Interactive Link Popover */}
      {showLinkModal && (
        <div
          className="bg-[var(--surface)] border border-[var(--border)] p-4 space-y-3 shadow-sm"
          style={{ borderRadius: '6px' }}
        >
          <div className="flex items-center justify-between">
            <span className="font-sans text-[14px] font-medium text-[var(--fg)]">
              Insert link
            </span>
            <button
              type="button"
              onClick={() => setShowLinkModal(false)}
              className="cursor-pointer font-mono text-[12px] text-[var(--muted)] hover:text-[var(--accent)]"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={linkText}
              onChange={(e) => setLinkText(e.target.value)}
              placeholder="Display text"
              className="bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-sans text-[14px] text-[var(--fg)]"
              style={{ borderRadius: '3px' }}
            />
            <input
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://..."
              className="bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[13.5px] text-[var(--fg)]"
              style={{ borderRadius: '3px' }}
            />
          </div>
          <div>
            <button
              type="button"
              onClick={confirmInsertLink}
              className="cursor-pointer bg-[var(--fg)] text-[var(--bg)] px-4 py-2 font-sans text-[14px] hover:bg-[var(--accent)]"
              style={{ borderRadius: '3px' }}
            >
              Insert link
            </button>
          </div>
        </div>
      )}

      {/* Interactive Code Block Builder */}
      {showCodeModal && (
        <div
          className="bg-[var(--surface)] border border-[var(--border)] p-4 space-y-3 shadow-sm"
          style={{ borderRadius: '6px' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-sans text-[14px] font-medium text-[var(--fg)]">
              Insert code block
            </span>
            <div className="flex items-center gap-3">
              <select
                value={codeLang}
                onChange={(e) => setCodeLang(e.target.value)}
                className="bg-[var(--bg)] border border-[var(--border)] px-3 py-1.5 font-mono text-[13px] text-[var(--fg)]"
                style={{ borderRadius: '3px' }}
              >
                {CODE_LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowCodeModal(false)}
                className="cursor-pointer font-mono text-[12px] text-[var(--muted)] hover:text-[var(--accent)]"
              >
                Cancel
              </button>
            </div>
          </div>
          <textarea
            rows={6}
            value={codeSnippet}
            onChange={(e) => setCodeSnippet(e.target.value)}
            placeholder="Paste or write code..."
            className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2.5 font-mono text-[13.5px] leading-[1.6] text-[var(--fg)]"
            style={{ borderRadius: '4px' }}
          />
          <div>
            <button
              type="button"
              onClick={confirmInsertCode}
              className="cursor-pointer bg-[var(--fg)] text-[var(--bg)] px-4 py-2 font-sans text-[14px] hover:bg-[var(--accent)]"
              style={{ borderRadius: '3px' }}
            >
              Insert code block
            </button>
          </div>
        </div>
      )}

      {/* Interactive Visual Table Builder / Editor */}
      {showTableModal && (
        <div
          className="bg-[var(--surface)] border border-[var(--border)] p-4 space-y-4 shadow-sm"
          style={{ borderRadius: '6px' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                {tableReplaceRange ? 'Edit existing table' : 'Interactive table builder'}
              </p>
              <p className="font-sans text-[12.5px] text-[var(--muted)]">
                Fill cells below — converts cleanly to Markdown and renders in live preview.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[12px]">
              <button
                type="button"
                onClick={addTableCol}
                className="cursor-pointer border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--fg)] hover:border-[var(--accent)]"
                style={{ borderRadius: '3px' }}
              >
                + Column
              </button>
              <button
                type="button"
                onClick={addTableRow}
                className="cursor-pointer border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--fg)] hover:border-[var(--accent)]"
                style={{ borderRadius: '3px' }}
              >
                + Row
              </button>
              <button
                type="button"
                onClick={() => setShowTableModal(false)}
                className="cursor-pointer px-2.5 py-1 text-[var(--muted)] hover:text-[var(--accent)]"
              >
                Cancel
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-[var(--border)] bg-[var(--bg)]" style={{ borderRadius: '4px' }}>
            <table className="w-full border-collapse text-left font-sans text-[13.5px]">
              <thead>
                <tr className="bg-[var(--surface)] border-b border-[var(--border)]">
                  {tableHeaders.map((header, colIdx) => (
                    <th key={colIdx} className="p-2.5 border-r border-[var(--border)] last:border-r-0 min-w-[140px]">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={header}
                          onChange={(e) => {
                            const val = e.target.value;
                            setTableHeaders((prev) =>
                              prev.map((h, i) => (i === colIdx ? val : h)),
                            );
                          }}
                          placeholder={`Header ${colIdx + 1}`}
                          className="w-full bg-transparent font-semibold text-[var(--fg)] focus:outline-none"
                        />
                        {tableHeaders.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeTableCol(colIdx)}
                            aria-label="Remove column"
                            className="cursor-pointer text-[var(--muted)] hover:text-[var(--accent)] px-1 font-mono text-sm"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {tableRows.map((row, rowIdx) => (
                  <tr key={rowIdx} className="border-b border-[var(--border)] last:border-b-0">
                    {tableHeaders.map((_, colIdx) => (
                      <td key={colIdx} className="p-2.5 border-r border-[var(--border)] last:border-r-0">
                        <input
                          type="text"
                          value={row[colIdx] ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setTableRows((prev) =>
                              prev.map((r, rI) =>
                                rI === rowIdx
                                  ? r.map((c, cI) => (cI === colIdx ? val : c))
                                  : r,
                              ),
                            );
                          }}
                          placeholder="Cell value..."
                          className="w-full bg-transparent text-[var(--fg)] placeholder:text-[var(--muted)]/60 focus:outline-none"
                        />
                      </td>
                    ))}
                    <td className="p-2 text-center">
                      {tableRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeTableRow(rowIdx)}
                          aria-label="Remove row"
                          className="cursor-pointer font-mono text-[14px] text-[var(--muted)] hover:text-[var(--accent)]"
                        >
                          ×
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={confirmInsertTable}
              className="cursor-pointer bg-[var(--fg)] text-[var(--bg)] px-4 py-2 font-sans text-[13.5px] hover:bg-[var(--accent)]"
              style={{ borderRadius: '3px' }}
            >
              {tableReplaceRange ? 'Update table' : 'Insert table'}
            </button>
            <span className="font-mono text-[12px] text-[var(--muted)]">
              Tip: place cursor inside any table later and click Table builder to edit cells visually.
            </span>
          </div>
        </div>
      )}

      {/* Main Split / Write / Preview Panes */}
      <div
        className={`grid gap-5 ${
          mode === 'split' ? 'grid-cols-1 lg:grid-cols-2 items-start' : 'grid-cols-1'
        }`}
      >
        {mode !== 'preview' && (
          <div className="space-y-2">
            <div className="border border-[var(--border)] bg-[var(--bg)] shadow-sm relative" style={{ borderRadius: '6px' }}>
              <textarea
                ref={textareaRef}
                rows={minRows}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onDrop={handleDropOnTextarea}
                placeholder={placeholder}
                spellCheck
                className={`w-full min-h-[480px] resize-y bg-transparent px-5 py-4 text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none ${fontClass}`}
              />

              {inlineNotice && (
                <div
                  className="absolute bottom-3 left-4 right-4 bg-[var(--surface)]/95 backdrop-blur-sm border border-[var(--border)] shadow-md px-3.5 py-2 font-mono text-[12.5px] text-[var(--accent)] flex items-center justify-between"
                  style={{ borderRadius: '4px' }}
                >
                  <span>{inlineNotice}</span>
                  <button
                    type="button"
                    onClick={() => setInlineNotice('')}
                    className="cursor-pointer font-bold opacity-60 hover:opacity-100"
                  >
                    ×
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[12px] font-mono text-[var(--muted)]">
              <span>💡 Paste screenshot (Ctrl+V) or drop image anywhere between paragraphs</span>
              <span>Images auto-saved to Firestore</span>
            </div>
          </div>
        )}

        {mode !== 'write' && (
          <div
            className="border border-[var(--border)] bg-[var(--bg)] px-6 py-8 min-h-[480px] max-h-[820px] overflow-y-auto shadow-sm"
            style={{ borderRadius: '6px' }}
          >
            {/* True Published Preview Header Wrapper */}
            <article className="relative">
              {previewTitle && (
                <>
                  <header className="pb-6">
                    <h1 className="font-serif text-[32px] sm:text-[38px] font-medium leading-[1.18] tracking-[-0.02em] text-[var(--fg)] text-balance">
                      {previewTitle}
                    </h1>
                    {previewMeta && (
                      <p className="mt-3 font-mono text-[13px] leading-[1.6] text-[var(--muted)]">
                        {previewMeta}
                      </p>
                    )}
                  </header>

                  {previewCoverUrl && (
                    <div
                      className="mb-7 overflow-hidden border border-[var(--border)] bg-white dark:bg-[#1C1B19] shadow-xs flex items-center justify-center p-2 sm:p-3"
                      style={{ borderRadius: '6px' }}
                    >
                      <img
                        src={previewCoverUrl}
                        alt={previewTitle || 'Cover illustration or diagram'}
                        className="w-full max-h-[440px] object-contain mx-auto"
                      />
                    </div>
                  )}

                  <div className="h-[1px] bg-[var(--border)] mb-8" />
                </>
              )}

              {value.trim() ? (
                <MarkdownRenderer content={value} />
              ) : (
                <p className="font-serif text-[18px] italic text-[var(--muted)]">
                  Live published preview appears here as you write...
                </p>
              )}
            </article>
          </div>
        )}
      </div>
    </div>
  );
}
