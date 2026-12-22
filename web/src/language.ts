import { Atom } from "@effect-atom/atom-react"

/** Set at startup when the saved language couldn't be read; the window then follows the system language. */
export const languageReadError = Atom.keepAlive(Atom.make<string | null>(null))
