# MiniMax-H3 运行时 LoRA 接入说明

> **变更**：h3.c 现在支持**在加载权重时融合 LoRA**（`--lora` / `H3_LORA` / `<分区>/lora.txt`），不再要求把 LoRA 烘进 62 GiB 的 transformer 副本。
> **环境**：M5 Pro 64GB Apple Silicon / macOS / h3.c 仓库 `/Users/jiangzhenguo/ai/h3/h3.c`（已重编，二进制 `~/ai/h3/h3.c/h3`，BigBotArt 默认用的就是这个路径）/ BigBotArt desktop。
> **读者**：BigBotArt 的维护者或接手改造的 agent。读完应当能：① 用现有包零改动出片；② 把风格包构建从「烘一份 124 GiB 权重」改成「写清单 + 软链」；③ 知道哪几处会踩坑。

---

## TL;DR

| 项 | 旧模式（离线融合） | 新模式（运行时融合） |
|---|---|---|
| 一个风格包占盘 | **124 GiB**（FL2VA + Ref2VA 各一份 62 GiB 烘好权重） | **≈ 1.7 MB**（transformer 软链 + `lora.txt` 清单，组件与底模共享） |
| 出片结果 | 基准 | **逐字节一致**（同一 prompt/seed 下 PSNR = ∞） |
| 加载耗时 | 基准 | **+10~13 s / 次加载**（4 步草稿档约 +20%，20 步整片约 +1.6%） |
| h3.c 传参 | 只能换 `-d` 指向融合目录 | `-d` 指向清单目录（自动读）/ `--lora PATH[:STRENGTH]` / `H3_LORA` |
| 新增约束 | — | **视频**与 `--ssd-streaming` 互斥；**图片**默认可流式（`H3_LORA_CACHE`）；清单不能与「已烘好的权重」同目录 |

BigBotArt 侧结论：**出片链路零改动就能用**（`-d` 语义没变），但有 **3 处必须改**、4 处建议改：

| # | 位置 | 性质 |
|---|---|---|
| ① | `apps/desktop/src/main/h3-style-model.ts`（构建器） | 必改：别再烘 124 GiB，改成写清单 + 软链 |
| ② | `packages/providers/src/h3c-command.ts:419` + `apps/desktop/src/main/render-queue.ts:232` | 必改：包里有清单时不要注入 `--ssd-streaming` |
| ③ | `packages/shared/src/style-model.ts`（类型） | 必改：`StyleModelProgress.stage` / `StyleModelStatus` 增加清单模式 |
| ④ | `apps/desktop/src/main/lora.ts:1-20`、`packages/shared/src/style-model.ts:1-15` | 建议：注释里「h3.c 不接受 --lora」已过时 |
| ⑤ | `packages/shared/src/domain.ts:855`（`AccelPack`） | 建议：加 `loraManifest?: string`，UI 可区分「清单包/烘培包」 |
| ⑥ | `packages/providers/src/h3c-progress.ts` | 建议：解析 `h3: LoRA ...` 日志行，展示本镜头用了哪些适配器 |
| ⑦ | `apps/desktop/src/main/selfcheck.ts:131` | 建议：自检里加一条「运行时 LoRA 能力」探测 |

---

## 0. 本机现状（已落地，可直接验证）

| 项 | 路径 | 说明 |
|---|---|---|
| 底模 | `/Users/jiangzhenguo/ai/h3/MiniMax-H3/` | 唯一一份真实权重（FL2VA + Ref2VA 各 62 GiB transformer） |
| 风格加速包 | `/Users/jiangzhenguo/ai/h3/MiniMax-H3-mystic-turbo/` | 目录 1.7 MB：`FL2VA|lRef2VA/transformer` 软链到底模 + `lora.txt` |
| 风格 LoRA | `~/ai/h3/mysticxxx-lora/MysticXXX_MMH3-V4{,-ref2va}.safetensors` | sd-scripts 命名，带 alpha |
| 加速 LoRA | `~/ai/h3/turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors` | checkpoint 键空间命名，BF16，rank 64/16 |
| 可用空间 | `df` | 441 GiB → 559.6 GiB（删掉两份融合权重后 +123.2 GiB） |

