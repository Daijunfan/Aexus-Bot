// Import independently authored open-eye/blink pairs into the application's canonical head atlases.
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { SELECTABLE_AVATARS } from '../src/shared/office.ts'

const directory = process.argv[2]
if (!directory) throw Error('Supply a directory of pose-<avatar-id>.json records with id, file and prompt.')
const root = path.resolve(import.meta.dirname, '../src/renderer/src/assets/pets/portraits')
const destination = path.join(root, 'head-motion')
const catalog = path.join(root, 'companion-sources.json')
const side = 512
const inset = 26
const hash = data => createHash('sha256').update(data).digest('hex')
const records = new Map()
try {
  for (const item of JSON.parse(await fs.readFile(catalog, 'utf8')).characters) records.set(item.id, item)
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
await fs.mkdir(destination, { recursive: true })

// The artist may place the transparent gutter a few pixels off the canvas midpoint.
function splitColumn(data, width, height) {
  const middle = Math.floor(width / 2)
  for (let offset = 0; offset < width / 8; offset++) {
    for (const x of (offset ? [middle - offset, middle + offset] : [middle])) {
      let y = 0
      while (y < height && data[(y * width + x) * 4 + 3] < 24) y++
      if (y === height) return x
    }
  }
  throw Error('The two head silhouettes need a transparent gutter')
}

function bounds(pixels, width, height, start, end) {
  let left = end, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = start; x < end; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 24) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = y
    }
  }
  if (right < left) throw Error('Empty avatar frame')
  return { left, top, width: right - left + 1, height: bottom - top + 1 }
}
for (const name of (await fs.readdir(directory)).filter(name => /^pose-.*\.json$/.test(name)).sort()) {
  const { id, file, prompt } = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'))
  if (!SELECTABLE_AVATARS.includes(id) || name !== 'pose-' + id + '.json') throw Error('Unknown companion ' + id)
  const original = await fs.readFile(file)
  const generatedSha256 = hash(original)
  const target = path.join(destination, id + '.webp')
  if (records.get(id)?.packingRevision === 3 && records.get(id).generatedSha256 === generatedSha256 &&
      await fs.readFile(target).then(data => hash(data) === records.get(id).sha256, () => false)) continue
  const { data, info } = await sharp(original).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const split = splitColumn(data, info.width, info.height)
  const boxes = [bounds(data, info.width, info.height, 0, split), bounds(data, info.width, info.height, split, info.width)]
  // Eyelids may change the ink bounds. Both frames share one scale so the head stays still.
  const scale = (side - inset * 2) / Math.max(...boxes.flatMap(box => [box.width, box.height]))
  const frames = await Promise.all(boxes.map(async (box, i) => {
    const width = Math.round(box.width * scale), height = Math.round(box.height * scale)
    const input = await sharp(data, { raw: info }).extract(box).resize(width, height).png().toBuffer()
    return { input, left: i * side + Math.floor((side - width) / 2), top: Math.floor((side - height) / 2) }
  }))
  const atlas = await sharp({ create: { width: side * 2, height: side, channels: 4, background: '#00000000' } })
    .composite(frames).webp({ lossless: true }).toBuffer()
  await fs.writeFile(target, atlas)
  records.set(id, { id, file: 'head-motion/' + id + '.webp', sha256: hash(atlas), generatedSha256,
    packingRevision: 3, frameSize: [side, side], sourceFrames: boxes, tool: 'image_gen', prompt })
}
const characters = [...records.values()].sort((a, b) => a.id.localeCompare(b.id))
await fs.writeFile(catalog, JSON.stringify({ reference: 'Approved Levi portrait and the vintage cel sheet of Gilgamesh, Giyu and Gon',
  review: 'pending', characters }, null, 2) + '\n')
console.log('Imported head portraits:', characters.length)
