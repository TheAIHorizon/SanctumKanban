import { NextRequest } from 'next/server'
import { prisma } from '@/lib/assessment-prisma.server'
import { certificateUser, certificateResponse, certificateFailure } from '@/lib/certificate-http.server'
import { certificateClass } from '@/lib/certificates.server'
import { CertificateError, certificateImage } from '@/lib/certificates'
export async function POST(request: NextRequest) {
  try {
    const user = await certificateUser(request, true)
    if (Number(request.headers.get('content-length')) > 6 * 1024 * 1024) throw new CertificateError('Choose a PNG or JPEG up to 5 MB.', 413)
    const reader = request.body?.getReader()
    if (!reader) throw new CertificateError('Choose an image.')
    const chunks: Uint8Array[] = []; let size = 0
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break
      size += chunk.value.length
      if (size > 6 * 1024 * 1024) { await reader.cancel(); throw new CertificateError('Choose a PNG or JPEG up to 5 MB.', 413) }
      chunks.push(chunk.value)
    }
    const form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': request.headers.get('content-type') || '' } }).formData()
    const classId = String(form.get('classId') || ''), teamId = String(form.get('teamId') || '') || null, kind = String(form.get('kind'))
    if (!['BASELINE','FINAL','LOGO','SIGNATURE'].includes(kind)) throw new CertificateError('Invalid image purpose.')
    const file = form.get('file')
    if (!file || typeof file === 'string' || file.size > 5 * 1024 * 1024) throw new CertificateError('Choose a PNG or JPEG up to 5 MB.')
    const data = Buffer.from(await file.arrayBuffer()), metadata = certificateImage(data)
    return certificateResponse(await prisma.$transaction(async tx => {
      const { staff } = await certificateClass(tx, user, classId, true)
      if (kind !== 'FINAL' && !staff) throw new CertificateError('Only staff can upload template images.', 403)
      if (kind === 'FINAL' && (!teamId || !await tx.team.findFirst({ where: { id: teamId, classWorkspaceId: classId, ...(staff ? {} : { members: { some: { userId: user.id } } }) }, select: { id: true } }))) throw new CertificateError('Team unavailable.', 403)
      const size = await tx.certificateAsset.count({ where: { classWorkspaceId: classId } })
      if (size >= 500) throw new CertificateError('This class has reached its 500-image limit. Contact the operator; existing issued images must be retained.', 409)
      return tx.certificateAsset.create({ data: { classWorkspaceId: classId, teamId: kind === 'FINAL' ? teamId : null, kind, data, ...metadata, uploadedById: user.id }, select: { id: true, kind: true, width: true, height: true } })
    }))
  } catch(e) { return certificateFailure(e) }
}
