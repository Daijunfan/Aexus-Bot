import {mkdir} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createCanvas, loadImage} from '@napi-rs/canvas'
import sharp from 'sharp'
import {motionDelay,motionFrames,paintEngineerMotion} from './rig-engineer-avatar.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const assets = path.join(root, 'src/renderer/src/assets/engineers/archive/first-series')
const portraitDir = path.join(assets, 'portraits')
const motionDir = path.join(assets, 'motion')
const diameter = 256
const positions = [[62,40],[667,40],[61,658],[670,658]]
const series = [
  {atlas:'engineer-atlas.png', ids:['aexus-slate','aexus-pine','aexus-alloy','aexus-ember'],
    patches:[[177,220,24],[66,224,22],[177,220,24],[177,220,24]]},
  {atlas:'vector.png', ids:['aexus-vector'], patches:[[177,220,24]]},
  {atlas:'research-atlas.png', ids:['aexus-alder','aexus-rhone'],
    patches:[[177,220,24],[65,224,22]]},
]

await Promise.all([mkdir(portraitDir, {recursive:true}), mkdir(motionDir, {recursive:true})])
// Lift the white mark from the design source. The black plate is fully transparent.
const {data: icon, info} = await sharp(path.join(root, 'Aexus-bot.png'))
  .resize(512,512).extract({left:96,top:122,width:330,height:284}).removeAlpha().raw().toBuffer({resolveWithObject:true})
const glyph = Buffer.alloc(info.width * info.height * 4)
for (let index = 0; index < info.width * info.height; index++) {
  const value = Math.min(...icon.subarray(index * 3, index * 3 + 3))
  glyph[index * 4] = 234
  glyph[index * 4 + 1] = 238
  glyph[index * 4 + 2] = 244
  glyph[index * 4 + 3] = Math.round(255 * Math.max(0, value - 108) / 147)
}
const mark = await loadImage(await sharp(glyph,{raw:{width:info.width,height:info.height,channels:4}}).trim().png().toBuffer())

for (const {atlas, ids, patches} of series) {
  const source = await loadImage(path.join(assets,'source',atlas))
  for (const [slot,id] of ids.entries()) {
    const [left,top] = positions[slot]
    const layer = createCanvas(diameter, diameter), painter = layer.getContext('2d')
    painter.drawImage(source,left,top,520,520,0,0,diameter,diameter)
    painter.globalAlpha = 0.88
    const [markLeft,markTop,markWidth] = patches[slot]
    painter.drawImage(mark,markLeft,markTop,markWidth,Math.round(markWidth*mark.height/mark.width))

    const frame = createCanvas(diameter, diameter), context = frame.getContext('2d')
    const pose = createCanvas(diameter, diameter), poseContext = pose.getContext('2d')
    const sourcePixels = painter.getImageData(0,0,diameter,diameter).data
    function paint(frameIndex) {
      context.clearRect(0,0,diameter,diameter)
      context.save()
      context.beginPath()
      context.arc(128,128,127,0,Math.PI*2)
      context.clip()
      if (frameIndex === undefined) context.drawImage(layer,0,0)
      else {
        paintEngineerMotion(id,sourcePixels,poseContext,frameIndex)
        context.drawImage(pose,0,0)
      }
      context.restore()
      return frame.toBuffer('image/png')
    }
    await sharp(paint()).webp({quality:91}).toFile(path.join(portraitDir,id+'.webp'))
    const frames = []
    for (let index = 0; index < motionFrames; index++) {
      frames.push(await sharp(paint(index)).resize(144,144).png().toBuffer())
    }
    await sharp(frames,{join:{animated:true}}).webp({quality:79,loop:0,delay:frames.map(()=>motionDelay)}).toFile(path.join(motionDir,id+'.webp'))
  }
}
