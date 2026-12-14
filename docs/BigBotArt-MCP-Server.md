# BigBotArt MCP Server：让其他 Agent 生成图片、视频和语音

BigBotArt 可以作为 MCP Server，把本地媒体生成能力提供给其他 Agent。实现复用应用现有的 `BridgeService` 与渲染/语音队列，不另起一套生成逻辑，也不把任务伪装成画布节点或 Take。

## 1. 能力范围

| 能力 | MCP 工具 | 底层链路 | 产物 |
|---|---|---|---|
| 文生/参考图生成 | `bigbotart_generate_image` | `image.generate` → BigBotArt 图片 Provider | PNG/WebP 等，以引擎输出为准 |
| 图片编辑 | `bigbotart_edit_image` | `image.edit` → BigBotArt 图片 Provider | 指令编辑、图生图、局部重绘、扩图 |
| 文生/参考视频 | `bigbotart_generate_video` | `video.shot` → MiniMax-H3 | MP4 |
| 文生语音 | `bigbotart_generate_audio` | `audio.tts` → Qwen3-TTS / CosyVoice3 | WAV |

配套工具：模型/LoRA 包列表、任务查询、任务列表、取消任务、素材上传。

边界：当前 MCP 面只开放上表四类生成。**音频指语音合成/音色克隆，不是音乐生成**；视频配音仍走 BigBotArt 内部 Bridge/画布链路，未在本版 MCP 面重复暴露。

## 2. 启动与地址

MCP 与 BigBotArt 的「远程访问」共用 HTTP 服务，**不另开端口**：

1. 在 BigBotArt 设置页生成远程访问口令并开启远程访问。
2. 保持 BigBotArt 运行。
3. 将 MCP 地址配置到其他 Agent：

```text
http://127.0.0.1:47321/mcp
```

`47321` 是默认端口；以设置页实际端口为准。Tailscale 地址或中继地址也可以使用，只需在对应基础地址后追加 `mcp`。

传输方式：**无状态 Streamable HTTP + JSON 响应**。客户端使用 `POST /mcp`；GET/DELETE 返回 405。当前 SDK 实现对应 MCP 2025-11-25 协议代际，支持常见的初始化、工具发现和工具调用流程。

### 鉴权

客户端使用标准 Bearer 头：

```http
Authorization: Bearer <BigBotArt 远程访问口令>
```

同机程序也可以使用 `~/.bigbotart/remote-local-token.json` 中的 `token` 字段。若设置了 `BIGBOTART_HOME`，该文件位于对应数据目录。本机令牌只接受回环且非隧道连接；远程/中继调用使用远程访问口令。

概念性客户端配置如下（不同 Agent 的 `type` 字段可能叫 `http` 或 `streamableHttp`）：

```json
{
  "mcpServers": {
    "bigbotart": {
      "type": "streamableHttp",
      "url": "http://127.0.0.1:47321/mcp",
      "headers": {
        "Authorization": "Bearer <替换成远程访问口令>"
      }
    }
  }
}
```

不要把口令或令牌放进 URL、提示词、日志或源码仓库。

## 3. 异步调用模型

媒体生成可能持续数秒到几十分钟，因此生成工具**只负责提交**，不会让一个 MCP 请求一直挂起：

1. 调生成工具，取得 `jobId`。
2. 调 `bigbotart_get_job`，原样传入 `jobId`。
3. `status=queued/running` 时稍后再次查询，不要忙轮询。
4. `status=succeeded` 时读取 `resultPath` 与可选 `mediaPath`。
5. `status=failed` 时读取 `error`，修正参数或准备引擎后重新提交。
6. 需要停止时调用 `bigbotart_cancel_job`。

建议轮询间隔：图片/语音 5–10 秒，视频 30–60 秒。任务索引持久化在 BigBotArt 数据目录；应用重启后，无法继续收口的遗留在途任务会明确标为失败，不会永远显示「排队中」。

成功结果示例：

