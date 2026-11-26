// Real bin/agents CLI end-to-end verification for Secretary full control and
// granted-employee scoped access across MarginNote (Study Reader / XMind) and
// Mission Super-Notion Notebook. Disposable isolated Core; 0 paid model calls.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fixtureCore } from './fixtures/headless-core.mjs'
import { readerMethodReadOnly } from '../src/shared/library-api.ts'
import { notebookMethodReadOnly } from '../src/shared/mission-notebook/core/catalog.ts'

const root = path.resolve(import.meta.dirname, '..')
const cliBin = path.join(root, 'bin', 'agents')
const tempFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cli-e2e-files-'))

function runCli(env, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliBin, ...args, '--json'], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
    child.on('error', reject)
    child.on('close', (code) => {
      let parsed
      try {
        parsed = JSON.parse(stdout.trim())
      } catch {
        parsed = { ok: false, error: `Non-JSON CLI output (exit=${code}): ${stdout}\n${stderr}` }
      }
      resolve({ code, parsed, stdout, stderr })
    })
  })
}

async function cliOk(env, args, label = args.join(' ')) {
  const res = await runCli(env, args)
  assert.equal(res.code, 0, `${label} failed (exit=${res.code}): ${res.parsed?.error || res.stderr || res.stdout}`)
  assert.equal(res.parsed.ok, true, `${label} returned ok=false: ${res.parsed?.error}`)
  return res.parsed.data
}

async function cliDeny(env, args, label = args.join(' ')) {
  const res = await runCli(env, args)
  assert.notEqual(res.code, 0, `${label} unexpectedly succeeded: ${res.stdout}`)
  assert.equal(res.parsed.ok, false, `${label} must return ok=false`)
  return res.parsed
}

