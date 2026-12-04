/** Navigation belongs to the CLI service, even when no desktop is attached. */
export type ChatsSubpage = 'web' | 'dot-grok' | 'board'

export type ViewState = {
  kind: 'chats' | 'library' | 'messages' | 'news' | 'employee' | 'conversation' | 'initialization' | 'settings' | 'plugin' | 'clone'
  revision: number
  chatsSubpage?: ChatsSubpage
  librarySection?: 'overview' | 'files' | 'search' | 'hosts'
  libraryHostId?: string
  libraryQuery?: string
  name?: string
  pluginId?: string
  employee?: string
  chatId?: string
  channelId?: string
  sourceId?: string
  tools?:'skills'|'mcp'|'account'|'usage'|'config'|'export'|'background'
  settings?: string
  details?: boolean
  shared?: boolean
  /** Return from an existing workbench or editor to its originating view. */
  returnTo?: {kind:'chats';chatsSubpage?:ChatsSubpage;chatId?:string}|{kind:'library';librarySection?:ViewState['librarySection']}|{kind:'messages';employee?:string;chatId?:string}|{kind:'news';channelId?:string;sourceId?:string;chatId?:string}
}