包目录长这样：

```
MiniMax-H3-mystic-turbo/
├── FL2VA/
│   ├── transformer -> ../../MiniMax-H3/FL2VA/transformer   ← 软链，不占盘
│   ├── lora.txt                                            ← 本分区的适配器清单
│   ├── text_encoder/ video_vae/ audio_vae/ tokenizer/ ...   ← 与底模共享（硬链或 clonefile）
│   └── model_index.json
└── Ref2VA/
    ├── transformer -> ../../MiniMax-H3/Ref2VA/transformer
    └── lora.txt
```

---

## 1. h3.c 对外契约

### 1.1 三种传参方式与优先级

| 方式 | 写法 | 作用范围 | 优先级 |
|---|---|---|---|
| 环境变量 | `H3_LORA=/path/a.safetensors:1.0,/path/b.safetensors` | 本次进程内**所有** transformer | 最高 |
| 命令行 | `--lora PATH[:STRENGTH]`（可重复） | 同上（内部就是拼成 `H3_LORA`） | 同上 |
| 分区清单 | `<分区>/lora.txt`、`<分区>/loras.txt`；找不到再找组件目录内同名文件 | 只作用于该组件 | 次之 |

查找顺序（单个组件）：`H3_LORA` → `<分区目录>/lora.txt` → `<分区目录>/loras.txt` → `<transformer 目录>/lora.txt` → 无。

「分区目录」= `-d` 目录下的 `FL2VA/` 或 `Ref2VA/`（图片包则是模型根目录）。把清单放在分区目录而不是 transformer 目录，是为了让两个分区共用同一份底模 transformer、各自挂不同的 LoRA。

```bash
# 视频：分区自动选，此处按是否用参考图走 FL2VA / Ref2VA
~/ai/h3/h3.c/h3 -d ~/ai/h3/MiniMax-H3-mystic-turbo -p "..." --steps 6 --frames 56 -o out.mp4

# 显式覆盖（临时试 LoRA、或调强度）
~/ai/h3/h3.c/h3 -d ~/ai/h3/MiniMax-H3 \
  --lora ~/ai/h3/mysticxxx-lora/MysticXXX_MMH3-V4.safetensors:1.0 \
  --lora ~/ai/h3/turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors:0.8 \
  -p "..." --steps 6 --frames 56 -o out.mp4
```

### 1.2 `lora.txt` 清单格式

```text
# 每行一个适配器：PATH[:STRENGTH]
# 1) '#' 开头为注释，空行忽略
# 2) 相对路径按「清单文件所在目录」解析；也可以用绝对路径
# 3) STRENGTH 缺省 1.0；写成 0.8 就是按 0.8 倍融合
#    下面这两行是「清单位于 <PACK>/FL2VA/lora.txt」时指向 ~/ai/h3/ 下 LoRA 的写法
../../mysticxxx-lora/MysticXXX_MMH3-V4.safetensors:1.0
../../turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors:1.0
```

同一个文件在清单里出现两次会被**直接拒绝**（否则 delta 会被加两遍）：

```
h3: LoRA /path/x.safetensors is listed twice; applying it again would double its delta
```

### 1.3 支持的 LoRA 命名

| 训练器/来源 | 键名样例 | 说明 |
|---|---|---|
| sd-scripts（kohya） | `lora_unet_blocks_24_attn_qkv_proj.lora_down.weight` / `.lora_up.weight` / `.alpha` | alpha 存在时按 `alpha/rank` 缩放 |
| ComfyUI / larryvrh | `blocks.24.attn.qkv_proj.lora_A.weight` / `lora_B.weight`，可带 `diffusion_model.` 前缀 | 未烘焙 alpha，按 1.0（与离线工具一致） |

