window.__ModuleLoader__.load({
  id: '@jiangzhenguo/dsh-bigbotart',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'bigbotart'
    const ENTRY_ID = 'bigbotart'
    /** 插件版本（与 package.json 保持一致；设置页显示，便于确认更新是否生效）。 */
    const PLUGIN_VERSION = '0.1.6'

    const zh = {
      nav: 'BigBotArt 桥接',
      title: 'BigBotArt 桥接设置',
      intro: '连接本机 BigBotArt 的远程访问 RPC，并设置视频 / 图片 / 图片编辑 / 语音的默认参数与安全闸。',
      agentNote: 'Agent 用 bba_* 工具调用 BigBotArt。提交后立即返回 jobId，不阻塞等待出片；视频可能需要几十分钟。',
      connection: '连接',
      baseUrl: '服务地址',
      baseUrlHint: 'BigBotArt 远程访问地址，默认 http://127.0.0.1:47321。',
      accessToken: '访问口令',
      accessTokenHint: '在 BigBotArt 设置页「远程访问」生成。留空则自动使用本机令牌（免粘贴）。',
      localTokenPath: '本机令牌文件',
      localTokenPathHint: '留空自动读 ~/.bigbotart/remote-local-token.json（BigBotArt 启动远程访问时生成，仅本机回环可用）。填了口令时优先用口令。',
      authLocalToken: '未填口令：将自动使用本机令牌',
      probe: '探测连接',
      probeHint: '当前 DSH 版本没有向持久插件开放 host.call，设置页不能直接调用 Host。请在对话里执行 /bba-probe，或让 Agent 调用 bba_probe 工具查看连接状态、渲染模式与工具模型。',
      probeCopied: '已复制 /bba-probe，请在 DSH 对话里执行它。',
      video: '视频默认',
      imageGenerate: '文生图默认',
      imageEdit: '图片编辑默认',
      audio: '语音默认',
      gates: '安全闸',
      allowRealIntent: '真实跑意愿位',
      allowRealIntentHint: '只作为意愿位传给 BigBotArt。插件绝不改 dry-run：真实跑仍由 BigBotArt 设置页的渲染模式决定。',
      maxConcurrency: '最大并发',
      maxConcurrencyHint: '插件在途任务数上限（0 = 不限）。',
      dailyLimit: '每日上限',
      dailyLimitHint: '插件每日提交次数上限（0 = 不限）。计数只在插件本地，重启清零。',
      save: '保存',
      saving: '保存中…',
      saved: '已保存。',
      saveFailed: '保存失败：配置可能被拒绝（当前 profile 只读或字段非法）。',
      loading: '正在读取配置…',
      unavailable: '当前 profile 没有可编辑的 BigBotArt 配置项（插件可能没装在这个 profile）。',
      followDefault: '跟随 BigBotArt 默认',
      tier: '质量档',
      aspect: '画面比例',
      seconds: '时长（秒）',
      accelEnabled: '启用加速 LoRA',
      secondPass: '二次采样',
      model: '模型',
      modelHint: '列出 BigBotArt 支持的模型；留空 = 跟随 App 设置页的「工具模型」。',
      customModel: '自定义模型 id',
      customModelHint: '填了就优先于上面的选择（用于 App 列表之外的模型）；留空则跟随 App。',
      followApp: '跟随 App（推荐）',
      followAppSize: '跟随 App（模型默认）',
      followReference: '跟随参考图（不指定）',
      followAppVoice: '跟随 App（默认音色）',
      resolution: '分辨率',
      resolutionHint: '按当前模型可用上限列出；留空 = 跟随 App / 模型默认。',
      editResolutionHint: '留空 = 跟随输入参考图的尺寸。',
      stepsHint: '留空 = 跟随模型（H3 固定 6 步）。',
      seedHint: '留空 = 使用 BigBotArt 默认种子。',
      voiceModeDesign: '设计音色（文字 / 内置档）',
      voiceModeClone: '克隆音色（参考音）',
      voiceProfileHint: 'BigBotArt 内置音色档；clone 模式忽略此项。',
      speedHint: '1 = 原速，常用 0.5–2。',
      width: '宽',
      height: '高',
      steps: '步数',
      guidance: '引导强度',
      seed: '种子',
      mode: '编辑模式',
      outputResolution: '输出长边分辨率',
      voiceMode: '音色模式',
      voiceProfile: '音色档位',
      speed: '语速',
      language: '语言',
      tokenSet: '已设置口令',
      tokenMissing: '未设置口令',
      toolJob: 'BigBotArt 任务',
      toolPreparing: '准备查询…',
      toolWaiting: '查询中…',
      'status.queued': '排队中',
      'status.running': '运行中',
      'status.succeeded': '已生成',
      'status.failed': '失败',
      'status.cancelled': '已取消',
      'status.unknown': '未知状态',
      imageLoading: '正在载入图片…',
      imageFailed: '图片载入失败，产物路径仍可用。',
      openImage: '在新标签页打开原图',
      jobPath: '产物路径',
      echo: '图片回显',
      attachImages: '把生成的图片显示在聊天里',
      attachImagesHint: '任务成功后写入 DSH 附件并以图片块返回；关掉后只返回产物路径。',
      mediaRoots: '允许回显的产物目录',
      mediaRootsHint: '逗号或换行分隔；默认 ~/.bigbotart/outputs。目录外的产物只返回路径。',
    }

    const en = {
      nav: 'BigBotArt bridge',
      title: 'BigBotArt bridge settings',
      intro: 'Connect to the local BigBotArt remote-access RPC and set the default parameters and safety gates for video, image, image editing and speech.',
      agentNote: 'The agent calls BigBotArt through the bba_* tools. A submission returns a job id immediately and never blocks on the finished media; a video can take tens of minutes.',
      connection: 'Connection',
      baseUrl: 'Service address',
      baseUrlHint: 'BigBotArt remote-access address. Defaults to http://127.0.0.1:47321.',
      accessToken: 'Access token',
      accessTokenHint: 'Generate it in the BigBotArt settings page under remote access. Leave it empty to use the local token file instead (no copy-paste).',
      localTokenPath: 'Local token file',
      localTokenPathHint: 'Leave empty to read ~/.bigbotart/remote-local-token.json, created when BigBotArt starts remote access (loopback only). A filled access token takes priority.',
      authLocalToken: 'No access token: the local token file will be used',
      probe: 'Probe connection',
      probeHint: 'This DSH release does not expose host.call to persistent plugins, so the settings page cannot reach the Host directly. Run /bba-probe in a conversation, or let the agent call the bba_probe tool to see the connection state, the render mode and the tool models.',
      probeCopied: 'Copied /bba-probe. Run it in a DSH conversation.',
      video: 'Video defaults',
      imageGenerate: 'Text-to-image defaults',
      imageEdit: 'Image editing defaults',
      audio: 'Speech defaults',
      gates: 'Safety gates',
      allowRealIntent: 'Real-run intent flag',
      allowRealIntentHint: 'Only an intent bit passed to BigBotArt. The plugin never changes dry-run: real rendering is still decided by the render mode in the BigBotArt settings page.',
      maxConcurrency: 'Max concurrency',
      maxConcurrencyHint: 'Upper bound of in-flight jobs tracked by the plugin (0 = unlimited).',
      dailyLimit: 'Daily limit',
      dailyLimitHint: 'Upper bound of submissions per day (0 = unlimited). The counter is plugin-local and resets on restart.',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved.',
      saveFailed: 'Save failed: the write may have been refused (read-only profile or an invalid field).',
      loading: 'Reading the configuration…',
      unavailable: 'This profile has no editable BigBotArt configuration (the plugin may not be installed in this profile).',
      followDefault: 'Follow the BigBotArt default',
      tier: 'Quality tier',
      aspect: 'Aspect ratio',
      seconds: 'Duration (seconds)',
      accelEnabled: 'Enable the acceleration LoRA',
      secondPass: 'Second pass',
      model: 'Model',
      modelHint: 'Lists the models BigBotArt supports; leave empty to follow the app “Tool models”.',
      customModel: 'Custom model id',
      customModelHint: 'Overrides the selection above (for models outside the app list); leave empty to follow the app.',
      followApp: 'Follow the app (recommended)',
      followAppSize: 'Follow the app (model default)',
      followReference: 'Follow the reference image',
      followAppVoice: 'Follow the app (default voice)',
      resolution: 'Resolution',
      resolutionHint: 'Presets are capped by the selected model; leave empty to follow the app / model default.',
      editResolutionHint: 'Leave empty to follow the input reference size.',
      stepsHint: 'Leave empty to follow the model (H3 is fixed at 6 steps).',
      seedHint: 'Leave empty to use the BigBotArt default seed.',
      voiceModeDesign: 'Designed voice (text / built-in profile)',
      voiceModeClone: 'Cloned voice (reference audio)',
      voiceProfileHint: 'Built-in BigBotArt voice profile; ignored in clone mode.',
      speedHint: '1 = normal speed; 0.5–2 is typical.',
      width: 'Width',
      height: 'Height',
      steps: 'Steps',
      guidance: 'Guidance',
      seed: 'Seed',
      mode: 'Edit mode',
      outputResolution: 'Output long edge',
      voiceMode: 'Voice mode',
      voiceProfile: 'Voice profile',
      speed: 'Speed',
      language: 'Language',
      tokenSet: 'Token is set',
      tokenMissing: 'No token set',
      toolJob: 'BigBotArt job',
      toolPreparing: 'Preparing…',
      toolWaiting: 'Checking…',
      'status.queued': 'Queued',
      'status.running': 'Running',
      'status.succeeded': 'Generated',
      'status.failed': 'Failed',
      'status.cancelled': 'Cancelled',
      'status.unknown': 'Unknown',
      imageLoading: 'Loading image…',
      imageFailed: 'Image failed to load. The result path is still available.',
      openImage: 'Open the original image in a new tab',
      jobPath: 'Result path',
      echo: 'Image echo',
      attachImages: 'Show generated images in chat',
      attachImagesHint: 'On success the image is stored as a DSH attachment and returned as an image block; turn this off to return only the path.',
      mediaRoots: 'Allowed result directories',
      mediaRootsHint: 'Comma or newline separated; defaults to ~/.bigbotart/outputs. Results outside these roots return the path only.',
    }

    const css = `
      .dsh-bba-section{box-sizing:border-box;width:100%;max-width:760px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:14px;font-size:14px;line-height:22px}
      .dsh-bba-section *{box-sizing:border-box}
      .dsh-bba-title{margin:0;font-size:18px;font-weight:600;line-height:26px;display:flex;align-items:baseline;gap:8px}
      .dsh-bba-version{font-size:11px;font-weight:500;color:var(--dsw-alias-label-secondary)}
      .dsh-bba-intro,.dsh-bba-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
      .dsh-bba-note{border-left:2px solid var(--dsw-alias-border-l3);padding-left:10px}
      .dsh-bba-group{border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1));padding:14px;display:flex;flex-direction:column;gap:12px}
      .dsh-bba-groupTitle{margin:0;font-size:14px;font-weight:600;line-height:22px}
      .dsh-bba-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
      .dsh-bba-field{display:flex;flex-direction:column;gap:5px;min-width:0}
      .dsh-bba-label{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
      .dsh-bba-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
      .dsh-bba-input{width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-input,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary);padding:8px 10px;font:inherit;font-size:13px;line-height:20px}
      .dsh-bba-check{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
      .dsh-bba-check input{width:16px;height:16px;accent-color:var(--dsw-alias-state-business-primary)}
      .dsh-bba-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .dsh-bba-button{border:0;border-radius:var(--dsw-radius-md);min-height:34px;padding:6px 12px;font:inherit;font-size:13px;cursor:pointer;background:var(--dsw-alias-interactive-bg);color:var(--dsw-alias-label-primary)}
      .dsh-bba-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
      .dsh-bba-button:focus-visible,.dsh-bba-input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
      .dsh-bba-button:disabled{opacity:.55;cursor:default}
      .dsh-bba-primary{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-color,var(--dsw-alias-label-primary))}
      .dsh-bba-primary:hover:not(:disabled){background:var(--dsw-alias-state-business-primary)}
      .dsh-bba-status{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px}
      .dsh-bba-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:13px}
      .dsh-bba-success{margin:0;color:var(--dsw-alias-state-success-primary);font-size:13px}
      .dsh-bba-tool{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;max-width:100%}
      .dsh-bba-tool *{box-sizing:border-box}
      .dsh-bba-tool-head{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
      .dsh-bba-tool-title{font-weight:600}
      .dsh-bba-tool-badge{padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
      .dsh-bba-tool-badge.succeeded{color:var(--dsw-alias-state-success-primary)}
      .dsh-bba-tool-badge.failed{color:var(--dsw-alias-state-error-primary)}
      .dsh-bba-tool-badge.running,.dsh-bba-tool-badge.queued{color:var(--dsw-alias-state-warn-primary)}
      .dsh-bba-tool-id{margin-left:auto;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60%}
      .dsh-bba-progress{height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
      .dsh-bba-progress > i{display:block;height:100%;background:var(--dsw-alias-state-business-primary);transition:width .2s ease}
      .dsh-bba-tool-text{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;word-break:break-word}
      .dsh-bba-tool-path{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dsh-bba-tool-error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;word-break:break-word}
      .dsh-bba-tool-image{display:block;max-width:min(100%,560px);max-height:420px;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l1);object-fit:contain;background:var(--dsw-alias-bg-layer-2)}
      .dsh-bba-tool-image-link{display:inline-block;max-width:100%}
      .dsh-bba-tool-image-state{color:var(--dsw-alias-label-secondary);font-size:12px}
    `

    const TIERS = ['preview', 'draft', 'default', 'reference']
    const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4']
    const EDIT_MODES = ['instruction', 'img2img', 'inpaint', 'outpaint']
    const VOICE_MODES = ['design', 'clone']

    // 与 lib/catalog.js 同步（Client 不能 require 相对模块）；test 会校验两份一致。
    const CATALOG = JSON.parse(`{"models":[{"id":"MiniMax/MiniMax-H3-Image","label":"MiniMax H3 Image","note":"h3.c 图像模式 · 固定 6 步","maxEdge":4096,"capabilities":["image.generate","image.instruction"]},{"id":"AbstractFramework/z-image-turbo-8bit","label":"Z-Image Turbo 8bit","note":"快 · 默认文生图","maxEdge":2048,"capabilities":["image.generate","image.img2img","image.inpaint"]},{"id":"Qwen/Qwen-Image-2.1","label":"Qwen-Image 2.1","note":"文生图 / 参考编辑","maxEdge":2048,"capabilities":["image.generate","image.img2img","image.instruction"]},{"id":"Qwen/Qwen-Image-2.1-Turbo","label":"Qwen-Image 2.1 Turbo","note":"8 步蒸馏","maxEdge":2048,"capabilities":["image.generate","image.img2img","image.instruction"]},{"id":"Qwen-Image-2.1-Turbo-Heretic","label":"Qwen-Image 2.1 Turbo Heretic","note":"8 步 · 参考编辑","maxEdge":2048,"capabilities":["image.generate","image.img2img","image.instruction"]},{"id":"Qwen-Image-2.1-Uncensored-MLX","label":"Qwen-Image 2.1 Uncensored","note":"文生图 / 图生图","maxEdge":2048,"capabilities":["image.generate","image.img2img"]},{"id":"mlx-community/Qwen-Image-Edit-8bit","label":"Qwen-Image Edit 8bit","note":"指令 / inpaint / outpaint","maxEdge":2048,"capabilities":["image.instruction","image.inpaint","image.outpaint"]},{"id":"AbstractFramework/flux.2-klein-9b-8bit","label":"FLUX.2 Klein 9B 8bit","note":"多参考生成","maxEdge":2048,"capabilities":["image.generate","image.multiReference","image.img2img","image.instruction","image.inpaint","image.outpaint"]}],"presets":[{"edge":512,"label":"512 × 512"},{"edge":1024,"label":"1K · 1024 × 1024"},{"edge":1536,"label":"1.5K · 1536 × 1536"},{"edge":2048,"label":"2K · 2048 × 2048"},{"edge":4096,"label":"4K · 4096 × 4096"}],"voices":[{"id":"narrator-male","label":"沉稳男旁白","hint":"低沉温暖 · 平稳不急"},{"id":"narrator-female","label":"温暖女旁白","hint":"三十多岁 · 平静清晰"},{"id":"documentary","label":"纪录片解说","hint":"低沉克制 · 略带沙哑"},{"id":"news-anchor","label":"新闻播音","hint":"中性专业 · 吐字清楚"},{"id":"warm-female","label":"温柔女声","hint":"气声 · 带笑意"},{"id":"energetic-young","label":"明亮年轻","hint":"语速偏快 · 有活力"}],"languages":[{"id":"auto","label":"自动识别"},{"id":"chinese","label":"中文"},{"id":"english","label":"English"},{"id":"japanese","label":"日本語"},{"id":"korean","label":"한국어"},{"id":"german","label":"Deutsch"},{"id":"french","label":"Français"},{"id":"russian","label":"Русский"},{"id":"portuguese","label":"Português"},{"id":"spanish","label":"Español"},{"id":"italian","label":"Italiano"}]}`)

    /** 按 id 找模型。 */
    function modelById(id) {
      return CATALOG.models.find((model) => model.id === String(id ?? '').trim())
    }

    /** 按设置分组过滤模型（generate / edit）。 */
    function modelsFor(kind) {
      const caps = kind === 'edit'
        ? ['image.instruction', 'image.img2img', 'image.inpaint', 'image.outpaint']
        : ['image.generate']
      return CATALOG.models.filter((model) => model.capabilities.some((cap) => caps.includes(cap)))
    }

    /** 模型可用最大边长；未知模型按 2048。 */
    function maxEdgeFor(model) {
      const found = modelById(model)
      return found ? found.maxEdge : 2048
    }

    /** 该模型可用的分辨率预设。 */
    function presetsFor(model) {
      const max = maxEdgeFor(model)
      return CATALOG.presets.filter((preset) => preset.edge <= max)
    }

    /**
     * 读取嵌套路径上的值。
     * @param {unknown} root - 根对象
     * @param {string[]} path - 路径
     * @returns 路径上的值
     */
    function readPath(root, path) {
      let node = root
      for (const key of path) {
        if (node === null || node === undefined || typeof node !== 'object') return undefined
        node = node[key]
      }
      return node
    }

    /**
     * 把表单值转成可提交的值：空串一律当作「未设置」。
     * @param {unknown} value - 原始值
     * @returns 提交值
     */
    function normalizeValue(value) {
      if (value === '' || value === undefined || value === null) return undefined
      return value
    }

    function BridgeIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 20 20', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('rect', { x: 2.5, y: 2.5, width: 15, height: 15, rx: 3.5 }),
      h('path', { d: 'M8.5 7.5v5l4.5-2.5-4.5-2.5Z' }))
    }

    function Field({ label, hint, children }) {
      return h('label', { className: 'dsh-bba-field' },
        h('span', { className: 'dsh-bba-label' }, label), children,
        hint ? h('span', { className: 'dsh-bba-hint' }, hint) : null)
    }

    function TextField({ id, label, hint, value, disabled, onChange, secret }) {
      return h(Field, { label, hint },
        h('input', {
          id,
          className: 'dsh-bba-input',
          disabled,
          value: value === undefined || value === null ? '' : String(value),
          type: secret ? 'password' : 'text',
          autoComplete: secret ? 'new-password' : 'off',
          spellCheck: false,
          onChange: (event) => onChange(event.target.value),
        }))
    }

    function NumberField({ id, label, hint, value, disabled, onChange, placeholder }) {
      return h(Field, { label, hint },
        h('input', {
          id,
          className: 'dsh-bba-input',
          disabled,
          type: 'number',
          placeholder,
          value: value === undefined || value === null ? '' : String(value),
          onChange: (event) => {
            const raw = event.target.value
            if (raw === '') {
              onChange(undefined)
              return
            }
            const parsed = Number(raw)
            onChange(Number.isFinite(parsed) ? parsed : undefined)
          },
        }))
    }

    function SelectField({ id, label, hint, value, disabled, options, onChange, fallbackLabel }) {
      const items = (options ?? []).map((option) => (
        typeof option === 'string' ? { value: option, label: option } : option
      ))
      const current = value === undefined || value === null ? '' : String(value)
      const known = items.some((item) => item.value === current)
      return h(Field, { label, hint },
        h('select', {
          id,
          className: 'dsh-bba-input',
          disabled,
          value: current,
          onChange: (event) => onChange(event.target.value === '' ? undefined : event.target.value),
        },
        h('option', { value: '' }, fallbackLabel),
        items.map((item) => h('option', {
          key: item.value,
          value: item.value,
          disabled: item.disabled === true,
        }, item.label)),
        !known && current
          ? h('option', { value: current, disabled: true }, `${current}（当前值）`)
          : null))
    }

    function SizeField({ id, label, hint, value, model, disabled, fallbackLabel, onChange }) {
      const options = presetsFor(model).map((preset) => ({
        value: String(preset.edge),
        label: preset.label,
      }))
      return h(SelectField, {
        id,
        label,
        hint,
        options,
        fallbackLabel,
        value,
        disabled,
        onChange: (next) => {
          if (next === undefined) {
            onChange(undefined, undefined)
            return
          }
          const edge = Number(next)
          if (Number.isFinite(edge) && edge > 0) onChange(edge, edge)
        },
      })
    }

    function CheckField({ id, label, hint, value, disabled, onChange }) {
      return h('div', { className: 'dsh-bba-field' },
        h('label', { className: 'dsh-bba-check', htmlFor: id },
          h('input', {
            id,
            type: 'checkbox',
            disabled,
            checked: value === true,
            onChange: (event) => onChange(event.target.checked),
          }),
          label),
        hint ? h('span', { className: 'dsh-bba-hint' }, hint) : null)
    }

    function BigBotArtSection({ form, t }) {
      const subscribe = React.useCallback((listener) => form.subscribe(listener), [form])
      const getSnapshot = React.useCallback(() => form.getSnapshot(), [form])
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot)
      const value = snapshot.value ?? {}
      const writable = snapshot.writable !== false

      const [draft, setDraft] = React.useState({})
      const [busy, setBusy] = React.useState(false)
      const [status, setStatus] = React.useState('')
      const [error, setError] = React.useState('')
      const [probeNotice, setProbeNotice] = React.useState('')

      // 表单快照变化时重置草稿（保存成功后回到服务端值）。
      React.useEffect(() => {
        setDraft({})
        setStatus('')
        setError('')
      }, [snapshot.revision])

      const current = (path) => {
        if (Object.prototype.hasOwnProperty.call(draft, path.join('.'))) {
          return draft[path.join('.')]
        }
        return readPath(value, path)
      }

      const change = (path, next) => {
        const key = path.join('.')
        setDraft((previous) => ({ ...previous, [key]: next }))
        setStatus('')
        setError('')
      }

      const imageModelOf = (group) => {
        const custom = String(current(['defaults', group, 'customModel']) ?? '').trim()
        return custom || String(current(['defaults', group, 'model']) ?? '').trim()
      }

      const imageSizeValue = (group) => {
        const width = Number(current(['defaults', group, 'width']))
        const height = Number(current(['defaults', group, 'height']))
        return Number.isFinite(width) && Number.isFinite(height) && width > 0 && width === height
          ? String(width)
          : ''
      }

      const save = async () => {
        setBusy(true)
        setStatus('')
        setError('')
        try {
          const ops = []
          const topLevel = []
          for (const [key, next] of Object.entries(draft)) {
            const path = key.split('.')
            const original = readPath(value, path)
            if (original === next) continue
            const normalized = normalizeValue(next)
            if (normalized === undefined) {
              ops.push({ op: 'unset', path })
            } else if (path.length === 1) {
              topLevel.push([path[0], normalized])
            } else {
              ops.push({ op: 'set', path, value: normalized })
            }
          }
          for (const [field, fieldValue] of topLevel) {
            if (!await form.set(field, fieldValue)) throw new Error('settings write refused')
          }
          if (ops.length > 0 && !await form.mutate(ops)) throw new Error('settings write refused')
          setDraft({})
          setStatus(t('saved'))
        } catch {
          setError(t('saveFailed'))
        } finally {
          setBusy(false)
        }
      }

      const probe = async () => {
        setProbeNotice('')
        const command = '/bba-probe'
        try {
          if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(command)
            setProbeNotice(t('probeCopied'))
            return
          }
        } catch {
          // 剪贴板不可用时退回文字提示。
        }
        setProbeNotice(t('probeHint'))
      }

      if (snapshot.status === 'unavailable') {
        return h('section', { className: 'dsh-bba-section' },
          h('style', null, css),
          h('h2', { className: 'dsh-bba-title' }, t('title'),
            h('span', { className: 'dsh-bba-version' }, `v${PLUGIN_VERSION}`)),
          h('p', { className: 'dsh-bba-status' }, t('unavailable')))
      }

      const disabled = !writable || busy

      return h('section', { className: 'dsh-bba-section' },
        h('style', null, css),
        h('h2', { className: 'dsh-bba-title' }, t('title'),
          h('span', { className: 'dsh-bba-version' }, `v${PLUGIN_VERSION}`)),
        h('p', { className: 'dsh-bba-intro' }, t('intro')),
        h('p', { className: 'dsh-bba-note' }, t('agentNote')),

        h('div', { className: 'dsh-bba-group' },
          h('h3', { className: 'dsh-bba-groupTitle' }, t('connection')),
          h('div', { className: 'dsh-bba-grid' },
            h(TextField, {
              id: 'bba-baseUrl',
              label: t('baseUrl'),
              hint: t('baseUrlHint'),
              value: current(['baseUrl']),
              disabled,
              onChange: (next) => change(['baseUrl'], next),
            }),
            h(TextField, {
              id: 'bba-accessToken',
              label: t('accessToken'),
              hint: t('accessTokenHint'),
              value: current(['accessToken']),
              disabled,
              secret: true,
              onChange: (next) => change(['accessToken'], next),
            }),
            h(TextField, {
              id: 'bba-localTokenPath',
              label: t('localTokenPath'),
              hint: t('localTokenPathHint'),
              value: current(['localTokenPath']),
              disabled,
              onChange: (next) => change(['localTokenPath'], next),
            })),
          h('div', { className: 'dsh-bba-actions' },
            h('button', {
              type: 'button', className: 'dsh-bba-button', disabled: busy, onClick: probe,
            }, t('probe')),
            h('span', { className: 'dsh-bba-status' },
              String(current(['accessToken']) ?? '').length > 0 ? t('tokenSet') : t('authLocalToken'))),
          probeNotice && h('p', { className: 'dsh-bba-hint' }, probeNotice)),

        h('div', { className: 'dsh-bba-group' },
          h('h3', { className: 'dsh-bba-groupTitle' }, t('video')),
          h('div', { className: 'dsh-bba-grid' },
            h(SelectField, {
              id: 'bba-video-tier',
              label: t('tier'),
              options: TIERS,
              fallbackLabel: t('followDefault'),
              value: current(['defaults', 'video', 'tier']),
              disabled,
              onChange: (next) => change(['defaults', 'video', 'tier'], next),
            }),
            h(SelectField, {
              id: 'bba-video-aspect',
              label: t('aspect'),
              options: ASPECTS,
              fallbackLabel: t('followDefault'),
              value: current(['defaults', 'video', 'aspect']),
              disabled,
              onChange: (next) => change(['defaults', 'video', 'aspect'], next),
            }),
            h(NumberField, {
              id: 'bba-video-seconds',
              label: t('seconds'),
              value: current(['defaults', 'video', 'seconds']),
              disabled,
              onChange: (next) => change(['defaults', 'video', 'seconds'], next),
            }),
            h(CheckField, {
              id: 'bba-video-accel',
              label: t('accelEnabled'),
              value: current(['defaults', 'video', 'accelEnabled']),
              disabled,
              onChange: (next) => change(['defaults', 'video', 'accelEnabled'], next),
            }),
            h(CheckField, {
              id: 'bba-video-secondPass',
              label: t('secondPass'),
              value: current(['defaults', 'video', 'secondPass']),
              disabled,
              onChange: (next) => change(['defaults', 'video', 'secondPass'], next),
            }))),

        h('div', { className: 'dsh-bba-group' },
          h('h3', { className: 'dsh-bba-groupTitle' }, t('imageGenerate')),
          h('div', { className: 'dsh-bba-grid' },
            h(SelectField, {
              id: 'bba-image-model',
              label: t('model'),
              hint: t('modelHint'),
              options: modelsFor('generate').map((model) => ({
                value: model.id,
                label: model.note ? `${model.label} · ${model.note}` : model.label,
              })),
              fallbackLabel: t('followApp'),
              value: current(['defaults', 'imageGenerate', 'model']),
              disabled,
              onChange: (next) => change(['defaults', 'imageGenerate', 'model'], next),
            }),
            h(TextField, {
              id: 'bba-image-customModel',
              label: t('customModel'),
              hint: t('customModelHint'),
              value: current(['defaults', 'imageGenerate', 'customModel']),
              disabled,
              onChange: (next) => change(['defaults', 'imageGenerate', 'customModel'], next),
            }),
            h(SizeField, {
              id: 'bba-image-size',
              label: t('resolution'),
              hint: t('resolutionHint'),
              value: imageSizeValue('imageGenerate'),
              model: imageModelOf('imageGenerate'),
              disabled,
              fallbackLabel: t('followAppSize'),
              onChange: (width, height) => {
                change(['defaults', 'imageGenerate', 'width'], width)
                change(['defaults', 'imageGenerate', 'height'], height)
              },
            }),
            h(NumberField, {
              id: 'bba-image-steps',
              label: t('steps'),
              hint: t('stepsHint'),
              placeholder: t('followDefault'),
              value: current(['defaults', 'imageGenerate', 'steps']),
              disabled,
              onChange: (next) => change(['defaults', 'imageGenerate', 'steps'], next),
            }),
            h(NumberField, {
              id: 'bba-image-guidance',
              label: t('guidance'),
              hint: t('stepsHint'),
              placeholder: t('followDefault'),
              value: current(['defaults', 'imageGenerate', 'guidance']),
              disabled,
              onChange: (next) => change(['defaults', 'imageGenerate', 'guidance'], next),
            }),
            h(NumberField, {
              id: 'bba-image-seed',
              label: t('seed'),
              hint: t('seedHint'),
              placeholder: t('followDefault'),
              value: current(['defaults', 'imageGenerate', 'seed']),
              disabled,
              onChange: (next) => change(['defaults', 'imageGenerate', 'seed'], next),
            }))),

        h('div', { className: 'dsh-bba-group' },
          h('h3', { className: 'dsh-bba-groupTitle' }, t('imageEdit')),
          h('div', { className: 'dsh-bba-grid' },
            h(SelectField, {
              id: 'bba-edit-mode',
              label: t('mode'),
              options: EDIT_MODES,
              fallbackLabel: t('followDefault'),
              value: current(['defaults', 'imageEdit', 'mode']),
              disabled,
              onChange: (next) => change(['defaults', 'imageEdit', 'mode'], next),
            }),
            h(SelectField, {
              id: 'bba-edit-model',
              label: t('model'),
              hint: t('modelHint'),
              options: modelsFor('edit').map((model) => ({
                value: model.id,
                label: model.note ? `${model.label} · ${model.note}` : model.label,
              })),
              fallbackLabel: t('followApp'),
              value: current(['defaults', 'imageEdit', 'model']),
              disabled,
              onChange: (next) => change(['defaults', 'imageEdit', 'model'], next),
            }),
            h(TextField, {
              id: 'bba-edit-customModel',
              label: t('customModel'),
              hint: t('customModelHint'),
              value: current(['defaults', 'imageEdit', 'customModel']),
              disabled,
              onChange: (next) => change(['defaults', 'imageEdit', 'customModel'], next),
            }),
            h(SizeField, {
              id: 'bba-edit-size',
              label: t('resolution'),
              hint: t('editResolutionHint'),
              value: imageSizeValue('imageEdit'),
              model: imageModelOf('imageEdit'),
              disabled,
              fallbackLabel: t('followReference'),
              onChange: (width, height) => {
                change(['defaults', 'imageEdit', 'width'], width)
                change(['defaults', 'imageEdit', 'height'], height)
              },
            }))),

        h('div', { className: 'dsh-bba-group' },
          h('h3', { className: 'dsh-bba-groupTitle' }, t('audio')),
          h('div', { className: 'dsh-bba-grid' },
            h(SelectField, {
              id: 'bba-audio-voiceMode',
              label: t('voiceMode'),
              options: [
                { value: 'design', label: t('voiceModeDesign') },
                { value: 'clone', label: t('voiceModeClone') },
              ],
              fallbackLabel: t('followDefault'),
              value: current(['defaults', 'audio', 'voiceMode']),
              disabled,
              onChange: (next) => change(['defaults', 'audio', 'voiceMode'], next),
            }),
            h(SelectField, {
              id: 'bba-audio-voiceProfile',
              label: t('voiceProfile'),
              hint: t('voiceProfileHint'),
              options: CATALOG.voices.map((voice) => ({
                value: voice.id,
                label: `${voice.label} · ${voice.hint}`,
              })),
              fallbackLabel: t('followAppVoice'),
              value: current(['defaults', 'audio', 'voiceProfile']),
              disabled,
              onChange: (next) => change(['defaults', 'audio', 'voiceProfile'], next),
            }),
            h(NumberField, {
              id: 'bba-audio-speed',
              label: t('speed'),
              hint: t('speedHint'),
              value: current(['defaults', 'audio', 'speed']),
              disabled,
              onChange: (next) => change(['defaults', 'audio', 'speed'], next),
            }),
            h(SelectField, {
              id: 'bba-audio-language',
              label: t('language'),
              options: CATALOG.languages.map((language) => ({
                value: language.id,
                label: language.label,
              })),
              fallbackLabel: t('followDefault'),
              value: current(['defaults', 'audio', 'language']),
              disabled,
              onChange: (next) => change(['defaults', 'audio', 'language'], next),
            }))),

        h('div', { className: 'dsh-bba-group' },
          h('h3', { className: 'dsh-bba-groupTitle' }, t('gates')),
          h('div', { className: 'dsh-bba-grid' },
            h(CheckField, {
              id: 'bba-allowRealIntent',
              label: t('allowRealIntent'),
              hint: t('allowRealIntentHint'),
              value: current(['allowRealIntent']),
              disabled,
              onChange: (next) => change(['allowRealIntent'], next),
            }),
            h(NumberField, {
              id: 'bba-maxConcurrency',
              label: t('maxConcurrency'),
              hint: t('maxConcurrencyHint'),
              value: current(['maxConcurrency']),
              disabled,
              onChange: (next) => change(['maxConcurrency'], next),
            }),
            h(NumberField, {
              id: 'bba-dailyLimit',
              label: t('dailyLimit'),
              hint: t('dailyLimitHint'),
              value: current(['dailyLimit']),
              disabled,
              onChange: (next) => change(['dailyLimit'], next),
            }))),

        h('div', { className: 'dsh-bba-group' },
          h('h3', { className: 'dsh-bba-groupTitle' }, t('echo')),
          h('div', { className: 'dsh-bba-grid' },
            h(CheckField, {
              id: 'bba-attachImages',
              label: t('attachImages'),
              hint: t('attachImagesHint'),
              value: current(['attachImages']) !== false,
              disabled,
              onChange: (next) => change(['attachImages'], next),
            }),
            h(TextField, {
              id: 'bba-mediaRoots',
              label: t('mediaRoots'),
              hint: t('mediaRootsHint'),
              value: Array.isArray(current(['mediaRoots'])) ? current(['mediaRoots']).join(', ') : '',
              disabled,
              onChange: (next) => change(['mediaRoots'], String(next).split(/[\n,]+/).map((item) => item.trim()).filter(Boolean)),
            }))),

        h('div', { className: 'dsh-bba-actions' },
          h('button', {
            type: 'button',
            className: 'dsh-bba-button dsh-bba-primary',
            disabled: busy || !writable,
            onClick: save,
          }, busy ? t('saving') : t('save'))),
        status && h('p', { className: 'dsh-bba-success', role: 'status' }, status),
        error && h('p', { className: 'dsh-bba-error', role: 'alert' }, error))
    }

    /**
     * 从一个任务查询结果里取出状态、路径、错误与原图附件。
     * @param block - ToolResultNode（result 阶段）
     * @returns 解析后的任务视图数据
     */
    function jobViewOf(block) {
      const content = Array.isArray(block?.content) ? block.content : []
      const images = content.filter((part) => part && part.type === 'image' && part.attachment)
      let value = null
      let rawText = ''
      for (const part of content) {
        if (!part || part.type !== 'text' || typeof part.text !== 'string') continue
        rawText = rawText ? `${rawText}\n${part.text}` : part.text
        if (value) continue
        try {
          const parsed = JSON.parse(part.text)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed
        } catch {
          // 不是 JSON 的文本照原样展示。
        }
      }
      return { value: value ?? {}, images, rawText }
    }

    /**
     * 读取一个已入库图片的显示 URL（Gateway 授权；失败回退为文字）。
     * @param props - 附件、加载器、翻译
     * @returns 图片元素或状态文字
     */
    function DurableImage({ attachment, loadImage, t }) {
      const peeked = React.useMemo(() => {
        try {
          return typeof loadImage?.peek === 'function' ? loadImage.peek(attachment) : undefined
        } catch {
          return undefined
        }
      }, [attachment, loadImage])
      const [url, setUrl] = React.useState(peeked)
      const [failed, setFailed] = React.useState(false)
      React.useEffect(() => {
        let alive = true
        if (url) return () => { alive = false }
        if (typeof loadImage !== 'function') {
          setFailed(true)
          return () => { alive = false }
        }
        Promise.resolve(loadImage(attachment))
          .then((next) => {
            if (!alive) return
            if (next) setUrl(next)
            else setFailed(true)
          })
          .catch(() => {
            if (alive) setFailed(true)
          })
        return () => { alive = false }
      }, [attachment, loadImage, url])
      if (failed) return h('span', { className: 'dsh-bba-tool-image-state' }, t('imageFailed'))
      if (!url) return h('span', { className: 'dsh-bba-tool-image-state' }, t('imageLoading'))
      return h('a', {
        className: 'dsh-bba-tool-image-link',
        href: url,
        target: '_blank',
        rel: 'noreferrer',
        title: t('openImage'),
      }, h('img', {
        className: 'dsh-bba-tool-image',
        src: url,
        alt: t('openImage'),
        loading: 'lazy',
      }))
    }

    /**
     * bba_job_status / bba_job_wait 的聊天卡片：状态、进度、产物路径，以及直接回显的图片。
     *
     * 图片来自 Host 写入 DSH 附件的 image 块；这里用 owner 给的 help 加载 URL，
     * 不拼路径、不走本地协议，历史重放同样能显示。
     * @param props - Tool view 的 owner props（phase/block/loadImage…）
     * @returns 卡片元素
     */
    function BbaJobRow(props) {
      const t = typeof props.t === 'function' ? props.t : (text) => text
      const { phase, block, loadImage, toolName } = props
      const jobIdFromArgs = React.useMemo(() => {
        try {
          const args = block && typeof block.argsRaw === 'string' ? JSON.parse(block.argsRaw) : null
          return args && typeof args.jobId === 'string' ? args.jobId : ''
        } catch {
          return ''
        }
      }, [block])

      if (phase === 'preparing') {
        return h('div', { className: 'dsh-bba-tool', 'data-od-id': 'bba-tool-preparing' },
          h('div', { className: 'dsh-bba-tool-head' },
            h('span', { className: 'dsh-bba-tool-title' }, t('toolJob')),
            h('span', { className: 'dsh-bba-tool-text' }, t('toolPreparing'))))
      }
      if (phase === 'start') {
        return h('div', { className: 'dsh-bba-tool', 'data-od-id': 'bba-tool-start' },
          h('div', { className: 'dsh-bba-tool-head' },
            h('span', { className: 'dsh-bba-tool-title' }, t('toolJob')),
            h('span', { className: 'dsh-bba-tool-text' }, t('toolWaiting')),
            jobIdFromArgs && h('span', { className: 'dsh-bba-tool-id' }, jobIdFromArgs)))
      }

      const { value, images, rawText } = jobViewOf(block)
      const status = typeof value.status === 'string' ? value.status : 'unknown'
      const progress = typeof value.progress === 'number' ? Math.max(0, Math.min(1, value.progress)) : null
      const jobId = typeof value.jobId === 'string' ? value.jobId : jobIdFromArgs
      const error = typeof value.error === 'string' && value.error.length > 0
        ? value.error
        : block?.isError
          ? (rawText || t('status.failed'))
          : ''
      const imageError = typeof value.imageError === 'string' ? value.imageError : ''

      return h('div', {
        className: 'dsh-bba-tool',
        'data-od-id': `bba-tool-${jobId || toolName || 'job'}`,
      },
      h('div', { className: 'dsh-bba-tool-head' },
        h('span', { className: 'dsh-bba-tool-title' }, t('toolJob')),
        h('span', { className: `dsh-bba-tool-badge ${status}` },
          t(`status.${status}`) === `status.${status}` ? t('status.unknown') : t(`status.${status}`)),
        jobId && h('span', { className: 'dsh-bba-tool-id', title: jobId }, jobId)),
      status === 'running' && progress !== null
        ? h('div', { className: 'dsh-bba-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(progress * 100) },
          h('i', { style: { width: `${Math.max(2, Math.round(progress * 100))}%` } }))
        : null,
      typeof value.stage === 'string' && value.stage.length > 0 && status !== 'succeeded'
        ? h('p', { className: 'dsh-bba-tool-text' }, value.stage)
        : null,
      images.map((part, index) => h(DurableImage, {
        key: `${jobId || 'job'}-${index}`,
        attachment: part.attachment,
        loadImage,
        t,
      })),
      imageError ? h('p', { className: 'dsh-bba-tool-text' }, imageError) : null,
      error ? h('p', { className: 'dsh-bba-tool-error' }, error) : null,
      typeof value.resultPath === 'string' && value.resultPath.length > 0
        ? h('div', null,
          h('div', { className: 'dsh-bba-tool-text' }, t('jobPath')),
          h('div', { className: 'dsh-bba-tool-path', title: value.resultPath }, value.resultPath))
        : null,
      typeof value.next === 'string' && value.next.length > 0 && !block?.isError
        ? h('p', { className: 'dsh-bba-tool-text' }, value.next)
        : null)
    }

    /** 注册聊天回显的查询工具名（提交工具的结果只是入队回执，不挂视图）。 */
    const JOB_VIEW_KEYS = ['bba_job_status', 'bba_job_wait']

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'bigbotart: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: ENTRY_ID, order: 63,
          label: () => t('nav'), locale: NS,
          inject: () => ({ form: ctx.configForms.get(ENTRY_ID), t }),
        }, BigBotArtSection))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: ENTRY_ID, locale: NS,
        }, BridgeIcon))
        // 聊天回显：查询结果的图片由 Host 写成 DSH 附件，这里用授权 loader 直接显示。
        ctx.slots.inject('tool.call.toolview', () => JOB_VIEW_KEYS.map((key) => ctx.slots.register({
          name: 'tool.call.toolview', key, locale: NS,
        }, BbaJobRow)))
      },
    }
  },
})
