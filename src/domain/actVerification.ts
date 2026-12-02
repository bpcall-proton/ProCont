import type { AccountingInvoice } from './types'

export type ActCell = string | number | Date | null | undefined

export interface ActRow {
  date: string
  number: string
  total: number
  vat: number | null
  reference: string
}

export interface ActFile {
  name: string
  rows: ActRow[]
  text: string
}

export type ActIssueKind =
  | 'missing-in-program'
  | 'missing-in-act'
  | 'duplicate-in-program'
  | 'duplicate-in-act'
  | 'number'
  | 'date'
  | 'total'
  | 'vat'

export interface ActIssue {
  id: string
  kind: ActIssueKind
  invoiceId: string | null
  actRow: ActRow | null
  programValue: string
  actValue: string
  reference: string
}

export interface ActCorrection {
  invoiceId: string
  number?: string
  date?: string
  total?: number
  vat?: number
}

const headerPatterns = {
  date: /^(data|dat[aă]|date|дата)\b/i,
  document: /(document|factur|fattura|num[aă]r|numero|№|номер)/i,
  number: /\bn[ru]?\b\.?(?!\s*ord)/i,
  debit: /(debet|debit|дебет)/i,
  total: /(total|sum[aă]|suma|importo|amount|сумма)/i,
  net: /(imponibil|net|f[aă]r[aă]\s*tva|без\s*ндс)/i,
  credit: /(credit|кредит)/i,
  vat: /(tva|iva|vat|ндс|nds)/i,
}

const explicitNumberPattern = /\b(?:nr|no|n)\.?\s*([A-Za-z]{3})[\s\-/]*(\d{3,12})\b/i
const numberPattern = /\b([A-Za-z]{3})[\s\-/№#.]*(\d{3,12})\b/g
const notSeries = new Set(['NR', 'NO', 'NUM', 'DIN', 'DE', 'DEL'])

function cellText(value: ActCell) {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).trim()
}

