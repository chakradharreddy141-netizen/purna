import { defaultRegistry } from '@purna/core';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { WorkspaceClientBoundary } from '@/components/workspace-client-boundary';

export function generateStaticParams() {
  return defaultRegistry.listAll().map((tool) => ({ id: tool.id }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const tool = defaultRegistry.getById(id);
  if (!tool) {
    return { title: 'Tool Not Found' };
  }
  return {
    title: tool.name,
    description: tool.description,
    openGraph: {
      title: `${tool.name} · Purna`,
      description: tool.description,
    },
  };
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
