import { normalizeMajorCurrencyAmount } from "@exportshop/tenant-config"

/**
 * T-603: Avalara AvaTax Address-Level Tax Calculation & Commit Adapter.
 * Supports SalesOrder quote calculation, idempotent SalesInvoice commit
 * (keyed by orderId), and voidTransaction on order cancellation.
 */

export interface AvalaraConfig {
  accountId: string
  licenseKey: string
  companyCode: string
  /** Sandbox: https://sandbox-rest.avatax.com | Production: https://rest.avatax.com */
  baseUrl?: string
  fetchImpl?: typeof fetch
}

export interface AvalaraTaxAddress {
  line1: string
  city: string
  region?: string
  postalCode: string
  country: string
}

export interface AvalaraTaxLineInput {
  lineId: string
  sku?: string
  quantity: number
  amount: number
  taxCode?: string
}

export interface AvalaraTaxCalculationInput {
  documentCode: string
  customerCode: string
  currency: string
  shipFrom: AvalaraTaxAddress
  shipTo: AvalaraTaxAddress
  lines: readonly AvalaraTaxLineInput[]
  commit?: boolean
  date?: string
}

export interface AvalaraTaxCalculationResult {
  transactionCode: string
  currency: string
  totalTax: number
  lines: Array<{
    lineId: string
    tax: number
    rate: number
  }>
}

export class AvalaraTaxClient {
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch
  private readonly authHeader: string

  constructor(private readonly config: AvalaraConfig) {
    this.baseUrl = (
      config.baseUrl ?? "https://sandbox-rest.avatax.com"
    ).replace(/\/+$/, "")
    this.fetchFn = config.fetchImpl ?? fetch
    this.authHeader =
      "Basic " +
      Buffer.from(`${config.accountId}:${config.licenseKey}`, "utf8").toString(
        "base64"
      )
  }

  async calculateAddressTax(
    input: AvalaraTaxCalculationInput
  ): Promise<AvalaraTaxCalculationResult> {
    const currency = input.currency.toUpperCase()
    const type = input.commit ? "SalesInvoice" : "SalesOrder"

    const res = await this.fetchFn(
      `${this.baseUrl}/api/v2/transactions/createoradjust`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: this.authHeader,
        },
        body: JSON.stringify({
          createTransactionModel: {
            companyCode: this.config.companyCode,
            code: input.documentCode,
            type,
            date: input.date ?? new Date().toISOString().slice(0, 10),
            customerCode: input.customerCode,
            currencyCode: currency,
            commit: Boolean(input.commit),
            addresses: {
              shipFrom: input.shipFrom,
              shipTo: input.shipTo,
            },
            lines: input.lines.map((line) => ({
              number: line.lineId,
              itemCode: line.sku,
              quantity: line.quantity,
              amount: normalizeMajorCurrencyAmount(line.amount, currency),
              ...(line.taxCode ? { taxCode: line.taxCode } : {}),
            })),
          },
        }),
      }
    )

    if (!res.ok) {
      const text = await res.text().catch(() => "")
      throw new Error(`Avalara AvaTax error (${res.status}): ${text}`)
    }

    const data = (await res.json()) as {
      code?: string
      totalTax?: number
      lines?: Array<{ lineNumber?: string; tax?: number; taxCalculated?: number; rate?: number }>
    }

    const totalTax = normalizeMajorCurrencyAmount(
      Number(data.totalTax ?? 0),
      currency
    )
    const lines = (data.lines ?? []).map((line) => ({
      lineId: String(line.lineNumber ?? ""),
      tax: normalizeMajorCurrencyAmount(
        Number(line.tax ?? line.taxCalculated ?? 0),
        currency
      ),
      rate: Number(line.rate ?? 0),
    }))

    return {
      transactionCode: data.code ?? input.documentCode,
      currency,
      totalTax,
      lines,
    }
  }

  async voidTransaction(documentCode: string): Promise<{ voided: boolean }> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/v2/companies/${encodeURIComponent(this.config.companyCode)}/transactions/${encodeURIComponent(documentCode)}/void`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: this.authHeader,
        },
        body: JSON.stringify({ code: "DocVoided" }),
      }
    )
    if (!res.ok) {
      throw new Error(`Avalara voidTransaction failed (${res.status})`)
    }
    return { voided: true }
  }
}
