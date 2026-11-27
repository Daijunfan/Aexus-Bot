import {ChatQuestionCard} from '../components/ChatQuestions'
import {formatMessageClock,formatMessageDateTime} from '../message-time'
import {NativeMessageContext,NativeInputBody} from '../components/NativeInputContext'
import {MessageFile} from './MessageAttachments'
import {SOURCE_VIEW_LABELS} from '../../../shared/message-source'
import {ReplyPreview} from './ReplyPreview'
import {translate as uiText,useI18n} from '../i18n'
// Rendering one conversation: turns, and the blocks inside them.

import {emojiCount,messageLayout,type BubbleGroup} from './messagePresentation'
import {MessageImages} from './MessageImage'
import {MessageRichBody} from './MessageRichBody'
import {MessageVisualCards} from './MessageVisualCard'
import {MessageCheckbox} from '../components/MessageSelectionBar'
import {useIsMessageHidden,useMessengerActions,useMessengerSelection,type MessengerActions} from '../components/useMessenger'
import {conversationKey} from '../../../shared/messenger'
import {MessageActions} from './MessageActions'
import {MessageReceipt} from './MessageReceipt'
import {MessageBubbleTail} from './MessageBubbleTail'
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,type RefObject} from 'react'
import {RichMessageText} from './RichMessageText'
import {useMessageRowState} from './MessageViewport'
import {Icon} from '../components/Icon'
import {EngineData,RawData} from '../components/EngineData'
import type { Block, Item } from '../../../shared/types'
import { format, summarize, truncate } from '../../../shared/transcript'
import { emitAmbientFeedback } from './ambientFeedback'
import { saveChatSnippetToMission } from './saveToMission'
import {
  CHAT_TARGET_JUMP_EVENT,
  CHAT_TARGET_JUMP_KEY,
  consumePendingChatTargetJump,
  consumePendingTraceFlash,
  markPendingTraceFlash,
  openConversationByKey,
  registerChatJumpNavigator,
  saveSnippetToStudyMindMap,
  triggerTraceFlashOnElement,
  type ChatTargetJumpDetail,
} from './saveToStudyMindMap'

import {
  computeMessageSurfaceVisible,
  useIsMessageSurfaceVisible,
  useMessageSurfaceState,
} from './useMessageSurfaceVisible'

export { CHAT_TARGET_JUMP_EVENT, CHAT_TARGET_JUMP_KEY, computeMessageSurfaceVisible, useIsMessageSurfaceVisible, useMessageSurfaceState }

const EMPTY_IMAGE_PATHS:string[]=[]

function locateChatRow(scope: ParentNode | null | undefined, messageId?: string): HTMLElement | null {
  if (!scope || !messageId || typeof CSS === 'undefined' || typeof CSS.escape !== 'function') return null
  return scope.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(messageId)}"]`)
}

export type UseChatTargetJumpOptions = {
  currentConversation?: string
  active?: boolean
}

/**
 * Full-duplex reverse-trace listener & sessionStorage consumer (`aexus:jump-chat-message` + `aexus.chatTargetJump`).
 * Navigates to `{ conversation, id: messageId, quote }` via MessengerActions (or switches conversation when `messageId` is omitted)
 * without 1-frame premature pulse consumption — delegating trace flash to `MessageViewport.scrollToMessage` convergence.
 */
