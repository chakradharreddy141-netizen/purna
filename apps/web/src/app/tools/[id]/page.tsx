import { defaultRegistry } from '@purna/core';
import { notFound } from 'next/navigation';
import { WorkspaceClientBoundary } from '@/components/workspace-client-boundary';

export function generateStaticParams() {
  return defaultRegistry.listAll().map((tool) => ({ id: tool.id }));
}

export default async function ToolPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const tool = defaultRegistry.getById(id);
  if (!tool) {
    notFound();
  }

  return <WorkspaceClientBoundary tool={tool} />;
}
