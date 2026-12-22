import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Exit, Option } from "effect"
import { Result } from "@effect-atom/atom-react"
import { HuggingFaceAccessRequired, type HuggingFaceAccount, type HuggingFaceDeviceSignIn, type HuggingFaceSignInAttemptId } from "@magnitudedev/sdk"
import { DeviceCodePanel, HuggingFaceAccessActions, useHuggingFaceSignIn, visibleDeviceCode, type DeviceCode } from "./hugging-face"
import { candidateErrorNotice } from "./candidate-errors"
import { ErrorNotice } from "./error-notice"
import { downloadNotice } from "./model-error"

const fake = vi.hoisted(() => {
  const atoms = { account: { atom: "account" }, start: { atom: "start" }, startDevice: { atom: "startDevice" }, cancel: { atom: "cancel" }, signOut: { atom: "signOut" } }
  return {
    atoms,
    account: { current: undefined as unknown },
    client: { HuggingFace: { GetHuggingFaceAccount: () => atoms.account, StartHuggingFaceSignIn: atoms.start, StartHuggingFaceDeviceSignIn: atoms.startDevice, CancelHuggingFaceSignIn: atoms.cancel, SignOutOfHuggingFace: atoms.signOut } },
    setters: new Map<unknown, ReturnType<typeof vi.fn>>(),
    values: new Map<unknown, unknown>(),
    session: { clientWindow: { _tag: "None" } as unknown },
  }
})

vi.mock("@/session", () => ({ useSession: () => fake.session }))

vi.mock("@magnitudedev/client-common", async importOriginal => ({
  ...await importOriginal<typeof import("@magnitudedev/client-common")>(),
  useAgentClient: () => fake.client,
}))

vi.mock("@effect-atom/atom-react", async importOriginal => {
  const original = await importOriginal<typeof import("@effect-atom/atom-react")>()
  return {
    ...original,
    useAtomValue: (atom: unknown) => atom === fake.atoms.account ? { result: fake.account.current } : fake.values.get(atom) ?? original.Result.initial(),
    useAtomSet: (atom: unknown) => {
      const setter = fake.setters.get(atom) ?? vi.fn()
      fake.setters.set(atom, setter)
      return setter
    },
  }
})

const deviceStart = (verificationUriComplete: Option.Option<string>): HuggingFaceDeviceSignIn => ({
  attemptId: "attempt-1" as HuggingFaceSignInAttemptId,
  verificationUri: "https://hf.co/oauth/device",
  verificationUriComplete,
  userCode: "WXYZ-1234",
  expiresIn: 300,
  interval: 5,
})
const desktopWindow = () => { fake.session.clientWindow = Option.some({ platform: "darwin" }) }
const signedOut: HuggingFaceAccount = { _tag: "SignedOut", reason: Option.none() }
const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))
const panel = (code: DeviceCode) => renderToStaticMarkup(<DeviceCodePanel code={code} onCopy={() => Promise.resolve(true)} onOpen={() => {}} />)

afterEach(() => {
  fake.setters.clear()
  fake.values.clear()
  fake.session.clientWindow = Option.none()
  vi.unstubAllGlobals()
})

