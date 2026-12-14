import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AccelPack } from '@bigbotart/shared';
import { H3ImageLoraControl, h3ImageLoraPacks } from '../inspector/H3ImageLoraField.js';

const image: AccelPack = {
  id: 'image-style',
  name: '图片风格 LoRA',
  path: '/models/h3-image-style',
  kind: 'style',
  steps: 6,
  domain: 'image',
  targets: ['Image'],
  exists: true,
  layout: 'manifest',
  loraManifest: 'lora.txt',
};
const video: AccelPack = {
  id: 'video-style',
  name: '视频风格包',
  path: '/models/h3-video-style',
  kind: 'style',
  steps: 20,
  targets: ['FL2VA'],
  exists: true,
};

describe('H3 Image LoRA 选择器', () => {
  it('只列图片域模型包,旧数据缺省 domain 不会混进来', () => {
    expect(h3ImageLoraPacks([video, image]).map((p) => p.id)).toEqual(['image-style']);
  });

  it('开启后显示图片包和固定 6 步说明,不提供视频步数档', () => {
    const html = renderToStaticMarkup(
      React.createElement(H3ImageLoraControl, {
        value: { enabled: true, packId: image.id },
        onChange: () => {},
        packs: [image],
      }),
    );
    expect(html).toContain('图片风格 LoRA');
    expect(html).toContain('固定 6 步');
    expect(html).toContain('运行时清单');
    expect(html).toContain('H3_LORA_CACHE');
    expect(html).toContain(image.path);
    expect(html).not.toContain('20 步');
    expect(html).toContain('data-od-id="h3-image-lora"');
  });

  it('保存的视频包 id 不会被显示成有效图片选择', () => {
    const html = renderToStaticMarkup(
      React.createElement(H3ImageLoraControl, {
        value: { enabled: true, packId: video.id },
        onChange: () => {},
        packs: [image],
      }),
    );
    expect(html).toContain('不存在或不是图片包');
  });

  it('没有登记包时也能直选已融合目录,并显示当前目录', () => {
    const html = renderToStaticMarkup(
      React.createElement(H3ImageLoraControl, {
        value: { enabled: true, modelDir: image.path, name: '直选图片 LoRA' },
        onChange: () => {},
        packs: [],
      }),
    );
    expect(html).toContain('data-od-id="h3-image-lora-pick-directory"');
    expect(html).toContain('重新选择目录');
    expect(html).toContain('直选图片 LoRA');
    expect(html).toContain(image.path);
    expect(html).toContain('根目录须含 transformer 与 vae');
    expect(html).not.toContain('暂无已登记图片包');
  });
});
