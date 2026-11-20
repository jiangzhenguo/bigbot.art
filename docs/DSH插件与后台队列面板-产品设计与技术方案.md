# DSH ↔ BigBotArt 媒体生成插件 · 产品设计与技术方案

> 状态:**已实施 / 待验收**(M0–M2 代码已落地；真实推理由用户在本机显式开启)
> 读者:实现 DSH 插件与 BigBotArt 首页队列面板的人。
> 关联:
> - BigBotArt 远程访问契约 [`网页远程访问-改造方案.md`](./网页远程访问-改造方案.md)(`POST /rpc` + `/events`)
> - 能力矩阵 [`工具模型选择-产品设计与技术方案.md`](./工具模型选择-产品设计与技术方案.md)
> - 语音能力 `docs/CosyVoice3语音合成与视频配音-产品设计与技术方案.md`
> - DSH 插件参考形态:`~/ai/dsh-safebox`(settings 面板 + tools)、`~/ai/dsh-compose-viewer`(host tools + client 面板)
>
> **修订记录**
> - 2026-11-13 初稿
> - 2026-11-13 去掉误掺的钉钉叙事;范围仅 DSH(DeepSeek Harness)↔ BigBotArt
> - 2026-11-13 首页面板定为 **DSH 专属资源管理**(不混画布/本机 Agent 任务);原「系统项目」拍板题收口为此
> - 2026-11-13 拍板:首版含视频;DSH 口令插件自管;首页入口文案「DSH 资源」
> - 2026-11-13 实现:BridgeJob 持久索引、五类桥接能力、DSH 插件工具/设置页、BigBotArt「DSH 资源」页面

---

## 0. 一句话与范围

让本机 **DSH(DeepSeek Harness) Agent** 用自然语言直接调起 BigBotArt 的视频、图片生成、图片编辑、音频生成(**首版四类能力全开**);在 DSH 里有一面板可改这些能力的**默认参数**;在 BigBotArt 首页左侧新增 **「DSH 资源」面板**,专门管理 DSH 产生的在途任务、参数与过往产物。

| 在范围内 | 不在范围内(v1) |
|---|---|
| DSH 插件:模型工具 + 设置面板 | 在 DSH 里重做完整画布 / 连线编辑器 |
| BigBotArt:对外「直调生成」桥接 API + **DSH 专属**资源面板 | 把画布 / 本机 Agent 的全部渲染队列搬进这个面板 |
| DSH 任务的在途 / 历史 / 参数 / 产物可管 | 改 h3 / mlxgen 引擎本身;把生成迁到云端 |
| 复用远程访问令牌 / 本机 loopback | Funnel / 公网暴露 |

---

## 1. 要解决的问题

今天有三道断裂:

1. **DSH 够不着生成引擎**。h3.c / mlxgen / CosyVoice3 只活在 BigBotArt 主进程里;DSH 对话只能「口头描述要出片」,不能真正提交。
2. **参数散落、无法给 Agent 定默认值**。画布检查器、设置页「工具模型」、节点 `data` 各管一截;DSH 侧没有「这一轮默认用哪档视频 / 哪套图 / 哪种音色」的面板。
3. **DSH 产物没有管家**。即使用桥接 API 跑通了,用户在 BigBotArt 里也没有一处只看「DSH 交过来的东西」——和画布节点、本机 Agent 任务搅在一起会难找、难清。

目标体验:

```
DSH 对话
  → Agent 调 bba_image_generate / bba_video_generate / …
  → BigBotArt 本机入队(真实或 dry-run 由既有开关决定)
  → 进度回传 DSH;产物路径 / 预览 URL 回传
  → BigBotArt 首页「DSH 资源」面板:只列 DSH 任务,点开看参数与产物
```

---

## 2. 产品形态(三块)

### 2.1 DSH 插件:`@jiangzhenguo/dsh-bigbotart`(暂定名)

插件分两侧,对齐既有 DSH 惯例:

