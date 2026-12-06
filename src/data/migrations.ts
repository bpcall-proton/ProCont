import { createEmptyAccountingState, createInitialState } from '../domain/defaults'
import type {
  AccountantInvoice,
  AccountingCompany,
  AccountingExpense,
  AccountingInvoice,
  AccountingProduct,
  AccountingSeller,
  AccountingState,
  AccountingSupplier,
  AccountingTaking,
  AppState,
  ExpenseControlInvoice,
  InvoiceLine,
  InvoicePayment,
  PaymentMethod,
  ProductionEntry,
  ProductionPayMode,
  ProductionSettings,
  ProductionVerificationUnit,
  ProductionViewSettings,
  ProductionWorkerRate,
  ProductionWorkEntry,
  Rental,
} from '../domain/types'

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function amount(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function positiveInteger(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.round(value))
    : fallback
}

function flag(value: unknown) {
  return value === true
}

function nullableText(value: unknown) {
  return typeof value === 'string' ? value : null
}

function paymentMethod(value: unknown): PaymentMethod | null {
  return value === 'Bonifico' ||
    value === 'Contanti' ||
    value === 'Carta' ||
    value === 'Assegno' ||
    value === 'Altro'
    ? value
    : null
}

function records(value: unknown) {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function expenseControlKind(value: unknown) {
  return value === 'accountant' ? 'accountant' : 'rent'
}

function mapExpenseControlInvoice(
  value: JsonRecord,
  fallbackCompanyId: string,
): ExpenseControlInvoice {
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.companyId, fallbackCompanyId),
    kind: expenseControlKind(value.kind),
    number: text(value.number),
    supplierName: text(value.supplierName),
    description: text(value.description),
    amount: Math.max(0, amount(value.amount)),
    date: text(value.date),
    dueDate: text(value.dueDate),
    notes: text(value.notes),
  }
}

function textList(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function pricingMode(value: unknown) {
  return value === 'markup' || value === 'manual' ? value : 'sale-price'
}

function markupPercent(cost: number, sale: number) {
  if (cost <= 0) return 0
  return Math.round((((sale - cost) / cost) * 100 + Number.EPSILON) * 100) / 100
}

function contactKey(value: string) {
  const digits = value.replace(/\D/g, '')
  return digits.startsWith('00') ? digits.slice(2) : digits
}

function isGeneratedStoreSeller(seller: AccountingSeller) {
  return (
    seller.notes.startsWith('Responsabile del punto vendita ') ||
    seller.notes === 'Venditrice collegata a un punto vendita'
  )
}

const legacyProductionWorkerNames = new Map([
  [
    'accounting-seller-02a2ddcb-8884-4885-b17e-17eb2259834c',
    'DANIELA',
  ],
  [
    'accounting-seller-98ef4d91-c5fe-4a5b-87eb-bc7f0597c4ce',
    'ANA',
  ],
])

function normalizedName(value: string) {
  return value.trim().toLocaleLowerCase()
}

function productionWorkerSellerId(
  sellerId: string,
  companyId: string,
  sellers: AccountingSeller[],
) {
  if (sellers.some((seller) => seller.id === sellerId)) return sellerId
  const legacyName = legacyProductionWorkerNames.get(sellerId)
  if (!legacyName) return sellerId
  const matches = sellers.filter(
    (seller) =>
      seller.companyId === companyId &&
      normalizedName(seller.name) === normalizedName(legacyName),
  )
  return matches.length === 1 ? matches[0].id : sellerId
}

function mapPayment(value: JsonRecord): InvoicePayment {
  return {
    id: text(value.id, crypto.randomUUID()),
    date: text(value.data),
    amount: amount(value.importo),
    method: paymentMethod(value.metodo) ?? 'Bonifico',
  }
}

function mapCompany(value: JsonRecord): AccountingCompany {
  return {
    id: text(value.id, crypto.randomUUID()),
    name: text(value.nome, 'Azienda importata'),
    taxId: text(value.partitaIva),
    city: text(value.citta),
    notes: text(value.note),
    seasonEndDate: nullableText(value.dataFineStagione),
  }
}

function mapInvoice(value: JsonRecord): AccountingInvoice {
  const total = amount(value.importo)
  const settled = flag(value.pagata)
  let paid = settled
    ? total
    : Math.min(total, Math.max(0, amount(value.pagatoParziale)))
  let payments = records(value.acconti).map(mapPayment)
  if (
    !settled &&
    typeof value.pagatoParziale !== 'number' &&
    payments.length > 0
  ) {
    paid = Math.min(
      total,
      payments.reduce((sum, payment) => sum + payment.amount, 0),
    )
  }
  if (payments.length === 0 && paid > 0) {
    payments = [
      {
        id: crypto.randomUUID(),
        date: nullableText(value.dataPagamento) ?? text(value.data),
        amount: paid,
        method: paymentMethod(value.metodoPagamento) ?? 'Bonifico',
      },
    ]
  }
  const lines = records(value.righe).map(mapInvoiceLine)
  const theoreticalRevenue = amount(value.venit)
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    number: text(value.numero),
    supplierId: nullableText(value.fornitoreId),
    supplierName: text(value.fornitoreNome),
    sellerId: nullableText(value.venditoreId),
    sellerName: text(value.venditoreNome),
    description: text(value.descrizione),
    category: text(value.categoria),
    taxableAmount: amount(value.imponibile),
    vat: amount(value.iva),
    theoreticalRevenue,
    unregisteredGoods: amount(value.merceSenzaFattura),
    unregisteredPurchase:
      flag(value.acquistoInNero) ||
      (total === 0 && amount(value.merceSenzaFattura) > 0),
    total,
    markupPercent:
      typeof value.ricaricoPercentuale === 'number'
        ? amount(value.ricaricoPercentuale)
        : markupPercent(total, theoreticalRevenue),
    lines,
    date: text(value.data),
    dueDate: text(value.scadenza),
    settled,
    paidAmount: paid,
    payments,
    paymentDate: nullableText(value.dataPagamento),
    paymentMethod: paymentMethod(value.metodoPagamento),
    verificationIncluded: false,
    verificationImages: [],
    verificationOcrText: '',
    verificationOcrConfidence: null,
  }
}