张量覆盖：`blocks.N.*`、`token_refiner.blocks.N.*`、`final_layer.*`（含 `adaln_proj.linear`）。对不上任何权重的文件只打一行 warning（`no supported targets in LoRA ...`），不算失败。

### 1.4 融合语义（与离线工具逐字节等价）

```
W' = bf16( float(W) + STRENGTH * (alpha/rank) * (B @ A) )
```

F32 累加、只回写时舍入一次 —— 与 `tools/merge_lora_h3.py` 的产物**逐字节相同**，因此运行时包出片与旧融合包出片一致（实测 PSNR = ∞）。多份 LoRA 按清单顺序叠加。

### 1.5 日志与接管点

加载时每个清单文件打一行（**可用于 UI 展示与断言**）：

```
h3: LoRA /Users/jiangzhenguo/ai/h3/mysticxxx-lora/MysticXXX_MMH3-V4.safetensors strength 1 (104 targets)
h3: LoRA /Users/jiangzhenguo/ai/h3/turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors strength 1 (259 targets)
```

- 行数 = 清单条目数；`(N targets)` 是命中该组件的权重张量数（视频 FL2VA 风格包常见 104+259，Ref2VA 常见 80+259）
- 没有任何这行 = 没有融合（底模出片 / 清单没被读到 / 二进制不支持）
- `H3_PROFILE=1` 额外打印 `h3 profile: LoRA fold targets=... encode=... wait=...`
- `H3_LORA_DUMP=<dir>` 把融合后的权重导出成裸 BF16，用于和离线烘培做逐张量 diff（排障用）

### 1.6 硬约束（4 条，都要在 UI 上防呆）

1. **视频与 `--ssd-streaming` 互斥**。视频流式路径在 IO 线程里直接改权重不安全，h3 会直接报错退出：
   ```
   h3: --ssd-streaming cannot honor the LoRA manifest (363 targets); drop the flag or bake the LoRA offline with tools/merge_lora_h3.py
   ```
   **图片例外**：`--image` 默认 SSD 流式可带 LoRA；首次把 `qkv/out/fc1/fc2` fold 进 `H3_LORA_CACHE`（默认 `~/.cache/h3/lora/<fingerprint>/`），之后接近无 LoRA 速度。BigBotArt **不再**因清单自动加 `--image-resident`。
2. **清单不能和「已烘好的 transformer」放在一起**：否则适配器会在已融合权重上再融一次（画面过饱和）。判断方法：该 transformer 目录里若有 `.lora_manifest.json`，说明它是烘培包，不要再给它 `lora.txt` / `--lora`。
3. **分区各自一份清单**：FL2VA 与 Ref2VA 的 LoRA 文件不同（风格 LoRA 通常分两个版本），不要用一个清单覆盖两个分区。
4. **包依赖底模目录**：`transformer` 现在是软链，删掉 `~/ai/h3/MiniMax-H3` 会让包一起失效。

### 1.7 能力探测（避免旧二进制静默出片）

旧版 h3 不认清单也不会报错 —— 它只是按底模出片，**画面「没有风格」但流程全是绿的**。所以在登记「清单模式包」之前，先探测二进制能力：

```ts
import { spawnSync } from 'node:child_process';

/** 二进制是否支持运行时 LoRA（`--lora` 出现在 --help 里） */
export function supportsRuntimeLora(bin: string): boolean {
  const r = spawnSync(bin, ['--help'], { encoding: 'utf8' });
  return /--lora PATH\[:STRENGTH\]/.test(r.stdout ?? '');
}

/** 包是否清单模式：看分区目录里有没有 lora.txt */
export function packUsesManifest(dir: string, target: 'FL2VA' | 'Ref2VA' | 'Image'): boolean {
  const base = target === 'Image' ? dir : join(dir, target);
  return existsSync(join(base, 'lora.txt')) || existsSync(join(base, 'loras.txt'));
}
```