```json
{
  "jobId": "bridge-…",
  "kind": "image.generate",
  "status": "succeeded",
  "title": "宇航员小猫",
  "progress": 1,
  "stage": "完成",
  "resultPath": "/Users/…/.bigbotart/outputs/images/….png",
  "mediaPath": "/media/output/….png",
  "executionMode": "real",
  "createdAt": "2026-12-09T09:00:00.000Z",
  "updatedAt": "2026-12-09T09:00:20.000Z",
  "finishedAt": "2026-12-09T09:00:20.000Z"
}
```

- `resultPath`：BigBotArt 所在主机的绝对路径，适合同机 Agent 后续处理。
- `mediaPath`：同源媒体下载路径，保留 `images/`、`dub/` 等产物子目录。拼接 MCP 服务基础地址后，用相同 Bearer 头执行 GET。
- 只有文件真实存在且通过既有产物目录白名单时才返回 `mediaPath`，不会返回指向不存在文件的下载地址，也不会把同名根目录文件当成子目录产物。
- `executionMode` 如实区分 `real`、`mock`、`dry-run`。需要真实产物时，由用户在 BigBotArt 开启真实推理；dry-run 不会冒充真实生成成功。

## 4. 工具契约

| 工具 | 必填 | 常用可选参数 | 行为 |
|---|---|---|---|
| `bigbotart_list_model_packs` | 无 | `domain`、`includeMissing` | 列出可挂载的模型/LoRA 包 |
| `bigbotart_generate_image` | `prompt` | `referenceImageIds`、`model`、`width`、`height`、`outputResolution`、`seed`、`steps`、`guidance`、`loraEnabled`、`loraPackId`、`loraModelDir`、`loraName`、`title`、`externalRef` | 提交文生/参考图生成，可挂 H3 Image LoRA |
| `bigbotart_edit_image` | `prompt`、`inputImageIds` | `maskImageId`、`mode`、`model`、`width`、`height`、`outputResolution`、`imageStrength`、`seed`、`steps`、`guidance`、`title`、`externalRef` | 提交指令编辑、图生图、局部重绘或扩图 |
| `bigbotart_generate_video` | `prompt` | `aspect`、`seconds`、`tier`、`seed`、`accelEnabled`、`accelPackId`、`accelSteps`、`secondPass`、参考素材 id、`refVideoSilent` | 提交视频生成，可挂风格/加速包 |
| `bigbotart_generate_audio` | `text` | `voiceMode`、`voiceProfile`、`referenceAudioId`、`language`、`speed`、`temperature`、`seed`、`refText`、`instruct`、`outputName` | 提交语音合成 |
| `bigbotart_get_job` | `jobId` | 无 | 读取一次任务快照 |
| `bigbotart_list_jobs` | 无 | `status`、`kind`、`offset`、`limit` | 分页列出远程/MCP 任务 |
| `bigbotart_cancel_job` | `jobId` | 无 | 取消在途任务，不删除产物 |
| `bigbotart_upload_asset` | `name`、`dataBase64` | 无 | 上传参考素材并返回 `assetId` |

所有工具都有运行时 Zod **strict** 输入校验（未知参数直接报错，不会被静默丢弃）、结构化输出和 `annotations`。例如把 `referenceImageIds` 误写成 `referenceImageId` 会得到参数错误，而不是悄悄提交一个无参考生成任务。业务错误以 MCP `isError:true` 返回，并附带可执行的修正建议；未知任务不会伪造空任务。

### 图片示例

```json
{
  "prompt": "一只戴宇航员头盔的小猫，电影感棚拍，柔和轮廓光",
  "width": 1024,
  "height": 1024,
  "seed": 7,
  "title": "宇航员小猫",
  "externalRef": "agent-session:demo-001"
}
```

不给 `model` 时，使用 BigBotArt 设置页「工具模型」里的图片模型。引擎能力、模型路由和参数防呆仍由现有 Provider 链负责。

### 参考图生成与图片编辑

参考素材先通过 `bigbotart_upload_asset` 上传并取得资产 id。给 `bigbotart_generate_image` 传 `referenceImageIds` 即走参考图生成，不传则仍是纯文生图：

