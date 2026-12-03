import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/assessment-prisma.server'
import { certificateUser, certificateResponse, certificateFailure, certificateBody } from '@/lib/certificate-http.server'
import { certificateClass } from '@/lib/certificates.server'
import { CertificateError, certificateConfigSchema } from '@/lib/certificates'
export async function PUT(request: NextRequest) {
  try {
    const user = await certificateUser(request, true)
    const input = z.object({ classId: z.string().min(1).max(100), revision: z.number().int().min(0), config: certificateConfigSchema }).strict().parse(await certificateBody(request))
    return certificateResponse(await prisma.$transaction(async tx => {
      const { staff } = await certificateClass(tx, user, input.classId, true)
      if (!staff) throw new CertificateError('Only staff can change the certificate template.', 403)
      const existing = await tx.certificateTemplate.findUnique({ where: { classWorkspaceId: input.classId } })
      if ((existing?.revision || 0) !== input.revision) throw new CertificateError('The template changed. Reload before saving.', 409)
      for (const [id,kind] of [[input.config.baselineId,'BASELINE'],[input.config.logoId,'LOGO'],[input.config.partnerLogoId,'LOGO'],[input.config.signatureId,'SIGNATURE'],[input.config.partnerSignatureId,'SIGNATURE']]) {
        if (id && !await tx.certificateAsset.findFirst({ where: { id, classWorkspaceId: input.classId, kind: kind! }, select: { id: true } })) throw new CertificateError('Choose an image uploaded to this class.')
      }
      return tx.certificateTemplate.upsert({ where: { classWorkspaceId: input.classId }, create: { classWorkspaceId: input.classId, config: input.config, updatedById: user.id }, update: { config: input.config, updatedById: user.id, revision: { increment: 1 } } })
    }))
  } catch(e) { return certificateFailure(e) }
}
