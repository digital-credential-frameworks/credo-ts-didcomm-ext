<p align="center">
  <br />
  <img
    alt="Credo logo"
    src="https://github.com/openwallet-foundation/credo-ts/blob/c7886cb8377ceb8ee4efe8d264211e561a75072d/images/credo-logo.png"
    height="250px"
  />
</p>
<h1 align="center"><b>Credo extension for DIDComm DIF Presentation Exchange</b></h1>
<p align="center">
  <a
    href="https://raw.githubusercontent.com/openwallet-foundation/credo-ts-didcomm-ext/main/LICENSE"
    ><img
      alt="License"
      src="https://img.shields.io/badge/License-Apache%202.0-blue.svg"
  /></a>
  <a href="https://www.typescriptlang.org/"
    ><img
      alt="typescript"
      src="https://img.shields.io/badge/%3C%2F%3E-TypeScript-%230074c1.svg"
  /></a>
  <a href="https://www.npmjs.com/package/@credo-ts/didcomm-presentation-exchange"
    ><img
      alt="@credo-ts/didcomm-presentation-exchange version"
      src="https://img.shields.io/npm/v/@credo-ts/didcomm-presentation-exchange"
  /></a>
</p>
<br />

## Overview

The **DIDComm Presentation Exchange** extension for [Credo](https://github.com/openwallet-foundation/credo-ts.git) adds the [DIF Presentation Exchange](https://identity.foundation/presentation-exchange/) proof format to the DIDComm Present Proof v2 protocol, as described in [Aries RFC 0510](https://github.com/decentralized-identity/aries-rfcs/blob/main/features/0510-dif-pres-exch-attach/README.md). Credo's built-in query mechanism is DCQL. Use it to exchange proofs with agents that request or present with Presentation Exchange.

## Installation

```bash
npm install @credo-ts/didcomm-presentation-exchange
```

It requires `@credo-ts/core` and `@credo-ts/didcomm` 0.8 or later, and `@credo-ts/anoncreds` if you use AnonCreds credentials.

## Support

This package is maintained by the Credo maintainers for security fixes, interoperability fixes and Credo compatibility. It gets no new Presentation Exchange features.

It creates and verifies one `ldp_vp` or `jwt_vp` presentation of W3C credentials, with the presentation submission inside it. It does not present SD-JWT VC credentials, and it does not check `credentialStatus`.

## Usage

Register the proof format in the proof protocol. The package needs no module.

```ts
import { DidCommModule, DidCommProofV2Protocol } from '@credo-ts/didcomm'
import { DidCommDifPresentationExchangeProofFormatService } from '@credo-ts/didcomm-presentation-exchange'

const modules = {
  didcomm: new DidCommModule({
    proofs: {
      proofProtocols: [
        new DidCommProofV2Protocol({
          proofFormats: [new DidCommDifPresentationExchangeProofFormatService()],
        }),
      ],
    },
  }),
}
```

### JSON-LD context

An `ldp_vp` presentation uses the Presentation Exchange submission context, `https://identity.foundation/presentation-exchange/submission/v1`, which Credo does not bundle. Add the package's copy to the document loader of the `JsonLdModule`, so Credo doesn't fetch the context over the network when it signs or verifies a presentation, and doesn't depend on what the remote server returns:

```ts
import { defaultDocumentLoader, JsonLdModule } from '@credo-ts/core'
import { presentationExchangeContexts } from '@credo-ts/didcomm-presentation-exchange'

const modules = {
  jsonLd: new JsonLdModule({
    documentLoader: (agentContext) => defaultDocumentLoader(agentContext, presentationExchangeContexts),
  }),
}
```

This is required if you set `disableRemoteDocuments`. Without it, Credo is unable to fetch the context from the network and presentation will fail.

### AnonCreds

Presenting AnonCreds credentials as W3C presentations is opt-in. Pass the service from the `anoncreds` entry as the `anonCreds` option, and register the `AnonCredsModule` of `@credo-ts/anoncreds`:

```ts
import { AnonCredsW3cCredentialService } from '@credo-ts/didcomm-presentation-exchange/anoncreds'

new DidCommDifPresentationExchangeProofFormatService({ anonCreds: new AnonCredsW3cCredentialService() })
```

Without the option, stored AnonCreds credentials are not offered for a presentation definition, and a presentation of them is rejected. The AnonCreds proof format (RFC 0771) of `@credo-ts/anoncreds` presents AnonCreds credentials either way.
