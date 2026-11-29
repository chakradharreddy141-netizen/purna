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
  const isSmallScreen = typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= 768;
  const isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;

  return {
    isMobile: isMobileUa || isSmallScreen,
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
  config: Pick<ToolConfig, 'engineTarget' | 'cloudFallbackThresholdMB'>,
  totalBytes: number,
  forceLocalOverride = false,
  telemetry: DeviceTelemetry = detectDeviceTelemetry(),
): GuardrailDecision {
  const thresholdMB = telemetry.isMobile
    ? config.cloudFallbackThresholdMB.mobile
    : config.cloudFallbackThresholdMB.desktop;
  const totalMB = Number((totalBytes / (1024 * 1024)).toFixed(2));
  const exceeds = totalBytes > thresholdMB * 1024 * 1024;
  const lowRamDevice = telemetry.deviceMemoryGB !== null && telemetry.deviceMemoryGB < 4;
  const canOverrideLocally = !telemetry.isMobile && !lowRamDevice;

  if (config.engineTarget === 'cloud-queue') {
    return {
      exceedsRecommendedLimit: true,
      thresholdMB,
      totalBytes,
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
      totalBytes,
      totalMB,
      canOverrideLocally: true,
      recommendedMode: 'local',
      reason: `Within safe local device memory ceiling (${totalMB} MB / ${thresholdMB} MB limit).`,
    };
  }

  if (forceLocalOverride && canOverrideLocally) {
    return {
      exceedsRecommendedLimit: true,
      thresholdMB,
      totalBytes,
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
      totalBytes,
      totalMB,
      canOverrideLocally: true,
      recommendedMode: 'override-available',
      reason: `Input size (${totalMB} MB) exceeds the recommended ${thresholdMB} MB local browser target. Cloud fallback is recommended, or you can force local execution on desktop.`,
    };
  }

  return {
    exceedsRecommendedLimit: true,
    thresholdMB,
    totalBytes,
    totalMB,
    canOverrideLocally: false,
    recommendedMode: 'cloud-recommended',
    reason: `Input size (${totalMB} MB) exceeds the ${thresholdMB} MB ${telemetry.isMobile ? 'mobile' : 'low-RAM'} browser safety ceiling to prevent tab OOM crashes.`,
  };
}
