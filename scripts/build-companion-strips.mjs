import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const input = process.argv[2]
if (!input) throw Error('Provide the JSON manifest for the original 4×2 image sheets.')
const entries = JSON.parse(await fs.readFile(input, 'utf8'))
const destination = path.resolve(import.meta.dirname, '../src/renderer/src/assets/pets')
const frameWidth = 384
const frameHeight = 416
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const sources = { titan: [], hunter: [] }

function bounds(data, width, height, maxY = height) {
  let left = width, top = height, right = -1, bottom = -1
  for (let y = 0; y < maxY; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 80) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = y
    }
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 }
}

for (const { id, family, file, prompt } of entries) {
  if (!sources[family] || !new RegExp(`^${family}-[a-z]+-chibi$`).test(id)) throw Error('Unexpected companion ID: ' + id)
  const png = await fs.readFile(file)
  const dimensions = await sharp(png).metadata()
  if (!dimensions.hasAlpha) throw Error(id + ' must contain a transparent background')
  const figures = []
  for (let frame = 0; frame < 8; frame++) {
    const row = Math.floor(frame / 4)
    const column = frame % 4
    const left = Math.floor(column * dimensions.width / 4)
    const right = Math.floor((column + 1) * dimensions.width / 4)
    const top = Math.floor(row * dimensions.height / 2)
    const bottom = Math.floor((row + 1) * dimensions.height / 2)
    const { data, info } = await sharp(png).extract({ left, top, width: right - left, height: bottom - top })
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const art = bounds(data, info.width, info.height)
    if (art.width <= 0 || art.height < info.height * .55) throw Error(`${id} frame ${frame + 1} is missing its full figure`)
    const head = bounds(data, info.width, info.height, art.top + Math.floor(art.height * .46))
    const headCenter = head.left + head.width / 2 - art.left
    figures.push({ data, info, art, headCenter })
  }
  // The same scale, eye centre and foot baseline across frames prevent visible jumps.
  const scale = Math.min(382 / Math.max(...figures.map(figure => figure.art.height)),
    356 / Math.max(...figures.map(figure => figure.art.width)))
  const tiles = await Promise.all(figures.map(async ({ data, info, art, headCenter }, frame) => {
    const width = Math.round(art.width * scale)
    const height = Math.round(art.height * scale)
    const left = Math.min(frameWidth - width - 4, Math.max(4, Math.round(frameWidth / 2 - headCenter * scale)))
    return {
      input: await sharp(data, { raw: info }).extract(art).resize(width, height).png().toBuffer(),
      left: frame * frameWidth + left,
      top: frameHeight - height - 9,
    }
  }))
  const strip = await sharp({ create: { width: frameWidth * 8, height: frameHeight, channels: 4, background: '#00000000' } })
    .composite(tiles).webp({ lossless: true }).toBuffer()
  const dir = path.join(destination, family)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, id + '.webp'), strip)
  sources[family].push({
    id, file: id + '.webp', sha256: sha256(strip), generatedImageSha256: sha256(png), tool: 'image_gen',
    sourceLayout: '4 × 2, row-major', frameSize: [frameWidth, frameHeight],
    poses: ['idle', 'blink', 'work', 'work', 'greet', 'greet', 'rest', 'rest'],
    reference: '../fate/fate-saber-chibi.webp (first frame)', prompt,
  })
}
for (const [family, characters] of Object.entries(sources)) {
  if (!characters.length) continue
  await fs.writeFile(path.join(destination, family, 'sources.json'),
    JSON.stringify({ kind: 'generated TV anime fan art', redistributionReview: 'pending', characters }, null, 2) + '\n')
}
console.log(`Encoded ${entries.length} full eight-frame companion strips`)
