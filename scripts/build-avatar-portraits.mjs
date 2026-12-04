// Dedicated, quiet portraits. Never crop a moving greeting/sleep animation in the inbox.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import {buildHeadPortrait} from './avatar-head-framing.mjs'
import {SPRITE_REST_FRAMES,ANIME_AVATARS} from '../src/shared/office.ts'
const root=path.resolve(import.meta.dirname,'../src/renderer/src/assets/pets'),out=path.join(root,'portraits')
fs.mkdirSync(out,{recursive:true})
const motion=path.join(out,'head-motion')
fs.mkdirSync(motion,{recursive:true})
const report=[]
for(const id of [...Object.keys(SPRITE_REST_FRAMES),...ANIME_AVATARS]){
  const family=ANIME_AVATARS.includes(id)?id.split('-')[0]:'',source=path.join(root,family,id+'.webp')
  if(family && id.endsWith('-chibi')){
    const atlas=path.join(motion,id+'.webp')
    const {width,height}=await sharp(atlas).metadata()
    if(width!==2*height||height!==512)throw Error('Missing approved head pair: '+id)
    const portrait=await sharp(atlas).extract({left:0,top:0,width:height,height}).resize(256,256).webp({lossless:true}).toBuffer()
    fs.writeFileSync(path.join(out,id+'.webp'),portrait)
    report.push({id,layout:{source:'authored head pair'},frame:{width:height,height},width:256,height:256,bytes:portrait.length})
    continue
  }
  const existingPortrait=path.join(out,id+'.webp')
  if(!fs.existsSync(source)){
    if(fs.existsSync(existingPortrait)){
      report.push({id,layout:{source:'prebuilt portrait'},width:256,height:256,bytes:fs.statSync(existingPortrait).size})
      continue
    }
    throw Error('Missing source or prebuilt portrait: '+id)
  }
  const meta=await sharp(source).metadata(),width=family?meta.width/8:192,height=family?meta.height:208
  if(family){
    const {portrait,animation,layout}=await buildHeadPortrait(id,source,width,height)
    fs.writeFileSync(path.join(out,id+'.webp'),portrait)
    fs.writeFileSync(path.join(motion,id+'.webp'),animation)
    report.push({id,layout,frame:{width,height},width:256,height:256,bytes:portrait.length})
    continue
  }
  const {data,info}=await sharp(source).extract({left:0,top:0,width,height}).ensureAlpha().raw().toBuffer({resolveWithObject:true})
  let x0=width,y0=height,x1=-1,y1=-1
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(data[(y*width+x)*4+3]>48){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y)}
  if(x1<x0)throw Error('Empty portrait frame: '+id)
  const crop={left:x0,top:y0,width:x1-x0+1,height:y1-y0+1}
  const image=await sharp(data,{raw:info}).extract(crop).resize(256,256,{fit:'cover',position:'top'}).webp({lossless:true}).toBuffer()
  fs.writeFileSync(path.join(out,id+'.webp'),image)
  report.push({id,crop,frame:{width,height},width:256,height:256,bytes:image.length})
}
// Legacy Clawd stays renderable for saved identities; it is not reintroduced into the picker.
await sharp(path.join(root,'clawd.svg')).resize(220,220,{fit:'contain',background:'#00000000'}).extend({top:18,bottom:18,left:18,right:18,background:'#00000000'}).webp({lossless:true}).toFile(path.join(out,'clawd.webp'))
fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(report,null,2)+'\n')
console.log('Built '+(report.length+1)+' portraits and aligned anime head loops')
