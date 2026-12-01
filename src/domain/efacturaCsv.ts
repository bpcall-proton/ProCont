import type { AccountingInvoice, AccountingSupplier } from './types'

export const efacturaCsvHeaders = [
  'Furnizor',
  'Tip cumpărător',
  'Seria',
  'Număr',
  'Data eliberării',
  'Total TVA',
  'Total',
  'Сreat la data de',
  'Filiala',
  'Motivul creării',
  'Documente anexate',
  'Ciclu de viață',
  'Data livrării',
] as const

export const missingIdno = '0000000000000'

const efacturaNumberLength = 9

export interface EfacturaSupplierGroup {
  key: string
  name: string
  idno: string
  invoiceCount: number
  total: number
}

export function efacturaAmounts(invoice: AccountingInvoice) {
  const vat = invoice.vat ?? 0
  const fiscalTotal = (invoice.taxableAmount ?? 0) + vat
  if (Math.abs(fiscalTotal) > 0.001) return { vat, total: fiscalTotal }
  return { vat: 0, total: invoice.total ?? 0 }
}

export function isEfacturaExportable(invoice: AccountingInvoice) {
  return (
    !invoice.unregisteredPurchase &&
    Math.abs(efacturaAmounts(invoice).total) > 0.001
  )
}

export function efacturaSupplierKey(invoice: AccountingInvoice) {
  return invoice.supplierId
    ? `id:${invoice.supplierId}`
    : `name:${invoice.supplierName.trim().toLocaleLowerCase()}`
}

function findSupplier(
  invoice: AccountingInvoice,
  suppliers: AccountingSupplier[],
) {
  const byId = invoice.supplierId
    ? suppliers.find((supplier) => supplier.id === invoice.supplierId)
    : undefined
  if (byId) return byId
  const name = invoice.supplierName.trim().toLocaleLowerCase()
  if (!name) return undefined
  return suppliers.find(
    (supplier) => supplier.name.trim().toLocaleLowerCase() === name,
  )
}

export function supplierIdno(supplier: AccountingSupplier | undefined) {
  const idno = (supplier?.taxId ?? '').replace(/\s+/g, '')
  return idno || missingIdno
}

export function efacturaSupplierGroups(
  invoices: AccountingInvoice[],
  suppliers: AccountingSupplier[],
) {
  const groups = new Map<string, EfacturaSupplierGroup>()
  for (const invoice of invoices) {
    if (!isEfacturaExportable(invoice)) continue
    const key = efacturaSupplierKey(invoice)
    const supplier = findSupplier(invoice, suppliers)
    const group = groups.get(key) ?? {
      key,
      name: supplier?.name ?? invoice.supplierName,
      idno: supplierIdno(supplier),
      invoiceCount: 0,
      total: 0,
    }
    group.invoiceCount += 1
    group.total += efacturaAmounts(invoice).total
    groups.set(key, group)
  }
  return [...groups.values()].sort((left, right) =>
    left.name.localeCompare(right.name),
  )
}

export function splitInvoiceNumber(value: string) {
  const trimmed = value.trim()
  const match = trimmed.match(/^(\p{L}{3})[\s./\\-]*(.*)$/u)
  const series = match ? match[1].toLocaleUpperCase() : ''
  const rest = (match ? match[2] : trimmed).replace(/\s+/g, '')
  const number =
    /^\d+$/.test(rest) && rest.length < efacturaNumberLength
      ? rest.padStart(efacturaNumberLength, '0')
      : rest
  return { series, number }
}

function efacturaDate(value: string) {
  return value ? `${value.slice(0, 10)} 00:00:00` : ''
}

function efacturaAmount(value: number) {
  return value.toFixed(4)
}

function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

export function buildEfacturaCsv(
  invoices: AccountingInvoice[],
  suppliers: AccountingSupplier[],
  selectedSupplierKeys: ReadonlySet<string>,
) {
  const rows = invoices
    .filter(
      (invoice) =>
        isEfacturaExportable(invoice) &&
        selectedSupplierKeys.has(efacturaSupplierKey(invoice)),
    )
    .map((invoice) => {
      const supplier = findSupplier(invoice, suppliers)
      const name = (supplier?.name ?? invoice.supplierName).trim()
      const { series, number } = splitInvoiceNumber(invoice.number)
      const date = efacturaDate(invoice.date)
      const amounts = efacturaAmounts(invoice)
      return [
        `${supplierIdno(supplier)} - ${name}`,
        '',
        series,
        number,
        date,
        efacturaAmount(amounts.vat),
        efacturaAmount(amounts.total),
        date,
        '',
        '',
        '',
        '',
        '',
      ]
    })
  const lines = [[...efacturaCsvHeaders], ...rows].map((row) =>
    row.map(csvCell).join(','),
  )
  return `\uFEFF${lines.join('\n')}\n`
}

export function csvDataUrl(content: string, filename: string) {
  const bytes = new TextEncoder().encode(content)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:text/csv;name=${encodeURIComponent(filename)};base64,${btoa(binary)}`
}
