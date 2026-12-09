import { env } from 'cloudflare:workers'
import type { SiteMetadata } from '../../../packages/shared/config'

export const siteEnv: PublicBindings & SiteMetadata = env
