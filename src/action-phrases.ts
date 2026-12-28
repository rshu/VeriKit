// Bind an action to a short, typed object. "Copy a task" can mean duplicate
// a record, and "copy the text file" is a file operation.
const TEXT = /(?:(?:the|this|my) )?(?:(?:currently )?(?:selected|highlighted|plain|current) )?(?:text|(?:task|todo|to-do|item) (?:title|name|text)|selection)\b(?! (?:files?|fields?|inputs?|labels?|strings?|content|resources?|messages?|boxes?|buffers?|to|into|onto|over|via|between|across|with)\b)/.source
const ZH_TEXT = /(?:当前|已)?(?:选中|选取|选择|高亮)?的?(?:这段|一段)?(?:文字|文本|(?:待办(?:事项)?|任务|条目)的?(?:标题|名称|内容))(?!文件|框|标签|资源|输入框|到|给|至|放入|存入|写入)/.source
const COPY = String.raw`cop(?:y|ies|ying)`
const SHARE = String.raw`shar(?:e|es|ing)`
const ACTION = `(?:${COPY}|${SHARE})`
const ZH_ACTION = /(?:复制|拷贝|分享|转发)/.source
const SHARED_TEXT = new RegExp(String.raw`\b(${ACTION})( (?:or|and) (?:to )?${ACTION} )(${TEXT})`, "gi")
const SHARED_ZH_TEXT = new RegExp(`(${ZH_ACTION})((?:或(?:者)?|还是|和|并)${ZH_ACTION})(${ZH_TEXT})`, "g")
const TEXT_PRONOUN = new RegExp(String.raw`\b(${ACTION} (${TEXT}),? (?:or|and) (?:to )?${ACTION}) it\b`, "gi")
const ZH_TEXT_PRONOUN = new RegExp(`(${ZH_ACTION}(${ZH_TEXT})[，,]?(?:或(?:者)?|还是|和|并)${ZH_ACTION})它?(?=[。，！？；]|$)`, "g")

// Resolve elided objects before splitting decisions into separate branches.
// Preserve the user's actual words for retrieval, feedback and exclusions.
export function expandSharedObjects(text: string) {
  return text.replace(SHARED_TEXT, "$1 $3$2$3").replace(SHARED_ZH_TEXT, "$1$3$2$3")
    .replace(TEXT_PRONOUN, "$1 $2").replace(ZH_TEXT_PRONOUN, "$1$2")
    .replace(/\b((?:photos?|pictures?|images?)\b[^,;.!?\n]{0,35}?\b(?:or|and) (?:to )?(?:take|snap|shoot|capture)) (?:a new )?one\b/gi, "$1 a photo")
    .replace(/((?:图库|相册|照片|图片|相片)[^，。！？；]{0,16}(?:或(?:者)?|还是)(?:现场|直接|再)?拍一张)(?!照片|相片)/g, "$1照片")
}

function actionOnText(verb: string, zhVerb: string) {
  return new RegExp(String.raw`\b${verb} (?:button for )?${TEXT}|${zhVerb}${ZH_TEXT}|${ZH_TEXT}(?:一键)?${zhVerb}(?:按钮|功能|(?=[，。！？；]|$))`, "i")
}

export const COPY_TEXT = actionOnText(COPY, "(?:复制|拷贝)")
export const SHARE_TEXT = actionOnText(SHARE, "(?:分享|转发)")
export const TEXT_TRANSFER_EXCLUSION = /\b(?:locali[sz]e|translate|rename|wording|marketing copy|label(?:led|ed)?|caption|(?:disable|enable|hide|restyle)\b.{0,28}\bbutton)\b|翻译|本地化|重命名|文案|(?:禁用|隐藏|启用).{0,10}按钮/i
export const INTERNAL_SHARING = /\bshar(?:e|es|ing) (?:the )?(?:selected )?(?:text|selection|data) (?:with|between|across|to) (?:the |two )?(?:\w+ ){0,2}(?:components?|pages?|views?|view models?|functions?|threads?|modules?)\b/i