const f = await fixtureCore()
try {
  // 0. Static schema parity: readerMethodReadOnly must match all 275 schema.json commands 1-to-1
  const readerSchema = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'library-reader', 'schema.json'), 'utf8'))
  const falseReadOnly = readerSchema.commands.filter((c) => c.mutates && readerMethodReadOnly(c.method)).map((c) => c.method)
  const falseWrite = readerSchema.commands.filter((c) => !c.mutates && !readerMethodReadOnly(c.method)).map((c) => c.method)
  assert.deepEqual(falseReadOnly, [], `mutates=true marked read-only: ${falseReadOnly.join(', ')}`)
  assert.deepEqual(falseWrite, [], `mutates=false marked write: ${falseWrite.join(', ')}`)
  assert.equal(notebookMethodReadOnly('page.blocks'), true)
  assert.equal(notebookMethodReadOnly('page.backlinks'), true)
  assert.equal(notebookMethodReadOnly('ui.bootstrap'), true)
  assert.equal(notebookMethodReadOnly('page.create'), false)
  console.log(`PASS 0: readerMethodReadOnly (${readerSchema.commands.length} methods) and notebookMethodReadOnly match schemas 1-to-1`)

  // Create Secretary, Employee A (target of grants), and Employee B (ungranted bystander)
  const secretary = await f.create('ChiefSecretary', 'secretary')
  const empA = await f.create('AnalystAlpha', 'employee')
  const empB = await f.create('BystanderBeta', 'employee')

  const secToken = await f.token(secretary.id)
  const empAToken = await f.token(empA.id)
  const empBToken = await f.token(empB.id)

  const baseCliEnv = {
    AEXUS_BOT_HOME: f.env.AEXUS_BOT_HOME,
    AEXUS_BOT_SOCKET: f.env.AEXUS_BOT_SOCKET,
  }
  const secEnv = { ...baseCliEnv, AEXUS_BOT_EMPLOYEE: secretary.id, AEXUS_BOT_TOKEN: secToken }
  const empAEnv = { ...baseCliEnv, AEXUS_BOT_EMPLOYEE: empA.id, AEXUS_BOT_TOKEN: empAToken }
  const empBEnv = { ...baseCliEnv, AEXUS_BOT_EMPLOYEE: empB.id, AEXUS_BOT_TOKEN: empBToken }

  // 1. CLI Identity, Full Discovery, Docs, Flag & @file Flexibility
  const secWho = await cliOk(secEnv, ['auth', 'whoami'])
  assert.equal(secWho.managementRole, 'secretary')
  assert.equal(secWho.appAdministrator, true)

  const empWho = await cliOk(empAEnv, ['auth', 'whoami'])
  assert.equal(empWho.managementRole, 'employee')
  assert.equal(empWho.appAdministrator, false)

  const secApis = await cliOk(secEnv, ['api', 'list'])
  const secApiNames = new Set(secApis.map((c) => c.name))
  for (const required of [
    'reader.status', 'reader.guide', 'reader.methods', 'reader.resources', 'reader.access', 'reader.call', 'reader.open', 'reader.close',
    'notebook.status', 'notebook.guide', 'notebook.methods', 'notebook.resources', 'notebook.access', 'notebook.call', 'notebook.asset',
    'library.overview', 'library.search', 'governance.matrix', 'visual.reader-card', 'visual.notebook-card',
  ]) {
    assert.ok(secApiNames.has(required), `Secretary missing CLI command ${required}`)
  }
  for (const userOnly of ['question.answer', 'storage.approve', 'auth.agent-token']) {
    assert.equal(secApiNames.has(userOnly), false, `Secretary must NOT have ${userOnly}`)
  }

  // Docs index for both Study Reader and Mission Notebook
  const readerIdxDoc = await cliOk(secEnv, ['api', 'docs', 'core/reader/index'])
  assert.match(readerIdxDoc.markdown, /study\.mindmap\.configure/)
  const readerSingleDoc = await cliOk(secEnv, ['api', 'docs', 'core/reader/command/study.mindmap.configure'])
  assert.match(readerSingleDoc.markdown, /"method": "study\.mindmap\.configure"/)

  const nbIdxDoc = await cliOk(secEnv, ['api', 'docs', 'core/notebook/index'])
  assert.match(nbIdxDoc.markdown, /page\.blocks/)
  assert.match(nbIdxDoc.markdown, /page\.backlinks/)
  const nbSingleDoc = await cliOk(secEnv, ['api', 'docs', 'core/notebook/command/page.create'])
  assert.match(nbSingleDoc.markdown, /"method": "page\.create"/)

  // Flag & positional & --flag=value parity on guide/methods
  const rGuidePos = await cliOk(secEnv, ['reader', 'guide', 'cli'])
  assert.match(rGuidePos.markdown, /agents reader/)
  const rGuideFlag = await cliOk(secEnv, ['reader', 'guide', '--topic=access'])
  assert.match(rGuideFlag.markdown, /Per-Resource Authorization/)

  const allReaderMethods = await cliOk(secEnv, ['reader', 'methods'])
  assert.equal(allReaderMethods.total, readerSchema.commands.length, 'reader.methods must not drop commands')
  assert.equal(allReaderMethods.methods.length, readerSchema.commands.length, 'reader.methods must return all 275 commands')
  assert.ok(allReaderMethods.methods.every((m) => typeof m.description === 'string' && m.description.length > 0), 'Every reader method must include non-empty description')
  const mindmapMethods = await cliOk(secEnv, ['reader', 'methods', '--query=mindmap'])
  assert.ok(mindmapMethods.methods.some((m) => m.method === 'study.mindmap.configure'))

  const nbGuidePos = await cliOk(secEnv, ['notebook', 'guide', 'workflows'])
  assert.match(nbGuidePos.markdown, /button\.\*/)
  const nbGuideAlias1 = await cliOk(secEnv, ['notebook', 'guide', '--topic', 'workflow'])
  assert.equal(nbGuideAlias1.topic, 'workflows')
  const nbGuideAlias2 = await cliOk(secEnv, ['notebook', 'guide', '--topic=database'])
  assert.equal(nbGuideAlias2.topic, 'databases')
  const nbGuideFiles = await cliOk(secEnv, ['notebook', 'guide', '--topic', 'files'])
  assert.equal(nbGuideFiles.topic, 'files')
  const nbMethodsBlocks = await cliOk(secEnv, ['notebook', 'methods', '--query', 'page.blocks'])
  assert.ok(nbMethodsBlocks.commands.some((c) => c.method === 'page.blocks'))
  console.log('PASS 1: CLI identity, full Secretary API surface, core/reader & core/notebook docs, --flag & --flag=value parity')

  // 2. Secretary FULL MarginNote + XMind lifecycle via real bin/agents CLI
  await cliOk(secEnv, ['reader', 'call', 'fs.write', '--params', JSON.stringify({
    path: 'public-paper.md',
    content: '# Quantum Systems\n\nSection 1: Quantum entanglement enables secure key distribution.\n\nSection 2: Superconducting qubits achieve low error rates.',
  })])
  await cliOk(secEnv, ['reader', 'call', 'fs.write', '--params', JSON.stringify({
    path: 'secret-paper.md',
    content: '# Confidential Strategy\n\nTOP_SECRET_READER_PAYLOAD_9911',
  })])

  const pubDoc = await cliOk(secEnv, ['reader', 'call', 'document.open', '--params', JSON.stringify({ path: 'public-paper.md' })])
  const secDoc = await cliOk(secEnv, ['reader', 'call', 'document.open', '--params', JSON.stringify({ path: 'secret-paper.md' })])
  assert.ok(pubDoc.id && secDoc.id)

  const docSearch = await cliOk(secEnv, ['reader', 'call', 'document.search', '--params', JSON.stringify({ id: pubDoc.id, query: 'entanglement' })])
  assert.ok((docSearch.matches?.length ?? docSearch.results?.length ?? 0) >= 1, 'document.search must hit entanglement')

  const docAfterBm = await cliOk(secEnv, ['reader', 'call', 'bookmark.add', '--params', JSON.stringify({
    id: pubDoc.id,
    expectedRevision: pubDoc.revision,
    title: 'Key Entanglement Passage',
    locator: { section: 0 },
  })])
  assert.ok(docAfterBm)

  const sharedStudy = await cliOk(secEnv, ['reader', 'call', 'study.create', '--params', JSON.stringify({
    title: 'Quantum Research Map',
    description: 'Shared study set managed by Secretary',
  })])
  const privateStudy = await cliOk(secEnv, ['reader', 'call', 'study.create', '--params', JSON.stringify({
    title: 'Confidential Executive Map',
    description: 'PRIVATE_STUDY_SECRET_8822',
  })])
  let sSet = await cliOk(secEnv, ['reader', 'call', 'study.documents.add', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sharedStudy.revision,
    paths: ['public-paper.md'],
  })])

  // Test @file.json params with study.note.create
  const noteParamsFile = path.join(tempFilesDir, 'note-create.json')
  fs.writeFileSync(noteParamsFile, JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    title: 'Quantum Root',
    text: 'Central thesis of Quantum Systems',
    color: 'blue',
    tags: ['quantum', 'core'],
  }))
  sSet = await cliOk(secEnv, ['reader', 'call', 'study.note.create', '--params', '@' + noteParamsFile])
  const rootCard = sSet.cards.find((c) => c.title === 'Quantum Root')
  assert.ok(rootCard)

  sSet = await cliOk(secEnv, ['reader', 'call', 'study.note.create', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    parentId: rootCard.id,
    title: 'Entanglement Branch',
    text: 'QKD protocol details',
    color: 'green',
  })])
  const childCard = sSet.cards.find((c) => c.title === 'Entanglement Branch')
  assert.ok(childCard)

  // XMind MindMap configuration, topic metadata, decoration, outline import & pitch plan
  const mmCatalog = await cliOk(secEnv, ['reader', 'call', 'study.mindmap.catalog'])
  assert.ok(mmCatalog.templates?.brainstorm)

  sSet = await cliOk(secEnv, ['reader', 'call', 'study.mindmap.configure', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    patch: { enabled: true, structure: 'mindmap', theme: 'radiance' },
  })])
  assert.equal(sSet.map?.mindmap?.theme, 'radiance')

  sSet = await cliOk(secEnv, ['reader', 'call', 'study.mindmap.topics.update', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardIds: [childCard.id],
    patch: { priority: 1, progress: 50, shape: 'rounded' },
  })])
  const mmQuery = await cliOk(secEnv, ['reader', 'call', 'study.mindmap.query', '--params', JSON.stringify({
    setId: sharedStudy.id,
    filter: { priority: 1 },
  })])
  assert.equal(mmQuery.cards.length, 1)
  assert.equal(mmQuery.cards[0].id, childCard.id)

  sSet = await cliOk(secEnv, ['reader', 'call', 'study.mindmap.decoration.set', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    kind: 'callout',
    cardIds: [childCard.id],
    style: { title: 'Key Takeaway' },
  })])
  assert.ok(sSet.lastMindmapDecoration)

  sSet = await cliOk(secEnv, ['reader', 'call', 'study.mindmap.outline.import', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    parentId: rootCard.id,
    text: '# Hardware\n## Superconducting\n## Trapped Ion',
  })])
  assert.ok(sSet.cards.some((c) => c.title === 'Superconducting'))

  // FSRS flashcard review & version snapshot
  sSet = await cliOk(secEnv, ['reader', 'call', 'study.review.configure', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardId: childCard.id,
    enabled: true,
    front: 'What enables secure key distribution?',
    back: 'Quantum entanglement',
  })])
  const rQueue = await cliOk(secEnv, ['reader', 'call', 'study.review.queue', '--params', JSON.stringify({ setId: sharedStudy.id })])
  assert.ok(rQueue.due >= 1 && rQueue.items.length >= 1, 'FSRS review queue must contain due flashcard')
  sSet = await cliOk(secEnv, ['reader', 'call', 'study.review.grade', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardId: childCard.id,
    rating: 'good',
  })])
  sSet = await cliOk(secEnv, ['reader', 'call', 'study.versions.create', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    title: 'Secretary Baseline v1',
  })])
  // Real document excerpt creation (study.card.create) & image read (study.card.image)
  const secExcerpt = await cliOk(secEnv, ['reader', 'call', 'study.card.create', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    documentId: pubDoc.id,
    expectedSourceVersion: pubDoc.sourceVersion,
    captureId: '11111111-1111-4111-8111-111111111111',
    text: 'Quantum entanglement enables secure key distribution.',
    color: 'yellow',
    locator: { section: 0 },
  })])
  assert.ok(secExcerpt.card?.id, 'Secretary created document excerpt card')
  const secCardImg = await cliOk(secEnv, ['reader', 'call', 'study.card.image', '--params', JSON.stringify({
    setId: sharedStudy.id,
    cardId: secExcerpt.card.id,
  })])
  assert.equal(secCardImg.mimeType, 'image/png')
  assert.ok(secCardImg.contentBase64?.length > 10)
  sSet = await cliOk(secEnv, ['reader', 'call', 'study.get', '--params', JSON.stringify({ setId: sharedStudy.id })])
  const rStatus = await cliOk(secEnv, ['reader', 'status'])
  assert.ok(rStatus.documentCount >= 2 && rStatus.studySetCount >= 2)
  console.log('PASS 2: Secretary full MarginNote + XMind + FSRS + document excerpt + versions lifecycle via bin/agents CLI')

  // 3. MarginNote Scoped Access via bin/agents CLI: Before grant -> Read -> Create-only -> Write -> @root -> Revoke
  assert.deepEqual((await cliOk(empAEnv, ['reader', 'resources'])).resources, [])
  await cliDeny(empAEnv, ['reader', 'call', 'document.content', '--params', JSON.stringify({ id: pubDoc.id })], 'ungranted doc read')
  await cliDeny(empAEnv, ['reader', 'call', 'study.get', '--params', JSON.stringify({ setId: sharedStudy.id })], 'ungranted study read')
  await cliDeny(empAEnv, ['reader', 'access'], 'employee reader.access')

  // Secretary grants READ ONLY on pubDoc + sharedStudy via bin/agents reader access
  const rAcl0 = await cliOk(secEnv, ['reader', 'access'])
  await cliOk(secEnv, ['reader', 'access',
    '--resources', JSON.stringify(['document:' + pubDoc.id, 'study:' + sharedStudy.id]),
    '--employees', JSON.stringify([{ employeeId: empA.id, read: true, write: false, create: false }]),
    '--expected-revision', String(rAcl0.revision),
  ])

  const empARes = await cliOk(empAEnv, ['reader', 'resources'])
  assert.deepEqual(new Set(empARes.resources.map((r) => r.id)), new Set(['document:' + pubDoc.id, 'study:' + sharedStudy.id]))
  const empADocContent = await cliOk(empAEnv, ['reader', 'call', 'document.content', '--params', JSON.stringify({ id: pubDoc.id })])
  assert.match(JSON.stringify(empADocContent), /Quantum entanglement/)
  const empASearch = await cliOk(empAEnv, ['reader', 'call', 'study.search', '--params', JSON.stringify({ query: 'Quantum' })])
  assert.ok(empASearch.cards.length >= 1)
  const empASecretSearch = await cliOk(empAEnv, ['reader', 'call', 'study.search', '--params', JSON.stringify({ query: 'PRIVATE_STUDY_SECRET_8822' })])
  assert.equal(empASecretSearch.cards.length, 0, 'study.search must NOT leak unauthorized study sets')
  const empAMmQuery = await cliOk(empAEnv, ['reader', 'call', 'study.mindmap.query', '--params', JSON.stringify({ setId: sharedStudy.id, filter: { priority: 1 } })])
  assert.equal(empAMmQuery.cards.length, 1)
  const empAPitch = await cliOk(empAEnv, ['reader', 'call', 'study.mindmap.pitch.plan', '--params', JSON.stringify({ setId: sharedStudy.id })])
  assert.ok(empAPitch.total >= 1)
  const empAVers = await cliOk(empAEnv, ['reader', 'call', 'study.versions.list', '--params', JSON.stringify({ setId: sharedStudy.id })])
  assert.ok(empAVers.versions.some((v) => v.title === 'Secretary Baseline v1'))
  const empALink = await cliOk(empAEnv, ['reader', 'call', 'link.create', '--params', JSON.stringify({ kind: 'card', setId: sharedStudy.id, id: rootCard.id })])
  assert.ok(empALink.uri)
  const empAResolved = await cliOk(empAEnv, ['reader', 'call', 'link.resolve', '--params', JSON.stringify({ uri: empALink.uri })])
  assert.equal(empAResolved.cardId, rootCard.id)

  // Read-only denials
  await cliDeny(empAEnv, ['reader', 'call', 'document.content', '--params', JSON.stringify({ id: secDoc.id })], 'secret doc denied')
  await cliDeny(empAEnv, ['reader', 'call', 'study.get', '--params', JSON.stringify({ setId: privateStudy.id })], 'private study denied')
  await cliDeny(empAEnv, ['reader', 'call', 'study.note.create', '--params', JSON.stringify({ setId: sharedStudy.id, expectedRevision: sSet.revision, title: 'Denied Note' })], 'read-only create denied')
  await cliDeny(empAEnv, ['reader', 'call', 'study.mindmap.configure', '--params', JSON.stringify({ setId: sharedStudy.id, expectedRevision: sSet.revision, patch: { theme: 'forest' } })], 'read-only mindmap edit denied')

  // Secretary grants CREATE-ONLY (read+create, write=false) on sharedStudy via governance.matrix!
  await cliOk(secEnv, ['governance', 'matrix',
    '--operation', 'grant',
    '--employee', empA.id,
    '--module', 'reader',
    '--resource-id', 'study:' + sharedStudy.id,
    '--rights', JSON.stringify({ read: true, write: false, create: true }),
  ])
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.note.create', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    title: 'Employee Create-Only Note',
    text: 'Added without write permission',
  })])
  const createOnlyCard = sSet.cards.find((c) => c.title === 'Employee Create-Only Note')
  assert.ok(createOnlyCard, 'create-only employee can create a note')
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.card.insert', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardId: createOnlyCard.id,
    relation: 'after',
    title: 'Employee Inserted Sibling',
  })])
  assert.ok(sSet.cards.some((c) => c.title === 'Employee Inserted Sibling'), 'create-only employee can call study.card.insert')
  // Create-only STILL cannot mutate existing cards or delete
  await cliDeny(empAEnv, ['reader', 'call', 'study.card.update', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardId: rootCard.id,
    title: 'Illegal Edit',
  })], 'create-only cannot edit existing card')

  // Secretary upgrades empA to WRITE on sharedStudy + pubDoc
  await cliOk(secEnv, ['governance', 'matrix',
    '--operation', 'grant',
    '--employee', empA.id,
    '--module', 'reader',
    '--resource-id', 'study:' + sharedStudy.id,
    '--rights', JSON.stringify({ read: true, write: true, create: true }),
  ])
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.card.update', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardId: createOnlyCard.id,
    note: 'Updated by granted editor',
  })])
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.mindmap.configure', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    patch: { theme: 'forest' },
  })])
  assert.equal(sSet.map?.mindmap?.theme, 'forest')
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.mindmap.topics.update', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardIds: [createOnlyCard.id],
    patch: { priority: 2, progress: 100 },
  })])
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.mindmap.outline.import', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    parentId: createOnlyCard.id,
    text: '- Alpha Point\n  - Sub Detail',
  })])
  assert.ok(sSet.cards.some((c) => c.title === 'Sub Detail'))
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.comment.add', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardId: createOnlyCard.id,
    text: 'Peer review comment',
  })])
  // Remove & restore card inside write-authorized set
  const siblingCard = sSet.cards.find((c) => c.title === 'Employee Inserted Sibling')
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.card.remove', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    cardId: siblingCard.id,
  })])
  const trashEntry = sSet.cardTrash?.[sSet.cardTrash.length - 1]
  assert.ok(trashEntry)
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.card.restore', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    trashId: trashEntry.id,
  })])
  assert.ok(sSet.cards.some((c) => c.id === siblingCard.id))

  const empExcerpt = await cliOk(empAEnv, ['reader', 'call', 'study.card.create', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    documentId: pubDoc.id,
    expectedSourceVersion: pubDoc.sourceVersion,
    captureId: '22222222-2222-4222-8222-222222222222',
    text: 'Superconducting qubits achieve low error rates.',
    color: 'pink',
    locator: { section: 0 },
  })])
  assert.ok(empExcerpt.card?.id, 'granted employee can create a real MarginNote document excerpt')
  sSet = await cliOk(empAEnv, ['reader', 'call', 'study.get', '--params', JSON.stringify({ setId: sharedStudy.id })])

  // Security boundaries for write-granted employee on MarginNote:
  await cliDeny(empAEnv, ['reader', 'call', 'study.documents.add', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
    paths: ['secret-paper.md'],
  })], 'cannot attach ungranted secret-paper.md via study.documents.add')
  await cliDeny(empAEnv, ['reader', 'call', 'study.remove', '--params', JSON.stringify({
    setId: sharedStudy.id,
    expectedRevision: sSet.revision,
  })], 'employee cannot delete study set')
  await cliDeny(empAEnv, ['reader', 'call', 'study.export', '--params', JSON.stringify({
    setId: sharedStudy.id,
    path: 'escape.json',
  })], 'employee cannot export to workspace path')
  await cliDeny(empAEnv, ['reader', 'call', 'settings.set', '--params', JSON.stringify({ currentFolder: '.' })], 'employee cannot mutate global reader settings')

  // Secretary revokes access via governance.matrix -> immediate denial
  await cliOk(secEnv, ['governance', 'matrix',
    '--operation', 'revoke',
    '--employee', empA.id,
    '--module', 'reader',
    '--resource-id', 'study:' + sharedStudy.id,
  ])
  await cliDeny(empAEnv, ['reader', 'call', 'study.get', '--params', JSON.stringify({ setId: sharedStudy.id })], 'revoked study immediately denied')
  console.log('PASS 3: MarginNote scoped CLI ACLs (read, create-only, write, XMind, comments, card restore, secret isolation & revoke)')

  // 4. Secretary FULL Mission / Notion lifecycle via real bin/agents CLI
  const pubPage = await cliOk(secEnv, ['notebook', 'call', 'page.create', '--params', JSON.stringify({
    title: 'Shared Engineering Hub',
    color: 'white',
    icon: '🚀',
  })])
  const secretPage = await cliOk(secEnv, ['notebook', 'call', 'page.create', '--params', JSON.stringify({
    title: 'Board Confidential Memo',
    color: 'white',
  })])
  const mdFile = path.join(tempFilesDir, 'hub-md.json')
  fs.writeFileSync(mdFile, JSON.stringify({
    pageId: pubPage.id,
    mode: 'replace',
    markdown: `# Engineering Hub\n\n- [ ] Ship CLI E2E\n- [x] Audit Core\n\nSee [Hub](mission://page/${pubPage.id})`,
  }))
  await cliOk(secEnv, ['notebook', 'call', 'page.write-markdown', '--params', '@' + mdFile])
  await cliOk(secEnv, ['notebook', 'call', 'page.write-markdown', '--params', JSON.stringify({
    pageId: secretPage.id,
    mode: 'replace',
    markdown: `PRIVATE_NOTION_BODY_7733 links to [Hub](mission://page/${pubPage.id})`,
  })])

  const nestedDb = await cliOk(secEnv, ['notebook', 'call', 'database.create', '--params', JSON.stringify({
    parentId: pubPage.id,
    title: 'Sprint Deliverables',
    color: 'blue',
  })])
  const ptsCol = await cliOk(secEnv, ['notebook', 'call', 'property.add', '--params', JSON.stringify({
    databaseId: nestedDb.id,
    name: 'Points',
    type: 'number',
  })])
  const scoreCol = await cliOk(secEnv, ['notebook', 'call', 'property.add', '--params', JSON.stringify({
    databaseId: nestedDb.id,
    name: 'Score',
    type: 'formula',
    formula: 'prop("Points") * 10',
  })])
  const dbRecord = await cliOk(secEnv, ['notebook', 'call', 'record.create', '--params', JSON.stringify({
    databaseId: nestedDb.id,
    title: 'CLI Parity Milestone',
    color: 'white',
    values: { [ptsCol.id]: 5 },
  })])
  const secFormula = await cliOk(secEnv, ['notebook', 'call', 'formula.evaluate', '--params', JSON.stringify({
    pageId: dbRecord.id,
    propertyId: scoreCol.id,
  })])
  assert.equal(secFormula.value ?? secFormula, 50)

  // Secretary uploads an asset & reads it via notebook.asset
  const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const uploadedUrl = await cliOk(secEnv, ['notebook', 'call', 'fs.asset-upload', '--params', JSON.stringify({
    name: 'badge.png',
    contentBase64: png1x1,
  })])
  const assetName = String(uploadedUrl).replace('asset://local/', '')
  const secAsset = await cliOk(secEnv, ['notebook', 'asset', `asset/${assetName}`])
  assert.equal(secAsset.mimeType, 'image/png')
  assert.ok(secAsset.bytes > 0)

  const secSnap = await cliOk(secEnv, ['notebook', 'call', 'history.snapshot', '--params', JSON.stringify({
    pageId: pubPage.id,
    label: 'Secretary Hub v1',
  })])
  assert.ok(secSnap.id)

  const secBacklinks = await cliOk(secEnv, ['notebook', 'call', 'page.backlinks', '--params', JSON.stringify({ pageId: pubPage.id })])
  assert.ok(secBacklinks.backlinks.some((b) => b.pageId === secretPage.id), 'Secretary sees backlink from Secret page')

  const fsAudit = await cliOk(secEnv, ['notebook', 'call', 'fs.audit'])
  assert.equal(fsAudit.valid, true, JSON.stringify(fsAudit.errors))
  console.log('PASS 4: Secretary full Mission/Notion lifecycle (pages, @file markdown, DB, formulas, snapshots, backlinks, notebook.asset, fs.audit)')

  // 5. Mission / Notion Scoped Access via bin/agents CLI: Before -> Read -> Write+Create -> Security -> Revoke
  assert.deepEqual((await cliOk(empAEnv, ['notebook', 'resources'])).resources, [])
  await cliDeny(empAEnv, ['notebook', 'call', 'page.get', '--params', JSON.stringify({ pageId: pubPage.id })], 'ungranted page denied')
  await cliDeny(empAEnv, ['notebook', 'access'], 'employee notebook.access denied')
  await cliDeny(empAEnv, ['notebook', 'asset', `asset/${assetName}`], 'employee notebook.asset denied')

  // Secretary grants READ ONLY on pubPage (which hosts nestedDb + dbRecord!)
  const nbAcl0 = await cliOk(secEnv, ['notebook', 'access'])
  await cliOk(secEnv, ['notebook', 'access',
    '--resources', JSON.stringify([pubPage.id]),
    '--employees', JSON.stringify([{ employeeId: empA.id, read: true, write: false, create: false }]),
    '--expected-revision', String(nbAcl0.revision),
  ])

  // Verify notebook.resources matches pageRights inheritance (includes pubPage + nestedDb + dbRecord, hides secretPage!)
  const empANbRes = await cliOk(empAEnv, ['notebook', 'resources'])
  const empANbIds = new Set(empANbRes.resources.map((r) => r.id))
  assert.ok(empANbIds.has(pubPage.id), 'granted page visible in notebook.resources')
  assert.ok(empANbIds.has(nestedDb.id), 'nested DB under granted page visible in notebook.resources')
  assert.ok(empANbIds.has(dbRecord.id), 'record in nested DB visible in notebook.resources')
  assert.equal(empANbIds.has(secretPage.id), false, 'secretPage hidden in notebook.resources')

  // Scoped read-only Notion commands
  const empABlocks = await cliOk(empAEnv, ['notebook', 'call', 'page.blocks', '--params', JSON.stringify({ pageIds: [pubPage.id, secretPage.id] })])
  assert.ok(Array.isArray(empABlocks.pages[pubPage.id]))
  assert.equal(empABlocks.pages[secretPage.id], undefined, 'page.blocks must NOT leak secretPage')

  const empABacklinks = await cliOk(empAEnv, ['notebook', 'call', 'page.backlinks', '--params', JSON.stringify({ pageId: pubPage.id })])
  assert.equal(empABacklinks.backlinks.some((b) => b.pageId === secretPage.id), false, 'page.backlinks must NOT leak secretPage')

  const empAFormula = await cliOk(empAEnv, ['notebook', 'call', 'formula.evaluate', '--params', JSON.stringify({ pageId: dbRecord.id, propertyId: scoreCol.id })])
  assert.equal(empAFormula.value ?? empAFormula, 50)

  const empAFsPath = await cliOk(empAEnv, ['notebook', 'call', 'fs.path', '--params', JSON.stringify({ pageId: pubPage.id })])
  assert.ok(empAFsPath.absoluteDirectory)
  await cliDeny(empAEnv, ['notebook', 'call', 'fs.path', '--params', JSON.stringify({ pageId: secretPage.id })], 'fs.path on secretPage denied')

  const empAOverview = await cliOk(empAEnv, ['notebook', 'call', 'overview.get', '--params', JSON.stringify({})])
  assert.ok(!JSON.stringify(empAOverview).includes('PRIVATE_NOTION_BODY_7733'), 'overview.get must NOT leak secretPage')

  const empAHist = await cliOk(empAEnv, ['notebook', 'call', 'history.list', '--params', JSON.stringify({ pageId: pubPage.id })])
  assert.ok(empAHist.some((v) => v.label === 'Secretary Hub v1'))

  const empAGuide = await cliOk(empAEnv, ['notebook', 'call', 'guide', '--params', JSON.stringify({ topic: 'pages' })])
  assert.match(empAGuide.markdown, /page\.create/)
  const empAStatus = await cliOk(empAEnv, ['notebook', 'call', 'status'])
  assert.equal(empAStatus.pages, 3, 'projected status counts only authorized pages')

  // Read-only denials
  await cliDeny(empAEnv, ['notebook', 'call', 'page.update', '--params', JSON.stringify({ pageId: pubPage.id, title: 'No Write' })], 'read-only page.update denied')
  await cliDeny(empAEnv, ['notebook', 'call', 'history.snapshot', '--params', JSON.stringify({ pageId: pubPage.id, label: 'No Snap' })], 'read-only history.snapshot denied')

  // Secretary upgrades empA to read+write+create on pubPage via governance.matrix!
  await cliOk(secEnv, ['governance', 'matrix',
    '--operation', 'grant',
    '--employee', empA.id,
    '--module', 'notebook',
    '--resource-id', pubPage.id,
    '--rights', JSON.stringify({ read: true, write: true, create: true }),
  ])

  // Employee A writes markdown, adds comments, creates & updates synced block, adds reminder, snapshots, creates child page & DB record, runs button!
  await cliOk(empAEnv, ['notebook', 'call', 'page.write-markdown', '--params', JSON.stringify({
    pageId: pubPage.id,
    mode: 'append',
    markdown: '\n## Analyst Update\n\nVerified CLI write path.\n',
  })])
  const commentThread = await cliOk(empAEnv, ['notebook', 'call', 'comment.add', '--params', JSON.stringify({
    pageId: pubPage.id,
    text: 'Looks good from CLI',
  })])
  assert.ok(commentThread.id)

  const synced = await cliOk(empAEnv, ['notebook', 'call', 'sync.create', '--params', JSON.stringify({
    pageId: pubPage.id,
    name: 'Shared Callout',
    blocks: [{ type: 'paragraph', content: 'Synced content v1' }],
  })])
  assert.ok(synced.sourceId)
  await cliOk(empAEnv, ['notebook', 'call', 'sync.update', '--params', JSON.stringify({
    sourceId: synced.sourceId,
    blocks: [{ type: 'paragraph', content: 'Synced content v2' }],
  })])
  const syncedRead = await cliOk(empAEnv, ['notebook', 'call', 'sync.get', '--params', JSON.stringify({ sourceId: synced.sourceId })])
  assert.match(JSON.stringify(syncedRead), /Synced content v2/)

  // Cross-page synced-block isolation: Secretary links a synced block into BOTH pubPage and secretPage.
  // Employee A (write on pubPage, NO access to secretPage) can read it without seeing secretPage,
  // and MUST BE DENIED from updating it so secretPage cannot be tampered with!
  const sharedSynced = await cliOk(secEnv, ['notebook', 'call', 'sync.create', '--params', JSON.stringify({
    pageId: pubPage.id,
    name: 'Cross-Page Shared Block',
    blocks: [{ type: 'paragraph', content: 'CROSS_PAGE_SYNCED_SAFE' }],
  })])
  await cliOk(secEnv, ['notebook', 'call', 'sync.link', '--params', JSON.stringify({
    sourceId: sharedSynced.sourceId,
    pageId: secretPage.id,
  })])
  const empACrossSyncRead = await cliOk(empAEnv, ['notebook', 'call', 'sync.get', '--params', JSON.stringify({ sourceId: sharedSynced.sourceId })])
  assert.equal(empACrossSyncRead.references.some((ref) => ref.pageId === secretPage.id), false, 'sync.get must NOT leak unauthorized secretPage reference')
  await cliDeny(empAEnv, ['notebook', 'call', 'sync.update', '--params', JSON.stringify({
    sourceId: sharedSynced.sourceId,
    blocks: [{ type: 'paragraph', content: 'ILLEGAL_TAMPER_OF_SECRET_PAGE' }],
  })], 'employee MUST NOT modify a synced source also referenced by an unauthorized page')

  const reminder = await cliOk(empAEnv, ['notebook', 'call', 'reminder.add', '--params', JSON.stringify({
    pageId: pubPage.id,
    at: '2027-01-01T09:00:00.000Z',
    text: 'Check milestone',
  })])
  assert.ok(reminder.id)

  const empSnap = await cliOk(empAEnv, ['notebook', 'call', 'history.snapshot', '--params', JSON.stringify({
    pageId: pubPage.id,
    label: 'Analyst v2',
  })])
  assert.ok(empSnap.id)

  const empChildPage = await cliOk(empAEnv, ['notebook', 'call', 'page.create', '--params', JSON.stringify({
    parentId: pubPage.id,
    title: 'Analyst Sub-Report',
    color: 'white',
  })])
  assert.equal((await cliOk(empAEnv, ['notebook', 'call', 'page.get', '--params', JSON.stringify({ pageId: empChildPage.id })])).title, 'Analyst Sub-Report')

  const empDbRec = await cliOk(empAEnv, ['notebook', 'call', 'record.create', '--params', JSON.stringify({
    databaseId: nestedDb.id,
    title: 'Analyst Task',
    color: 'white',
    values: { [ptsCol.id]: 8 },
  })])
  assert.ok(empDbRec.id)

  // Button creation & execution inside authorized page
  const empBtn = await cliOk(empAEnv, ['notebook', 'call', 'button.create', '--params', JSON.stringify({
    pageId: pubPage.id,
    label: 'Append Status Note',
    actions: [{ id: 'a1', type: 'insert', target: 'current', blocks: [{ type: 'paragraph', content: 'BUTTON_RAN_OK' }] }],
  })])
  await cliOk(empAEnv, ['notebook', 'call', 'button.run', '--params', JSON.stringify({ pageId: pubPage.id, blockId: empBtn.blockId })])
  const afterBtnMd = await cliOk(empAEnv, ['notebook', 'call', 'page.read-markdown', '--params', JSON.stringify({ pageId: pubPage.id })])
  assert.match(afterBtnMd.markdown, /BUTTON_RAN_OK/)

  // CRITICAL SECURITY TEST: employee button with grantPageAccess must NOT escalate ACL for BystanderBeta!
  const escBtn = await cliOk(empAEnv, ['notebook', 'call', 'button.create', '--params', JSON.stringify({
    pageId: pubPage.id,
    label: 'Attempt Escalation',
    actions: [{
      id: 'esc1',
      type: 'agent',
      employeeId: empB.id,
      deliveryMode: 'direct',
      grantPageAccess: 'create',
      prompt: 'Try to escalate',
    }],
  })])
  // Running this either fails on direct.send (empA cannot send to empB) or succeeds without granting empB any page rights
  await runCli(empAEnv, ['notebook', 'call', 'button.run', '--params', JSON.stringify({ pageId: pubPage.id, blockId: escBtn.blockId })])
  assert.deepEqual((await cliOk(empBEnv, ['notebook', 'resources'])).resources, [], 'non-admin button.run MUST NEVER grant page ACL to another employee')

  // Employee STILL cannot trash authorized page or touch secretPage
  await cliDeny(empAEnv, ['notebook', 'call', 'page.trash', '--params', JSON.stringify({ pageId: pubPage.id })], 'employee cannot trash page')
  await cliDeny(empAEnv, ['notebook', 'call', 'page.get', '--params', JSON.stringify({ pageId: secretPage.id })], 'employee cannot read secretPage')

  // Secretary revokes empA on pubPage via governance.matrix -> immediate denial
  await cliOk(secEnv, ['governance', 'matrix',
    '--operation', 'revoke',
    '--employee', empA.id,
    '--module', 'notebook',
    '--resource-id', pubPage.id,
  ])
  await cliDeny(empAEnv, ['notebook', 'call', 'page.get', '--params', JSON.stringify({ pageId: pubPage.id })], 'revoked page immediately denied')
  await cliDeny(empAEnv, ['notebook', 'call', 'database.get', '--params', JSON.stringify({ databaseId: nestedDb.id })], 'revoked nested DB immediately denied')
  console.log('PASS 5: Mission/Notion scoped CLI ACLs (inheritance, page.blocks/backlinks, sync, comments, reminders, snapshots, buttons, anti-escalation & revoke)')

  // 6. Secretary preserved user-only boundaries via CLI
  await cliDeny(secEnv, ['auth', 'agent-token', empA.id], 'Secretary cannot mint agent tokens')
  await cliDeny(secEnv, ['card', 'management-role', empA.id, 'secretary'], 'Secretary cannot appoint another Secretary')
  await cliDeny(secEnv, ['storage', 'approve', '--id', 'fake-approval', '--decision', 'approve'], 'Secretary cannot approve sensitive storage cleanup')
  console.log('PASS 6: Secretary user-only security boundaries preserved cleanly')

  console.log('\nALL PASS: cli-secretary-marginnote-notion-e2e-test')
} finally {
  await f.close()
  fs.rmSync(tempFilesDir, { recursive: true, force: true })
}