export function parseActAmount(value: ActCell): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  let text = cellText(value).replace(/[\s\u00a0']/g, '')
  if (!text || text.includes('%')) return null
  text = text.replace(/[^\d,.-]/g, '')
  if (!/\d/.test(text)) return null
  const lastComma = text.lastIndexOf(',')
  const lastDot = text.lastIndexOf('.')
  if (lastComma > lastDot) {
    text = text.replace(/\./g, '').replace(',', '.')
  } else if (lastDot > lastComma && lastComma >= 0) {
    text = text.replace(/,/g, '')
  } else if (lastComma >= 0) {
    text = text.replace(',', '.')
  }
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

function isoDate(year: number, month: number, day: number) {
  if (year < 100) year += 2000
  if (month < 1 || month > 12 || day < 1 || day > 31) return ''
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function parseActDate(value: ActCell): string {
  if (value instanceof Date) {
    return isoDate(value.getFullYear(), value.getMonth() + 1, value.getDate())
  }
  if (typeof value === 'number' && value > 30000 && value < 80000) {
    const date = new Date(Date.UTC(1899, 11, 30) + value * 86400000)
    return date.toISOString().slice(0, 10)
  }
  const text = cellText(value)
  const iso = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/)
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  const local = text.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/)
  if (local) return isoDate(Number(local[3]), Number(local[2]), Number(local[1]))
  return ''
}

export function normalizeInvoiceNumber(value: string) {
  const compact = value.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const match = compact.match(/^([A-Z]*)0*(\d+)$/)
  return match ? `${match[1]}${match[2]}` : compact
}

function extractNumber(text: string) {
  const explicit = text.match(explicitNumberPattern)
  if (explicit && !notSeries.has(explicit[1].toUpperCase())) {
    return `${explicit[1].toUpperCase()}${explicit[2]}`
  }
  for (const match of text.matchAll(numberPattern)) {
    const series = match[1].toUpperCase()
    if (!notSeries.has(series)) return `${series}${match[2]}`
  }
  return ''
}

interface ColumnMap {
  date: number
  number: number
  total: number
  vat: number
}

interface DetectedColumns {
  headerIndex: number
  columns: ColumnMap
  alternative?: boolean
}

function detectColumnCandidates(rows: ActCell[][]) {
  const candidates: DetectedColumns[] = []
  for (let index = 0; index < Math.min(rows.length, 60); index += 1) {
    const next = rows[index + 1] ?? []
    const width = Math.max(rows[index].length, next.length)
    const cells = Array.from({ length: width }, (_, cellIndex) =>
      [cellText(rows[index][cellIndex]), cellText(next[cellIndex])]
        .filter((part) => part && !/\d/.test(part))
        .join(' '),
    )
    const find = (pattern: RegExp, exclude: number[] = []) =>
      cells.findIndex(
        (cell, cellIndex) =>
          !exclude.includes(cellIndex) && cell.length < 60 && pattern.test(cell),
      )
    const date = find(headerPatterns.date)
    const vat = cells.findIndex(
      (cell, cellIndex) =>
        cellIndex !== date &&
        cell.length < 60 &&
        headerPatterns.vat.test(cell) &&
        !/(inclus|incl\b|cu\s*tva|with\s*vat|с\s*ндс)/i.test(cell),
    )
    const findGross = (pattern: RegExp) =>
      cells.findIndex(
        (cell, cellIndex) =>
          ![date, vat].includes(cellIndex) &&
          cell.length < 60 &&
          pattern.test(cell) &&
          !headerPatterns.net.test(cell),
      )
    const gross = [
      findGross(headerPatterns.debit),
      findGross(/total/i),
      findGross(headerPatterns.total),
    ].find((cellIndex) => cellIndex >= 0)
    const total = gross ?? find(headerPatterns.credit, [date, vat])
    const document = find(headerPatterns.document, [date, total, vat])
    const number =
      document >= 0 ? document : find(headerPatterns.number, [date, total, vat])
    if ((total >= 0 && (date >= 0 || number >= 0)) || (total < 0 && number >= 0)) {
      candidates.push({
        headerIndex: index,
        columns: { date, number, total, vat },
      })
      const credit = find(headerPatterns.credit, [date, vat, total, number])
      if (credit >= 0 && credit !== total) {
        candidates.push({
          headerIndex: index,
          columns: { date, number, total: credit, vat },
          alternative: true,
        })
      }
    }
  }
  return candidates
}

function rowFromCells(
  cells: ActCell[],
  columns: ColumnMap | null,
  reference: string,
): ActRow | null {
  const texts = cells.map(cellText)
  const joined = texts.filter(Boolean).join(' ')
  if (!joined) return null
  if (columns) {
    const numberCell = columns.number >= 0 ? texts[columns.number] : ''
    const date =
      (columns.date >= 0 ? parseActDate(cells[columns.date]) : '') ||
      parseActDate(numberCell) ||
      parseActDate(joined)
    const total =
      columns.total >= 0
        ? parseActAmount(cells[columns.total])
        : (cells
            .map((cell, cellIndex) =>
              cellIndex > columns.number &&
              cellIndex !== columns.vat &&
              cellIndex !== columns.date &&
              !parseActDate(cell)
                ? parseActAmount(cell)
                : null,
            )
            .find((amount) => amount !== null && amount !== 0) ?? null)
    const number = extractNumber(numberCell) || extractNumber(joined)
    if (!date || !number || total === null || total === 0) return null
    return {
      date,
      number,
      total,
      vat: columns.vat >= 0 ? parseActAmount(cells[columns.vat]) : null,
      reference,
    }
  }
  const date = parseActDate(joined)
  const number = extractNumber(joined)
  const amounts = texts
    .filter((text) => !parseActDate(text) && !extractNumber(text))
    .map(parseActAmount)
    .filter((amount): amount is number => amount !== null && amount !== 0)
  if (!date || !number || amounts.length === 0) return null
  return { date, number, total: amounts[amounts.length - 1], vat: null, reference }
}

export function parseActTable(
  rows: ActCell[][],
  fileName: string,
  sheetName = '',
): ActRow[] {
  const parseFrom = (detected: DetectedColumns | null) => {
    const result: ActRow[] = []
    const start = detected ? detected.headerIndex + 1 : 0
    for (let index = start; index < rows.length; index += 1) {
      const location = `${fileName}${sheetName ? ` · ${sheetName}` : ''} · riga ${index + 1}`
      const row = rowFromCells(rows[index], detected?.columns ?? null, location)
      if (row) result.push(row)
    }
    return result
  }
  const candidates = detectColumnCandidates(rows)
  if (candidates.length === 0) return parseFrom(null)
  let best: ActRow[] = []
  let bestScore = -1
  const primary = candidates.filter((candidate) => !candidate.alternative)
  const hasPrimaryRows = primary.some(
    (candidate) => parseFrom(candidate).length > 0,
  )
  for (const candidate of hasPrimaryRows ? primary : candidates) {
    const parsed = parseFrom(candidate)
    const { columns } = candidate
    const detail =
      (columns.date >= 0 ? 1 : 0) +
      (columns.vat >= 0 ? 1 : 0) +
      (columns.number >= 0 ? 1 : 0)
    const score = parsed.length * 10 + detail
    if (score > bestScore) {
      best = parsed
      bestScore = score
    }
  }
  return best
}

export async function readActFile(file: File): Promise<ActFile> {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const { pdfRowsFromFile } = await import('./actPdf')
    const { rows, text } = await pdfRowsFromFile(file)
    return { name: file.name, rows: parseActTable(rows, file.name), text }
  }
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(await file.arrayBuffer(), { cellDates: true })
  const rows: ActRow[] = []
  let text = ''
  for (const sheetName of workbook.SheetNames) {
    const table = XLSX.utils.sheet_to_json<ActCell[]>(
      workbook.Sheets[sheetName],
      { header: 1, raw: true, defval: null },
    )
    text += table.map((row) => row.map(cellText).join(' ')).join('\n')
    rows.push(...parseActTable(table, file.name, sheetName))
  }
  return { name: file.name, rows, text }
}