describe("Hugging Face device sign-in in a browser", () => {
  const withCode = (complete: Option.Option<string> = Option.none(), timestamp = Date.now()) =>
    fake.values.set(fake.atoms.startDevice, Result.success(deviceStart(complete), { timestamp }))
  it("starts a device sign-in without a desktop host and shows the code with Copy and the link", () => {
    const open = vi.fn()
    vi.stubGlobal("window", { open })
    useHuggingFaceSignIn().signIn()
    expect(fake.setters.get(fake.atoms.startDevice)).toHaveBeenCalledWith({})
    expect(fake.setters.get(fake.atoms.start)).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    withCode()
    const html = panel(Option.getOrThrow(useHuggingFaceSignIn().deviceCode))
    expect(html).toContain("Enter this code on Hugging Face")
    expect(html).toContain("WXYZ-1234")
    expect(html).toMatch(/<button[^>]*>.*Copy<\/button>/)
    expect(html).toMatch(/<button[^>]*>Open huggingface.co.*<\/button>/)
    expect(html).toContain("The code expires at")
  })
  it("copies the code and opens the verification page, preferring the link with the code filled in", async () => {
    const open = vi.fn()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal("window", { open, isSecureContext: true })
    vi.stubGlobal("navigator", { clipboard: { writeText } })
    withCode(Option.some("https://hf.co/oauth/device?user_code=WXYZ-1234"))
    const { copyCode, openVerification } = useHuggingFaceSignIn()
    await expect(copyCode()).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith("WXYZ-1234")
    openVerification()
    expect(open).toHaveBeenCalledWith("https://hf.co/oauth/device?user_code=WXYZ-1234", "_blank", "noopener,noreferrer")
    withCode()
    useHuggingFaceSignIn().openVerification()
    expect(open).toHaveBeenLastCalledWith("https://hf.co/oauth/device", "_blank", "noopener,noreferrer")
  })
  it("reports a copy the clipboard refused", async () => {
    vi.stubGlobal("window", { isSecureContext: true })
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new Error("denied")) } })
    vi.stubGlobal("document", { createElement: () => { throw new Error("no DOM") } })
    withCode()
    await expect(useHuggingFaceSignIn().copyCode()).resolves.toBe(false)
  })
  it("shows no code for another client's device sign-in or an expired code", () => {
    const device: HuggingFaceAccount = { _tag: "SigningIn", method: "Device" }
    expect(Option.isNone(useHuggingFaceSignIn().deviceCode)).toBe(true)
    const code: DeviceCode = { attemptId: "attempt-1" as HuggingFaceSignInAttemptId, userCode: "WXYZ-1234", verificationUrl: "https://hf.co/oauth/device", expiresAt: Date.now() - 1 }
    expect(Option.isNone(visibleDeviceCode(device, Option.some(code), Date.now()))).toBe(true)
    expect(Option.isSome(visibleDeviceCode(device, Option.some({ ...code, expiresAt: Date.now() + 60_000 }), Date.now()))).toBe(true)
  })
  it("hides a device code in the desktop app, which signs in through the browser", () => {
    desktopWindow()
    withCode()
    const code = useHuggingFaceSignIn().deviceCode
    expect(Option.isSome(code)).toBe(true)
    expect(Option.isNone(visibleDeviceCode({ _tag: "SigningIn", method: "Browser" }, code, Date.now()))).toBe(true)
  })
  it("starts a browser sign-in in the desktop app and opens its page", async () => {
    desktopWindow()
    const open = vi.fn()
    vi.stubGlobal("window", { open })
    fake.setters.set(fake.atoms.start, vi.fn(() => Promise.resolve(Exit.succeed({ authorizationUrl: "https://huggingface.co/oauth/authorize?state=x" }))))
    useHuggingFaceSignIn().signIn()
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("https://huggingface.co/oauth/authorize?state=x", "_blank", "noopener,noreferrer"))
    expect(fake.setters.get(fake.atoms.start)).toHaveBeenCalledWith({})
    expect(fake.setters.get(fake.atoms.startDevice)).not.toHaveBeenCalled()
  })
  it("opens nothing when the sign-in can't start", async () => {
    desktopWindow()
    const open = vi.fn()
    vi.stubGlobal("window", { open })
    const start = vi.fn(() => Promise.resolve(Exit.fail("failed")))
    fake.setters.set(fake.atoms.start, start)
    useHuggingFaceSignIn().signIn()
    await vi.waitFor(() => expect(start).toHaveBeenCalled())
    await Promise.resolve()
    expect(open).not.toHaveBeenCalled()
  })
})

describe("gated Hugging Face repositories", () => {
  const signIn = new HuggingFaceAccessRequired({ repository: "google/gemma-4-GGUF", access: "SignIn", message: "PRIVATE" })
  const terms = new HuggingFaceAccessRequired({ repository: "google/gemma-4-GGUF", access: "AcceptTerms", message: "PRIVATE" })
  const actions = (error: HuggingFaceAccessRequired, account: Option.Option<HuggingFaceAccount>) => renderToStaticMarkup(
    <ErrorNotice {...candidateErrorNotice(error)} actions={<HuggingFaceAccessActions error={error} account={account} starting={false} onSignIn={() => {}} onRetry={() => {}} />} />)
  it("asks a signed-out user to sign in, with Try again", () => {
    expect(candidateErrorNotice(signIn)).toMatchObject({ title: "Sign in to Hugging Face to use this model", retryable: true, access: signIn })
    const html = actions(signIn, Option.some(signedOut))
    expect(html).toContain("Sign in to Hugging Face to use this model")
    expect(button(html, "Sign in")).not.toBeNull()
    expect(button(html, "Try again")).not.toBeNull()
    expect(html).not.toContain("PRIVATE")
    expect(html).not.toContain("HF_TOKEN")
  })
  it("waits for the browser while signing in, and leaves only Try again once signed in", () => {
    const waiting = actions(signIn, Option.some({ _tag: "SigningIn", method: "Browser" }))
    expect(waiting).toMatch(/<button[^>]*disabled=""[^>]*>Waiting for the browser…<\/button>/)
    const signedIn = actions(signIn, Option.some({ _tag: "SignedIn", username: "trg", avatarUrl: Option.none() }))
    expect(button(signedIn, "Sign in")).toBeNull()
    expect(button(signedIn, "Try again")).not.toBeNull()
  })
  it("sends a user who must accept terms to the repository on Hugging Face, with Try again", () => {
    const notice = candidateErrorNotice(terms)
    expect(notice).toMatchObject({ title: "Accept this model’s terms on Hugging Face", retryable: true })
    expect(notice.description).toContain("author’s approval")
    const html = actions(terms, Option.some({ _tag: "SignedIn", username: "trg", avatarUrl: Option.none() }))
    expect(html).toMatch(/<a href="https:\/\/huggingface.co\/google\/gemma-4-GGUF" target="_blank"[^>]*>Open on Hugging Face/)
    expect(button(html, "Sign in")).toBeNull()
    expect(button(html, "Try again")).not.toBeNull()
  })
  it("words a download refused for access", () => {
    expect(downloadNotice({ _tag: "HuggingFaceAccessRequired", access: "SignIn" }).title).toBe("Sign in to Hugging Face to use this model")
    expect(downloadNotice({ _tag: "HuggingFaceAccessRequired", access: "AcceptTerms" }).title).toBe("Accept this model’s terms on Hugging Face")
  })
})
