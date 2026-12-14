# MiniMax H3 Image 接入与使用

## 功能范围

BigBotArt 将 h3.c 图像模式注册为独立 Provider `h3image`，与视频 Provider `h3c`、MLX 图片 Provider `mlxgen` 分离。图片生成和图片编辑节点的模型下拉均可选择 **MiniMax H3 Image**（canonical id：`MiniMax/MiniMax-H3-Image`），原有默认模型不变。

- 文生图：`h3 --image`。
- 指令 / 多参考编辑：输入底图作为 `<Picture 1>`，后续 `ref-image` 按连线顺序作为 `<Picture 2>`、`<Picture 3>`……。
- 输入图与参考图合计最多 **16 张**，第 17 张在提交前拒绝。
- 引擎固定 **6 步**；不支持负向提示词、guidance、自定义 steps、latent img2img、inpaint、outpaint 或 upscale。检查器会隐藏无效控件，编辑模式切换会推荐可用模型。
- 单任务单 seed。多个 seeds 会被拒绝，不会静默只执行第一个。
- 宽高为 32 的倍数，范围 32–4096；节点 UI 在写回参数前规整，Provider 对其它调用方仍严格校验。选中 H3 时检查器提供 1K / 1.5K / 2K / **4K** 长边档位（mlxgen 仍显示原三档），例如 16:9 的 4K 为 4096×2304。

## 设置

打开「设置 → 引擎 → MiniMax H3 Image」：

1. **图像模型目录**：默认 `/Users/jiangzhenguo/ai/h3/MiniMax-H3-Image`，对应 `h3 --image -d`。
2. **共享文本编码器目录**：默认 `/Users/jiangzhenguo/ai/h3/MiniMax-H3/FL2VA/text_encoder`，对应 `--text-encoder-dir`。
3. **图像 DiT 常驻内存**：默认关闭，即引擎默认 SSD streaming；开启后才传 `--image-resident`。约 62 GiB DiT 常驻不适合 64GB 机器，与视频的 `--ssd-streaming` 开关无关。挂运行时 LoRA 清单时仍走默认流式（首次 fold 进 `H3_LORA_CACHE`），不要为了 LoRA 强开常驻。

目录输入失焦或按 Enter 后保存，设置立即更新 Provider 并清除旧的探测缓存，无需重启。点击「检测」只执行 `h3 --help` 并检查必要文件，不加载模型、不生成图片：

- 图像模型：`transformer/config.json`、`vae/config.json`、至少一个非空 transformer safetensors。
- 文本编码器：`config.json`、至少一个非空 safetensors。

环境变量也可指定初始值：

```bash
BIGBOTART_H3_IMAGE_MODEL=/path/to/MiniMax-H3-Image
BIGBOTART_H3_IMAGE_TEXT_ENCODER=/path/to/MiniMax-H3/FL2VA/text_encoder
```

## 提交与产物

画布 `runNode` 和 Agent `engine.submit` 共用 `imageProviderForModel`，按模型路由到 `h3image`；节点上遗留的 `engine: 'mlxgen'` 不会把 H3 错送到 MLX。图片任务仍进入既有 RenderQueue，与视频互斥，Take、取消和产物预览沿用原链路。

真实执行形如：

```bash
h3 --image \
  -d /path/to/MiniMax-H3-Image \
  --text-encoder-dir /path/to/MiniMax-H3/FL2VA/text_encoder \
  --image-size 1536x1536 --seed 42 \
  --ref-image /path/to/input.png \
  -p "Keep the subject in <Picture 1>, replace the background with a sunset beach." \
  -o /path/to/output.png
```

退出码为 0 但 PNG 不存在或为空时，Provider 仍判定失败，不报假成功。dry-run 不启动 h3，只写合法 1×1 PNG 占位并明确标记 `dry-run`。

## 验证

```bash
pnpm build:packages
pnpm exec vitest run \
  packages/providers/src/__tests__/h3-image-command.test.ts \
  packages/providers/src/__tests__/h3-image.test.ts \
  packages/shared/src/__tests__/tool-models.test.ts \
  apps/desktop/src/main/__tests__/h3-image-submit.test.ts
pnpm typecheck
```

以上测试不执行真实推理。真实出图由用户通过正常应用流程显式触发。
