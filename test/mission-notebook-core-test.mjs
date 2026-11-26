// Mission Super-Notion Notebook Core, legacy migration, ACL & workflow orchestration tests; disposable Core & deterministic fixture only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {fixtureCore} from './fixtures/headless-core.mjs'

const root=path.resolve(import.meta.dirname,'..')
const bundleDir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ac-notebook-core-bundle-')))
fs.symlinkSync(path.join(root,'node_modules'),path.join(bundleDir,'node_modules'),'dir')
const entry=process.env.AEXUS_BOT_TEST_CORE_ENTRY??path.join(bundleDir,'daemon.cjs')
if(!process.env.AEXUS_BOT_TEST_CORE_ENTRY){
  await build({
    entryPoints:[path.join(root,'src/main/daemon.ts')],
    outfile:entry,
    bundle:true,
    platform:'node',
    format:'cjs',
    packages:'external',
    define:{__AGENTS_PROJECT_ROOT__:JSON.stringify(root)},
    logLevel:'silent',
  })
}

const f=await fixtureCore({},entry)
const rpc=async(cmd,args={},token=null)=>{const r=await f.request(token,cmd,args);assert.ok(r.ok,cmd+': '+r.error);return r.data}
const denied=async(cmd,args,token=null)=>{const r=await f.request(token,cmd,args);assert.equal(r.ok,false,cmd+' should have been denied');return r}
const notebook=(method,params={},token=null)=>rpc('notebook.call',{method,params},token)

