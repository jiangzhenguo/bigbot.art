# DSH BigBotArt Bridge

让 DeepSeek Harness（DSH）的 Agent 用自然语言调用本机 BigBotArt 的视频 / 图片 / 图片编辑 / 语音生成能力。

插件是**持久插件包**（Bundle）：Host 半边（`index.js`）注册 Agent 工具并调用 BigBotArt 的远程访问 RPC；Client 半边（`client.js`）在 DSH 设置里提供连接与默认参数面板。

- 包名：`@jiangzhenguo/dsh-bigbotart`
- Loader 条目 id：`bigbotart`（设置页命名空间同名）
- 验证版本：DSH `0.2.2-rc.2`、Node.js 20+

## 前提：BigBotArt 侧

1. BigBotArt 已启动，且在设置页打开了 **远程访问**（默认端口 `47321`，默认只监听回环地址）。
2. **同机使用不必粘贴口令**：远程访问监听时会生成 `~/.bigbotart/remote-local-token.json`（`0600`），插件留空口令时自动读取它换取会话。该令牌**只接受本机回环连接**，口令轮换时一起轮换。
3. DSH 与 BigBotArt 不在同一台机器时，仍要在插件设置里填入 **远程访问口令**（BigBotArt 设置页生成）。
4. 图片编辑与视频配音需要 **BigBotArt 资产 id**：先把素材登记进 BigBotArt 的资产中心（`bridgeUpload` 的 `assetId`），再把 id 交给插件。聊天里的图片附件不是资产 id，不能直接用于编辑 / 配音。

## 安装

```bash
dsh plugin --profile web add /绝对路径/dsh-bigbotart
```

用的是别的 CLI Profile 时，把 `web` 换成对应 Profile 名称。DSH Desktop 用户在应用内的插件管理器里安装本地 Bundle，选择本目录。

安装后在 **设置 → BigBotArt 桥接** 里填写地址与口令。

> 口令字段标了 `volatile`：它只写本机 profile 的配置（`~/.dsh` 下，权限 0600），不进仓库、不随插件分发。也可以用环境变量 `BIGBOTART_REMOTE_TOKEN` 提供口令（适合进程方式启动 DSH 的场景）。

## 配置项

全部字段都是 `volatile`：在设置页改完立即生效，插件不重启。

| 字段 | 含义 | 默认 |
| --- | --- | --- |
| `baseUrl` | BigBotArt 远程访问地址 | `http://127.0.0.1:47321` |
| `accessToken` | 远程访问口令（volatile）；留空时用本机令牌 | 空 |
| `localTokenPath` | 本机令牌文件；留空自动用 `<BIGBOTART_HOME 或 ~/.bigbotart>/remote-local-token.json` | 空 |
| `defaults.video` | `tier` / `aspect` / `seconds` / `accelEnabled` / `secondPass` | `default` / `16:9` / `5` / `false` / `false` |
| `defaults.imageGenerate` | `model`（跟随 App 或下拉选择）/ `customModel`（手填 id）/ 分辨率 / `steps` / `guidance` / `seed` | 跟随 App；1024×1024；步数等留空 = 跟随模型 |
| `defaults.imageEdit` | `mode` / `model` / `customModel` / 分辨率 | `instruction`；跟随 App；跟随参考图 |
| `defaults.audio` | `voiceMode` / `voiceProfile` / `speed` / `language` | `design` / App 默认音色 / `1` / `auto` |
| `allowRealIntent` | 真实跑**意愿位**，只作为标志传给 BigBotArt | `false` |
| `maxConcurrency` | 插件在途任务数上限（0 = 不限） | `2` |
| `dailyLimit` | 插件每日提交次数上限（0 = 不限） | `20` |
| `attachImages` | 任务成功后把图片直接回显到聊天 | `true` |
| `mediaRoots` | 额外允许回显的产物根目录；任务记录自己的 `resultPath` 目录会自动允许 | `~/.bigbotart/outputs` |

