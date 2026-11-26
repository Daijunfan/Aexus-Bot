import {mediaResponse} from './media-response'
import {setFileRevealer} from './file-reveal'
import {closeMediaClient,mediaAvailable} from './media'
import {operatorContext} from './authorization'
import {openExternalUrl,setExternalOpener} from './external'
import {attachPluginDesktop} from './plugins/desktop'
import { session, app, BrowserWindow, Menu, ipcMain, shell, dialog, protocol, powerMonitor, powerSaveBlocker } from 'electron'
import { basename, dirname, join } from 'node:path'
import { createReadStream, promises as fsPromises } from 'node:fs'
import { Readable } from 'node:stream'
import {getPreferences, readStoreReadOnly} from './store'
import {presentationForView} from '../shared/preferences'
import { offscreenRenderPool } from './offscreen-render-pool'
import { startRuntime, wakeRuntime } from './runtime'
import { missionNotebookMimeType, readMissionNotebookAsset, setNotebookPdfRenderer } from './mission-notebook'
import { setVisualHtmlRenderer, type VisualHtmlRenderOptions, type VisualHtmlRenderResult } from './visual-capture'
import { readLibraryReaderAsset, statLibraryReaderAsset } from './library-reader'
import { handleRequest, setUiHandler, setViewGuard } from './server'
import { getView } from './presentation'
import {SnapshotEncoder,snapshotCommand} from '../shared/snapshot-wire'
import {randomUUID} from 'node:crypto'
import { askRenderer, resolveUiRequest, rendererReady, setRendererReady, setPrimaryWindow } from './ui'
import type { Request, Response } from '../shared/protocol'