| 半边 | 职责 |
|---|---|
| **Host**(`index.js` / `host`) | 向 Agent 注册工具;`BigBotArtClient` 调本机 RPC;持久化连接配置;轮询/订阅任务状态 |
| **Client**(`client.js`) | 设置页「BigBotArt」面板:连接状态、默认模型参数、快捷探测 |

安装方式(与 safebox 同口径):

```bash
dsh plugin --profile web add <本地包或 npm 包名>
# cordis.patch.yml 登记 id: bigbotart
```

### 2.2 DSH 设置面板(默认参数)

设置 → **BigBotArt** 分区(或独立 settings.section),分三块:

1. **连接**
   - Base URL(默认 `http://127.0.0.1:<remoteAccess.port>`)
   - 访问口令 / Cookie 登录态:**插件自管**(写入 DSH profile 本地 config;不进 git、不强制 safebox;可选日后接 safebox 引用)
   - **本机免粘贴(2026-11-13 追加)**:BigBotArt 监听时生成 `remote-local-token.json`(`0600`),插件留空口令时自动读取;该令牌只接受回环且非隧道的连接,口令轮换时一并轮换。DSH 在另一台机器时仍用口令。
   - 「探测」按钮 → 调 `probeRuntimes` / 自检摘要
   - 状态徽标:在线 / 未开远程访问 / 口令错 / 引擎未就绪

2. **默认参数**(Agent 工具入参省略时回落这里;面板改完立即写入插件 config)

   | 分组 | 字段(v1 必配) | 说明 |
   |---|---|---|
   | 视频 `video` | `tier` `aspect` `seconds` `accelEnabled` `secondPass` | 对齐 `ShotParams` 常用子集;宽高由 aspect + 档位表推导,不让用户手填非 32 倍数 |
   | 文生图 `image.generate` | `model` `width` `height` `steps` `guidance` `seed` | 默认模型走 BigBotArt `toolModels` 若未在面板覆盖;模型决定 Provider(`MiniMax-H3-Image` 走 h3image,缺省 2048²,不支持 steps/guidance) |
   | 图片编辑 `image.edit` | `mode` `model` `outputResolution` / `width`×`height` | mode 默认 `instruction` |
   | 音频 `audio` | `voiceMode` `voiceProfile` `speed` `language` | clone / design;缺音色时 BigBotArt 仍可回落官方 sample voice |

3. **安全闸**
   - 「允许真实推理」开关(仅控制 DSH 侧是否把请求标成 real 意愿;**不能**绕过 BigBotArt 的 `BIGBOTART_DRYRUN` + `renderMode`,红线 R2)
   - 单次最大并发 / 每日任务上限(防对话刷爆队列)

### 2.3 BigBotArt 首页左侧「DSH 资源」面板(已拍板)

**这是 BigBotArt 侧管理 DSH 产出的唯一入口**,不是全局渲染队列看板。

在首页 `aside.side` 的「资源」分组下新增:

```
资源
  资产中心
  DSH 资源    ← 新(只服务 DSH 桥接任务)
  Skills 库
```

点击进入全页 `DshResourcesPage`(不是弹层),与资产中心同级导航。

#### 面板管什么 / 不管什么

| 管 | 不管 |
|---|---|
| `source === 'dsh'` 的 BridgeJob(在途 + 历史 + 失败) | 画布上用户点「运行」的任务 |
| 每条任务的参数快照、进度、产物预览与路径 | 本机画布 Agent `engine.submit` 的任务 |
| 取消 / 重试 / 删除记录(可选是否删文件) / 导出到资产中心 | 普通项目画布节点与 Take 浏览器 |

画布 live-card、检查器 Take 历史**各自保留**,服务画布工作流;与本面板数据隔离,避免「DSH 资源」被画布噪声淹没。

#### 面板信息架构

