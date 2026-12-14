import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isPredominantlyChinesePrompt } from '@bigbotart/shared';

type Direction = 'en-zh' | 'zh-en';
type DirtySide = 'en' | 'zh' | null;

interface PromptTranslationDialogProps {
  nodeTitle: string;
  projectId: string | null;
  initialEnglish: string;
  initialChinese: string;
  /** 检查器里的英文在上次翻译保存后又被改过:保存时需先刷新中文。 */
  initialEnglishDirty?: boolean;
  onClose: () => void;
  onSave: (value: { english: string; chinese: string }) => void;
}

/**
 * 图片提示词双语编辑窗口。
 * 翻译只改窗口草稿;保存时才一次性写回 prompt / promptZh,避免半途覆盖画布。
 * 任一侧有未同步修改时,「同步并保存」会先回译该侧,再保存双语结果。
 */
export function PromptTranslationDialog({
  nodeTitle,
  projectId,
  initialEnglish,
  initialChinese,
  initialEnglishDirty = false,
  onClose,
  onSave,
}: PromptTranslationDialogProps) {
  // prompt 的语义是“实际生成文本”，不保证它一定是英文。中文源文本先归到中文栏,
  // 否则会把中文当中译英的反向结果,或误送进“英译中”通道。
  const chineseSource = isPredominantlyChinesePrompt(initialEnglish);
  const [english, setEnglish] = useState(chineseSource ? '' : initialEnglish);
  const [chinese, setChinese] = useState(
    chineseSource
      ? (isPredominantlyChinesePrompt(initialChinese) ? initialChinese : initialEnglish)
      : initialChinese,
  );
  const [dirtySide, setDirtySide] = useState<DirtySide>(chineseSource ? 'zh' : initialEnglishDirty ? 'en' : null);
  const [busy, setBusy] = useState<Direction | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(
    chineseSource
      ? '检测到原提示词是中文，已放入中文栏；保存时将同步为英文'
      : initialEnglishDirty
        ? '英文已在检查器中修改，保存时会先同步中文'
        : initialChinese
          ? '双语已载入，可编辑任一侧后同步'
          : '点击「翻译成中文」开始，或直接填写中文',
  );
  const englishRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    englishRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const translate = async (direction: Direction): Promise<{ english: string; chinese: string } | null> => {
    const source = direction === 'en-zh' ? english : chinese;
    if (!source.trim()) {
      setError(direction === 'en-zh' ? '请先填写英文提示词。' : '请先填写中文提示词。');
      return null;
    }
    setBusy(direction);
    setError('');
    setNotice(direction === 'en-zh' ? '正在把英文翻译成中文…' : '正在把中文同步为英文…');
    try {
      const result = await window.bigbotart.translatePrompt({ projectId, direction, text: source });
      if (!result.ok) {
        setError(result.error || '翻译失败，请检查 LLM 设置后重试。');
        setNotice('翻译未完成，当前草稿已保留');
        return null;
      }
      const next = direction === 'en-zh'
        ? { english, chinese: result.text }
        : { english: result.text, chinese };
      if (direction === 'en-zh') setChinese(result.text);
      else setEnglish(result.text);
      setDirtySide(null);
      setNotice(`${direction === 'en-zh' ? '英译中' : '中译英'}完成 · ${result.model}`);
      return next;
    } catch (e) {
      setError(`翻译请求失败:${(e as Error).message}`);
      setNotice('翻译未完成，当前草稿已保留');
      return null;
    } finally {
      setBusy(null);
    }
  };

  const save = async (): Promise<void> => {
    let next = { english, chinese };
    // 最后编辑的一侧是唯一需要回译的一侧;已同步或仅浏览时不额外调用模型。
    if (dirtySide === 'en' && english.trim()) {
      const translated = await translate('en-zh');
      if (!translated) return;
      next = translated;
    } else if (dirtySide === 'zh' && chinese.trim()) {
      const translated = await translate('zh-en');
      if (!translated) return;
      next = translated;
    }
    onSave(next);
  };

  return createPortal(
    <div
      className="ovl prompt-translate-ovl"
      data-od-id="prompt-translation-dialog"
      onClick={() => { if (!busy) onClose(); }}
    >
      <section
        className="mcard prompt-translate-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-translate-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="mhead prompt-translate-head">
          <div className="prompt-translate-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}>
              <path d="M4 5h9M8.5 3v2M6 5c.7 4.4 3.2 7.5 7 9M11 5c-.8 3.5-3 6.2-6 7.5" />
              <path d="m12.5 20 3.5-9 3.5 9M14 17h4M19 20h2" />
            </svg>
          </div>
          <div className="prompt-translate-heading">
            <b id="prompt-translate-title">提示词中英翻译</b>
            <span>「{nodeTitle}」· 使用当前项目 LLM</span>
          </div>
          <button
            type="button"
            className="mx prompt-translate-close"
            aria-label="关闭翻译窗口"
            disabled={!!busy}
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>

        <div className="prompt-translate-tip">
          英文用于实际生成，中文随节点保存。修改任一侧后，保存会先同步另一侧。
        </div>

        <div className="prompt-translate-grid">
          <section className="prompt-translate-pane" aria-labelledby="prompt-english-label">
            <div className="prompt-translate-label-row">
              <label id="prompt-english-label" htmlFor="prompt-english-text">English</label>
              <span>实际生成提示词</span>
              {dirtySide === 'en' ? <i>未同步</i> : null}
            </div>
            <textarea
              ref={englishRef}
              id="prompt-english-text"
              className="mono"
              value={english}
              disabled={!!busy}
              spellCheck={false}
              placeholder="Enter or edit the English prompt…"
              onChange={(event) => {
                setEnglish(event.target.value);
                setDirtySide('en');
                setError('');
                setNotice('英文有未同步修改');
              }}
            />
            <div className="prompt-translate-pane-foot">
              <span>{english.length} 字符</span>
              <button
                type="button"
                className="btn btn-s btn-sm"
                disabled={!!busy || !english.trim()}
                onClick={() => { void translate('en-zh'); }}
              >
                {busy === 'en-zh' ? <span className="spin" aria-hidden="true" /> : null}
                {busy === 'en-zh' ? '正在翻译…' : '翻译成中文'}
              </button>
            </div>
          </section>

          <section className="prompt-translate-pane" aria-labelledby="prompt-chinese-label">
            <div className="prompt-translate-label-row">
              <label id="prompt-chinese-label" htmlFor="prompt-chinese-text">中文</label>
              <span>翻译与编辑</span>
              {dirtySide === 'zh' ? <i>未同步</i> : null}
            </div>
            <textarea
              id="prompt-chinese-text"
              value={chinese}
              disabled={!!busy}
              placeholder="查看中文翻译，或直接修改中文后同步为英文…"
              onChange={(event) => {
                setChinese(event.target.value);
                setDirtySide('zh');
                setError('');
                setNotice('中文有未同步修改');
              }}
            />
            <div className="prompt-translate-pane-foot">
              <span>{chinese.length} 字符</span>
              <button
                type="button"
                className="btn btn-s btn-sm"
                disabled={!!busy || !chinese.trim()}
                onClick={() => { void translate('zh-en'); }}
              >
                {busy === 'zh-en' ? <span className="spin" aria-hidden="true" /> : null}
                {busy === 'zh-en' ? '正在同步…' : '同步为英文'}
              </button>
            </div>
          </section>
        </div>

        <div className="prompt-translate-status" aria-live="polite">
          {error ? <span className="prompt-translate-error">{error}</span> : <span>{notice}</span>}
        </div>

        <footer className="mfoot prompt-translate-foot">
          <span>保存前不会改动画布</span>
          <button type="button" className="btn btn-s btn-sm" disabled={!!busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-p btn-sm" disabled={!!busy} onClick={() => { void save(); }}>
            {busy ? <span className="spin" aria-hidden="true" /> : null}
            {busy ? '正在同步…' : dirtySide ? '同步并保存' : '保存到提示词'}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
