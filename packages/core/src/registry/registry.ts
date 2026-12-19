import { resolveToolTier, ToolConfigSchema, type ToolConfig, type ToolDomain } from './schema';

export function isMimeAccepted(acceptedInputs: string[], mime: string): boolean {
  const normalized = mime.toLowerCase().trim();
  const [mimeType] = normalized.split('/');
  return acceptedInputs.some((pattern) => {
    const p = pattern.toLowerCase().trim();
    if (p === '*/*' || p === normalized) return true;
    if (p.endsWith('/*')) {
      const prefix = p.slice(0, -2);
      return prefix === mimeType;
    }
    return false;
  });
}

export function inferNaturalDomainForMime(mime: string): ToolDomain | null {
  const m = mime.toLowerCase().trim();
  if (m.startsWith('image/')) return 'images';
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  if (
    m.startsWith('font/') ||
    m.includes('font') ||
    m === 'application/vnd.ms-opentype'
  ) {
    return 'fonts';
  }
  if (
    m === 'application/epub+zip' ||
    m === 'application/x-mobipocket-ebook' ||
    m === 'application/x-cbz' ||
    m === 'application/vnd.amazon.ebook'
  ) {
    return 'ebooks';
  }
  if (
    m === 'text/csv' ||
    m === 'text/tab-separated-values' ||
    m === 'application/vnd.apache.parquet' ||
    m === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    m === 'application/vnd.ms-excel'
  ) {
    return 'spreadsheets';
  }
  if (
    m === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    m === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    m === 'application/vnd.oasis.opendocument.text' ||
    m === 'application/rtf' ||
    m === 'text/markdown' ||
    m === 'message/rfc822' ||
    m === 'text/calendar'
  ) {
    return 'docs';
  }
  if (
    m === 'application/zip' ||
    m === 'application/gzip' ||
    m === 'application/x-tar' ||
    m === 'application/x-7z-compressed' ||
    m === 'application/vnd.rar'
  ) {
    return 'archives';
  }
  if (
    m === 'application/json' ||
    m === 'application/har+json' ||
    m === 'text/yaml' ||
    m === 'application/x-yaml' ||
    m === 'application/xml' ||
    m === 'text/xml' ||
    m === 'application/toml' ||
    m === 'text/plain'
  ) {
    return 'dev-text';
  }
  if (m === 'application/x-subrip' || m === 'text/vtt') {
    return 'ai';
  }
  return null;
}

function specificityRank(tool: ToolConfig, mimes: string[]): number {
  const wildcardOnly = tool.acceptedInputs.every((p) => p.trim() === '*/*');
  if (wildcardOnly) return 2;
  const exactHit = mimes.some((m) =>
    tool.acceptedInputs.some((p) => p.toLowerCase().trim() === m.toLowerCase().trim()),
  );
  return exactHit ? 0 : 1;
}

function domainAffinityRank(tool: ToolConfig, mimes: string[]): number {
  const inferred = mimes.map(inferNaturalDomainForMime);
  const primaryDomain = inferred[0];
  if (!primaryDomain) return 1;
  const allSameDomain = inferred.every((d) => d === primaryDomain);
  if (allSameDomain && tool.domain === primaryDomain) return 0;
  if (inferred.includes(tool.domain)) return 1;
  return 2;
}

function compareToolRelevance(a: ToolConfig, b: ToolConfig, mimes: string[]): number {
  const aExactSlot = mimes.length >= a.inputSlots.min ? 0 : 1;
  const bExactSlot = mimes.length >= b.inputSlots.min ? 0 : 1;
  if (aExactSlot !== bExactSlot) return aExactSlot - bExactSlot;

  const aDomain = domainAffinityRank(a, mimes);
  const bDomain = domainAffinityRank(b, mimes);
  if (aDomain !== bDomain) return aDomain - bDomain;

  const aSpec = specificityRank(a, mimes);
  const bSpec = specificityRank(b, mimes);
  if (aSpec !== bSpec) return aSpec - bSpec;

  const aLocal = a.engineTarget === 'cloud-queue' ? 1 : 0;
  const bLocal = b.engineTarget === 'cloud-queue' ? 1 : 0;
  if (aLocal !== bLocal) return aLocal - bLocal;

  const aTier = resolveToolTier(a) === 'core' ? 0 : 1;
  const bTier = resolveToolTier(b) === 'core' ? 0 : 1;
  if (aTier !== bTier) return aTier - bTier;

  return 0;
}

export class PluginRegistry {
  private readonly tools = new Map<string, ToolConfig>();

  register(rawConfig: ToolConfig): ToolConfig {
    const parsed = ToolConfigSchema.parse(rawConfig);
    if (this.tools.has(parsed.id)) {
      throw new Error(`Duplicate tool registration for id "${parsed.id}"`);
    }
    this.tools.set(parsed.id, parsed);
    return parsed;
  }

  getById(id: string): ToolConfig | undefined {
    return this.tools.get(id);
  }

  listAll(): ToolConfig[] {
    return Array.from(this.tools.values());
  }

  listByDomain(domain: ToolDomain): ToolConfig[] {
    return this.listAll().filter((tool) => tool.domain === domain);
  }

  findCompatibleForMimes(mimes: string[]): ToolConfig[] {
    if (mimes.length === 0) return this.listAll();
    return this.listAll()
      .filter(
        (tool) =>
          mimes.length <= tool.inputSlots.max &&
          mimes.every((mime) => isMimeAccepted(tool.acceptedInputs, mime)),
      )
      .sort((a, b) => compareToolRelevance(a, b, mimes));
  }

  findDownstreamChainingTools(outputMime: string, currentToolId?: string): ToolConfig[] {
    return this.listAll()
      .filter((tool) => {
        if (!isMimeAccepted(tool.acceptedInputs, outputMime)) return false;
        return tool.id !== currentToolId || tool.id === 'data-formatter';
      })
      .sort((a, b) => compareToolRelevance(a, b, [outputMime]));
  }

  search(query: string): ToolConfig[] {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return this.listAll();
    const tokens = normalized.split(/\s+/).filter(Boolean);

    const scored = this.listAll()
      .map((tool) => {
        const haystack = [
          tool.id,
          tool.name,
          tool.description,
          tool.domain,
          ...tool.keywords,
          ...tool.acceptedInputs,
          ...tool.outputFormats,
        ]
          .join(' ')
          .toLowerCase();

        const matchesAll = tokens.every((tok) => haystack.includes(tok));
        if (!matchesAll) return null;

        let score = 0;
        if (tool.name.toLowerCase().includes(normalized)) score += 10;
        if (tool.keywords.some((k) => k.toLowerCase() === normalized)) score += 8;
        if (tool.domain.toLowerCase() === normalized) score += 5;
        return { tool, score };
      })
      .filter((entry): entry is { tool: ToolConfig; score: number } => entry !== null);

    scored.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
    return scored.map((entry) => entry.tool);
  }
}
