import {DEFAULT_MESSAGE_WALLPAPER,MESSAGE_WALLPAPER_SCHEMA,type MessageWallpaperSettings} from './message-wallpaper.ts'

export const SIDEBAR_MIN = 56, SIDEBAR_MAX = 96
export const LANGUAGES=['en','zh-CN'] as const
export type InterfaceLanguage=typeof LANGUAGES[number]
export const COLOR_THEMES = ['violet','blue','mint','teal','cyan','rose','coral','amber','indigo','graphite','custom'] as const
export const THEMES = [...COLOR_THEMES,'white','light','space','black','midnight','sage'] as const
export const SHELL_THEMES = ['light', 'dark', 'system'] as const
export type ShellTheme = typeof SHELL_THEMES[number]
export const READER_PAPER_TONES = ['pure', 'sepia', 'night'] as const
export type ReaderPaperTone = typeof READER_PAPER_TONES[number]
const LEGACY_DARK_THEMES = new Set<string>(['black', 'midnight', 'space', 'graphite'])
function deriveShellTheme(theme: unknown): ShellTheme {
  return typeof theme === 'string' && LEGACY_DARK_THEMES.has(theme) ? 'dark' : 'light'
}
export const PRESENTATION_VIEWS=['library','messages','plan'] as const
export type PresentationView=typeof PRESENTATION_VIEWS[number]
export type ViewAppearance={theme:typeof THEMES[number];themeColor:string}
export type ViewAppearanceMap=Record<PresentationView,ViewAppearance>
export const DEFAULT_VIEW_APPEARANCE:ViewAppearanceMap={library:{theme:'white',themeColor:'#526dc3'},messages:{theme:'white',themeColor:'#526dc3'},plan:{theme:'white',themeColor:'#526dc3'}}
export const LIBRARY_ORDER_SECTIONS=['workspaces','messages'] as const
export type LibraryOrderSection=typeof LIBRARY_ORDER_SECTIONS[number]
export type LibraryItemOrder=Partial<Record<LibraryOrderSection,string[]>>
export type Preferences = {messageWallpaper:MessageWallpaperSettings;language:InterfaceLanguage;defaultPermissionMode:'default'|'acceptEdits'|'bypassPermissions';employeeWorkspacesRoot:string;theme:typeof THEMES[number];themeColor:string;shellTheme:ShellTheme;readerPaperTone:ReaderPaperTone;viewAppearance:ViewAppearanceMap;sidebarWidth:number;pageZoom:number;explorerWidth:number;explorerCollapsed:boolean;explorerTreeCollapsed:boolean;assetDrawerWidth:number;terminalHeight:number;libraryItemOrder:LibraryItemOrder;defaultCodexModel:string;defaultClaudeModel:string;defaultClineModel:string;defaultPiModel:string}
export type PreferencesPatch=Omit<Partial<Preferences>,'viewAppearance'|'messageWallpaper'|'libraryItemOrder'>&{messageWallpaper?:Partial<MessageWallpaperSettings>;viewAppearance?:Partial<Record<PresentationView,Partial<ViewAppearance>>>;libraryItemOrder?:LibraryItemOrder}
export const UI_PREFERENCE_KEYS = [
  'messageWallpaper',
  'language',
  'theme',
  'themeColor',
  'shellTheme',
  'readerPaperTone',
  'viewAppearance',
  'sidebarWidth',
  'pageZoom',
  'explorerWidth',
  'explorerCollapsed',
  'explorerTreeCollapsed',
  'assetDrawerWidth',
  'terminalHeight',
  'libraryItemOrder',
] as const
export type UiPreferenceKey = typeof UI_PREFERENCE_KEYS[number]
export type UiPreferences = Pick<Preferences, UiPreferenceKey>
export const CORE_PREFERENCE_KEYS = [
  'defaultPermissionMode',
  'employeeWorkspacesRoot',
  'defaultCodexModel',
  'defaultClaudeModel',
  'defaultClineModel',
  'defaultPiModel',
] as const
export type CorePreferenceKey = typeof CORE_PREFERENCE_KEYS[number]
export type CorePreferences = Pick<Preferences, CorePreferenceKey>
const UI_PREFERENCE_KEY_SET = new Set<string>(UI_PREFERENCE_KEYS)
const CORE_PREFERENCE_KEY_SET = new Set<string>(CORE_PREFERENCE_KEYS)