function mapInvoiceLine(value: JsonRecord): InvoiceLine {
  const quantity = Math.max(0, amount(value.quantita))
  const unitPurchaseCostInclVat = amount(value.costoUnitarioIvaInclusa)
  const unitSalePriceInclVat = amount(value.venditaUnitariaIvaInclusa)
  const purchaseTotalInclVat =
    typeof value.costoTotaleIvaInclusa === 'number'
      ? amount(value.costoTotaleIvaInclusa)
      : quantity * unitPurchaseCostInclVat
  const saleTotalInclVat =
    typeof value.venitTotaleIvaInclusa === 'number'
      ? amount(value.venitTotaleIvaInclusa)
      : quantity * unitSalePriceInclVat
  return {
    id: text(value.id, crypto.randomUUID()),
    productId: nullableText(value.prodottoId),
    productCode: text(value.codiceProdotto),
    description: text(value.descrizione),
    quantity,
    unit: text(value.unita, 'pz'),
    unitPurchaseCostInclVat,
    unitSalePriceInclVat,
    purchaseTotalInclVat,
    saleTotalInclVat,
    markupPercent:
      typeof value.ricaricoPercentuale === 'number'
        ? amount(value.ricaricoPercentuale)
        : markupPercent(purchaseTotalInclVat, saleTotalInclVat),
  }
}

function mapTaking(value: JsonRecord): AccountingTaking {
  const unregisteredGoods = amount(value.merceSenzaFattura)
  const realTotal = amount(value.reale)
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    date: text(value.data),
    sellerId: nullableText(value.venditoreId),
    sellerName: text(value.venditoreNome),
    cash: amount(value.cash),
    pos: amount(value.pos),
    withdrawal: amount(value.ritiro),
    unregisteredGoods,
    unregisteredGoodsExpression: text(
      value.merceSenzaFatturaEspressione,
      String(unregisteredGoods),
    ),
    vat: amount(value.iva),
    realTotal,
    realTotalExpression: text(value.realeEspressione, String(realTotal)),
  }
}

function mapSeller(value: JsonRecord): AccountingSeller {
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    name: text(value.nome),
    email: text(value.email),
    phone: text(value.telefono),
    city: text(value.citta),
    notes: text(value.note),
    pointOfSaleSeller: flag(value.venditricePuntoVendita),
    productionCostDistributor: flag(value.distributoreCostiProduzione),
    productionCostRecipient: flag(value.riceveCostiProduzione),
    autoSelect: flag(value.selezioneAutomatica),
    overviewPriority: positiveInteger(value.prioritaPanoramica, 0),
  }
}

function mapSupplier(value: JsonRecord): AccountingSupplier {
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    linkedSellerId: nullableText(value.venditoreCollegatoId),
    name: text(value.nome),
    taxId: text(value.partitaIva),
    email: text(value.email),
    phone: text(value.telefono),
    city: text(value.citta),
    notes: text(value.note),
    paymentTermsDays: positiveInteger(value.giorniPagamento, 10),
    sellerRevenueTransferEnabled: flag(value.calcolaVenitTrasferito),
    cashUnregisteredByDefault: flag(value.sempreCashSenzaFattura),
    paidOnDeliveryByDefault: flag(value.giaPagatoAllaConsegna),
  }
}

function mapProduct(value: JsonRecord): AccountingProduct {
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    supplierId: nullableText(value.fornitoreId),
    supplierName: text(value.fornitoreNome),
    code: text(value.codice),
    name: text(value.nome),
    unit: text(value.unita, 'pz'),
    purchaseCostInclVat: amount(value.costoIvaInclusa),
    pricingMode: pricingMode(value.regolaVenit),
    salePriceInclVat: amount(value.venditaIvaInclusa),
    markupPercent: amount(value.ricaricoPercentuale),
    notes: text(value.note),
  }
}

function splitVat(total: number, rate: number) {
  const taxableAmount = rate > 0 ? total / (1 + rate / 100) : total
  return {
    taxableAmount: Math.round(taxableAmount * 100) / 100,
    vat: Math.round((total - taxableAmount) * 100) / 100,
  }
}

function mapRental(value: JsonRecord): Rental {
  const total = amount(value.canone)
  const vatRate = amount(value.aliquotaIva)
  const split = splitVat(total, vatRate)
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    allocationSellerIds: textList(value.venditoriRipartizioneIds),
    attachmentImages: textList(value.allegati),
    property: text(value.immobile),
    notes: text(value.note),
    tenant: text(value.inquilino),
    total,
    vatRate,
    taxableAmount:
      typeof value.imponibile === 'number'
        ? amount(value.imponibile)
        : split.taxableAmount,
    vat: typeof value.iva === 'number' ? amount(value.iva) : split.vat,
    date: text(value.data),
    period: text(value.periodo),
    settled: flag(value.pagato),
    paidAmount: flag(value.pagato)
      ? total
      : Math.min(total, Math.max(0, amount(value.pagatoParziale))),
    paymentDate: nullableText(value.dataPagamento),
    paymentMethod: paymentMethod(value.metodoPagamento),
  }
}

function mapAccountantInvoice(value: JsonRecord): AccountantInvoice {
  const total = amount(value.importo)
  const vatRate = amount(value.aliquotaIva)
  const split = splitVat(total, vatRate)
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    allocationSellerIds: textList(value.venditoriRipartizioneIds),
    description: text(value.descrizione),
    number: text(value.numero),
    total,
    vatRate,
    taxableAmount:
      typeof value.imponibile === 'number'
        ? amount(value.imponibile)
        : split.taxableAmount,
    vat: typeof value.iva === 'number' ? amount(value.iva) : split.vat,
    date: text(value.data),
    dueDate: text(value.scadenza),
    settled: flag(value.pagata),
    paidAmount: flag(value.pagata)
      ? total
      : Math.min(total, Math.max(0, amount(value.pagatoParziale))),
    paymentDate: nullableText(value.dataPagamento),
    paymentMethod: paymentMethod(value.metodoPagamento),
  }
}

function mapExpense(value: JsonRecord): AccountingExpense {
  const type =
    value.tipo === 'affitto' ||
    value.tipo === 'stipendio' ||
    value.tipo === 'contabile' ||
    value.tipo === 'altra'
      ? value.tipo
      : 'tassa'
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.aziendaId),
    allocationSellerIds: textList(value.venditoriRipartizioneIds),
    attachmentImages: textList(value.allegati),
    type,
    description: text(value.descrizione),
    sellerId: nullableText(value.venditoreId),
    sellerName: text(value.venditoreNome),
    amount: amount(value.importo),
    date: text(value.data),
    recurrence: value.ricorrenza === 'monthly' ? 'monthly' : 'once',
    recurrenceEndDate: nullableText(value.dataFineRicorrenza),
    notes: text(value.note),
    settled: flag(value.pagata),
  }
}

function legacyProductionProductId(companyId: string) {
  return `production-product-${companyId}`
}

