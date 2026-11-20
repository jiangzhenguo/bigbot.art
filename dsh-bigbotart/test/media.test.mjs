import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  expandHome,
  isUnderRoot,
  looksLikeImagePath,
  readEmbeddableImage,
  sniffImageMediaType,
  withinMediaRoots,
} from '../lib/media.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])
const GIF = Buffer.from('GIF89a', 'ascii')

test('expandHome 只展开 ~ 前缀', () => {
  assert.equal(expandHome('~/a/b', '/home/u'), '/home/u/a/b')
  assert.equal(expandHome('/abs/path', '/home/u'), '/abs/path')
  assert.equal(expandHome('', '/home/u'), '')
})

test('isUnderRoot 按目录边界比较，避免前缀误命中', () => {
  assert.equal(isUnderRoot('/a/b/c.png', '/a/b'), true)
  assert.equal(isUnderRoot('/a/b', '/a/b'), true)
  assert.equal(isUnderRoot('/a/bc/c.png', '/a/b'), false)
})

test('魔数识别图片，不信任扩展名', () => {
  assert.equal(sniffImageMediaType(PNG), 'image/png')
  assert.equal(sniffImageMediaType(JPEG), 'image/jpeg')
  assert.equal(sniffImageMediaType(WEBP), 'image/webp')
  assert.equal(sniffImageMediaType(GIF), 'image/gif')
  assert.equal(sniffImageMediaType(Buffer.from('plain text')), null)
  assert.equal(sniffImageMediaType(Buffer.alloc(0)), null)
})

test('looksLikeImagePath 只按扩展名分类', () => {
  assert.equal(looksLikeImagePath('/a/b.PNG'), true)
  assert.equal(looksLikeImagePath('/a/b.jpeg'), true)
  assert.equal(looksLikeImagePath('/a/b.mp4'), false)
  assert.equal(looksLikeImagePath(''), false)
})

test('readEmbeddableImage 只读允许根目录下的图片', () => {
  const root = mkdtempSync(join(tmpdir(), 'bba-media-root-'))
  const outside = mkdtempSync(join(tmpdir(), 'bba-media-out-'))
  const good = join(root, 'cat.png')
  writeFileSync(good, PNG)
  const escaped = join(outside, 'cat.png')
  writeFileSync(escaped, PNG)

  assert.equal(withinMediaRoots(good, [root]), true)
  assert.equal(withinMediaRoots(escaped, [root]), false)

  const hit = readEmbeddableImage(good, [root])
  assert.equal(hit.ok, true)
  assert.equal(hit.mediaType, 'image/png')
  assert.equal(hit.name, 'cat.png')
  assert.equal(hit.bytes.byteLength, PNG.byteLength)

  const blocked = readEmbeddableImage(escaped, [root])
  assert.equal(blocked.ok, false)
  assert.match(blocked.reason, /不在允许回显的目录内/)
})

test('非图片、空文件、超大文件与不存在都返回原因而不是抛错', () => {
  const root = mkdtempSync(join(tmpdir(), 'bba-media-kinds-'))
  const text = join(root, 'a.png')
  writeFileSync(text, Buffer.from('not an image'))
  assert.match(readEmbeddableImage(text, [root]).reason, /不是可回显的图片/)

  const empty = join(root, 'empty.png')
  writeFileSync(empty, Buffer.alloc(0))
  assert.match(readEmbeddableImage(empty, [root]).reason, /为空/)

  const huge = join(root, 'huge.png')
  writeFileSync(huge, PNG)
  assert.match(readEmbeddableImage(huge, [root], 4).reason, /太大/)

  assert.match(readEmbeddableImage(join(root, 'missing.png'), [root]).reason, /不存在/)
})
