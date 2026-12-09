import { getDocumentLoader, type DocumentLoader } from '@fedify/fedify'

const preload = getDocumentLoader()
const knownContexts = new Set([
  'https://www.w3.org/ns/activitystreams', 'https://w3id.org/security/v1',
  'https://w3id.org/security/data-integrity/v1', 'https://w3id.org/security/data-integrity/v2',
  'https://www.w3.org/ns/did/v1', 'https://www.w3.org/ns/cid/v1', 'https://w3id.org/security/multikey/v1',
  'https://w3id.org/fep/ef61', 'https://w3id.org/fep/7aa9', 'https://w3id.org/fep/6757',
  'https://w3id.org/fep/22cd', 'https://purl.archive.org/socialweb/webfinger', 'http://schema.org/',
  'https://gotosocial.org/ns', 'https://w3id.org/identity/v1', 'https://w3id.org/fep/5711',
  'https://join-lemmy.org/context.json', 'http://joinmastodon.org/ns', 'https://purl.archive.org/miscellany',
])

export const fixtureContextLoader: DocumentLoader = async (url, options) => {
  if (!knownContexts.has(url)) throw new Error('Fixture context unavailable')
  return preload(url, options)
}