建议：`supportsRuntimeLora(bin) === false` 且包是清单模式时，直接给出「请重编 h3.c」的明确错误，而不是让它跑一遍没风格的片。

---

## 2. 包目录形态

### 2.1 视频包（清单模式）

```
<outDir>/
├── FL2VA/
│   ├── transformer  -> ../../MiniMax-H3/FL2VA/transformer
│   ├── lora.txt
│   └── 其余组件（text_encoder / video_vae / audio_vae / tokenizer / processor / model_index.json）
└── Ref2VA/
    ├── transformer  -> ../../MiniMax-H3/Ref2VA/transformer
    ├── lora.txt
    └── 其余组件
```

- 「其余组件」用 `cp -Rc`（APFS clonefile）复制，实际不占新空间
- transformer 用**相对软链**（`../../MiniMax-H3/FL2VA/transformer`），跨机迁移时换成绝对路径或直接复制底模
- `packTargets()` / `packValid()` 只用 `existsSync`，软链天然通过，**无需改动**

### 2.2 图片包（清单模式）

H3 Image 的目录是「根级 transformer + vae」，所以清单放在**根目录**：

```
<imagePackDir>/
├── transformer  -> /path/to/MiniMax-H3-Image/transformer
├── vae          （clonefile 或软链）
├── lora.txt     ← 图片 LoRA
└── ...
```

图片模式的文本编码器走 `--text-encoder-dir`（一般指 `~/ai/h3/MiniMax-H3/FL2VA/text_encoder`），与包无关。

### 2.3 空间核算

| 内容 | 占盘 |
|---|---|
| 底模（唯一一份） | 196 GiB |
| 每个清单模式视频包 | ≈ 1.7 MB（元数据）+ 与底模共享的组件 |
| 每个烘培模式视频包 | 124 GiB（**新流程不要再产生**） |

---

## 3. BigBotArt 改动清单

### 3.1 已经兼容、不用动

| 位置 | 为什么不用动 |
|---|---|
| `packages/providers/src/h3c-command.ts:386` `args.push('-d', opts.modelDir)` | `-d` 语义没变，清单由 h3 自己按目录发现 |
| `apps/desktop/src/main/lora.ts` `packValid` / `packTargets` | 只看目录结构，软链通过 |
| `apps/desktop/src/main/api-surface.ts:344-357` 包解析 → `params.modelDir` | 包还是「一个目录」，只是内容变轻 |
| `apps/desktop/src/main/selfcheck.ts:131` `--info` 解析 | 仍然输出 5 行 checkpoint 清单（经软链统计） |
| `apps/desktop/src/main/lora.ts` PRESEED 里 `mystic-turbo` 条目 | 路径不变，仍指向 `/Users/jiangzhenguo/ai/h3/MiniMax-H3-mystic-turbo` |

自测（不需要改代码就能跑通）：

```bash
~/ai/h3/h3.c/h3 -d ~/ai/h3/MiniMax-H3-mystic-turbo --info | grep -c tensors   # 期望 5
~/ai/h3/h3.c/h3 -d ~/ai/h3/MiniMax-H3-mystic-turbo -p "a red fox" \
  --steps 6 --frames 56 --width 864 --height 480 -o /tmp/pack.mp4             # 期望日志有 2 行 h3: LoRA
```

### 3.2 必改①：构建器改成「清单 + 软链」

**现状**（`apps/desktop/src/main/h3-style-model.ts`）：

- `:250-262` 复制基础组件（`cp -Rc`，这段保留）
- `:263-270`（`buildLocal`）与 `:376-384`（`styleModelBuild`）调用 `merge_lora_h3.py --lora ... --src base/transformer --dst out/transformer`
- 结果：每个包多出两份 62 GiB 的融合权重

**改成**：不再跑 merge 脚本，改为

