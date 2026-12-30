import { ArchiveDocumentType, ArchiveEntry, ArchiveFormat, ArchiveSource, Customer, EmailPurpose, Invoice, Quote, Company, JobEntry, MaterialTemplate, InvoiceTemplate, HourlyRate, YearlyInvoiceStartNumber, InvoiceJournalResponse, ReportingStatistics, ReminderEligibility, DemoInfo, PlanInfo, PlanErrorBody, AuthUser, AuthRole, TokenStatus, AuditLogFilters, AuditLogPage, QuoteResponseView, QuoteDecision } from '../types';
import logger from '../utils/logger';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

/** Fehler, wenn der Plan eine Aktion nicht erlaubt (Limit erreicht / Feature nicht enthalten). */
export class PlanError extends Error {
  readonly body: PlanErrorBody;
  constructor(body: PlanErrorBody) {
    super(body.error);
    this.name = 'PlanError';
    this.body = body;
  }
}

export const isPlanError = (error: unknown): error is PlanError => error instanceof PlanError;

/**
 * Gesamtrabatt für den Versand normalisieren. Editoren setzen „Kein Gesamtrabatt“ als `undefined`;
 * JSON.stringify würde das Feld weglassen und das Backend den alten Rabatt behalten. Ist das Feld
 * vorhanden (Editor-Speichern), wird ein fehlender oder leerer Rabatt deshalb als `null` gesendet —
 * wie die Summenberechnung ihn behandelt (kein Rabatt). Teil-Updates ohne das Feld bleiben unberührt.
 */
export function withExplicitGlobalDiscount<T extends { globalDiscountType?: unknown; globalDiscountValue?: unknown }>(data: T): T {
  if (!('globalDiscountType' in data) && !('globalDiscountValue' in data)) return data;
  const raw = data.globalDiscountValue;
  const value = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  const active = Boolean(data.globalDiscountType) && Number.isFinite(value);
  return {
    ...data,
    globalDiscountType: active ? data.globalDiscountType : null,
    globalDiscountValue: active ? value : null,
  };
}

/** Event, auf das der PlanContext mit dem Upgrade-Dialog reagiert. */
export const PLAN_ERROR_EVENT = 'openbills:plan-error';

/** Event, auf das der AuthContext mit der Login-Seite reagiert (Session fehlt oder abgelaufen). */
export const AUTH_REQUIRED_EVENT = 'openbills:auth-required';

/** Fehler bei 401 `AUTH_REQUIRED` / `MFA_REQUIRED`. */
export class AuthRequiredError extends Error {
  readonly code: 'AUTH_REQUIRED' | 'MFA_REQUIRED';
  constructor(code: 'AUTH_REQUIRED' | 'MFA_REQUIRED' = 'AUTH_REQUIRED', message = 'Nicht angemeldet') {
    super(message);
    this.name = 'AuthRequiredError';
    this.code = code;
  }
}

interface ErrorBody {
  error?: string;
  message?: string;
  code?: string;
}

/** Wirft bei 401 (Login nötig) bzw. 403 (keine Berechtigung) passende Fehler. */
function checkAuthError(status: number, body: ErrorBody, skipAuthEvent = false): void {
  if (status === 401 && (body.code === 'AUTH_REQUIRED' || body.code === 'MFA_REQUIRED')) {
    if (!skipAuthEvent) {
      window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT, { detail: { code: body.code } }));
    }
    throw new AuthRequiredError(body.code, body.error);
  }
  if (status === 403 && body.code === 'FORBIDDEN') {
    throw new Error('Keine Berechtigung');
  }
}

/** Auth-Prüfung für die direkten `fetch`-Aufrufe außerhalb von `request()`. */
async function handleAuthStatus(response: Response): Promise<void> {
  if (response.status !== 401 && response.status !== 403) return;
  const body: ErrorBody = await response.clone().json().catch(() => ({}));
  checkAuthError(response.status, body);
}

// ============================================================================
// Helper Types
// ============================================================================

interface ApiRequestOptions extends RequestInit {
  skipErrorLogging?: boolean;
  /** Für Aufrufe des AuthContext selbst (/auth/me, /auth/login*), damit kein Event-Kreislauf entsteht. */
  skipAuthEvent?: boolean;
}

interface EmailAttachment {
  name: string;
  content: string;
  contentType: string;
}