export function useChatTargetJump(
  conversation?: string,
  containerRef?: RefObject<HTMLElement | null>,
  options?: UseChatTargetJumpOptions,
): void {
  const actions = useMessengerActions()
  const { visible: surfaceVisible, activationEpoch } = useMessageSurfaceState(
    containerRef,
    options?.active ?? true,
    Boolean(options?.currentConversation),
  )
  const actionsRef = useRef(actions)
  const conversationRef = useRef(conversation)
  const currentConversationRef = useRef(options?.currentConversation)
  const surfaceVisibleRef = useRef(surfaceVisible)
  const traceCleanupRef = useRef<(() => void) | null>(null)

  actionsRef.current = actions
  conversationRef.current = conversation
  currentConversationRef.current = options?.currentConversation
  surfaceVisibleRef.current = surfaceVisible

  useEffect(
    () => () => {
      traceCleanupRef.current?.()
      traceCleanupRef.current = null
    },
    [],
  )

  const executeJump = useCallback(
    (target: ChatTargetJumpDetail) => {
      traceCleanupRef.current?.()
      traceCleanupRef.current = null

      if (!target.messageId) {
        actionsRef.current?.setJump((prev) => (prev?.conversation === target.conversation ? null : prev))
        const preserved = currentConversationRef.current
        if (preserved && preserved === target.conversation) {
          return
        }
        if (!surfaceVisibleRef.current || conversationRef.current !== target.conversation) {
          void openConversationByKey(target.conversation)
        }
        return
      }

      markPendingTraceFlash(target.conversation, target.messageId)
      const nav = actionsRef.current
      if (nav) {
        void Promise.resolve(
          nav.navigate(
            {
              conversation: target.conversation,
              id: target.messageId,
              ...(target.quote ? { quote: target.quote } : {}),
            },
            undefined,
            currentConversationRef.current,
          ),
        ).catch(() => {})
        return
      }
      const scope = containerRef?.current ?? (typeof document !== 'undefined' ? document : null)
      const row = locateChatRow(scope, target.messageId)
      if (row) {
        row.scrollIntoView({ block: 'center', behavior: 'instant' })
        if (consumePendingTraceFlash(target.conversation, target.messageId)) {
          traceCleanupRef.current = triggerTraceFlashOnElement(row)
        }
      }
    },
    [containerRef],
  )

  useEffect(() => {
    const token = Symbol('chat-jump-navigator')
    return registerChatJumpNavigator(token, executeJump, {
      conversation,
      fallback: false,
      isActive: () => surfaceVisibleRef.current,
    })
  }, [conversation, executeJump])

  useLayoutEffect(() => {
    if (!surfaceVisible) return
    const pending = conversation ? consumePendingChatTargetJump(conversation) : consumePendingChatTargetJump()
    if (!pending) return
    executeJump(pending)
  }, [conversation, surfaceVisible, activationEpoch, executeJump])
}

let turnFallbackNavCount = 0
let turnFallbackUnregister: (() => void) | null = null
let turnFallbackTraceCleanup: (() => void) | null = null
let latestTurnActions: MessengerActions | null = null

function useTurnFallbackNavigator(actions: MessengerActions | null): void {
  latestTurnActions = actions
  useEffect(() => {
    turnFallbackNavCount += 1
    if (!turnFallbackUnregister) {
      const token = Symbol('turn-fallback-navigator')
      turnFallbackUnregister = registerChatJumpNavigator(
        token,
        (target) => {
          turnFallbackTraceCleanup?.()
          turnFallbackTraceCleanup = null

          if (!target.messageId) {
            latestTurnActions?.setJump((prev) => (prev?.conversation === target.conversation ? null : prev))
            void openConversationByKey(target.conversation)
            return
          }

          markPendingTraceFlash(target.conversation, target.messageId)
          if (latestTurnActions) {
            void Promise.resolve(
              latestTurnActions.navigate({
                conversation: target.conversation,
                id: target.messageId,
                ...(target.quote ? { quote: target.quote } : {}),
              }),
            ).catch(() => {})
            return
          }
          const row = locateChatRow(typeof document !== 'undefined' ? document : null, target.messageId)
          if (row) {
            row.scrollIntoView({ block: 'center', behavior: 'instant' })
            if (consumePendingTraceFlash(target.conversation, target.messageId)) {
              turnFallbackTraceCleanup = triggerTraceFlashOnElement(row)
            }
          }
        },
        { fallback: true },
      )
    }
    return () => {
      turnFallbackNavCount = Math.max(0, turnFallbackNavCount - 1)
      if (turnFallbackNavCount === 0) {
        turnFallbackTraceCleanup?.()
        turnFallbackTraceCleanup = null
        if (turnFallbackUnregister) {
          turnFallbackUnregister()
          turnFallbackUnregister = null
        }
      }
    }
  }, [])
}