```
┌─ DSH 资源 ─────────────────────────────────────┐
│ [在途] [已生成] [失败]        筛选: 视频|图片|音频 │
│                                                │
│ ┌ 列表 ──────────┐  ┌ 详情 ──────────────────┐ │
│ │ ● 运行中 68%   │  │ 标题 / 类型徽标 / 状态   │ │
│ │ ○ 排队 #2      │  │ 进度条 / stage 文案      │ │
│ │ ✓ 赛博小猫.png │  │ 提交参数(只读)           │ │
│ │ ✕ 失败 …       │  │ 产物预览(图/视频/音频)   │ │
│ └────────────────┘  │ externalRef / 提交时间   │ │
│                      │ [取消] [重试] [进资产库] │ │
│                      │ [复制路径] [在访达中显示] │ │
│                      └────────────────────────┘ │
└────────────────────────────────────────────────┘
```

| 区块 | 内容 |
|---|---|
| **在途** | 仅 DSH 提交且仍为 queued/running 的 Job(含走 RenderQueue 的图/视频与走 TTS 路径的音频) |
| **已生成** | DSH 成功产物(按 `finishedAt` 倒序;默认最近 100 条,可「加载更多」) |
| **失败** | DSH 的 failed/cancelled;展示 `error` 原文,禁止吞错 |
| **点开一条** | 提交时冻结的 `params`、产物预览/路径、`externalRef`(DSH session 痕迹)、耗时 |
| **操作** | 取消在途;重试(同参新 Job);复制路径;Reveal in Finder(桌面);**导入资产中心**(方便再拖进画布);可选删除记录 |

#### 存储口径(实现细节,用户感知是「面板」不是「又一个项目」)

- 真源 = `BridgeJob` 索引(建议 `~/.bigbotart/dsh-jobs.json` 或等价),**不**要求在项目管理列表里多出一个「DSH 桥接」项目。
- 引擎执行仍可复用 RenderQueue / TTS;Job 上打 `source:'dsh'`,面板只读这一源。
- 产物文件仍落 `outputs/` 白名单目录;面板负责索引与管理,不另造第二套媒体协议。

---

## 3. 关键决定(先看这段)

| # | 决定 | 理由 |
|---|---|---|
| D1 | **DSH 不直连 h3/mlxgen CLI**,只走 BigBotArt 暴露的桥接 API | 校验、dry-run、队列去重、参考组合守卫、Take 归档都已在主进程;绕过会再次造「假成功」 |
| D2 | **传输优先复用远程访问** `POST /rpc` + `WS /events`(loopback 亦可) | 契约已是 `BigBotArtApi` 方法名;不必再发明第二套 IPC |
| D3 | **新增「外部任务」通道**,不强迫 DSH 先建画布节点再 `engine.submit` | DSH 对话没有画布上下文;硬绑 nodeId 会逼 Agent 幻觉节点 |
| D4 | DSH 任务写入独立 **`BridgeJob` 索引**;首页「DSH 资源」面板**只展示**这些记录 | 用户要的是专属管理面,不是项目管理里多一个系统项目,也不是全局队列 |
| D5 | DSH 的 TTS / 图 / 视频在 **DSH 资源面板**内并集展示;底层 TTS 仍可不进 RenderQueue | UI 一层聚合即可;与画布队列解耦 |
| D6 | DSH 面板参数是 **DSH 侧默认值**;BigBotArt 设置页「工具模型」仍是引擎缺省真源。冲突时:**单次工具入参 > DSH 面板默认 > BigBotArt toolModels > 代码硬编码** | 与现有工具模型方案同序 |
| D7 | 红线 R2 不变:DSH 不能把 dry-run 偷偷关掉;真实推理仍要求 BigBotArt 本机两层开关已开 | 与远程访问方案一致 |

### 3.1 为什么要「外部任务」而不是「偷偷建节点」

若走「DSH → 建 shot/image-gen 节点 → engine.submit」:

- Agent 必须维护 projectId/canvasId/nodeId,一轮对话就容易幻觉 id(本项目已有「标题当 id / 编造 assetId」事故族)。
- 产物散落在各个画布项目里,「DSH 资源」面板无法干净地只列出 DSH 产出。

