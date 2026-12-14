/**
 * H3 Image 节点级 LoRA 选择器。
 * h3.c 图像模式支持根目录 lora.txt 运行时清单，也兼容旧离线融合目录。
 * 提交时仅覆盖本次 -d，固定 6 步与基础模型设置保持不变。
 */
import { useEffect, useState } from 'react';
import type { AccelPack } from '@bigbotart/shared';

export interface H3ImageLoraValue {
  enabled?: boolean;
  /** 已登记图片模型包 id；与 modelDir 直选二选一。 */
  packId?: string;
  /** 节点直选的运行时清单或已融合 H3 Image 目录，不要求登记到设置页。 */
  modelDir?: string;
  /** 直选目录的展示名（缺省取目录 basename）。 */
  name?: string;
}

/** 图片节点只允许选图片域包；缺省 domain 的旧数据仍按视频包处理。 */
export function h3ImageLoraPacks(packs: AccelPack[]): AccelPack[] {
  return packs.filter((p) => p.domain === 'image' || p.targets?.includes('Image'));
}

export function H3ImageLoraField({
  value,
  onChange,
  disabled,
}: {
  value: H3ImageLoraValue;
  onChange: (next: H3ImageLoraValue) => void;
  disabled?: boolean;
}) {
  const [packs, setPacks] = useState<AccelPack[]>([]);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState('');
  useEffect(() => {
    const api = window.bigbotart;
    if (typeof api.accelList !== 'function') {
      setPacks([]);
      return;
    }
    void api.accelList().then((all) => setPacks(h3ImageLoraPacks(all))).catch(() => setPacks([]));
  }, []);

  const pickDirectory = (): void => {
    const api = window.bigbotart;
    if (typeof api.accelPickSource !== 'function') {
      setPickError('目录选择通道不可用，请重启应用后再试');
      return;
    }
    setPicking(true);
    setPickError('');
    void api.accelPickSource('directory').then((r) => {
      if (!r.ok) {
        if (!r.canceled) setPickError(r.error ?? '选择目录失败');
        return;
      }
      // 直选目录只写当前节点，不自动登记到全局模型包库。
      onChange({ enabled: true, modelDir: r.path, name: r.name });
    }).catch((e) => setPickError(e instanceof Error ? e.message : String(e)))
      .finally(() => setPicking(false));
  };

  return (
    <H3ImageLoraControl
      value={value}
      onChange={onChange}
      disabled={disabled}
      packs={packs}
      onPickDirectory={pickDirectory}
      picking={picking}
      pickError={pickError}
    />
  );
}

/** 纯展示部分独立导出，便于 UI 回归测试不依赖 IPC。 */
export function H3ImageLoraControl({
  value,
  onChange,
  disabled,
  packs,
  onPickDirectory = () => {},
  picking = false,
  pickError = '',
}: {
  value: H3ImageLoraValue;
  onChange: (next: H3ImageLoraValue) => void;
  disabled?: boolean;
  packs: AccelPack[];
  onPickDirectory?: () => void;
  picking?: boolean;
  pickError?: string;
}) {
  const direct = !!value.modelDir?.trim();
  const defaultPackId = packs.find((p) => p.default)?.id ?? packs[0]?.id;
  const selectedId = direct ? undefined : value.packId ?? defaultPackId;
  const selected = packs.find((p) => p.id === selectedId);
  const staleSelection = !direct && !!value.packId && !selected;
  const activePath = direct ? value.modelDir : selected?.path;
  return (
    <div className="f-sec" data-od-id="h3-image-lora">
      <div className="f-sec-h">
        <span className="lbl">🧩 LoRA</span>
        <span className="mut" style={{ fontSize: 10.5 }}>运行时清单 / 已融合目录 · 固定 6 步</span>
      </div>
      <div className="f-row">
        <span className="f-lbl">开关</span>
        <div className="f-chips">
          <button
            type="button"
            className={`chip${!value.enabled ? ' on' : ''}`}
            data-od-id="h3-image-lora-off"
            disabled={disabled}
            onClick={() => onChange({ ...value, enabled: false })}
          >
            关闭
          </button>
          <button
            type="button"
            className={`chip${value.enabled ? ' on' : ''}`}
            data-od-id="h3-image-lora-on"
            disabled={disabled || (!direct && packs.length === 0)}
            onClick={() => onChange({
              ...value,
              enabled: true,
              ...(!direct && !value.packId && defaultPackId ? { packId: defaultPackId } : {}),
            })}
          >
            开启
          </button>
        </div>
      </div>

      <div className="f-row">
        <span className="f-lbl">模型目录</span>
        <button
          type="button"
          className={`btn btn-s btn-sm${direct ? ' on' : ''}`}
          data-od-id="h3-image-lora-pick-directory"
          disabled={disabled || picking}
          onClick={onPickDirectory}
        >
          {picking ? '选择中…' : direct ? '重新选择目录…' : '选择 LoRA 模型目录…'}
        </button>
      </div>
      {direct ? (
        <div className="f-hint" data-od-id="h3-image-lora-direct">
          当前直选：<b>{value.name || value.modelDir}</b>
        </div>
      ) : null}
      {pickError ? <div className="f-hint f-hint-bad">{pickError}</div> : null}

      {value.enabled && !direct ? (
        <div className="f-row">
          <span className="f-lbl">已登记包</span>
          {packs.length === 0 ? (
            <span className="f-hint">暂无已登记图片包 · 可直接点上方「选择 LoRA 模型目录…」</span>
          ) : (
            <div className="f-chips">
              {packs.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className={`chip${selectedId === p.id ? ' on' : ''}`}
                  data-od-id={`h3-image-lora-pack-${p.id}`}
                  disabled={disabled}
                  onClick={() => onChange({ enabled: true, packId: p.id })}
                >
                  🖼️ {p.name}{p.layout === 'manifest' ? ' · 运行时清单' : ''}{p.exists === false ? ' · 目录缺失' : ''}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
      {staleSelection ? (
        <div className="f-hint f-hint-bad">当前保存的 LoRA 包不存在或不是图片包 · 请重新选择模型目录，或关闭 LoRA</div>
      ) : null}
      <div className="f-hint">
        选择含 <strong>lora.txt</strong> 的运行时清单包，或<strong>已经融合完成</strong>的旧目录；根目录须含 transformer 与 vae。清单包默认仍走 SSD 流式（首次 fold 进 H3_LORA_CACHE），不必开 --image-resident。
        {value.enabled && activePath ? <div className="mono" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{activePath}</div> : null}
        {!value.enabled ? <div style={{ marginTop: 4 }}>关闭时使用「设置 → 引擎」的 H3 Image 基础模型。</div> : null}
      </div>
    </div>
  );
}