export const Turn=memo(function Turn({ item,worker,replyId,messageEmployee,messageAuthor,timestamp,onReply,onSaveToMindMap,onSaveToMission,onTrackMission,bubbleGroup,conversationEmployee,replyAuthor,requestAuthor,streaming }: { item: Item;worker?:string;conversationEmployee?:string;replyAuthor?:string;requestAuthor?:string;bubbleGroup?:BubbleGroup;replyId?:string;messageEmployee?:string;messageAuthor?:string;timestamp?:number|null;onReply?:(item:Item)=>void;onSaveToMindMap?:(text:string,authorLabel:string,messageId:string)=>void;onSaveToMission?:(text:string,authorLabel:string,messageId?:string)=>void;onTrackMission?:(item:Extract<Item,{role:'user'}>)=>void;streaming?:boolean }) {
  useI18n()

  const actions=useMessengerActions(),selectionSlice=useMessengerSelection()
  useTurnFallbackNavigator(actions)
  const conversation=messageEmployee?conversationKey('employee',messageEmployee):undefined
  const hiddenForUser=useIsMessageHidden(conversation,item.id)
  const selecting=!!conversation&&selectionSlice?.selection?.conversation===conversation,selected=selecting&&!!selectionSlice?.selection?.ids.includes(item.id)
  const onReplyRef=useRef(onReply);onReplyRef.current=onReply
  const handleReply=useCallback(()=>{onReplyRef.current?.(item)},[item])
  const looseImages=useMemo(()=>{
    if(item.role!=='user'&&item.role!=='assistant')return EMPTY_IMAGE_PATHS
    if(!item.images?.length)return EMPTY_IMAGE_PATHS
    const cardImagePaths=new Set((item.visualCards??[]).flatMap(c=>(c.images??[]).map(img=>img.path).filter(Boolean)))
    return cardImagePaths.size?item.images.filter(p=>!cardImagePaths.has(p)):item.images
  },[item])
  const select=(event:React.MouseEvent)=>{if(selecting&&event.currentTarget.contains(event.target as Node)&&!(event.target as Element).closest('.message-select-toggle')){event.preventDefault();event.stopPropagation();actions?.toggleSelection?.(conversation!,item.id)}}
  if(conversation&&hiddenForUser)return <div className="message-hidden" data-chat-item={item.id}><Icon name="eye-closed"/>{uiText("Message hidden for you")}<button onClick={()=>void actions?.message(conversation,item.id,{hidden:false})}>{uiText("Show message")}</button></div>
  const clock=timestamp?{dateTime:new Date(timestamp).toISOString(),title:formatMessageDateTime(timestamp,true),label:formatMessageClock(timestamp)}:null
  const time=clock?<time className="message-time" dateTime={clock.dateTime} title={clock.title}>{clock.label}</time>:null
  if (item.role === 'user') {
    const userAuthorLabel = requestAuthor ?? uiText('You')
    const pinUserToMindMap = messageEmployee
      ? (excerpt?: string) => {
          const content = excerpt?.trim() || item.text
          if (onSaveToMindMap) {
            onSaveToMindMap(content, userAuthorLabel, item.id)
          } else {
            return saveSnippetToStudyMindMap({
              text: content,
              sourceTitle: messageAuthor ?? uiText('Conversation'),
              authorName: userAuthorLabel,
              conversation,
              messageId: item.id,
            })
          }
        }
      : undefined
    const pushUserToMission = messageEmployee
      ? (excerpt?: string) => {
          const content = excerpt?.trim() || item.text
          if (onSaveToMission) {
            return onSaveToMission(content, userAuthorLabel, item.id)
          }
          return saveChatSnippetToMission({
            sourceTitle: messageAuthor ?? uiText('Conversation'),
            authorName: userAuthorLabel,
            text: content,
            conversation,
            messageId: item.id,
          })
        }
      : undefined
    return (
      <div className="turn user" data-message-layout={messageEmployee?messageLayout(item.text):undefined} data-source-view={item.sourceView} title={item.sourceView?uiText('Sent from {0} view',[uiText(SOURCE_VIEW_LABELS[item.sourceView])]):undefined} data-emoji-count={messageEmployee&&!item.reply&&!item.images?.length&&!item.files?.length&&!item.visualCards?.length?emojiCount(item.text):undefined} data-bubble-group={bubbleGroup} data-selecting={selecting||undefined} data-selected={selected||undefined} onClickCapture={select} data-chat-item={item.id}>
        <div className="bubble">{messageEmployee&&<MessageBubbleTail/>}{messageEmployee&&!requestAuthor&&<div className="message-row-heading">{uiText('You')}</div>}{!messageEmployee&&item.context&&<NativeMessageContext context={item.context} text={item.text}/>}<MessageCheckbox conversation={conversation} id={item.id}/>{requestAuthor&&<span className="message-request-author">{uiText('From {0}',[requestAuthor])}</span>}{item.reply&&<ReplyPreview reply={item.reply} author={replyAuthor??uiText('Original message')} onNavigate={()=>conversationEmployee&&actions?.navigate?.({conversation:item.reply!.conversation??conversationKey('employee',conversationEmployee),id:item.reply!.id,quote:item.reply!.quote},{conversation:conversationKey('employee',conversationEmployee),id:item.id})}/>}{messageEmployee?<MessageRichBody employee={messageEmployee} text={item.text} paths={looseImages} messageId={item.id}/>:<NativeInputBody text={item.text} context={item.context}/>}{messageEmployee&&item.visualCards?.length?<MessageVisualCards cards={item.visualCards} employee={messageEmployee} messageId={item.id}/>:null}{worker?<MessageImages worker={worker} paths={item.images??[]} messageId={item.id} caption={item.text}/>:messageEmployee?null:item.images?.map(path=><div className="message-image-label" key={path}>🖼 {path}</div>)}{worker&&item.files?.map(file=><MessageFile key={file.path} conversation={'worker:'+worker} messageId={item.id} file={file}/>)}{conversationEmployee&&item.files?.map(file=><MessageFile messageId={item.id} key={file.path} conversation={conversationKey('employee',conversationEmployee)} file={file}/>)}{messageEmployee&&item.delivery&&['preparing','queued','failed','interrupted'].includes(item.delivery.state)&&<small className="direct-delivery" data-state={item.delivery.state} role={['failed','interrupted'].includes(item.delivery.state)?'alert':undefined}>{uiText(item.delivery.state==='preparing'?'Sending…':item.delivery.state==='queued'?'Queued':item.delivery.state==='failed'?'Send failed':'Interrupted')}{item.delivery.error&&<span>{item.delivery.error}</span>}</small>}{messageEmployee&&item.outbound?<span className="message-time message-time-with-receipt">{clock&&<time dateTime={clock.dateTime} title={clock.title}>{clock.label}</time>}<MessageReceipt outbound={item.outbound}/></span>:time}{messageEmployee&&<MessageActions conversation={conversation} id={item.id} images={(item.images?.length??0)+(item.files?.length??0)} text={item.text} onReply={onReply?handleReply:undefined} onTrackMission={onTrackMission&&item.text.trim()&&!item.text.startsWith('/')?()=>onTrackMission(item):undefined} onSaveToMindMap={pinUserToMindMap} onSaveToMission={pushUserToMission}/>}</div>
      </div>
    )
  }
  if (item.role === 'notice') {
    return <div className={`turn notice ${item.tone}`}>{item.text}</div>
  }
  const blocks=messageEmployee?item.blocks.filter(block=>block.kind==='text'&&block.text.trim()):item.blocks
  if(messageEmployee&&!blocks.length&&!item.images?.length&&!item.files?.length&&!item.visualCards?.length)return null
  const lastBlock=blocks.at(-1)
  const streamingText=!!streaming&&lastBlock?.kind==='text'
  const assistantText=item.blocks.filter(block=>block.kind==='text').map(block=>block.text).join('\n\n')
  const assistantAuthorLabel=messageAuthor??uiText('Teammate')
  const pinAssistantToMindMap=messageEmployee
    ? (excerpt?:string) => {
        const content=excerpt?.trim()||assistantText
        if(onSaveToMindMap){
          return onSaveToMindMap(content,assistantAuthorLabel,item.id)
        }
        return saveSnippetToStudyMindMap({
          text:content,
          sourceTitle:assistantAuthorLabel,
          authorName:assistantAuthorLabel,
          conversation,
          messageId:item.id,
        })
      }
    : undefined
  const pushAssistantToMission=messageEmployee
    ? (excerpt?:string) => {
        const content=excerpt?.trim()||assistantText
        if(onSaveToMission){
          return onSaveToMission(content,assistantAuthorLabel,item.id)
        }
        return saveChatSnippetToMission({
          sourceTitle:assistantAuthorLabel,
          authorName:assistantAuthorLabel,
          text:content,
          conversation,
          messageId:item.id,
        })
      }
    : undefined
  return (
    <div className="turn assistant" data-streaming={streamingText?'true':undefined} data-message-layout={messageEmployee?messageLayout(blocks.filter(block=>block.kind==='text').map(block=>block.text).join('\n\n')):undefined} data-emoji-count={messageEmployee&&!item.visualCards?.length&&item.blocks.length===1&&item.blocks[0].kind==='text'?emojiCount(item.blocks[0].text):undefined} data-bubble-group={bubbleGroup} data-selecting={selecting||undefined} data-selected={selected||undefined} onClickCapture={select} data-chat-item={item.id}>{messageEmployee&&<MessageBubbleTail/>}<MessageCheckbox conversation={conversation} id={item.id}/>{messageEmployee&&<div className="message-row-heading">{assistantAuthorLabel}</div>}
      {messageEmployee&&item.questionId?<ChatQuestionCard id={item.questionId} fallback={blocks.filter(block=>block.kind==='text').map(block=>block.text).join('\n')}/>:messageEmployee?<MessageRichBody employee={messageEmployee} text={blocks.filter(block=>block.kind==='text').map(block=>block.text).join('\n\n')} paths={looseImages} messageId={item.id}/>:blocks.map((b, i) => (
        <BlockView key={i} block={b} english={!!messageEmployee} plainText={!!messageEmployee} stateKey={b.id??String(i)} streaming={streamingText&&i===blocks.length-1}/>
      ))}
      {messageEmployee&&item.visualCards?.length?<MessageVisualCards cards={item.visualCards} employee={messageEmployee} messageId={item.id}/>:null}
      {messageEmployee&&item.questionId&&<MessageImages employee={messageEmployee} paths={item.images??[]} messageId={item.id} caption={item.blocks.filter(b=>b.kind==='text').map(b=>b.text).join('\n')}/>}
      {messageEmployee&&item.files?.map(file=><MessageFile key={file.path} messageId={item.id} conversation={conversationKey('employee',messageEmployee)} file={file}/>)}
      {replyId&&<span className="reply-seen-marker" data-reply-id={replyId} aria-hidden="true"/>}{time}
      {messageEmployee&&<MessageActions conversation={conversation} id={item.id} images={(item.images?.length??0)+(item.files?.length??0)} text={assistantText} onReply={onReply&&(item.blocks.some(block=>block.kind==='text'&&block.text.trim())||!!item.images?.length||!!item.files?.length)?handleReply:undefined} onSaveToMindMap={pinAssistantToMindMap} onSaveToMission={pushAssistantToMission}/>}
    </div>
  )
})

