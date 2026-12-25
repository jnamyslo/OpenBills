// ============================================================================
// Base Types
// ============================================================================

export type UUID = string;
export type ISODateString = string;

export interface Timestamps {
  createdAt: Date;
  updatedAt?: Date;
}

// ============================================================================
// Customer Types
// ============================================================================

/** Verwendungszweck einer Zusatzadresse: general = Standard-Adresse. */
export type EmailPurpose = 'general' | 'invoice' | 'delivery_note' | 'reminder';

export interface CustomerEmail {
  id: UUID;
  email: string;
  label?: string;
  purpose?: EmailPurpose;
  isActive: boolean;
}

export interface Customer extends Timestamps {
  id: UUID;
  customerNumber: string;
  name: string;
  email: string;
  address: string;
  addressSupplement?: string;
  city: string;
  postalCode: string;
  country: string;
  taxId?: string;
  phone?: string;
  additionalEmails?: CustomerEmail[];
  hourlyRates?: HourlyRate[];
  materials?: MaterialTemplate[];
  /** Archiviert (statt gelöscht): keine neuen Belege, Stammdaten gesperrt. */
  archivedAt?: string | null;
  /** Anhänge in die E-Rechnung (ZUGFeRD-PDF) einbetten statt separat zu senden. */
  embedAttachments?: boolean;
}

// ============================================================================
// Invoice Types
// ============================================================================

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'reminded_1x' | 'reminded_2x' | 'reminded_3x' | 'cancelled';

/** 'cancellation' = Stornorechnung (ST-YYYY-NNN) */
export type InvoiceType = 'invoice' | 'cancellation';

export type DiscountType = 'percentage' | 'fixed';

export interface Discount {
  discountType?: DiscountType;
  discountValue?: number;
  discountAmount?: number;
}

export interface InvoiceItem extends Discount {
  id: UUID;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  total: number;
  jobNumber?: string;
  externalJobNumber?: string;
  order: number;
}

export interface InvoiceAttachment {
  id: UUID;
  name: string;
  content: string; // Base64 encoded
  contentType: string;
  size: number;
  uploadedAt: Date;
}

export interface GlobalDiscount {
  globalDiscountType?: DiscountType;
  globalDiscountValue?: number;
  globalDiscountAmount?: number;
}

export interface Invoice extends Timestamps, GlobalDiscount {
  id: UUID;
  invoiceNumber: string;
  customerId: UUID;
  customerName: string;
  issueDate: Date;
  dueDate: Date;
  items: InvoiceItem[];
  subtotal: number;
  taxAmount: number;
  total: number;
  status: InvoiceStatus;
  notes?: string;
  attachments?: InvoiceAttachment[];
  // Reminder fields
  lastReminderDate?: Date;
  lastReminderSentAt?: Date;
  maxReminderStage?: number;
  // Storno (vom Backend geliefert)
  invoiceType?: InvoiceType;
  cancelsInvoiceId?: UUID | null;
  /** Bei Stornorechnungen: das stornierte Original */
  cancelsInvoice?: { id: UUID; invoiceNumber: string; issueDate: Date } | null;
  /** Bei stornierten Originalen: die Stornorechnung */
  cancelledByInvoice?: { id: UUID; invoiceNumber: string } | null;
  cancellationReason?: string | null;
}

// ============================================================================
// Belegarchiv
// ============================================================================

export type ArchiveDocumentType = 'invoice' | 'quote' | 'reminder';
export type ArchiveFormat = 'pdf' | 'zugferd' | 'xrechnung';
/** 'regenerated' = nachträglich erzeugt (Altbeleg ohne Originalfassung) */
export type ArchiveSource = 'output' | 'regenerated';

/** Archivierte Fassung ohne Dateiinhalt (GET /api/archive) */
export interface ArchiveEntry {
  id: UUID;
  documentType: ArchiveDocumentType;
  documentId: UUID;
  documentNumber: string;
  customerName: string | null;
  issueDate: string | null;
  total: number | null;
  reminderStage: number | null;
  format: ArchiveFormat;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  source: ArchiveSource;
  createdAt: string;
  createdBy: number | null;
}

// ============================================================================
// Quote Types
// ============================================================================

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'billed';

