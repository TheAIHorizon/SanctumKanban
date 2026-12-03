import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/assessment-prisma.server'
import { certificateUser, certificateFailure } from '@/lib/certificate-http.server'
import { certificateClass, buildCertificateSnapshot } from '@/lib/certificates.server'
import { CertificateError, type CertificateSnapshot } from '@/lib/certificates'
import { renderCertificates, type PrintableCertificate } from '@/lib/certificate-print'
export async function GET(request: NextRequest) {
  try {
    const user = await certificateUser(request), classId = request.nextUrl.searchParams.get('classId') || '', id = request.nextUrl.searchParams.get('id'), folded = request.nextUrl.searchParams.get('layout') !== 'reader'
    const { staff } = await certificateClass(prisma, user, classId)
    if (!id && !staff) throw new CertificateError('Only staff can download a class set.', 403)
    let records = await prisma.courseCertificate.findMany({ where: { classWorkspaceId: classId, ...(id ? { id, ...(staff ? {} : { studentId: user.id }) } : { status: 'ISSUED', student: { role: { in: ['MEMBER', 'TEAM_LEAD'] }, classMemberships: { some: { classWorkspaceId: classId } } } }) }, orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }] })
    if (!id) records = Array.from(new Map(records.reverse().map(r => [r.studentId, r])).values()).reverse()
    if (!records.length) throw new CertificateError('No certificate is available. Submit a draft for preview, or issue certificates before downloading a class set.', 404)
    if (records.length > 100) throw new CertificateError('Class printing supports up to 100 students at once. Download individual certificates for this larger class.')
    const missing = !id ? (await prisma.classWorkspaceMember.findMany({ where: { classWorkspaceId: classId, user: { role: { in: ['MEMBER','TEAM_LEAD'] } }, userId: { notIn: records.map(r => r.studentId) } }, select: { user: { select: { firstName: true, lastName: true } } } })).map(m => `${m.user.firstName} ${m.user.lastName}`) : []
    const printable: PrintableCertificate[] = []
    let total = 0
    for (const record of records) {
      const snapshot = (record.snapshot || await prisma.$transaction(tx => buildCertificateSnapshot(tx, record, record.selection), { timeout: 15000 })) as unknown as CertificateSnapshot
      const assets = await prisma.certificateAsset.findMany({ where: { classWorkspaceId: classId, id: { in: snapshot.assetIds } } })
      if (assets.length !== snapshot.assetIds.length) throw new CertificateError('A saved certificate image is missing. Contact the operator before printing.', 409)
      const images: Record<string,string> = {}
      for (const asset of assets) {
        if (asset.kind === 'SIGNATURE' && record.status !== 'ISSUED') continue
        const encoded = `data:${asset.mime};base64,${Buffer.from(asset.data).toString('base64')}`
        total += encoded.length
        if (total > 80 * 1024 * 1024) throw new CertificateError('This class set exceeds the 80 MB download limit. Download certificates individually or use smaller source images for new versions.', 413)
        images[asset.id] = encoded
      }
      printable.push({ id: record.id, status: record.status, issuedAt: record.issuedAt?.toISOString() || null, snapshot, images })
    }
    return new NextResponse(renderCertificates(printable, folded, missing), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Disposition': `${request.nextUrl.searchParams.get('download') === '1' ? 'attachment' : 'inline'}; filename="course-certificates.html"`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } })
  } catch(e) { return certificateFailure(e) }
}
