import { createAdmin } from './api'
import { verifyAccess } from './auth'

export default createAdmin(verifyAccess)
