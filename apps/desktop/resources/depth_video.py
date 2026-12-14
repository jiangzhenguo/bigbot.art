#!/usr/bin/env python3
"""Depth Anything V2 视频深度图。

给视频生成控制用的相对深度灰度:近处亮、远处暗(逆深度,不是米制距离,也不是 RGB 去色)。
默认模型 depth-anything/Depth-Anything-V2-Small-hf。

stdout 只打 JSONL(loading / frames / mux / complete / failed),诊断走 stderr。
正常推理 local_files_only + HF_HUB_OFFLINE,不联网。--prepare 是唯一允许下载的路径。
--probe 不加载权重,只检查依赖和本地缓存。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

DEFAULT_MODEL = "depth-anything/Depth-Anything-V2-Small-hf"


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def fail(message: str, code: int = 1) -> None:
    emit({"event": "failed", "error": message})
    sys.stderr.write(message + "\n")
    sys.exit(code)


def deps_missing() -> list[str]:
    missing: list[str] = []
    for label, mod in (
        ("opencv-python", "cv2"),
        ("torch", "torch"),
        ("transformers", "transformers"),
        ("numpy", "numpy"),
    ):
        try:
            __import__(mod)
        except Exception:
            missing.append(label)
    if shutil.which("ffmpeg") is None:
        missing.append("ffmpeg")
    if shutil.which("ffprobe") is None:
        missing.append("ffprobe")
    return missing


def model_cached(model: str) -> bool:
    path = Path(model)
    if path.is_dir():
        return (path / "config.json").is_file()
    try:
        from huggingface_hub import snapshot_download

        snapshot_download(repo_id=model, local_files_only=True)
        return True
    except Exception as exc:
        sys.stderr.write(f"模型缓存未就绪:{exc}\n")
        return False


def probe(model: str) -> None:
    missing = deps_missing()
    if not missing and not model_cached(model):
        missing.append(f"model:{model}")
    elif missing and not any(item.startswith("model:") for item in missing):
        # 依赖都没有时不必再去扫缓存(huggingface_hub 可能也没装)
        if "huggingface_hub" not in missing and "transformers" not in missing:
            if not model_cached(model):
                missing.append(f"model:{model}")
    payload = {"ready": len(missing) == 0, "missing": missing, "model": model}
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(0)


def prepare(model: str) -> None:
    missing = deps_missing()
    # prepare 允许联网,但仍需要 transformers / torch 已经装好
    hard = [m for m in missing if m not in (f"model:{model}",)]
    if hard:
        fail("缺少依赖,无法准备模型:" + ", ".join(hard))
    emit({"event": "loading", "detail": "下载并加载深度模型"})
    os.environ.pop("HF_HUB_OFFLINE", None)
    os.environ.pop("TRANSFORMERS_OFFLINE", None)
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    AutoImageProcessor.from_pretrained(model)
    AutoModelForDepthEstimation.from_pretrained(model)
    emit({"event": "complete", "path": model})
    sys.exit(0)


def has_audio(path: str) -> bool:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "csv=p=0",
            path,
        ],
        capture_output=True,
        text=True,
    )
    return proc.returncode == 0 and "audio" in (proc.stdout or "")


def run_ffmpeg(args: list[str]) -> None:
    proc = subprocess.run(args, capture_output=True, text=True)
    if proc.returncode != 0:
        tail = "\n".join((proc.stderr or "").strip().splitlines()[-4:])
        fail(f"ffmpeg 失败:{tail or proc.returncode}")


def infer(model: str, device_name: str, src: str, dst: str) -> None:
    missing = deps_missing()
    if missing:
        fail("缺少依赖:" + ", ".join(missing))
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"

    import cv2
    import numpy as np
    import torch
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    if device_name == "mps":
        mps_ok = hasattr(torch.backends, "mps") and torch.backends.mps.is_available()
        if not mps_ok:
            fail("MPS 不可用。深度估计默认走 MPS,不会静默改用 CPU。若要 CPU,请把节点设备改成 CPU 后重跑。")
        device = torch.device("mps")
    elif device_name == "cpu":
        device = torch.device("cpu")
    else:
        fail(f"不认识的设备:{device_name}")

    emit({"event": "loading", "detail": "加载深度模型"})
    try:
        processor = AutoImageProcessor.from_pretrained(model, local_files_only=True)
        net = AutoModelForDepthEstimation.from_pretrained(model, local_files_only=True)
    except Exception as exc:
        fail(
            f"本地没有深度模型 {model},推理不会自动下载。"
            f"请先准备(唯一联网步骤):{sys.executable} {Path(__file__).resolve()} --prepare --model {model}。"
            f"详情:{exc}"
        )
    net = net.to(device)
    net.eval()

    cap = cv2.VideoCapture(src)
    if not cap.isOpened():
        fail(f"打不开视频:{src}")
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    if width <= 0 or height <= 0:
        cap.release()
        fail("读不到视频宽高")
    if not fps or fps < 1:
        fps = 24.0

    silent = str(Path(dst).with_suffix(".silent.mp4"))
    ff = subprocess.Popen(
        [
            "ffmpeg",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "-s",
            f"{width}x{height}",
            "-r",
            f"{fps:.6f}",
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "medium",
            "-pix_fmt",
            "yuv420p",
            silent,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    if ff.stdin is None:
        cap.release()
        fail("ffmpeg 管道没有打开")

    done = 0
    try:
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            inputs = processor(images=rgb, return_tensors="pt")
            inputs = {k: v.to(device) for k, v in inputs.items()}
            with torch.inference_mode():
                outputs = net(**inputs)
                pred = outputs.predicted_depth
                if pred.ndim == 2:
                    pred = pred.unsqueeze(0).unsqueeze(0)
                elif pred.ndim == 3:
                    pred = pred.unsqueeze(1)
                pred = torch.nn.functional.interpolate(
                    pred,
                    size=(height, width),
                    mode="bicubic",
                    align_corners=False,
                ).squeeze()
                pred = pred.detach().float().cpu()
                dmin = torch.min(pred)
                dmax = torch.max(pred)
                span = float(dmax - dmin)
                if span < 1e-6:
                    gray = np.zeros((height, width), dtype=np.uint8)
                else:
                    # 相对逆深度:值越大越近 → 近处亮、远处暗
                    norm = (pred - dmin) / span
                    gray = (norm * 255.0).clamp(0, 255).numpy().astype(np.uint8)
            ff.stdin.write(np.ascontiguousarray(gray).tobytes())
            done += 1
            known = total if total > 0 else done
            emit({"event": "frames", "done": done, "total": known})
    except BrokenPipeError:
        err = ""
        if ff.stderr is not None:
            err = ff.stderr.read().decode("utf-8", "replace")[-400:]
        cap.release()
        fail(f"ffmpeg 提前退出:{err or '管道断开'}")
    finally:
        cap.release()
        try:
            ff.stdin.close()
        except Exception:
            pass
    err_bytes = ff.stderr.read() if ff.stderr is not None else b""
    code = ff.wait()
    if code != 0:
        tail = err_bytes.decode("utf-8", "replace").strip().splitlines()[-4:]
        fail("深度视频编码失败:" + " | ".join(tail))
    if done <= 0:
        fail("视频里没有读到任何帧")

    emit({"event": "mux"})
    if has_audio(src):
        run_ffmpeg(
            [
                "ffmpeg",
                "-y",
                "-i",
                silent,
                "-i",
                src,
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-c:v",
                "copy",
                "-c:a",
                "copy",
                "-movflags",
                "+faststart",
                dst,
            ]
        )
    else:
        run_ffmpeg(
            [
                "ffmpeg",
                "-y",
                "-i",
                silent,
                "-map",
                "0:v:0",
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                dst,
            ]
        )
    try:
        os.remove(silent)
    except OSError:
        pass
    if not os.path.isfile(dst) or os.path.getsize(dst) <= 0:
        fail("深度产物是空文件")
    emit({"event": "complete", "path": dst, "frames": done})


def main() -> None:
    parser = argparse.ArgumentParser(description="Depth Anything V2 视频深度灰度")
    parser.add_argument("--input", default="")
    parser.add_argument("--output", default="")
    parser.add_argument("--model", default=os.environ.get("BIGBOTART_DEPTH_MODEL") or DEFAULT_MODEL)
    parser.add_argument("--device", default="mps", choices=["mps", "cpu"])
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--probe", action="store_true")
    args = parser.parse_args()
    if args.probe:
        probe(args.model)
        return
    if args.prepare:
        prepare(args.model)
        return
    if not args.input or not args.output:
        fail("需要 --input 与 --output")
    infer(args.model, args.device, args.input, args.output)


if __name__ == "__main__":
    main()