function mapProductionSettings(
  value: JsonRecord,
  fallbackCompanyId: string,
  expenses: AccountingExpense[],
): ProductionSettings {
  const companyId = text(value.companyId, fallbackCompanyId)
  const sellerIds = Array.isArray(value.sellerIds)
    ? value.sellerIds.filter(
        (sellerId): sellerId is string => typeof sellerId === 'string',
      )
    : []
  return {
    id: text(value.id, legacyProductionProductId(companyId)),
    companyId,
    productName: text(value.productName),
    salePrice: amount(value.salePrice),
    sellerIds,
    expenseIds: Array.isArray(value.expenseIds)
      ? value.expenseIds.filter(
          (expenseId): expenseId is string => typeof expenseId === 'string',
        )
      : expenses
          .filter(
            (expense) =>
              expense.companyId === companyId &&
              expense.type !== 'stipendio' &&
              expense.recurrence === 'monthly' &&
              expense.sellerId !== null &&
              sellerIds.includes(expense.sellerId),
          )
          .map((expense) => expense.id),
    workerIds: Array.isArray(value.workerIds)
      ? value.workerIds.filter(
          (workerId): workerId is string => typeof workerId === 'string',
        )
      : [],
    workerPieceTrackingEnabled: flag(value.workerPieceTrackingEnabled),
    workerPieceTrackingStartMonth: /^\d{4}-\d{2}$/.test(
      text(value.workerPieceTrackingStartMonth),
    )
      ? text(value.workerPieceTrackingStartMonth)
      : '',
  }
}

function mapProductionEntry(
  value: JsonRecord,
  fallbackCompanyId: string,
): ProductionEntry {
  const companyId = text(value.companyId, fallbackCompanyId)
  const legacyQuantity = Math.max(0, amount(value.quantity))
  const sandwichQuantity =
    value.sandwichQuantity === undefined
      ? legacyQuantity
      : Math.max(0, amount(value.sandwichQuantity))
  const pizzaQuantity = Math.max(0, amount(value.pizzaQuantity))
  const tramezzinoQuantity = Math.max(
    0,
    amount(value.tramezzinoQuantity),
  )
  const otherQuantity = Math.max(0, amount(value.otherQuantity))
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId,
    productId: text(
      value.productId,
      legacyProductionProductId(companyId),
    ),
    workerId: nullableText(value.workerId),
    period: value.period === 'week' ? 'week' : 'day',
    date: text(value.date),
    sandwichQuantity,
    pizzaQuantity,
    tramezzinoQuantity,
    otherQuantity,
    quantity:
      sandwichQuantity +
      pizzaQuantity +
      tramezzinoQuantity +
      otherQuantity,
  }
}

function mapProductionViewSettings(
  value: JsonRecord,
  fallbackCompanyId: string,
): ProductionViewSettings {
  return {
    companyId: text(value.companyId, fallbackCompanyId),
    reportPeriod:
      value.reportPeriod === 'day' ||
      value.reportPeriod === 'week' ||
      value.reportPeriod === 'year' ||
      value.reportPeriod === 'range'
        ? value.reportPeriod
        : 'month',
  }
}

function productionPayMode(value: unknown): ProductionPayMode {
  return value === 'per-piece' ? 'per-piece' : 'hourly'
}

function productionVerificationUnit(
  value: unknown,
): ProductionVerificationUnit {
  return value === 'kg' || value === 'g' ? value : 'pz'
}

function mapProductionWorkerRate(
  value: JsonRecord,
  fallbackCompanyId: string,
): ProductionWorkerRate {
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.companyId, fallbackCompanyId),
    sellerId: text(value.sellerId),
    mode: productionPayMode(value.mode),
    rate: Math.max(0, amount(value.rate)),
    effectiveMonth: /^\d{4}-\d{2}$/.test(text(value.effectiveMonth))
      ? text(value.effectiveMonth)
      : '',
  }
}

function mapProductionWorkEntry(
  value: JsonRecord,
  fallbackCompanyId: string,
): ProductionWorkEntry {
  return {
    id: text(value.id, crypto.randomUUID()),
    companyId: text(value.companyId, fallbackCompanyId),
    sellerId: text(value.sellerId),
    productId: nullableText(value.productId),
    date: text(value.date),
    startTime: text(value.startTime),
    endTime: text(value.endTime),
    quantity: Math.max(0, amount(value.quantity)),
    payMode: productionPayMode(value.payMode),
    rate: Math.max(0, amount(value.rate)),
  }
}

export function parseLegacyAccountingJson(json: string): AccountingState {
  const parsed: unknown = JSON.parse(json)
  if (!isRecord(parsed)) throw new Error('File JSON non valido')
  const candidate = isRecord(parsed.data) ? parsed.data : parsed
  if (!Array.isArray(candidate.aziende)) {
    throw new Error('Il file non contiene dati di Contabilità Pro')
  }
  const companies = records(candidate.aziende).map(mapCompany)
  return {
    companies,
    activeCompanyId:
      nullableText(candidate.aziendaAttivaId) ?? companies[0]?.id ?? null,
    invoices: records(candidate.fatture).map(mapInvoice),
    takings: records(candidate.incassi).map(mapTaking),
    sellers: records(candidate.venditori).map(mapSeller),
    suppliers: records(candidate.fornitori).map(mapSupplier),
    products: records(candidate.prodotti).map(mapProduct),
    rentals: records(candidate.affitti).map(mapRental),
    accountantInvoices: records(candidate.contabile).map(mapAccountantInvoice),
    expenses: records(candidate.stipendiTasse).map(mapExpense),
    expenseControlInvoices: [],
    productionSettings: [],
    productionEntries: [],
    productionViewSettings: [],
    productionWorkerRates: [],
    productionWorkEntries: [],
    verificationSettings: [],
    verificationStockLoads: [],
    verificationProductionEntries: [],
    verificationTransfers: [],
    productionVerificationSections: [],
    productionVerificationEntries: [],
    reminders: [],
  }
}