```json
{
  "prompt": "保留第一张中的角色，使用第二张的宇航员头盔，电影感棚拍",
  "referenceImageIds": ["asset-character-id", "asset-helmet-id"],
  "width": 1024,
  "height": 1024
}
```

图片编辑调用 `bigbotart_edit_image`。`inputImageIds` 的**第一张是输入底图，其余是参考图**；`mode` 缺省为 `instruction`：

```json
{
  "prompt": "保留角色外观，把背景换成浅色摄影棚",
  "inputImageIds": ["asset-character-id", "asset-studio-id"],
  "mode": "instruction",
  "outputResolution": 2048
}
```

局部重绘使用 `mode:"inpaint"`，并额外传 `maskImageId`；其他模式不要传遮罩。`img2img` 可用 `imageStrength`（0–1，不包含 0）控制图生图强度。`width/height` 必须成对给出且为 32 倍数，也可以都不填并用 `outputResolution` 跟随参考图比例。

- `referenceImageIds` 与 `inputImageIds` 均至多 10 张；非 `instruction` 编辑通常只接受 1 张输入图，具体由模型能力和统一 Bridge 校验决定。
- 遮罩缺失、遮罩模式误用、资产不存在、媒体类型不对或模型不支持目标能力时，都会明确失败，不会静默退化成无参考生成。

### 挂载图片 LoRA

BigBotArt 的 LoRA 以**模型包目录**为挂载单位（运行时清单包或已融合目录），不是把任意 `.safetensors` 直接塞给引擎。原始 `.safetensors` 需要先在 BigBotArt 设置页「h3 模型包 → 单 LoRA 安装」构建成清单包，或离线融合成目录，之后才能通过 MCP 挂载。先查已登记的图片包：

```json
{ "domain": "image" }
```

然后按包 id 生成：

```json
{
  "prompt": "角色一致性海报，正面半身，柔和棚拍光",
  "model": "MiniMax/MiniMax-H3-Image",
  "loraPackId": "accel-…"
}
```

如果目录已准备好但没登记到设置页，可直接给本机目录：

```json
{
  "prompt": "角色一致性海报",
  "model": "MiniMax/MiniMax-H3-Image",
  "loraModelDir": "/Users/me/ai/h3/MiniMax-H3-Image-character-lora",
  "loraName": "角色 LoRA"
}
```

- `loraPackId` 与 `loraModelDir` 二选一；`loraEnabled:false` 与它们同时出现会明确报错。
- 挂 LoRA 时若省略 `model`，自动使用 `MiniMax/MiniMax-H3-Image`；显式给其他模型会报错，不会静默忽略 LoRA。
- 目录根级必须同时含 `transformer` 与 `vae`，且不能是“清单 + 已烘培权重”双重融合目录。
- 图片引擎固定 6 步，`steps` 不参与 LoRA 路径。

### 挂载视频风格/加速包

先查 `domain=video` 的包，再用 `accelPackId`（不填则用默认包）和可选 `accelSteps`：

```json
{
  "prompt": "小猫抬头看向镜头，镜头缓慢推近，保持角色外观一致",
  "aspect": "9:16",
  "seconds": 5,
  "tier": "draft",
  "accelPackId": "mystic-turbo",
  "accelSteps": 6,
  "referenceImageIds": ["asset-image-id"]
}
```

- 加速包只接受 4/6/8 步；风格包接受 4–50 步。非法步数或包与本次生成模式不兼容会由统一提交校验明确拒绝。
- `accelEnabled:false` 与 `accelPackId`/`accelSteps` 同时出现会报错，避免“以为挂了包、实际没挂”。
- 风格包不省时间；风格加速包同时改变画风并提速。

### 视频示例

```json
{
  "prompt": "小猫抬头看向镜头，镜头缓慢推近，保持角色外观一致",
  "aspect": "9:16",
  "seconds": 5,
  "tier": "draft",
  "referenceImageIds": ["asset-image-id"]
}
```