```ts
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** 为一个分区写「软链 transformer + lora.txt」 */
function linkTransformerAndManifest(opts: {
  outComponent: string;        // <outDir>/FL2VA 或 <outDir>/Ref2VA
  baseComponent: string;       // <baseDir>/FL2VA（或 Ref2VA / 图片根）
  loraPaths: string[];         // 该分区要挂的适配器（绝对路径最省心）
  strengths?: number[];        // 缺省 1.0
}): void {
  mkdirSync(opts.outComponent, { recursive: true });

  // ① transformer 只做相对软链（不复制、不融合）
  const target = join(opts.baseComponent, 'transformer');
  const link = join(opts.outComponent, 'transformer');
  if (!existsSync(link)) symlinkSync(relative(opts.outComponent, target), link, 'dir');

  // ② 清单：一个适配器一行，可带强度
  const lines = [
    '# BigBotArt 生成：h3.c 运行时 LoRA 清单（加载时融合，不另存权重）',
    '# 语法：PATH[:STRENGTH]，相对路径按本文件目录解析',
    ...opts.loraPaths.map((p, i) => `${p}:${(opts.strengths?.[i] ?? 1.0).toFixed(3)}`),
  ];
  writeFileSync(join(opts.outComponent, 'lora.txt'), lines.join('\n') + '\n', 'utf8');
}
```

调用点（替换原来的 `runStage(..., 'merge-FL2VA', ...)`）：

```ts
for (const sub of targets) {
  const baseComponent = localLoraComponentDir(baseDir, sub);
  const outComponent = localLoraComponentDir(outDir, sub);

  // 组件照旧 clonefile（不含 transformer）
  mkdirSync(outComponent, { recursive: true });
  for (const item of readdirSync(baseComponent)) {
    if (item === 'transformer') continue;
    const dstItem = join(outComponent, item);
    if (!existsSync(dstItem)) {
      await this.runStage(packId, 'copy', `复制 ${sub}/${item}`, ['/bin/cp', ['-Rc', join(baseComponent, item), dstItem]]);
    }
  }

  // 新增 stage：link（软链 + 清单），不再有 merge 阶段
  this.progress(packId, 'link', undefined, `链接底模 transformer + 写 ${sub}/lora.txt`);
  linkTransformerAndManifest({
    outComponent,
    baseComponent,
    loraPaths: src.loras.filter((l) => l.target === sub).map((l) => join(l.dir ?? src.loraDir, l.fileName)),
  });
}
```

要点：

- **幂等**：`symlinkSync` 前判 `existsSync(link)`；清单直接覆盖写；重跑一次就是干净重来（不需要再 `rm -rf transformer`）
- **不再需要 merge 脚本**：`status()` 里的 `scriptReady` / `scriptPath` 对清单包可以保留为「可选」，但不要再阻塞构建
- **构建耗时**：从 ~10 分钟（融合 2×62 GiB）降到秒级
- **旧包兼容**：如果 `outDir` 里已经存在真实（非软链）`transformer` 目录，先 `rm -rf` 再建软链，避免「清单叠在已烘权重上」

### 3.3 必改②：清单包不要注入 `--ssd-streaming`

`render-queue.ts:232-236` 会在设置开关打开时给每个视频任务注入 `params.ssdStreaming`，`h3c-command.ts:419` 再翻译成 `--ssd-streaming`。清单包与之互斥，会直接失败。

推荐改法（`h3c-command.ts`，`-d` 已知）：

```ts
// 视频清单包走常驻权重：--ssd-streaming 与运行时融合互斥
// 图片清单包勿照抄——默认可 SSD 流式（H3_LORA_CACHE），不要因清单强制 --image-resident
const manifestPack = ['FL2VA', 'Ref2VA'].some((t) =>
  existsSync(join(opts.modelDir, t, 'lora.txt')) || existsSync(join(opts.modelDir, t, 'loras.txt')));
if (opts.ssdStreaming === true && !manifestPack) args.push('--ssd-streaming');
```

