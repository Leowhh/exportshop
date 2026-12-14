import type {
  EmailContent,
  EmailProvider,
  EmailSendContext,
  EmailSendResult,
} from "./types.js"

export interface RecordedEmail {
  message: EmailContent
  context: EmailSendContext
}

/**
 * Test/local-development transport. It never opens a network connection and
 * never delivers email. Outbox `sent` means "recorded by this transport", not
 * accepted by a real email provider.
 */
export class RecordingEmailProvider implements EmailProvider {
  public readonly name = "recording-test"
  public readonly messages: RecordedEmail[] = []

  async send(
    message: EmailContent,
    context: EmailSendContext = {}
  ): Promise<EmailSendResult> {
    this.messages.push({
      message: structuredClone(message),
      context: { ...context },
    })
    return {
      provider: this.name,
      accepted: true,
      providerMessageId: null,
    }
  }
}
