import type {
  AccountingInvoice,
  AccountingExpense,
  AccountingProduct,
  AccountingState,
  AccountingTaking,
  Currency,
} from './types'

export const paymentMethods = [
  'Bonifico',
  'Contanti',
  'Carta',
  'Assegno',
  'Altro',
] as const

export const expenseCategories = [
  'Utenze',
  'Acquisti',
  'Servizi',
  'Affitti',
  'Tasse',
  'Stipendi',
  'Altro',
]

export const defaultPaymentTermsDays = 10
let activeCurrency: Currency = 'EUR'

export function setMoneyCurrency(currency: Currency) {
  activeCurrency = currency
}

export function today() {
  return new Date().toISOString().slice(0, 10)
}

export function addDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function money(value: number) {
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: activeCurrency,
  }).format(value)
}

export function sellerColorClass(sellerName: string) {
  const normalizedName = sellerName.trim().toLocaleLowerCase()
  if (!normalizedName) return ''

  let hash = 0
  for (const character of normalizedName) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  }
  return `seller-color-${hash % 8}`
}

function normalizedContactName(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
}

function contactNameMatchScore(referenceName: string, candidateName: string) {
  const reference = normalizedContactName(referenceName)
  const candidate = normalizedContactName(candidateName)
  if (!reference || !candidate) return 0
  if (reference === candidate) return 10_000 + candidate.length
  if (
    ` ${reference} `.includes(` ${candidate} `) ||
    ` ${candidate} `.includes(` ${reference} `)
  ) {
    return Math.min(reference.length, candidate.length)
  }
  return 0
}

export function bestContactNameMatch<T extends { name: string }>(
  referenceName: string,
  contacts: T[],
) {
  return contacts.reduce<{ contact: T; score: number } | null>(
    (best, contact) => {
      const score = contactNameMatchScore(referenceName, contact.name)
      return score > (best?.score ?? 0) ? { contact, score } : best
    },
    null,
  )?.contact
}

export function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function markupPercentage(costInclVat: number, saleInclVat: number) {
  if (costInclVat <= 0) return 0
  return roundMoney(((saleInclVat - costInclVat) / costInclVat) * 100)
}

export function productSalePrice(
  product: AccountingProduct,
  purchaseCostInclVat = product.purchaseCostInclVat,
) {
  if (product.pricingMode === 'sale-price') return product.salePriceInclVat
  if (product.pricingMode === 'markup') {
    return roundMoney(purchaseCostInclVat * (1 + product.markupPercent / 100))
  }
  return 0
}

export function splitVat(total: number, rate: number) {
  const taxableAmount = rate > 0 ? total / (1 + rate / 100) : total
  return {
    taxableAmount: roundMoney(taxableAmount),
    vat: roundMoney(total - taxableAmount),
  }
}

export function officialTaking(taking: AccountingTaking) {
  return taking.cash + taking.pos
}

export function realTaking(taking: AccountingTaking) {
  return Math.max(0, taking.realTotal)
}

export interface ProductionSalaryCost {
  date: string
  sellerId: string
  productId: string | null
  payMode: 'hourly' | 'per-piece'
  quantity: number
  rate: number
  amount: number
}

function productionWorkHours(startTime: string, endTime: string) {
  const [startHours, startMinutes] = startTime.split(':').map(Number)
  const [endHours, endMinutes] = endTime.split(':').map(Number)
  if (
    !Number.isFinite(startHours) ||
    !Number.isFinite(startMinutes) ||
    !Number.isFinite(endHours) ||
    !Number.isFinite(endMinutes)
  ) {
    return 0
  }
  const start = startHours * 60 + startMinutes
  let end = endHours * 60 + endMinutes
  if (end < start) end += 24 * 60
  return (end - start) / 60
}