export function normalizeStoredState(
  value: unknown,
  companyId: string,
): AppState | null {
  if (!isRecord(value)) return null
  if (
    (value.schemaVersion === 2 ||
      value.schemaVersion === 3 ||
      value.schemaVersion === 4 ||
      value.schemaVersion === 5 ||
      value.schemaVersion === 6 ||
      value.schemaVersion === 7 ||
      value.schemaVersion === 8 ||
      value.schemaVersion === 9 ||
      value.schemaVersion === 10 ||
      value.schemaVersion === 11 ||
      value.schemaVersion === 12 ||
      value.schemaVersion === 13) &&
    isRecord(value.company)
  ) {
    const state = value as unknown as AppState
    const accounting = isRecord(value.accounting)
      ? state.accounting
      : createEmptyAccountingState(companyId)
    const fallbackCompanyId =
      accounting.activeCompanyId ?? accounting.companies[0]?.id ?? companyId
    const accountingSellers = [...accounting.sellers]
    const sellers = (state.sellers ?? []).map((seller) => {
      const linked =
        accountingSellers.find(
          (candidate) => candidate.id === seller.accountingSellerId,
        ) ??
        accountingSellers.find(
          (candidate) =>
            contactKey(candidate.phone) !== '' &&
            contactKey(candidate.phone) === contactKey(seller.phone),
        ) ??
        accountingSellers.find(
          (candidate) =>
            candidate.name.trim().toLocaleLowerCase() ===
            seller.name.trim().toLocaleLowerCase(),
        )
      const sellerCompanyId =
        seller.companyId || linked?.companyId || fallbackCompanyId
      const accountingSellerId =
        linked?.id ?? seller.accountingSellerId ?? seller.id
      if (!linked) {
        accountingSellers.push({
          id: accountingSellerId,
          companyId: sellerCompanyId,
          name: seller.name,
          email: '',
          phone: seller.phone,
          city: '',
          notes: 'Venditrice collegata a un punto vendita',
          pointOfSaleSeller: true,
          productionCostDistributor: false,
          productionCostRecipient: false,
          autoSelect: false,
          overviewPriority: 0,
        })
      }
      return {
        ...seller,
        companyId: sellerCompanyId,
        accountingSellerId,
        viberUserId: seller.viberUserId ?? '',
      }
    })
    const sellersById = new Map(sellers.map((seller) => [seller.id, seller]))
    const stores = (state.stores ?? []).map((store) => ({
      ...store,
      companyId:
        sellersById.get(store.sellerId)?.companyId ||
        store.companyId ||
        fallbackCompanyId,
    }))
    const activeRouteSellerIds = new Set(stores.map((store) => store.sellerId))
    const activeAccountingSellerIds = new Set(
      sellers
        .filter((seller) => activeRouteSellerIds.has(seller.id))
        .map((seller) => seller.accountingSellerId),
    )
    const invoices = (accounting.invoices ?? []).map((invoice) => {
      const lines = (invoice.lines ?? []).map((line) => ({
        ...line,
        unit: line.unit ?? 'pz',
      }))
      const vat = invoice.vat ?? 0
      const storedTaxableAmount = invoice.taxableAmount ?? 0
      const taxableAmount =
        storedTaxableAmount === 0 && vat === 0 && invoice.total > 0
          ? invoice.total
          : storedTaxableAmount
      return {
        ...invoice,
        companyId: invoice.companyId || fallbackCompanyId,
        taxableAmount,
        vat,
        lines,
        unregisteredGoods: invoice.unregisteredGoods ?? 0,
        unregisteredPurchase:
          invoice.unregisteredPurchase ??
          (invoice.total === 0 && (invoice.unregisteredGoods ?? 0) > 0),
        markupPercent:
          invoice.markupPercent ??
          markupPercent(invoice.total, invoice.theoreticalRevenue),
        verificationIncluded: invoice.verificationIncluded ?? false,
        verificationImages: Array.isArray(invoice.verificationImages)
          ? invoice.verificationImages
          : [],
        verificationOcrText: invoice.verificationOcrText ?? '',
        verificationOcrConfidence: Number.isFinite(
          invoice.verificationOcrConfidence,
        )
          ? invoice.verificationOcrConfidence
          : null,
      }
    })
    const expenses = (accounting.expenses ?? []).map((expense) => ({
      ...expense,
      companyId: expense.companyId || fallbackCompanyId,
      allocationSellerIds: expense.allocationSellerIds ?? [],
      attachmentImages: Array.isArray(expense.attachmentImages)
        ? expense.attachmentImages
        : [],
      recurrence: expense.recurrence ?? 'once',
      recurrenceEndDate: expense.recurrenceEndDate ?? null,
    }))
    const referencedAccountingSellerIds = new Set([
      ...invoices
        .map((invoice) => invoice.sellerId)
        .filter((sellerId): sellerId is string => Boolean(sellerId)),
      ...(accounting.takings ?? [])
        .map((taking) => taking.sellerId)
        .filter((sellerId): sellerId is string => Boolean(sellerId)),
      ...expenses
        .map((expense) => expense.sellerId)
        .filter((sellerId): sellerId is string => Boolean(sellerId)),
      ...records(accounting.productionSettings).flatMap((settings) =>
        [
          ...(Array.isArray(settings.sellerIds)
            ? settings.sellerIds.filter(
                (sellerId): sellerId is string =>
                  typeof sellerId === 'string',
              )
            : []),
          ...(Array.isArray(settings.workerIds)
            ? settings.workerIds.filter(
                (sellerId): sellerId is string =>
                  typeof sellerId === 'string',
              )
            : []),
        ],
      ),
      ...records(accounting.productionWorkerRates)
        .map((settings) => settings.sellerId)
        .filter(
          (sellerId): sellerId is string => typeof sellerId === 'string',
        ),
      ...records(accounting.productionWorkEntries)
        .map((entry) => entry.sellerId)
        .filter(
          (sellerId): sellerId is string => typeof sellerId === 'string',
        ),
    ])
    const retainedAccountingSellers = accountingSellers.filter(
      (seller) =>
        !isGeneratedStoreSeller(seller) ||
        activeAccountingSellerIds.has(seller.id) ||
        referencedAccountingSellerIds.has(seller.id),
    )
    const normalizedAccountingSellers = retainedAccountingSellers.map(
      (seller) => ({
        ...seller,
        companyId: seller.companyId || fallbackCompanyId,
        pointOfSaleSeller:
          seller.pointOfSaleSeller ??
          activeAccountingSellerIds.has(seller.id),
        productionCostDistributor:
          seller.productionCostDistributor ?? false,
        productionCostRecipient:
          seller.productionCostRecipient ?? false,
        autoSelect: seller.autoSelect ?? false,
        overviewPriority: positiveInteger(seller.overviewPriority, 0),
      }),
    )
    const productionSettings = records(accounting.productionSettings).map(
      (settings) => {
        const normalized = mapProductionSettings(
          settings,
          fallbackCompanyId,
          expenses,
        )
        return {
          ...normalized,
          workerIds: [
            ...new Set(
              normalized.workerIds.map((sellerId) =>
                productionWorkerSellerId(
                  sellerId,
                  normalized.companyId,
                  normalizedAccountingSellers,
                ),
              ),
            ),
          ],
        }
      },
    )
    const productionWorkerRates = records(
      accounting.productionWorkerRates,
    ).map((settings) => {
      const normalized = mapProductionWorkerRate(
        settings,
        fallbackCompanyId,
      )
      return {
        ...normalized,
        sellerId: productionWorkerSellerId(
          normalized.sellerId,
          normalized.companyId,
          normalizedAccountingSellers,
        ),
      }
    })
    const productionWorkEntries = records(
      accounting.productionWorkEntries,
    ).map((entry) => {
      const normalized = mapProductionWorkEntry(entry, fallbackCompanyId)
      return {
        ...normalized,
        sellerId: productionWorkerSellerId(
          normalized.sellerId,
          normalized.companyId,
          normalizedAccountingSellers,
        ),
      }
    })
    return {
      ...state,
      schemaVersion: 13,
      stores,
      sellers,
      reviewDocuments: (state.reviewDocuments ?? []).map((document) => ({
        ...document,
        companyId: document.companyId || fallbackCompanyId,
        source: document.source ?? 'manual-upload',
        senderName: document.senderName ?? '',
        status: document.status ?? 'unrecognized',
        images: Array.isArray(document.images) ? document.images : [],
        suggestion: {
          number: document.suggestion?.number ?? '',
          supplierId: document.suggestion?.supplierId ?? null,
          sellerId: document.suggestion?.sellerId ?? null,
          description: document.suggestion?.description ?? '',
          taxableAmount: document.suggestion?.taxableAmount ?? 0,
          vat: document.suggestion?.vat ?? 0,
          theoreticalRevenue:
            document.suggestion?.theoreticalRevenue ?? 0,
          date: document.suggestion?.date ?? '',
        },
      })),
      dataSettings: {
        ...state.dataSettings,
        language: state.dataSettings.language ?? 'it',
        background:
          state.dataSettings.background === 'gray' ||
          state.dataSettings.background === 'pink' ||
          state.dataSettings.background === 'blue'
            ? state.dataSettings.background
            : 'black',
        textColor:
          state.dataSettings.textColor === 'yellow' ||
          state.dataSettings.textColor === 'green' ||
          state.dataSettings.textColor === 'black'
            ? state.dataSettings.textColor
            : 'white',
        currency:
          state.dataSettings.currency === 'MDL' ||
          state.dataSettings.currency === 'USD'
            ? state.dataSettings.currency
            : 'EUR',
        driveFolder: state.dataSettings.driveFolder ?? '',
      },
      accounting: {
        ...accounting,
        activeCompanyId: accounting.companies.some(
          (company) => company.id === accounting.activeCompanyId,
        )
          ? accounting.activeCompanyId
          : accounting.companies[0]?.id ?? fallbackCompanyId,
        invoices,
        sellers: normalizedAccountingSellers,
        suppliers: (accounting.suppliers ?? []).map((supplier) => ({
          ...supplier,
          companyId: supplier.companyId || fallbackCompanyId,
          linkedSellerId: supplier.linkedSellerId ?? null,
          paymentTermsDays: positiveInteger(
            supplier.paymentTermsDays,
            10,
          ),
          sellerRevenueTransferEnabled:
            supplier.sellerRevenueTransferEnabled ?? false,
          cashUnregisteredByDefault:
            supplier.cashUnregisteredByDefault ?? false,
          paidOnDeliveryByDefault:
            supplier.paidOnDeliveryByDefault ?? false,
        })),
        products: (accounting.products ?? []).map((product) => ({
          ...product,
          companyId: product.companyId || fallbackCompanyId,
          supplierId: product.supplierId ?? null,
          supplierName: product.supplierName ?? '',
          code: product.code ?? '',
          unit: product.unit ?? 'pz',
          purchaseCostInclVat: product.purchaseCostInclVat ?? 0,
          pricingMode: product.pricingMode ?? 'manual',
          salePriceInclVat: product.salePriceInclVat ?? 0,
          markupPercent: product.markupPercent ?? 0,
          notes: product.notes ?? '',
        })),
        expenses,
        expenseControlInvoices: records(
          accounting.expenseControlInvoices,
        ).map((invoice) =>
          mapExpenseControlInvoice(invoice, fallbackCompanyId),
        ),
        productionSettings,
        productionEntries: records(accounting.productionEntries).map(
          (entry) => {
            const normalized = mapProductionEntry(
              entry,
              fallbackCompanyId,
            )
            return {
              ...normalized,
              workerId: normalized.workerId
                ? productionWorkerSellerId(
                    normalized.workerId,
                    normalized.companyId,
                    normalizedAccountingSellers,
                  )
                : null,
            }
          },
        ),
        productionViewSettings: records(
          accounting.productionViewSettings,
        ).map((settings) =>
          mapProductionViewSettings(settings, fallbackCompanyId),
        ),
        productionWorkerRates,
        productionWorkEntries,
        verificationSettings: records(accounting.verificationSettings).map(
          (settings) => ({
            companyId: text(settings.companyId, fallbackCompanyId),
            enabled: flag(settings.enabled),
            sellerIds: Array.isArray(settings.sellerIds)
              ? settings.sellerIds.filter(
                  (sellerId): sellerId is string =>
                    typeof sellerId === 'string',
                )
              : [],
          }),
        ),
        verificationStockLoads: records(
          accounting.verificationStockLoads,
        ).map((entry) => ({
          id: text(entry.id, crypto.randomUUID()),
          companyId: text(entry.companyId, fallbackCompanyId),
          sellerId: text(entry.sellerId),
          productId: text(entry.productId),
          date: text(entry.date),
          quantity: Math.max(0, amount(entry.quantity)),
          note: text(entry.note),
        })),
        verificationProductionEntries: records(
          accounting.verificationProductionEntries,
        ).map((entry) => ({
          id: text(entry.id, crypto.randomUUID()),
          companyId: text(entry.companyId, fallbackCompanyId),
          sellerId: text(entry.sellerId),
          productId: text(entry.productId),
          date: text(entry.date),
          quantity: Math.max(0, amount(entry.quantity)),
        })),
        verificationTransfers: records(
          accounting.verificationTransfers,
        ).map((transfer) => ({
          id: text(transfer.id, crypto.randomUUID()),
          companyId: text(transfer.companyId, fallbackCompanyId),
          fromSellerId: text(transfer.fromSellerId),
          toSellerId: text(transfer.toSellerId),
          productId: text(transfer.productId),
          date: text(transfer.date),
          quantity: Math.max(0, amount(transfer.quantity)),
          reassignRevenue: transfer.reassignRevenue !== false,
        })),
        productionVerificationSections: records(
          accounting.productionVerificationSections,
        ).map((section) => ({
          id: text(section.id, crypto.randomUUID()),
          companyId: text(section.companyId, fallbackCompanyId),
          name: text(section.name),
          productName: text(section.productName),
          ingredients: records(section.ingredients).map((ingredient) => ({
            id: text(ingredient.id, crypto.randomUUID()),
            name: text(ingredient.name),
            unit: productionVerificationUnit(ingredient.unit),
            amountPerPiece: Math.max(0, amount(ingredient.amountPerPiece)),
          })),
        })),
        productionVerificationEntries: records(
          accounting.productionVerificationEntries,
        ).map((entry) => ({
          id: text(entry.id, crypto.randomUUID()),
          companyId: text(entry.companyId, fallbackCompanyId),
          sectionId: text(entry.sectionId),
          date: text(entry.date),
          actualQuantity: Math.max(0, amount(entry.actualQuantity)),
          note: text(entry.note),
          ingredients: records(entry.ingredients).map((ingredient) => ({
            ingredientId: text(ingredient.ingredientId),
            purchasedQuantity: Math.max(
              0,
              amount(ingredient.purchasedQuantity),
            ),
            consumedQuantity: Math.max(
              0,
              amount(ingredient.consumedQuantity),
            ),
          })),
        })),
        reminders: records(accounting.reminders).map((reminder) => ({
          id: text(reminder.id, crypto.randomUUID()),
          companyId: text(reminder.companyId, fallbackCompanyId),
          title: text(reminder.title),
          note: text(reminder.note),
          dueDate: text(reminder.dueDate),
          flagged: reminder.flagged === true,
          completedAt: text(reminder.completedAt),
          createdAt: text(reminder.createdAt),
        })),
        takings: (accounting.takings ?? []).map((taking) => ({
          ...taking,
          companyId: taking.companyId || fallbackCompanyId,
          unregisteredGoods: taking.unregisteredGoods ?? 0,
        })),
        rentals: (accounting.rentals ?? []).map((rental) => ({
          ...rental,
          companyId: rental.companyId || fallbackCompanyId,
          allocationSellerIds: rental.allocationSellerIds ?? [],
          attachmentImages: Array.isArray(rental.attachmentImages)
            ? rental.attachmentImages
            : [],
          notes: rental.notes ?? '',
        })),
        accountantInvoices: (accounting.accountantInvoices ?? []).map(
          (invoice) => ({
            ...invoice,
            companyId: invoice.companyId || fallbackCompanyId,
            allocationSellerIds: invoice.allocationSellerIds ?? [],
          }),
        ),
      },
    }
  }
  if (value.schemaVersion === 1 && isRecord(value.company)) {
    const previous = value as unknown as Omit<
      AppState,
      'schemaVersion' | 'accounting'
    >
    return normalizeStoredState(
      {
        ...previous,
        schemaVersion: 2,
        dataSettings: {
          ...previous.dataSettings,
          language: 'it',
        },
        accounting: createEmptyAccountingState(companyId),
      },
      companyId,
    )
  }
  return null
}

