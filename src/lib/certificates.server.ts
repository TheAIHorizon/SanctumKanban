import { Prisma, PrismaClient } from '@prisma/client'
import { certificateConfigSchema, certificateSelectionSchema, certificateFit, CertificateError, type CertificateSelection, type CertificateSnapshot } from './certificates'
type DB = PrismaClient | Prisma.TransactionClient
export type CertificateActor = { id: string; role: string }
export async function certificateClass(db: DB, user: CertificateActor, classId: string, write = false) {
  const current = await db.user.findUnique({ where: { id: user.id }, select: { role: true } })
  if (!current || current.role === 'OBSERVER') throw new CertificateError('Certificate access unavailable.', 403)
  if (write) {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`certificate:${classId}`}))`
    await db.$queryRaw`SELECT id FROM "ClassWorkspace" WHERE id=${classId} FOR SHARE`
  }
  const course = await db.classWorkspace.findUnique({ where: { id: classId }, select: { id: true, name: true, archivedAt: true, members: { where: { userId: user.id }, select: { id: true } } } })
  if (!course || (current.role !== 'ADMIN' && !course.members.length)) throw new CertificateError('Course unavailable.', 404)
  if (write && course.archivedAt) throw new CertificateError('Archived classes are read only.', 409)
  return { course, staff: current.role === 'ADMIN' }
}
export async function certificateStudent(db: DB, classId: string, teamId: string, studentId: string) {
  const member = await db.classWorkspaceMember.findFirst({ where: { classWorkspaceId: classId, userId: studentId, user: { role: { in: ['MEMBER', 'TEAM_LEAD'] } } }, select: { user: { select: { firstName: true, lastName: true } } } })
  const team = await db.team.findFirst({ where: { id: teamId, classWorkspaceId: classId, members: { some: { userId: studentId } } }, select: { name: true } })
  if (!member || !team) throw new CertificateError('The student must be enrolled in this class and a member of this team.', 409)
  return { studentName: `${member.user.firstName} ${member.user.lastName}`, teamName: team.name }
}
export async function certificateEvidence(db: DB, teamId: string, studentId: string) {
  return db.ticket.findMany({ where: { teamId, status: 'DONE', OR: [{ assigneeId: studentId }, { dcwfTasks: { some: { createdById: studentId, note: { not: null } } } }] },
    orderBy: { updatedAt: 'desc' }, take: 501,
    select: { id: true, title: true, description: true, assigneeId: true, dcwfTasks: { select: { id: true, note: true, createdById: true, ksat: { select: { ksatId: true, type: true, description: true, roles: { select: { workRole: { select: { id: true, code: true, title: true } } } } } } } } },
  }).then(tickets => tickets.map(t => ({ id: t.id, title: t.title, description: t.assigneeId === studentId ? t.description : null,
    links: t.dcwfTasks.filter(l => ['Task', 'Skill', 'Ability'].includes(l.ksat.type) && (t.assigneeId === studentId || (l.createdById === studentId && !!l.note?.trim())))
      .map(l => ({ id: l.id, note: l.note, code: l.ksat.ksatId, type: l.ksat.type, wording: l.ksat.description, roles: l.ksat.roles.map(r => r.workRole) }))
      .sort((a,b) => ['Task','Ability','Skill'].indexOf(a.type) - ['Task','Ability','Skill'].indexOf(b.type)),
  })))
}
export async function buildCertificateSnapshot(db: DB, record: { classWorkspaceId: string; teamId: string; studentId: string }, raw: unknown): Promise<CertificateSnapshot> {
  const selection = certificateSelectionSchema.parse(raw)
  const identity = await certificateStudent(db, record.classWorkspaceId, record.teamId, record.studentId)
  const course = await db.classWorkspace.findUniqueOrThrow({ where: { id: record.classWorkspaceId }, select: { name: true } })
  const template = await db.certificateTemplate.findUnique({ where: { classWorkspaceId: record.classWorkspaceId } })
  if (!template) throw new CertificateError('The instructor must save the certificate template first.')
  const config = certificateConfigSchema.parse(template.config)
  if (!config.baselineId) throw new CertificateError('The instructor must choose the starting network diagram.')
  const final = await db.certificateAsset.findFirst({ where: { classWorkspaceId: record.classWorkspaceId, teamId: record.teamId, kind: 'FINAL' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } })
  if (!final) throw new CertificateError('The team must upload its final network diagram.')
  const assets = await db.certificateAsset.findMany({ where: { classWorkspaceId: record.classWorkspaceId, id: { in: [config.baselineId, config.logoId, config.partnerLogoId, config.signatureId, config.partnerSignatureId].filter((x): x is string => !!x) } }, select: { id: true, kind: true }, orderBy: { id: 'asc' } })
  for (const [id, kind] of [[config.baselineId, 'BASELINE'], [config.logoId, 'LOGO'], [config.partnerLogoId, 'LOGO'], [config.signatureId, 'SIGNATURE'], [config.partnerSignatureId, 'SIGNATURE']]) if (id && !assets.some(a => a.id === id && a.kind === kind)) throw new CertificateError('A configured image is unavailable in this class.')
  const seen = new Set<string>()
  // Snapshot only selected tickets; eligibility is rechecked at submission and approval.
  const accomplishments = []
  for (const s of selection) {
    if (seen.has(s.linkId)) throw new CertificateError('Select each ticket/DCWF link only once.')
    seen.add(s.linkId)
    await db.$queryRaw`SELECT id FROM "Ticket" WHERE id=${s.ticketId} FOR SHARE`
    await db.$queryRaw`SELECT id FROM "TicketDcwfTask" WHERE id=${s.linkId} FOR SHARE`
    const ticket = await db.ticket.findFirst({ where: { id: s.ticketId, teamId: record.teamId, status: 'DONE' }, select: { title: true, assigneeId: true, dcwfTasks: { where: { id: s.linkId }, select: { createdById: true, note: true, ksat: { select: { type: true, ksatId: true, description: true, roles: { where: { workRoleId: s.roleId }, select: { workRole: { select: { code: true, title: true } } } } } } } } } })
    const link = ticket?.dcwfTasks[0], role = link?.ksat.roles[0]?.workRole
    if (!ticket || !link || !role || !['Task', 'Skill', 'Ability'].includes(link.ksat.type) || (ticket.assigneeId !== record.studentId && !(link.createdById === record.studentId && link.note?.trim()))) throw new CertificateError('A selected accomplishment is no longer Done, attributable to this student, or linked to the selected DCWF work role.', 409)
    accomplishments.push({ ticketId: s.ticketId, title: ticket.title, summary: s.summary, type: link.ksat.type, code: link.ksat.ksatId, wording: link.ksat.description, roleCode: role.code, role: role.title })
  }
  certificateFit(accomplishments)
  return { format: 1, config, templateRevision: template.revision, ...identity, className: course.name, finalDiagramId: final.id, accomplishments, assetIds: Array.from(new Set([...assets.map(a => a.id), final.id])).sort() }
}
export async function saveCertificate(db: PrismaClient, user: CertificateActor, input: { classId: string; teamId: string; studentId: string; selection: CertificateSelection; id?: string; revision?: number; action: 'save' | 'submit' | 'issue' | 'return' }) {
  return db.$transaction(async tx => {
    const { staff } = await certificateClass(tx, user, input.classId, true)
    if (!staff && input.studentId !== user.id) throw new CertificateError('You can select only your own accomplishments.', 403)
    await certificateStudent(tx, input.classId, input.teamId, input.studentId)
    let record = input.id ? await tx.courseCertificate.findUnique({ where: { id: input.id } }) : null
    if (input.id && (!record || record.classWorkspaceId !== input.classId || record.teamId !== input.teamId || record.studentId !== input.studentId)) throw new CertificateError('Certificate unavailable.', 404)
    if (record?.status === 'ISSUED') throw new CertificateError('Issued certificates are frozen. Create a new version.', 409)
    if (record && record.revision !== input.revision) throw new CertificateError('This version changed. Reload before saving.', 409)
    if ((input.action === 'issue' || input.action === 'return') && (!staff || !record || record.status !== 'SUBMITTED')) throw new CertificateError('Only staff can review a submitted certificate.', 403)
    if (input.action === 'return') return tx.courseCertificate.update({ where: { id: record!.id }, data: { status: 'DRAFT', snapshot: Prisma.DbNull, revision: { increment: 1 } } })
    const selection = certificateSelectionSchema.parse(input.action === 'issue' ? record!.selection : input.selection)
    const scope = { classWorkspaceId: input.classId, teamId: input.teamId, studentId: input.studentId }
    const snapshot = input.action === 'save' ? null : await buildCertificateSnapshot(tx, scope, selection)
    if (input.action === 'issue' && JSON.stringify(snapshot) !== JSON.stringify(record!.snapshot)) {
      // JSONB property order is not stable, compare canonical nested values instead.
      if (canonical(snapshot) !== canonical(record!.snapshot)) throw new CertificateError('The template, team diagram, enrollment or selected evidence changed after submission. Return this draft and submit it again for review.', 409)
    }
    if (!record) {
      const pending = await tx.courseCertificate.findFirst({ where: { ...scope, status: { in: ['DRAFT', 'SUBMITTED'] } } })
      if (pending) throw new CertificateError('A draft already exists for this student and team. Open it from the version list.', 409)
    }
    const data = { selection: selection as unknown as Prisma.InputJsonValue, snapshot: snapshot ? snapshot as unknown as Prisma.InputJsonValue : Prisma.DbNull,
      status: input.action === 'issue' ? 'ISSUED' : input.action === 'submit' ? 'SUBMITTED' : 'DRAFT',
      ...(input.action === 'issue' ? { issuedAt: new Date(), approvedById: user.id } : {}),
    }
    return record ? tx.courseCertificate.update({ where: { id: record.id }, data: { ...data, revision: { increment: 1 } } }) : tx.courseCertificate.create({ data: { ...scope, ...data, createdById: user.id } })
  // ReadCommitted sees the preceding writer after waiting on the class lock.
  // RepeatableRead would retain a pre-lock snapshot and could miss a new draft.
  }, { timeout: 20_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}'
  return JSON.stringify(value)
}
