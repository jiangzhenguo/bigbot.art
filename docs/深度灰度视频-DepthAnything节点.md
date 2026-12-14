# 深度灰度视频(Depth Anything V2)

`video-depth`(节点库「深度灰度」)给视频生成控制用的**相对深度图**,不是把彩色画面去饱和。

- 模型默认 `depth-anything/Depth-Anything-V2-Small-hf`(可用 `BIGBOTART_DEPTH_MODEL` 换成仓库 id 或本地目录)。
- 逐帧推理。Depth Anything 的值是相对逆深度:**越大越近**,所以成片**近处亮、远处暗**。
- 这不是米制距离,也不能当成 RGB 去色。每帧按自己的 min/max 归一化到 0..255。
- 保留源视频的帧率、分辨率和时长。有音轨则把首条音轨封装回去;没有音轨也能完成。

## 依赖

Python 复用视频增强的超分环境 `~/venvs/superres/bin/python`(`BIGBOTART_DEPTH_PYTHON` 可改)。

```bash
uv pip install --python ~/venvs/superres/bin/python 'transformers>=4.45' huggingface_hub
```

还需要本机 `ffmpeg` / `ffprobe`,以及该 venv 里已有的 `torch`、`opencv-python`、`numpy`。

## 准备模型(唯一会联网的步骤)

正常点「运行」时进程带 `HF_HUB_OFFLINE=1`,缺权重会直接失败并提示下面这条命令,不会偷偷下载。

```bash
~/venvs/superres/bin/python apps/desktop/resources/depth_video.py --prepare
```

官方 Hugging Face 源超时时，可改用镜像（本机已实测可用）：

```bash
HF_ENDPOINT=https://hf-mirror.com \
  ~/venvs/superres/bin/python apps/desktop/resources/depth_video.py --prepare
```

指定别的模型:

```bash
BIGBOTART_DEPTH_MODEL=depth-anything/Depth-Anything-V2-Small-hf \
  ~/venvs/superres/bin/python apps/desktop/resources/depth_video.py --prepare --model depth-anything/Depth-Anything-V2-Small-hf
```

只检查依赖和本地缓存、不加载权重:

```bash
~/venvs/superres/bin/python apps/desktop/resources/depth_video.py --probe
```

## 设备

默认 MPS。这台机器没有 MPS 时任务失败,并说明不会自动改走 CPU。检查器里可以把设备改成 CPU 再跑。