export function importLegacyIntoState(
  current: AppState,
  json: string,
): AppState {
  const parsed: unknown = JSON.parse(json)
  const candidate =
    isRecord(parsed) && isRecord(parsed.data) ? parsed.data : parsed
  const unified = normalizeStoredState(candidate, current.company.id)
  if (unified) return unified
  const accounting = parseLegacyAccountingJson(json)
  const active =
    accounting.companies.find(
      (company) => company.id === accounting.activeCompanyId,
    ) ?? accounting.companies[0]
  const mergeById = <Item extends { id: string }>(
    existing: Item[],
    imported: Item[],
  ) => {
    const merged = new Map(existing.map((item) => [item.id, item]))
    imported.forEach((item) => merged.set(item.id, item))
    return [...merged.values()]
  }
  const mergedAccounting: AccountingState = {
    companies: mergeById(
      current.accounting.companies,
      accounting.companies,
    ),
    activeCompanyId:
      accounting.activeCompanyId ?? current.accounting.activeCompanyId,
    invoices: mergeById(current.accounting.invoices, accounting.invoices),
    takings: mergeById(current.accounting.takings, accounting.takings),
    sellers: mergeById(current.accounting.sellers, accounting.sellers),
    suppliers: mergeById(current.accounting.suppliers, accounting.suppliers),
    products: mergeById(current.accounting.products, accounting.products),
    rentals: mergeById(current.accounting.rentals, accounting.rentals),
    accountantInvoices: mergeById(
      current.accounting.accountantInvoices,
      accounting.accountantInvoices,
    ),
    expenses: mergeById(current.accounting.expenses, accounting.expenses),
    expenseControlInvoices: mergeById(
      current.accounting.expenseControlInvoices,
      accounting.expenseControlInvoices,
    ),
    productionSettings: mergeById(
      current.accounting.productionSettings,
      accounting.productionSettings,
    ),
    productionEntries: mergeById(
      current.accounting.productionEntries,
      accounting.productionEntries,
    ),
    productionViewSettings: [
      ...current.accounting.productionViewSettings.filter(
        (settings) =>
          !accounting.productionViewSettings.some(
            (imported) => imported.companyId === settings.companyId,
          ),
      ),
      ...accounting.productionViewSettings,
    ],
    productionWorkerRates: mergeById(
      current.accounting.productionWorkerRates,
      accounting.productionWorkerRates,
    ),
    productionWorkEntries: mergeById(
      current.accounting.productionWorkEntries,
      accounting.productionWorkEntries,
    ),
    verificationSettings: [
      ...current.accounting.verificationSettings.filter(
        (settings) =>
          !accounting.verificationSettings.some(
            (imported) => imported.companyId === settings.companyId,
          ),
      ),
      ...accounting.verificationSettings,
    ],
    verificationStockLoads: mergeById(
      current.accounting.verificationStockLoads,
      accounting.verificationStockLoads,
    ),
    verificationProductionEntries: mergeById(
      current.accounting.verificationProductionEntries,
      accounting.verificationProductionEntries,
    ),
    verificationTransfers: mergeById(
      current.accounting.verificationTransfers,
      accounting.verificationTransfers,
    ),
    productionVerificationSections: mergeById(
      current.accounting.productionVerificationSections,
      accounting.productionVerificationSections,
    ),
    productionVerificationEntries: mergeById(
      current.accounting.productionVerificationEntries,
      accounting.productionVerificationEntries,
    ),
    reminders: mergeById(
      current.accounting.reminders,
      accounting.reminders ?? [],
    ),
  }
  return {
    ...current,
    company: active
      ? {
          ...current.company,
          name: active.name,
          taxId: active.taxId,
        }
      : current.company,
    accounting: mergedAccounting,
  }
}

