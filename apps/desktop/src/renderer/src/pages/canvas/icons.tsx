import React from 'react';

export const ICON_DOC = (
  <>
    <path d="M6 2h9l5 5v15H6Z" />
    <path d="M14 2v6h6M9 13h8M9 17h5" />
  </>
);
/** 分镜表:表格(一行 = 一个分镜) */
export const ICON_STORYBOARD = (
  <>
    <rect x="2.5" y="4" width="19" height="16" rx="2" />
    <path d="M2.5 9.3h19M2.5 14.6h19" />
    <path d="M8.7 4v16M15.3 4v16" />
  </>
);
export const ICON_DOC_S = (
  <>
    <path d="M6 2h9l5 5v15H6Z" />
    <path d="M14 2v6h6" />
  </>
);
export const ICON_IMAGE = (
  <>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="1.8" />
    <path d="m4.5 18 5-5 3.5 3.5 3-3 3.5 3.5" />
  </>
);
export const ICON_EDIT = (
  <>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </>
);
export const ICON_UPSCALE = <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />;
/** 视频增强(超分 + 合修脸):播放框 + 放大箭头(与图片增强的纯箭头区分) */
export const ICON_VIDEO_UPSCALE = (
  <>
    <rect x="2.5" y="4" width="19" height="16" rx="2" />
    <path d="m9 8.5 3.5 1.8-3.5 1.8Z" />
    <path d="M14 18.5l3-3 3 3M17 15.5V19" />
  </>
);
export const ICON_CROP = (
  <>
    <path d="M6 2v16h16" />
    <path d="M18 22V6H2" />
    <path d="m15 9-6 6M15 15H9V9" />
  </>
);
export const ICON_STITCH = (
  <>
    <rect x="2.5" y="7" width="8.5" height="10" rx="1.5" />
    <rect x="13" y="7" width="8.5" height="10" rx="1.5" />
    <path d="M11 12h2" />
  </>
);
export const ICON_SPLIT = (
  <>
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <path d="M4 12h16M12 4v16" strokeDasharray="3 2" />
  </>
);
export const ICON_SHOT = (
  <>
    <rect x="2.5" y="5" width="19" height="14" rx="2" />
    <path d="m10 9.5 5 2.5-5 2.5Z" />
  </>
);
/** 视频裁切取帧:胶片格中切出单帧(产物是静帧图片) */
export const ICON_FRAME_GRAB = (
  <>
    <rect x="2.5" y="5" width="19" height="14" rx="2" />
    <path d="M7 5v14M17 5v14" strokeDasharray="2 2" />
    <path d="M11 9.5h3.5v5H11z" />
  </>
);
export const ICON_DIRECTOR = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="m15.5 8.5-2 5-5 2 2-5Z" />
  </>
);
export const ICON_AUDIO = (
  <>
    <path d="M9 18V6l12-3v12" />
    <circle cx="6.5" cy="18" r="2.5" />
    <circle cx="18.5" cy="15" r="2.5" />
  </>
);
/** 文生语音(CosyVoice3):声波条(UI 稿节点面板同款) */
export const ICON_TTS = (
  <>
    <path d="M4 8v8M8 5v14M12 8v8M16 6v12M20 9v6" />
  </>
);
/** 视频配音:播放框 + 声波(与「镜头」的纯播放框区分) */
export const ICON_DUB = (
  <>
    <rect x="2.5" y="5" width="14" height="14" rx="2" />
    <path d="m8.5 9.5 4 2.5-4 2.5Z" />
    <path d="M19 8v8M22 10v4" />
  </>
);
export const ICON_TIMELINE = (
  <>
    <rect x="2.5" y="5" width="19" height="14" rx="2" />
    <path d="M7 5v14M17 5v14" />
  </>
);
export const ICON_COMFY = (
  <>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
    <path d="M10 6.5h7a3.5 3.5 0 0 1 3.5 3.5v4" />
  </>
);
export const ICON_ASSET = (
  <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z" />
);
export const ICON_WF_INPUT = (
  <>
    <path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3" />
    <path d="m16 8 4 4-4 4M20 12H9" />
  </>
);
export const ICON_WF_OUTPUT = (
  <>
    <path d="M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3" />
    <path d="m8 8-4 4 4 4M4 12h11" />
  </>
);

export const PALETTE_ICONS: Record<string, React.ReactNode> = {
  doc: ICON_DOC,
  storyboard: ICON_STORYBOARD,
  asset: ICON_ASSET,
  image: ICON_IMAGE,
  edit: ICON_EDIT,
  upscale: ICON_UPSCALE,
  vupscale: ICON_VIDEO_UPSCALE,
  crop: ICON_CROP,
  stitch: ICON_STITCH,
  split: ICON_SPLIT,
  grab: ICON_FRAME_GRAB,
  depth: ICON_SHOT,
  shot: ICON_SHOT,
  director: ICON_DIRECTOR,
  audio: ICON_AUDIO,
  dub: ICON_DUB,
  tts: ICON_TTS,
  timeline: ICON_TIMELINE,
  comfy: ICON_COMFY,
  'wf-input': ICON_WF_INPUT,
  'wf-output': ICON_WF_OUTPUT,
};

export const TYPE_ICON: Record<string, React.ReactNode> = {
  document: ICON_DOC_S,
  storyboard: ICON_STORYBOARD,
  asset: ICON_ASSET,
  'image-gen': ICON_IMAGE,
  'image-edit': ICON_EDIT,
  'image-upscale': ICON_UPSCALE,
  'video-upscale': ICON_VIDEO_UPSCALE,
  'image-crop': ICON_CROP,
  'image-stitch': ICON_STITCH,
  'image-split': ICON_SPLIT,
  'frame-grab': ICON_FRAME_GRAB,
  'video-depth': ICON_SHOT,
  shot: ICON_SHOT,
  director: ICON_DIRECTOR,
  'audio-ref': ICON_AUDIO,
  'video-dub': ICON_DUB,
  'tts-gen': ICON_TTS,
  timeline: ICON_TIMELINE,
  'workflow-input': ICON_WF_INPUT,
  'workflow-output': ICON_WF_OUTPUT,
  plain: ICON_DOC_S,
};
