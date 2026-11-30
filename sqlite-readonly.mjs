// Minimal read-only SQLite reader, enough to look up one table row by its
// exact text key in a rollback-journal database such as VSCode-style
// state.vscdb. Zero dependencies, no writes, no WAL, no indexes.
//
// Not user credentials: this module is a generic file-format reader.

import { open } from "node:fs/promises"

const MAGIC = Buffer.from("SQLite format 3\0", "latin1")

function readVarint(buffer, offset) {
  let value = 0n
  let position = offset
  for (let i = 0; i < 8; i++) {
    if (position >= buffer.length) throw new Error("SQLite varint 越界")
    const byte = buffer[position++]
    value = (value << 7n) | BigInt(byte & 0x7f)
    if (!(byte & 0x80)) return { value: Number(value), position }
  }
  if (position >= buffer.length) throw new Error("SQLite varint 越界")
  value = (value << 8n) | BigInt(buffer[position++])
  return { value: Number(value), position }
}

// Per the SQLite file format: how much of a cell payload lives on the page
// itself, the rest spills to a linked list of overflow pages.
function localPayloadSize(payload, usable) {
  const maxLocal = usable - 35
  if (payload <= maxLocal) return payload
  const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23
  const spill = minLocal + ((payload - minLocal) % (usable - 4))
  return spill <= maxLocal ? spill : minLocal
}

function decodeRecord(buffer) {
  const header = readVarint(buffer, 0)
  if (header.value > buffer.length) throw new Error("SQLite 记录头越界")
  const types = []
  let cursor = header.position
  while (cursor < header.value) {
    const type = readVarint(buffer, cursor)
    types.push(type.value)
    cursor = type.position
  }
  if (cursor !== header.value) throw new Error("SQLite 记录头长度不匹配")
  const values = []
  for (const type of types) {
    if (type === 0) values.push(null)
    else if (type === 1) { values.push(buffer.readInt8(cursor)); cursor += 1 }
    else if (type === 2) { values.push(buffer.readInt16BE(cursor)); cursor += 2 }
    else if (type === 3) { values.push(buffer.readIntBE(cursor, 3)); cursor += 3 }
    else if (type === 4) { values.push(buffer.readInt32BE(cursor)); cursor += 4 }
    else if (type === 5) { // 48-bit signed integer
      let value = 0n
      for (let i = 0; i < 6; i++) value = (value << 8n) | BigInt(buffer[cursor + i])
      if (buffer[cursor] & 0x80) value -= 1n << 48n
      values.push(Number(value)); cursor += 6
    }
    else if (type === 6) { values.push(Number(buffer.readBigInt64BE(cursor))); cursor += 8 }
    else if (type === 7) { values.push(buffer.readDoubleBE(cursor)); cursor += 8 }
    else if (type === 8) values.push(0)
    else if (type === 9) values.push(1)
    else if (type >= 12 && type % 2 === 0) {
      const length = (type - 12) / 2
      if (cursor + length > buffer.length) throw new Error("SQLite BLOB 越界")
      values.push(buffer.subarray(cursor, cursor + length)); cursor += length
    }
    else if (type >= 13) {
      const length = (type - 13) / 2
      if (cursor + length > buffer.length) throw new Error("SQLite TEXT 越界")
      values.push(buffer.subarray(cursor, cursor + length).toString("utf8")); cursor += length
    }
    else throw new Error(`不支持的 SQLite 序列类型 ${type}`)
  }
  return values
}

export async function openSqlite(path) {
  const handle = await open(path, "r")
  try {
    const head = Buffer.alloc(100)
    const { bytesRead } = await handle.read(head, 0, 100, 0)
    if (bytesRead !== 100 || !head.subarray(0, 16).equals(MAGIC)) throw new Error("不是有效的 SQLite 数据库文件")
    const pageSize = head.readUInt16BE(16) || 65536
    if (pageSize < 512 || pageSize > 65536 || pageSize & (pageSize - 1)) throw new Error("不支持的 SQLite 页大小")
    const reserved = head.readUInt8(20)
    if (reserved) throw new Error("不支持带保留字节的 SQLite 数据库")
    if (head.readUInt32BE(56) !== 1) throw new Error("仅支持 UTF-8 编码的 SQLite 数据库")
    const usable = pageSize - reserved
    if (head.readUInt8(18) !== 1 || head.readUInt8(19) !== 1) throw new Error("不支持 WAL 模式的 SQLite 数据库")

    async function readPage(number) {
      const buffer = Buffer.alloc(pageSize)
      const { bytesRead } = await handle.read(buffer, 0, pageSize, (number - 1) * pageSize)
      if (bytesRead !== pageSize) throw new Error("SQLite 文件被截断")
      return buffer
    }

    async function cellPayload(page, offset, size) {
      const local = localPayloadSize(size, usable)
      if (local === size) return page.subarray(offset, offset + size)
      const chunks = [page.subarray(offset, offset + local)]
      let remaining = size - local
      let next = page.readUInt32BE(offset + local)
      while (remaining > 0) {
        if (!next) throw new Error("SQLite 溢出页链断裂")
        const overflow = await readPage(next)
        const take = Math.min(remaining, usable - 4)
        chunks.push(overflow.subarray(4, 4 + take))
        remaining -= take
        next = overflow.readUInt32BE(0)
      }
      return Buffer.concat(chunks)
    }

    async function* rows(rootPage) {
      const stack = [rootPage]
      while (stack.length) {
        const number = stack.pop()
        const page = await readPage(number)
        const base = number === 1 ? 100 : 0
        const type = page.readUInt8(base)
        const cells = page.readUInt16BE(base + 3)
        if (type === 5) { // interior table page
          stack.push(page.readUInt32BE(base + 8))
          for (let i = 0; i < cells; i++) {
            // Cell pointers are offsets from the start of the page.
            const pointer = page.readUInt16BE(base + 12 + i * 2)
            stack.push(page.readUInt32BE(pointer))
          }
        } else if (type === 13) { // leaf table page
          for (let i = 0; i < cells; i++) {
            const pointer = page.readUInt16BE(base + 8 + i * 2)
            const size = readVarint(page, pointer)
            const rowid = readVarint(page, size.position)
            const payload = await cellPayload(page, rowid.position, size.value)
            yield { rowid: rowid.value, record: decodeRecord(payload) }
          }
        } else throw new Error("遇到非表 B-tree 页面（不支持索引或 WAL 数据库）")
      }
    }

    async function tableRoot(table) {
      for await (const { record } of rows(1)) {
        // sqlite_master: type, name, tbl_name, rootpage, sql
        if (record[0] === "table" && record[1] === table) {
          if (!Number.isInteger(record[3]) || record[3] < 1) throw new Error("表没有有效的根页面")
          return record[3]
        }
      }
      throw new Error(`数据库中没有表 ${table}`)
    }

    return {
      // Full scan of one table, returning the second column of the row whose
      // first column equals `key`. state.vscdb's ItemTable is small.
      async lookup(table, key) {
        const root = await tableRoot(table)
        for await (const { record } of rows(root)) {
          if (record[0] === key) return record[1] ?? null
        }
        return null
      },
      close: () => handle.close(),
    }
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
}

// A concurrent writer can leave the file mid-transaction; retry once.
export async function sqliteLookup(path, table, key, attempts = 2) {
  let lastError
  for (let i = 0; i < attempts; i++) {
    const db = await openSqlite(path)
    try {
      return await db.lookup(table, key)
    } catch (error) {
      lastError = error
    } finally {
      await db.close().catch(() => {})
    }
    if (i + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw lastError
}