export function importLegacyIntoActiveCompany(
  current: AppState,
  json: string,
): AppState {
  const targetCompanyId = current.accounting.activeCompanyId
  if (!targetCompanyId) throw new Error('Seleziona prima un’azienda.')

  const imported = importLegacyIntoState(
    createInitialState(current.company.id),
    json,
  )
  const sourceCompanyId =
    imported.accounting.activeCompanyId ??
    imported.accounting.companies[0]?.id ??
    null
  if (!sourceCompanyId) {
    throw new Error('Il file non contiene dati di un’azienda.')
  }

  const mergeById = <Item extends { id: string }>(
    existing: Item[],
    additions: Item[],
  ) => {
    const merged = new Map(existing.map((item) => [item.id, item]))
    additions.forEach((item) => merged.set(item.id, item))
    return [...merged.values()]
  }
  const companyRecords = <Item extends { companyId: string }>(items: Item[]) =>
    items
      .filter((item) => item.companyId === sourceCompanyId)
      .map((item) => ({ ...item, companyId: targetCompanyId }))
  const productionProductId = (productId: string) =>
    sourceCompanyId === targetCompanyId
      ? productId
      : `${productId}-${targetCompanyId}`
  const productionSettings = imported.accounting.productionSettings
    .filter((settings) => settings.companyId === sourceCompanyId)
    .map((settings) => ({
      ...settings,
      id: productionProductId(settings.id),
      companyId: targetCompanyId,
    }))
  const productionEntries = imported.accounting.productionEntries
    .filter((entry) => entry.companyId === sourceCompanyId)
    .map((entry) => ({
      ...entry,
      companyId: targetCompanyId,
      productId: productionProductId(entry.productId),
    }))
  const productionViewSettings = companyRecords(
    imported.accounting.productionViewSettings,
  )
  const productionWorkerRates = companyRecords(
    imported.accounting.productionWorkerRates,
  )
  const productionWorkEntries = imported.accounting.productionWorkEntries
    .filter((entry) => entry.companyId === sourceCompanyId)
    .map((entry) => ({
      ...entry,
      companyId: targetCompanyId,
      productId: entry.productId
        ? productionProductId(entry.productId)
        : null,
    }))
  const verificationSettings = companyRecords(
    imported.accounting.verificationSettings,
  )
  const verificationStockLoads = companyRecords(
    imported.accounting.verificationStockLoads,
  )
  const verificationProductionEntries = companyRecords(
    imported.accounting.verificationProductionEntries,
  )
  const verificationTransfers = companyRecords(
    imported.accounting.verificationTransfers,
  )
  const productionVerificationSections = companyRecords(
    imported.accounting.productionVerificationSections,
  )
  const productionVerificationEntries = companyRecords(
    imported.accounting.productionVerificationEntries,
  )
  const reminders = companyRecords(imported.accounting.reminders ?? []).map(
    (reminder) =>
      sourceCompanyId === targetCompanyId
        ? reminder
        : { ...reminder, id: `${reminder.id}-${targetCompanyId}` },
  )

  return {
    ...current,
    stores: mergeById(current.stores, companyRecords(imported.stores)),
    sellers: mergeById(current.sellers, companyRecords(imported.sellers)),
    reviewDocuments: mergeById(
      current.reviewDocuments,
      companyRecords(imported.reviewDocuments),
    ),
    accounting: {
      ...current.accounting,
      invoices: mergeById(
        current.accounting.invoices,
        companyRecords(imported.accounting.invoices),
      ),
      takings: mergeById(
        current.accounting.takings,
        companyRecords(imported.accounting.takings),
      ),
      sellers: mergeById(
        current.accounting.sellers,
        companyRecords(imported.accounting.sellers),
      ),
      suppliers: mergeById(
        current.accounting.suppliers,
        companyRecords(imported.accounting.suppliers),
      ),
      products: mergeById(
        current.accounting.products,
        companyRecords(imported.accounting.products),
      ),
      rentals: mergeById(
        current.accounting.rentals,
        companyRecords(imported.accounting.rentals),
      ),
      accountantInvoices: mergeById(
        current.accounting.accountantInvoices,
        companyRecords(imported.accounting.accountantInvoices),
      ),
      expenses: mergeById(
        current.accounting.expenses,
        companyRecords(imported.accounting.expenses),
      ),
      expenseControlInvoices: mergeById(
        current.accounting.expenseControlInvoices,
        companyRecords(imported.accounting.expenseControlInvoices),
      ),
      productionSettings: productionSettings.length
        ? [
            ...current.accounting.productionSettings.filter(
              (settings) => settings.companyId !== targetCompanyId,
            ),
            ...productionSettings,
          ]
        : current.accounting.productionSettings,
      productionEntries: productionSettings.length
        ? [
            ...current.accounting.productionEntries.filter(
              (entry) => entry.companyId !== targetCompanyId,
            ),
            ...productionEntries,
          ]
        : current.accounting.productionEntries,
      productionViewSettings: productionViewSettings.length
        ? [
            ...current.accounting.productionViewSettings.filter(
              (settings) => settings.companyId !== targetCompanyId,
            ),
            ...productionViewSettings,
          ]
        : current.accounting.productionViewSettings,
      productionWorkerRates: productionWorkerRates.length
        ? [
            ...current.accounting.productionWorkerRates.filter(
              (settings) => settings.companyId !== targetCompanyId,
            ),
            ...productionWorkerRates,
          ]
        : current.accounting.productionWorkerRates,
      productionWorkEntries: productionWorkEntries.length
        ? [
            ...current.accounting.productionWorkEntries.filter(
              (entry) => entry.companyId !== targetCompanyId,
            ),
            ...productionWorkEntries,
          ]
        : current.accounting.productionWorkEntries,
      verificationSettings: verificationSettings.length
        ? [
            ...current.accounting.verificationSettings.filter(
              (settings) => settings.companyId !== targetCompanyId,
            ),
            ...verificationSettings,
          ]
        : current.accounting.verificationSettings,
      verificationStockLoads: mergeById(
        current.accounting.verificationStockLoads,
        verificationStockLoads,
      ),
      verificationProductionEntries: mergeById(
        current.accounting.verificationProductionEntries,
        verificationProductionEntries,
      ),
      verificationTransfers: mergeById(
        current.accounting.verificationTransfers,
        verificationTransfers,
      ),
      productionVerificationSections: mergeById(
        current.accounting.productionVerificationSections,
        productionVerificationSections,
      ),
      productionVerificationEntries: mergeById(
        current.accounting.productionVerificationEntries,
        productionVerificationEntries,
      ),
      reminders: mergeById(current.accounting.reminders, reminders),
    },
  }
}