export interface QuoteItem extends Discount {
  id: UUID;
  /** 'labor' = Arbeitszeit (aus Stundensatz-Vorlage), sonst Material; steuert die Übernahme in den Auftrag */
  kind?: 'labor' | 'material';
  hourlyRateId?: UUID;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  total: number;
  order: number;
}

export interface QuoteAttachment {
  id: UUID;
  name: string;
  content: string; // Base64 encoded
  contentType: string;
  size: number;
  uploadedAt: Date;
}

export interface Quote extends Timestamps, GlobalDiscount {
  id: UUID;
  quoteNumber: string;
  customerId: UUID;
  customerName: string;
  issueDate: Date;
  validUntil: Date;
  items: QuoteItem[];
  subtotal: number;
  taxAmount: number;
  total: number;
  status: QuoteStatus;
  notes?: string;
  attachments?: QuoteAttachment[];
  convertedToInvoiceId?: UUID;
  /** Letzte Antwort des Kunden über den Link in der Angebotsmail (nur lesend, vom Backend). */
  customerResponse?: QuoteCustomerResponse;
}

export type QuoteDecision = 'accepted' | 'rejected';

export interface QuoteCustomerResponse {
  decision: QuoteDecision;
  name: string;
  comment: string | null;
  respondedAt: string;
  /** Bei Annahme bestätigter AGB-Link (null: keine AGB hinterlegt bzw. Ablehnung) */
  termsUrl: string | null;
  /** Empfänger der Angebotsmail mit diesem Link */
  recipients: string | null;
  /** Versandzeitpunkt der Mail mit diesem Link */
  sentAt: string;
}

export type QuoteResponseStatus = 'valid' | 'invalid' | 'answered' | 'closed' | 'expired' | 'changed';

/** Öffentliche Ansicht eines Angebots-Links (ohne Login). */
export interface QuoteResponseView {
  status: QuoteResponseStatus;
  company?: { name: string; primaryColor: string | null; termsUrl: string | null };
  quote?: {
    quoteNumber: string;
    customerName?: string;
    issueDate?: string;
    validUntil?: string;
    subtotal?: number;
    taxAmount?: number;
    total?: number;
    items?: { description: string; quantity: number; unitPrice: number; total: number }[];
  };
  decision?: QuoteDecision;
  respondedAt?: string;
}

// ============================================================================
// Job Types
// ============================================================================

export type JobStatus = 'draft' | 'in-progress' | 'completed' | 'invoiced';
export type JobPriority = 'low' | 'medium' | 'high';

export interface JobAttachment {
  id: UUID;
  name: string;
  content: string; // Base64 encoded
  contentType: string;
  size: number;
  uploadedAt: Date;
}

export interface JobSignature {
  id: UUID;
  customerName: string;
  signatureData: string; // Base64 encoded signature image
  signedAt: Date;
  ipAddress?: string;
}

export interface JobMaterial extends Discount {
  id: UUID;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  total: number;
  unit?: string;
  templateId?: UUID;
}

export interface JobTimeEntry extends Discount {
  id: UUID;
  description: string;
  startTime?: string;
  endTime?: string;
  hoursWorked: number;
  hourlyRate: number;
  hourlyRateId?: UUID;
  taxRate: number;
  total: number;
}

export interface JobEntry extends Timestamps {
  id: UUID;
  jobNumber: string;
  externalJobNumber?: string;
  customerId: UUID;
  customerName: string;
  customerAddress?: string;
  title: string;
  description: string;
  date: Date;
  startTime?: string;
  endTime?: string;
  hoursWorked: number;
  hourlyRate: number;
  hourlyRateId?: UUID;
  timeEntries?: JobTimeEntry[];
  materials?: JobMaterial[];
  status: JobStatus;
  /** Angebot, aus dem der Auftrag entstand */
  quoteId?: UUID | null;
  /** Gesamtrabatt, wird bei der Abrechnung auf die Rechnung angewendet */
  globalDiscountType?: DiscountType;
  globalDiscountValue?: number;
  /** Rechnung, auf der der Auftrag abgerechnet wurde */
  invoiceId?: UUID | null;
  notes?: string;
  attachments?: JobAttachment[];
  signature?: JobSignature;
  tags?: string[];
  priority?: JobPriority;
  estimatedHours?: number;
  actualHours?: number;
  location?: string;
}

export interface JobInvoiceGeneration {
  type: 'single' | 'daily' | 'weekly' | 'monthly';
  jobIds: UUID[];
  date?: Date;
  customerId: UUID;
}

