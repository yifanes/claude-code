/** 返回问题预览渲染格式（Markdown/HTML）或未配置；与宿主 `getQuestionPreviewFormat` 一致。 */
export type getQuestionPreviewFormat =
  typeof import('src/bootstrap/state.js').getQuestionPreviewFormat
