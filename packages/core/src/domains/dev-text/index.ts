import type { ScratchStorage } from '../../storage/opfs';
import { runChecksumVerifier } from '../../tools/checksum-verifier';
import { runDataFormatter } from '../../tools/data-formatter';
import { createDomainEngineApi, type LocalToolHandler } from '../../tools/runner';
import { runTextDiff } from '../../tools/text-diff';
import {
  runCryptoCipherStudio,
  runEncodingCascade,
  runHarNetworkInspector,
  runJsonSchemaCodegen,
  runJwtTokenInspector,
  runRegexIocExtractor,
  runSqlCodeFormatter,
  runX509CertInspector,
} from './crypto-security';

export const DEV_TEXT_HANDLERS: Record<string, LocalToolHandler> = {
  'data-formatter': runDataFormatter,
  'checksum-verifier': runChecksumVerifier,
  'text-diff': runTextDiff,
  'encoding-cascade': runEncodingCascade,
  'jwt-token-inspector': runJwtTokenInspector,
  'crypto-cipher-studio': runCryptoCipherStudio,
  'x509-cert-inspector': runX509CertInspector,
  'regex-ioc-extractor': runRegexIocExtractor,
  'sql-code-formatter': runSqlCodeFormatter,
  'har-network-inspector': runHarNetworkInspector,
  'json-schema-codegen': runJsonSchemaCodegen,
};

export function createDevTextEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(DEV_TEXT_HANDLERS, scratch);
}