export function productionSalaryCostsForPeriod(
  state: Pick<
    AccountingState,
    | 'productionWorkEntries'
    | 'productionWorkerRates'
    | 'productionSettings'
    | 'productionEntries'
  >,
  rangeStart = '',
  rangeEnd = '9999-12-31',
) {
  const inRange = (date: string) =>
    (!rangeStart || date >= rangeStart) && date <= rangeEnd
  const ratesBySeller = new Map(
    state.productionWorkerRates.map((rate) => [rate.sellerId, rate]),
  )
  const hourlyCosts: ProductionSalaryCost[] = state.productionWorkEntries
    .filter((entry) => {
      if (entry.payMode !== 'hourly' || !inRange(entry.date)) return false
      const rate = ratesBySeller.get(entry.sellerId)
      return !(
        rate?.mode === 'per-piece' &&
        rate.effectiveMonth &&
        entry.date.slice(0, 7) >= rate.effectiveMonth
      )
    })
    .map((entry) => {
      const quantity = productionWorkHours(entry.startTime, entry.endTime)
      return {
        date: entry.date,
        sellerId: entry.sellerId,
        productId: entry.productId,
        payMode: entry.payMode,
        quantity,
        rate: entry.rate,
        amount: roundMoney(quantity * entry.rate),
      }
    })
    .filter((cost) => cost.amount !== 0)
  const settingsByProduct = new Map(
    state.productionSettings.map((settings) => [settings.id, settings]),
  )
  const pieceCosts: ProductionSalaryCost[] = state.productionEntries
    .filter((entry) => inRange(entry.date))
    .flatMap((entry) => {
      const settings = settingsByProduct.get(entry.productId)
      if (!settings) return []
      const trackedByWorker =
        settings.workerPieceTrackingEnabled &&
        Boolean(settings.workerPieceTrackingStartMonth) &&
        entry.date.slice(0, 7) >= settings.workerPieceTrackingStartMonth
      const workerIds = trackedByWorker
        ? entry.workerId && settings.workerIds.includes(entry.workerId)
          ? [entry.workerId]
          : []
        : settings.workerIds
      return workerIds.flatMap((sellerId) => {
        const rate = ratesBySeller.get(sellerId)
        if (
          !rate ||
          rate.mode !== 'per-piece' ||
          (rate.effectiveMonth &&
            entry.date.slice(0, 7) < rate.effectiveMonth)
        ) {
          return []
        }
        return [
          {
            date: entry.date,
            sellerId,
            productId: entry.productId,
            payMode: rate.mode,
            quantity: entry.quantity,
            rate: rate.rate,
            amount: roundMoney(entry.quantity * rate.rate),
          },
        ]
      })
    })
    .filter((cost) => cost.amount !== 0)
  return [...hourlyCosts, ...pieceCosts]
}

export function invoiceRemaining(invoice: AccountingInvoice) {
  return roundMoney(
    Math.max(0, invoice.total - (invoice.settled ? invoice.total : invoice.paidAmount)),
  )
}

export type InvoiceDueState = 'paid' | 'overdue' | 'due-soon' | 'open'

export function invoiceDueState(
  invoice: AccountingInvoice,
  referenceDate = today(),
): InvoiceDueState {
  if (invoice.settled) return 'paid'
  if (!invoice.dueDate) return 'open'
  if (invoice.dueDate < referenceDate) return 'overdue'
  if (invoice.dueDate <= addDays(referenceDate, 2)) return 'due-soon'
  return 'open'
}

export function allocatedExpense(
  expense: AccountingExpense,
  rangeStart: string,
  rangeEnd: string,
) {
  if (
    expense.recurrence !== 'monthly' ||
    isActualPaymentExpense(expense)
  ) {
    return expense.date >= rangeStart && expense.date <= rangeEnd
      ? expense.amount
      : 0
  }
  const start =
    rangeStart && rangeStart > expense.date ? rangeStart : expense.date
  const boundedEnd = rangeEnd === '9999-12-31' ? today() : rangeEnd
  const end =
    expense.recurrenceEndDate &&
    expense.recurrenceEndDate < boundedEnd
      ? expense.recurrenceEndDate
      : boundedEnd
  if (start > end) return 0

  const cursor = new Date(`${start}T00:00:00Z`)
  const last = new Date(`${end}T00:00:00Z`)
  let allocated = 0
  while (cursor <= last) {
    const daysInMonth = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0),
    ).getUTCDate()
    allocated += expense.amount / daysInMonth
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return allocated
}

