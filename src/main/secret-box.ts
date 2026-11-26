import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { APP_HOME } from '../shared/protocol'

const keyDirectory = path.join(APP_HOME, 'cloud-hosts')
const keyFile = path.join(keyDirectory, 'credential.key')

function vaultKey(): Buffer {
  fs.mkdirSync(keyDirectory, { recursive: true, mode: 0o700 })
  if (fs.existsSync(keyFile)) return fs.readFileSync(keyFile)
  const key = crypto.randomBytes(32)
  fs.writeFileSync(keyFile, key, { mode: 0o600 })
  return key
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', vaultKey(), iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}

export function decryptSecret(encoded: string): string {
  const raw = Buffer.from(encoded, 'base64')
  const decipher = crypto.createDecipheriv('aes-256-gcm', vaultKey(), raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}
