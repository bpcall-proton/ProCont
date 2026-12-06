export type UserRole = 'owner' | 'accountant'
export type DataMode = 'local' | 'cloud'
export type InterfaceLanguage = 'it' | 'ro' | 'en'
export type InterfaceBackground = 'black' | 'gray' | 'pink' | 'blue'
export type InterfaceTextColor = 'white' | 'yellow' | 'green' | 'black'
export type Locale = 'it' | 'ro' | 'en'
export type Currency = 'EUR' | 'MDL' | 'USD'
export type SyncState = 'idle' | 'saving' | 'saved' | 'error'
export type PaymentMethod =
  | 'Bonifico'
  | 'Contanti'
  | 'Carta'
  | 'Assegno'
  | 'Altro'
export type ExpenseType =
  | 'affitto'
  | 'tassa'
  | 'stipendio'
  | 'contabile'
  | 'altra'
export type ExpenseRecurrence = 'once' | 'monthly'
export type ExpenseControlKind = 'rent' | 'accountant'
export type ProductPricingMode = 'sale-price' | 'markup' | 'manual'
export type ProductionEntryPeriod = 'day' | 'week'
export type ProductionReportPeriod =
  | 'day'
  | 'week'
  | 'month'
  | 'year'
  | 'range'
export type ProductionPayMode = 'hourly' | 'per-piece'
export type ProductionVerificationUnit = 'kg' | 'g' | 'pz'
export type ReviewDocumentStatus =
  | 'pending'
  | 'unrecognized'
  | 'possible-duplicate'
export type ReviewDocumentSource = 'whatsapp' | 'viber' | 'manual-upload'

export interface SessionUser {
  id: string
  companyId: string
  email: string
  role: UserRole
  preview: boolean
}

export interface Company {
  id: string
  name: string
  taxId: string
  locale: Locale
}

export interface Seller {
  id: string
  companyId: string
  accountingSellerId: string
  name: string
  phone: string
  viberUserId: string
  whatsappEnabled: boolean
  viberEnabled: boolean
}

export interface Store {
  id: string
  companyId: string
  name: string
  city: string
  sellerId: string
}

export interface ReviewSummary {
  pending: number
  unrecognized: number
  possibleDuplicates: number
}

export interface FinancialSummary {
  invoiceValue: number
  theoreticalRevenue: number
  realTakings: number
  stockRevenue: number
}

export interface DataSettings {
  mode: DataMode
  language: InterfaceLanguage
  background: InterfaceBackground
  textColor: InterfaceTextColor
  currency: Currency
  driveBackupAfterApproval: boolean
  driveFolder: string
  imageRetentionDays: number | null
}

export interface AccountingCompany {
  id: string
  name: string
  taxId: string
  city: string
  notes: string
  seasonEndDate: string | null
}

export interface InvoicePayment {
  id: string
  date: string
  amount: number
  method: PaymentMethod
}

export interface AccountingProduct {
  id: string
  companyId: string
  supplierId: string | null
  supplierName: string
  code: string
  name: string
  unit: string
  purchaseCostInclVat: number
  pricingMode: ProductPricingMode
  salePriceInclVat: number
  markupPercent: number
  notes: string
}

export interface InvoiceLine {
  id: string
  productId: string | null
  productCode: string
  description: string
  quantity: number
  unit: string
  unitPurchaseCostInclVat: number
  unitSalePriceInclVat: number
  purchaseTotalInclVat: number
  saleTotalInclVat: number
  markupPercent: number
}

export interface AccountingInvoice {
  id: string
  companyId: string
  number: string
  supplierId: string | null
  supplierName: string
  sellerId: string | null
  sellerName: string
  description: string
  category: string
  taxableAmount: number
  vat: number
  theoreticalRevenue: number
  unregisteredGoods: number
  unregisteredPurchase?: boolean
  total: number
  markupPercent: number
  lines: InvoiceLine[]
  date: string
  dueDate: string
  settled: boolean
  paidAmount: number
  payments: InvoicePayment[]
  paymentDate: string | null
  paymentMethod: PaymentMethod | null
  verificationIncluded: boolean
  verificationImages: string[]
  verificationOcrText: string
  verificationOcrConfidence: number | null
}

export interface AccountingTaking {
  id: string
  companyId: string
  date: string
  sellerId: string | null
  sellerName: string
  cash: number
  pos: number
  vat: number
  realTotal: number
  realTotalExpression?: string
  withdrawal: number
  unregisteredGoods: number
  unregisteredGoodsExpression?: string
}

export interface AccountingSeller {
  id: string
  companyId: string
  name: string
  email: string
  phone: string
  city: string
  notes: string
  pointOfSaleSeller: boolean
  productionCostDistributor: boolean
  productionCostRecipient: boolean
  autoSelect: boolean
  overviewPriority: number
}

export interface AccountingSupplier {
  id: string
  companyId: string
  linkedSellerId: string | null
  name: string
  taxId: string
  email: string
  phone: string
  city: string
  notes: string
  paymentTermsDays: number
  sellerRevenueTransferEnabled: boolean
  cashUnregisteredByDefault: boolean
  paidOnDeliveryByDefault: boolean
}

export interface Rental {
  id: string
  companyId: string
  allocationSellerIds: string[]
  attachmentImages: string[]
  property: string
  notes: string
  tenant: string
  total: number
  vatRate: number
  taxableAmount: number
  vat: number
  date: string
  period: string
  settled: boolean
  paidAmount: number
  paymentDate: string | null
  paymentMethod: PaymentMethod | null
}

