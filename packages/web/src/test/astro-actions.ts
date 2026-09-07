import { vi, type Mock } from "vitest"
const action = (): { orThrow: Mock } => ({ orThrow: vi.fn() })
export const actions = {
  session: action(),
  files: {
    list: action(),
    create: action(),
    rename: action(),
    duplicate: action(),
    trash: action(),
    restore: action(),
    restoreMany: action(),
    upload: action(),
    replace: action(),
    restoreVersion: action(),
  },
}
