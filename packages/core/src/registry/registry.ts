import { ToolConfigSchema, type ToolConfig, type ToolDomain } from './schema';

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

function specificityRank(tool: ToolConfig, mimes: string[]): number {
  const wildcardOnly = tool.acceptedInputs.every((p) => p.trim() === '*/*');
  if (wildcardOnly) return 2;
  const exactHit = mimes.some((m) =>
    tool.acceptedInputs.some((p) => p.toLowerCase().trim() === m.toLowerCase().trim()),
  );
  return exactHit ? 0 : 1;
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
      .sort((a, b) => {
        const aExactSlot = mimes.length >= a.inputSlots.min ? 0 : 1;
        const bExactSlot = mimes.length >= b.inputSlots.min ? 0 : 1;
        if (aExactSlot !== bExactSlot) return aExactSlot - bExactSlot;
        return specificityRank(a, mimes) - specificityRank(b, mimes);
      });
  }

  findDownstreamChainingTools(outputMime: string, currentToolId?: string): ToolConfig[] {
    return this.listAll()
      .filter((tool) => {
        if (!isMimeAccepted(tool.acceptedInputs, outputMime)) return false;
        return tool.id !== currentToolId || tool.id === 'data-formatter';
      })
      .sort((a, b) => specificityRank(a, [outputMime]) - specificityRank(b, [outputMime]));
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
