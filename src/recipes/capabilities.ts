import type { Evidence } from "../capabilities.js"

// Active operations can be identified even when a short request does not
// resemble a whole example. Keep these independent of recipe IDs and scores.
type Operation = [kit: string, reason: string, intent: RegExp, except?: RegExp]
const operations: Operation[] = [
  ["arkdata", "store structured data across sessions",
    /\b(?:persist(?:ent|ing|ed)? (?:[\w-]+ ){0,4}(?:data|records?|state|preferences|metadata|history|updates?|tasks?|dates?|identifiers?|summaries|steps|track|location)|(?:in|to|from|into|up|read|query|update) (?:the |an? )?(?:local )?database|read local data|local database records?|(?:fetch|read|receive) (?:remote )?data\b.{0,24}\bpersist it)\b|持久化(?:数据|记录|状态|历史)|(?:读写|读取|查询|写入|存入|保存到)(?:本地)?数据库/i,
    /\b(?:cloud database|remote database|database (?:schema|migration script)|persistent notification|persist (?:the )?(?:image|audio|video) file|in memory only)\b/i],
  ["ipc-kit", "send data or commands across process boundaries",
    /\b(?:ipc|cross[- ]process|inter[- ]?process|between processes|(?:to|from) another process)\b|跨进程|进程间通信/i],
  ["ime-kit", "implement an input method",
    /\b(?:custom keyboard|input method (?:extension|keyboard)|implement (?:a |an )?(?:custom )?input method)\b|自定义(?:输入法|键盘)|输入法扩展/i],
  ["form-kit", "update a service widget",
    /\b(?:service (?:card|widget)|home[- ]screen (?:card|widget)|(?:music|playback|data) widget|(?:populate|update|refresh|build|create) (?:the |an? )?(?:\w+ ){0,2}widget|background (?:music|task)\b.{0,70}\b(?:for|on) (?:the |a )?widget|widget\b.{0,60}\bbackground (?:music|task))\b|更新桌面卡片|卡片扩展/i,
    /\b(?:existing widget|in[- ]app widget|widget class|widget tests?)\b/i],
  ["background-tasks-kit", "schedule or run work outside the foreground",
    /\b(?:(?:continuous|scheduled|deferred|long[- ]running) (?:background )?tasks?|background (?:task|execution|music playback|playback|music player))\b|后台(?:任务|播放)|长时任务|短时任务/i,
    /\b(?:background task (?:title|label|name)|background thread)\b/i],
  ["sensor-service-kit", "measure steps or movement from a device sensor",
    /\b(?:pedometer|step counter sensor|step detection sensor|accelerometer readings)\b|计步传感器|读取加速度|步数传感器/i],
  ["avsession-kit", "expose playback through system media controls",
    /\b(?:avsession|media session commands?|system media controls)\b|系统媒体控件|媒体会话/i],
  ["media-kit", "synchronize player state",
    /\bplayback state\b/i, /\b(?:supplied|existing|caller.provided|fake|mock)\b.{0,20}\bplayback state/i],
  ["image-kit", "prepare a decoded image",
    /\b(?:add|create|generate|produce|get|obtain) (?:a |an |the )?decoded (?:\w+ ){0,2}(?:image|bitmap|photo|thumbnail)\b/i,
    /\b(?:already|supplied|provided|existing|caller|passed in)\b/i],
  ["network-kit", "transfer a file over the network",
    /\b(?:publish|transfer|send|receive|download|upload|fetch)\b.{0,38}\b(?:network file|file over https?)\b/i],
  ["media-kit", "operate audio or video playback",
    /\b(?:music playback|background music player|(?:pause|resume|seek|control|start) (?:the )?(?:current )?(?:audio|video|track|playback)|playback (?:widget|controls?)|(?:music widget|player)\b.{0,30}\bplay controls)\b|控制(?:音频|视频|音乐)播放|音乐播放控件/i,
    /\b(?:playback history|mock playback|sample playback)\b/i],
  ["media-library-kit", "manage assets in the media library",
    /\b(?:gallery albums?|(?:add|save|write|insert|query|read|list)\b[^.?!]{0,60}\b(?:media library|photo album))\b|(?:写入|保存到|查询)(?:系统)?相册/i],
  ["core-speech-kit", "recognize spoken input",
    /\b(?:speech recognition|speech[- ]to[- ]text|transcribe (?:the |a |an )?(?:voice|speech|spoken|audio))\b|语音转写/i],
  ["core-file-kit", "access file contents",
    /\b(?:sandbox (?:folder|file)|(?:read|write|open|archive|backup|back up|load|export|copy|download) (?:the |an? |to |from |local |text |image |html |remote |supplied |resulting ){0,4}files?|read\b.{0,32}\bfrom (?:an? |the )?(?:image |text |local )?file|(?:exporting|export)\b.{0,36}\bto (?:a |the )?file|write (?:an? )?(?:png|jpeg) file)\b|(?:备份|归档|读写)(?:本地|沙箱)?文件/i,
    /\b(?:source|code|project|configuration|existing|mock|file tools|file paths?|file names?|already (?:loaded|supplied|provided))\b|源码|源文件|配置文件/i],
  ["app-linking-kit", "resolve verified inbound app links",
    /\b(?:app linking|verified (?:https )?app links?|https app links?)\b|应用链接|验证域名关联/i],
  ["ability-kit", "handle an incoming application link",
    /\b(?:handle|receive|process) (?:incoming )?(?:https |verified )?app links?\b|接收应用链接/i],
  ["arkui", "render native components or embed a browser in the page",
    /\b(?:embed|host|add) (?:an? |the )?webview\b.{0,32}\barkui\b|(?:在|用)\s*ArkUI\s*(?:页面|界面).{0,12}(?:显示|渲染|展示)/i],
  ["image-kit", "read image metadata or transform image data",
    /\b(?:(?:read|change|edit|update) (?:image )?exif|edit (?:the |a |an )?(?:image|photo))\b|(?:读取|修改)(?:图像|图片|照片)?\s*EXIF/i],
  ["distributed-service-kit", "coordinate applications across devices",
    /\b(?:sync|synchronize|coordinate|collaborate|continue|transfer)\b.{0,55}\b(?:across|between) devices\b|多设备协同|跨设备(?:同步|协同|接续)/i],
  ["notification-kit", "publish a notification",
    /\b(?:publish|post|send|cancel|dismiss) (?:the |a |an |local |new |reminder |published |localized ){0,3}notifications?\b|(?:发送|撤销|取消)(?:本地|提醒)?通知/i,
    /\b(?:remote|push|cloud) notifications?\b|云推送/i],
  ["test-kit", "author automated checks",
    /\b(?:add|write|implement|create) (?:an? )?automated (?:ui )?tests?\b|编写自动化测试/i],
  ["location-kit", "track physical position",
    /\b(?:gps location (?:updates|tracking|history)|track gps|(?:persist|store|read|query) (?:the )?(?:current )?gps location)\b|跟踪定位|定位轨迹/i],
  ["basic-services-kit", "schedule a system-managed file transfer",
    /\b(?:system (?:upload|download) manager|request\.agent\.(?:create|search|remove))\b|系统上传管理器|系统下载管理器/i],
  ["arkweb", "load or exchange data with an embedded browser",
    /\b(?:(?:embed|open|opening|load|display|return|pass|send|read|update|fetch|persist)\b.{0,65}\b(?:webview|embedded web page)|webview (?:history|browsing|navigation|loads?)|(?:from|in|inside|to) (?:the |an? )?webview)\b|嵌入浏览器|网页容器/i,
    /\b(?:above|below|beside|outside|next to|existing)\b.{0,22}\bwebview\b/i],
  ["network-kit", "check access to a network",
    /\b(?:(?:check|monitor|verify) (?:the )?network (?:access|availability|connectivity)|download (?:a |the )?remote file)\b|检测网络可用性/i],
]

export function recipeCapabilities(task: string): Evidence[] {
  const facts = new Map<string, Evidence>()
  for (const clause of task.split(/[;!?\n。！？；]|\.\s+/).slice(0, 32)) {
    for (const [kit, reason, intent, except] of operations) {
      if (!facts.has(kit) && intent.test(clause) && !except?.test(clause)) facts.set(kit, { kit, reason, source: "action" })
    }
  }
  return [...facts.values()]
}
