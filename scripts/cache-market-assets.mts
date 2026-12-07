import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createPhoenixClient } from '@ellipsis-labs/rise';

const directory = new URL('../apps/web/public/assets/markets/', import.meta.url);
const manifest: Record<string, string> = {};
const client = createPhoenixClient({ auth: false, exchangeMetadata: { stream: false, rpc: { enabled: false } }, rateLimitRetry: false, timeout: 12000 });
const mimeExtensions: Readonly<Record<string, string>> = { 'image/svg+xml': 'svg', 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg' };
await mkdir(directory, { recursive: true });
try {
  const markets = await client.api.exchange().getMarkets();
  const queue = [...markets];
  async function download() {
    for (let market = queue.shift(); market; market = queue.shift()) {
      const uri = market.metadata?.logoUri;
      if (!uri) continue;
      const url = new URL(uri);
      assert(url.protocol === 'https:' && url.hostname === 'phoenixcdn.trade' && !url.username && !url.password && url.pathname.startsWith('/logos/'), 'Only official Phoenix logo assets may be cached');
      const response = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
      assert(response.ok && response.body, `Logo unavailable for ${market.symbol}`);
      const extension = mimeExtensions[response.headers.get('content-type')?.split(';')[0] ?? ''];
      assert(extension, 'Unsupported image type');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          assert(size <= 256 * 1024, 'Logo exceeds 256KB limit');
          chunks.push(chunk.value);
        }
      } finally { await reader.cancel(); }
      const filename = `${market.assetId}.${extension}`;
      await writeFile(new URL(filename, directory), Buffer.concat(chunks));
      manifest[market.symbol] = `/assets/markets/${filename}`;
    }
  }
  await Promise.all(Array.from({ length: 4 }, download));
  await writeFile(new URL('../apps/web/app/asset-images.json', import.meta.url), JSON.stringify(Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n');
  console.log(JSON.stringify({ cached: Object.keys(manifest).length, metadataMarkets: markets.length, source: 'Official Phoenix metadata.logoUri only', transactionsSubmitted: 0 }));
} finally { client.dispose(); }