外部任务 API 语义是:**给我媒体,不要给我画布图论**。对 DSH 只暴露 JobId;BigBotArt 用「DSH 资源」面板当管家。

---

## 4. BigBotArt 侧:桥接 API

### 4.1 新增领域类型(草案)

```ts
/** 外部调用方(DSH / 未来 CLI / 远程脚本) */
type BridgeSource = 'dsh' | 'remote' | 'cli';

type BridgeKind =
  | 'video.shot'
  | 'image.generate'
  | 'image.edit'
  | 'audio.tts'
  | 'audio.dub';

interface BridgeJobRequest {
  kind: BridgeKind;
  source: BridgeSource;
  /** 调用方会话痕迹(DSH session id 等),仅日志与面板展示 */
  externalRef?: string;
  prompt?: string;
  /** 参考媒体:已在资产库的 assetId,或经上传接口得到的暂存 id */
  inputs?: {
    images?: string[];      // assetId[]
    videos?: string[];
    audios?: string[];
    mask?: string;
  };
  /** 覆盖默认参数;未给字段走 DSH 面板 / toolModels 链 */
  params?: Record<string, unknown>;
}

interface BridgeJob {
  id: string;                 // jobId(= takeId 或独立 bridgeId)
  kind: BridgeKind;
  source: BridgeSource;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  progress?: number;
  stage?: string;
  params: Record<string, unknown>;  // 冻结快照,面板点开即此
  resultPath?: string;
  error?: string;
  projectId?: string;
  canvasId?: string;
  nodeId?: string;
  takeId?: string;
  externalRef?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}
```

### 4.2 新增 / 扩展 IPC(进 `BigBotArtApi`,三处同步)

| 方法 | 作用 |
|---|---|
| `bridgeSubmit(req)` | 校验 → 建 Job/Take → 入队或调 TTS → 立即返回 `{ jobId }` |
| `bridgeStatus(jobId)` | 单条状态 |
| `bridgeList(filter?)` | 在途 + 历史分页(供首页面板与 DSH 轮询) |
| `bridgeCancel(jobId)` | 取消 |
| `bridgeRetry(jobId)` | 用冻结 params 再提一条 |
| `onBridgeChanged` | 事件推送(并入现有 EventHub,远程 WS 可订) |
| `bridgeUpload(bytes\|path)` | 远程/DSH 投参考图进资产库,返回 assetId(**桌面对话框路径不走远程**) |

`queueStatus` / `onQueueChanged` **继续只服务画布**。「DSH 资源」面板数据源 = `bridgeList` / `onBridgeChanged`(内部可订阅队列/TTS 进度再投影到 BridgeJob),**不要**把画布任务混进这个列表。

实现备注:v1 可让 `bridgeSubmit` 内部复用 `RenderQueue.submit` / `ttsSynthesize`,并写一条 `source:'dsh'` 的 BridgeJob;进度事件回写同一条记录。

### 4.3 能力映射(DSH 工具 ↔ BridgeKind ↔ 引擎)

| DSH 工具名 | BridgeKind | 引擎路径 | 必填 | 关键可选 |
|---|---|---|---|---|
| `bba_probe` | — | `probeRuntimes` + TTS probe | — | — |
| `bba_image_generate` | `image.generate` | 按模型路由:默认 mlxgen generate;`MiniMax/MiniMax-H3-Image` → h3image | `prompt` | model/size/steps/seed/refs |
| `bba_image_edit` | `image.edit` | 按模型路由:mlxgen edit / qwen21.edit;`MiniMax/MiniMax-H3-Image` → h3image instruction(首图作 Picture 1,其余 ref-image 追加) | `prompt` + 至少 1 张 input | mode/mask/strength/size |
| `bba_video_generate` | `video.shot` | h3c | `prompt` | tier/aspect/seconds/refs/accel/secondPass |
| `bba_audio_tts` | `audio.tts` | `ttsSynthesize` kind=tts-gen | `text` | voiceMode/profile/refVoice/speed |
| `bba_audio_dub` | `audio.dub` | `ttsSynthesize` kind=video-dub | `text` + input video | mixMode/volumes |
| `bba_job_status` | — | `bridgeStatus` / list | `jobId?` | — |
| `bba_job_cancel` | — | `bridgeCancel` | `jobId` | — |

