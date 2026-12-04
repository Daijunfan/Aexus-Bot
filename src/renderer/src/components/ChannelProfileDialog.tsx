import {formatMessageDateTime} from '../message-time'
import {lazy,Suspense,useEffect,useState} from 'react'
import type {ChannelSourceInfo,ChannelStorageInfo,ChannelView} from '../../../shared/channels'
import {attachmentSize} from '../../../shared/message-attachments'
import {api} from '../api'
import {translate as uiText,interfaceLocale} from '../i18n'
import {ChannelAvatar,ChannelImage,channelPlatform} from './ChannelNewsCard'
import {Icon} from './Icon'
import {MessageWorkspace} from './MessageWorkspace'
import {StorageHostBadge} from './StorageHostBadge'
import '../styles/channel-profile.css'

const StorageMigrationModal=lazy(()=>import('./StorageMigrationModal').then(m=>({default:m.StorageMigrationModal})))

export function ChannelProfileDialog({sourceId,channel,onClose,onManage,onWatchAuthor,onAccess,onMigrate}:{sourceId?:string;channel:ChannelView;onClose:()=>void;onManage:()=>void;onWatchAuthor?:()=>void;onAccess?:()=>void;onMigrate?:()=>void}){
 const [source,setSource]=useState<ChannelSourceInfo>(),[error,setError]=useState(''),[storageInfo,setStorageInfo]=useState<ChannelStorageInfo|null>(null),[migrating,setMigrating]=useState(false),[storageReload,setStorageReload]=useState(0)
 useEffect(()=>{let alive=true;if(sourceId)void api.call<ChannelSourceInfo>('channel.source-info',{id:sourceId}).then(value=>{if(alive)setSource(value)}).catch(cause=>alive&&setError(cause.message));return()=>{alive=false}},[sourceId])
 useEffect(()=>{if(sourceId){setStorageInfo(null);return}let alive=true;void api.call<ChannelStorageInfo>('channel.storage-info',{id:channel.id}).then(value=>{if(alive)setStorageInfo(value)}).catch(()=>{});return()=>{alive=false}},[sourceId,channel.id,channel.revision,storageReload])
 const title=source?.name??channel.name,platform=source?.plugin??channel.kind,avatar=sourceId?source?.sourceAvatar:channel.avatar
 const storage=storageInfo?.storage??channel.storage
 const storageBytes=storageInfo?(storageInfo.workspaceBytes??0)+(storageInfo.mediaBytes??0)+(storageInfo.documentBytes??0)+(storageInfo.legacyLocalBytes??0):0
 const footprintParts=[channel.postCount>0?uiText(channel.postCount===1?'{0} post':'{0} posts',[channel.postCount]):null,storageInfo&&storageInfo.mediaCount>0?uiText('{0} media',[storageInfo.mediaCount]):null,storageBytes>0?attachmentSize(storageBytes):null].filter(Boolean).join(' · ')
 return <MessageWorkspace className="channel-profile-dialog" size="md" title={uiText(sourceId?'Author information':'Channel information')} subtitle={title+' · '+channelPlatform(platform)} icon="info" closeLabel={uiText('Close information')} onClose={onClose} footer={<>{sourceId&&onWatchAuthor&&<button type="button" data-watch-author={sourceId} onClick={onWatchAuthor}><Icon name="radio-tower"/>{uiText('Watch this author')}</button>}{source?.authorUrl&&<button type="button" onClick={()=>void api.call('external.open',{url:source.authorUrl}).catch(cause=>setError(cause.message))}><Icon name="arrow-up-right"/>{uiText('View original profile')}</button>}{!sourceId&&<button type="button" onClick={()=>onMigrate?onMigrate():setMigrating(true)}><Icon name="arrow-swap"/>{uiText('Migrate storage…')}</button>}{onAccess&&(!sourceId||source?.canManage)&&<button type="button" onClick={onAccess}><Icon name="shield"/>{uiText('Channel access')}</button>}{(!sourceId||source?.canManage)&&<button type="button" className="primary" onClick={onManage}><Icon name="settings-gear"/>{uiText(sourceId?'Manage author':'Channel settings')}</button>}</>}>
  <div className="channel-profile-avatar">{source?.avatar?<ChannelImage channelId={source.channelId} postId={source.avatar.postId} mediaId={source.avatar.mediaId} maxEdge={96} alt="" fallback={<ChannelAvatar kind={platform} avatar={avatar} social={!!sourceId} name={title}/>}/>:<ChannelAvatar kind={platform} avatar={avatar} social={!!sourceId} name={title}/>}</div><h2>{title}</h2><p className="channel-profile-platform">{channelPlatform(platform)}</p>
  {sourceId&&!source&&!error&&<p role="status">{uiText('Loading…')}</p>}
  {source&&<p className="channel-profile-locator">{source.locator}</p>}
  {(!sourceId||source)&&<dl><div><dt>{uiText('Published articles')}</dt><dd>{new Intl.NumberFormat(interfaceLocale()).format(source?.postCount??channel.postCount)}</dd></div>{source?.lastPublishedAt&&<div><dt>{uiText('Latest publication')}</dt><dd>{formatMessageDateTime(source.lastPublishedAt,true)}</dd></div>}{!sourceId&&<div><dt>{uiText('Sources')}</dt><dd>{channel.sourceCount}</dd></div>}{source&&<div><dt>{uiText('Channel')}</dt><dd>{source.channelName}</dd></div>}{!sourceId&&<div><dt>{uiText('Storage host')}</dt><dd style={{display:'grid',gap:4,justifyItems:'start'}}><StorageHostBadge location={storage?.kind??'local'} hostId={storage?.hostId} hostName={storage?.hostName} path={storage?.directory} compact/>{storage?.directory&&<code className="storage-summary-path">{storage.directory}</code>}</dd></div>}{!sourceId&&footprintParts&&<div><dt>{uiText('Storage footprint')}</dt><dd>{footprintParts}</dd></div>}</dl>}
  {error&&<p role="alert">{error}</p>}
  {!sourceId&&migrating&&<Suspense fallback={null}><StorageMigrationModal entityKind="channel" entityId={channel.id} entityName={channel.name} expectedRevision={channel.revision} current={{kind:storage?.kind??'local',hostId:storage?.hostId,hostName:storage?.hostName,directory:storage?.directory??'',managed:storage?.managed}} onClose={()=>setMigrating(false)} onMigrated={()=>setStorageReload(v=>v+1)}/></Suspense>}
 </MessageWorkspace>
}