同时在日志里补一句「清单包忽略 SSD 流式读权重」，让开关状态可解释。若你们更想「保留开关、自动降级」，也可以改为在 `render-queue.ts` 注入前判断包类型 —— 但**不要**把 `--ssd-streaming` 和清单同时放进命令行，那是硬错误。

### 3.4 必改③：类型与进度

`packages/shared/src/style-model.ts`：

```ts
// ① 构建阶段：merge-* 换成 link（保留旧值以便老任务/日志兼容）
export interface StyleModelProgress {
  stage: 'download' | 'copy' | 'link' | 'merge-FL2VA' | 'merge-Ref2VA' | 'merge-Image' | 'done' | 'error' | 'cancelled';
  // ...
}

// ② 状态：区分「清单包 / 烘培包」，并给出清单路径
export interface StyleModelStatus {
  /** 'manifest' = 软链+清单（推荐，秒级构建）；'baked' = 旧离线融合（124 GiB） */
  mode: 'manifest' | 'baked';
  /** 清单模式下的文件（供设置页显示内容） */
  manifestPaths?: string[];
  /** 清单模式就绪：transformer 存在 + 清单存在 */
  mergedReady: boolean;
  // ...
}
```

`status()` 判定：

```ts
const manifestReady = (sub: 'FL2VA' | 'Ref2VA' | 'Image') => {
  const dir = sub === 'Image' ? outDir : join(outDir, sub);
  return existsSync(join(dir, 'transformer')) &&
    (existsSync(join(dir, 'lora.txt')) || existsSync(join(dir, 'loras.txt')));
};
```

### 3.5 建议①：注释与元数据

| 位置 | 现状 | 建议 |
|---|---|---|
| `apps/desktop/src/main/lora.ts:1-20` | 「h3.c CLI 不接受 `--lora` 参数（源码 0 hit）」 | 已过时，改为「h3.c ≥ 2026-12 支持 `--lora`/清单；清单模式是缺省推荐，烘培仅作兜底」 |
| `packages/shared/src/style-model.ts:1-15` | 「h3.c 不接受 `--lora`；只能离线融合」 | 同上 |
| `packages/shared/src/domain.ts:855` `AccelPack` | 只有 `path` / `kind` / `steps` | 加 `loraManifest?: string`（`'FL2VA/lora.txt'` 之类）与 `layout?: 'manifest' \| 'baked'`，设置页可显示「1.7 MB / 秒级构建」 |
| `apps/desktop/src/main/lora.ts` PRESEED 注释 | 写「双融合目录」 | 改成「清单包：底模软链 + FL2VA/Ref2VA 各一份清单」 |

### 3.6 建议②：把适配器信息显示出来

h3 的 `h3: LoRA <path> strength <s> (<n> targets)` 行可以直接接到 `h3c-progress.ts`：

```ts
const loraRe = /^h3: LoRA (.+) strength ([\d.]+) \((\d+) targets\)$/;
```

用途：任务详情里显示「本镜头：MysticXXX v4 ×1.0 + turbo v4 ×1.0」，出片风格不符时能第一时间判断是包选错还是清单没读到（没有 LoRA 行 = 没融合）。

### 3.7 建议③：自检加一条能力检查

`selfcheck.ts:131` 附近已有 `--info` 探测，追加：

```ts
const help = await runCapture(bin, ['--help'], 10_000);
const runtimeLora = /--lora PATH\[:STRENGTH\]/.test(help.out);
label: `运行时 LoRA：${runtimeLora ? '支持（清单包秒级构建）' : '不支持，请重编 h3.c'}`
```

---

## 4. 迁移（把已有烘培包换成清单包）

> 本机已对 `MiniMax-H3-mystic-turbo` 执行过等价步骤，删掉两份融合权重后 `df` +123.2 GiB。