protocol.registerSchemesAsPrivileged([{scheme:'agents-media',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,corsEnabled:true}}])
const REMOTE_WEB_URL=process.env.AEXUS_BOT_WEB_URL
if(REMOTE_WEB_URL){
  const url=new URL(REMOTE_WEB_URL)
  if(url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('Remote desktop requires an HTTPS server origin (loopback HTTP is allowed)')
}
const HEADLESS = process.env.AEXUS_BOT_HEADLESS === '1'
const OFFSCREEN = process.env.AEXUS_BOT_OFFSCREEN === '1'
const HIDDEN = OFFSCREEN || process.env.AEXUS_BOT_HIDDEN === '1'
const BACKGROUND_START = process.env.AEXUS_BOT_BACKGROUND_START === '1'
if ((HEADLESS || HIDDEN) && process.platform === 'darwin') app.setActivationPolicy('prohibited')
// Keep the existing Electron profile when the product display name changes.
app.setPath('userData', process.env.AEXUS_BOT_HOME ? join(process.env.AEXUS_BOT_HOME, 'electron') : join(app.getPath('appData'), 'Aexus'))

let mainWindow:BrowserWindow|undefined
let pluginDesktop:ReturnType<typeof attachPluginDesktop>|undefined
let quitting=false,preparingQuit=false
const notebookPrintJobs=new Map<string,{workspace:unknown;dataDirectory:string}>()

function resolveWindowBackgroundColor(): string {
  try {
    const prefs = readStoreReadOnly().preferences ?? getPreferences()
    const viewKind = presentationForView(getView())
    const theme = prefs.viewAppearance?.[viewKind]?.theme ?? prefs.theme ?? 'white'
    if (theme === 'black') return '#08090b'
    if (theme === 'space') return '#202126'
    if (theme === 'midnight') return '#121c2d'
    if (theme === 'sage') return '#192426'
    if (theme === 'light') return '#f0f2f5'
    return '#ffffff'
  } catch {
    return '#ffffff'
  }
}

/**
 * Native application menu handles Cmd/Ctrl+Q quit, standard Edit commands, and
 * omits Chromium View zoomIn/zoomOut/resetZoom accelerators so renderer canvas
 * and Core pageZoom receive Cmd/Ctrl + +/-/0 directly with ZERO `before-input-event`
 * synchronous IPC round-trips on normal typing keystrokes.
 */
function installApplicationMenu(): void {
  const isMac = process.platform === 'darwin'
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { label: `Quit ${app.name}`, accelerator: 'CommandOrControl+Q', click: () => app.quit() },
            ],
          },
        ]
      : [
          {
            label: 'File',
            submenu: [{ label: 'Quit', accelerator: 'CommandOrControl+Q', click: () => app.quit() }],
          },
        ]),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [{ role: 'pasteAndMatchStyle' as const }, { role: 'selectAll' as const }] : [{ role: 'selectAll' as const }]),
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' },
        ...(isMac ? [{ type: 'separator' as const }, { role: 'front' as const }] : []),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function renderNotebookPdf(document:string|{workspace:unknown;dataDirectory:string},output:string):Promise<void>{
  const jobId=randomUUID()
  let tempHtml:string|undefined
  try{
    if(typeof document==='string'){
      tempHtml=join(app.getPath('temp'),`aexus-notebook-pdf-${jobId}.html`)
      await fsPromises.writeFile(tempHtml,document,'utf8')
    }else{
      notebookPrintJobs.set(jobId,document)
    }
    const pdfBytes=await offscreenRenderPool.run({width:1380,height:920,backgroundColor:'#ffffff'},async win=>{
      if(tempHtml){
        await win.loadFile(tempHtml)
      }else{
        if(process.env.ELECTRON_RENDERER_URL){
          const target=new URL('mission-notebook.html',process.env.ELECTRON_RENDERER_URL)
          target.searchParams.set('printJob',jobId)
          await win.loadURL(target.href)
        }else{
          await win.loadFile(join(__dirname,'../renderer/mission-notebook.html'),{query:{printJob:jobId}})
        }
        await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
          const start=Date.now();
          const check=()=>{
            const startupBtn=document.querySelector('.startup-state button');
            if(startupBtn)return reject(new Error(document.querySelector('.startup-state')?.textContent||'页面加载失败'));
            const ready=document.querySelector('.page-title, .database-view, .folder-document, .home-scroll');
            const pending=document.querySelector('.loading-surface, .page-symbol-pending');
            if(ready&&!pending)return resolve(null);
            if(Date.now()-start>30000)return reject(new Error('页面内容加载超时，未生成不完整的 PDF'));
            setTimeout(check,20);
          };
          check();
        }).then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(null))))))`)
      }
      await win.webContents.executeJavaScript('Promise.all([document.fonts.ready,...Array.from(document.images).map(image=>{image.loading="eager";return image.complete?Promise.resolve():new Promise(resolve=>{image.onload=image.onerror=()=>resolve(null)})})])')
      const landscape=Boolean(await win.webContents.executeJavaScript('!!document.querySelector(".plan-hourWeek")'))
      return win.webContents.printToPDF({printBackground:true,pageSize:'A4',landscape,margins:{top:0.4,bottom:0.4,left:0.3,right:0.3}})
    })
    await fsPromises.mkdir(dirname(output),{recursive:true})
    await fsPromises.writeFile(output,pdfBytes)
  }finally{
    notebookPrintJobs.delete(jobId)
    if(tempHtml)await fsPromises.rm(tempHtml,{force:true}).catch(()=>{})
  }
}
async function renderVisualHtmlToPng(options:VisualHtmlRenderOptions):Promise<VisualHtmlRenderResult>{
  const width=Math.max(360,Math.min(1920,Math.round(options.width||780)))
  const initialHeight=Math.max(160,Math.min(4800,Math.round(options.height||160)))
  const maxHeight=Math.max(initialHeight,Math.min(5200,Math.round(options.maxHeight||(options.scrollStitch?4800:2800))))
  const tempHtml=join(app.getPath('temp'),`aexus-visual-${randomUUID()}.html`)
  try{
    await fsPromises.writeFile(tempHtml,options.html,'utf8')
    return await offscreenRenderPool.run({width,height:initialHeight,backgroundColor:options.backgroundColor??'#f4f6fb'},async win=>{
      await win.loadFile(tempHtml)
      await win.webContents.executeJavaScript('Promise.all([document.fonts.ready,...Array.from(document.images).map(i=>i.complete?Promise.resolve():new Promise(r=>{i.onload=i.onerror=()=>r(null)}))])')
      const measured=Number(await win.webContents.executeJavaScript(`(() => {
        const shell = document.querySelector('.canvas-shell');
        if (shell) {
          const rect = shell.getBoundingClientRect();
          return Math.ceil(rect.top + rect.height);
        }
        return Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
      })()`))
      const finalHeight=options.height&&!options.scrollStitch
        ?Math.max(180,Math.min(maxHeight,Math.round(options.height)))
        :Math.max(180,Math.min(maxHeight,Number.isFinite(measured)&&measured>0?measured:initialHeight))
      win.setContentSize(width,finalHeight)
      await win.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(null))))')
      await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})
      win.webContents.invalidate()
      await win.webContents.executeJavaScript('new Promise(r=>{requestAnimationFrame(()=>requestAnimationFrame(()=>r(null)));setTimeout(()=>r(null),90)})')
      let rect:Electron.Rectangle|undefined
      if(options.region){
        const rx=Math.max(0,Math.min(width-16,Math.round(options.region.x)))
        const ry=Math.max(0,Math.min(finalHeight-16,Math.round(options.region.y)))
        const rw=Math.max(16,Math.min(width-rx,Math.round(options.region.width)))
        const rh=Math.max(16,Math.min(finalHeight-ry,Math.round(options.region.height)))
        rect={x:rx,y:ry,width:rw,height:rh}
      }
      const image=await win.webContents.capturePage(rect,{stayHidden:true,stayAwake:true})
      const size=image.getSize()
      return {png:image.toPNG(),width:rect?.width??size.width,height:rect?.height??size.height}
    })
  }finally{
    await fsPromises.rm(tempHtml,{force:true}).catch(()=>{})
  }
}

app.on('web-contents-created',(_event,contents)=>{
  contents.on('will-prevent-unload',event=>{if(quitting)event.preventDefault()})
})
setPrimaryWindow(()=>mainWindow)
const EXPECTED_RENDERER_URL=new URL(process.env.ELECTRON_RENDERER_URL||`file://${join(__dirname,'../renderer/index.html')}`)
const EXPECTED_RENDERER_ORIGIN=EXPECTED_RENDERER_URL.origin
const EXPECTED_RENDERER_PATHNAME=EXPECTED_RENDERER_URL.pathname
const REMOTE_WEB_ORIGIN=REMOTE_WEB_URL?new URL(REMOTE_WEB_URL).origin:null
const trusted=(event:Electron.IpcMainEvent|Electron.IpcMainInvokeEvent)=>{
  const contents=mainWindow?.webContents,frame=event.senderFrame
  if(!contents||contents!==event.sender||!frame||frame!==contents.mainFrame)return false
  try{
    const parsed=new URL(frame.url)
    return parsed.origin===EXPECTED_RENDERER_ORIGIN&&parsed.pathname===EXPECTED_RENDERER_PATHNAME
  }catch{return false}
}
const remoteTrusted=(event:Electron.IpcMainEvent)=>{const frame=event.senderFrame;if(!REMOTE_WEB_ORIGIN||event.sender!==mainWindow?.webContents||!frame||frame!==event.sender.mainFrame)return false;try{return new URL(frame.url).origin===REMOTE_WEB_ORIGIN}catch{return false}}
const activeWindow=(win:BrowserWindow|undefined)=>!!win&&!win.isDestroyed()&&win.isVisible()&&win.isFocused()&&!win.isMinimized()&&win.webContents.isFocused()
const desktopSnapshots=new SnapshotEncoder(randomUUID)
setInterval(()=>desktopSnapshots.prune(),30000).unref()
ipcMain.handle('api:request', async (event, request: Request&{snapshot?:{version:number;base?:string}}):Promise<Response> => {
  try{
    if(!trusted(event))throw new Error('Untrusted IPC sender')
    // Desktop acknowledgements require the actual native window to be foregrounded.
    const data=['session.acknowledge','chat.acknowledge','channel.acknowledge','direct.acknowledge'].includes(request.cmd)&&!activeWindow(mainWindow)
      ?{acknowledged:false,reason:'window-not-active'}
      :await handleRequest(request,{...operatorContext(),...(request.cmd.startsWith('messenger.media-')?{clientId:'desktop-media-'+event.sender.id}:{})})
    return {ok:true,data:request.snapshot?.version===1&&snapshotCommand(request.cmd)?desktopSnapshots.encode(String(event.sender.id),request.cmd,request.args,data,request.snapshot.base):data}
  }catch(error){
    return {ok:false,error:error instanceof Error?error.message:String(error),...((error as {code?:string})?.code?{code:(error as {code:string}).code}:{})}
  }
})
ipcMain.on('renderer:ready', event => { if(trusted(event)||remoteTrusted(event))setRendererReady(event.sender,true) })
ipcMain.on('ui:response', (event, a) => {if(trusted(event)||remoteTrusted(event))resolveUiRequest(a.id, a.data, a.error)})
ipcMain.handle('shell:openExternal', async (event, url: string) => {
  if(!trusted(event))throw new Error('Untrusted IPC sender')
  if (!/^https?:\/\//.test(url)) throw new Error('Only web links are supported')
  await openExternalUrl(url)
})

setFileRevealer(file=>shell.showItemInFolder(file))

const INSTANT_VIEW_KINDS = new Set(['library', 'messages', 'plan', 'settings'])

setViewGuard(async (nextKind) => {
  if (!mainWindow || !rendererReady(mainWindow.webContents)) return
  if (nextKind && INSTANT_VIEW_KINDS.has(nextKind)) {
    // Persistent main tabs (Library, Message, Mission) stay mounted and Settings
    // opens as a modal overlay; only guard if an unsaved employee form is open.
    const cur = getView()
    if (cur.kind !== 'employee' && cur.kind !== 'clone' && cur.kind !== 'plugin') return
    await askRenderer('flush', {nextKind}, 800).catch(() => {})
    return
  }
  await askRenderer('flush', {nextKind}, 12000)
})

setUiHandler(async (op, args) => {
  const win = mainWindow
  if(op==='save-file'){if(!win)throw Error('A desktop window is required; CLI downloads must provide --path');const result=await dialog.showSaveDialog(win,{defaultPath:typeof args?.name==='string'?args.name:undefined});return {path:result.canceled?null:result.filePath??null}}
  if(op==='choose-folder') {
    if(!win)throw new Error('选择文件夹需要桌面窗口；CLI 请直接传入路径')
    const result=await dialog.showOpenDialog(win,{title:'选择工作文件夹',defaultPath:typeof args?.path==='string'?args.path:undefined,properties:['openDirectory','createDirectory']})
    return {path:result.canceled?null:result.filePaths[0]??null}
  }
  if (op === 'screenshot' && win) {
    const contents=win.webContents,throttled=contents.getBackgroundThrottling()
    const css=args?.privacy?await contents.insertCSS('.activity-bubble{visibility:hidden!important}'):undefined
    try{
      if(throttled)contents.setBackgroundThrottling(false)
      await contents.executeJavaScript('Promise.all([...document.images].filter(i=>{const r=i.getBoundingClientRect();return i.complete&&i.naturalWidth>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth}).map(i=>i.decode().catch(()=>undefined)))')
      // Wake an occluded compositor while export styling is still applied. Its
      // first capture can contain the preceding frame even after renderer rAF.
      await contents.capturePage(undefined,{stayHidden:true,stayAwake:true})
      contents.invalidate()
      await contents.executeJavaScript('new Promise(resolve=>{requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(null)));setTimeout(()=>resolve(null),150)})')
      const image = await contents.capturePage(undefined,{stayHidden:true,stayAwake:true}),path=String(args?.path)
      await fsPromises.mkdir(dirname(path),{recursive:true})
      await fsPromises.writeFile(path, image.toPNG())
      return {path,...image.getSize(),privacy:!!args?.privacy}
    }finally{if(css)await contents.removeInsertedCSS(css);if(throttled)contents.setBackgroundThrottling(true)}
  }
  if ((op === 'drag' || op === 'wheel') && win) {
    if(op==='wheel'&&!args?.zoom){
      const scrolled=await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector(${JSON.stringify(String(args?.selector))});if(!el||el.scrollHeight<=el.clientHeight&&el.scrollWidth<=el.scrollWidth)return false;el.scrollTop-=${Number(args?.dy??0)};el.scrollLeft-=${Number(args?.dx??0)};return true})()`)
      if(scrolled){await new Promise(resolve=>setTimeout(resolve,200));return askRenderer('snapshot')}
    }
    const rect=await askRenderer<{x:number;y:number;width:number;height:number}>('rect',{selector:args?.selector})
    const scale=win.webContents.getZoomFactor()
    const x=Math.round((rect.x+rect.width/2)*scale),y=Math.round((rect.y+rect.height/2)*scale)
    win.webContents.sendInputEvent({type:'mouseMove',x,y})
    if(op==='wheel') win.webContents.sendInputEvent({type:'mouseWheel',x,y,deltaX:Number(args?.dx??0),deltaY:Number(args?.dy??0),modifiers:args?.zoom?['control']:[]})
    else {
      win.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1})
      for(let step=1;step<=12;step++) {
        win.webContents.sendInputEvent({type:'mouseMove',x:Math.round(x+Number(args?.dx)*step/12),y:Math.round(y+Number(args?.dy)*step/12),button:'left'})
        await new Promise(r=>setTimeout(r,20))
      }
      win.webContents.sendInputEvent({type:'mouseUp',x:x+Number(args?.dx),y:y+Number(args?.dy),button:'left',clickCount:1})
    }
    await new Promise(r=>setTimeout(r,400))
    return askRenderer('snapshot')
  }
  return askRenderer(op, args)
})

let lastAppliedWindowBg = ''

function createWindow() {
  const initialBg = REMOTE_WEB_URL ? '#ffffff' : resolveWindowBackgroundColor()
  lastAppliedWindowBg = initialBg
  const win = new BrowserWindow({
    width: Number(process.env.AEXUS_BOT_WIDTH) || 1168,
    height: Number(process.env.AEXUS_BOT_HEIGHT) || 1096,
    minWidth: 720, minHeight: 600,
    show: false,
    titleBarStyle: process.platform==='darwin'?'hiddenInset':'default',
    trafficLightPosition: { x: 14, y: 20 },
    backgroundColor: initialBg,
    webPreferences: {
      preload: join(__dirname,REMOTE_WEB_URL?'../preload/web.js':'../preload/index.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, spellcheck: false, offscreen: OFFSCREEN, v8CacheOptions:'code',
      backgroundThrottling: !(HIDDEN||OFFSCREEN)
    }
  })
  mainWindow=win
  let revealed = false
  const revealWhenReady = () => {
    if (revealed || HIDDEN || BACKGROUND_START || preparingQuit || quitting || win.isDestroyed()) return
    revealed = true
    win.show()
  }
  if (!HIDDEN && !BACKGROUND_START) {
    win.once('ready-to-show', revealWhenReady)
  }
  const visibility=()=>{if(!win.isDestroyed())win.webContents.send('api:event',{channel:'desktop:visibility',payload:{active:activeWindow(win),visible:win.isVisible()&&!win.isMinimized()}})}
  win.on('show',visibility).on('hide',visibility).on('focus',visibility).on('blur',visibility).on('minimize',visibility).on('restore',visibility)
  win.webContents.on('focus',visibility).on('blur',visibility)
  const mediaClient='desktop-media-'+win.webContents.id
  win.webContents.on('destroyed',()=>closeMediaClient(mediaClient))
  win.on('closed',()=>{mainWindow=undefined})
  // Page zoom is a persisted Core preference, separate from canvas navigation.
  win.webContents.on('did-finish-load', () => {
    revealWhenReady()
    visibility()
    win.webContents.setZoomFactor(REMOTE_WEB_URL?1:getPreferences().pageZoom)
    void win.webContents.setVisualZoomLevelLimits(1,1)
  })
  win.webContents.on('did-start-navigation', details => { if(details.isMainFrame&&!details.isSameDocument)setRendererReady(win.webContents,false) })
  win.webContents.on('render-process-gone', () => setRendererReady(win.webContents,false))
  win.webContents.setWindowOpenHandler(({url}) => {if(REMOTE_WEB_URL&&/^https?:\/\//.test(url))void shell.openExternal(url);return {action:'deny'}})
  win.webContents.on('will-navigate',(event,url)=>{const expected=REMOTE_WEB_URL||process.env.ELECTRON_RENDERER_URL||new URL(`file://${join(__dirname,'../renderer/index.html')}`).href;const notebookUrl=new URL('mission-notebook.html',expected).href;if(url!==expected&&!url.startsWith(notebookUrl))event.preventDefault()})
  let closing=false
  win.on('close',event=>{
    if(preparingQuit&&!quitting){event.preventDefault();return}
    if(quitting||closing||!rendererReady(win.webContents))return
    event.preventDefault()
    void askRenderer('flush',{},12000).then(()=>{closing=true;win.close()}).catch(error=>console.error('Workspace save:',error.message))
  })
  if(REMOTE_WEB_URL)void win.loadURL(REMOTE_WEB_URL)
  else if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

let stop: ReturnType<typeof startRuntime> | undefined
let appSuspensionBlockerId: number | undefined
function acquireAppSuspensionBlocker() {
  if (appSuspensionBlockerId !== undefined && powerSaveBlocker.isStarted(appSuspensionBlockerId)) return
  try {
    // Prevents macOS App Nap from freezing background scheduler timers while the Mac is awake;
    // still allows normal display sleep and system idle/lid sleep.
    appSuspensionBlockerId = powerSaveBlocker.start('prevent-app-suspension')
  } catch {
    appSuspensionBlockerId = undefined
  }
}
function releaseAppSuspensionBlocker() {
  if (appSuspensionBlockerId !== undefined && powerSaveBlocker.isStarted(appSuspensionBlockerId)) {
    try { powerSaveBlocker.stop(appSuspensionBlockerId) } catch {}
  }
  appSuspensionBlockerId = undefined
}
app.whenReady().then(() => {
  if (HEADLESS || HIDDEN) void app.dock?.hide()
  else setExternalOpener(url=>shell.openExternal(url))
  if (!HEADLESS) installApplicationMenu()
  if(REMOTE_WEB_URL){if(HEADLESS)throw Error('Remote Web desktop cannot be headless; use agents serve on the server');createWindow();return}
  protocol.handle('agents-media',async request=>{
    const initiator=(request as typeof request&Pick<Electron.ProtocolRequest,'initiatorOrigin'>).initiatorOrigin
    const url=new URL(request.url),window=mainWindow,expected=process.env.ELECTRON_RENDERER_URL?new URL(process.env.ELECTRON_RENDERER_URL).origin:null
    const validInitiator=!initiator||(expected?initiator===expected:['null','file://'].includes(initiator))
    if(!validInitiator)return new Response(null,{status:403})
    if(url.host==='notebook-print'){
      if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{'access-control-allow-origin':'*','access-control-allow-methods':'GET, OPTIONS'}})
      const parts=url.pathname.replace(/^\/+/,'').split('/')
      const id=decodeURIComponent(parts[0]||'')
      const job=notebookPrintJobs.get(id)
      if(!job)return new Response(null,{status:404})
      if(parts[1]==='snapshot'&&parts.length===2){
        return new Response(JSON.stringify({workspace:job.workspace,dataPath:job.dataDirectory,version:app.getVersion()}),{status:200,headers:{'content-type':'application/json','access-control-allow-origin':'*','x-content-type-options':'nosniff'}})
      }
      if(parts[1]==='asset'&&parts.length===3){
        const filename=decodeURIComponent(parts[2]||'')
        if(!filename||basename(filename)!==filename||filename==='.'||filename==='..')return new Response(null,{status:403})
        const file=join(job.dataDirectory,'attachments',filename)
        try{
          const bytes=await fsPromises.readFile(file)
          return new Response(new Uint8Array(bytes),{status:200,headers:{'content-type':missionNotebookMimeType(filename),'access-control-allow-origin':'*','x-content-type-options':'nosniff'}})
        }catch{
          return new Response(null,{status:404})
        }
      }
      return new Response(null,{status:404})
    }
    if(url.host==='notebook'){
      const rel=url.pathname.replace(/^\/+/,'')
      if(!rel)return new Response(null,{status:404})
      try{
        const asset=await readMissionNotebookAsset(rel)
        return new Response(new Uint8Array(asset.bytes),{status:200,headers:{'content-type':asset.mimeType,'access-control-allow-origin':'*','x-content-type-options':'nosniff'}})
      }catch{
        return new Response(null,{status:404})
      }
    }
    if(url.host==='reader'){
      if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{'access-control-allow-origin':'*','access-control-allow-methods':'GET, HEAD, OPTIONS','access-control-allow-headers':'Range','access-control-expose-headers':'Accept-Ranges, Content-Range, Content-Length'}})
      const rel=url.pathname.replace(/^\/+/,'')
      if(!rel)return new Response(null,{status:404})
      const ws=url.searchParams.get('workspace')||undefined
      try{
        const statInfo=await statLibraryReaderAsset(ws,rel)
        if(statInfo?.filePath){
          const size=statInfo.size
          const baseHeaders:Record<string,string>={
            'content-type':statInfo.mimeType,
            'accept-ranges':'bytes',
            'x-total-bytes':String(size),
            'access-control-allow-origin':'*',
            'access-control-expose-headers':'Accept-Ranges, Content-Range, Content-Length, X-Total-Bytes',
            'x-content-type-options':'nosniff',
          }
          const queryRange=url.searchParams.get('range')
          const rangeHeader=request.headers.get('range') ?? (queryRange ? `bytes=${queryRange}` : null)
          if(rangeHeader && /^bytes=/i.test(rangeHeader) && size>0){
            const spec=rangeHeader.replace(/^bytes=/i,'').split(',')[0].trim()
            const [startStr,endStr]=spec.split('-')
            let start=startStr?Number.parseInt(startStr,10):NaN
            let end=endStr?Number.parseInt(endStr,10):size-1
            if(Number.isNaN(start)&&!Number.isNaN(end)){start=Math.max(0,size-end);end=size-1}
            if(Number.isNaN(start)||Number.isNaN(end)||start<0||start>=size||end<start){
              return new Response(null,{status:416,headers:{...baseHeaders,'content-range':`bytes */${size}`}})
            }
            end=Math.min(end,size-1)
            const chunkLen=end-start+1
            const headers={...baseHeaders,'content-range':`bytes ${start}-${end}/${size}`,'content-length':String(chunkLen)}
            if(request.method==='HEAD')return new Response(null,{status:206,headers})
            const nodeStream=createReadStream(statInfo.filePath,{start,end})
            nodeStream.on('error',()=>{})
            request.signal?.addEventListener('abort',()=>nodeStream.destroy(),{once:true})
            const webStream=Readable.toWeb(nodeStream) as unknown as ReadableStream
            return new Response(webStream,{status:206,headers})
          }
          const headers={...baseHeaders,'content-length':String(size)}
          if(request.method==='HEAD')return new Response(null,{status:200,headers})
          const nodeStream=createReadStream(statInfo.filePath)
          nodeStream.on('error',()=>{})
          request.signal?.addEventListener('abort',()=>nodeStream.destroy(),{once:true})
          const webStream=Readable.toWeb(nodeStream) as unknown as ReadableStream
          return new Response(webStream,{status:200,headers})
        }
        const asset=await readLibraryReaderAsset(ws,rel)
        return new Response(new Uint8Array(asset.bytes),{status:200,headers:{'content-type':asset.mimeType,'content-length':String(asset.bytes.length),'access-control-allow-origin':'*','x-content-type-options':'nosniff'}})
      }catch{
        return new Response(null,{status:404})
      }
    }
    if(!window)return new Response(null,{status:403})
    if(url.host!=='preview'||!/^\/[a-f0-9-]{36}$/.test(url.pathname))return new Response(null,{status:403})
    const id=url.pathname.slice(1),context={...operatorContext(),clientId:'desktop-media-'+window.webContents.id}
    return mediaResponse(request,id,(cmd,args)=>handleRequest({cmd,args},context),()=>!window.isDestroyed()&&mediaAvailable(id))
  })
  setNotebookPdfRenderer(renderNotebookPdf)
  setVisualHtmlRenderer(renderVisualHtmlToPng)
  stop = startRuntime((channel, payload) => {
    if(mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()){
      if(channel==='store:changed'||channel==='view:changed'){
        const nextBg=resolveWindowBackgroundColor()
        if(nextBg!==lastAppliedWindowBg){lastAppliedWindowBg=nextBg;mainWindow.setBackgroundColor(nextBg)}
      }
      if(channel==='store:changed'){
        const zoom=(readStoreReadOnly().preferences??getPreferences()).pageZoom
        if(mainWindow.webContents.getZoomFactor()!==zoom)mainWindow.webContents.setZoomFactor(zoom)
      }
      const ipcPayload=channel==='store:changed'?{revision:payload?.revision,changes:payload?.changes}:channel==='session:message'||channel==='session:codex'||channel==='session:agent'||channel==='session:context-event'?{sessionId:payload?.sessionId,cardId:payload?.cardId}:payload
      mainWindow.webContents.send('api:event',{channel,payload:ipcPayload})
    }
  })
  acquireAppSuspensionBlocker()
  const onSystemWake = () => {
    acquireAppSuspensionBlocker()
    wakeRuntime()
  }
  powerMonitor.on('resume', onSystemWake)
  powerMonitor.on('unlock-screen', onSystemWake)
  if (!HEADLESS){pluginDesktop=attachPluginDesktop(()=>mainWindow,HIDDEN,join(__dirname,'../preload/plugin.js'));createWindow()}
  app.on('activate', () => {
    if (!HEADLESS && !HIDDEN) {
      if (!mainWindow) createWindow()
      mainWindow?.show()
    }
  })
})
app.on('window-all-closed', () => { if (!HEADLESS && !preparingQuit && process.platform !== 'darwin') app.quit() })
app.on('before-quit', event => {
  if(quitting)return
  event.preventDefault()
  if(preparingQuit)return
  preparingQuit=true
  // Only block keystrokes during active shutdown transaction; zero `before-input-event` listeners during normal typing!
  const quitInputEvent = 'before-input-event' as const
  const quitKeyBlocker = (inputEvent: Electron.Event, input: Electron.Input) => {
    if (preparingQuit && input.type === 'keyDown') inputEvent.preventDefault()
  }
  const guardedContents = new Set<Electron.WebContents>()
  for(const window of BrowserWindow.getAllWindows()){
    if(!window.isDestroyed()){
      if(window.webContents.getBackgroundThrottling())window.webContents.setBackgroundThrottling(false)
      if(!window.webContents.isDestroyed()){
        window.webContents.on(quitInputEvent, quitKeyBlocker)
        guardedContents.add(window.webContents)
      }
    }
  }
  const visible=BrowserWindow.getAllWindows().filter(window=>window.isVisible())
  const saved=()=>{
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.hide()
    if(process.platform==='darwin')app.dock?.hide()
  }
  const feedback=(phase:'saving'|'stopping'|'blocked',message?:string)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send('desktop:quit-state',{phase,message})}
  void (async()=>{
    feedback('saving')
    if(mainWindow&&!mainWindow.isDestroyed()&&!mainWindow.webContents.isDestroyed()&&!mainWindow.webContents.isCrashed()&&rendererReady(mainWindow.webContents))await askRenderer('flush',{},12000)
    feedback('stopping')
    if(stop)await stop(saved);else saved()
    offscreenRenderPool.dispose()
    releaseAppSuspensionBlocker()
    pluginDesktop?.dispose();quitting=true;app.quit()
  })().catch(error=>{
    preparingQuit=false
    for (const contents of guardedContents) {
      if (!contents.isDestroyed()) contents.removeListener(quitInputEvent, quitKeyBlocker)
    }
    guardedContents.clear()
    if(process.platform==='darwin'&&!HEADLESS&&!HIDDEN&&!BACKGROUND_START)void app.dock?.show()
    for(const window of visible)if(!window.isDestroyed()&&!window.isVisible())window.showInactive()
    feedback('blocked',error.message)
    console.error('Could not quit:',error.message)
  })
})
process.on('SIGTERM', () => app.quit())