// ============================================================================
// Company Types
// ============================================================================

/** Wie Anhänge in die E-Rechnung kommen: als Seiten hinter der Rechnung oder als PDF/A-3-Dateianhänge. */
export type AttachmentEmbedMode = 'pages' | 'files';

export type Locale = 'de-DE' | 'en-US' | 'fr-FR' | 'es-ES';

export interface PaymentInformation {
  accountHolder?: string;
  bankAccount?: string; // IBAN
  bic?: string;
  bankName?: string;
  paymentTerms?: string;
  paymentMethods?: string[];
}

export interface ReminderSettings {
  remindersEnabled?: boolean;
  reminderDaysAfterDue?: number;
  reminderDaysBetween?: number;
  reminderFeeStage1?: number;
  reminderFeeStage2?: number;
  reminderFeeStage3?: number;
  reminderTextStage1?: string;
  reminderTextStage2?: string;
  reminderTextStage3?: string;
}

export interface CompanyHeader {
  companyHeaderTwoLine?: boolean;
  companyHeaderLine1?: string;
  companyHeaderLine2?: string;
}

export interface Company extends ReminderSettings, CompanyHeader {
  name: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string;
  email: string;
  website?: string;
  /** Link zu den AGB; Kunden bestätigen sie beim Annehmen eines Angebots per Mail-Link. */
  termsUrl?: string;
  taxId: string; // USt-IdNr.
  taxIdentificationNumber?: string; // Steuernummer
  logo?: string | null;
  icon?: string | null;
  locale?: Locale;
  primaryColor?: string;
  secondaryColor?: string;
  // Feature flags
  jobTrackingEnabled?: boolean;
  reportingEnabled?: boolean;
  quotesEnabled?: boolean;
  discountsEnabled?: boolean;
  showCombinedDropdowns?: boolean;
  isSmallBusiness?: boolean;
  attachmentEmbedMode?: AttachmentEmbedMode;
  // Payment settings
  defaultPaymentDays?: number;
  immediatePaymentClause?: string;
  invoiceStartNumber?: number;
  paymentInformation?: PaymentInformation;
  // Templates
  hourlyRates?: HourlyRate[];
  materialTemplates?: MaterialTemplate[];
  invoiceTemplates?: InvoiceTemplate[];
  // Legacy fields (deprecated)
  bankAccount?: string;
  bic?: string;
}

// ============================================================================
// Template Types
// ============================================================================

