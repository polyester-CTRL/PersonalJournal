import { createLocalJWKSet, type JWK } from 'jose'
import { createAdmin } from '../../apps/worker-admin/api'
import { verifyAccessWithKey, type AdminEnv } from '../../apps/worker-admin/auth'

interface TestEnv extends AdminEnv { TEST_JWK: JWK; TEST_PREVIEW_TOKEN?: string }

export default {
  fetch(request: Request, env: TestEnv, execution: ExecutionContext) {
    const localOrigin = new URL(request.url).origin
    const cookie = request.headers.get('Cookie')?.match(/(?:^|;\s*)fixture_access=([^;]+)/)?.[1]
    const headers = new Headers(request.headers)
    const localToken = cookie ?? env.TEST_PREVIEW_TOKEN
    if (localToken && !headers.has('Cf-Access-Jwt-Assertion')) headers.set('Cf-Access-Jwt-Assertion', localToken)
    const app = createAdmin((req, bindings) => verifyAccessWithKey(req, bindings, createLocalJWKSet({ keys: [env.TEST_JWK] })))
    return app.fetch(new Request(request, { headers }), { ...env, ADMIN_ORIGIN: localOrigin }, execution)
  },
}
