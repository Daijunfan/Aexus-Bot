import { useEffect, useRef, useState } from 'react'
import type { ChatAttachmentDescriptor, ChatReplyDocument } from '../../../../shared/chats'
import { api } from '../../api'
import { Icon } from '../Icon'

type RoundFile = Pick<ChatAttachmentDescriptor, 'id' | 'name' | 'storedName' | 'mimeType' | 'isImage'>

async function readAttachment(id:string, roundId:string, file:RoundFile, active:()=>boolean) {
  const parts:ArrayBuffer[]=[]
  let offset:number|null=0
  do {
    const chunk:{dataBase64:string;nextOffset:number|null}=await api.call('chats.attachment-read',{
      id,roundId,attachmentId:file.id,offset,limit:262144,
    })
    if (!active()) return
    parts.push(Uint8Array.from(atob(chunk.dataBase64), c=>c.charCodeAt(0)).buffer)
    offset=chunk.nextOffset
  } while(offset!==null)
  return URL.createObjectURL(new Blob(parts,{type:file.mimeType}))
}

export function WebAiReplyDocument({ id, roundId, file, isZh }: {
  id: string; roundId: string; file: ChatReplyDocument; isZh: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const save = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const attachment = file.attachment ?? await api.call<ChatAttachmentDescriptor>('chats.reply-document', {
        id, roundId, fileId: file.id,
      })
      if (!mounted.current) return
      const url = await readAttachment(id, roundId, attachment, () => mounted.current)
      if (!url) return
      if (mounted.current) {
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = attachment.name
        anchor.click()
      }
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (cause) {
      if (mounted.current) setError((cause as Error).message)
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return <span className="chats-reply-document">
    <button type="button" className="attachment-pill" aria-busy={busy} disabled={busy}
      data-chats-reply-document={file.name} title={isZh ? '保存回复文档' : 'Save reply document'} onClick={() => void save()}>
      <Icon name="desktop-download" />{busy ? (isZh ? '正在保存…' : 'Saving…') : file.name}
    </button>
    {error && <small role="status" className="chats-reply-status">{error}</small>}
  </span>
}

export function WebAiRoundAttachment({id,roundId,file,isZh,onImageClick}:{
  id:string;roundId:string;file:RoundFile;isZh:boolean;onImageClick:(src:string,alt:string)=>void
}) {
  const ref=useRef<HTMLButtonElement>(null)
  const [src,setSrc]=useState('')
  const [error,setError]=useState('')
  const [requested,setRequested]=useState(0)
  const webUrl = api.mode==='web' && file.storedName
    ? '/api/chats-attachments/'+encodeURIComponent(file.storedName)+'?client='+encodeURIComponent(sessionStorage.getItem('aexus-bot-client') || '') : ''
  useEffect(()=>{
    if (webUrl || !ref.current || (!file.isImage && !requested)) return
    let active=true, url:string|undefined
    const load=async()=>{
      try {
        url=await readAttachment(id,roundId,file,()=>active)
        if (!url) return
        if (!active) { URL.revokeObjectURL(url); return }
        if (file.isImage) setSrc(url)
        else { const a=document.createElement('a');a.href=url;a.download=file.name;a.click() }
      } catch(cause){if(active)setError((cause as Error).message)}
    }
    const observer=new IntersectionObserver(entries=>{
      if (entries.some(entry=>entry.isIntersecting)){observer.disconnect();void load()}
    })
    if (!requested) observer.observe(ref.current)
    else void load()
    return ()=>{active=false;observer.disconnect();if(url)URL.revokeObjectURL(url)}
  },[id,roundId,file.id,file.name,file.isImage,file.mimeType,requested,webUrl])
  if (!file.isImage && webUrl) return <a className="attachment-pill" href={webUrl} download={file.name}><Icon name="attach"/>{file.name}</a>
  const image=webUrl||src
  return <button type="button" ref={ref} className={file.isImage?'chats-reply-image':'attachment-pill'}
    title={error || file.name} aria-label={file.name} onClick={()=>{
      if(file.isImage && image && !error)onImageClick(image,file.name)
      else {setError('');setRequested(n=>n+1)}
    }}>
    {file.isImage && image && !error ? <img className="chats-inline-img chats-sent-img" loading="lazy"
      data-chats-sent-image={file.id} alt={file.name} src={image} onError={()=>setError(isZh?'图片加载失败，重试':'Image unavailable · Retry')} /> :
      <span><Icon name={error?'refresh':file.isImage?'file-media':'attach'}/>{error?(isZh?'重试':'Retry'):file.name}</span>}
  </button>
}
