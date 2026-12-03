import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/assessment-prisma.server'
import { certificateUser, certificateResponse, certificateFailure, certificateBody } from '@/lib/certificate-http.server'
import { certificateClass, certificateStudent, certificateEvidence, saveCertificate } from '@/lib/certificates.server'
import { CertificateError, defaultCertificateConfig } from '@/lib/certificates'
export async function GET(request: NextRequest) {
  try {
    const user = await certificateUser(request), classId = request.nextUrl.searchParams.get('classId') || ''
    const { staff, course } = await certificateClass(prisma, user, classId)
    const template = await prisma.certificateTemplate.findUnique({ where: { classWorkspaceId: classId } })
    const teams = await prisma.team.findMany({ where: { classWorkspaceId: classId, ...(staff ? {} : { members: { some: { userId: user.id } } }) }, orderBy: { name: 'asc' }, select: { id: true, name: true, members: { where: { user: { role: { in: ['MEMBER', 'TEAM_LEAD'] }, classMemberships: { some: { classWorkspaceId: classId } } } }, select: { user: { select: { id: true, firstName: true, lastName: true } } } } } })
    const students = staff ? await prisma.classWorkspaceMember.findMany({ where: { classWorkspaceId: classId, user: { role: { in: ['MEMBER', 'TEAM_LEAD'] } } }, select: { user: { select: { id: true, firstName: true, lastName: true } } } }) : []
    const records = await prisma.courseCertificate.findMany({ where: { classWorkspaceId: classId, ...(staff ? {} : { studentId: user.id }) }, orderBy: { createdAt: 'desc' }, take: 501, select: { id: true, studentId: true, teamId: true, status: true, revision: true, selection: true, createdAt: true, issuedAt: true, student: { select: { firstName: true, lastName: true } } } })
    if (records.length > 500) throw new CertificateError('This class has more than 500 certificate versions. Contact the operator to extend pagination before using this view.')
    const assets = await prisma.certificateAsset.findMany({ where: { classWorkspaceId: classId, ...(staff ? {} : { OR: [{ kind: 'BASELINE' }, { kind: 'FINAL', teamId: { in: teams.map(t => t.id) } }] }) }, orderBy: { createdAt: 'desc' }, take: 200, select: { id: true, kind: true, teamId: true, width: true, height: true, createdAt: true } })
    const teamId = request.nextUrl.searchParams.get('teamId'), studentId = staff ? request.nextUrl.searchParams.get('studentId') : user.id
    let evidence: Awaited<ReturnType<typeof certificateEvidence>> = []
    if (teamId && studentId) {
      if (!teams.some(t => t.id === teamId)) throw new CertificateError('Team unavailable.', 404)
      await certificateStudent(prisma, classId, teamId, studentId)
      evidence = await certificateEvidence(prisma, teamId, studentId)
      if (evidence.length > 500) throw new CertificateError('More than 500 eligible tickets. Contact the operator to extend pagination before selecting work.')
    }
    return certificateResponse({ staff, archived: !!course.archivedAt, config: template?.config || defaultCertificateConfig, templateRevision: template?.revision || 0, teams, students: students.map(s => s.user), records, assets, evidence })
  } catch(e) { return certificateFailure(e) }
}
export async function POST(request: NextRequest) {
  try {
    const user = await certificateUser(request, true)
    const input = z.object({ classId: z.string().min(1).max(100), teamId: z.string().min(1).max(100), studentId: z.string().min(1).max(100),
      id: z.string().max(100).optional(), revision: z.number().int().positive().optional(), action: z.enum(['save','submit','issue','return']), selection: z.array(z.any()).max(4),
    }).strict().parse(await certificateBody(request))
    return certificateResponse(await saveCertificate(prisma, user, input))
  } catch(e) { return certificateFailure(e) }
}