工具描述写清:

- 「返回已提交 ≠ 已出片」;分钟级任务提交后应结束本轮或改查 status,禁止空转轮询烧工具轮数(与现有 `engine.submit` 纪律同)。
- 带参考图时默认能力是 **参考编辑 / Ref2VA**,不是乱选 Klein;与画布同口径。
- 视频参考组合守卫(帧锚定 ⊥ 音轨参考等)在 `bridgeSubmit` **入队前**拒绝,文案中文可执行。

### 4.4 参数校验收口

`bridgeSubmit` 必须走与画布提交**同一套**防呆,禁止复制第二份规则:

| kind | 复用 |
|---|---|
| `video.shot` | `validateParams` / `referenceCombinationIssues` / `snapShotDimensions` / `planSecondPass` / `accel.resolveAccel` |
| `image.*` | mlxgen Provider 既有分支 + `supportsCapability` / 参考图数量上限 |
| `audio.*` | `tts.ts` 既有探测与缺参报错 |

失败 = 明确 error 字符串,不建「永远 queued」的孤儿 Job。

---

## 5. DSH 插件技术方案

### 5.1 包结构(建议)

```text
dsh-bigbotart/
├─ package.json          # dsh.client.inject + bundle.patch
├─ cordis.patch.yml
├─ index.js              # Host: tools + Config schema
├─ client.js             # Client: settings section UI
├─ lib/
│  ├─ bba-client.js      # fetch /rpc + cookie/token
│  └─ defaults.js        # 与面板 schema 同构的默认值
├─ locale/
│  └─ zh-CN.json
└─ README.md
```

`Config` schema(示意,与 safebox 一样用 schemastery):

```js
Config = z.object({
  baseUrl: z.string().default('http://127.0.0.1:17890'),
  // 拍板:口令插件自管,落在 profile 本地 config(volatile / 不进仓库)
  accessToken: z.string().default('').volatile(),
  allowRealIntent: z.boolean().default(false),
  defaults: z.object({
    video: z.object({ tier: z.string().default('default'), aspect: z.string().default('16:9'), seconds: z.number().default(5) }),
    imageGenerate: z.object({ width: z.number().default(1024), height: z.number().default(1024), steps: z.number().optional() }),
    imageEdit: z.object({ mode: z.string().default('instruction') }),
    audio: z.object({ voiceMode: z.string().default('design'), voiceProfile: z.string().default('narrator-female') }),
  }),
})
```

### 5.2 Host 工具注册要点

- `inject: ['tools']`;每个 `bba_*` `execute` 内合并 `config.defaults` 与调用方 args。
- 长任务:`bba_*_generate` 返回 `{ jobId, status:'queued', note:'已入队,用 bba_job_status 查询' }`,**不要**在工具里阻塞到出片(视频可达数十分钟,会拖死 DSH 工具超时)。
- 可选:`bba_job_wait` 仅用于短任务(图片/TTS),带硬超时(如 180s),超时返回当前进度而非假成功。
- 错误透传 BigBotArt 原文;连接失败给出「请在 BigBotArt 设置打开远程访问并复制口令」的可执行提示。

### 5.3 Client 面板要点

- `settings.section` id = `bigbotart`,order 插在 general / models 附近。
- 表单控件改 config → 自动持久化到 profile。
- 「从 BigBotArt 拉取 toolModels」按钮:RPC `getSettings` 只读回填,避免两套默认长期分叉。
- 不在面板里塞完整画布;可给一条提示「产物在 BigBotArt → DSH 资源」。
- BigBotArt 访问口令由插件写入本机 profile config(`accessToken`,volatile),不进仓库、不写进任何可分享的 Skill 正文。

---

## 6. BigBotArt「DSH 资源」面板实现要点

### 6.1 路由与导航