export interface HourlyRate {
  id: UUID;
  name: string;
  description?: string;
  rate: number;
  taxRate?: number;
  isDefault?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface MaterialTemplate {
  id: UUID;
  name: string;
  description?: string;
  unitPrice: number;
  unit: string;
  taxRate?: number;
  isDefault?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface InvoiceTemplate {
  id: UUID;
  name: string;
  description?: string;
  unitPrice: number;
  unit: string;
  taxRate: number;
  isDefault?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface YearlyInvoiceStartNumber {
  id: number;
  year: number;
  start_number: number;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// Export Types
// ============================================================================

export type ExportFormat = 'zugferd' | 'xrechnung';

// ============================================================================
// Reporting Types
// ============================================================================

export interface InvoiceJournalEntry {
  id: UUID;
  invoiceNumber: string;
  customerName: string;
  customerNumber?: string;
  issueDate: Date;
  dueDate: Date;
  subtotal: number;
  taxAmount: number;
  total: number;
  status: 'draft' | 'sent' | 'paid' | 'overdue';
  paidAmount: number;
  overdueAmount: number;
  outstandingAmount: number;
  createdAt: Date;
}

export interface InvoiceJournalSummary {
  totalInvoices: number;
  totalAmount: number;
  paidAmount: number;
  overdueAmount: number;
  outstandingAmount: number;
  subtotalSum: number;
  taxSum: number;
}

export interface InvoiceJournalResponse {
  invoices: InvoiceJournalEntry[];
  summary: InvoiceJournalSummary;
  dateRange: {
    startDate: string | null;
    endDate: string | null;
  };
}

export interface MonthlyRevenueStats {
  month: number;
  invoiceCount: number;
  subtotalSum: number;
  taxSum: number;
  totalSum: number;
  paidSum: number;
  overdueSum: number;
}

export interface CustomerStats {
  customerId: UUID;
  customerName: string;
  invoiceCount: number;
  totalRevenue: number;
  avgInvoiceAmount: number;
}

export interface StatusDistribution {
  status: 'draft' | 'sent' | 'paid' | 'overdue';
  count: number;
  totalAmount: number;
}

export interface YearOverview {
  totalInvoices: number;
  totalSubtotal: number;
  totalTax: number;
  totalAmount: number;
  paidAmount: number;
  overdueAmount: number;
  avgInvoiceAmount: number;
}

export interface ReportingStatistics {
  year: number;
  monthlyRevenue: MonthlyRevenueStats[];
  topCustomers: CustomerStats[];
  statusDistribution: StatusDistribution[];
  yearOverview: YearOverview | null;
}

// ============================================================================
// Reminder Types
// ============================================================================

export type ReminderStage = 1 | 2 | 3;

export interface ReminderEligibility {
  invoiceId: UUID;
  invoiceNumber: string;
  customerId: UUID;
  customerName: string;
  dueDate: Date;
  total: number;
  currentStatus: InvoiceStatus;
  nextStage: ReminderStage;
  daysSinceDue: number;
  daysSinceLastReminder?: number;
  isEligible: boolean;
  nextEligibleDate?: Date;
}

// ============================================================================
// Utility Types
// ============================================================================

/**
 * Make some properties optional
 */
export type PartialBy<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

/**
 * Make some properties required
 */
export type RequiredBy<T, K extends keyof T> = Omit<T, K> & Required<Pick<T, K>>;

/**
 * Create input type for new entities (without id and timestamps)
 */
export type CreateInput<T> = Omit<T, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Create update input type (all fields optional except id)
 */
export type UpdateInput<T> = Partial<Omit<T, 'id'>> & { id: UUID };

// ============================================================================
// Plan-Tiers (Managed SaaS) – siehe docs/superpowers/specs/2026-11-13-plan-tiers.md
// ============================================================================

export type PlanName = 'selfhosted' | 'free' | 'starter' | 'professional' | 'enterprise';
export type PlanFeature = 'email' | 'reminders' | 'jobs' | 'customerPricing' | 'reportingFull' | 'ownSmtp' | 'ownSystemSmtp';
export type PlanLimitKind = 'invoices' | 'quotes' | 'customers';

/** GET /api/demo – öffentliche Demo-Instanz (OPENBILLS_DEMO). */
export interface DemoInfo {
  demo: boolean;
  email?: string;
  password?: string;
}

export interface PlanInfo {
  plan: PlanName;
  label: string;
  features: PlanFeature[];
  limits: { invoicesPerMonth: number | null; quotesPerMonth: number | null; customers: number | null };
  usage: { period: string; invoices: number; quotes: number; customers: number };
  upgradeContact: string | null;
  /** Versandweg je Mailart: Plattform-Relay oder eigenes SMTP. */
  mailRoutes: { system: MailRoute; customer: MailRoute };
}

export type MailRoute = 'platform' | 'own';

/** Antwort-Body des Backends bei 402 (Limit), 403 (Feature nicht im Plan) bzw. 429 (Tageslimit Plattform-Mails). */
export interface PlanErrorBody {
  error: string;
  code: 'PLAN_LIMIT_REACHED' | 'FEATURE_NOT_IN_PLAN' | 'PLATFORM_MAIL_LIMIT';
  plan: PlanName;
  upgradeContact: string | null;
  kind?: PlanLimitKind;
  limit?: number;
  feature?: PlanFeature;
}

// ============================================================================
// Auth Types
// ============================================================================

export type AuthRole = 'admin' | 'user';

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: AuthRole;
  isOperator: boolean;
  isActive: boolean;
  totpEnabled: boolean;
  /** Einrichtungsassistent abgeschlossen oder übersprungen. */
  onboardingCompleted: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** ISO-Zeitpunkt, nur gesetzt solange die Sperre noch läuft. */
  lockedUntil: string | null;
}

export type TokenStatus = 'valid' | 'expired' | 'used' | 'invalid' | 'done';

export interface AuditEntry {
  id: number;
  at: string;
  actorLabel: string | null;
  isOperator: boolean;
  action: string;
  entityType: string | null;
  entityId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
}

export interface AuditLogFilters {
  from?: string;
  to?: string;
  userId?: string;
  action?: string;
  page?: number;
}

export interface AuditLogPage {
  entries: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
}