```bash
H3ROOT=~/ai/h3
PACK=$H3ROOT/MiniMax-H3-mystic-turbo
BASE=$H3ROOT/MiniMax-H3

# 0) 先确认二进制支持（否则后面全是白干）
$H3ROOT/h3.c/h3 --help | grep -q -- '--lora PATH' || { echo "h3.c 需要重编"; exit 1; }

# 1) 写两个分区的清单（按你们实际的 LoRA 落盘路径）
cat > $PACK/FL2VA/lora.txt <<'EOF'
# 风格 + 加速（FL2VA）
../../mysticxxx-lora/MysticXXX_MMH3-V4.safetensors:1.0
../../turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors:1.0
EOF
cat > $PACK/Ref2VA/lora.txt <<'EOF'
# 风格 + 加速（Ref2VA）
../../mysticxxx-lora/MysticXXX_MMH3-V4-ref2va.safetensors:1.0
../../turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors:1.0
EOF

# 2) transformer 换成软链（先改名，验证过再删）
mv $PACK/FL2VA/transformer        $PACK/FL2VA/transformer.merged
mv $PACK/Ref2VA/transformer       $PACK/Ref2VA/transformer.merged
ln -s ../../MiniMax-H3/FL2VA/transformer  $PACK/FL2VA/transformer
ln -s ../../MiniMax-H3/Ref2VA/transformer $PACK/Ref2VA/transformer

# 3) 验证：清单被读到 + 出片与旧包一致
$H3ROOT/h3.c/h3 -d $PACK -p "a red apple" --steps 4 --frames 22 --width 864 --height 480 \
  --layers 45 --reuse 2 -o /tmp/new.mp4 2>&1 | grep 'h3: LoRA'      # 期望 2 行

# 4) 确认无误后删除融合副本（每份 62 GiB）
rm -rf $PACK/FL2VA/transformer.merged $PACK/Ref2VA/transformer.merged
df -h /System/Volumes/Data
```

回滚：把两个 `transformer` 软链删掉、`transformer.merged` 改回原名即可（前提是第 4 步还没执行）。

---

## 5. 验收清单

```bash
BIN=~/ai/h3/h3.c/h3
PACK=~/ai/h3/MiniMax-H3-mystic-turbo
BASE=~/ai/h3/MiniMax-H3

# 1) 能力：--help 有 --lora
$BIN --help | grep -q -- '--lora PATH' && echo ok

# 2) 两套目录 --info 都列出 5 个组件（软链能被解析）
$BIN -d $BASE --info | grep -c tensors      # 5
$BIN -d $PACK --info | grep -c tensors      # 5

# 3) 底模不融合
$BIN -d $BASE -p "a red apple" --steps 2 --frames 22 --width 864 --height 480 --layers 45 --reuse 2 -o /tmp/a.mp4 2>&1 | grep -c 'h3: LoRA'   # 0

# 4) 清单融合：FL2VA 2 条、Ref2VA 2 条
$BIN -d $PACK -p "a red apple" --steps 4 --frames 22 --width 864 --height 480 --layers 45 --reuse 2 -o /tmp/b.mp4 2>&1 | grep 'h3: LoRA'
$BIN -d $PACK -p "a red apple" --ref-image /tmp/ref.png --steps 4 --frames 22 --width 864 --height 480 --layers 45 --reuse 2 -o /tmp/c.mp4 2>&1 | grep 'h3: LoRA'

# 5) 与旧融合包逐字节一致（迁移验证；没有基准片可跳过）
ffmpeg -hide_banner -i /tmp/old_baked.mp4 -i /tmp/b.mp4 -lavfi "[0:v][1:v]psnr" -f null - 2>&1 | grep -o 'average:[^ ]*'

# 6) --ssd-streaming 必须报错而不是静默降级
$BIN -d $PACK -p x --steps 2 --frames 22 --width 864 --height 480 --layers 45 --reuse 2 --ssd-streaming -o /tmp/d.mp4 2>&1 | grep -c 'ssd-streaming'

# 7) CLI / 环境变量覆盖
$BIN -d $BASE -p "a red apple" --steps 2 --frames 22 --width 864 --height 480 --layers 45 --reuse 2 \
  --lora ~/ai/h3/turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors:0.5 -o /tmp/e.mp4 2>&1 | grep 'strength 0.5'

# 8) 重复条目必须被拦
$BIN -d $BASE -p x --steps 2 --frames 22 --width 864 --height 480 --layers 45 --reuse 2 \
  --lora ~/ai/h3/turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors \
  --lora ~/ai/h3/turbo-lora/minimax_h3_turbo_v4_step600_ema.safetensors -o /tmp/f.mp4 2>&1 | grep -c 'listed twice'
```