export interface AccountantInvoice {
  id: string
  companyId: string
  allocationSellerIds: string[]
  description: string
  number: string
  total: number
  vatRate: number
  taxableAmount: number
  vat: number
  date: string
  dueDate: string
  settled: boolean
  paidAmount: number
  paymentDate: string | null
  paymentMethod: PaymentMethod | null
}

export interface AccountingExpense {
  id: string
  companyId: string
  allocationSellerIds: string[]
  attachmentImages: string[]
  type: ExpenseType
  description: string
  sellerId: string | null
  sellerName: string
  amount: number
  date: string
  recurrence: ExpenseRecurrence
  recurrenceEndDate: string | null
  notes: string
  settled: boolean
}

export interface ExpenseControlInvoice {
  id: string
  companyId: string
  kind: ExpenseControlKind
  number: string
  supplierName: string
  description: string
  amount: number
  date: string
  dueDate: string
  notes: string
}

export interface ProductionSettings {
  id: string
  companyId: string
  productName: string
  salePrice: number
  sellerIds: string[]
  expenseIds: string[]
  workerIds: string[]
  workerPieceTrackingEnabled: boolean
  workerPieceTrackingStartMonth: string
}

export interface ProductionEntry {
  id: string
  companyId: string
  productId: string
  workerId: string | null
  period: ProductionEntryPeriod
  date: string
  sandwichQuantity: number
  pizzaQuantity: number
  tramezzinoQuantity: number
  otherQuantity: number
  quantity: number
}

export interface ProductionViewSettings {
  companyId: string
  reportPeriod: ProductionReportPeriod
}

export interface ProductionWorkerRate {
  id: string
  companyId: string
  sellerId: string
  mode: ProductionPayMode
  rate: number
  effectiveMonth: string
}

export interface ProductionWorkEntry {
  id: string
  companyId: string
  sellerId: string
  productId: string | null
  date: string
  startTime: string
  endTime: string
  quantity: number
  payMode: ProductionPayMode
  rate: number
}

export interface AccountingVerificationSettings {
  companyId: string
  enabled: boolean
  sellerIds: string[]
}

export interface VerificationProductionEntry {
  id: string
  companyId: string
  sellerId: string
  productId: string
  date: string
  quantity: number
}

export interface VerificationStockLoad {
  id: string
  companyId: string
  sellerId: string
  productId: string
  date: string
  quantity: number
  note: string
}

export interface VerificationTransfer {
  id: string
  companyId: string
  fromSellerId: string
  toSellerId: string
  productId: string
  date: string
  quantity: number
  reassignRevenue: boolean
}

export interface ProductionVerificationIngredient {
  id: string
  name: string
  unit: ProductionVerificationUnit
  amountPerPiece: number
}

export interface ProductionVerificationSection {
  id: string
  companyId: string
  name: string
  productName: string
  ingredients: ProductionVerificationIngredient[]
}

export interface ProductionVerificationIngredientMovement {
  ingredientId: string
  purchasedQuantity: number
  consumedQuantity: number
}

export interface ProductionVerificationEntry {
  id: string
  companyId: string
  sectionId: string
  date: string
  actualQuantity: number
  note: string
  ingredients: ProductionVerificationIngredientMovement[]
}

export interface Reminder {
  id: string
  companyId: string
  title: string
  note: string
  dueDate: string
  flagged: boolean
  completedAt: string
  createdAt: string
}

export interface AccountingState {
  companies: AccountingCompany[]
  activeCompanyId: string | null
  invoices: AccountingInvoice[]
  takings: AccountingTaking[]
  sellers: AccountingSeller[]
  suppliers: AccountingSupplier[]
  products: AccountingProduct[]
  rentals: Rental[]
  accountantInvoices: AccountantInvoice[]
  expenses: AccountingExpense[]
  expenseControlInvoices: ExpenseControlInvoice[]
  productionSettings: ProductionSettings[]
  productionEntries: ProductionEntry[]
  productionViewSettings: ProductionViewSettings[]
  productionWorkerRates: ProductionWorkerRate[]
  productionWorkEntries: ProductionWorkEntry[]
  verificationSettings: AccountingVerificationSettings[]
  verificationStockLoads: VerificationStockLoad[]
  verificationProductionEntries: VerificationProductionEntry[]
  verificationTransfers: VerificationTransfer[]
  productionVerificationSections: ProductionVerificationSection[]
  productionVerificationEntries: ProductionVerificationEntry[]
  reminders: Reminder[]
}

export interface ReviewInvoiceSuggestion {
  number: string
  supplierId: string | null
  sellerId: string | null
  description: string
  taxableAmount: number
  vat: number
  theoreticalRevenue: number
  date: string
}

export interface ReviewDocument {
  id: string
  companyId: string
  source: ReviewDocumentSource
  senderName: string
  receivedAt: string
  status: ReviewDocumentStatus
  images: string[]
  suggestion: ReviewInvoiceSuggestion
}

export interface AppState {
  schemaVersion: 13
  company: Company
  stores: Store[]
  sellers: Seller[]
  review: ReviewSummary
  reviewDocuments: ReviewDocument[]
  financial: FinancialSummary
  dataSettings: DataSettings
  accounting: AccountingState
  updatedAt: string
}