- `HomePageTarget` 增 `'dsh-resources'`。
- `App.tsx` 增加 `DshResourcesPage` 分支 + 遮罩文案「正在打开 DSH 资源…」。
- `HomePage` 侧栏「资源」下加入口;`data-od-id="home-nav-dsh-resources"`。
- 首页 live-card **不**默认跳进本面板(live-card 仍是画布渲染队列);可选在 live-card 旁加「DSH 在途 N」角标,有 DSH 任务时才可点进本页。

### 6.2 数据源(只读 BridgeJob)

```ts
// 面板行 = BridgeJob;过滤 source === 'dsh'
type DshResourceRow = BridgeJob;
```

- 挂载拉 `bridgeList({ source:'dsh', limit })`;订 `onBridgeChanged` 增量更新。
- 主进程负责把底层 RenderQueue / TTS 进度投影进对应 BridgeJob;`DshResourcesPage` **不要**直接订 `onQueueChanged` 再自己过滤——避免和画布任务搅在一起。

### 6.3 详情区参数展示

- 只展示 **提交时冻结的 `BridgeJob.params`**。
- 敏感路径可截断显示 basename,完整路径点「复制」。
- 产物预览复用 `bba-output://` / 远程媒体 URL;视频用现有 `VideoPoster`。
- 「进资产库」:`importFromPaths` 登记到全局或当前项目资产,方便之后拖进画布(本面板本身不做画布连线)。

### 6.4 空态与错误

- 无记录:说明「用 DSH 调用 BigBotArt 生成后,任务与产物会出现在这里」。
- 加载失败:toast + 日志总线,禁止空白假装空闲。

---

## 7. 端到端时序

### 7.1 DSH 文生图(短任务)

```
DSH Agent                DSH Host                 BigBotArt main
   │  bba_image_generate    │                         │
   │───────────────────────>│  POST /rpc bridgeSubmit │
   │                        │────────────────────────>│ 校验 + Take + RenderQueue
   │                        │<────────────────────────│ { jobId }
   │<───────────────────────│                         │
   │  (可选) bba_job_status │  queueStatus / bridgeStatus│
   │───────────────────────>│────────────────────────>│
   │                        │<────────────────────────│ progress / resultPath
   │  回复用户 + 预览路径    │                         │
```

同时:首页「DSH 资源」经 `onBridgeChanged` 刷新同一 Job。

### 7.2 DSH 视频(长任务)

提交后工具立即返回 jobId;Agent 告知用户「已在 BigBotArt 排队」。  
用户到 App「DSH 资源」盯进度;DSH 仅在用户追问时再 `bba_job_status`。

---

## 8. 安全与红线对照

| 红线 | 本方案 |
|---|---|
| R1 密钥不进 git | DSH `accessToken` 只进本机 profile config(volatile);`/.env` 与仓库不写死 |
| R2 不默认关 dry-run | `bridgeSubmit` 不改 `BIGBOTART_DRYRUN`;`allowRealIntent` 只是 DSH 意愿位 |
| R3 不绕过 registry | 桥接层调 Provider 仍经 `createRegistry` / 现有 submit 路径 |
| R4 renderer 不碰 Node | 面板只走 `window.bigbotart`;DSH 在自己的 Host 进程发 HTTP |
| R5 不删用户数据 | 取消/失败不删 outputs;重试只追加 Take |
| R6 不静默吞错 | 入队前校验失败直接返回;面板展示 error 原文 |

额外:

- 远程上传参考图必须落白名单目录 + 类型嗅探,拒绝任意路径读取。
- `bridgeList` 不返回其他机器才能解析的绝对秘密;预览走既有媒体协议。

---

## 9. 分阶段落地

### M0 — 契约与 DSH 资源面板壳(约 2–3 天)

- 定稿 `BridgeJob` 类型 + `BigBotArtApi` 方法签名(可先 mock 若干 DSH Job)。
- 首页侧栏「DSH 资源」+ `DshResourcesPage` 壳(列表/详情布局,mock 数据)。
- DSH 插件包脚手架 + 连接探测 UI + `bba_probe`。