export function splitPreferencesPatch(patch: PreferencesPatch): { ui: PreferencesPatch; core: PreferencesPatch; hasUi: boolean; hasCore: boolean } {
  const ui: Record<string, unknown> = {}
  const core: Record<string, unknown> = {}
  let hasUi = false
  let hasCore = false
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (UI_PREFERENCE_KEY_SET.has(key)) {
      ui[key] = value
      hasUi = true
    } else if (CORE_PREFERENCE_KEY_SET.has(key)) {
      core[key] = value
      hasCore = true
    }
  }
  return { ui: ui as PreferencesPatch, core: core as PreferencesPatch, hasUi, hasCore }
}

export function pickUiPreferences(preferences: Partial<Preferences> = {}): UiPreferences {
  const merged = mergePreferences(preferences)
  return {
    messageWallpaper: merged.messageWallpaper,
    language: merged.language,
    theme: merged.theme,
    themeColor: merged.themeColor,
    shellTheme: merged.shellTheme,
    readerPaperTone: merged.readerPaperTone,
    viewAppearance: merged.viewAppearance,
    sidebarWidth: normalizedSidebarWidth(merged.sidebarWidth),
    pageZoom: merged.pageZoom,
    explorerWidth: merged.explorerWidth,
    explorerCollapsed: merged.explorerCollapsed,
    explorerTreeCollapsed: merged.explorerTreeCollapsed,
    assetDrawerWidth: merged.assetDrawerWidth,
    terminalHeight: merged.terminalHeight,
    libraryItemOrder: merged.libraryItemOrder,
  }
}

export function pickCorePreferences(preferences: Partial<Preferences> = {}): CorePreferences {
  const merged = mergePreferences(preferences)
  return {
    defaultPermissionMode: merged.defaultPermissionMode,
    employeeWorkspacesRoot: merged.employeeWorkspacesRoot,
    defaultCodexModel: merged.defaultCodexModel,
    defaultClaudeModel: merged.defaultClaudeModel,
    defaultClineModel: merged.defaultClineModel,
    defaultPiModel: merged.defaultPiModel,
  }
}

export const DEFAULT_PREFERENCES:Preferences = {messageWallpaper:DEFAULT_MESSAGE_WALLPAPER,language:'en',defaultPermissionMode:'default',employeeWorkspacesRoot:'',theme:'white',themeColor:'#526dc3',shellTheme:'light',readerPaperTone:'pure',viewAppearance:DEFAULT_VIEW_APPEARANCE,sidebarWidth:64,pageZoom:1,explorerWidth:230,explorerCollapsed:false,explorerTreeCollapsed:false,assetDrawerWidth:320,terminalHeight:220,libraryItemOrder:{},defaultCodexModel:'',defaultClaudeModel:'',defaultClineModel:'deepseek-flash',defaultPiModel:'deepseek-flash'}
export const THEME_LABELS:Record<Preferences['theme'],string> = {violet:'Violet',blue:'Blue',mint:'Green',teal:'Teal',cyan:'Cyan',rose:'Rose',coral:'Coral',amber:'Amber',indigo:'Indigo',graphite:'Graphite',custom:'Custom color',white:'White',light:'Light',space:'Space gray',black:'Black',midnight:'Midnight blue',sage:'Sage'}

/** Legacy color fields remain Messages aliases; a partial edit never recolors another view. */
export function mergePreferences(current:Partial<Preferences>={},patch:PreferencesPatch={}):Preferences{
  const legacy=current as Partial<Preferences>&Record<string,unknown>
  const {zoomSensitivity:_z,panSensitivity:_p,boardMaxColumns:_b,snapEmployees:_s,showTeamOverview:_o,...cleanCurrent}=legacy
  const viewAppearance=Object.fromEntries(PRESENTATION_VIEWS.map(view=>[view,{
    ...DEFAULT_VIEW_APPEARANCE[view],
    ...(view==='messages'?{theme:current.theme??DEFAULT_PREFERENCES.theme,themeColor:current.themeColor??DEFAULT_PREFERENCES.themeColor}:{}),
    ...current.viewAppearance?.[view],
    ...(view==='messages'?{...(patch.theme!==undefined?{theme:patch.theme}:{}),...(patch.themeColor!==undefined?{themeColor:patch.themeColor}:{})}:{}),
    ...patch.viewAppearance?.[view]
  }])) as ViewAppearanceMap
  const rawOrder={...current.libraryItemOrder,...patch.libraryItemOrder}
  const libraryItemOrder:LibraryItemOrder={}
  for(const sec of LIBRARY_ORDER_SECTIONS){
    const list=rawOrder[sec]
    if(Array.isArray(list)){
      const seen=new Set<string>()
      libraryItemOrder[sec]=list.filter((id):id is string=>typeof id==='string'&&id.length>0&&!seen.has(id)&&(seen.add(id),true))
    }
  }
  const shellTheme:ShellTheme = patch.shellTheme ?? (cleanCurrent as Partial<Preferences>).shellTheme ?? deriveShellTheme(viewAppearance.messages.theme)
  const readerPaperTone:ReaderPaperTone = patch.readerPaperTone ?? (cleanCurrent as Partial<Preferences>).readerPaperTone ?? DEFAULT_PREFERENCES.readerPaperTone
  return {...DEFAULT_PREFERENCES,...(cleanCurrent as Partial<Preferences>),...patch,messageWallpaper:{...DEFAULT_MESSAGE_WALLPAPER,...current.messageWallpaper,...patch.messageWallpaper},viewAppearance,libraryItemOrder,theme:viewAppearance.messages.theme,themeColor:viewAppearance.messages.themeColor,shellTheme,readerPaperTone}
}
export const resolveViewAppearance=(preferences?:Partial<Preferences>)=>mergePreferences(preferences).viewAppearance
export function presentationForView(view:{kind:string;returnTo?:{kind:string}}):PresentationView{
  const kind=view.kind==='plan'||view.kind==='library'?view.kind:view.returnTo?.kind
  return kind==='plan'?'plan':kind==='library'?'library':'messages'
}