const tolerance = 0.01
export const defaultVatRate = 20

export function vatFromTotal(total: number, rate = defaultVatRate) {
  return Math.round(((total * rate) / (100 + rate)) * 100) / 100
}

function sameAmount(left: number, right: number) {
  return Math.abs(Math.abs(left) - Math.abs(right)) <= tolerance
}

function money(value: number) {
  return value.toLocaleString('it-IT', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export function invoiceFiscalTotal(invoice: AccountingInvoice) {
  const fiscal = (invoice.taxableAmount ?? 0) + (invoice.vat ?? 0)
  return Math.abs(fiscal) > tolerance ? fiscal : invoice.total
}

function invoiceReference(invoice: AccountingInvoice) {
  return `${invoice.supplierName || 'Fornitore'} · ${invoice.number || 's/n'} del ${invoice.date}`
}

export function compareActs(
  invoices: AccountingInvoice[],
  actRows: ActRow[],
) {
  const issues: ActIssue[] = []
  const corrections = new Map<string, ActCorrection>()
  const unmatchedInvoices = new Set(invoices.map((invoice) => invoice.id))
  const byNumber = new Map<string, AccountingInvoice[]>()
  for (const invoice of invoices) {
    const key = normalizeInvoiceNumber(invoice.number)
    if (key) byNumber.set(key, [...(byNumber.get(key) ?? []), invoice])
  }
  for (const group of byNumber.values()) {
    if (group.length < 2) continue
    issues.push({
      id: `duplicate-program:${group[0].id}`,
      kind: 'duplicate-in-program',
      invoiceId: group[0].id,
      actRow: null,
      programValue: group
        .map((invoice) => `${invoice.number} del ${invoice.date} · ${money(invoiceFiscalTotal(invoice))}`)
        .join(' | '),
      actValue: '—',
      reference: `${group.length} fatture registrate con lo stesso numero`,
    })
  }
  const actByNumber = new Map<string, ActRow[]>()
  for (const row of actRows) {
    const key = normalizeInvoiceNumber(row.number)
    if (key) actByNumber.set(key, [...(actByNumber.get(key) ?? []), row])
  }
  for (const group of actByNumber.values()) {
    if (group.length < 2) continue
    issues.push({
      id: `duplicate-act:${group[0].reference}`,
      kind: 'duplicate-in-act',
      invoiceId: null,
      actRow: group[0],
      programValue: '—',
      actValue: group
        .map((row) => `${row.number} del ${row.date} · ${money(row.total)}`)
        .join(' | '),
      reference: group.map((row) => row.reference).join(' · '),
    })
  }
  const matches: { row: ActRow; invoice: AccountingInvoice }[] = []
  const unmatchedRows: ActRow[] = []
  for (const row of actRows) {
    const sameNumber = (
      byNumber.get(normalizeInvoiceNumber(row.number)) ?? []
    ).filter((item) => unmatchedInvoices.has(item.id))
    const invoice =
      sameNumber.find(
        (item) =>
          item.date === row.date &&
          sameAmount(invoiceFiscalTotal(item), row.total),
      ) ??
      sameNumber.find((item) => item.date === row.date) ??
      sameNumber.find((item) => sameAmount(invoiceFiscalTotal(item), row.total)) ??
      sameNumber[0]
    if (invoice) {
      unmatchedInvoices.delete(invoice.id)
      matches.push({ row, invoice })
    } else {
      unmatchedRows.push(row)
    }
  }
  for (const row of unmatchedRows) {
    const open = invoices.filter((invoice) => unmatchedInvoices.has(invoice.id))
    const sameTotal = open.filter((invoice) =>
      sameAmount(invoiceFiscalTotal(invoice), row.total),
    )
    const sameTotalAndDate = sameTotal.filter(
      (invoice) => invoice.date === row.date,
    )
    const candidate =
      sameTotalAndDate.length === 1 ? sameTotalAndDate[0] : undefined
    if (candidate) {
      unmatchedInvoices.delete(candidate.id)
      matches.push({ row, invoice: candidate })
    } else {
      issues.push({
        id: `missing-program:${row.reference}`,
        kind: 'missing-in-program',
        invoiceId: null,
        actRow: row,
        programValue: '—',
        actValue: `${row.number || 's/n'} del ${row.date} · ${money(row.total)}`,
        reference: row.reference,
      })
    }
  }
  for (const { row, invoice } of matches) {
    const correction: ActCorrection = { invoiceId: invoice.id }
    const push = (
      kind: ActIssueKind,
      programValue: string,
      actValue: string,
    ) =>
      issues.push({
        id: `${kind}:${invoice.id}`,
        kind,
        invoiceId: invoice.id,
        actRow: row,
        programValue,
        actValue,
        reference: `${invoiceReference(invoice)} ↔ ${row.reference}`,
      })
    if (
      row.number &&
      normalizeInvoiceNumber(row.number) !==
        normalizeInvoiceNumber(invoice.number)
    ) {
      push('number', invoice.number || 's/n', row.number)
      correction.number = row.number
    }
    if (row.date && row.date !== invoice.date) {
      push('date', invoice.date, row.date)
      correction.date = row.date
    }
    const total = Math.abs(row.total)
    if (!sameAmount(invoiceFiscalTotal(invoice), total)) {
      const vat = row.vat !== null ? Math.abs(row.vat) : vatFromTotal(total)
      const taxable = Math.round((total - vat) * 100) / 100
      push(
        'total',
        `${money(invoiceFiscalTotal(invoice))} (imponibile ${money(invoice.taxableAmount ?? 0)} + TVA ${money(invoice.vat ?? 0)})`,
        `${money(total)} (imponibile ${money(taxable)} + TVA ${money(vat)}${row.vat === null ? ' al 20%' : ''})`,
      )
      correction.total = total
      correction.vat = vat
    }
    if (Object.keys(correction).length > 1) {
      corrections.set(invoice.id, correction)
    }
  }
  for (const invoice of invoices) {
    if (!unmatchedInvoices.has(invoice.id)) continue
    issues.push({
      id: `missing-act:${invoice.id}`,
      kind: 'missing-in-act',
      invoiceId: invoice.id,
      actRow: null,
      programValue: `${invoice.number || 's/n'} del ${invoice.date} · ${money(invoiceFiscalTotal(invoice))}`,
      actValue: '—',
      reference: invoiceReference(invoice),
    })
  }
  return { issues, corrections: [...corrections.values()], matched: matches.length }
}

export function applyActCorrection(
  invoice: AccountingInvoice,
  correction: ActCorrection,
): AccountingInvoice {
  const vat = correction.vat ?? invoice.vat ?? 0
  const total = correction.total ?? invoiceFiscalTotal(invoice)
  const amountsChanged =
    correction.total !== undefined || correction.vat !== undefined
  const taxableAmount = Math.round((total - vat) * 100) / 100
  const updated: AccountingInvoice = {
    ...invoice,
    number: correction.number ?? invoice.number,
    date: correction.date ?? invoice.date,
  }
  if (!amountsChanged || invoice.unregisteredPurchase) return updated
  const newTotal = Math.round(total * 100) / 100
  const paidAmount = invoice.settled
    ? newTotal
    : Math.min(invoice.paidAmount, newTotal)
  return {
    ...updated,
    vat,
    taxableAmount,
    total: newTotal,
    paidAmount,
    settled: invoice.settled || paidAmount >= newTotal - 0.001,
  }
}