`defaults.*` 的单次入参仍然优先；模型下拉的「跟随 App」= 不覆盖 BigBotArt 设置页的「工具模型」。分辨率按模型给上限：H3 可选到 4K，其余模型到 2K；`steps` / `guidance` / `seed` 留空表示跟随模型（H3 固定 6 步，不传采样参数）。

### 设置页里的模型 / 分辨率 / 语音

- **模型**：下拉列出 BigBotArt 支持的图片模型（含能力备注：文生图、指令编辑、inpaint…），第一项是「跟随 App」；需要 App 列表之外的模型时，在「自定义模型 id」里手填，它会覆盖下拉选择。
- **分辨率**：`512 / 1K / 1.5K / 2K / 4K` 预设，按当前模型上限过滤（H3 到 4K，其余到 2K）；「跟随 App / 跟随参考图」表示不写宽高。预设会同时写入 `width` 与 `height`。
- **语音**：音色模式（设计 / 克隆）、6 个内置音色档、语速与 11 种语言；音色档在 clone 模式下不生效。
- 这些目录与 `packages/shared` 的能力矩阵/音色表同步，`test/catalog.test.mjs` 会直接比对 shared dist，漂移即失败。

### 参数优先级

```
单次工具入参  >  config.defaults（设置页面板默认）  >  BigBotArt 内部默认
```

第三级靠「不写这个键」实现：插件只透传白名单里的键（`lib/core.js` 的 `PARAM_ALLOWLIST`），其余键（例如 `engine`、`providerJobId`）一律丢弃。

### 安全闸

`maxConcurrency` 与 `dailyLimit` 是**插件本地计数**（Host 进程内存，重启清零），超额时直接拒绝提交并给出中文原因：

- 并发：`并发任务已达上限（2 个）。请等已有任务结束，或在 DSH 设置里调高「最大并发」。`
- 每日：`今日提交次数已达上限（20 次）。请明天再试，或在 DSH 设置里调高「每日上限」。`

在途任务在观察到终态（`bba_job_status` / `bba_job_wait`）或超过 2 小时后释放名额。

## 图片直接回显在聊天里

图片任务成功后，插件把产物**写进 DSH 的附件存储**，并以 `image` 内容块返回；聊天里的 `bba_job_status` / `bba_job_wait` 卡片会直接显示图片，点图可在新标签页打开原图。

```
DSH: bba_image_generate { prompt: "赛博小猫 1024" }   → { jobId: "bridge-…", status: "queued" }
DSH: bba_job_wait { jobId: "bridge-…" }              → 卡片显示图片 + 产物路径
```

- 图片是**持久附件**，刷新页面、重开会话后历史记录里仍然显示，不依赖浏览器缓存或本地文件协议。
- 只回显 PNG/JPEG/WebP/GIF。视频（`.mp4`）与音频（`.wav`）暂不内嵌，只返回 `resultPath`；可在 BigBotArt「DSH 资源」里预览。
- 读取范围受 `mediaRoots` 白名单约束（默认 `~/.bigbotart/outputs`）；任务记录里的 `resultPath` 目录会自动加入允许范围，所以在 BigBotArt `.env` 里改过 outputs 也能回显。
- 回显失败不会让任务失败：结果里会多一个 `imageError` 说明原因（例如产物不在白名单、DSH 未挂载附件服务、附件写入失败），`resultPath` 仍然可用。
- 想关掉：设置里把「图片回显」关掉（`attachImages: false`）。

