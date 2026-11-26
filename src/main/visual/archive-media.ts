import fs from 'node:fs'
import path from 'node:path'
import type { CaptureRecord } from '../../shared/visual-capture'
import { authorize, callerEmployee, requestContext } from '../authorization'
import { loadChannelAsset } from '../channel-content'
import { getChannelPost } from '../channels'
import { resolveSafePath } from '../fs/path-guard'
import { readerCall } from '../library-reader'
import { notebookCall } from '../mission-notebook'
import { captureChannelPost } from './capture-channel'
import { formatTime } from './templates'

export async function archiveChannelMedia(args: {
  postIds: string[]
  destination?: 'workspace' | 'notebook' | 'reader'
  pageId?: string
  studySetId?: string
  includeSnapshot?: boolean
  title?: string
  folder?: string
}) {
  authorize('channel.archive-media', args)
  const posts = args.postIds.map((id) => getChannelPost(id)) // enforces channel.access per post
  const destination = args.destination ?? 'workspace'
  const principal = requestContext().principal
  const caller = callerEmployee(principal)

  const mediaSummary: Array<{ postId: string; channelId: string; author: string; title: string; imageCount: number; fileCount: number }> = []
  const savedFiles: string[] = []
  let snapshotCapture: CaptureRecord | undefined

  if (args.includeSnapshot !== false) {
    snapshotCapture = (await captureChannelPost({ postIds: args.postIds, view: posts.length > 1 ? 'board' : 'post' })) as CaptureRecord
  }

  const folderName = (args.folder || 'channel-archives').replace(/[^a-zA-Z0-9._/-]/g, '_').replace(/^\/+|\/+$/g, '') || 'channel-archives'
  const briefTitle = args.title?.trim() || (posts.length === 1 ? posts[0].title || posts[0].authorName || '频道归档简报' : `频道视觉简报 (${posts.length} 条)`)
  const markdownBrief = [
    `# ${briefTitle}`,
    '',
    ...posts.map((p, idx) =>
      [
        `## ${idx + 1}. ${p.title || p.authorName || p.sourceName}`,
        `- 来源: ${p.plugin} · ${p.authorName || p.sourceName} · ${formatTime(p.publishedAt)}`,
        ...(p.url ? [`- 原链接: ${p.url}`] : []),
        '',
        p.body || '',
        '',
      ].join('\n'),
    ),
  ].join('\n')

  if (destination === 'workspace') {
    if (!caller) throw Error('workspace destination requires an employee caller; specify notebook or reader for operator calls')
    const root = caller.kind === 'cloud-native-worker' ? '' : caller.cwd || ''
    if (!root) throw Error('Employee has no local workspace root')
    const destDir = resolveSafePath(root, folderName)
    fs.mkdirSync(destDir, { recursive: true })
    const slug = `${Date.now()}-${posts[0].id.slice(0, 10)}`
    const mdPath = path.join(destDir, `${slug}.md`)
    fs.writeFileSync(mdPath, markdownBrief, 'utf8')
    savedFiles.push(path.relative(root, mdPath))
    if (snapshotCapture && fs.existsSync(snapshotCapture.filePath)) {
      const snapDest = path.join(destDir, `${slug}-snapshot.png`)
      fs.copyFileSync(snapshotCapture.filePath, snapDest)
      savedFiles.push(path.relative(root, snapDest))
    }
    for (const post of posts) {
      const images = (post.media ?? []).filter((m) => m.id !== post.avatarMediaId && m.mimeType.startsWith('image/'))
      mediaSummary.push({
        postId: post.id,
        channelId: post.channelId,
        author: post.authorName || post.sourceName,
        title: post.title || '',
        imageCount: images.length,
        fileCount: post.files?.length ?? 0,
      })
      for (const [idx, media] of images.slice(0, 8).entries()) {
        try {
          const img = await loadChannelAsset(media.id)
          if (img?.data?.length) {
            const ext = img.mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
            const outPath = path.join(destDir, `${slug}-${post.id.slice(0, 6)}-${idx + 1}.${ext}`)
            fs.writeFileSync(outPath, img.data)
            savedFiles.push(path.relative(root, outPath))
          }
        } catch {}
      }
    }
    return { archived: true, destination: 'workspace', savedFiles, mediaSummary, snapshotCaptureId: snapshotCapture?.captureId ?? null }
  }

  for (const post of posts) {
    mediaSummary.push({
      postId: post.id,
      channelId: post.channelId,
      author: post.authorName || post.sourceName,
      title: post.title || '',
      imageCount: (post.media ?? []).filter((m) => m.id !== post.avatarMediaId && m.mimeType.startsWith('image/')).length,
      fileCount: post.files?.length ?? 0,
    })
  }

  if (destination === 'notebook') {
    // Enforces Mission Notebook ACL via notebookCall!
    let targetPageId = args.pageId
    let result: any
    if (targetPageId) {
      result = await notebookCall('page.write-markdown', { pageId: targetPageId, markdown: markdownBrief, mode: 'append' })
    } else {
      const created = (await notebookCall('page.create', { title: briefTitle, color: 'white' })) as any
      targetPageId = String(created?.id ?? created?.page?.id ?? '')
      if (targetPageId) {
        await notebookCall('page.write-markdown', { pageId: targetPageId, markdown: markdownBrief, mode: 'replace' })
      }
      result = created
    }
    return {
      archived: true,
      destination: 'notebook',
      pageId: targetPageId || null,
      result,
      mediaSummary,
      snapshotCaptureId: snapshotCapture?.captureId ?? null,
    }
  }

  // destination === 'reader': writes UTF-8 markdown into Study Reader workspace & parses via authorized readerCall!
  const relPath = `channel-archives/${Date.now()}-${briefTitle.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_').slice(0, 40)}.md`
  await readerCall('fs.mkdir', { path: 'channel-archives' }).catch(() => {})
  await readerCall('fs.write', { path: relPath, content: markdownBrief })
  const opened = (await readerCall('document.open', { path: relPath, activate: false })) as any
  const docId = opened?.document?.id ?? opened?.id ?? null
  if (args.studySetId && docId) {
    await readerCall('study.documents.add', { setId: args.studySetId, documentIds: [docId] }).catch(() => {})
  }
  return {
    archived: true,
    destination: 'reader',
    documentId: docId,
    path: relPath,
    result: opened,
    mediaSummary,
    snapshotCaptureId: snapshotCapture?.captureId ?? null,
  }
}