const appearanceSchema={type:'object',additionalProperties:false,properties:{theme:{enum:THEMES},themeColor:{type:'string',pattern:'^#[0-9a-fA-F]{6}$'}}}
export const PREFERENCES_PATCH_SCHEMA={type:'object',additionalProperties:false,properties:{
  messageWallpaper:MESSAGE_WALLPAPER_SCHEMA,
  language:{enum:LANGUAGES},defaultPermissionMode:{enum:['default','acceptEdits','bypassPermissions']},
  employeeWorkspacesRoot:{type:'string',maxLength:1000},
  theme:{enum:THEMES,description:'Legacy alias for Messages appearance only'},themeColor:appearanceSchema.properties.themeColor,
  shellTheme:{enum:SHELL_THEMES},
  readerPaperTone:{enum:READER_PAPER_TONES},
  viewAppearance:{type:'object',additionalProperties:false,properties:Object.fromEntries(PRESENTATION_VIEWS.map(view=>[view,appearanceSchema])),description:'Partial per-view changes; omitted views and fields are retained'},
  sidebarWidth:{type:'number',minimum:SIDEBAR_MIN,maximum:SIDEBAR_MAX},
  pageZoom:{type:'number',minimum:.75,maximum:1.5},explorerWidth:{type:'number',minimum:140,maximum:520},explorerCollapsed:{type:'boolean'},explorerTreeCollapsed:{type:'boolean'},assetDrawerWidth:{type:'number',minimum:260,maximum:600},terminalHeight:{type:'number',minimum:120,maximum:600},
  libraryItemOrder:{type:'object',additionalProperties:false,properties:{workspaces:{type:'array',items:{type:'string',minLength:1,maxLength:200},uniqueItems:true,maxItems:2000},messages:{type:'array',items:{type:'string',minLength:1,maxLength:200},uniqueItems:true,maxItems:5000}},description:'Ordered Library sidebar and shelf folder IDs per section'},
  ...Object.fromEntries(['defaultCodexModel','defaultClaudeModel','defaultClineModel','defaultPiModel'].map(key=>[key,{type:'string'}]))
}}

/** Preserve the chosen hue while keeping accent text readable on white cards. */
export function readableThemeAccent(color:string){
  const channels=[1,3,5].map(at=>parseInt(color.slice(at,at+2),16)),limit=1.05/4.5-.05
  const luminance=(scale:number)=>channels.reduce((sum,value,index)=>{const channel=value*scale/255;return sum+(channel<=.04045?channel/12.92:((channel+.055)/1.055)**2.4)*[.2126,.7152,.0722][index]},0)
  if(luminance(1)<=limit)return color
  let low=0,high=1
  for(let i=0;i<12;i++){const middle=(low+high)/2;if(luminance(middle)>limit)high=middle;else low=middle}
  return '#'+channels.map(value=>Math.floor(value*low).toString(16).padStart(2,'0')).join('')
}

export function normalizedSidebarWidth(value: number | undefined) { return value !== undefined && Number.isFinite(value) && value >= SIDEBAR_MIN && value <= SIDEBAR_MAX ? value : DEFAULT_PREFERENCES.sidebarWidth }
