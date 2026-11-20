/**
 * 读取本机 cursor-agent 账号可用模型。
 *
 * 设置页「Cursor CLI」直接列出可选模型,不能让用户猜模型 id。
 * `cursor-agent --list-models` 的文本形如:
 *   auto - Auto (current, default)
 *   composer-2.5 - Composer 2.5
 */
import { spawn } from 'node:child_process';

export interface CursorCliModel {
  id: string;
  label: string;
}

const MODEL_LINE = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s+-\s+(.+)$/;

/** 从 `--list-models` 的 stdout 抽出 id + 展示名。标题行、空行、报错行都跳过。 */
export function parseCursorModelList(text: string): CursorCliModel[] {
  const out: CursorCliModel[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const match = MODEL_LINE.exec(raw.trim());
    if (!match) continue;
    const id = match[1]!;
    if (seen.has(id)) continue;
    seen.add(id);
    const label = match[2]!.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
    if (!label) continue;
    out.push({ id, label });
  }
  return out;
}

/** stdout 里有模型就成功;否则把 stderr / 退出码变成可展示的失败原因。 */
export function cursorModelListResult(
  stdout: string,
  stderr: string,
  code: number | null,
): { ok: boolean; models: CursorCliModel[]; error?: string } {
  const models = parseCursorModelList(stdout);
  if (models.length > 0) return { ok: true, models };
  const detail = stderr.trim().replace(/\s+/g, ' ');
  const error = detail
    || (code !== 0 ? `Cursor CLI 退出码 ${code ?? 'null'}` : '没有读到可用模型');
  return { ok: false, models: [], error };
}

/** 调本机 cursor-agent --list-models。未安装或未登录时返回 ok:false,不抛。 */
export function listCursorModels(opts?: {
  executable?: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; models: CursorCliModel[]; error?: string }> {
  const executable = opts?.executable ?? process.env.BIGBOTART_CURSOR_CLI ?? 'cursor-agent';
  const timeoutMs = opts?.timeoutMs ?? 20_000;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { ok: boolean; models: CursorCliModel[]; error?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(executable, ['--list-models'], {
      env: { ...process.env, NO_OPEN_BROWSER: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < 2_000_000) stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 8_000) stderr += chunk;
    });
    child.on('error', (error) => {
      finish({
        ok: false,
        models: [],
        error: `无法启动 Cursor CLI(${executable}): ${error.message}。请安装 cursor-agent 并完成 cursor-agent login。`,
      });
    });
    child.on('close', (code) => {
      if (timedOut) {
        finish({ ok: false, models: [], error: '读取 Cursor 模型列表超时' });
        return;
      }
      finish(cursorModelListResult(stdout, stderr, code));
    });
  });
}
