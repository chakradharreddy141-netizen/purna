import type { ScratchStorage } from '../../storage/opfs';
import { createDomainEngineApi, type LocalToolHandler } from '../../tools/runner';
import {
  htmlToMarkdown,
  runDocxCompare,
  runDocxConvert,
  runDocxExtractAssets,
  runDocxInspector,
  runDocxMerge,
  runDocxMetadataSanitize,
  runDocxSplit,
  runDocxToPdf,
  runHtmlToMarkdown,
  runMarkdownHtmlPdf,
  runMarkdownToDocx,
} from './docx-ops';
import { runEmlIcsToolkit, runOdtRtfToolkit, runPptxToolkit } from './office-comm-ops';

export {
  htmlToMarkdown,
  runDocxCompare,
  runDocxConvert,
  runDocxExtractAssets,
  runDocxInspector,
  runDocxMerge,
  runDocxMetadataSanitize,
  runDocxSplit,
  runDocxToPdf,
  runEmlIcsToolkit,
  runHtmlToMarkdown,
  runMarkdownHtmlPdf,
  runMarkdownToDocx,
  runOdtRtfToolkit,
  runPptxToolkit,
};

export const DOCS_HANDLERS: Record<string, LocalToolHandler> = {
  'docx-convert': runDocxConvert,
  'markdown-to-docx': runMarkdownToDocx,
  'html-to-markdown': runHtmlToMarkdown,
  'docx-inspector': runDocxInspector,
  'docx-extract-assets': runDocxExtractAssets,
  'docx-metadata-sanitize': runDocxMetadataSanitize,
  'docx-merge': runDocxMerge,
  'docx-split': runDocxSplit,
  'docx-compare': runDocxCompare,
  'docx-to-pdf': runDocxToPdf,
  'markdown-html-pdf': runMarkdownHtmlPdf,
  'pptx-toolkit': runPptxToolkit,
  'odt-rtf-toolkit': runOdtRtfToolkit,
  'eml-ics-toolkit': runEmlIcsToolkit,
};

export function createDocsEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(DOCS_HANDLERS, scratch);
}