---

## 6. 附录

### A. 本机实测

| 场景 | 命令要点 | 结果 |
|---|---|---|
| 逐张量一致性 | `H3_LORA_DUMP` 导出 vs 旧融合权重 | 100% 元素 bit-identical（qkv/out/fc1/fc2/adaln，max ULP = 0） |
| 端到端一致性 | 4 步 / 22 帧 / 864×480 / seed 42 | 新旧 MP4 **PSNR = ∞**（FL2VA 与 Ref2VA 均如此） |
| 真实默认档 | 20 步 / 124 帧 / 864×480 / layers 50 / reuse 1 | 797 s，峰值 21.6 GiB，H.264 + AAC 32 kHz 立体声正常 |
| 加载开销 | 同上 | DiT 加载 33.5 s（含融合），相对整片 +1.6% |
| 小片加载开销 | 4 步 / 22 帧 | +7~15 s（占比明显，换空间划算） |

### B. 错误信息速查

| 输出 | 含义 | 处理 |
|---|---|---|
| `h3: LoRA <path> strength <s> (<n> targets)` | 正常融合 | — |
| `h3: warning: no supported targets in LoRA <path>` | 该 LoRA 与这个组件没有交集（如把 FL2VA 版挂到 Ref2VA） | 换对应变体的清单 |
| `h3: cannot read LoRA <path>: ...` | 路径不存在 / 不是 safetensors | 检查落盘路径与下载完整性 |
| `... is listed twice; applying it again would double its delta` | 清单里重复登记同一文件 | 去重 |
| `--ssd-streaming cannot honor the LoRA manifest (...)` | 与流式读权重同时使用 | 去掉 `--ssd-streaming` |
| `LoRA tensors for <name> do not match the weight shape` | LoRA 与模型不匹配（不是这套模型的 LoRA） | 换文件 |

### C. FAQ

**Q：为什么不用 `--lora` 统一传，而要用清单？**
A：视频有 FL2VA / Ref2VA 两个分区，风格 LoRA 通常也是两个文件。`--lora` / `H3_LORA` 是进程级全局，会让两个分区挂同一个文件；清单按分区生效。`--lora` 适合临时试验和图片包。

**Q：`--ssd-streaming` 为什么不能同时用？**
A：流式路径按层从 SSD 拷权重，融合需要在权重进显存前改写它，且读盘线程里动 GPU 命令缓冲不安全。修复成本远高于收益，所以直接拒绝并给出提示。

**Q：新包出片「没有风格」怎么排查？**
A：① 日志里有没有 `h3: LoRA` 行；② 有行但 `targets` 数明显偏小 → 挂错分区；③ 没有行 → 清单没被读到（路径/文件名）或二进制太旧；④ 有行、目标数也对，但画面像底模 → 检查是不是清单叠在了已烘权重上（目录里有 `.lora_manifest.json` 就是烘培包）。

**Q：能不能给清单包也开 SSD 流式，只是慢一点？**
A：目前不行。若确实需要（内存吃紧），两条路：① 该包改回烘培模式（124 GiB）；② 在 h3.c 里加「流式 + 逐层融合」，需要按层预融合并在 IO 线程外提交，属于后续优化项。

**Q：迁移后包目录很小，设置页显示的大小/占用会失真吗？**
A：会。`du` 会把软链/硬链按内容重复计算或按共享计算，取决于口径。建议 UI 显示「清单包（共享底模）」而不是具体字节数。
