// Mission unified single database view-set fusion + multi-page task placement + strict page-deletion cascade & undo/restore test (hidden Desktop + headless Web); disposable state and 0 paid model calls.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {chromium,_electron as electron,expect} from '@playwright/test'
import {fixtureCore} from './fixtures/headless-core.mjs'
import {desktopExecutable} from './fixtures/desktop-app.mjs'

const root=process.cwd(),require=createRequire(import.meta.url),web=process.argv.includes('--web'),mode=web?'web':'desktop'
const out=path.resolve(process.env.AEXUS_BOT_TEST_ARTIFACTS||'artifacts/mission-lifecycle/'+mode)
fs.mkdirSync(out,{recursive:true})
const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r))

let f,page,app,browser
const checks=[],errors=[]
const pass=text=>{checks.push(text);console.log('PASS '+mode+': '+text)}

try{
  const application=process.env.AEXUS_BOT_TEST_APP
  f=await fixtureCore({
    ...(application?{AEXUS_BOT_BUILTIN_PLUGINS:path.join(application,'Contents/Resources/plugins')}:{}),
    ...(web?{AEXUS_BOT_WEB:'1',AEXUS_BOT_WEB_PORT:String(port)}:{}),
  })
  const core=async(cmd,args={})=>{const r=await f.request(null,cmd,args);assert.ok(r.ok,cmd+': '+r.error);return r.data}
  await core('settings.set',{language:'en'})
  const worker=await core('card.create',{title:'Schedule Steward',folderName:'schedule-steward',engine:'codex',model:'gpt-6-luna',effort:'low'})
  await f.ready(worker.id)

  // Seed 2 existing scheduled tasks + a legacy Mission page on disk that has 3 duplicate databaseView blocks (primary + Calendar View + Status Board + 1 custom filtered view)
  const legacyJob1=await core('schedule.create',{
    spec:{
      name:'Legacy Seeded Digest',
      enabled:false,
      action:{type:'agent',employeeId:worker.id,prompt:'Compile seeded digest'},
      rule:{kind:'weekly',days:[1,3,5],time:'09:00',timezone:'Asia/Shanghai'},
      plan:{priority:'normal',tags:['p:legacy_center_page'],notes:''},
    },
  })
  const legacyJob2=await core('schedule.create',{
    spec:{
      name:'Legacy Seeded Healthcheck',
      enabled:false,
      action:{type:'agent',employeeId:worker.id,prompt:'Check seeded health'},
      rule:{kind:'interval',everySeconds:3600},
      plan:{priority:'high',tags:['p:legacy_center_page'],notes:''},
    },
  })

  await f.stop()

  const nbRoot=path.join(f.env.AEXUS_BOT_HOME,'mission-notebook')
  const nbData=path.join(nbRoot,'.mininotion')
  const centerDir=path.join(nbRoot,'Agent Scheduled & Follow-up Task Center')
  fs.mkdirSync(nbData,{recursive:true})
  fs.mkdirSync(centerDir,{recursive:true})
  fs.writeFileSync(path.join(nbData,'collection.json'),JSON.stringify({format:'mininotion.collection/v1'}))

  const hostPage={
    id:'legacy_center_page',
    title:'Agent Scheduled & Follow-up Task Center',
    parentId:null,
    icon:'🗓️',
    color:'white',
    fullWidth:true,
    blocks:[
      {
        id:'blk_primary_db',
        type:'databaseView',
        props:{databaseId:'legacy_task_db',linked:false,title:'Agent Task Master Database',viewState:''},
        children:[],
      },
      {
        id:'blk_dup_calendar',
        type:'databaseView',
        props:{
          databaseId:'legacy_task_db',
          linked:true,
          title:'Calendar View',
          viewState:JSON.stringify({id:'v_dup_cal',name:'Calendar',type:'calendar',calendarBy:'task_schedule',calendarMode:'month'}),
        },
        children:[],
      },
      {
        id:'blk_dup_board',
        type:'databaseView',
        props:{
          databaseId:'legacy_task_db',
          linked:true,
          title:'Execution Status Board',
          viewState:JSON.stringify({id:'v_dup_board',name:'Status Board',type:'board',groupBy:'task_status',colorColumns:true}),
        },
        children:[],
      },
      {
        id:'blk_custom_filtered',
        type:'databaseView',
        props:{
          databaseId:'legacy_task_db',
          linked:true,
          title:'Urgent Filter View',
          viewState:JSON.stringify({
            id:'v_custom_high',
            name:'High Priority Only',
            type:'list',
            filters:{id:'fg_1',conjunction:'and',rules:[{id:'fr_1',property:'task_priority',operator:'is',value:'High'}]},
          }),
        },
        children:[],
      },
    ],
    values:{},
    createdAt:1000,
    updatedAt:1000,
  }

  const dbPage={
    id:'legacy_task_db',
    title:'Agent Task Master Database',
    parentId:'legacy_center_page',
    icon:'📋',
    color:'white',
    fullWidth:true,
    blocks:[],
    values:{},
    database:{
      view:'table',
      activeViewId:'v_table',
      columns:[
        {id:'task_kind',name:'Type',type:'select',options:['One-time','Recurring','Event-driven','Supervised']},
        {id:'task_status',name:'Status',type:'select',options:['Scheduled','Paused','Completed']},
        {id:'task_assignee',name:'Assignee',type:'multiSelect',options:['Schedule Steward']},
        {id:'task_schedule',name:'Next Run / Due',type:'date'},
        {id:'task_rule',name:'Trigger Rule',type:'text'},
        {id:'task_priority',name:'Priority',type:'select',options:['Low','Normal','High','Urgent']},
        {id:'task_runs',name:'Runs',type:'number'},
        {id:'task_tags',name:'Tags',type:'multiSelect',options:[]},
        {id:'task_ref',name:'Task ID',type:'text'},
      ],
      views:[
        {id:'v_table',name:'All Tasks',type:'table'},
        {id:'v_board',name:'Status Board',type:'board',groupBy:'task_status',colorColumns:true},
        {id:'v_calendar',name:'Calendar',type:'calendar',calendarBy:'task_schedule',calendarMode:'month'},
        {id:'v_timeline',name:'Timeline',type:'timeline',calendarBy:'task_schedule'},
        {id:'v_plan',name:'Schedule Plan',type:'plan',calendarBy:'task_schedule'},
        {id:'v_chart',name:'Type Chart',type:'chart',chartGroup:'task_kind',chartType:'bar'},
      ],
    },
    createdAt:1000,
    updatedAt:1000,
  }

  const row1={
    id:'legacy_row_1',
    title:'Legacy Seeded Digest',
    parentId:'legacy_task_db',
    icon:'🔁',
    color:'white',
    blocks:[],
    values:{task_kind:'Recurring',task_status:'Paused',task_priority:'Normal',task_ref:'schedule:'+legacyJob1.id},
    createdAt:1000,
    updatedAt:1000,
  }
  const row2={
    id:'legacy_row_2',
    title:'Legacy Seeded Healthcheck',
    parentId:'legacy_task_db',
    icon:'🔁',
    color:'white',
    blocks:[],
    values:{task_kind:'Recurring',task_status:'Paused',task_priority:'High',task_ref:'schedule:'+legacyJob2.id},
    createdAt:1000,
    updatedAt:1000,
  }

  fs.writeFileSync(path.join(centerDir,'index.mininotion.json'),JSON.stringify({format:'mininotion.page/v1',page:hostPage},null,2))
  // Also seed .mininotion/workspace.json snapshot (matching production loadedFromSnapshot===true path!)
  fs.writeFileSync(path.join(nbData,'workspace.json'),JSON.stringify({
    version:1,
    revision:3,
    name:'Mission',
    activePageId:'legacy_center_page',
    pages:[hostPage,dbPage,row1,row2],
    recent:['legacy_center_page'],
    expanded:['legacy_center_page'],
    settings:{theme:'light',sidebarWidth:248},
  },null,2))
  fs.writeFileSync(path.join(nbData,'folder-index.json'),JSON.stringify({
    version:1,
    files:{'Agent Scheduled & Follow-up Task Center/index.mininotion.json':{id:'legacy_center_page',hash:'seed',stamp:'seed',kind:'native'}},
    directories:{'Agent Scheduled & Follow-up Task Center':'legacy_center_page'},
  },null,2))

  if(web){
    await f.start()
    browser=await chromium.launch({headless:true,...(process.env.AGENTS_BROWSER_CHANNEL?{channel:process.env.AGENTS_BROWSER_CHANNEL}:process.platform==='darwin'?{channel:'chrome'}:{})})
    page=await browser.newPage({viewport:{width:1440,height:960}})
    await page.goto('http://127.0.0.1:'+port)
    await page.locator('.web-login input').fill(fs.readFileSync(path.join(f.env.AEXUS_BOT_HOME,'control.token'),'utf8').trim())
    await page.getByRole('button',{name:'Enter workspace',exact:true}).click()
  }else{
    const env={...f.env,AEXUS_BOT_HIDDEN:'1',AEXUS_BOT_WIDTH:'1440',AEXUS_BOT_HEIGHT:'960'}
    delete env.ELECTRON_RUN_AS_NODE
    app=await electron.launch({executablePath:application?desktopExecutable(application):require('electron'),args:application?[]:[root],env})
    page=await app.firstWindow()
  }

  page.setDefaultTimeout(25000)
  page.on('pageerror',err=>errors.push(err.message))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.locator('.company-navigation').waitFor()
  const rpc=(cmd,args={})=>page.evaluate(async({cmd,args})=>{try{return await window.agents.call(cmd,args)}catch(error){throw Error(cmd+': '+(error?.message??JSON.stringify(error)))}},{cmd,args})

  // 1. Open Mission and verify the 4 duplicate databaseView blocks fused cleanly into ONE single database view-set!
  await page.locator('.company-navigation .plan-view-trigger').click()
  const mission=page.locator('.mission-workspace')
  await expect(mission).toBeVisible()

  await mission.locator('.sidebar-page',{hasText:'Agent Scheduled & Follow-up Task Center'}).first().click()
  await expect(mission.locator('.inline-database')).toHaveCount(1)
  await expect(mission.locator('[data-db-add-linked-view]')).toHaveCount(0)
  await expect(mission.locator('[data-page-add-task-db]')).toHaveCount(0)
  await expect(mission.locator('.inline-database').first()).toContainText('Legacy Seeded Digest')
  await expect(mission.locator('.inline-database').first()).toContainText('Legacy Seeded Healthcheck')

  // Verify custom filtered view from linked block was merged into the single view-set's tabs and zero seeded schedules were lost!
  const fusedViews=await rpc('notebook.call',{method:'view.list',params:{databaseId:'legacy_task_db'}})
  assert.ok(fusedViews.some(v=>v.name==='High Priority Only'),'Custom filtered view from linked block must be preserved as a tab')
  const fusedCenterBlocks=await rpc('notebook.call',{method:'block.list',params:{pageId:'legacy_center_page',flat:true}})
  assert.equal(fusedCenterBlocks.filter(b=>b.type==='databaseView').length,1,'Disk/Core page must retain strictly 1 databaseView block')
  const afterFuseJobs=await rpc('schedule.list')
  assert.equal(afterFuseJobs.length,2,'Startup view-set fusion must preserve 100% of existing scheduled tasks')
  await page.screenshot({path:path.join(out,'01-fused-single-database-viewset.png'),animations:'disabled'})
  pass('Legacy page with multiple stacked databaseView blocks fuses cleanly into 1 unified multi-tab database view-set with zero task loss')

  // 2. Create Page A and Page B with DIFFERENT scheduled/follow-up tasks; verify unified scheduler + isolated page display
  const composer=mission.locator('.agent-task-composer-modal')
  const titleInput=mission.getByRole('textbox',{name:/^(Page title|页面标题)$/})

  // Create Page A ("Ops Schedule Page A") with Task A1
  await mission.locator('[data-topbar-tasks="true"]').click()
  await expect(composer).toBeVisible()
  await composer.locator('[data-dest-mode="new-page"]').click()
  await composer.locator('[name="plan-new-page-title"]').fill('Ops Schedule Page A')
  await composer.locator('[name="plan-name"]').fill('Task A1 Daily Backup')
  await composer.locator('[name="plan-prompt"]').fill('Run backup check A1')
  await composer.locator('.planner-advanced summary').first().click()
  await composer.getByText(/^(Auto-scheduling enabled|已启用自动排期)$/).click()
  await composer.getByRole('button',{name:/^(Assign task|布置任务)$/}).click()
  await expect(composer).toHaveCount(0)
  await expect(titleInput).toHaveValue('Ops Schedule Page A')
  await expect(mission.locator('.inline-database')).toHaveCount(1)

  // Add Task A2 onto Page A
  await mission.locator('[data-db-add-task]').first().click()
  await expect(composer).toBeVisible()
  await composer.locator('[data-planner-tab="repeat"]').click()
  await composer.locator('[name="plan-name"]').fill('Task A2 Movable Audit')
  await composer.locator('[name="plan-prompt"]').fill('Run audit A2')
  await composer.locator('.planner-advanced summary').first().click()
  await composer.getByText(/^(Auto-scheduling enabled|已启用自动排期)$/).click()
  await composer.getByRole('button',{name:/^(Assign task|布置任务)$/}).click()
  await expect(composer).toHaveCount(0)

  // Add Follow-up Mission A3 onto Page A
  await mission.locator('[data-db-add-task]').first().click()
  await expect(composer).toBeVisible()
  await composer.locator('[data-planner-tab="mission"]').click()
  await composer.locator('[name="plan-name"]').fill('Mission A3 Followup')
  await composer.locator('[name="plan-prompt"]').fill('Track A3 until page deleted')
  await composer.getByRole('button',{name:/^(Assign task|布置任务)$/}).click()
  await expect(composer).toHaveCount(0)
  await expect(mission.locator('.inline-database')).toHaveCount(1)
  await expect(mission.locator('.inline-database').first()).toContainText('Task A1 Daily Backup')
  await expect(mission.locator('.inline-database').first()).toContainText('Task A2 Movable Audit')
  await expect(mission.locator('.inline-database').first()).toContainText('Mission A3 Followup')

  // Create Page B ("Research Schedule Page B") with Task B1
  await mission.locator('[data-topbar-tasks="true"]').click()
  await expect(composer).toBeVisible()
  await composer.locator('[data-dest-mode="new-page"]').click()
  await composer.locator('[name="plan-new-page-title"]').fill('Research Schedule Page B')
  await composer.locator('[data-planner-tab="repeat"]').click()
  await composer.locator('[name="plan-name"]').fill('Task B1 Weekly Digest')
  await composer.locator('[name="plan-prompt"]').fill('Compile weekly research digest B1')
  await composer.locator('.planner-advanced summary').first().click()
  await composer.getByText(/^(Auto-scheduling enabled|已启用自动排期)$/).click()
  await composer.getByRole('button',{name:/^(Assign task|布置任务)$/}).click()
  await expect(composer).toHaveCount(0)
  await expect(titleInput).toHaveValue('Research Schedule Page B')
  await expect(mission.locator('.inline-database')).toHaveCount(1)
  await expect(mission.locator('.inline-database').first()).toContainText('Task B1 Weekly Digest')
  await expect(mission.locator('.inline-database').first()).not.toContainText('Task A1 Daily Backup')

  // Verify Core scheduler has ALL 5 scheduled tasks + 1 mission identically regardless of page placement!
  const allJobsBeforeMove=await rpc('schedule.list')
  assert.equal(allJobsBeforeMove.length,5,'System scheduler must hold all 5 scheduled tasks across all pages uniformly')
  const jobA1=allJobsBeforeMove.find(j=>j.name==='Task A1 Daily Backup')
  const jobA2=allJobsBeforeMove.find(j=>j.name==='Task A2 Movable Audit')
  const jobB1=allJobsBeforeMove.find(j=>j.name==='Task B1 Weekly Digest')
  assert.ok(jobA1&&jobA2&&jobB1,'Expected A1, A2, B1 in schedule.list')
  const allMissionsBefore=await rpc('mission.list',{archived:'active'})
  const missionA3=allMissionsBefore.find(m=>m.name==='Mission A3 Followup')
  assert.ok(missionA3,'Expected Mission A3 in mission.list')
  pass('Different scheduled & follow-up tasks live on separate Mission pages while sharing the exact same Core scheduler')

  // 3. Move Task A2 from Page A to Page B via Edit Schedule modal -> verify zero scheduler interruption!
  await mission.locator('.sidebar-page',{hasText:'Ops Schedule Page A'}).first().click()
  await expect(titleInput).toHaveValue('Ops Schedule Page A')
  await mission.locator('.inline-database').first().locator('.database-row-title',{hasText:'Task A2 Movable Audit'}).click()
  const peekPanel=mission.locator('.peek-panel')
  await expect(peekPanel).toBeVisible()
  await peekPanel.getByRole('button',{name:/^(Edit schedule|编辑调度规则)$/}).click()
  await expect(composer).toBeVisible()
  await composer.getByRole('button',{name:/^(Choose target page|选择目标页面)$/}).click()
  await mission.locator('.app-select-menu [role="option"]').filter({hasText:'Research Schedule Page B'}).click()
  await composer.getByRole('button',{name:/^(Save changes|保存修改)$/}).click()
  await expect(composer).toHaveCount(0)
  await peekPanel.getByRole('button',{name:/^(Close peek|关闭预览)$/}).click()
  await expect(peekPanel).toHaveCount(0)

  await expect(mission.locator('.inline-database').first()).not.toContainText('Task A2 Movable Audit')
  await mission.locator('.sidebar-page',{hasText:'Research Schedule Page B'}).first().click()
  await expect(mission.locator('.inline-database').first()).toContainText('Task A2 Movable Audit')
  await expect(mission.locator('.inline-database').first()).toContainText('Task B1 Weekly Digest')
  const jobsAfterMove=await rpc('schedule.list')
  assert.equal(jobsAfterMove.length,5,'Moving Task A2 between pages must NOT delete or duplicate any Core schedule')
  assert.ok(jobsAfterMove.some(j=>j.id===jobA2.id),'Moved task preserves its exact job ID in Core')
  pass('Moving a scheduled task from Page A to Page B updates display location without interrupting Core schedule')

  // 4. STRICT GUARANTEE: Delete Page A via Sidebar -> Move to Trash -> Task A1 & Mission A3 MUST be deleted immediately, while Page B & Seeded Center tasks stay 100% intact!
  const pageARow=mission.locator('.sidebar-page',{hasText:'Ops Schedule Page A'}).first()
  await pageARow.hover()
  await pageARow.getByRole('button',{name:/More actions for Ops Schedule Page A|Ops Schedule Page A 的更多操作/}).click()
  await mission.getByRole('menuitem',{name:/^(Move to Trash|移到回收站)$/}).click()

  await expect.poll(async()=>{
    const curJobs=await rpc('schedule.list')
    return curJobs.map(j=>j.name).sort()
  },{timeout:10000}).toEqual([
    'Legacy Seeded Digest',
    'Legacy Seeded Healthcheck',
    'Task A2 Movable Audit',
    'Task B1 Weekly Digest',
  ])
  await expect.poll(async()=>{
    const curMissions=await rpc('mission.list',{archived:'all'})
    return curMissions.some(m=>m.id===missionA3.id)
  },{timeout:10000}).toBe(false)
  pass('Deleting Page A immediately deletes Task A1 and Mission A3 from Core while keeping Page B and Legacy Center tasks untouched')

  // 5. Click Undo toast -> verify Page A AND Task A1 + Mission A3 are seamlessly restored with original IDs!
  const undoBtn=mission.locator('.toast button',{hasText:/^(Undo|撤销)$/})
  await expect(undoBtn).toBeVisible()
  await undoBtn.click()

  await expect.poll(async()=>{
    const curJobs=await rpc('schedule.list')
    return curJobs.some(j=>j.id===jobA1.id)
  },{timeout:10000}).toBe(true)
  await expect.poll(async()=>{
    const curMissions=await rpc('mission.list',{archived:'active'})
    return curMissions.some(m=>m.id===missionA3.id)
  },{timeout:10000}).toBe(true)
  pass('Clicking Undo after deleting Page A restores both Page A and its Core schedule/mission with original IDs')

  // 6. Delete Page A again via UI and permanently purge it via Trash modal -> verify permanent removal & zero save conflict!
  await pageARow.hover()
  await pageARow.getByRole('button',{name:/More actions for Ops Schedule Page A|Ops Schedule Page A 的更多操作/}).click()
  await mission.getByRole('menuitem',{name:/^(Move to Trash|移到回收站)$/}).click()
  await expect.poll(async()=>(await rpc('schedule.list')).some(j=>j.id===jobA1.id),{timeout:10000}).toBe(false)

  await mission.locator('.sidebar-footer').getByRole('button',{name:/^(Trash|回收站)/}).click()
  const trashModal=mission.getByRole('dialog',{name:/^(Trash|回收站)$/})
  await expect(trashModal).toBeVisible()
  const trashRowA=trashModal.locator('.trash-row',{hasText:'Ops Schedule Page A'}).first()
  await trashRowA.getByRole('button',{name:/Delete permanently|永久删除/}).click()
  const confirmModal=mission.getByRole('dialog',{name:/^(Delete pages permanently\?|永久删除页面？)$/})
  await expect(confirmModal).toBeVisible()
  await confirmModal.getByRole('button',{name:/^(Delete permanently|永久删除)$/}).click()
  await trashModal.getByRole('button',{name:/^(Close|关闭)$/}).click()

  await expect.poll(async()=>{
    const allPages=await rpc('notebook.call',{method:'workspace.get'})
    return allPages.pages.some(p=>p.title==='Ops Schedule Page A')
  },{timeout:10000}).toBe(false)
  const jobsAfterPurge=await rpc('schedule.list')
  assert.equal(jobsAfterPurge.some(j=>j.id===jobA1.id),false,'Purged Page A schedule must stay deleted')
  assert.equal((await rpc('mission.list',{archived:'all'})).some(m=>m.id===missionA3.id),false,'Purged Page A mission must stay deleted')
  assert.equal(jobsAfterPurge.length,4,'Remaining 4 schedules on other pages remain active')
  pass('Permanent page purge via Trash UI keeps deleted page tasks gone while preserving all other pages')

  // Wait for renderer sync status to settle ("Saved") before testing single-row & inline-block CLI/Core deletion
  await expect(mission.getByText(/^(Saved|已保存)$/)).toBeVisible()

  // 7. Single-row deletion inside Page B's database deletes ONLY that task row's schedule
  const pageBJobsBefore=await rpc('schedule.list')
  assert.ok(pageBJobsBefore.some(j=>j.id===jobB1.id))
  const wsSnap=await rpc('notebook.call',{method:'workspace.get'})
  const rowB1=wsSnap.pages.find(p=>!p.trashedAt&&p.values?.task_ref==='schedule:'+jobB1.id)
  assert.ok(rowB1,'Found Task B1 row in Page B database')
  await rpc('notebook.call',{method:'page.trash',params:{pageId:rowB1.id}})
  const jobsAfterRowTrash=await rpc('schedule.list')
  assert.equal(jobsAfterRowTrash.some(j=>j.id===jobB1.id),false,'Deleting Task B1 row deletes schedule B1 from Core')
  assert.equal(jobsAfterRowTrash.some(j=>j.id===jobA2.id),true,'Task A2 on Page B remains untouched')
  assert.equal(jobsAfterRowTrash.length,3,'Legacy 2 + Task A2 = 3 schedules remain')

  // 8. Deleting the inline databaseView block on Page B (while Page B itself stays alive) cascades to delete Task A2!
  const pageBObj=(await rpc('notebook.call',{method:'page.list'})).find(p=>p.title==='Research Schedule Page B')
  const pageBBlocks=await rpc('notebook.call',{method:'block.list',params:{pageId:pageBObj.id,flat:true}})
  const pageBDbBlock=pageBBlocks.find(b=>b.type==='databaseView')
  assert.ok(pageBDbBlock,'Found inline databaseView block on Page B')
  await rpc('notebook.call',{method:'block.delete',params:{pageId:pageBObj.id,ids:[pageBDbBlock.id]}})
  const jobsAfterBlockDelete=await rpc('schedule.list')
  assert.equal(jobsAfterBlockDelete.some(j=>j.id===jobA2.id),false,'Deleting the inline databaseView block cascades to delete its tasks')
  assert.equal(jobsAfterBlockDelete.length,2,'Legacy Center page 2 schedules remain completely untouched')
  await expect(mission.getByText(/Retry save|重试保存/)).toHaveCount(0)
  await page.screenshot({path:path.join(out,'02-multi-page-cascade-verified.png'),animations:'disabled'})
  pass('Single-row deletion and inline databaseView block deletion both strictly cascade to Core schedules without affecting other pages')

  assert.deepEqual(errors,[],'Page console errors: '+errors.join('; '))
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({mode,passed:checks,failed:[],consoleErrors:errors},null,2))
}finally{
  await app?.close().catch(()=>{})
  await browser?.close().catch(()=>{})
  await f?.stop().catch(()=>{})
}
