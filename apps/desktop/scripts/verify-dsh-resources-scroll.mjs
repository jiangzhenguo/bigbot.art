import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

/**
 * 回归「生成任务 → 已生成只能挤在一屏、无法滚动」。
 * 用真实 JobCard DOM 结构与当前 CSS，在三个视口验证网格产生溢出且滚轮可滚动。
 * 用法：node apps/desktop/scripts/verify-dsh-resources-scroll.mjs [失败截图路径]
 */
const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const rendererRoot = join(appRoot, 'src/renderer');
const css = [
  readFileSync(join(rendererRoot, 'public/design/colors_and_type.css'), 'utf8'),
  readFileSync(join(rendererRoot, 'src/styles/design-pages.css'), 'utf8'),
  readFileSync(join(rendererRoot, 'src/styles/timeline-design.css'), 'utf8'),
].join('\n');

const cardCount = 15;
const cards = Array.from({ length: cardCount }, (_, index) => `
  <article class="dsh-job-card">
    <button type="button" class="dsh-job-select">
      <span class="dsh-job-thumb"></span>
      <span class="dsh-job-body">
        <span class="dsh-job-title">测试产物 ${index + 1}</span>
        <span class="dsh-job-sub">图片 · 已生成</span>
        <span class="dsh-job-meta"><span class="dsh-badge">DSH</span><span class="dsh-badge">图片</span></span>
        <span class="dsh-job-foot"><span>刚刚</span><span class="mono">job-${index + 1}</span></span>
      </span>
    </button>
    <div class="dsh-card-actions">
      <button type="button" class="dsh-btn dsh-btn-sm">存入资产库</button>
      <button type="button" class="dsh-btn dsh-btn-sm">删除记录</button>
    </div>
  </article>`).join('');

const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
  <div class="pg-dsh-resources"><div class="app">
    <div class="topbar"></div>
    <div class="dsh-toolbar"><div class="dsh-seg"><button class="on">已生成 <span class="n">${cardCount}</span></button></div></div>
    <main class="dsh-work">
      <section class="dsh-list-pane">
        <div class="dsh-list-head"><h2>已生成</h2><span>${cardCount} 条</span></div>
        <div class="dsh-list-scroll" data-od-id="dsh-list-scroll">${cards}</div>
      </section>
      <aside class="dsh-detail-pane"><div class="dsh-detail-scroll"><h1>任务详情</h1></div></aside>
    </main>
  </div></div>
</body></html>`;

const browser = await chromium.launch({
  executablePath: process.env.BIGBOTART_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
let failed = 0;
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1440, height: 600 }, { width: 820, height: 600 }]) {
    const page = await browser.newPage({ viewport });
    await page.setContent(html, { waitUntil: 'load' });
    const list = page.locator('[data-od-id="dsh-list-scroll"]');
    const before = await list.evaluate((el) => ({
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
    }));
    const box = await list.boundingBox();
    if (!box) throw new Error('已生成列表不可见');
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 150));
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(150);
    const scrollTop = await list.evaluate((el) => el.scrollTop);
    const hasOverflow = before.scrollHeight > before.clientHeight;
    const wheelWorks = scrollTop > 0;
    const ok = hasOverflow && wheelWorks;
    if (!ok) {
      failed += 1;
      if (process.argv[2]) await page.screenshot({ path: process.argv[2], fullPage: false });
    }
    console.log(`${ok ? '✓' : '✗'} ${viewport.width}×${viewport.height} — scrollHeight=${before.scrollHeight}, clientHeight=${before.clientHeight}, wheelScrollTop=${scrollTop}`);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(failed ? `\n${failed} 个视口仍无法滚动 ❌` : '\n已生成面板滚动回归通过 ✅');
process.exit(failed ? 1 : 0);
