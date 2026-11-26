'use strict';
require('./asar-paths.cjs');
const { parentPort, workerData } = require('node:worker_threads');
const { parseDocument } = require('./parsers.cjs');
const { ReaderError, LIMITS, assert, atomicWrite } = require('./safety.cjs');

parseDocument(workerData)
  .then(async (result) => {
    if (workerData.cacheFile && workerData.metaFile) {
      const encoded = JSON.stringify(result);
      assert(Buffer.byteLength(encoded) <= LIMITS.expanded, 'TOO_LARGE', 'Parsed document exceeds the cache size limit.');
      const meta = {
        media: result.media || null,
        pageCount: result.pageCount,
        pageLabels: result.pageLabels || null,
        warnings: result.warnings || [],
        sections: result.sections.map((s, i) => ({
          index: i,
          title: s.title,
          textLength: (s.text || '').length,
          ...(s.width ? { width: s.width, height: s.height } : {}),
        })),
      };
      await atomicWrite(workerData.cacheFile, encoded);
      await atomicWrite(workerData.metaFile, JSON.stringify(meta));
      parentPort.postMessage({
        result: {
          cachedOnDisk: true,
          textDeferred: Boolean(result.textDeferred),
          meta,
          title: result.title,
          format: result.format,
          kind: result.kind,
          pageCount: result.pageCount,
          sectionCount: result.sections.length,
          toc: result.toc,
        },
      });
      return;
    }
    parentPort.postMessage({ result });
  })
  .catch((error) =>
    parentPort.postMessage({
      error: {
        code: error instanceof ReaderError ? error.code : 'INVALID_DOCUMENT',
        message: error.message || 'Document could not be parsed.',
      },
    }),
  );