### M1 — 四类能力直调 + 面板接真(约 1.5–2 周)

- `bridgeSubmit` 支持 `image.generate` / `image.edit` / `video.shot` / `audio.tts` / `audio.dub`(拍板:**首版含视频**)。
- DSH 工具全套 + 默认参数面板(口令插件自管)。
- 「DSH 资源」接真数据:参数快照、预览、取消、进资产库;视频任务入队后立即返回 jobId,禁止工具内阻塞到出片。

### M2 — 管理动作与索引打磨(约数天)

- 失败/已生成筛选、重试、删除记录。
- 文档与 `.env.example` 补远程端口说明;CLAUDE.md 加一小节。

### M3 — 体验打磨(按需)

- DSH `bba_job_wait` 短超时(图片/TTS;视频仍只查 status)。
- 首页「DSH 在途 N」角标。
- 可选:把 TTS 进度也并入 EventHub 统一频道后再投影到 BridgeJob。

---

## 10. 验收标准

1. DSH 对话「生成一张 1024 赛博小猫」→ BigBotArt 入队 → **DSH 资源**面板可见该条 → 成功后 DSH 能拿到产物路径且文件非空(真实跑需用户本机两层开关已开;AI 自测用 dry-run)。
2. DSH 设置面板改默认宽高后,省略 size 的工具调用使用新默认。
3. 首页左侧能进「DSH 资源」;列表**不含**画布/本机 Agent 任务;点开可见**提交时**参数;取消在途生效。
4. 非法参考组合 / 空 prompt / 引擎未就绪 → 中文明确错误,不出现「已提交但永远排队」。
5. `pnpm typecheck` 过;`bridge*` / DSH 资源列表面有单测(mock Provider,不碰真模型)。

---

## 11. 拍板结论(已全部确认)

| # | 问题 | 结论 |
|---|---|---|
| 1 | 系统项目 vs 专属面板 | **不做可见系统项目**;首页 **「DSH 资源」** + `BridgeJob` 索引 |
| 2 | 首版是否含视频 | **含**;M1 即开放 `video.shot`(及配音 `audio.dub`) |
| 3 | 口令存放 | **插件自管**(`accessToken` 落 profile 本地 config) |
| 4 | 首页入口文案 | **DSH 资源** |

状态可改为「已确认 / 待实施」;开工时按 M0 → M1 → M2,并回写 CLAUDE.md 索引。

---

## 12. 实施索引(2026-11-13)

- 共享契约:`packages/shared/src/bridge.ts`;`BigBotArtApi` / `api-catalog.ts` / preload / HTTP API 均已接线。
- 主进程:`apps/desktop/src/main/bridge-store.ts` 持久化 `~/.bigbotart/dsh-jobs.json`;`bridge.ts` 复用同一 `submitRenderRequest` 校验入口和 RenderQueue,音频复用 `synthesizeSpeech`。
- 渲染层:`DshResourcesPage` 只消费 `bridgeList({source:'dsh'})` 与 `onBridgeChanged`;首页「资源 → DSH 资源」进入。
- DSH 包:仓库根 `dsh-bigbotart/`;默认连接 `http://127.0.0.1:47321`,口令由插件 volatile config 自管。
- 重启恢复:RenderQueue / TTS 不跨进程恢复,因此索引里的 queued/running 在启动时转为 failed,可同参重试。
- 删除语义:仅删除 BridgeJob 索引,不删除产物;远程上传只接受字节与媒体魔数,不接受任意本机路径。
- 图片回显(2026-11-13 追加):`bba_job_status` / `bba_job_wait` 成功后,Host 把产物读成字节并经 `ctx.attachments.saveImage` 写入 DSH 附件,工具结果返回 `image` 内容块;Client 在 `tool.call.toolview` 用授权 `loadImage` 直接显示,刷新与重放仍可见。读取受 `mediaRoots` 白名单约束,失败只写 `imageError`,不改变任务结果;视频/音频暂不内嵌。
