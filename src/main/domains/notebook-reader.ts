import { assetLocation, assetReference } from '../assets'
import type { DomainModule } from '../core/dispatch/types'
import { readingFile, trackReadingWindow } from '../file-snapshots'
import {
  libraryAgentApply,
  libraryAgentCancel,
  libraryAgentDismiss,
  libraryAgentDispatch,
  libraryAgentGet,
  libraryAgentPresets,
  libraryAgentSyncContext,
  libraryAgentTasks,
} from '../library-agent'
import {
  closeLibraryReaderSession,
  openLibraryReaderSession,
  readerAccess,
  readerCall,
  readerGuide,
  readerMethods,
  readerResources,
  readerStatus,
} from '../library-reader'
import {
  notebookAccess,
  notebookCall,
  notebookGuide,
  notebookMethods,
  notebookResources,
  notebookStatus,
  readMissionNotebookAsset,
} from '../mission-notebook'
import {
  notebookAgentApply,
  notebookAgentCancel,
  notebookAgentDismiss,
  notebookAgentDispatch,
  notebookAgentGet,
  notebookAgentPresets,
  notebookAgentSyncContext,
  notebookAgentTasks,
} from '../notebook-agent'
import { downloadInfo } from '../uploads'
import { fileEndpoint } from './shared-helpers'

export const notebookReaderDomain: DomainModule = {
  name: 'notebook-reader',
  handlers: {
    'library.agent-presets': ({ args: a }) => libraryAgentPresets(a as any),
    'library.agent-sync-context': ({ args: a }) => libraryAgentSyncContext(a as any),
    'library.agent-dispatch': ({ args: a }) => libraryAgentDispatch(a as any),
    'library.agent-tasks': ({ args: a }) => libraryAgentTasks(a as any),
    'library.agent-get': ({ args: a, s }) => libraryAgentGet(s(a.id)),
    'library.agent-apply': ({ args: a }) => libraryAgentApply(a as any),
    'library.agent-cancel': ({ args: a, s }) => libraryAgentCancel(s(a.id)),
    'library.agent-dismiss': ({ args: a, s }) => libraryAgentDismiss(s(a.id), a.remove === true),
    'reader.status': ({ args: a, s }) => readerStatus(a.workspace === undefined ? undefined : s(a.workspace)),
    'reader.guide': ({ args: a, s }) => readerGuide(a.topic === undefined ? undefined : s(a.topic)),
    'reader.methods': ({ args: a, s }) => readerMethods(a.query === undefined ? undefined : s(a.query)),
    'reader.resources': ({ args: a, s }) => readerResources(a.workspace === undefined ? undefined : s(a.workspace)),
    'reader.access': ({ args: a }) => readerAccess(a as any),
    'reader.call': ({ args: a, s }) =>
      readerCall(s(a.method), a.params ?? {}, {
        workspace: a.workspace === undefined ? undefined : s(a.workspace),
        origin: a.origin === undefined ? undefined : s(a.origin),
        includeEnvelope: a.includeEnvelope === true,
        stateMode: a.stateMode as any,
      }),
    'reader.open': async ({ args: a, s }) => {
      let readerWorkspace = a.workspace === undefined ? undefined : s(a.workspace)
      let readerPath = a.path === undefined ? undefined : s(a.path)
      let trackedRoot: string | undefined
      if (!readerWorkspace && readerPath && /^(host|employee|channel|group|published:[a-z]+):[^|]+\|/.test(readerPath)) {
        const ref = assetReference(readerPath)
        const end = fileEndpoint(assetLocation(ref.asset, ref.path), false)
        await end.validate?.('copy-info', { path: end.path })
        const info = await downloadInfo(end)
        const local = await readingFile(end, ref.asset, `${info.bytes}:${info.modifiedAt}`)
        readerWorkspace = local.root
        readerPath = local.path
        if (end.remote) trackedRoot = local.root
      }
      const reader = await openLibraryReaderSession({
        workspace: readerWorkspace,
        path: readerPath,
        documentId: a.documentId === undefined ? undefined : s(a.documentId),
        studySetId: a.studySetId === undefined ? undefined : s(a.studySetId),
        importToLibrary: a.importToLibrary === true,
      })
      if (trackedRoot && reader.id) trackReadingWindow(reader.id, trackedRoot)
      return reader
    },
    'reader.close': ({ args: a, s }) => closeLibraryReaderSession(s(a.id)),
    'notebook.status': () => notebookStatus(),
    'notebook.guide': ({ args: a, s }) => notebookGuide(a.topic === undefined ? undefined : s(a.topic)),
    'notebook.methods': ({ args: a, s }) => notebookMethods(a.query === undefined ? undefined : s(a.query)),
    'notebook.resources': () => notebookResources(),
    'notebook.access': ({ args: a }) => notebookAccess(a as any),
    'notebook.call': ({ args: a, s }) =>
      notebookCall(s(a.method), a.params ?? {}, { raw: a.includeEnvelope === true, stateMode: a.stateMode as any }),
    'notebook.asset': async ({ args: a, s }) => {
      const asset = await readMissionNotebookAsset(s(a.path))
      return { mimeType: asset.mimeType, bytes: asset.bytes.length, contentBase64: asset.bytes.toString('base64') }
    },
    'notebook.agent-presets': ({ args: a }) => notebookAgentPresets(a as any),
    'notebook.agent-sync-context': ({ args: a }) => notebookAgentSyncContext(a as any),
    'notebook.agent-dispatch': ({ args: a }) => notebookAgentDispatch(a as any),
    'notebook.agent-tasks': ({ args: a }) => notebookAgentTasks(a as any),
    'notebook.agent-get': ({ args: a, s }) => notebookAgentGet(s(a.id)),
    'notebook.agent-apply': ({ args: a }) => notebookAgentApply(a as any),
    'notebook.agent-cancel': ({ args: a, s }) => notebookAgentCancel(s(a.id)),
    'notebook.agent-dismiss': ({ args: a, s }) => notebookAgentDismiss(s(a.id), a.remove === true),
  },
}