export function exportUnifiedState(state: AppState) {
  return JSON.stringify(
    {
      app: 'fatture-incassi-pro',
      version: 11,
      exportedAt: new Date().toISOString(),
      data: state,
    },
    null,
    2,
  )
}

export function exportLegacyAccounting(state: AccountingState) {
  return JSON.stringify(
    {
      app: 'contabilita-pro',
      version: 5,
      exportedAt: new Date().toISOString(),
      data: {
        aziende: state.companies.map((company) => ({
          id: company.id,
          nome: company.name,
          partitaIva: company.taxId,
          citta: company.city,
          note: company.notes,
          dataFineStagione: company.seasonEndDate,
        })),
        aziendaAttivaId: state.activeCompanyId,
        fatture: state.invoices.map((invoice) => ({
          id: invoice.id,
          aziendaId: invoice.companyId,
          numero: invoice.number,
          fornitoreId: invoice.supplierId,
          fornitoreNome: invoice.supplierName,
          venditoreId: invoice.sellerId,
          venditoreNome: invoice.sellerName,
          descrizione: invoice.description,
          categoria: invoice.category,
          imponibile: invoice.taxableAmount,
          iva: invoice.vat,
          venit: invoice.theoreticalRevenue,
          merceSenzaFattura: invoice.unregisteredGoods,
          importo: invoice.total,
          ricaricoPercentuale: invoice.markupPercent,
          righe: invoice.lines.map((line) => ({
            id: line.id,
            prodottoId: line.productId,
            codiceProdotto: line.productCode,
            descrizione: line.description,
            quantita: line.quantity,
            costoUnitarioIvaInclusa: line.unitPurchaseCostInclVat,
            venditaUnitariaIvaInclusa: line.unitSalePriceInclVat,
            costoTotaleIvaInclusa: line.purchaseTotalInclVat,
            venitTotaleIvaInclusa: line.saleTotalInclVat,
            ricaricoPercentuale: line.markupPercent,
          })),
          data: invoice.date,
          scadenza: invoice.dueDate,
          pagata: invoice.settled,
          pagatoParziale: invoice.paidAmount,
          acconti: invoice.payments.map((payment) => ({
            id: payment.id,
            data: payment.date,
            importo: payment.amount,
            metodo: payment.method,
          })),
          dataPagamento: invoice.paymentDate,
          metodoPagamento: invoice.paymentMethod,
        })),
        incassi: state.takings.map((taking) => ({
          id: taking.id,
          aziendaId: taking.companyId,
          data: taking.date,
          venditoreId: taking.sellerId,
          venditoreNome: taking.sellerName,
          cash: taking.cash,
          pos: taking.pos,
          ritiro: taking.withdrawal,
          merceSenzaFattura: taking.unregisteredGoods,
          merceSenzaFatturaEspressione:
            taking.unregisteredGoodsExpression ??
            String(taking.unregisteredGoods),
          iva: taking.vat,
          reale: taking.realTotal,
          realeEspressione:
            taking.realTotalExpression ?? String(taking.realTotal),
        })),
        venditori: state.sellers.map((seller) => ({
          id: seller.id,
          aziendaId: seller.companyId,
          nome: seller.name,
          email: seller.email,
          telefono: seller.phone,
          citta: seller.city,
          note: seller.notes,
          venditricePuntoVendita: seller.pointOfSaleSeller,
          distributoreCostiProduzione: seller.productionCostDistributor,
          riceveCostiProduzione: seller.productionCostRecipient,
          selezioneAutomatica: seller.autoSelect,
          prioritaPanoramica: seller.overviewPriority,
        })),
        fornitori: state.suppliers.map((supplier) => ({
          id: supplier.id,
          aziendaId: supplier.companyId,
          venditoreCollegatoId: supplier.linkedSellerId,
          nome: supplier.name,
          partitaIva: supplier.taxId,
          email: supplier.email,
          telefono: supplier.phone,
          citta: supplier.city,
          note: supplier.notes,
          giorniPagamento: supplier.paymentTermsDays,
          calcolaVenitTrasferito: supplier.sellerRevenueTransferEnabled,
          sempreCashSenzaFattura: supplier.cashUnregisteredByDefault,
          giaPagatoAllaConsegna: supplier.paidOnDeliveryByDefault,
        })),
        prodotti: state.products.map((product) => ({
          id: product.id,
          aziendaId: product.companyId,
          fornitoreId: product.supplierId,
          fornitoreNome: product.supplierName,
          codice: product.code,
          nome: product.name,
          costoIvaInclusa: product.purchaseCostInclVat,
          regolaVenit: product.pricingMode,
          venditaIvaInclusa: product.salePriceInclVat,
          ricaricoPercentuale: product.markupPercent,
          note: product.notes,
        })),
        affitti: state.rentals.map((rental) => ({
          id: rental.id,
          aziendaId: rental.companyId,
          venditoriRipartizioneIds: rental.allocationSellerIds,
          immobile: rental.property,
          inquilino: rental.tenant,
          canone: rental.total,
          aliquotaIva: rental.vatRate,
          imponibile: rental.taxableAmount,
          iva: rental.vat,
          data: rental.date,
          periodo: rental.period,
          pagato: rental.settled,
          pagatoParziale: rental.paidAmount,
          dataPagamento: rental.paymentDate,
          metodoPagamento: rental.paymentMethod,
        })),
        contabile: state.accountantInvoices.map((invoice) => ({
          id: invoice.id,
          aziendaId: invoice.companyId,
          venditoriRipartizioneIds: invoice.allocationSellerIds,
          descrizione: invoice.description,
          numero: invoice.number,
          importo: invoice.total,
          aliquotaIva: invoice.vatRate,
          imponibile: invoice.taxableAmount,
          iva: invoice.vat,
          data: invoice.date,
          scadenza: invoice.dueDate,
          pagata: invoice.settled,
          pagatoParziale: invoice.paidAmount,
          dataPagamento: invoice.paymentDate,
          metodoPagamento: invoice.paymentMethod,
        })),
        stipendiTasse: state.expenses.map((expense) => ({
          id: expense.id,
          aziendaId: expense.companyId,
          venditoriRipartizioneIds: expense.allocationSellerIds,
          tipo: expense.type,
          descrizione: expense.description,
          venditoreId: expense.sellerId,
          venditoreNome: expense.sellerName,
          importo: expense.amount,
          data: expense.date,
          ricorrenza: expense.recurrence,
          dataFineRicorrenza: expense.recurrenceEndDate,
          note: expense.notes,
          pagata: expense.settled,
        })),
      },
    },
    null,
    2,
  )
}

export function normalizeOrCreateState(value: unknown, companyId: string) {
  return normalizeStoredState(value, companyId) ?? createInitialState(companyId)
}