try{
  // 1. Verify MiniNotion, MarginReader, and CloudHosts plugins are gone & create employees before legacy seeding test
  const plugins=await rpc('plugin.list')
  assert.deepEqual(plugins,[],'Retired built-in plugins removed cleanly')
  for(const removed of ['mininotion','margin-reader','cloud-hosts'])assert.equal((await f.request(null,'plugin.describe',{id:removed})).ok,false)

  const reader=await f.create('Reader','employee')
  const worker=await rpc('card.create',{title:'WorkflowBot',folderName:'workflow-bot',engine:'codex',model:'gpt-6-luna',effort:'low'})
  await f.ready(worker.id)
  const secretary=await f.create('ChiefSecretary','secretary')

  // 2. Seed legacy ~/workspaces/mini-notion-workspace + plugin-access.json and verify automatic migration on startup
  await f.stop()
  const notebookRoot=path.join(f.env.AEXUS_BOT_HOME,'mission-notebook')
  const legacyRoot=path.join(f.env.AEXUS_BOT_HOME,'workspaces','mini-notion-workspace')
  const legacyPageDir=path.join(legacyRoot,'Legacy Main')
  fs.rmSync(notebookRoot,{recursive:true,force:true})
  fs.mkdirSync(path.join(legacyRoot,'.aexus-bot'),{recursive:true})
  fs.writeFileSync(path.join(legacyRoot,'.aexus-bot','legacy-import.json'),JSON.stringify({version:1,completed:true}))
  fs.mkdirSync(legacyPageDir,{recursive:true})
  fs.writeFileSync(path.join(legacyPageDir,'index.mininotion.json'),JSON.stringify({
    format:'mininotion.page/v1',
    page:{
      id:'legacy_main',
      title:'Legacy Main',
      parentId:null,
      icon:'📄',
      color:'white',
      blocks:[{id:'b_legacy',type:'paragraph',props:{},content:[{type:'text',text:'LEGACY_MIGRATED_BODY',styles:{}}],children:[]}],
      values:{},
      createdAt:1000,
      updatedAt:1000,
    },
  }))
  fs.writeFileSync(path.join(f.env.AEXUS_BOT_HOME,'plugin-access.json'),JSON.stringify({
    '/legacy/mini-notion-workspace':{
      plugin:'mininotion',
      workspace:'/legacy/mini-notion-workspace',
      revision:4,
      grants:[{employeeId:reader.id,resourceId:'legacy_main',read:true,write:false,create:false}],
    },
  }))

  await f.start()
  const readerToken=await f.token(reader.id),workerToken=await f.token(worker.id),secretaryToken=await f.token(secretary.id)

  const st=await rpc('notebook.status')
  const migratedMd=await notebook('page.read-markdown',{pageId:'legacy_main'},readerToken)
  assert.match(migratedMd.markdown,/LEGACY_MIGRATED_BODY/,'migrated page & reader ACL intact')
  assert.equal(fs.existsSync(notebookRoot),true,'mission-notebook root migrated')
  assert.equal(fs.existsSync(path.join(notebookRoot,'.aexus-bot')),false,'legacy .aexus-bot cleaned on migration')
  assert.equal(fs.existsSync(path.join(f.env.AEXUS_BOT_HOME,'mission-notebook-access.json')),true,'mission-notebook-access.json migrated')
  console.log('PASS legacy mini-notion-workspace & plugin-access.json migrated cleanly into mission-notebook')

  // 3. Status, Guide, Methods, Page CRUD, 10-layout Database, Formulas & Audit
  assert.equal(path.resolve(st.root),path.resolve(notebookRoot))
  assert.ok(st.pageCount>=1)
  assert.match((await rpc('notebook.guide',{topic:'workflows'})).markdown,/button\.\*/)
  assert.ok((await rpc('notebook.methods',{query:'button'})).commands.some(c=>c.method==='button.create'))

  const mainPage=await notebook('page.create',{title:'Q4 Launch Spec',color:'white'})
  const childPage=await notebook('page.create',{title:'Release Checklist',parentId:mainPage.id,color:'white'})
  await notebook('page.write-markdown',{
    pageId:childPage.id,
    mode:'replace',
    markdown:'## Checklist\n\n| Item | Owner |\n| --- | --- |\n| Build | Core |\n',
  })
  const childMd=await notebook('page.read-markdown',{pageId:childPage.id})
  assert.match(childMd.markdown,/\|\s*Item\s*\|\s*Owner\s*\|/)

  const db=await notebook('database.create',{parentId:mainPage.id,title:'Delivery Tracker',color:'white'})
  const layouts=['table','board','gallery','list','calendar','timeline','chart','feed','form','plan']
  const existingViews=new Set((await notebook('view.list',{databaseId:db.id})).map(v=>v.type))
  for(const layout of layouts){
    if(!existingViews.has(layout))await notebook('view.create',{databaseId:db.id,type:layout,name:'View '+layout})
  }
  const allViews=await notebook('view.list',{databaseId:db.id})
  for(const layout of layouts)assert.ok(allViews.some(v=>v.type===layout),'missing layout '+layout)

  const amountCol=await notebook('property.add',{databaseId:db.id,name:'Amount',type:'number'})
  const doubleCol=await notebook('property.add',{databaseId:db.id,name:'Double',type:'formula',formula:'prop("Amount") * 2'})
  const rec=await notebook('record.create',{databaseId:db.id,title:'Release Candidate',color:'white',values:{[amountCol.id]:21}})
  const records=await notebook('record.list',{databaseId:db.id,viewId:allViews.find(v=>v.type==='table').id})
  const recRow=records.find(r=>r.id===rec.id)
  assert.equal(recRow?.computed?.[doubleCol.id],42,'formula evaluated correctly in record.list computed values')
  const renderedTable=await notebook('view.render',{databaseId:db.id,viewId:allViews.find(v=>v.type==='table').id})
  assert.ok(renderedTable&&JSON.stringify(renderedTable).includes('42'),'formula rendered in view.render')

  const audit=await notebook('fs.audit')
  assert.equal(audit.valid,true,JSON.stringify(audit.errors))
  assert.deepEqual(audit.errors,[])
  const pageAudit=await notebook('page.audit',{pageId:mainPage.id})
  assert.ok(pageAudit.pages.some(p=>p.id===childPage.id))
  console.log('PASS notebook status, guide, methods, markdown, 10-layout database, formula rollup & fs.audit')

  // 4. Per-page ACLs, Secretary automatic rights & atomic bulk updates
  await denied('notebook.call',{method:'page.get',params:{pageId:mainPage.id}},workerToken)
  assert.equal((await notebook('page.get',{pageId:mainPage.id},secretaryToken)).id,mainPage.id)
  const aclBefore=await rpc('notebook.access',{},secretaryToken)
  await denied('notebook.access',{
    updates:[
      {employeeId:worker.id,resourceId:mainPage.id,read:true,write:true,create:false},
      {employeeId:worker.id,resourceId:'nonexistent_resource',read:true,write:false,create:false},
    ],
    expectedRevision:aclBefore.revision,
  },secretaryToken)
  assert.deepEqual((await rpc('notebook.access',{},secretaryToken)).grants,aclBefore.grants,'atomic bulk access rollback')
  await rpc('notebook.access',{
    resourceIds:[mainPage.id],
    employees:[{employeeId:worker.id,read:true,write:false,create:true}],
    expectedRevision:aclBefore.revision,
  },secretaryToken)
  const workerChild=await notebook('page.create',{parentId:mainPage.id,title:'Worker Created Subpage',color:'white'},workerToken)
  assert.equal((await notebook('page.get',{pageId:workerChild.id},workerToken)).title,'Worker Created Subpage')
  console.log('PASS per-page read/create ACLs, Secretary global access, and atomic access rollback')

  // 5. Super-Notion Workflow Button orchestrating Agent (with grantPageAccess), Supervised Mission & Interval Schedule
  const wfPage=await notebook('page.create',{title:'AI Workflow Launchpad',color:'white'})
  const btn=await notebook('button.create',{
    pageId:wfPage.id,
    label:'Launch Pipeline',
    actions:[
      {
        id:'step_agent',
        type:'agent',
        employeeId:worker.id,
        deliveryMode:'direct',
        grantPageAccess:'write',
        prompt:'Inspect page {{title}} ({{pageId}})',
      },
      {
        id:'step_mission',
        type:'mission',
        employeeIds:[worker.id],
        missionType:'supervised',
        reminderSeconds:1800,
        grantPageAccess:'read',
        title:'Goal {{title}}',
        prompt:'Deliver review for {{title}}',
      },
      {
        id:'step_schedule',
        type:'schedule',
        employeeId:worker.id,
        scheduleKind:'interval',
        everySeconds:3600,
        grantPageAccess:'read',
        title:'Digest {{title}}',
        prompt:'Check updates for {{title}}',
      },
    ],
  })
  assert.ok(btn.blockId)

  const runResult=await notebook('button.run',{pageId:wfPage.id,blockId:btn.blockId})
  assert.ok(runResult,'button.run succeeded')

  // Verify auto page ACL elevation on wfPage for worker
  const wfRight=await notebook('page.get',{pageId:wfPage.id},workerToken)
  assert.equal(wfRight.title,'AI Workflow Launchpad')
  await notebook('page.update',{pageId:wfPage.id,title:'AI Workflow Updated'},workerToken)
  assert.equal((await notebook('page.get',{pageId:wfPage.id})).title,'AI Workflow Updated')

  // Verify mission created with supervised secretary
  const missions=await rpc('mission.list')
  const createdMission=missions.find(m=>m.name==='Goal AI Workflow Launchpad')
  assert.ok(createdMission,'supervised mission created by workflow button')
  assert.equal(createdMission.type,'supervised')
  assert.equal(createdMission.secretaryId,secretary.id)

  // Verify interval schedule created
  const schedules=await rpc('schedule.list')
  const createdSchedule=schedules.find(s=>s.name==='Digest AI Workflow Launchpad')
  assert.ok(createdSchedule,'interval schedule created by workflow button')
  assert.equal(createdSchedule.action.employeeId,worker.id)

  // Wait for direct message delivery on worker
  await f.until(async()=>{
    const hist=await rpc('direct.history',{employee:worker.id,limit:20})
    return hist.items?.some(m=>typeof m.text==='string'&&m.text.includes('Inspect page AI Workflow Launchpad ('+wfPage.id+')'))
  },'direct workflow prompt delivered to worker')
  console.log('PASS /workflow button orchestrates agent direct.send + grantPageAccess, supervised mission, and interval schedule')

  // 6. Mermaid block, smart CSV database import, named history snapshots, currency formula aliases & Exports/ ignore
  const diagramPage=await notebook('page.create',{
    title:'Architecture Diagram',
    color:'white',
    blocks:[
      {type:'heading',props:{level:1},content:'System Flow'},
      {type:'mermaid',props:{code:'flowchart LR\n  A[Client] --> B[Node Core]\n  B --> C[(SQLite)]',mode:'preview'}},
    ],
  })
  const exportedDiagramMd=await notebook('page.read-markdown',{pageId:diagramPage.id})
  assert.match(exportedDiagramMd.markdown,/flowchart LR/,'mermaid block exports cleanly as fenced code in markdown')

  await notebook('history.snapshot',{pageId:diagramPage.id,label:'Initial v1 Diagram'})
  await notebook('page.update',{pageId:diagramPage.id,title:'Architecture Diagram v2'})
  const versions=await notebook('history.list',{pageId:diagramPage.id})
  assert.ok(versions.some(v=>v.label==='Initial v1 Diagram'),'named snapshot persisted with label')
  const v1=versions.find(v=>v.label==='Initial v1 Diagram')
  await notebook('history.restore',{pageId:diagramPage.id,versionId:v1.id})
  assert.equal((await notebook('page.get',{pageId:diagramPage.id})).title,'Architecture Diagram','history.restore restores snapshot cleanly')

  const csvImport=await notebook('file.import',{
    name:'Roadmap.csv',
    content:'Feature,Status,Done,Budget,LaunchDate,SpecURL\nMermaid Block,Shipped,true,1200,2026-11-20,https://example.com/mermaid\nCSV Infer,In Progress,false,850,2026-11-25,https://example.com/csv\n',
  })
  assert.equal(csvImport.pages.length,3,'CSV import creates 1 database root page + 2 record pages')
  const csvDbPage=await notebook('page.get',{pageId:csvImport.pages[0]})
  assert.ok(csvDbPage.database,'imported CSV page is a database')
  const colByType=Object.fromEntries(csvDbPage.database.columns.map(c=>[c.name,c.type]))
  assert.equal(colByType.Status,'select','Status inferred as select')
  assert.equal(colByType.Done,'checkbox','Done inferred as checkbox')
  assert.equal(colByType.Budget,'number','Budget inferred as number')
  assert.equal(colByType.LaunchDate,'date','LaunchDate inferred as date')
  assert.equal(colByType.SpecURL,'url','SpecURL inferred as url')
  const csvViews=await notebook('view.list',{databaseId:csvDbPage.id})
  assert.ok(csvViews.some(v=>v.type==='table')&&csvViews.some(v=>v.type==='board')&&csvViews.some(v=>v.type==='calendar'),'CSV database auto-creates Table, Board & Calendar views')

  const rmbCol=await notebook('property.add',{databaseId:csvDbPage.id,name:'PriceCNY',type:'formula',formula:'formatNumber(prop("Budget"), "rmb")'})
  const csvRows=await notebook('record.list',{databaseId:csvDbPage.id,viewId:csvViews.find(v=>v.type==='table').id})
  assert.ok(String(csvRows[0]?.computed?.[rmbCol.id]||'').includes('1,200'),'currency alias rmb -> CNY formats cleanly without RangeError')

  await notebook('file.export',{pageId:diagramPage.id,type:'md',output:'Exports/diagram.md'})
  const allListedPages=await notebook('page.list')
  assert.equal(allListedPages.some(p=>p.title==='diagram'||String(p.sourceFile?.path||'').startsWith('Exports/')),false,'Exports/ directory ignored by folder scanner')
  console.log('PASS mermaid block, smart CSV column inference + multi-view DB, named snapshots + restore, currency formula alias & Exports/ exclusion')

  // 7. Page Lock (page.locked) Security Boundary: block Agent/Secretary unlock & all locked-page mutations/history.restore/file writes
  const secSpace=await notebook('space.create',{title:'Classified Spec v1',color:'white'})
  await notebook('page.write-markdown',{pageId:secSpace.id,mode:'replace',markdown:'# Classified\n\nORIGINAL_LOCKED_BODY\n'})
  const initAttachment=await notebook('file.create',{pageId:secSpace.id,name:'evidence.txt',content:'IMMUTABLE_EVIDENCE_V1'})
  assert.ok(initAttachment?.id,'initial space file created before lock')
  const snapV1=await notebook('history.snapshot',{pageId:secSpace.id,label:'Pre-Lock v1'})
  assert.ok(snapV1?.id,'snapshot taken before v2 & lock')
  await notebook('page.update',{pageId:secSpace.id,title:'Classified Spec v2'})

  const aclForLock=await rpc('notebook.access')
  await rpc('notebook.access',{
    resourceIds:[secSpace.id],
    employees:[{employeeId:worker.id,read:true,write:true,create:true}],
    expectedRevision:aclForLock.revision,
  })

  // Lock page as real human user
  const lockedState=await notebook('page.update',{pageId:secSpace.id,locked:true})
  assert.equal(lockedState.locked,true,'human operator locked the page')

  // 7a. Worker Agent (with explicit write+create ACL) CANNOT unlock or tamper with locked page
  const errWorkerUnlockOnly=await denied('notebook.call',{method:'page.update',params:{pageId:secSpace.id,locked:false}},workerToken)
  assert.match(errWorkerUnlockOnly.error,/锁定|解锁|PAGE_LOCKED/i)
  await denied('notebook.call',{method:'page.update',params:{pageId:secSpace.id,locked:false,title:'Worker Pwned'}},workerToken)
  await denied('notebook.call',{method:'page.update',params:{pageId:secSpace.id,title:'Worker Direct Tamper'}},workerToken)
  await denied('notebook.call',{method:'page.update',params:{pageId:secSpace.id,icon:'💀',color:'red'}},workerToken)
  await denied('notebook.call',{method:'page.write-markdown',params:{pageId:secSpace.id,mode:'append',markdown:'TAMPER'}},workerToken)
  await denied('notebook.call',{method:'block.append',params:{pageId:secSpace.id,blocks:[{type:'paragraph',content:'TAMPER'}]}},workerToken)
  await denied('notebook.call',{method:'comment.add',params:{pageId:secSpace.id,text:'Tamper comment'}},workerToken)
  await denied('notebook.call',{method:'page.create',params:{parentId:secSpace.id,title:'Unauthorized Child',color:'white'}},workerToken)
  await denied('notebook.call',{method:'history.restore',params:{pageId:secSpace.id,versionId:snapV1.id}},workerToken)

  // 7b. Secretary Agent (appAdministrator === true, yet principal.kind === 'agent') ALSO CANNOT unlock or mutate locked page
  const errSecUnlock=await denied('notebook.call',{method:'page.update',params:{pageId:secSpace.id,locked:false}},secretaryToken)
  assert.match(errSecUnlock.error,/锁定|解锁|PAGE_LOCKED/i)
  await denied('notebook.call',{method:'page.update',params:{pageId:secSpace.id,locked:false,title:'Secretary Pwned'}},secretaryToken)
  const currentSecPage=await notebook('page.get',{pageId:secSpace.id},secretaryToken)
  await denied('notebook.call',{
    method:'workspace.patch',
    params:{
      patch:{
        id:'sec_unlock_attempt',
        pages:[{id:secSpace.id,before:currentSecPage,after:{...currentSecPage,locked:false,title:'Patched By Secretary'}}],
      },
    },
  },secretaryToken)
  await denied('notebook.call',{method:'history.restore',params:{pageId:secSpace.id,versionId:snapV1.id}},secretaryToken)
  await denied('notebook.call',{method:'file.create',params:{pageId:secSpace.id,name:'sec-evil.txt',content:'x'}},secretaryToken)
  await denied('notebook.call',{method:'file.write-content',params:{pageId:secSpace.id,fileId:initAttachment.id,content:'tampered'}},secretaryToken)
  await denied('notebook.call',{method:'space.remove-file',params:{pageId:secSpace.id,fileId:initAttachment.id}},secretaryToken)
  await denied('notebook.call',{method:'page.trash',params:{pageId:secSpace.id}},secretaryToken)
  await denied('notebook.call',{method:'page.purge',params:{pageId:secSpace.id,confirm:true}},secretaryToken)

  // 7c. Even for human user, while page remains locked, history.restore, file writes/deletes, and non-unlock property edits are blocked
  await denied('notebook.call',{method:'history.restore',params:{pageId:secSpace.id,versionId:snapV1.id}})
  const uploadProbeFile=path.join(notebookRoot,'upload-probe.txt')
  fs.writeFileSync(uploadProbeFile,'UPLOAD_PROBE')
  await denied('notebook.call',{method:'space.upload',params:{pageId:secSpace.id,path:'upload-probe.txt'}})
  fs.rmSync(uploadProbeFile,{force:true})
  await denied('notebook.call',{method:'file.create',params:{pageId:secSpace.id,name:'blocked.txt',content:'nope'}})
  await denied('notebook.call',{method:'file.write-content',params:{pageId:secSpace.id,fileId:initAttachment.id,content:'overwritten'}})
  await denied('notebook.call',{method:'space.remove-file',params:{pageId:secSpace.id,fileId:initAttachment.id}})
  await denied('notebook.call',{method:'file.remove',params:{pageId:secSpace.id,fileId:initAttachment.id}})
  await denied('notebook.call',{method:'page.update',params:{pageId:secSpace.id,icon:'🚫',color:'gray'}})
  await denied('notebook.call',{method:'comment.add',params:{pageId:secSpace.id,text:'Blocked comment while locked'}})

  // Verify zero corruption on page metadata, blocks, and file bytes
  const verifyStillLocked=await notebook('page.get',{pageId:secSpace.id})
  assert.equal(verifyStillLocked.locked,true,'page remains locked after all rejected bypass attempts')
  assert.equal(verifyStillLocked.title,'Classified Spec v2','locked page title untouched')
  assert.equal((await notebook('file.read',{pageId:secSpace.id,fileId:initAttachment.id})).content,'IMMUTABLE_EVIDENCE_V1','locked page attachment bytes untouched')
  assert.equal((await notebook('file.list',{pageId:secSpace.id})).length,1,'no rogue attachments added to locked page')

  // 7d. Real human user unlocks cleanly, restoring normal page/history/file editing
  const unlockedByHuman=await notebook('page.update',{pageId:secSpace.id,locked:false})
  assert.equal(unlockedByHuman.locked,false,'real human operator unlocked page')
  await notebook('file.write-content',{pageId:secSpace.id,fileId:initAttachment.id,content:'UPDATED_AFTER_UNLOCK'})
  assert.equal((await notebook('file.read',{pageId:secSpace.id,fileId:initAttachment.id})).content,'UPDATED_AFTER_UNLOCK')
  const extraFile=await notebook('file.create',{pageId:secSpace.id,name:'post-unlock.txt',content:'OK'})
  assert.ok(extraFile?.id)
  await notebook('space.remove-file',{pageId:secSpace.id,fileId:extraFile.id})
  await notebook('history.restore',{pageId:secSpace.id,versionId:snapV1.id})
  assert.equal((await notebook('page.get',{pageId:secSpace.id})).title,'Classified Spec v1','history.restore succeeds after human unlock')
  await notebook('page.update',{pageId:secSpace.id,title:'Worker Collaborated Post-Unlock'},workerToken)
  assert.equal((await notebook('page.get',{pageId:secSpace.id})).title,'Worker Collaborated Post-Unlock','granted agent resumes editing after human unlock')
  console.log('PASS page.locked enforces human-only unlock and blocks Agent/Secretary/history.restore/file-write-delete tampering')
}finally{
  await f.close()
  fs.rmSync(bundleDir,{recursive:true,force:true,maxRetries:10,retryDelay:100})
}