export function maturedDatesForPeriod(
  rangeStart: string,
  rangeEnd: string,
) {
  const boundedEnd = rangeEnd > today() ? today() : rangeEnd
  const start = /^\d{4}-\d{2}-\d{2}$/.test(rangeStart)
    ? rangeStart
    : boundedEnd
  if (start > boundedEnd) return new Set<string>()
  const dates = new Set<string>()
  const cursor = new Date(`${start}T00:00:00Z`)
  const last = new Date(`${boundedEnd}T00:00:00Z`)
  while (cursor <= last) {
    dates.add(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates
}

export function monthlyCostsForMaturedDates<
  T extends { id: string; date: string; total: number },
>(
  items: T[],
  maturedDates: Set<string>,
  costKey: (item: T) => string,
) {
  const costs = new Map<string, { item: T; amount: number }>()
  const orderedItems = [...items].sort(
    (left, right) =>
      left.date.localeCompare(right.date) || left.id.localeCompare(right.id),
  )
  const sortedMaturedDates = [...maturedDates].sort()
  sortedMaturedDates.forEach((date) => {
    const activeItems = new Map<string, T>()
    orderedItems.forEach((item) => {
      if (item.date.slice(0, 7) <= date.slice(0, 7)) {
        activeItems.set(costKey(item), item)
      }
    })
    activeItems.forEach((item) => {
      const cursor = new Date(`${date}T00:00:00Z`)
      const daysInMonth = new Date(
        Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0),
      ).getUTCDate()
      const current = costs.get(item.id)
      costs.set(item.id, {
        item,
        amount: (current?.amount ?? 0) + item.total / daysInMonth,
      })
    })
  })
  return [...costs.values()].map(({ item, amount }) => ({
    item,
    amount: roundMoney(amount),
  }))
}

export function expenseForMaturedDates(
  expense: AccountingExpense,
  rangeStart: string,
  rangeEnd: string,
  maturedDates: Set<string>,
) {
  if (
    expense.recurrence !== 'monthly' ||
    isActualPaymentExpense(expense)
  ) {
    return expense.date >= rangeStart && expense.date <= rangeEnd
      ? expense.amount
      : 0
  }
  return roundMoney(
    [...maturedDates].reduce((sum, date) => {
      if (
        date < rangeStart ||
        date > rangeEnd ||
        date.slice(0, 7) < expense.date.slice(0, 7) ||
        (expense.recurrenceEndDate && date > expense.recurrenceEndDate)
      ) {
        return sum
      }
      const cursor = new Date(`${date}T00:00:00Z`)
      const daysInMonth = new Date(
        Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0),
      ).getUTCDate()
      return sum + expense.amount / daysInMonth
    }, 0),
  )
}

export function isActualPaymentExpense(expense: AccountingExpense) {
  if (expense.type === 'stipendio' || expense.type === 'affitto') {
    return true
  }
  const normalizedDescription = expense.description
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return normalizedDescription
    .split(' ')
    .some((word) => word === 'affitto' || word === 'affitti')
}

export function activeAccounting(state: AccountingState) {
  const company =
    state.companies.find((item) => item.id === state.activeCompanyId) ??
    state.companies[0] ??
    null
  const id = company?.id ?? null
  return {
    company,
    invoices: state.invoices.filter((item) => item.companyId === id),
    takings: state.takings.filter((item) => item.companyId === id),
    sellers: state.sellers.filter((item) => item.companyId === id),
    suppliers: state.suppliers.filter((item) => item.companyId === id),
    products: state.products.filter((item) => item.companyId === id),
    rentals: state.rentals.filter((item) => item.companyId === id),
    accountantInvoices: state.accountantInvoices.filter(
      (item) => item.companyId === id,
    ),
    expenses: state.expenses.filter((item) => item.companyId === id),
    expenseControlInvoices: state.expenseControlInvoices.filter(
      (item) => item.companyId === id,
    ),
    productionSettings: state.productionSettings.filter(
      (item) => item.companyId === id,
    ),
    productionEntries: state.productionEntries.filter(
      (item) => item.companyId === id,
    ),
    productionViewSettings:
      state.productionViewSettings.find((item) => item.companyId === id) ??
      null,
    productionWorkerRates: state.productionWorkerRates.filter(
      (item) => item.companyId === id,
    ),
    productionWorkEntries: state.productionWorkEntries.filter(
      (item) => item.companyId === id,
    ),
    verificationSettings:
      state.verificationSettings.find((item) => item.companyId === id) ?? null,
    verificationStockLoads: state.verificationStockLoads.filter(
      (item) => item.companyId === id,
    ),
    verificationProductionEntries: state.verificationProductionEntries.filter(
      (item) => item.companyId === id,
    ),
    verificationTransfers: state.verificationTransfers.filter(
      (item) => item.companyId === id,
    ),
    productionVerificationSections:
      state.productionVerificationSections.filter(
        (item) => item.companyId === id,
      ),
    productionVerificationEntries: state.productionVerificationEntries.filter(
      (item) => item.companyId === id,
    ),
    reminders: state.reminders.filter((item) => item.companyId === id),
  }
}