export const BlockView=memo(function BlockView({ block,english=false,plainText=false,stateKey='body',streaming=false }: { block: Block;english?:boolean;plainText?:boolean;stateKey?:string;streaming?:boolean }) {
  useI18n()

  if (block.kind === 'text') {
    // JSON replies remain intact in the CLI transcript; the UI adds a readable view.
    let data:unknown
    try { if(!plainText&&block.text.trim().startsWith('{'))data=JSON.parse(block.text) } catch {}
    if(data&&typeof data==='object')return <details className="command-data" open><summary>{english?uiText("Result"):uiText("Result")}</summary><EngineData data={data}/><RawData data={data}/></details>
    return <RichMessageText className={streaming?'text is-streaming':'text'} text={block.text} quoteText stateKey={stateKey} streaming={streaming}/>
  }
  if (block.kind === 'thinking') return <Thinking text={block.text} done={block.done} stateKey={stateKey}/>
  return <ToolCall block={block} />
})

export function Thinking({ text, done,stateKey='thinking' }: { text: string; done: boolean;stateKey?:string }) {
  useI18n()

  const [open, setOpen] = useMessageRowState('thinking:'+stateKey,false)
  const streaming = !done
  const expanded = open || streaming
  return (
    <div className={`thinking ${streaming ? 'streaming' : ''}`} data-open={expanded ? 'true' : 'false'}>
      <button className="thinking-head" aria-expanded={expanded} onClick={() => setOpen((v) => !v)}>
        <span className="chev" aria-hidden="true">▸</span>
        <span className="thinking-label">
          {streaming ? uiText("Thinking…") : uiText("Thought")}
          {streaming && <span className="ellipsis" />}
        </span>
      </button>
      {expanded && <div className="thinking-body">{text}</div>}
    </div>
  )
}

export function ToolCall({ block }: { block: Block }) {
  useI18n()

  if (block.kind !== 'tool') return null
  const [open, setOpen] = useMessageRowState('tool:'+block.id,false)
  const detail = summarize(block.input)
  return (
    <div className={`tool ${block.running ? 'running' : ''} ${block.isError ? 'errored' : ''}`} data-open={open ? 'true' : 'false'}>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={`status ${block.running ? 'spin' : block.isError ? 'bad' : 'good'}`}>
          {block.running ? '◐' : block.isError ? '✕' : '✓'}
        </span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-arg">{detail}</span>
        {block.running && block.elapsed !== undefined && (
          <span className="tool-elapsed">{block.elapsed}{uiText("s")}</span>
        )}
        <span className="chev" aria-hidden="true">▸</span>
      </button>
      {open && (
        <div className="tool-detail">
          {block.input && Object.keys(block.input).length > 0 && (
            <pre className="tool-io">{format(block.input)}</pre>
          )}
          {block.result !== undefined && (
            <pre className={`tool-io result ${block.isError ? 'bad' : ''}`}>
              {truncate(block.result)}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
