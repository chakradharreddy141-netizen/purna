'use client';

import type { ToolConfig } from '@purna/core';
import { ToolWorkspace } from '@/components/tool-workspace';
import { usePipeStore } from '@/lib/pipe-store';

export function WorkspaceClientBoundary({ tool }: { tool: ToolConfig }) {
  const { pipeNonce } = usePipeStore();
  return <ToolWorkspace key={`${tool.id}-${pipeNonce}`} tool={tool} />;
}
