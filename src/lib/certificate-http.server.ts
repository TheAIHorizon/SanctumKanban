import { getServerSession } from 'next-auth'
import { NextRequest, NextResponse } from 'next/server'
import { authOptions } from './auth'
import { CertificateError } from './certificates'
import { ZodError } from 'zod'
export async function certificateUser(request: NextRequest, mutation = false) {
  const session = await getServerSession(authOptions)
  if (!session?.user) throw new CertificateError('Please sign in.', 401)
  if (session.user.role === 'OBSERVER') throw new CertificateError('Certificates are unavailable to observers.', 403)
  if (mutation && request.headers.get('origin') !== new URL(process.env.NEXTAUTH_URL || request.url).origin) throw new CertificateError('Invalid request origin.', 403)
  return session.user
}
export function certificateResponse(value: unknown) { return NextResponse.json(value, { headers: { 'Cache-Control': 'private, no-store' } }) }
export function certificateFailure(e: unknown) {
  const message = e instanceof CertificateError ? e.message : e instanceof ZodError ? 'Check the required fields, text limits and date.' : 'The certificate request could not be completed. Reload and try again.'
  return NextResponse.json({ error: message }, { status: e instanceof CertificateError ? e.status : e instanceof ZodError ? 400 : 500, headers: { 'Cache-Control': 'private, no-store' } })
}
export async function certificateBody(request: NextRequest) {
  const value = await request.text()
  if (value.length > 30000) throw new CertificateError('Request is too large.', 413)
  try { return JSON.parse(value) } catch { throw new CertificateError('Invalid request.') }
}