## 工具清单

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `bba_probe` | 探测连接：地址、渲染模式、默认档、工具模型绑定、远程访问状态 | — |
| `bba_video_generate` | 生成一镜视频 | `prompt`、`tier`、`aspect`、`seconds`、`accelEnabled`、`secondPass` |
| `bba_image_generate` | 文生图 | `prompt`、`model`、`width`、`height`、`steps`、`guidance`、`seed` |
| `bba_image_edit` | 图片编辑（指令 / 图生图 / 局部重绘 / 扩图） | `prompt`、`images[]`、`mask`、`mode`、`model`、`width`、`height`、`outputResolution` |
| `bba_audio_tts` | 文生语音 | `text`、`voiceMode`、`voiceProfile`、`speed`、`language`、`outputName` |
| `bba_audio_dub` | 视频配音 | `text`、`videos[]`、音色参数 |
| `bba_job_status` | 查任务状态、进度、产物路径 | `jobId` |
| `bba_job_cancel` | 取消在途任务 | `jobId` |
| `bba_job_wait` | 等短任务出结果（默认硬超时 180 秒） | `jobId`、`timeoutMs` |

另外注册了一个人类命令 **`/bba-probe`**（在对话里输入即可），输出连接状态、渲染模式与工具模型绑定。

### 提交语义

提交类工具**立即返回**，不阻塞等待出片：

```json
{ "jobId": "bridge-…", "status": "queued", "kind": "image.generate", "externalRef": "dsh-session:<会话 id>" }
```

- `externalRef` 用当前会话 id 拼成 `dsh-session:<id>`，方便在 BigBotArt 里按会话筛选任务。
- 视频可能要几分钟到几十分钟：请用 `bba_job_status` 轮询，不要用 `bba_job_wait` 等它。
- `bba_job_wait` 只适合图片 / 语音这类短任务；遇到视频任务会直接拒绝并提示改用 `bba_job_status`。
- `bba_job_wait` 超时返回**当前进度**（`timedOut: true`），不会把「还在跑」说成「已完成」。
- 图片任务建议提交后立即 `bba_job_wait`：出图时图片会直接显示在聊天中（见上一节）。

### 错误处理

BigBotArt 的原文一定出现在错误文案里，后面再补一句可执行的中文提示，例如：

```
口令不正确
请在 BigBotArt 设置页「远程访问」里生成并复制口令，粘贴到 DSH 设置的「访问口令」后重试。
```

连接失败、Tailscale 身份不匹配、版本不支持等场景各有对应提示。原文不被吞掉，也不只给空泛建议。

## 限制与边界

- **视频不阻塞**：所有提交类工具立刻返回 jobId。插件不做「等出片」这件事。
- **dry-run 不由插件控制**：插件只传 `allowRealIntent` 意愿位，**绝不**修改 BigBotArt 的渲染模式。真实跑还是 dry-run 由 BigBotArt 设置页决定（见 BigBotArt 的「真实推理」开关与 `BIGBOTART_DRYRUN` 环境变量）。
- **资产 id 不是聊天附件**：图片编辑 / 视频配音要的是 BigBotArt 资产 id，先在 BigBotArt 资产中心登记素材。
- **图片编辑宽高成对**：`width` 与 `height` 要么都给、要么都不给；只给一个会被插件拦下并说明原因。
- **并发 / 每日上限是插件本地的**：不是 BigBotArt 的队列限制，重启 DSH 即清零。
- **口令存在浏览器与 Host 内存里**：设置页表单能看到它（同机器同用户，不是安全边界）。

## 因 DSH API 限制而采用的降级路径

DSH `0.2.2-rc.2` 的**持久插件包没有 `host.call`**（那只存在于进程内的 dynamic Cordis 包，见 `dsh-cordis-client-runner`）。因此：

