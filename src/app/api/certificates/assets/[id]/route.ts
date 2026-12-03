import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/assessment-prisma.server'
import { certificateUser, certificateFailure } from '@/lib/certificate-http.server'
import { certificateClass } from '@/lib/certificates.server'
import { CertificateError } from '@/lib/certificates'
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await certificateUser(request), asset = await prisma.certificateAsset.findUnique({ where: { id: params.id } })
    if (!asset) throw new CertificateError('Image unavailable.', 404)
    const { staff } = await certificateClass(prisma, user, asset.classWorkspaceId)
    if (!staff && (['LOGO','SIGNATURE'].includes(asset.kind) || (asset.kind === 'FINAL' && !await prisma.teamMember.findFirst({ where: { teamId: asset.teamId!, userId: user.id } })))) throw new CertificateError('Image unavailable.', 404)
    return new NextResponse(new Uint8Array(asset.data), { headers: { 'Content-Type': asset.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'" } })
  } catch(e) { return certificateFailure(e) }
}
