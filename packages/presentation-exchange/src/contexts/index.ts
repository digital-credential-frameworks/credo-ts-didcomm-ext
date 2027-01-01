import { PRESENTATION_SUBMISSION } from './submission'

// Pass as the additionalContexts of defaultDocumentLoader, so the submission context is never fetched remotely
export const presentationExchangeContexts = {
  'https://identity.foundation/presentation-exchange/submission/v1': PRESENTATION_SUBMISSION,
}