| 想要的能力 | 实际实现 | 降级说明 |
| --- | --- | --- |
| 设置页「探测」按钮 | 按钮复制 `/bba-probe` 并提示用户在对话里执行 | 设置页无法直接调用 Host。真正的探测在 Host 侧（`bba_probe` 工具 + `/bba-probe` 命令），结果出现在对话里 |
| 图片回显 | Host 读产物 → `ctx.attachments.saveImage` → 工具结果返回 `image` 块；Client 用 `loadImage` 显示 | 走 DSH 原生附件与授权 loader，不拼本地路径、不走 iframe |
| 设置页展示 BigBotArt 的 `toolModels` | 不在设置页渲染，改为由 `/bba-probe` / `bba_probe` 在对话里回显 | Host 的 `getSettings` 结果没有客户端可读通道；`ctx.remote` 只暴露白名单里的命名空间（commands / settings / web / credentials …），没有「调用任意 Host 代码」的口子 |
| 设置页写配置 | `ctx.configForms.get('bigbotart')` + `form.set()` / `form.mutate()` | 这是 DSH 唯一支持的客户端 → Host 配置写入路径。顶层字段用 `set`，嵌套字段（`defaults.*`）用 `mutate`（`set` 只接受单段路径） |
| Host 侧的人类命令 | `ctx.commands.register()`（可选依赖） | `commands` 服务不可用时静默跳过，工具仍然可用 |

设置页展示的配置内容全部是**只读展示 + 表单编辑**，不读别的插件的 DOM。

## 本机免粘贴是怎么做的

- BigBotArt 远程访问**成功监听**时写入 `remote-local-token.json`（32 字节随机令牌，`0600`）；已存在则沿用。
- 插件没填口令时读取该文件，`POST /session { localToken }` 换会话 cookie。之后仍走同样的 `/rpc`，没有第二套业务通道。
- BigBotArt 只接受「**回环且非隧道**」的连接：隧道转发虽然也来自 `127.0.0.1`，但代表公网客户端，带进程内密钥也不认。
- 浏览器网页读不到本机文件；尾网设备既不是回环也拿不到令牌。因此这不会削弱对外防护。
- 轮换口令会**同时轮换本机令牌**并清空会话；插件下一次调用会重新读文件，无需重启。
- 显式口令优先：填了口令就不读文件。DSH 在另一台机器时本机令牌不可用，必须用口令。
- 想手动指定别的路径（比如自定义 `BIGBOTART_HOME`），填设置里的「本机令牌文件」。

## 开发与验证

```bash
pnpm install --ignore-scripts   # 只装 @deepseek-ai/schemastery
pnpm run check                  # node --check index.js && node --check client.js
pnpm run test                   # node --test test/*.test.mjs
```

单测覆盖：

- 参数合并优先级（单次入参 > 面板默认 > 不传）与白名单过滤；
- 安全闸计数：并发上限、每日上限（按本地自然日）、提交失败回滚；
- `outputName` 路径清洗；
- 错误文案不吞错：BigBotArt 原文 + 中文提示同时出现；
- Host 工具注册与清理、提交立即返回、视频任务拒绝等待、超时返回当前进度；
- 图片回显：成功写入附件并渲染 image 块、白名单外只写 `imageError`、无附件服务不阻断、视频不误判为图片；
- 回显媒体：路径白名单（目录边界）、PNG/JPEG/WebP/GIF 魔数、空文件/超大/不存在的原因文案；
- 凭据：口令优先、本机令牌回退、两者都缺的可执行错误、会话按凭据缓存、失败保留原文；
- Client 静态约束：不使用 JSX、不引用不存在的 `host.call`、只用 `--dsw-alias-*` 主题 token、图片只走授权 loader。

## 目录结构

```text
dsh-bigbotart/
├── client.js          # 设置面板（连接 / 默认参数 / 安全闸）
├── cordis.patch.yml   # Bundle 条目与默认配置
├── icon.svg           # 插件图标
├── index.js           # Host：Config + 9 个工具 + /bba-probe 命令
├── lib/
│   ├── core.js        # 纯逻辑：参数合并、安全闸、输出名清洗、错误文案
│   ├── media.js       # 回显白名单、图片魔数、受控读取
│   └── rpc.js         # BigBotArt 远程访问客户端（/session → /rpc）
├── locale/
│   ├── en.json        # 插件管理器文案（meta.title / meta.description）
│   └── zh.json
├── package.json
├── pnpm-lock.yaml
├── README.md
└── test/
    ├── client.test.mjs
    ├── core.test.mjs
    ├── host.test.mjs
    ├── media.test.mjs
    └── rpc.test.mjs
```
