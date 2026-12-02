import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(testDir, '../..');

function extractScriptDirective(csp: string, name: string): string {
  const parts = csp.split(';').map((s) => s.trim());
  const match = parts.find((p) => p.startsWith(`${name} `) || p === name);
  return match ?? '';
}

describe('Purna Web Hardening, Security & Resilience', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('enforces CSP directives, WASM policy, and security headers across next.config.ts and vercel.json', async () => {
    const vercelCfg = JSON.parse(
      fs.readFileSync(path.join(webRoot, 'vercel.json'), 'utf8'),
    ) as { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };

    const vercelRootHeaders = vercelCfg.headers.find((h) => h.source === '/(.*)')?.headers ?? [];
    const vercelMap = new Map(vercelRootHeaders.map((h) => [h.key, h.value]));

    expect(vercelMap.get('X-Content-Type-Options')).toBe('nosniff');
    expect(vercelMap.get('X-Frame-Options')).toBe('DENY');
    expect(vercelMap.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(vercelMap.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(vercelMap.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains');
    expect(vercelMap.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(vercelMap.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(vercelMap.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

    const vercelWasmMap = new Map(
      (vercelCfg.headers.find((h) => h.source === '/wasm/(.*)')?.headers ?? []).map((h) => [h.key, h.value]),
    );
    const vercelWorkersMap = new Map(
      (vercelCfg.headers.find((h) => h.source === '/workers/(.*)')?.headers ?? []).map((h) => [h.key, h.value]),
    );
    const vercelSerwistMap = new Map(
      (vercelCfg.headers.find((h) => h.source === '/serwist/(.*)')?.headers ?? []).map((h) => [h.key, h.value]),
    );
    expect(vercelWasmMap.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(vercelWorkersMap.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(vercelSerwistMap.get('Cache-Control')).toContain('must-revalidate');

    const vercelCsp = vercelMap.get('Content-Security-Policy') ?? '';
    expect(vercelCsp).toContain("default-src 'self'");
    expect(vercelCsp).toContain("object-src 'none'");
    expect(vercelCsp).toContain("frame-ancestors 'none'");
    expect(vercelCsp).toContain("base-uri 'self'");
    expect(vercelCsp).toContain("worker-src 'self' blob:");
    expect(vercelCsp).toContain("img-src 'self' blob: data:");
    expect(vercelCsp).toContain("media-src 'self' blob:");
    expect(vercelCsp).toContain('connect-src');

    const vercelScriptSrc = extractScriptDirective(vercelCsp, 'script-src');
    expect(vercelScriptSrc).toContain("'self'");
    expect(vercelScriptSrc).toContain("'wasm-unsafe-eval'");
    expect(vercelScriptSrc).not.toContain("'unsafe-eval'");
    expect(vercelScriptSrc.split(/\s+/)).not.toContain('*');

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'abc12345deadbeef');
    vi.resetModules();
    const { default: nextConfig } = await import('../../next.config');
    expect(nextConfig.env?.NEXT_PUBLIC_WORKER_REV).toBe('abc12345');

    const nextHeadersList = await nextConfig.headers?.();
    const nextRoot = nextHeadersList?.find((h) => h.source === '/:path*')?.headers ?? [];
    const nextMap = new Map(nextRoot.map((h) => [h.key, h.value]));

    expect(nextMap.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(nextMap.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(nextMap.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(nextMap.get('X-Content-Type-Options')).toBe('nosniff');
    expect(nextMap.get('X-Frame-Options')).toBe('DENY');
    expect(nextMap.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(nextMap.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(nextMap.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains');

    const nextWasmMap = new Map(
      (nextHeadersList?.find((h) => h.source === '/wasm/:path*')?.headers ?? []).map((h) => [h.key, h.value]),
    );
    const nextWorkersMap = new Map(
      (nextHeadersList?.find((h) => h.source === '/workers/:path*')?.headers ?? []).map((h) => [h.key, h.value]),
    );
    const nextSerwistMap = new Map(
      (nextHeadersList?.find((h) => h.source === '/serwist/:path*')?.headers ?? []).map((h) => [h.key, h.value]),
    );
    expect(nextWasmMap.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(nextWorkersMap.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(nextSerwistMap.get('Cache-Control')).toContain('must-revalidate');

    const nextCsp = nextMap.get('Content-Security-Policy') ?? '';
    const nextScriptSrc = extractScriptDirective(nextCsp, 'script-src');
    expect(nextScriptSrc).toContain("'wasm-unsafe-eval'");
    expect(nextScriptSrc).not.toContain("'unsafe-eval'");
    expect(nextScriptSrc.split(/\s+/)).not.toContain('*');
    expect(nextCsp).toContain("object-src 'none'");
    expect(nextCsp).toContain("frame-ancestors 'none'");
  });

  it('keeps layout.tsx theme init script deterministic and PWA offline-safe', () => {
    const layoutSrc = fs.readFileSync(path.join(webRoot, 'src/app/layout.tsx'), 'utf8');
    const match = layoutSrc.match(/const THEME_INIT_SCRIPT = `([\s\S]*?)`;/);
    expect(match?.[1]).toBeTruthy();
    const digest = crypto.createHash('sha256').update(match![1]!, 'utf8').digest('base64');
    expect(`sha256-${digest}`).toBe('sha256-vzMm6ZrFejorYkNA48zXOLLkhxlWkEkVpKB3679sCZ4=');
    expect(match![1]).toContain('try{');
    expect(match![1]).toContain('catch(e)');

    const pwaSrc = fs.readFileSync(path.join(webRoot, 'src/components/pwa-provider.tsx'), 'utf8');
    expect(pwaSrc).toContain('reloadOnOnline={false}');

    const swSrc = fs.readFileSync(path.join(webRoot, 'src/app/sw.ts'), 'utf8');
    expect(swSrc).toContain("key.startsWith('purna-wasm-') && key !== WASM_CACHE_NAME");
  });

  it('classifies Safari Load failed and HTTP 502/503 as connectivity errors and ignores aborts/4xx', async () => {
    const { isConnectivityError } = await import('@/lib/cloud-fallback');

    expect(isConnectivityError(new TypeError('Load failed'))).toBe(true);
    expect(isConnectivityError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isConnectivityError(new Error('NetworkError when attempting to fetch resource.'))).toBe(true);
    expect(isConnectivityError(new Error('Presign request failed with HTTP 502'))).toBe(true);
    expect(isConnectivityError(new Error('Job enqueue failed with HTTP 503'))).toBe(true);
    expect(isConnectivityError(new Error('Could not reach Purna cloud compute API (http://localhost:8000).'))).toBe(true);

    expect(isConnectivityError(new Error('Presign request failed with HTTP 413'))).toBe(false);
    expect(isConnectivityError(new Error('Invalid input objectKey'))).toBe(false);

    const ac = new AbortController();
    ac.abort();
    expect(isConnectivityError(new TypeError('Load failed'), ac.signal)).toBe(false);
  });

  it('neutralizes CSV formula injection payloads in pdfJsonToCsvBuffer', async () => {
    const { pdfJsonToCsvBuffer, sanitizeCsvFormulaCell } = await import('@/lib/cloud-fallback');

    expect(sanitizeCsvFormulaCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(sanitizeCsvFormulaCell('+1+1')).toBe('"\'+1+1"');
    expect(sanitizeCsvFormulaCell('-2+3')).toBe('"\'-2+3"');
    expect(sanitizeCsvFormulaCell('@SUM(A1:A2)')).toBe('"\'@SUM(A1:A2)"');
    expect(sanitizeCsvFormulaCell('\tcmd')).toBe('"\'\tcmd"');
    expect(sanitizeCsvFormulaCell('\rcmd')).toBe('"\'\rcmd"');
    expect(sanitizeCsvFormulaCell('Normal invoice line')).toBe('"Normal invoice line"');

    const json = JSON.stringify({
      pages: [
        {
          page: 1,
          text: '=HYPERLINK("http://evil.example","Click")\n+SUM(A1:A5)\nSafe line',
        },
      ],
    });
    const csv = new TextDecoder().decode(new Uint8Array(pdfJsonToCsvBuffer(json)));
    expect(csv).toContain('1,1,"\'=HYPERLINK(""http://evil.example"",""Click"")"');
    expect(csv).toContain('1,2,"\'+SUM(A1:A5)"');
    expect(csv).toContain('1,3,"Safe line"');
  });

  it('blocks oversized browser fallback on low-RAM mobile devices instead of crashing the tab', async () => {
    vi.stubGlobal('window', {
      location: { hostname: 'purna.example.com' },
      innerWidth: 375,
      localStorage: {
        getItem: () => null,
      },
    });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      deviceMemory: 2,
      hardwareConcurrency: 4,
    });

    const { runCloudJobWithFallback } = await import('@/lib/cloud-fallback');
    const oversizedBytes = new ArrayBuffer(25 * 1024 * 1024);

    await expect(
      runCloudJobWithFallback({
        jobId: 'job-mobile-oom',
        toolId: 'pdf-to-office-pro',
        inputs: [
          {
            id: 'in-1',
            name: 'huge.pdf',
            mime: 'application/pdf',
            bytes: oversizedBytes,
          },
        ],
        params: { targetFormat: 'docx' },
      }),
    ).rejects.toThrow(/safety ceiling|prevent tab OOM/i);
  });

  it('handles blocked localStorage SecurityError gracefully across cloud-client and workflow-store', async () => {
    const throwingStorage = {
      getItem() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
      setItem() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    };
    vi.stubGlobal('window', {
      location: { hostname: 'app.purna.example' },
      localStorage: throwingStorage,
    });

    const { getCloudApiBase, isCloudApiConfigured } = await import('@/lib/cloud-client');
    expect(() => isCloudApiConfigured()).not.toThrow();
    expect(isCloudApiConfigured()).toBe(false);
    expect(getCloudApiBase()).toBe('http://localhost:8000');

    const { listWorkflowRecipes, saveWorkflowRecipe, deleteWorkflowRecipe } = await import(
      '@/lib/workflow-store'
    );
    await expect(listWorkflowRecipes()).resolves.toEqual([]);
    const saved = await saveWorkflowRecipe({
      id: 'wf-safe',
      name: 'Safe recipe',
      description: 'Test',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      steps: [{ id: 's1', toolId: 'data-formatter', label: 'Formatter', params: {} }],
    });
    expect(saved.id).toBe('wf-safe');
    await expect(deleteWorkflowRecipe('wf-safe')).resolves.toBeUndefined();
  });

  it('times out unresponsive workers at 15s, terminates them, and cleans up cancelled jobs', async () => {
    vi.useFakeTimers();

    const terminateSpy = vi.fn();
    class HangingWorker {
      onerror: ((ev: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      postMessage() {}
      terminate = terminateSpy;
    }

    vi.stubGlobal('Worker', HangingWorker);

    const { WORKER_INIT_TIMEOUT_MS, cancelLocalToolJob, isJobCancelledError, runLocalToolJob } =
      await import('@/lib/worker-client');

    expect(WORKER_INIT_TIMEOUT_MS).toBe(15_000);

    const pending = runLocalToolJob('dev-text', {
      jobId: 'job-timeout-1',
      toolId: 'data-formatter',
      inputs: [{ id: 'i1', name: 'a.json', mime: 'application/json', rawText: '{"a":1}' }],
      params: {},
    });
    const assertion = expect(pending).rejects.toThrow(/Timed out loading dev-text engine bundle/i);

    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(terminateSpy).toHaveBeenCalledTimes(1);

    const cancelPending = runLocalToolJob('dev-text', {
      jobId: 'job-cancel-1',
      toolId: 'data-formatter',
      inputs: [{ id: 'i1', name: 'a.json', mime: 'application/json', rawText: '{"a":1}' }],
      params: {},
    });
    const cancelCheck = cancelPending.catch((err: unknown) => err);
    await cancelLocalToolJob('dev-text', 'job-cancel-1');
    const caught = await cancelCheck;
    expect(isJobCancelledError(caught)).toBe(true);
  });

  it('detaches cancelled ready workers immediately so concurrent newer jobs are never killed', async () => {
    vi.useFakeTimers();
    const workersCreated: Array<{ terminate: ReturnType<typeof vi.fn> }> = [];

    class DelayedWorker {
      terminate = vi.fn();
      private listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      private workerIndex = workersCreated.length;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      constructor() {
        workersCreated.push(this);
      }
      addEventListener(type: string, cb: (ev: MessageEvent) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(cb);
      }
      removeEventListener(type: string, cb: (ev: MessageEvent) => void) {
        this.listeners.get(type)?.delete(cb);
      }
      private emit(data: unknown) {
        const ev = { data } as MessageEvent;
        for (const cb of this.listeners.get('message') ?? []) cb(ev);
      }
      postMessage(msg: { id: string; type: string; path?: string[] }) {
        const method = msg.path?.[0];
        if (method === 'ping') {
          queueMicrotask(() => this.emit({ id: msg.id, type: 'RAW', value: true }));
        } else if (method === 'runTool') {
          const delay = this.workerIndex === 0 ? 500 : 20;
          setTimeout(() => {
            this.emit({
              id: msg.id,
              type: 'RAW',
              value: { jobId: `job-${this.workerIndex}`, outputs: [], durationMs: delay },
            });
          }, delay);
        } else if (method === 'cancelJob') {
          setTimeout(() => this.emit({ id: msg.id, type: 'RAW', value: undefined }), 120);
        }
      }
    }

    vi.stubGlobal('Worker', DelayedWorker);
    vi.stubGlobal('MessageChannel', class {
      port1 = { postMessage() {}, start() {}, close() {}, addEventListener() {}, removeEventListener() {} };
      port2 = { postMessage() {}, start() {}, close() {}, addEventListener() {}, removeEventListener() {} };
    });

    const { isJobCancelledError, resetDomainWorker, runLocalToolJob } = await import('@/lib/worker-client');
    const abort1 = new AbortController();
    const job1 = runLocalToolJob(
      'images',
      {
        jobId: 'img-race-1',
        toolId: 'image-resize',
        inputs: [{ id: 'i1', name: 'a.png', mime: 'image/png', rawText: 'x' }],
        params: {},
      },
      undefined,
      abort1.signal,
    );

    // Let worker #0 become ready and start running job1.
    await vi.advanceTimersByTimeAsync(10);
    abort1.abort();

    // Immediately launch job2 while worker #0 is still awaiting its 120ms cancelJob RPC cleanup.
    const job2 = runLocalToolJob('images', {
      jobId: 'img-race-2',
      toolId: 'image-resize',
      inputs: [{ id: 'i2', name: 'b.png', mime: 'image/png', rawText: 'y' }],
      params: {},
    });

    const job1Err = job1.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(200);

    expect(isJobCancelledError(await job1Err)).toBe(true);
    await expect(job2).resolves.toMatchObject({ jobId: 'job-1', durationMs: 20 });
    expect(workersCreated).toHaveLength(2);
    expect(workersCreated[0]!.terminate).toHaveBeenCalledTimes(1);
    expect(workersCreated[1]!.terminate).not.toHaveBeenCalled();

    resetDomainWorker('images');
  });

  it('forwards uploadToken and jobToken in cloud-client and validates downloadUrl origins', async () => {
    vi.stubGlobal('window', {
      location: { hostname: 'localhost' },
      __PURNA_API_URL__: 'http://localhost:8000',
    });

    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const createdEventSources: string[] = [];

    class MockXMLHttpRequest {
      upload: { onprogress: ((evt: ProgressEvent) => void) | null } = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      status = 200;
      responseText = '';
      open() {}
      setRequestHeader() {}
      abort() {
        this.onabort?.();
      }
      send() {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 4, total: 4 } as ProgressEvent);
        this.onload?.();
      }
    }

    class MockEventSource {
      private listeners = new Map<string, Array<(e: MessageEvent) => void>>();
      onerror: (() => void) | null = null;
      constructor(url: string) {
        createdEventSources.push(url);
        queueMicrotask(() => {
          const completed = this.listeners.get('completed') ?? [];
          const payload = JSON.stringify({
            jobId: 'remote-job-1',
            toolId: 'pdf-security-pro',
            queue: 'docs_books_archives',
            status: 'completed',
            percent: 100,
            message: 'Done',
            output: {
              id: 'out-1',
              objectKey: 'outputs/out.pdf',
              filename: 'out.pdf',
              mime: 'application/pdf',
              byteSize: 4,
              downloadUrl: '/v1/downloads/direct?key=outputs/out.pdf',
              previewKind: 'pdf',
              previewData: { pageCount: 1, originalByteSize: 4, outputByteSize: 4, summaryText: 'OK' },
            },
          });
          for (const cb of completed) {
            cb({ data: payload } as MessageEvent);
          }
        });
      }
      addEventListener(type: string, cb: (e: MessageEvent) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
      }
      close() {}
    }

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchCalls.push({ url, init });

      if (url.endsWith('/v1/uploads/presign')) {
        return new Response(
          JSON.stringify({
            fileId: 'file-1',
            objectKey: 'uploads/file-1/doc.pdf',
            uploadUrl: 'http://localhost:8000/v1/uploads/direct/file-1',
            method: 'PUT',
            expiresInSec: 600,
            headers: { 'Content-Type': 'application/pdf' },
            storageMode: 'local-presign',
            uploadToken: 'upload-secret-tok',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/jobs')) {
        return new Response(
          JSON.stringify({
            jobId: 'remote-job-1',
            queue: 'docs_books_archives',
            eventsUrl: 'http://localhost:8000/v1/jobs/remote-job-1/events',
            jobToken: 'job-secret-tok',
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/downloads/direct')) {
        return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
      }
      if (url.endsWith('/v1/jobs/remote-job-1') || url.endsWith('/v1/jobs/remote-job-1/cancel')) {
        return new Response(JSON.stringify({ jobId: 'remote-job-1', status: 'cancelled' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal('fetch', mockFetch);

    const {
      cancelCloudToolJob,
      getCloudToolJobStatus,
      resolveSafeDownloadUrl,
      runCloudToolJob,
    } = await import('@/lib/cloud-client');

    let capturedRemoteId = '';
    let capturedJobToken: string | undefined;
    const result = await runCloudToolJob(
      {
        jobId: 'local-job-1',
        toolId: 'pdf-security-pro',
        inputs: [
          {
            id: 'in-1',
            name: 'doc.pdf',
            mime: 'application/pdf',
            bytes: new Uint8Array([1, 2, 3, 4]).buffer,
          },
        ],
        params: { action: 'optimize' },
      },
      undefined,
      (rid, tok) => {
        capturedRemoteId = rid;
        capturedJobToken = tok;
      },
    );

    expect(capturedRemoteId).toBe('remote-job-1');
    expect(capturedJobToken).toBe('job-secret-tok');
    expect(result.outputs[0]?.filename).toBe('out.pdf');

    const jobCreateCall = fetchCalls.find((c) => c.url.endsWith('/v1/jobs'));
    const jobBody = JSON.parse(String(jobCreateCall?.init?.body)) as {
      inputs: Array<{ uploadToken?: string }>;
    };
    expect(jobBody.inputs[0]?.uploadToken).toBe('upload-secret-tok');

    expect(createdEventSources[0]).toBe(
      'http://localhost:8000/v1/jobs/remote-job-1/events?token=job-secret-tok',
    );

    await getCloudToolJobStatus('remote-job-1', 'job-secret-tok');
    await cancelCloudToolJob('remote-job-1', 'job-secret-tok');

    const statusCall = fetchCalls.find((c) => c.url.endsWith('/v1/jobs/remote-job-1'));
    const cancelCall = fetchCalls.find((c) => c.url.endsWith('/v1/jobs/remote-job-1/cancel'));
    expect((statusCall?.init?.headers as Record<string, string>)?.['X-Job-Token']).toBe(
      'job-secret-tok',
    );
    expect((cancelCall?.init?.headers as Record<string, string>)?.['X-Job-Token']).toBe(
      'job-secret-tok',
    );

    expect(resolveSafeDownloadUrl('/v1/downloads/direct?key=x', 'http://localhost:8000')).toBe(
      'http://localhost:8000/v1/downloads/direct?key=x',
    );
    expect(
      resolveSafeDownloadUrl('https://cdn.purna.example/out.pdf', 'http://localhost:8000'),
    ).toBe('https://cdn.purna.example/out.pdf');
    expect(() => resolveSafeDownloadUrl('javascript:alert(1)', 'https://api.purna.example')).toThrow(
      /Blocked unsafe output download URL/i,
    );
    expect(() =>
      resolveSafeDownloadUrl('http://evil.example/out.pdf', 'https://api.purna.example'),
    ).toThrow(/Blocked unsafe output download URL/i);
  });

  it('resolves hybrid execution routes and privacy badges cleanly in use-tool-execution helpers', async () => {
    const { defaultRegistry } = await import('@purna/core');
    const { resolveExecutionRoute, resolveWorkspacePrivacyStatus } = await import(
      '@/hooks/use-tool-execution'
    );

    expect(
      resolveExecutionRoute({
        engineTarget: 'cloud-queue',
        hasCloudBackend: true,
        recommendedMode: 'local',
        forceLocalOverride: true,
        preferCloudForHybrid: false,
      }),
    ).toBe('cloud');

    expect(
      resolveExecutionRoute({
        engineTarget: 'hybrid',
        hasCloudBackend: true,
        recommendedMode: 'override-available',
        forceLocalOverride: false,
        preferCloudForHybrid: false,
      }),
    ).toBe('cloud');

    expect(
      resolveExecutionRoute({
        engineTarget: 'hybrid',
        hasCloudBackend: true,
        recommendedMode: 'override-available',
        forceLocalOverride: true,
        preferCloudForHybrid: false,
      }),
    ).toBe('local');

    expect(
      resolveExecutionRoute({
        engineTarget: 'hybrid',
        hasCloudBackend: true,
        recommendedMode: 'local',
        forceLocalOverride: false,
        preferCloudForHybrid: true,
      }),
    ).toBe('cloud');

    const formatterTool = defaultRegistry.getById('data-formatter')!;
    const overrideBadge = resolveWorkspacePrivacyStatus({
      tool: formatterTool,
      executionRoute: 'local',
      forceLocalOverride: true,
      canOverrideLocally: true,
      totalBytes: 1024,
      isMobile: false,
    });
    expect(overrideBadge.mode).toBe('local');
    expect(overrideBadge.label).toContain('override active');

    const cloudBadge = resolveWorkspacePrivacyStatus({
      tool: formatterTool,
      executionRoute: 'cloud',
      forceLocalOverride: false,
      canOverrideLocally: false,
      totalBytes: 1024,
      isMobile: false,
    });
    expect(cloudBadge.mode).toBe('cloud');
    expect(cloudBadge.label).toContain('Encrypted cloud conversion');
  });

  it('validates batch guardrails, step reordering, and recipe drafts in use-workflow-batch helpers', async () => {
    const {
      buildWorkflowRecipePayload,
      reorderWorkflowSteps,
      validateBatchItemGuardrails,
    } = await import('@/hooks/use-workflow-batch');

    const steps = [
      { id: 's1', toolId: 'data-formatter', label: 'Formatter', params: {} },
      { id: 's2', toolId: 'pdf-compress', label: 'Compress PDF', params: {} },
    ];

    expect(validateBatchItemGuardrails(steps, { name: 'small.pdf', size: 1024 })).toBeNull();

    vi.stubGlobal('window', {
      location: { hostname: 'purna.example.com' },
      innerWidth: 375,
    });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      deviceMemory: 2,
      hardwareConcurrency: 4,
    });

    const oversizedError = validateBatchItemGuardrails(
      [{ id: 's3', toolId: 'video-compress', label: 'Video Compress', params: {} }],
      { name: 'giant.mp4', size: 500 * 1024 * 1024 },
    );
    expect(oversizedError).toMatch(/^giant\.mp4:.*safety ceiling/i);

    const movedDown = reorderWorkflowSteps(steps, 0, 1);
    expect(movedDown.map((s) => s.id)).toEqual(['s2', 's1']);
    expect(reorderWorkflowSteps(steps, 0, -1)).toBe(steps);

    const draft = buildWorkflowRecipePayload({
      id: '',
      name: '   ',
      description: '  Batch test  ',
      steps: movedDown,
      now: '2026-12-02T00:00:00.000Z',
    });
    expect(draft.id).toMatch(/^wf-/);
    expect(draft.name).toBe('Untitled Workflow');
    expect(draft.description).toBe('Batch test');
    expect(draft.createdAt).toBe('2026-12-02T00:00:00.000Z');
  });

  it('keeps cross-origin S3 downloads and /v1/ APIs NetworkOnly in sw.ts and rejects sibling jobs on resetDomainWorker', async () => {
    const swSrc = fs.readFileSync(path.join(webRoot, 'src', 'app', 'sw.ts'), 'utf8');
    expect(swSrc).toContain('NetworkOnly');
    expect(swSrc).toContain('...bypassRoutes, ...engineRuntimeCaching, ...defaultCache');

    const { resetDomainWorker, runLocalToolJob, isJobCancelledError } = await import('@/lib/worker-client');

    class IdleWorker {
      onerror: ((ev: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      postMessage() {}
      terminate() {}
    }
    vi.stubGlobal('Worker', IdleWorker);

    const p1 = runLocalToolJob('pdf', {
      jobId: 'sib-1',
      toolId: 'pdf-merge',
      inputs: [],
      params: {},
    });
    await Promise.resolve();
    resetDomainWorker('pdf');

    await expect(p1).rejects.toSatisfy((err: unknown) => isJobCancelledError(err));
  });

  it('formats concise MIME chips, human domain labels, live-preview gating, safe ZIP preview extraction, and roving tablist navigation', async () => {
    const { extractZipPreviewFiles } = await import('@purna/core');
    const { zipSync } = await import('fflate');
    const { formatDomainLabel, formatMimeChip, handleTabListKeyDown } = await import('@/lib/ui-a11y');
    const { isLivePreviewSupported } = await import('@/hooks/use-tool-execution');

    expect(formatMimeChip('application/pdf')).toBe('PDF');
    expect(
      formatMimeChip('application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ).toBe('DOCX');
    expect(formatMimeChip('application/json')).toBe('JSON');
    expect(formatMimeChip('application/gzip')).toBe('GZ');
    expect(formatMimeChip('font/woff2')).toBe('WOFF2');
    expect(formatMimeChip('*/*')).toBe('Any file');
    expect(formatDomainLabel('dev-text')).toBe('Text & Data');
    expect(formatDomainLabel('pdf')).toBe('PDF');

    expect(isLivePreviewSupported({ id: 'pdf-merge', domain: 'pdf', engineTarget: 'wasm-worker' }, 'local', 1024)).toBe(true);
    expect(isLivePreviewSupported({ id: 'spreadsheet-convert', domain: 'spreadsheets', engineTarget: 'wasm-worker' }, 'local', 1024, { targetFormat: 'xlsx' })).toBe(true);
    expect(isLivePreviewSupported({ id: 'spreadsheet-convert', domain: 'spreadsheets', engineTarget: 'wasm-worker' }, 'local', 1024, { targetFormat: 'parquet' })).toBe(false);
    expect(isLivePreviewSupported({ id: 'duckdb-sql', domain: 'spreadsheets', engineTarget: 'wasm-worker' }, 'local', 1024)).toBe(false);
    expect(isLivePreviewSupported({ id: 'font-text-to-svg', domain: 'fonts', engineTarget: 'wasm-worker' }, 'local', 1024)).toBe(true);
    expect(isLivePreviewSupported({ id: 'pdf-to-office-pro', domain: 'pdf', engineTarget: 'cloud-queue' }, 'local', 1024)).toBe(false);
    expect(isLivePreviewSupported({ id: 'pdf-merge', domain: 'pdf', engineTarget: 'wasm-worker' }, 'cloud', 1024)).toBe(false);
    expect(isLivePreviewSupported({ id: 'video-compress', domain: 'video', engineTarget: 'wasm-worker' }, 'local', 1024)).toBe(false);

    const sampleZip = zipSync({
      'page-001.png': new Uint8Array([1, 2, 3]),
      '../evil.txt': new Uint8Array([4, 5]),
      '__MACOSX/._page-001.png': new Uint8Array([6]),
    });
    const unpacked = extractZipPreviewFiles(sampleZip);
    expect(Object.keys(unpacked)).toEqual(['page-001.png']);
    expect(Array.from(unpacked['page-001.png']!)).toEqual([1, 2, 3]);

    const tabs = [
      { focus: vi.fn(), click: vi.fn() },
      { focus: vi.fn(), click: vi.fn() },
      { focus: vi.fn(), click: vi.fn() },
    ];
    vi.stubGlobal('document', { activeElement: tabs[0] });

    const container = {
      querySelectorAll: () => tabs,
    } as unknown as HTMLElement;

    const preventDefault = vi.fn();
    handleTabListKeyDown({
      key: 'ArrowRight',
      currentTarget: container,
      preventDefault,
    } as unknown as React.KeyboardEvent<HTMLElement>);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(tabs[1]!.focus).toHaveBeenCalledTimes(1);
    expect(tabs[1]!.click).toHaveBeenCalledTimes(1);

    vi.stubGlobal('document', { activeElement: tabs[0] });
    handleTabListKeyDown({
      key: 'ArrowLeft',
      currentTarget: container,
      preventDefault,
    } as unknown as React.KeyboardEvent<HTMLElement>);
    expect(tabs[2]!.focus).toHaveBeenCalledTimes(1);
    expect(tabs[2]!.click).toHaveBeenCalledTimes(1);
  });
});