`referenceVideoIds` 和 `referenceAudioIds` 各至多一个；`referenceImageIds` 至多 10 个。参考组合、媒体类型、尺寸与加速包使用统一提交校验，不合法的调用会在入队前明确失败。

### 语音示例

文字设计音色（无需参考音）：

```json
{
  "text": "欢迎来到 BigBotArt，让我们开始创作。",
  "voiceMode": "design",
  "voiceProfile": "narrator-female",
  "language": "chinese",
  "speed": 1
}
```

内置 profile：`narrator-male`、`narrator-female`、`documentary`、`news-anchor`、`warm-female`、`energetic-young`。

参考音克隆：

```json
{
  "text": "这段声音使用上传的参考音色。",
  "voiceMode": "clone",
  "referenceAudioId": "asset-voice-id",
  "language": "chinese",
  "speed": 1.1
}
```

`clone` 必须提供参考人声音频资产。请先调用上传工具，或引用资产中心已有 id。

### 上传参考素材

```json
{
  "name": "reference.png",
  "dataBase64": "iVBORw0KGgo…"
}
```

只接受内容字节，不接受调用方提供的本机路径，避免远程读取任意文件。支持 PNG/JPEG/WebP/GIF、MP4/MOV、WAV/MP3/M4A；服务端按文件魔数识别，原始媒体最大 16MiB，MCP HTTP 请求体最大 32MiB。

## 5. 安全与故障排查

- MCP 默认随远程访问关闭，不监听任何端口。
- 服务不绑定 `0.0.0.0`；非回环访问仍受 Tailscale 身份规则约束。
- `/mcp` 的 Host 必须在允许清单内（回环、实际绑定地址、Tailscale DNS、中继主机），并校验 Origin/Host 一致，抵御 DNS rebinding。
- 中继隧道会原样透传 `Authorization`、`MCP-Protocol-Version` 等 MCP 必需请求头，但隧道密钥和转发头永远不进入白名单。
- 鉴权失败有独立限流；口令轮换后，旧口令和旧会话立即失效。
- 媒体下载响应使用 `private` 缓存，禁止共享缓存保存受保护产物。
- `401`：检查 Bearer 头、口令是否已轮换；本机令牌不能用于隧道/远程。
- `403`：检查 Origin/Host、Tailscale 身份或中继配置。
- `405`：客户端必须使用 Streamable HTTP POST，不是旧式 HTTP+SSE。
- 连接失败：确认 BigBotArt 正在运行、远程访问已开启、端口和 `/mcp` 路径正确。
- 任务 `failed`：先读 `error`。若提示 dry-run/模型未准备，需要用户在应用中开启真实模式或下载对应模型，MCP 调用方不能绕过这项授权。

## 6. 开发与验证

实现位置：

- `apps/desktop/src/main/remote/mcp.ts`：MCP 工具、strict schema、结构化输出、无状态 transport。
- `apps/desktop/src/main/remote/server.ts`：`/mcp` 路由、Bearer/会话鉴权、Host/Origin 校验、限流、媒体下载鉴权。
- `apps/desktop/src/main/remote/media.ts`：嵌套产物路径解析与白名单校验。
- `apps/desktop/src/main/remote/tunnel-client.ts` + `apps/relay/src/protocol.ts`：中继透传 `Authorization` 与 MCP 协议头。
- `apps/desktop/src/main/bridge.ts`：既有图片/视频/语音业务入口（未复制到 MCP 层）。
- `apps/desktop/src/main/__tests__/remote-mcp.test.ts`：真实 HTTP + 官方 MCP Client 集成测试，业务引擎全部打桩。

```bash
pnpm exec vitest run \
  apps/desktop/src/main/__tests__/remote-mcp.test.ts \
  apps/desktop/src/main/__tests__/tunnel-headers.test.ts \
  apps/desktop/src/main/__tests__/remote-access.test.ts \
  apps/desktop/src/main/__tests__/remote-thumbnail.test.ts \
  apps/desktop/src/main/__tests__/bridge.test.ts \
  apps/relay/src/server.test.ts
```

测试只验证协议适配与任务映射，不会启动真实图片、视频或语音推理。
