export type EmailAdapterErrorCode =
  | "EMAIL_CONFIGURATION_ERROR"
  | "EMAIL_PAYLOAD_ERROR"
  | "EMAIL_PROVIDER_ERROR"
  | "EMAIL_UNKNOWN_TOPIC"

export class EmailAdapterError extends Error {
  public readonly code: EmailAdapterErrorCode

  constructor(
    code: EmailAdapterErrorCode,
    message: string,
    options: { name?: string } = {}
  ) {
    super(message)
    this.name = options.name ?? "EmailAdapterError"
    this.code = code
  }
}

export class EmailConfigurationError extends EmailAdapterError {
  constructor(message: string) {
    super("EMAIL_CONFIGURATION_ERROR", message, {
      name: "EmailConfigurationError",
    })
  }
}

export class EmailPayloadError extends EmailAdapterError {
  public readonly field: string

  constructor(field: string, requirement: string) {
    super(
      "EMAIL_PAYLOAD_ERROR",
      `Invalid email payload field "${field}": ${requirement}`,
      { name: "EmailPayloadError" }
    )
    this.field = field
  }
}

export class UnsupportedEmailTopicError extends EmailAdapterError {
  public readonly topic: string

  constructor(topic: string) {
    super(
      "EMAIL_UNKNOWN_TOPIC",
      `Unsupported email Outbox topic "${topic}".`,
      { name: "UnsupportedEmailTopicError" }
    )
    this.topic = topic
  }
}

export class EmailProviderError extends EmailAdapterError {
  public readonly provider: string
  public readonly statusCode: number | null
  public readonly retryable: boolean

  constructor(options: {
    provider: string
    message: string
    statusCode?: number | null
    retryable?: boolean
  }) {
    super("EMAIL_PROVIDER_ERROR", options.message, {
      name: "EmailProviderError",
    })
    this.provider = options.provider
    this.statusCode = options.statusCode ?? null
    this.retryable = options.retryable ?? false
  }
}
