import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Workflows & Batch Studio',
  description:
    'Resize image batches, chain multi-step file conversions, and save reusable private workflows on your device.',
};

export default function WorkflowsLayout({ children }: { children: ReactNode }) {
  return children;
}