/** `archived: false` = versendet, aber nicht archiviert; fehlt bei Entwürfen. */
export interface MailSendResult {
  success: boolean;
  message: string;
  messageId?: string;
  archived?: boolean;
}

interface BackupInfo {
  filename: string;
  timestamp: string;
  size: number;
  tableCount: number;
  totalRecords: number;
  encrypted: boolean;
  includesArchive?: boolean;
  created: string;
}

// ============================================================================
// API Service Class
// ============================================================================

class ApiService {
  private readonly baseUrl: string;

  constructor(baseUrl: string = API_BASE_URL) {
    this.baseUrl = baseUrl;
  }

  // --------------------------------------------------------------------------
  // Core Request Method
  // --------------------------------------------------------------------------

  private async request<T>(endpoint: string, options: ApiRequestOptions = {}): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const method = options.method || 'GET';
    const { skipErrorLogging, skipAuthEvent, ...fetchOptions } = options;
    
    const config: RequestInit = {
      credentials: 'same-origin',
      ...fetchOptions,
      headers: {
        'Content-Type': 'application/json',
        ...fetchOptions.headers,
      },
    };

    try {
      const response = await fetch(url, config);

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Network error' }));
        checkAuthError(response.status, errorData, skipAuthEvent);
        if (errorData.code === 'PLAN_LIMIT_REACHED' || errorData.code === 'FEATURE_NOT_IN_PLAN' || errorData.code === 'PLATFORM_MAIL_LIMIT') {
          const planError = new PlanError(errorData as PlanErrorBody);
          window.dispatchEvent(new CustomEvent(PLAN_ERROR_EVENT, { detail: planError.body }));
          throw planError;
        }
        // Fehlercode mitgeben, damit Aufrufer (z. B. AuthContext) gezielt reagieren können.
        throw Object.assign(new Error(errorData.error || errorData.message || `HTTP error! status: ${response.status}`), { code: errorData.code as string | undefined });
      }

