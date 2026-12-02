import { z } from 'zod';

// Avoid probing Function("") under strict browser Content-Security-Policy (no 'unsafe-eval').
z.config({ jitless: true });

export const ToolDomainSchema = z.enum([
  'pdf',
  'docs',
  'spreadsheets',
  'video',
  'audio',
  'images',
  'archives',
  'ebooks',
  'fonts',
  'dev-text',
  'ai',
]);
export type ToolDomain = z.infer<typeof ToolDomainSchema>;

export const EngineTargetSchema = z.enum(['wasm-worker', 'cloud-queue', 'hybrid']);
export type EngineTarget = z.infer<typeof EngineTargetSchema>;

export const InteractiveModeSchema = z.enum([
  'standard',
  'pdf-pages',
  'sql-query',
  'audio-waveform',
  'video-timeline',
]);
export type InteractiveMode = z.infer<typeof InteractiveModeSchema>;

export const ToolTierSchema = z.enum(['core', 'beta']);
export type ToolTier = z.infer<typeof ToolTierSchema>;

export const ParameterFieldSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('slider'),
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    defaultValue: z.number(),
    min: z.number(),
    max: z.number(),
    step: z.number().positive(),
    unit: z.string().optional(),
  }),
  z.object({
    type: z.literal('toggle'),
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    defaultValue: z.boolean(),
  }),
  z.object({
    type: z.literal('select'),
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    defaultValue: z.string(),
    options: z.array(z.object({ value: z.string(), label: z.string() })).min(1),
  }),
  z.object({
    type: z.literal('text'),
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    defaultValue: z.string(),
    placeholder: z.string().optional(),
  }),
  z.object({
    type: z.literal('textarea'),
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    defaultValue: z.string(),
    placeholder: z.string().optional(),
    rows: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal('range'),
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    defaultValue: z.string(),
    placeholder: z.string().optional(),
  }),
]);
export type ParameterField = z.infer<typeof ParameterFieldSchema>;

export const ToolConfigSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/, 'Tool id must be kebab-case alphanumeric'),
    name: z.string().min(1),
    description: z.string().min(1),
    keywords: z.array(z.string()).default([]),
    domain: ToolDomainSchema,
    acceptedInputs: z.array(z.string().min(1)).min(1),
    outputFormats: z.array(z.string().min(1)).min(1),
    supportsRawTextInput: z.boolean().default(false),
    interactiveMode: InteractiveModeSchema.default('standard'),
    inputSlots: z
      .object({
        min: z.number().int().positive(),
        max: z.number().int().positive(),
        labels: z.array(z.string()).optional(),
      })
      .default({ min: 1, max: 10 }),
    parameterSchema: z.array(ParameterFieldSchema),
    engineTarget: EngineTargetSchema,
    tier: ToolTierSchema.optional(),
    ctaLabel: z.string().min(1).default('Run tool'),
    cloudFallbackThresholdMB: z.object({
      mobile: z.number().nonnegative(),
      desktop: z.number().nonnegative(),
    }),
  })
  .refine((cfg) => cfg.inputSlots.max >= cfg.inputSlots.min, {
    message: 'inputSlots.max must be greater than or equal to inputSlots.min',
    path: ['inputSlots', 'max'],
  });

export type ToolConfig = z.infer<typeof ToolConfigSchema>;

export function resolveToolTier(config: Pick<ToolConfig, 'tier'>): ToolTier {
  return config.tier ?? 'beta';
}

export interface PrivacyStatus {
  mode: 'local' | 'cloud';
  label: string;
}

export function resolvePrivacyStatus(
  config: Pick<ToolConfig, 'engineTarget' | 'cloudFallbackThresholdMB'>,
  totalBytes = 0,
  isMobile = false,
): PrivacyStatus {
  if (config.engineTarget === 'cloud-queue') {
    return {
      mode: 'cloud',
      label: 'Encrypted cloud conversion (auto-deleted in 60m)',
    };
  }

  if (config.engineTarget === 'hybrid') {
    const thresholdMB = isMobile
      ? config.cloudFallbackThresholdMB.mobile
      : config.cloudFallbackThresholdMB.desktop;
    if (totalBytes > thresholdMB * 1024 * 1024) {
      return {
        mode: 'cloud',
        label: 'Encrypted cloud conversion (auto-deleted in 60m)',
      };
    }
  }

  return {
    mode: 'local',
    label: 'Processed locally on your device',
  };
}

export function buildDefaultParams(config: Pick<ToolConfig, 'parameterSchema'>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const field of config.parameterSchema) {
    defaults[field.key] = field.defaultValue;
  }
  return defaults;
}
