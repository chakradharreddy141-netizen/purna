'use client';

import { SerwistProvider } from '@serwist/turbopack/react';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { CommandPalette } from '@/components/command-palette';
import { PipeProvider } from '@/lib/pipe-store';

export function PwaProvider({ children }: { children: ReactNode }) {
  return (
    <SerwistProvider swUrl="/serwist/sw.js" reloadOnOnline={false}>
      <PipeProvider>
        <AppShell>{children}</AppShell>
        <CommandPalette />
      </PipeProvider>
    </SerwistProvider>
  );
}