      if (response.status === 204) {
        return undefined as T;
      }
      return response.json();
    } catch (error) {
      if (!skipErrorLogging && !(error instanceof AuthRequiredError)) {
        logger.api(method, url, undefined, undefined, error as Error);
      }
      throw error;
    }
  }

  // Helper for file downloads
  private async downloadFile(url: string, filename: string): Promise<void> {
    const response = await fetch(url);
    await handleAuthStatus(response);
    
    if (!response.ok) {
      throw new Error(`Fehler beim Download: ${filename}`);
    }
    
    const blob = await response.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(downloadUrl);
  }

  // --------------------------------------------------------------------------
  // Customer API
  // --------------------------------------------------------------------------

  async getCustomers(): Promise<Customer[]> {
    return this.request<Customer[]>('/customers');
  }

  async getCustomer(id: string): Promise<Customer> {
    return this.request<Customer>(`/customers/${id}`);
  }

  async createCustomer(customer: Omit<Customer, 'id' | 'customerNumber' | 'createdAt'>): Promise<Customer> {
    return this.request<Customer>('/customers', {
      method: 'POST',
      body: JSON.stringify(customer),
    });
  }

  async updateCustomer(id: string, customer: Partial<Customer>): Promise<Customer> {
    return this.request<Customer>(`/customers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(customer),
    });
  }

  async deleteCustomer(id: string): Promise<void> {
    await this.request(`/customers/${id}`, { method: 'DELETE' });
  }

  async archiveCustomer(id: string): Promise<{ id: string; archivedAt: string | null }> {
    return this.request(`/customers/${id}/archive`, { method: 'POST' });
  }

  async unarchiveCustomer(id: string): Promise<{ id: string; archivedAt: string | null }> {
    return this.request(`/customers/${id}/unarchive`, { method: 'POST' });
  }

  // Customer Email Methods
  async addCustomerEmail(customerId: string, email: string, label?: string, purpose?: EmailPurpose): Promise<{ id: string; email: string; label?: string; purpose: EmailPurpose; isActive: boolean }> {
    return this.request(`/customers/${customerId}/emails`, {
      method: 'POST',
      body: JSON.stringify({ email, label, purpose }),
    });
  }

  async updateCustomerEmail(customerId: string, emailId: string, email: string, label?: string, purpose?: EmailPurpose): Promise<{ id: string; email: string; label?: string; purpose: EmailPurpose; isActive: boolean }> {
    return this.request(`/customers/${customerId}/emails/${emailId}`, {
      method: 'PUT',
      body: JSON.stringify({ email, label, purpose }),
    });
  }

  async deleteCustomerEmail(customerId: string, emailId: string): Promise<void> {
    await this.request(`/customers/${customerId}/emails/${emailId}`, { method: 'DELETE' });
  }

  // Customer Hourly Rates
  async getCustomerHourlyRates(customerId: string): Promise<HourlyRate[]> {
    return this.request<HourlyRate[]>(`/customers/${customerId}/hourly-rates`);
  }

  async createCustomerHourlyRate(customerId: string, rateData: Omit<HourlyRate, 'id' | 'createdAt' | 'updatedAt'>): Promise<HourlyRate> {
    return this.request<HourlyRate>(`/customers/${customerId}/hourly-rates`, {
      method: 'POST',
      body: JSON.stringify(rateData),
    });
  }

  async updateCustomerHourlyRate(customerId: string, rateId: string, rateData: Partial<HourlyRate>): Promise<HourlyRate> {
    return this.request<HourlyRate>(`/customers/${customerId}/hourly-rates/${rateId}`, {
      method: 'PUT',
      body: JSON.stringify(rateData),
    });
  }

  async deleteCustomerHourlyRate(customerId: string, rateId: string): Promise<void> {
    await this.request(`/customers/${customerId}/hourly-rates/${rateId}`, { method: 'DELETE' });
  }

  // Customer Materials
  async getCustomerMaterials(customerId: string): Promise<MaterialTemplate[]> {
    return this.request<MaterialTemplate[]>(`/customers/${customerId}/materials`);
  }

  async createCustomerMaterial(customerId: string, materialData: Omit<MaterialTemplate, 'id' | 'createdAt' | 'updatedAt'>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>(`/customers/${customerId}/materials`, {
      method: 'POST',
      body: JSON.stringify(materialData),
    });
  }

  async updateCustomerMaterial(customerId: string, materialId: string, materialData: Partial<MaterialTemplate>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>(`/customers/${customerId}/materials/${materialId}`, {
      method: 'PUT',
      body: JSON.stringify(materialData),
    });
  }

  async deleteCustomerMaterial(customerId: string, materialId: string): Promise<void> {
    await this.request(`/customers/${customerId}/materials/${materialId}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Invoice API
  // --------------------------------------------------------------------------

  async getInvoices(): Promise<Invoice[]> {
    return this.request<Invoice[]>('/invoices');
  }

  async getInvoice(id: string): Promise<Invoice> {
    return this.request<Invoice>(`/invoices/${id}`);
  }

  async createInvoice(invoice: Omit<Invoice, 'id' | 'createdAt'>): Promise<Invoice> {
    return this.request<Invoice>('/invoices', {
      method: 'POST',
      body: JSON.stringify(withExplicitGlobalDiscount(invoice)),
    });
  }

  async updateInvoice(id: string, invoice: Partial<Invoice>): Promise<Invoice> {
    return this.request<Invoice>(`/invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(withExplicitGlobalDiscount(invoice)),
    });
  }

  async deleteInvoice(id: string): Promise<void> {
    await this.request(`/invoices/${id}`, { method: 'DELETE' });
  }

  /** Storno; mit `replacementInvoiceId` werden Aufträge/Angebot auf diesen Entwurf umgehängt. */
  async cancelInvoice(
    id: string,
    data: { reason: string; releaseSources: boolean; replacementInvoiceId?: string }
  ): Promise<{ original: Invoice; cancellation: Invoice }> {
    return this.request(`/invoices/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // --------------------------------------------------------------------------
  // Belegarchiv API
  // --------------------------------------------------------------------------

  async archiveDocument(data: {
    documentType: ArchiveDocumentType;
    documentId: string;
    format: ArchiveFormat;
    filename: string;
    content: string;
    source: ArchiveSource;
    reminderStage?: 1 | 2 | 3;
  }): Promise<{ id: string; created: boolean }> {
    return this.request('/archive', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getArchive(params: { documentType?: ArchiveDocumentType; documentId?: string } = {}): Promise<ArchiveEntry[]> {
    const queryParams = new URLSearchParams();
    if (params.documentType) queryParams.append('documentType', params.documentType);
    if (params.documentId) queryParams.append('documentId', params.documentId);
    return this.request<ArchiveEntry[]>(`/archive?${queryParams}`);
  }

  async getArchiveMissing(): Promise<{ invoices: string[]; quotes: string[] }> {
    return this.request('/archive/missing');
  }

  archiveDownloadUrl(id: string): string {
    return `${this.baseUrl}/archive/${encodeURIComponent(id)}/download`;
  }

  /** Archiv-Export (ZIP, nur Admins); `from`/`to` als JJJJ-MM-TT, optional. */
  async downloadArchiveExport(params: { from?: string; to?: string } = {}): Promise<void> {
    const queryParams = new URLSearchParams();
    if (params.from) queryParams.append('from', params.from);
    if (params.to) queryParams.append('to', params.to);
    const response = await fetch(`${this.baseUrl}/archive/export?${queryParams}`, { credentials: 'same-origin' });
    await handleAuthStatus(response);
    if (!response.ok) {
      const errorData: ErrorBody = await response.json().catch(() => ({}));
      throw new Error(errorData.error || 'Fehler beim Archiv-Export');
    }
    const disposition = response.headers.get('Content-Disposition') ?? '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/);
    const filename = match ? decodeURIComponent(match[1]) : 'openbills-archiv.zip';

    const blob = await response.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(downloadUrl);
  }

  // --------------------------------------------------------------------------
  // Quote API
  // --------------------------------------------------------------------------

  async getQuotes(): Promise<Quote[]> {
    return this.request<Quote[]>('/quotes');
  }

  async getQuote(id: string): Promise<Quote> {
    return this.request<Quote>(`/quotes/${id}`);
  }

  async createQuote(quote: Omit<Quote, 'id' | 'createdAt'>): Promise<Quote> {
    return this.request<Quote>('/quotes', {
      method: 'POST',
      body: JSON.stringify(withExplicitGlobalDiscount(quote)),
    });
  }

  async updateQuote(id: string, quote: Partial<Quote>): Promise<Quote> {
    return this.request<Quote>(`/quotes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(withExplicitGlobalDiscount(quote)),
    });
  }

  async deleteQuote(id: string): Promise<void> {
    await this.request(`/quotes/${id}`, { method: 'DELETE' });
  }

  async convertQuoteToInvoice(id: string): Promise<Invoice> {
    return this.request<Invoice>(`/quotes/${id}/convert-to-invoice`, { method: 'POST' });
  }

  async convertQuoteToJob(id: string): Promise<JobEntry> {
    return this.request<JobEntry>(`/quotes/${id}/convert-to-job`, { method: 'POST' });
  }

  async sendQuoteEmail(
    quoteId: string,
    customerEmails: string[],
    customText?: string,
    attachments?: EmailAttachment[],
    pdfBuffer?: string
  ): Promise<MailSendResult> {
    return this.request(`/quotes/${quoteId}/send-email`, {
      method: 'POST',
      body: JSON.stringify({
        customerEmails,
        customText,
        attachments: attachments || [],
        pdfBuffer,
      }),
    });
  }

  // --------------------------------------------------------------------------
  // Company API
  // --------------------------------------------------------------------------

  async getCompany(): Promise<Company> {
    return this.request<Company>('/company');
  }

  async updateCompany(company: Partial<Company>): Promise<Company> {
    return this.request<Company>('/company', {
      method: 'PUT',
      body: JSON.stringify(company),
    });
  }

  async updateInvoiceTemplates(invoiceTemplates: InvoiceTemplate[]): Promise<InvoiceTemplate[]> {
    return this.request<InvoiceTemplate[]>('/invoice-templates', {
      method: 'PUT',
      body: JSON.stringify({ invoiceTemplates }),
    });
  }

  // --------------------------------------------------------------------------
  // Material Templates API
  // --------------------------------------------------------------------------

  async getMaterialTemplates(): Promise<MaterialTemplate[]> {
    return this.request<MaterialTemplate[]>('/material-templates');
  }

  async createMaterialTemplate(template: Omit<MaterialTemplate, 'id' | 'createdAt' | 'updatedAt'>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>('/material-templates', {
      method: 'POST',
      body: JSON.stringify(template),
    });
  }

  async updateMaterialTemplate(id: string, template: Partial<MaterialTemplate>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>(`/material-templates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(template),
    });
  }

  async deleteMaterialTemplate(id: string): Promise<void> {
    await this.request(`/material-templates/${id}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Hourly Rates API
  // --------------------------------------------------------------------------

  async getHourlyRates(): Promise<HourlyRate[]> {
    return this.request<HourlyRate[]>('/hourly-rates');
  }

  async createHourlyRate(rate: Omit<HourlyRate, 'id' | 'createdAt' | 'updatedAt'>): Promise<HourlyRate> {
    return this.request<HourlyRate>('/hourly-rates', {
      method: 'POST',
      body: JSON.stringify(rate),
    });
  }

  async updateHourlyRate(id: string, rate: Partial<HourlyRate>): Promise<HourlyRate> {
    return this.request<HourlyRate>(`/hourly-rates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(rate),
    });
  }

  async deleteHourlyRate(id: string): Promise<void> {
    await this.request(`/hourly-rates/${id}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Job Entry API
  // --------------------------------------------------------------------------

  async getJobEntries(): Promise<JobEntry[]> {
    return this.request<JobEntry[]>('/jobs');
  }

  async getJobEntry(id: string): Promise<JobEntry> {
    return this.request<JobEntry>(`/jobs/${id}`);
  }

  async createJobEntry(job: Omit<JobEntry, 'id' | 'createdAt' | 'updatedAt'>): Promise<JobEntry> {
    return this.request<JobEntry>('/jobs', {
      method: 'POST',
      body: JSON.stringify(withExplicitGlobalDiscount(job)),
    });
  }

  async updateJobEntry(id: string, job: Partial<JobEntry>): Promise<JobEntry> {
    return this.request<JobEntry>(`/jobs/${id}`, {
      method: 'PUT',
      body: JSON.stringify(withExplicitGlobalDiscount(job)),
    });
  }

  async deleteJobEntry(id: string): Promise<void> {
    await this.request(`/jobs/${id}`, { method: 'DELETE' });
  }

  async deleteJobEntries(ids: string[]): Promise<void> {
    await this.request('/jobs', {
      method: 'DELETE',
      body: JSON.stringify({ ids }),
    });
  }

  async addJobSignature(id: string, signatureData: string, customerName: string): Promise<{ message: string; job: JobEntry }> {
    return this.request<{ message: string; job: JobEntry }>(`/jobs/${id}/signature`, {
      method: 'POST',
      body: JSON.stringify({ signatureData, customerName }),
    });
  }

  // --------------------------------------------------------------------------
  // Email API
  // --------------------------------------------------------------------------

  async testEmailConnection(): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>('/email/test');
  }

  async sendInvoiceEmail(
    customerEmail: string,
    invoicePDF: string,
    invoiceData: Invoice,
    format: 'zugferd' | 'xrechnung' = 'zugferd',
    customText?: string,
    attachments?: EmailAttachment[]
  ): Promise<MailSendResult> {
    return this.request('/email/send-invoice', {
      method: 'POST',
      body: JSON.stringify({
        customerEmail,
        invoicePDF,
        invoiceData,
        format,
        customText,
        attachments,
      }),
    });
  }

  async sendInvoiceEmailMultiFormat(
    customerEmails: string[],
    invoiceFormats: { format: 'zugferd' | 'xrechnung'; content: string }[],
    invoiceData: Invoice,
    customText?: string,
    attachments?: EmailAttachment[]
  ): Promise<MailSendResult> {
    return this.request('/email/send-invoice-multi', {
      method: 'POST',
      body: JSON.stringify({
        customerEmails,
        invoiceFormats,
        invoiceData,
        customText,
        attachments,
      }),
    });
  }

  async sendAttachmentsEmail(
    customerEmails: string[],
    invoiceData: Invoice,
    attachments: EmailAttachment[]
  ): Promise<MailSendResult> {
    return this.request('/email/send-attachments', {
      method: 'POST',
      body: JSON.stringify({ customerEmails, invoiceData, attachments }),
    });
  }

  async sendReminderEmail(
    invoiceId: string,
    stage: number,
    customerEmails: string[],
    reminderPDF: string,
    invoiceData: Invoice,
    fee: number,
    customText?: string,
    additionalAttachments?: EmailAttachment[]
  ): Promise<MailSendResult> {
    return this.request('/email/send-reminder', {
      method: 'POST',
      body: JSON.stringify({
        invoiceId,
        stage,
        customerEmails,
        reminderPDF,
        invoiceData,
        fee,
        customText,
        additionalAttachments,
      }),
    });
  }

  // --------------------------------------------------------------------------
  // Email Management API
  // --------------------------------------------------------------------------

  async getEmailHistory(params: { page?: number; limit?: number; filter?: string; search?: string } = {}) {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.append('page', params.page.toString());
    if (params.limit) queryParams.append('limit', params.limit.toString());
    if (params.filter) queryParams.append('filter', params.filter);
    if (params.search) queryParams.append('search', params.search);

    return this.request(`/email-management/history?${queryParams}`);
  }

  async getEmailDetails(id: string) {
    return this.request(`/email-management/history/${id}`);
  }

  async getEmailStatistics() {
    return this.request('/email-management/statistics');
  }

  async getSmtpSettings() {
    return this.request('/email-management/smtp-settings');
  }

  async saveSmtpSettings(settings: Record<string, unknown>) {
    return this.request('/email-management/smtp-settings', {
      method: 'POST',
      body: JSON.stringify(settings),
    });
  }

  async testSmtpConnection(useDatabaseSettings = true, settings: Record<string, unknown> | null = null) {
    return this.request('/email-management/test-smtp', {
      method: 'POST',
      body: JSON.stringify({
        use_database_settings: useDatabaseSettings,
        settings,
      }),
    });
  }

  async sendTestEmail(recipient: string, subject?: string, message?: string) {
    return this.request('/email-management/send-test-email', {
      method: 'POST',
      body: JSON.stringify({
        recipient_email: recipient,
        custom_subject: subject,
        custom_message: message,
      }),
    });
  }

  // --------------------------------------------------------------------------
  // Yearly Invoice Start Numbers API
  // --------------------------------------------------------------------------

  async getYearlyInvoiceStartNumbers(): Promise<YearlyInvoiceStartNumber[]> {
    return this.request<YearlyInvoiceStartNumber[]>('/yearly-invoice-start-numbers');
  }

  async createOrUpdateYearlyInvoiceStartNumber(year: number, startNumber: number): Promise<YearlyInvoiceStartNumber> {
    return this.request<YearlyInvoiceStartNumber>('/yearly-invoice-start-numbers', {
      method: 'POST',
      body: JSON.stringify({ year, startNumber }),
    });
  }

  async deleteYearlyInvoiceStartNumber(year: number): Promise<void> {
    await this.request(`/yearly-invoice-start-numbers/${year}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Backup API
  // --------------------------------------------------------------------------

  async deleteBackup(filename: string): Promise<{ success: boolean; message: string }> {
    return this.request(`/backup/delete/${filename}`, { method: 'DELETE' });
  }

  async createZipBackup(passphrase: string, includeArchive = false): Promise<{
    success: boolean;
    message: string;
    filename: string;
    timestamp: string;
    size: number;
    tableCount: number;
    totalRecords: number;
  }> {
    return this.request('/backup/create-zip', {
      method: 'POST',
      body: JSON.stringify({ passphrase, includeArchive }),
    });
  }

  async getBackupSizeEstimate(): Promise<{ baseBytes: number; archiveBytes: number }> {
    return this.request('/backup/size-estimate');
  }

  async downloadZipBackup(filename: string): Promise<void> {
    await this.downloadFile(`${this.baseUrl}/backup/download-zip/${filename}`, filename);
  }

  async restoreZipBackup(file: File, passphrase: string): Promise<{
    success: boolean;
    message: string;
    restoredTables: number;
    restoredRecords: number;
    timestamp: string;
  }> {
    const formData = new FormData();
    // Passwort vor der Datei, damit es beim Upload-Parsing schon vorliegt
    formData.append('passphrase', passphrase);
    formData.append('backupFile', file);

    const response = await fetch(`${this.baseUrl}/backup/restore-zip`, {
      method: 'POST',
      body: formData,
    });
    await handleAuthStatus(response);

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: 'Network error' }));
      throw new Error(errorData.message || `HTTP error! status: ${response.status}`);
    }

    return response.json();
  }

  async listAllBackups(): Promise<{
    success: boolean;
    zipBackups: BackupInfo[];
  }> {
    return this.request('/backup/list-all');
  }

  // --------------------------------------------------------------------------
  // Reporting API
  // --------------------------------------------------------------------------

  async getInvoiceJournal(params: { startDate?: string; endDate?: string; customerId?: string } = {}): Promise<InvoiceJournalResponse> {
    const queryParams = new URLSearchParams();
    if (params.startDate) queryParams.append('startDate', params.startDate);
    if (params.endDate) queryParams.append('endDate', params.endDate);
    if (params.customerId) queryParams.append('customerId', params.customerId);

    return this.request<InvoiceJournalResponse>(`/reporting/invoice-journal?${queryParams}`);
  }

  async generateInvoiceJournalPDF(params: {
    startDate?: string;
    endDate?: string;
    customerId?: string;
    title?: string;
  } = {}): Promise<void> {
    const response = await fetch(`${this.baseUrl}/reporting/invoice-journal/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    await handleAuthStatus(response);

    if (!response.ok) {
      throw new Error('Fehler beim Generieren des Rechnungsjournal-PDFs');
    }

    const blob = await response.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;

    // Generate filename with date range if provided
    let filename = 'rechnungsjournal';
    if (params.startDate && params.endDate) {
      filename += `_${params.startDate}_bis_${params.endDate}`;
    } else if (params.startDate) {
      filename += `_ab_${params.startDate}`;
    } else if (params.endDate) {
      filename += `_bis_${params.endDate}`;
    }
    filename += `_${new Date().toISOString().split('T')[0]}.pdf`;

    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(downloadUrl);
  }

  async getReportingStatistics(year?: number): Promise<ReportingStatistics> {
    const queryParams = new URLSearchParams();
    if (year) queryParams.append('year', year.toString());

    return this.request<ReportingStatistics>(`/reporting/statistics?${queryParams}`);
  }

  // --------------------------------------------------------------------------
  // Reminder API
  // --------------------------------------------------------------------------

  async getEligibleReminders(): Promise<ReminderEligibility[]> {
    return this.request<ReminderEligibility[]>('/reminders/eligible');
  }

  async sendReminder(invoiceId: string, stage: number, updateStatus = true): Promise<{ success: boolean; message: string; invoiceId: string }> {
    return this.request(`/reminders/send/${invoiceId}`, {
      method: 'POST',
      body: JSON.stringify({ stage, updateStatus }),
    });
  }

  async getReminderHistory(): Promise<Invoice[]> {
    return this.request<Invoice[]>('/reminders/history');
  }

  // --------------------------------------------------------------------------
  // Plan API
  // --------------------------------------------------------------------------

  async getPlan(): Promise<PlanInfo> {
    return this.request<PlanInfo>('/plan');
  }

  // --------------------------------------------------------------------------
  // Auth API
  // --------------------------------------------------------------------------

  async getDemoInfo(): Promise<DemoInfo> {
    return this.request<DemoInfo>('/demo', { skipAuthEvent: true, skipErrorLogging: true });
  }

  async getPasswordPolicy(): Promise<{ minLength: number; maxLength: number }> {
    return this.request('/auth/password-policy', { skipAuthEvent: true, skipErrorLogging: true });
  }

  async login(email: string, password: string): Promise<{ mfaRequired?: boolean; user?: AuthUser }> {
    return this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
      skipAuthEvent: true,
    });
  }

  async loginTotp(code: string): Promise<{ user: AuthUser }> {
    return this.request('/auth/login/totp', {
      method: 'POST',
      body: JSON.stringify({ code }),
      skipAuthEvent: true,
    });
  }

  async logout(): Promise<void> {
    await this.request<void>('/auth/logout', { method: 'POST', skipAuthEvent: true });
  }

  async getMe(): Promise<{ user: AuthUser }> {
    return this.request('/auth/me', { skipAuthEvent: true, skipErrorLogging: true });
  }

  async setOnboardingCompleted(completed: boolean): Promise<{ user: AuthUser }> {
    return this.request('/auth/onboarding', { method: 'POST', body: JSON.stringify({ completed }) });
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await this.request<void>('/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }

  async getSetupStatus(token: string): Promise<{ status: TokenStatus }> {
    return this.request(`/auth/setup/${encodeURIComponent(token)}`);
  }

  async completeSetup(data: { token: string; name: string; email: string; password: string }): Promise<{ user: AuthUser }> {
    return this.request('/auth/setup', { method: 'POST', body: JSON.stringify(data) });
  }

  async getQuoteResponse(token: string): Promise<QuoteResponseView> {
    return this.request(`/quote-response/${encodeURIComponent(token)}`, { skipAuthEvent: true });
  }

  async submitQuoteResponse(
    token: string,
    data: { decision: QuoteDecision; name: string; comment?: string; acceptTerms?: boolean }
  ): Promise<{ status: 'answered'; decision: QuoteDecision }> {
    return this.request(`/quote-response/${encodeURIComponent(token)}`, {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuthEvent: true,
    });
  }

  async getInvite(token: string): Promise<{ status: TokenStatus; email?: string; role?: AuthRole }> {
    return this.request(`/auth/invite/${encodeURIComponent(token)}`);
  }

  async acceptInvite(token: string, data: { name: string; password: string }): Promise<{ user: AuthUser }> {
    return this.request(`/auth/invite/${encodeURIComponent(token)}`, { method: 'POST', body: JSON.stringify(data) });
  }

  async requestPasswordReset(email: string): Promise<{ ok: boolean; hosted?: boolean }> {
    return this.request('/auth/password-reset/request', { method: 'POST', body: JSON.stringify({ email }) });
  }

  async getResetStatus(token: string): Promise<{ status: TokenStatus }> {
    return this.request(`/auth/password-reset/${encodeURIComponent(token)}`);
  }

  async resetPassword(token: string, password: string): Promise<void> {
    await this.request<void>(`/auth/password-reset/${encodeURIComponent(token)}`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  }

  async totpSetup(password: string): Promise<{ secret: string; otpauthUri: string }> {
    return this.request('/auth/totp/setup', { method: 'POST', body: JSON.stringify({ password }) });
  }

  async totpEnable(code: string): Promise<{ recoveryCodes: string[] }> {
    return this.request('/auth/totp/enable', { method: 'POST', body: JSON.stringify({ code }) });
  }

  async totpDisable(password: string, code: string): Promise<void> {
    await this.request<void>('/auth/totp/disable', { method: 'POST', body: JSON.stringify({ password, code }) });
  }

  // --------------------------------------------------------------------------
  // Users API (Admin)
  // --------------------------------------------------------------------------

  async getUsers(): Promise<{ users: AuthUser[]; operator: { active: boolean; lastLoginAt: string | null } }> {
    return this.request('/users');
  }

  async inviteUser(email: string, role: AuthRole): Promise<{ link: string; emailed: boolean }> {
    return this.request('/users/invite', { method: 'POST', body: JSON.stringify({ email, role }) });
  }

  async updateUser(id: number, changes: { name?: string; role?: AuthRole; isActive?: boolean }): Promise<{ user: AuthUser }> {
    return this.request(`/users/${id}`, { method: 'PUT', body: JSON.stringify(changes) });
  }

  async createResetLink(id: number): Promise<{ link: string }> {
    return this.request(`/users/${id}/password-reset-link`, { method: 'POST' });
  }

  async resetUserTotp(id: number): Promise<void> {
    await this.request<void>(`/users/${id}/totp/reset`, { method: 'POST' });
  }

  async revokeUserSessions(id: number): Promise<void> {
    await this.request<void>(`/users/${id}/sessions`, { method: 'DELETE' });
  }

  async unlockUser(id: number): Promise<void> {
    await this.request<void>(`/users/${id}/unlock`, { method: 'POST' });
  }

  // --------------------------------------------------------------------------
  // Audit-Log API (Admin)
  // --------------------------------------------------------------------------

  private auditLogQuery(filters: AuditLogFilters): URLSearchParams {
    const params = new URLSearchParams();
    if (filters.from) params.append('from', filters.from);
    if (filters.to) params.append('to', filters.to);
    if (filters.userId) params.append('userId', filters.userId);
    if (filters.action) params.append('action', filters.action);
    if (filters.page) params.append('page', String(filters.page));
    return params;
  }

  async getAuditLog(filters: AuditLogFilters = {}): Promise<AuditLogPage> {
    return this.request<AuditLogPage>(`/audit-log?${this.auditLogQuery(filters)}`);
  }

  auditLogCsvUrl(filters: AuditLogFilters = {}): string {
    const params = this.auditLogQuery({ ...filters, page: undefined });
    params.append('format', 'csv');
    return `${this.baseUrl}/audit-log?${params}`;
  }
}

export const apiService = new ApiService();
