import { CLOUD_TOOL_QUEUES } from '../registry/catalog/cloud-pro-catalog';
import type { ToolConfig } from '../registry/schema';

export interface DeviceTelemetry {
  isMobile: boolean;
  deviceMemoryGB: number | null;
  hardwareConcurrency: number | null;
  crossOriginIsolated: boolean;
}

export interface GuardrailDecision {
  exceedsRecommendedLimit: boolean;
  thresholdMB: number;
  totalBytes: number;
  totalMB: number;
  canOverrideLocally: boolean;
  recommendedMode: 'local' | 'override-available' | 'cloud-recommended';
  reason: string;
}

/** Read device hardware telemetry safely in browser or Node test environments. */
export function detectDeviceTelemetry(): DeviceTelemetry {
  if (typeof navigator === 'undefined') {
    return {
      isMobile: false,
      deviceMemoryGB: 8,
      hardwareConcurrency: 4,
      crossOriginIsolated: typeof globalThis.crossOriginIsolated === 'boolean' ? globalThis.crossOriginIsolated : false,
    };
  }

  const ua = navigator.userAgent || '';
  const navExt = navigator as Navigator & {
    deviceMemory?: number;
    userAgentData?: { mobile?: boolean };
  };
  const isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const uaMobile = navExt.userAgentData?.mobile === true;
  const hasMatchMedia = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  const isCoarseOnly =
    hasMatchMedia &&
    Boolean(window.matchMedia('(pointer: coarse)')?.matches) &&
    !window.matchMedia('(any-pointer: fine)')?.matches;
  const isSmallPhysicalScreen =
    typeof window !== 'undefined' &&
    typeof window.screen?.width === 'number' &&
    typeof window.screen?.height === 'number' &&
    Math.min(window.screen.width, window.screen.height) <= 768;
  const mem = navExt.deviceMemory;

  return {
    isMobile: isMobileUa || uaMobile || (isCoarseOnly && isSmallPhysicalScreen),
    deviceMemoryGB: typeof mem === 'number' && Number.isFinite(mem) ? mem : null,
    hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : null,
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
  };
}

/**
 * Evaluate whether local in-browser Wasm processing is within safe RAM bounds
 * for the active device, or whether desktop override / cloud fallback applies.
 */
export function evaluateLocalGuardrail(
  config: Pick<ToolConfig, 'engineTarget' | 'cloudFallbackThresholdMB'> & { id?: string },
  totalBytes: number,
  forceLocalOverride = false,
  telemetry: DeviceTelemetry = detectDeviceTelemetry(),
): GuardrailDecision {
  const safeBytes = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;
  const thresholdMB = telemetry.isMobile
    ? config.cloudFallbackThresholdMB.mobile
    : config.cloudFallbackThresholdMB.desktop;
  const totalMB = Number((safeBytes / (1024 * 1024)).toFixed(2));
  const exceeds = safeBytes > thresholdMB * 1024 * 1024;
  const lowRamDevice = telemetry.deviceMemoryGB !== null && telemetry.deviceMemoryGB < 4;
  const hasCloudFallback =
    config.engineTarget === 'cloud-queue' ||
    (config.engineTarget === 'hybrid' && (!config.id || Boolean(CLOUD_TOOL_QUEUES[config.id])));
  const canOverrideLocally = hasCloudFallback && !telemetry.isMobile && !lowRamDevice;

  if (config.engineTarget === 'cloud-queue') {
    return {
      exceedsRecommendedLimit: true,
      thresholdMB,
      totalBytes: safeBytes,
      totalMB,
      canOverrideLocally: false,
      recommendedMode: 'cloud-recommended',
      reason: 'This tool routes execution through the ephemeral cloud worker queue (auto-deleted in 60m).',
    };
  }

  if (!exceeds) {
    return {
      exceedsRecommendedLimit: false,
      thresholdMB,
      totalBytes: safeBytes,
      totalMB,
      canOverrideLocally: true,
      recommendedMode: 'local',
      reason: `Within safe local device memory ceiling (${totalMB} MB / ${thresholdMB} MB limit).`,
    };
  }

  if (!hasCloudFallback) {
    return {
      exceedsRecommendedLimit: true,
      thresholdMB,
      totalBytes: safeBytes,
      totalMB,
      canOverrideLocally: false,
      recommendedMode: 'local',
      reason: `Input size (${totalMB} MB) exceeds the ${thresholdMB} MB local browser target; this tool runs exclusively on-device in Wasm and may require substantial memory.`,
    };
  }

  if (forceLocalOverride && canOverrideLocally) {
    return {
      exceedsRecommendedLimit: true,
      thresholdMB,
      totalBytes: safeBytes,
      totalMB,
      canOverrideLocally: true,
      recommendedMode: 'local',
      reason: `Desktop override active (${totalMB} MB exceeds ${thresholdMB} MB target); running locally in Wasm.`,
    };
  }

  if (canOverrideLocally) {
    return {
      exceedsRecommendedLimit: true,
      thresholdMB,
      totalBytes: safeBytes,
      totalMB,
      canOverrideLocally: true,
      recommendedMode: 'override-available',
      reason: `Input size (${totalMB} MB) exceeds the recommended ${thresholdMB} MB local browser target. Cloud fallback is recommended, or you can force local execution on desktop.`,
    };
  }

  return {
    exceedsRecommendedLimit: true,
    thresholdMB,
    totalBytes: safeBytes,
    totalMB,
    canOverrideLocally: false,
    recommendedMode: 'cloud-recommended',
    reason: `Input size (${totalMB} MB) exceeds the ${thresholdMB} MB ${telemetry.isMobile ? 'mobile' : 'low-RAM'} browser safety ceiling to prevent tab OOM crashes.`,
  };
}
